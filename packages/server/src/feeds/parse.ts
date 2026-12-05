/**
 * RSS 2.0 / Atom 解析层（票 FD-1-S2）。
 *
 * 输入是**已解码的字符串**（fetch 层按 BOM / XML 声明定编码后只解一次）；本模块负责：
 * 1. 四态词法扫描 `<!DOCTYPE`（TEXT / COMMENT / CDATA / PI）——只在 TEXT 态拒收，
 *    CDATA / 注释里的 `<!DOCTYPE html>` 是正文，不是 DTD（见 spec 安全基线 §2）；
 * 2. 根标签自动判 RSS 2.0 / Atom，映射标题 / 原链接 / 去重键 / 发布时间；
 * 3. 源描述清洗（去 HTML 标签、解实体、截 400 字）；**摘要是搬运材料，不调模型**；
 * 4. 时间缺失或非法 → 跳过该条并计入 `skippedCount`；全部条目都缺时间 → 抛错
 *    （不静默返回空）；0 条有内容 → 抛错。
 *
 * 嵌套深度在扫描器里**自己数**（`MAX_NESTED_TAGS`），不依赖解析器是抛错还是静默截断：
 * spec §6 要求 200 层 fixture 必须失败，而 `maxNestedTags` 的实际行为要先实测——两条
 * 一起写死，行为就不随库版本漂移。
 */
import { XMLParser } from 'fast-xml-parser'

/** 解压后响应体上限（5 × 2²⁰；Content-Length 只做预检，见 fetch.ts） */
export const MAX_FEED_BODY_BYTES = 5 * 1024 * 1024

/** 源描述材料截断长度（spec 摘要契约「截 400 字」） */
export const SUMMARY_MATERIAL_MAX_CHARS = 400
/** 材料短于该值 → `empty`，不调用模型 */
export const SUMMARY_MATERIAL_MIN_CHARS = 20
/** 嵌套深度上限（spec 安全基线 §1 冻结值 32） */
export const MAX_NESTED_TAGS = 32

export class FeedParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FeedParseError'
  }
}

export interface ParsedFeedItem {
  guid: string
  title: string
  url: string
  /** 已清洗、截断的源描述材料（落 `feed_items.summary` 列，不是中文摘要） */
  summary: string
  /** ISO 8601；缺时间/非法时间的条目不在这里出现 */
  publishedAt: string
}

export interface ParsedFeed {
  items: ParsedFeedItem[]
  /** 因缺发布时间 / 时间非法而跳过的条数（`sources[].skippedCount`） */
  skippedCount: number
}

const parser = new XMLParser({
  // 默认 true 会丢 Atom <link href>，原链接契约直接失效
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // 默认 true 走 strnum，"2024" 会变 number，撞 z.string()
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: {
    enabled: true, // 禁止 false：会连 &amp; 一起禁
    maxEntitySize: 10_000,
    maxTotalExpansions: 2_000_000,
    maxExpandedLength: 10_000_000,
    maxEntityCount: 2_000_000,
    // maxExpansionDepth 不设：5.12.1 注释写明 reserved for future use
  },
  maxNestedTags: MAX_NESTED_TAGS,
  isArray: (name) => name === 'item' || name === 'entry' || name === 'link',
})

/** 常见 HTML 命名实体（XML 解析器只解 XML 实体；CDATA 里的 HTML 实体要自己解） */
const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
}

/** 解码 HTML 实体（命名 + 十进制/十六进制数字引用）；未知实体原样保留 */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole
      try {
        return String.fromCodePoint(code)
      } catch {
        return whole
      }
    }
    return HTML_ENTITIES[body.toLowerCase()] ?? whole
  })
}

/**
 * 源描述清洗：**先解一次实体**（把 `&lt;p&gt;` 还原成真标签）→ 去 script/style 块 →
 * 去标签 → **再解一次实体**（把 `&amp;` 等正文实体还原）→ 折叠空白 → 截 400 字。
 *
 * 顺序不能反：先删标签再解实体时，转义 HTML（`&lt;p&gt;Hello&lt;/p&gt;`）会在标签已被
 * 删光之后才变成 `<p>Hello</p>`，标签直接漏进摘要材料（spec 要求「去 HTML 标签、解码
 * 实体、截 400 字」）。二次解码是必要的：第一次解码只负责暴露转义标签，正文实体要等
 * 标签清掉后再解，避免解码出的 `<` 又被当成标签。
 *
 * 截断按**码点**数（`Array.from`）而不是 UTF-16 长度：中文与 emoji 混合时
 * `slice(0, 400)` 可能把代理对切成半个字符。
 */
