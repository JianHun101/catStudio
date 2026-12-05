/**
 * 前沿汇总的 SQLite 读写层（票 FD-1 / FD-2）。
 *
 * 两张表的职责在 `db/migrations.ts` 的 FD-1 / FD-2 条目里钉死；本模块只做参数化读写，
 * **不在这里重算业务规则**（去重键、日期归属、60 天闸门都在 `digest.ts` 决定）。
 *
 * 方案 B 的列语义（最容易写反的一处）：
 * - `feed_items.summary` = **源描述材料**（清洗、截 400 字）；
 * - `feed_items.summary_zh` = 生成的中文摘要 **产物**（API 的 `items[].summary` 读它）。
 * upsert 冲突时只刷新源字段，**绝不覆盖 `summary_zh` / `summary_status`** —— 否则重抓会把
 * 已生成的摘要打回材料或空值。摘要 worker 只更新那两列，且带
 * `WHERE summary_status IN ('pending','failed')` 防并发覆盖。
 */
import type { FeedHeat, FeedSourceStatus, FeedSummaryStatus } from '@cat-study/shared'
import { getDb } from '../db/index.js'
import { hasEnoughSummaryMaterial } from './parse.js'

/** 一条待落库的条目（解析层产物，字段已归一）。 */
export interface FeedItemInput {
  sourceId: string
  sourceName: string
  /** 源内唯一标识；缺失时由解析层回退成 `url`（本层只要求非空） */
  guid: string
  title: string
  url: string
  /** 源描述**材料**（不是中文摘要）；清洗、截 400 字由解析层完成 */
  summary: string
  /** ISO 8601；缺失/非法的条目已在解析层跳过，不会到这里 */
  publishedAt: string
  /** 首次收录日（`YYYY-MM-DD`）——冲突时**不更新**，保证「已收录条目不再进后续汇总」 */
  digestDate: string
  fetchedAt: string
}

export interface FeedItemRow {
  id: number
  source_id: string
  source_name: string
  guid: string
  title: string
  url: string
  /** 源描述材料（落库列 `summary`） */
  summary: string
  /** 中文摘要产物（API 的 `summary`） */
  summary_zh: string | null
  summary_status: FeedSummaryStatus
  published_at: string
  digest_date: string
  fetched_at: string
  heat_points: number | null
  heat_comments: number | null
  heat_checked_at: string | null
}

export interface FeedDigestRow {
  date: string
  generated_at: string
  sources_json: string
  disabled_count: number
}

/** 插入时的摘要初态：材料 <20 字 → empty（不调模型），否则 pending */
export function initialSummaryStatus(material: string): FeedSummaryStatus {
  return hasEnoughSummaryMaterial(material) ? 'pending' : 'empty'
}

/** 落一条条目；返回 `true` = 本次新插入，`false` = 同源同 guid 已存在（只更新源字段）。 */
export function upsertFeedItem(input: FeedItemInput): boolean {
  const db = getDb()
  const status = initialSummaryStatus(input.summary)
  const inserted = db
    .prepare(
      `INSERT INTO feed_items
         (source_id, source_name, guid, title, url, summary, published_at, digest_date, fetched_at,
          summary_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id, guid) DO NOTHING`
    )
    .run(
      input.sourceId,
      input.sourceName,
      input.guid,
      input.title,
      input.url,
      input.summary,
      input.publishedAt,
      input.digestDate,
      input.fetchedAt,
      status
    )
  if (inserted.changes === 1) return true

  // 已收录：只刷新**源字段**。刻意不更新 `digest_date`（首次收录日）——
  // 改了就会让旧条目重新出现在今天的汇总里，去重语义直接失效。
  // 也不碰 `summary_zh` / `summary_status`：重抓不能把已生成摘要打回材料或空值。
  db.prepare(
    `UPDATE feed_items
        SET source_name = ?, title = ?, url = ?, summary = ?, published_at = ?, fetched_at = ?
      WHERE source_id = ? AND guid = ?`
  ).run(
    input.sourceName,
    input.title,
    input.url,
    input.summary,
    input.publishedAt,
    input.fetchedAt,
    input.sourceId,
    input.guid
  )
  return false
}

/**
 * 写入（或覆盖）某日汇总。`--force` 重跑同一日时覆盖，不新增第二行（`date` 是主键）。
 *
 * `sources` 必须是**当日每个参与源的成败快照**（包括 `ok:false`）——页面顶部的失败横幅
 * 只读这里；从 items 反推会丢掉「0 条且失败」的源。
 * `disabledCount` 按日快照（配置变更后回看历史日期，顶层数不能变成现值）。
 */
export function saveFeedDigest(
  date: string,
  generatedAt: string,
  sources: ReadonlyArray<FeedSourceStatus>,
  disabledCount: number
): void {
  getDb()
    .prepare(
      `INSERT INTO feed_digests (date, generated_at, sources_json, disabled_count)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET
         generated_at = excluded.generated_at,
         sources_json = excluded.sources_json,
         disabled_count = excluded.disabled_count`
    )
    .run(date, generatedAt, JSON.stringify(sources), disabledCount)
}

