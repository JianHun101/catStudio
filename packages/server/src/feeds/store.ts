/**
 * 前沿汇总的 SQLite 读写层（票 FD-1）。
 *
 * 两张表的职责在 `db/migrations.ts` 的 FD-1 条目里钉死；本模块只做参数化读写，
 * **不在这里重算业务规则**（去重键、日期归属都在写入层/调度层决定）。
 *
 * 为什么用 `getDb()` 而不是 repository 的 `setRepoDb`：本模块只服务 feeds 一处、
 * 没有跨模块消费方；`getDb()` 是晚绑定（调用时才取单例），测试用 `setDb(:memory:)`
 * 即可注入，无需在 `initRepository` 里再加一条接线。
 */
import type { FeedSourceStatus } from '@cat-study/shared'
import { getDb } from '../db/index.js'

/** 一条待落库的条目（解析/抓取层的产物，字段已归一）。 */
export interface FeedItemInput {
  sourceId: string
  sourceName: string
  /** 源内唯一标识；缺失时由解析层回退成 `url`（本层只要求非空） */
  guid: string
  title: string
  url: string
  summary: string
  /** ISO 8601；缺失时解析层用抓取时刻兜底（契约不引入 null） */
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
  summary: string
  published_at: string
  digest_date: string
  fetched_at: string
}

export interface FeedDigestRow {
  date: string
  generated_at: string
  sources_json: string
}

/** 落一条条目；返回 `true` = 本次新插入，`false` = 同源同 guid 已存在（只更新内容列）。 */
export function upsertFeedItem(input: FeedItemInput): boolean {
  const db = getDb()
  const inserted = db
    .prepare(
      `INSERT INTO feed_items
         (source_id, source_name, guid, title, url, summary, published_at, digest_date, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      input.fetchedAt
    )
  if (inserted.changes === 1) return true

  // 已收录：只刷新内容列。**刻意不更新 `digest_date`** —— 它是「首次收录日」，
  // 改了就会让旧条目重新出现在今天的汇总里（去重语义直接失效）。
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
 */
export function saveFeedDigest(
  date: string,
  generatedAt: string,
  sources: ReadonlyArray<FeedSourceStatus>
): void {
  getDb()
    .prepare(
      `INSERT INTO feed_digests (date, generated_at, sources_json)
       VALUES (?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET
         generated_at = excluded.generated_at,
         sources_json = excluded.sources_json`
    )
    .run(date, generatedAt, JSON.stringify(sources))
}

/** 某日汇总行；未生成 ⇒ `undefined`（route 据此回 `status:'missing'`，不 404）。 */
export function getFeedDigest(date: string): FeedDigestRow | undefined {
  return getDb()
    .prepare(`SELECT date, generated_at, sources_json FROM feed_digests WHERE date = ?`)
    .get(date) as FeedDigestRow | undefined
}

/** 某日是否已生成（调度器的「当天已生成则跳过」判据）。 */
export function hasFeedDigest(date: string): boolean {
  return getDb().prepare(`SELECT 1 FROM feed_digests WHERE date = ?`).get(date) !== undefined
}

/** 某日汇总的条目（按发布时间倒序；同日按 id 倒序，给页面稳定次序）。 */
export function getFeedItemsByDate(date: string): FeedItemRow[] {
  return getDb()
    .prepare(
      `SELECT id, source_id, source_name, guid, title, url, summary, published_at, digest_date, fetched_at
         FROM feed_items
        WHERE digest_date = ?
        ORDER BY published_at DESC, id DESC`
    )
    .all(date) as FeedItemRow[]
}