export function cleanSummary(raw: string): string {
  const decodedOnce = decodeHtmlEntities(raw)
  const withoutBlocks = decodedOnce.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
  const withoutTags = withoutBlocks.replace(/<[^>]*>/g, ' ')
  const decoded = decodeHtmlEntities(withoutTags)
  const collapsed = decoded.replace(/\s+/g, ' ').trim()
  return Array.from(collapsed).slice(0, SUMMARY_MATERIAL_MAX_CHARS).join('')
}

/** 源描述材料是否足够生成摘要（<20 字 → `empty`，不调模型） */
export function hasEnoughSummaryMaterial(summary: string): boolean {
  return Array.from(summary).length >= SUMMARY_MATERIAL_MIN_CHARS
}

/**
 * 按 BOM / XML 声明定编码，解码一次。
 *
 * 只解一次是硬要求：扫描与 `parser.parse()` 必须吃**同一个字符串变量**，
 * 两处各解一次且参数不同就是自造词法分叉（spec 安全基线 §2）。
 */
export function decodeFeedBody(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  }

  // XML 声明里的 encoding（只看前 256 字节；声明一定在文件头）
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(256, bytes.length)))
  const declared = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]
  if (declared) {
    try {
      return new TextDecoder(declared).decode(bytes)
    } catch {
      // 未知编码名：退回 UTF-8（不因源写错编码名就整源失败）
    }
  }
  return new TextDecoder('utf-8').decode(bytes)
}

/**
 * 四态词法扫描：命中 TEXT 态的 `<!DOCTYPE` 即拒收；同时累计标签嵌套深度。
 *
 * 跳过 `<!-- -->`、`<![CDATA[ ]]>`、`<? ?>` 三种区间；`<` 后不是这些前缀时按标签计深度。
 * 自闭合标签（`<x/>`）不增深度；`</x>` 减深度（钳到 0，畸形结束标签不让计数变负）。
 */
export function scanFeedLexically(xml: string): void {
  type State = 'text' | 'comment' | 'cdata' | 'pi'
  let state: State = 'text'
  let depth = 0
  let i = 0

  while (i < xml.length) {
    if (state === 'text') {
      if (xml.startsWith('<!--', i)) {
        state = 'comment'
        i += 4
        continue
      }
      if (xml.startsWith('<![CDATA[', i)) {
        state = 'cdata'
        i += 9
        continue
      }
      if (xml.startsWith('<?', i)) {
        state = 'pi'
        i += 2
        continue
      }
      if (xml.startsWith('<!', i)) {
        // 只允许注释 / CDATA / PI 三种 `<!` 前缀；DOCTYPE（大小写不敏感）一律拒收
        if (/^<!doctype/i.test(xml.slice(i, i + 9))) {
          throw new FeedParseError('DOCTYPE not allowed')
        }
        i += 2
        continue
      }
      if (xml[i] === '<') {
        if (xml[i + 1] === '/') {
          depth = Math.max(0, depth - 1)
          const end = xml.indexOf('>', i)
          i = end < 0 ? xml.length : end + 1
          continue
        }
        // 开始标签：找 `>`，途中若以 `/>` 结束则不增深度
        let j = i + 1
        let quoted: string | null = null
        while (j < xml.length) {
          const ch = xml[j]
          if (quoted) {
            if (ch === quoted) quoted = null
          } else if (ch === '"' || ch === "'") {
            quoted = ch
          } else if (ch === '>') {
            break
          }
          j += 1
        }
        if (j >= xml.length) {
          // 未闭合的 `<`：交给解析器报错，扫描到此为止
          i += 1
          continue
        }
        const selfClosing = xml[j - 1] === '/'
        if (!selfClosing) {
          depth += 1
          if (depth > MAX_NESTED_TAGS) {
            throw new FeedParseError(`nested tags exceed ${MAX_NESTED_TAGS}`)
          }
        }
        i = j + 1
        continue
      }
      i += 1
      continue
    }

    if (state === 'comment') {
      const end = xml.indexOf('-->', i)
      if (end < 0) return
      state = 'text'
      i = end + 3
      continue
    }
    if (state === 'cdata') {
      const end = xml.indexOf(']]>', i)
      if (end < 0) return
      state = 'text'
      i = end + 3
      continue
    }
    // pi
    const end = xml.indexOf('?>', i)
    if (end < 0) return
    state = 'text'
    i = end + 2
  }
}

type XmlNode = Record<string, unknown>

