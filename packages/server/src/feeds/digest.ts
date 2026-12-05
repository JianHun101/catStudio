/**
 * 每日汇总装配（票 FD-1-S2）。
 *
 * 固定顺序（spec「历史视图与 60 天窗口」）：
 * 1. 抓取 + 解析（单源失败只记该源）；
 * 2. **先按 `publishedAt` 过 60 天闸门，再按时间倒序取每源 20 条**——不是「先取 20 再过滤」；
 * 3. 已收录条目 `digest_date` 不变 ⇒ 不进后续日期汇总（`itemCount` 按当日实际条目数算，
 *    所以「窗口内有候选但全已收录」= 0 条且 `stale:false`）；
 * 4. 热度落库（只查 `heat_checked_at IS NULL` 的条目，HN 并发 2）；
 * 5. 写 `feed_digests`（**全源失败也写 ready 行**）并异步补摘要。
 *
 * 排序规则也在这里（`sortFeedItems`）：接口按它返回排好的数组，前端不重排——规则只有
 * 一处实现。热度轨不设「前 10」截止线；其余按 `sources.json` 配置顺序分组。
 */
import type { FeedSourceStatus } from '@cat-study/shared'
import { createLogger } from '../logger.js'
import { messageOf } from '../utils.js'
import { localDateString } from './date.js'
import { fetchFeedSource, type FeedFetchLike, type FetchedFeed } from './fetch.js'
import { lookupHeatBatch, type HeatFetchLike, type HeatLookupResult } from './heat.js'
import { parseFeed, type ParsedFeed } from './parse.js'
import { disabledFeedSourceCount, enabledFeedSources, type FeedSource } from './sources.js'
import {
  getFeedDigest,
  getFeedItemsByDate,
  getHeatPendingItems,
  hasFeedDigest,
  saveFeedDigest,
  updateFeedDigestSources,
  updateFeedHeat,
  upsertFeedItem,
  countFeedItemsByDateSource,
  type FeedItemRow,
} from './store.js'
import { enqueueSummaryRun } from './summary.js'

const log = createLogger('feeds')

/** 收录闸门 / 视图窗口天数（spec：60 天两处适用面） */
export const FEED_WINDOW_DAYS = 60
/** 每源每日上限 */
export const FEED_MAX_ITEMS_PER_SOURCE = 20

export interface DigestDeps {
  fetchFeed?: (source: FeedSource) => Promise<FetchedFeed>
  parse?: (xml: string) => ParsedFeed
  lookupHeat?: (items: ReadonlyArray<{ url: string }>) => Promise<HeatLookupResult[]>
  heatFetchImpl?: HeatFetchLike
  feedFetchImpl?: FeedFetchLike
}

export interface DigestOptions extends DigestDeps {
  /** 汇总日期（`YYYY-MM-DD`）；省略 = 本地今天 */
  date?: string
  /** `true` = 重跑当天（覆盖当日汇总行）；省略 = 当天已生成则跳过，零网络 */
  force?: boolean
  now?: () => Date
  sources?: ReadonlyArray<FeedSource>
  /** 测试可关掉异步摘要（避免后台 fetch 干扰断言） */
  enqueueSummaries?: boolean
}

export interface DigestRunResult {
  date: string
  /** `false` = 当天已生成，本次什么都没做（零网络） */
  created: boolean
  sources: FeedSourceStatus[]
  itemCount: number
}

/** 汇总日前 60 天的本地零点（毫秒）。用本地时区与「汇总日期 = 本地日期」同口径 */
export function windowStartMs(date: string): number {
  const [year, month, day] = date.split('-').map(Number)
  const start = new Date(year, month - 1, day, 0, 0, 0, 0)
  start.setDate(start.getDate() - FEED_WINDOW_DAYS)
  return start.getTime()
}

function errorMessage(err: unknown): string {
  return messageOf(err) ?? String(err)
}

interface IngestedSource {
  status: FeedSourceStatus
}

/**
 * 单源抓取 → 解析 → 60 天闸门 → 取 20 → upsert。
 *
 * `itemCount` 读**当日实际条目数**（不是本次插入数）：`--force` 重跑同日时条目已存在，
 * 按插入数会显示 0；「窗口内候选全已收录」（digest_date 是更早日期）则确实是 0。
 */