/**
 * 只更新某日汇总的 `sources_json`（单源重试后回写）。
 *
 * `generatedAt` 给了就一并更新：单源重试完成后页面靠 `generatedAt` 变化判定「本轮已结束」，
 * 不改它会让 UI 误报「重拉仍未完成」。语义是「当日快照最近一次装配时间」，不是「首次生成」。
 */
export function updateFeedDigestSources(
  date: string,
  sources: ReadonlyArray<FeedSourceStatus>,
  generatedAt?: string
): void {
  if (generatedAt === undefined) {
    getDb()
      .prepare(`UPDATE feed_digests SET sources_json = ? WHERE date = ?`)
      .run(JSON.stringify(sources), date)
    return
  }
  getDb()
    .prepare(`UPDATE feed_digests SET sources_json = ?, generated_at = ? WHERE date = ?`)
    .run(JSON.stringify(sources), generatedAt, date)
}

/** 某日汇总行；未生成 ⇒ `undefined`（route 据此回 `status:'missing'`，不 404）。 */
export function getFeedDigest(date: string): FeedDigestRow | undefined {
  return getDb()
    .prepare(
      `SELECT date, generated_at, sources_json, disabled_count FROM feed_digests WHERE date = ?`
    )
    .get(date) as FeedDigestRow | undefined
}

/** 某日是否已生成（调度器的「当天已生成则跳过」判据）。 */
export function hasFeedDigest(date: string): boolean {
  return getDb().prepare(`SELECT 1 FROM feed_digests WHERE date = ?`).get(date) !== undefined
}

const ITEM_COLUMNS = `id, source_id, source_name, guid, title, url, summary, summary_zh,
  summary_status, published_at, digest_date, fetched_at, heat_points, heat_comments, heat_checked_at`

/** 某日汇总的条目（按发布时间倒序；同日按 id 倒序，给排序层稳定输入） */
export function getFeedItemsByDate(date: string): FeedItemRow[] {
  return getDb()
    .prepare(
      `SELECT ${ITEM_COLUMNS}
         FROM feed_items
        WHERE digest_date = ?
        ORDER BY published_at DESC, id DESC`
    )
    .all(date) as FeedItemRow[]
}

export function getFeedItemById(id: number): FeedItemRow | undefined {
  return getDb().prepare(`SELECT ${ITEM_COLUMNS} FROM feed_items WHERE id = ?`).get(id) as
    FeedItemRow | undefined
}

/** 某日某源的条目数（`itemCount` 读当日实际条目，而不是本次插入数） */
export function countFeedItemsByDateSource(date: string, sourceId: string): number {
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS count FROM feed_items WHERE digest_date = ? AND source_id = ?`)
    .get(date, sourceId) as { count: number }
  return row.count
}

/** 摘要补跑候选：某日 `pending` / `failed` 的条目（`ready` / `empty` 不再进队） */
export function getSummaryCandidateItems(date: string): FeedItemRow[] {
  return getDb()
    .prepare(
      `SELECT ${ITEM_COLUMNS}
         FROM feed_items
        WHERE digest_date = ? AND summary_status IN ('pending', 'failed')
        ORDER BY id ASC`
    )
    .all(date) as FeedItemRow[]
}

/**
 * 写摘要结果；`WHERE summary_status IN ('pending','failed')` 防并发覆盖
 * （同一行被两个 worker 同时处理时，只有先落库的一次生效）。返回是否真的更新了一行。
 */
export function updateFeedSummary(
  id: number,
  status: FeedSummaryStatus,
  summaryZh: string | null
): boolean {
  const result = getDb()
    .prepare(
      `UPDATE feed_items
          SET summary_zh = ?, summary_status = ?
        WHERE id = ? AND summary_status IN ('pending', 'failed')`
    )
    .run(summaryZh, status, id)
  return result.changes === 1
}

/** 某日尚未查过热度的条目（`heat_checked_at IS NULL`；查询失败的不写，重拉补查） */
export function getHeatPendingItems(date: string): FeedItemRow[] {
  return getDb()
    .prepare(
      `SELECT ${ITEM_COLUMNS}
         FROM feed_items
        WHERE digest_date = ? AND heat_checked_at IS NULL
        ORDER BY id ASC`
    )
    .all(date) as FeedItemRow[]
}

/** 落热度快照；`heat` 为 null 但 `checkedAt` 有值 = 查过、没有全等命中 */
export function updateFeedHeat(id: number, heat: FeedHeat | null, checkedAt: string): void {
  getDb()
    .prepare(
      `UPDATE feed_items
          SET heat_points = ?, heat_comments = ?, heat_checked_at = ?
        WHERE id = ?`
    )
    .run(heat?.points ?? null, heat?.comments ?? null, checkedAt, id)
}

export interface FeedDigestDateRow {
  date: string
  item_count: number
  generated_at: string
}

/** 可用日期列表：只列 ready 汇总，按日期倒序取最近 `limit` 个 */
export function listReadyFeedDates(limit: number): FeedDigestDateRow[] {
  return getDb()
    .prepare(
      `SELECT d.date AS date,
              d.generated_at AS generated_at,
              (SELECT COUNT(*) FROM feed_items i WHERE i.digest_date = d.date) AS item_count
         FROM feed_digests d
        ORDER BY d.date DESC
        LIMIT ?`
    )
    .all(limit) as FeedDigestDateRow[]
}
