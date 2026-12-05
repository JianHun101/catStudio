/**
 * HN 热度反查（票 FD-1-S2，排序契约的唯一热度信号）。
 *
 * 为什么不是「取 Algolia 首条」：`query` 是模糊检索，实测一条 URL 能命中十几条不同
 * 文章（首条甚至可能是另一篇 2279 分的文章）。所以必须：
 * 1. 双侧归一化后再**全等比较**（`normalizeUrlForMatch(item.url) === normalizeUrlForMatch(hit.url)`）；
 * 2. 多命中取 `points` 最大；并列依次取评论数、`created_at` 更早、`objectID` 升序；
 * 3. 无全等命中 → `heat:null` 且**写** `heat_checked_at`（查过、没有）；
 *    查询失败（超时 / 5xx / 429）→ `heat:null` 且**不写**（重拉补查）。
 *
 * 归一化只用于比较，不改写入库的 `url`（原链接是用户核对入口，不能被「清洗」）。
 */
import type { FeedHeat } from '@cat-study/shared'

export const HN_SEARCH_ENDPOINT = 'https://hn.algolia.com/api/v1/search'
export const HN_TIMEOUT_MS = 3_000
export const HEAT_CONCURRENCY = 2

/** 单条 HN 查询超时：`FEED_HEAT_TIMEOUT_MS` 覆盖，缺省 3s */
function heatTimeoutFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = Number(env.FEED_HEAT_TIMEOUT_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : HN_TIMEOUT_MS
}

/** 追踪参数固定名单（前缀 `utm_` 之外全按全名匹配） */
const TRACKING_PARAMS = new Set(['ref', 'ref_src', 'fbclid', 'gclid', 'mc_cid', 'mc_eid'])

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)
}

/**
 * URL 归一化（仅 http/https）：
 * host 小写、去默认端口、去前导 `www.`、去 fragment、去末尾 `/`；
 * 丢弃追踪参数，其余 query 按参数名排序；协议不参与比较。
 *
 * 非法 / 非 http(s) → `null`（调用方按「不可比较」处理，不抛错——一个坏 URL 不该拖垮整轮）。
 */
export function normalizeUrlForMatch(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null

  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const port = url.port // URL 会把协议默认端口规整成空串
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')

  const params = [...url.searchParams.entries()]
    .filter(([name]) => !isTrackingParam(name))
    .sort(([aName, aValue], [bName, bValue]) => {
      if (aName !== bName) return aName < bName ? -1 : 1
      return aValue < bValue ? -1 : aValue > bValue ? 1 : 0
    })
  const query = new URLSearchParams(params).toString()

  return `${host}${port ? `:${port}` : ''}${path}${query ? `?${query}` : ''}`
}

export type HeatFetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>

export interface HeatLookupOptions {
  fetchImpl?: HeatFetchLike
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
}

/** `checked:false` = 查询失败，调用方不得写 `heat_checked_at`；`checked:true` + null = 查过、没有 */
export interface HeatLookupResult {
  heat: FeedHeat | null
  checked: boolean
}

interface AlgoliaHit {
  url?: unknown
  points?: unknown
  num_comments?: unknown
  created_at?: unknown
  objectID?: unknown
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 从 Algolia 命中里挑出「与原 URL 全等」的最佳一条。
 *
 * 同分规则按 spec 固定：points ↓ → comments ↓ → created_at ↑ → objectID ↑。
 */
export function pickBestHeatHit(itemUrl: string, hits: unknown): FeedHeat | null {
  if (!Array.isArray(hits)) return null
  const target = normalizeUrlForMatch(itemUrl)
  if (target === null) return null

  const exact: AlgoliaHit[] = []
  for (const raw of hits) {
    if (typeof raw !== 'object' || raw === null) continue
    const hit = raw as AlgoliaHit
    const hitUrl = asString(hit.url)
    if (!hitUrl) continue
    if (normalizeUrlForMatch(hitUrl) === target) exact.push(hit)
  }
  if (exact.length === 0) return null

  exact.sort((a, b) => {
    const points = asNumber(b.points) - asNumber(a.points)
    if (points !== 0) return points
    const comments = asNumber(b.num_comments) - asNumber(a.num_comments)
    if (comments !== 0) return comments
    const aCreated = Date.parse(asString(a.created_at)) || Number.MAX_SAFE_INTEGER
    const bCreated = Date.parse(asString(b.created_at)) || Number.MAX_SAFE_INTEGER
    if (aCreated !== bCreated) return aCreated - bCreated
    return asString(a.objectID).localeCompare(asString(b.objectID))
  })

  const best = exact[0]
  return { points: asNumber(best.points), comments: asNumber(best.num_comments) }
}

/**
 * 查一条 URL 的 HN 热度。超时 / 5xx / 429 → `checked:false`（不写 checked_at）。
 * 单条最多 1 次请求，不重试。
 */
export async function lookupHeat(
  itemUrl: string,
  options: HeatLookupOptions = {}
): Promise<HeatLookupResult> {
  const fetchImpl = options.fetchImpl ?? (fetch as HeatFetchLike)
  const timeoutMs = options.timeoutMs ?? heatTimeoutFromEnv(options.env ?? process.env)
  const query = `${HN_SEARCH_ENDPOINT}?query=${encodeURIComponent(itemUrl)}&restrictSearchableAttributes=url&tags=story&hitsPerPage=20`

  let res: Response
  try {
    res = await fetchImpl(query, { signal: AbortSignal.timeout(timeoutMs) })
  } catch {
    return { heat: null, checked: false }
  }

  if (!res.ok) {
    res.body?.cancel().catch(() => {})
    return { heat: null, checked: false }
  }

  try {
    const body = (await res.json()) as { hits?: unknown }
    return { heat: pickBestHeatHit(itemUrl, body.hits), checked: true }
  } catch {
    return { heat: null, checked: false }
  }
}

/**
 * 批量查询，并发上限 2（spec 排序契约：「单条最多 1 次请求，并发上限 2，不重试风暴」）。
 * 返回与输入同序的结果；调用方按 `checked` 决定是否写 `heat_checked_at`。
 */
export async function lookupHeatBatch<T extends { url: string }>(
  items: ReadonlyArray<T>,
  options: HeatLookupOptions = {}
): Promise<HeatLookupResult[]> {
  const results: HeatLookupResult[] = new Array(items.length)
  let next = 0

  async function worker(): Promise<void> {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await lookupHeat(items[index].url, options)
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(HEAT_CONCURRENCY, items.length) }, () => worker())
  )
  return results
}