async function ingestSource(
  source: FeedSource,
  date: string,
  deps: DigestDeps
): Promise<IngestedSource> {
  const fetchFeed =
    deps.fetchFeed ??
    ((s: FeedSource) => fetchFeedSource(s, { fetchImpl: deps.feedFetchImpl, env: process.env }))
  const parse = deps.parse ?? parseFeed

  try {
    const fetched = await fetchFeed(source)
    const parsed = parse(fetched.text)

    const start = windowStartMs(date)
    const inWindow = parsed.items.filter((item) => Date.parse(item.publishedAt) >= start)
    inWindow.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    const picked = inWindow.slice(0, FEED_MAX_ITEMS_PER_SOURCE)

    const fetchedAt = new Date().toISOString()
    // 每源每日上限是「当日已收录 ≤ 20」：`--force` 同日重拉时旧条目不删，若每次都新插 20 条，
    // 当日集合会超过 20（P3-1）。按现有条数补到 20 为止；新出现的条目留给后续日期收录。
    let itemCount = countFeedItemsByDateSource(date, source.id)
    for (const item of picked) {
      if (itemCount >= FEED_MAX_ITEMS_PER_SOURCE) break
      const inserted = upsertFeedItem({
        sourceId: source.id,
        sourceName: source.name,
        guid: item.guid,
        title: item.title,
        url: item.url,
        summary: item.summary,
        publishedAt: item.publishedAt,
        digestDate: date,
        fetchedAt,
      })
      if (inserted) itemCount += 1
    }

    // stale：本次 feed 有可用条目，但全部早于窗口（窗口内 0 候选）；合法空 feed 归 false
    const stale = parsed.items.length > 0 && inWindow.length === 0
    itemCount = countFeedItemsByDateSource(date, source.id)

    return {
      status: {
        id: source.id,
        name: source.name,
        ok: true,
        itemCount,
        skippedCount: parsed.skippedCount,
        stale,
        via: fetched.via,
        error: null,
      },
    }
  } catch (err) {
    log.warn('源抓取/解析失败（不影响其他源）', { source: source.id, error: errorMessage(err) })
    return {
      status: {
        id: source.id,
        name: source.name,
        ok: false,
        // 失败快照不能被写成 0 条：当日本源可能已有已收录条目，0 会与列表自相矛盾。
        itemCount: countFeedItemsByDateSource(date, source.id),
        skippedCount: 0,
        stale: false,
        via: null,
        error: errorMessage(err),
      },
    }
  }
}

/** 给当日尚未查过热度的条目补热度；查询失败的条目不写 `heat_checked_at`（重拉补查） */
async function refreshHeat(date: string, deps: DigestDeps): Promise<void> {
  const pending = getHeatPendingItems(date)
  if (pending.length === 0) return
  const results =
    deps.lookupHeat !== undefined
      ? await deps.lookupHeat(pending)
      : await lookupHeatBatch(pending, { fetchImpl: deps.heatFetchImpl })
  const checkedAt = new Date().toISOString()
  for (let i = 0; i < pending.length; i += 1) {
    const result = results[i]
    if (!result?.checked) continue
    updateFeedHeat(pending[i].id, result.heat, checkedAt)
  }
}

/**
 * 跑一轮当日汇总。
 *
 * - 默认**当天已生成则跳过**（零网络）；`--force` 绕过；
 * - 全源失败也写 `ready` 行（`items:[]`、`sources` 全 `ok:false`），页面才能把
 *   「抓过但全挂了」与「还没抓」分开；
 * - 摘要异步补，失败只标 `failed`，不回滚汇总。
 */
export async function runFeedDigest(options: DigestOptions = {}): Promise<DigestRunResult> {
  const date = options.date ?? localDateString(options.now?.() ?? new Date())
  const sources = options.sources ?? enabledFeedSources()

  if (options.force !== true && hasFeedDigest(date)) {
    const existing = getFeedDigest(date)
    return {
      date,
      created: false,
      sources: existing ? (JSON.parse(existing.sources_json) as FeedSourceStatus[]) : [],
      itemCount: getFeedItemsByDate(date).length,
    }
  }

  const ingested = await Promise.all(sources.map((source) => ingestSource(source, date, options)))
  const statuses = ingested.map((x) => x.status)

  await refreshHeat(date, options)

  const now = options.now?.() ?? new Date()
  saveFeedDigest(date, now.toISOString(), statuses, disabledFeedSourceCount())

  const itemCount = getFeedItemsByDate(date).length
  log.info('feed 汇总已写入', {
    date,
    itemCount,
    okSources: statuses.filter((s) => s.ok).length,
    failedSources: statuses.filter((s) => !s.ok).length,
  })

  if (options.enqueueSummaries !== false) {
    try {
      const queued = enqueueSummaryRun(date)
      log.info('摘要已入队', { date, queued })
    } catch (err) {
      // 摘要入队失败也不能让汇总失败（A6：摘要失败不阻塞）
      log.warn('摘要入队失败（汇总仍 ready）', { date, error: errorMessage(err) })
    }
  }

  return { date, created: true, sources: statuses, itemCount }
}

