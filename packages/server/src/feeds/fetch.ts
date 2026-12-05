/**
 * 逐源抓取层（票 FD-1-S2）。
 *
 * 职责边界：
 * - **逐源隔离**：一个源失败只返回该源的错误，不抛给整轮汇总；
 * - **直连 → 镜像 → 失败**：`sources[].via` 记录实际通道（`direct` / `mirror` / `null`）；
 * - **解压后 5MB 上限**：`Content-Length` 只做预检（gzip 炸弹能绕过），真正的判据是
 *   流式累计的**解压后字节**（浏览器/Node `fetch` 自动解压）；
 * - **解码一次**：`decodeFeedBody` 在这里调用，返回字符串；扫描与解析共用它。
 *
 * 这里不做 XML 解析、不写库——那两层分别归 `parse.ts` / `digest.ts`，测试可以单独注入
 * 超时、500、超限 body 与 gzip 样本，不必真上网。
 */
import { MAX_FEED_BODY_BYTES, decodeFeedBody, FeedParseError } from './parse.js'
import type { FeedSource } from './sources.js'

/** 默认单源超时；`sources.json` 的 `timeoutMs` 优先，其次 `FEED_FETCH_TIMEOUT_MS` */
export const DEFAULT_FEED_FETCH_TIMEOUT_MS = 10_000

export class FeedFetchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FeedFetchError'
  }
}

/** 测试注入点：只需要 `fetch` 的最小子集，不依赖全局类型细节 */
export type FeedFetchLike = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> }
) => Promise<Response>

export interface FetchFeedOptions {
  fetchImpl?: FeedFetchLike
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
}

export interface FetchedFeed {
  text: string
  via: 'direct' | 'mirror'
}

function timeoutFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = Number(env.FEED_FETCH_TIMEOUT_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_FEED_FETCH_TIMEOUT_MS
}

function browserHeaders(): Record<string, string> {
  return {
    // 部分源（arXiv / Cloudflare 后面的站点）对默认 UA 返回 403；用普通浏览器 UA 探测
    'user-agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  }
}

/** 读取响应体，累计**解压后**字节；超限立即中止 */
async function readBodyWithinLimit(res: Response): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_FEED_BODY_BYTES) {
    throw new FeedFetchError(`body exceeds ${MAX_FEED_BODY_BYTES} bytes (content-length)`)
  }

  if (!res.body) {
    const buffer = new Uint8Array(await res.arrayBuffer())
    if (buffer.byteLength > MAX_FEED_BODY_BYTES) {
      throw new FeedFetchError(`body exceeds ${MAX_FEED_BODY_BYTES} bytes`)
    }
    return buffer
  }

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > MAX_FEED_BODY_BYTES) {
        throw new FeedFetchError(`body exceeds ${MAX_FEED_BODY_BYTES} bytes (decompressed)`)
      }
      chunks.push(value)
    }
  } finally {
    // 超限 / 解析前失败都取消剩余流，避免继续下载
    reader.cancel().catch(() => {})
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function fetchOne(url: string, timeoutMs: number, fetchImpl: FeedFetchLike): Promise<string> {
  let res: Response
  try {
    res = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: browserHeaders(),
    })
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new FeedFetchError(`timeout after ${timeoutMs}ms`)
    }
    throw new FeedFetchError(err instanceof Error ? err.message : String(err))
  }

  if (!res.ok) {
    // 消费/丢弃 body，避免连接悬挂；错误里带状态码供页面显示
    res.body?.cancel().catch(() => {})
    throw new FeedFetchError(`HTTP ${res.status}`)
  }

  const bytes = await readBodyWithinLimit(res)
  try {
    return decodeFeedBody(bytes)
  } catch (err) {
    if (err instanceof FeedParseError) throw err
    throw new FeedFetchError(err instanceof Error ? err.message : String(err))
  }
}

/**
 * 抓一个源：直连失败才尝试 `source.mirror`；两条通道都失败 → 抛 `FeedFetchError`。
 *
 * 返回的字符串**未解析**——调用方接着 `parseFeed(text)`，扫描与解析吃同一个变量。
 */
export async function fetchFeedSource(
  source: FeedSource,
  options: FetchFeedOptions = {}
): Promise<FetchedFeed> {
  const fetchImpl = options.fetchImpl ?? (fetch as FeedFetchLike)
  const timeoutMs =
    source.timeoutMs ?? options.timeoutMs ?? timeoutFromEnv(options.env ?? process.env)

  const directError = await fetchOne(source.url, timeoutMs, fetchImpl).then(
    (text) => ({ text, error: null as string | null }),
    (err: unknown) => ({ text: '', error: err instanceof Error ? err.message : String(err) })
  )
  if (directError.error === null) {
    return { text: directError.text, via: 'direct' }
  }

  if (source.mirror) {
    const mirrorError = await fetchOne(source.mirror, timeoutMs, fetchImpl).then(
      (text) => ({ text, error: null as string | null }),
      (err: unknown) => ({ text: '', error: err instanceof Error ? err.message : String(err) })
    )
    if (mirrorError.error === null) {
      return { text: mirrorError.text, via: 'mirror' }
    }
    throw new FeedFetchError(`direct: ${directError.error}; mirror: ${mirrorError.error}`)
  }

  throw new FeedFetchError(directError.error)
}
