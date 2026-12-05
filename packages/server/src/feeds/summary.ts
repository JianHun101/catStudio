/**
 * 本地摘要 worker（票 FD-1-S2）。
 *
 * 契约要点：
 * - 默认模型 `qwen3.8:27b`（Ollama `/api/chat`，`stream:false`），`FEED_SUMMARY_MODEL` 可覆盖；
 * - **异步**：条目先落库，worker 只更新 `summary_zh` / `summary_status` 两列；
 * - **失败隔离**：单条超时 / 报错只把该条置 `failed`，不阻塞入库、不改 `status:'ready'`；
 * - **幂等**：`queued` / `in-flight` 集合保证同一日期连点两次「补摘要」第二次 `queued:0`，
 *   且不产生第二次模型调用；
 * - **只补 pending/failed**：`ready` / `empty` 不入队，`updateFeedSummary` 的 WHERE 再兜一层；
 * - 空材料（<20 字）**零请求**直接置 `empty`（含 FD-2 之前的老数据）。
 *
 * 默认并发 2：后台任务不赶时间，2 路已能把 27b 压到十分钟量级，不必抢显存。
 */
import { createLogger } from '../logger.js'
import { messageOf } from '../utils.js'
import { hasEnoughSummaryMaterial } from './parse.js'
import {
  getFeedItemById,
  getSummaryCandidateItems,
  updateFeedSummary,
  type FeedItemRow,
} from './store.js'
import {
  INSUFFICIENT_MATERIAL_SENTINEL,
  SUMMARY_SYSTEM_PROMPT,
  buildSummaryRequest,
  buildSummaryUserMessage,
} from './summary-prompt.js'

const log = createLogger('feeds')

export const DEFAULT_SUMMARY_MODEL = 'qwen3.8:27b'
export const DEFAULT_SUMMARY_BASE_URL = 'http://127.0.0.1:11434'
export const DEFAULT_SUMMARY_TIMEOUT_MS = 180_000
export const DEFAULT_SUMMARY_CONCURRENCY = 2
/** 摘要正文上限（spec：≤120 字） */
export const SUMMARY_MAX_CHARS = 120

export type SummaryFetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }
) => Promise<Response>

export interface SummaryOptions {
  fetchImpl?: SummaryFetchLike
  model?: string
  baseUrl?: string
  timeoutMs?: number
  concurrency?: number
  env?: NodeJS.ProcessEnv
}

/** 已在队列 / 正在跑的条目 id（幂等集合；模块级，测试用 `__test_resetSummaryWorker` 清） */
const queued = new Set<number>()
const inFlight = new Set<number>()
let drainPromise: Promise<void> | null = null

function envSummary(env: NodeJS.ProcessEnv): Required<Omit<SummaryOptions, 'fetchImpl' | 'env'>> {
  const model = env.FEED_SUMMARY_MODEL?.trim() || DEFAULT_SUMMARY_MODEL
  const baseUrl = (env.FEED_SUMMARY_BASE_URL?.trim() || DEFAULT_SUMMARY_BASE_URL).replace(
    /\/+$/,
    ''
  )
  const timeoutRaw = Number(env.FEED_SUMMARY_TIMEOUT_MS)
  const timeoutMs =
    Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_SUMMARY_TIMEOUT_MS
  const concurrencyRaw = Number(env.FEED_SUMMARY_CONCURRENCY)
  const concurrency =
    Number.isFinite(concurrencyRaw) && concurrencyRaw > 0
      ? Math.min(8, Math.floor(concurrencyRaw))
      : DEFAULT_SUMMARY_CONCURRENCY
  return { model, baseUrl, timeoutMs, concurrency }
}

/** 去掉模型可能自带的引号 / 换行；超过 120 字按码点截断 */
function normalizeModelOutput(raw: string): string {
  const text = raw
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim()
  return Array.from(text).slice(0, SUMMARY_MAX_CHARS).join('')
}