/**
 * 单源重试（页面失败源行的「重试此源」）：只重抓该源、合并回当日 `sources_json`。
 * 若当日还没有汇总行，退化成整轮跑（单源没有可合并的快照）。
 */
export async function refreshFeedSource(
  sourceId: string,
  options: DigestOptions = {}
): Promise<DigestRunResult> {
  const date = options.date ?? localDateString(options.now?.() ?? new Date())
  const sources = options.sources ?? enabledFeedSources()
  const source = sources.find((s) => s.id === sourceId)
  if (!source) throw new Error(`unknown feed source: ${sourceId}`)

  const row = getFeedDigest(date)
  if (!row) return runFeedDigest({ ...options, date, force: true })

  const ingested = await ingestSource(source, date, options)
  await refreshHeat(date, options)

  // 重新读一次再合并：两个不同源并发重试时，各自等 `ingestSource` 期间另一次可能已回写
  // sources_json；用旧快照会丢掉对方的结果。这里从读到写没有 await，事件循环内是原子的。
  const latest = getFeedDigest(date) ?? row
  const existing = JSON.parse(latest.sources_json) as FeedSourceStatus[]
  const next = existing.map((s) => (s.id === source.id ? ingested.status : s))
  if (!existing.some((s) => s.id === source.id)) next.push(ingested.status)

  // 同步更新 generatedAt：页面轮询靠它判断「本轮已结束」；单源重试成功但时间戳不变
  // 会让 UI 误报「重拉仍未完成」（P2-1）。
  updateFeedDigestSources(date, next, (options.now?.() ?? new Date()).toISOString())
  if (options.enqueueSummaries !== false) {
    try {
      enqueueSummaryRun(date)
    } catch (err) {
      log.warn('摘要入队失败（单源重试仍完成）', { date, error: errorMessage(err) })
    }
  }
  return { date, created: true, sources: next, itemCount: getFeedItemsByDate(date).length }
}

/** 重拉整轮（页面「重新拉取」）：force 覆盖当日快照 */
export async function refreshFeedDigest(options: DigestOptions = {}): Promise<DigestRunResult> {
  return runFeedDigest({ ...options, force: true })
}

/**
 * 排序契约（唯一实现）：
 * 1. 有 HN 热度的条目**全部**进热度轨，按 points ↓、comments ↓、publishedAt ↓、id ↑；
 * 2. 无热度条目按 `sources.json` 配置顺序分组，组内 publishedAt ↓、id ↑；
 * 3. 配置里已消失的 source_id 排在有配置的组之后（历史数据不丢）。
 */
export function sortFeedItems(
  rows: ReadonlyArray<FeedItemRow>,
  sourceOrder: ReadonlyArray<string>
): FeedItemRow[] {
  const heatTrack = rows
    .filter((r) => r.heat_points !== null)
    .sort((a, b) => {
      const points = (b.heat_points ?? 0) - (a.heat_points ?? 0)
      if (points !== 0) return points
      const comments = (b.heat_comments ?? 0) - (a.heat_comments ?? 0)
      if (comments !== 0) return comments
      const published = Date.parse(b.published_at) - Date.parse(a.published_at)
      if (published !== 0) return published
      return a.id - b.id
    })

  const groups = new Map<string, FeedItemRow[]>()
  for (const row of rows) {
    if (row.heat_points !== null) continue
    const group = groups.get(row.source_id) ?? []
    group.push(row)
    groups.set(row.source_id, group)
  }
  for (const group of groups.values()) {
    group.sort((a, b) => {
      const published = Date.parse(b.published_at) - Date.parse(a.published_at)
      return published !== 0 ? published : a.id - b.id
    })
  }

  const ordered = [...heatTrack]
  const placed = new Set<string>()
  for (const id of sourceOrder) {
    const group = groups.get(id)
    if (!group) continue
    ordered.push(...group)
    placed.add(id)
  }
  for (const [id, group] of groups) {
    if (!placed.has(id)) ordered.push(...group)
  }
  return ordered
}