function isNode(value: unknown): value is XmlNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 取文本：字符串原样；`{ '#text': 'x' }` 取 `#text`；数组取第一个；其余 → '' */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return textOf(value[0])
  if (isNode(value)) {
    if (value['#text'] !== undefined) return textOf(value['#text'])
    return ''
  }
  return ''
}

/** 数组化（虽然 `isArray` 已把 item/entry/link 固定为数组，仍兜底手写节点） */
function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

const HTTP_URL_RE = /^https?:\/\//i

/** RSS `<link>`：isArray 后取第一个；`<link>` 带属性时取 `#text` */
function rssLink(item: XmlNode): string {
  const link = asArray(item.link as unknown)[0]
  return textOf(link).trim()
}

/** Atom `<link>`：`rel=alternate`；缺 `rel` 时默认即 alternate；只收 href 属性 */
function atomLink(entry: XmlNode): string {
  const links = asArray(entry.link as unknown)
  const alternate = links.find((l) => {
    if (!isNode(l)) return false
    const rel = typeof l['@_rel'] === 'string' ? l['@_rel'] : 'alternate'
    return rel === 'alternate'
  })
  return isNode(alternate) && typeof alternate['@_href'] === 'string'
    ? alternate['@_href'].trim()
    : ''
}

/** 取时间：返回 null = 缺失或非法（两条走同一路径，计入 skippedCount） */
function parsePublishedAt(raw: unknown): string | null {
  const text = textOf(raw).trim()
  if (!text) return null
  const ms = Date.parse(text)
  if (Number.isNaN(ms)) return null
  return new Date(ms).toISOString()
}

interface RawEntry {
  title: string
  url: string
  guid: string
  description: string
  published: unknown
}

function mapRssEntry(entry: XmlNode): RawEntry {
  const url = rssLink(entry)
  const guidRaw = entry.guid
  const guid = textOf(guidRaw).trim() || url
  const description = textOf(entry.description ?? entry['content:encoded'])
  return { title: textOf(entry.title).trim(), url, guid, description, published: entry.pubDate }
}

function mapAtomEntry(entry: XmlNode): RawEntry {
  const url = atomLink(entry)
  const id = textOf(entry.id).trim()
  const description = textOf(entry.summary ?? entry.content)
  return {
    title: textOf(entry.title).trim(),
    url,
    guid: id || url,
    description,
    // published 缺失才取 updated；两者都缺 → 跳过（禁止抓取时刻兜底）
    published: entry.published ?? entry.updated,
  }
}

/**
 * 解析一份 feed。
 *
 * @param xml 已解码字符串（`decodeFeedBody` 的产物，扫描与解析共用同一个变量）
 * @throws FeedParseError 含 DOCTYPE / 嵌套超限 / 0 条有内容 / 全部条目缺时间
 */
export function parseFeed(xml: string): ParsedFeed {
  scanFeedLexically(xml)

  let parsed: unknown
  try {
    parsed = parser.parse(xml)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new FeedParseError(`XML parse failed: ${message}`)
  }
  if (!isNode(parsed)) throw new FeedParseError('XML parse failed: empty document')

  const rssRoot = isNode(parsed.rss) ? parsed.rss : isNode(parsed.RSS) ? parsed.RSS : undefined
  const rssChannel = rssRoot && isNode(rssRoot.channel) ? rssRoot.channel : undefined
  const atomRoot = isNode(parsed.feed) ? parsed.feed : undefined

  const isAtom = atomRoot !== undefined && rssChannel === undefined
  const rawEntries = isAtom
    ? asArray(atomRoot.entry as unknown)
    : asArray(rssChannel?.item as unknown)

  if (rawEntries.length === 0) {
    throw new FeedParseError('feed has 0 items')
  }

  const items: ParsedFeedItem[] = []
  let skippedCount = 0

  for (const raw of rawEntries) {
    if (!isNode(raw)) continue
    const entry = isAtom ? mapAtomEntry(raw) : mapRssEntry(raw)
    const publishedAt = parsePublishedAt(entry.published)
    if (publishedAt === null) {
      skippedCount += 1
      continue
    }
    if (!HTTP_URL_RE.test(entry.url)) {
      // 没有可点的原链接 = 该条不可用；不计入 skippedCount（那是时间语义）
      continue
    }
    items.push({
      guid: entry.guid,
      title: entry.title || entry.url,
      url: entry.url,
      summary: cleanSummary(entry.description),
      publishedAt,
    })
  }

  if (items.length === 0) {
    if (skippedCount === rawEntries.length) {
      throw new FeedParseError('all items missing or invalid published time')
    }
    throw new FeedParseError('feed has 0 usable items (missing url)')
  }

  return { items, skippedCount }
}