async function requestSummary(
  row: FeedItemRow,
  options: SummaryOptions
): Promise<{ status: 'ready' | 'failed' | 'empty'; summaryZh: string | null }> {
  if (!hasEnoughSummaryMaterial(row.summary)) {
    // 老数据（FD-2 之前 pending + 空材料）必须先复核，不能对空材料发模型请求
    return { status: 'empty', summaryZh: null }
  }

  const request = buildSummaryRequest({
    title: row.title,
    sourceName: row.source_name,
    summary: row.summary,
  })
  const env = envSummary(options.env ?? process.env)
  const model = options.model ?? env.model
  const baseUrl = options.baseUrl ?? env.baseUrl
  const timeoutMs = options.timeoutMs ?? env.timeoutMs
  const fetchImpl = options.fetchImpl ?? (fetch as SummaryFetchLike)

  let res: Response
  try {
    res = await fetchImpl(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
          { role: 'user', content: buildSummaryUserMessage(request) },
        ],
        stream: false,
        // qwen3.5 / 27b 默认会先输出大段 thinking；不关掉会吃满 num_predict，
        // 最终 content 为空 → 全部误判 failed。摘要只要成品，不要思考过程。
        think: false,
        options: { temperature: 0.1, num_predict: 300 },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    log.warn('摘要请求失败（条目不阻塞）', { id: row.id, error: messageOf(err) })
    return { status: 'failed', summaryZh: null }
  }

  if (!res.ok) {
    res.body?.cancel().catch(() => {})
    log.warn('摘要请求非 2xx（条目不阻塞）', { id: row.id, status: res.status })
    return { status: 'failed', summaryZh: null }
  }

  let content: string
  try {
    const body = (await res.json()) as { message?: { content?: unknown } }
    content = typeof body.message?.content === 'string' ? body.message.content : ''
  } catch (err) {
    log.warn('摘要响应不是合法 JSON（条目不阻塞）', { id: row.id, error: messageOf(err) })
    return { status: 'failed', summaryZh: null }
  }

  const normalized = normalizeModelOutput(content)
  if (normalized.startsWith(INSUFFICIENT_MATERIAL_SENTINEL)) {
    return { status: 'empty', summaryZh: null }
  }
  if (normalized.length === 0) {
    // 空串 ready 是契约反例：必须落 failed，不能写空串 ready
    return { status: 'failed', summaryZh: null }
  }
  return { status: 'ready', summaryZh: normalized }
}

async function processOne(id: number, options: SummaryOptions): Promise<void> {
  try {
    const row = getFeedItemById(id)
    if (!row) return
    if (row.summary_status !== 'pending' && row.summary_status !== 'failed') return
    const result = await requestSummary(row, options)
    updateFeedSummary(id, result.status, result.summaryZh)
  } catch (err) {
    // worker 内部异常也不能把条目卡在 in-flight：落 failed，页面可补
    log.error('摘要 worker 异常', { id, error: messageOf(err) })
    try {
      updateFeedSummary(id, 'failed', null)
    } catch {
      // DB 也坏了：保留原状，不吞掉主错误
    }
  }
}

async function drain(options: SummaryOptions): Promise<void> {
  const env = envSummary(options.env ?? process.env)
  const concurrency = options.concurrency ?? env.concurrency
  while (queued.size > 0) {
    const batch = [...queued].slice(0, concurrency)
    for (const id of batch) {
      queued.delete(id)
      inFlight.add(id)
    }
    await Promise.all(
      batch.map(async (id) => {
        try {
          await processOne(id, options)
        } finally {
          inFlight.delete(id)
        }
      })
    )
  }
}

/**
 * 把某日 `pending` / `failed` 的条目加入摘要队列，返回**本次新入队**条数。
 * 已在队列 / 正在跑的条目不重复入队（连点第二次返回 0，模型调用不增）。
 */
export function enqueueSummaryRun(date: string, options: SummaryOptions = {}): number {
  const candidates = getSummaryCandidateItems(date)
  let added = 0
  for (const row of candidates) {
    if (queued.has(row.id) || inFlight.has(row.id)) continue
    queued.add(row.id)
    added += 1
  }
  if (added > 0 && drainPromise === null) {
    enqueueDrain(options)
  }
  return added
}

function enqueueDrain(options: SummaryOptions): void {
  if (drainPromise !== null) return
  drainPromise = drain(options)
    .catch((err) => {
      log.error('摘要队列异常结束', { error: messageOf(err) })
    })
    .finally(() => {
      drainPromise = null
      if (queued.size > 0) enqueueDrain(options)
    })
}

/** 测试 / CLI 用：等当前摘要队列跑完（没有在跑 → 立即 resolve） */
export async function __flushSummaries(): Promise<void> {
  while (drainPromise !== null) {
    await drainPromise
  }
}

/** 测试用：清空模块级队列状态（用例间隔离） */
export function __test_resetSummaryWorker(): void {
  queued.clear()
  inFlight.clear()
  drainPromise = null
}
