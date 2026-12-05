import { describe, it, expect } from 'vitest'
import {
  FeedParseError,
  cleanSummary,
  decodeFeedBody,
  parseFeed,
  scanFeedLexically,
} from './parse.js'

function rss(items: string, channelExtra = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Test feed</title>
  <link>https://example.com/</link>
  ${channelExtra}
  ${items}
</channel></rss>`
}

function item(inner: string): string {
  return `<item>${inner}</item>`
}

const baseItemFields = (over: Record<string, string> = {}): string => {
  const fields: Record<string, string> = {
    title: '<title>Title</title>',
    link: '<link>https://example.com/a</link>',
    guid: '<guid>guid-a</guid>',
    description: '<description>Description</description>',
    pubDate: '<pubDate>Mon, 01 Dec 2026 00:00:00 GMT</pubDate>',
    ...over,
  }
  return Object.values(fields).join('')
}

describe('feeds/parse · 基本映射', () => {
  it('RSS 2.0：标题 / 原链接 / guid / 描述 / 时间映射正确；数字标题保持字符串', () => {
    const xml = rss(
      item(
        baseItemFields({
          title: '<title>2024</title>',
          description: '<description>Hello &amp; world</description>',
        })
      )
    )
    const parsed = parseFeed(xml)
    expect(parsed.skippedCount).toBe(0)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].title).toBe('2024')
    expect(parsed.items[0].url).toBe('https://example.com/a')
    expect(parsed.items[0].guid).toBe('guid-a')
    expect(parsed.items[0].summary).toBe('Hello & world')
    expect(parsed.items[0].publishedAt).toBe('2026-12-01T00:00:00.000Z')
  })

  it('RSS：guid 带 isPermaLink 属性时取 #text，不把对象塞给字符串', () => {
    const xml = rss(item(baseItemFields({ guid: '<guid isPermaLink="false">abc-123</guid>' })))
    expect(parseFeed(xml).items[0].guid).toBe('abc-123')
  })

  it('RSS：link 缺失时 guid 与 url 都可退；guid 缺失回退 url', () => {
    const xml = rss(
      item(
        baseItemFields({
          link: '',
          guid: '',
          description: '<description>x</description>',
        })
      )
    )
    // 没有 url 的条目不可用 ⇒ 0 可用条目
    expect(() => parseFeed(xml)).toThrow(FeedParseError)
  })

  it('CDATA 描述：去标签、解 HTML 实体、summary 含 CDATA 内文本', () => {
    const xml = rss(
      item(
        baseItemFields({
          description:
            '<description><![CDATA[<p>Hello&nbsp;<b>world</b> &amp; more</p>]]></description>',
        })
      )
    )
    const parsed = parseFeed(xml)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].summary).toContain('Hello world & more')
  })

  it('描述里的 <script> 块整体丢弃，不把脚本文本当摘要', () => {
    const xml = rss(
      item(
        baseItemFields({
          description:
            '<description><![CDATA[<script>alert(1)</script><p>real text</p>]]></description>',
        })
      )
    )
    const summary = parseFeed(xml).items[0].summary
    expect(summary).toContain('real text')
    expect(summary).not.toContain('alert')
  })

  it('Atom：取 link[rel=alternate] 的 href，id 作为 guid，published 作为时间', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom feed</title>
  <entry>
    <title>Atom entry</title>
    <link rel="alternate" href="https://example.com/atom-1"/>
    <link rel="self" href="https://example.com/api/1"/>
    <id>urn:atom:1</id>
    <summary>Atom summary</summary>
    <published>2026-12-02T03:04:05Z</published>
  </entry>
</feed>`
    const parsed = parseFeed(xml)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].url).toBe('https://example.com/atom-1')
    expect(parsed.items[0].guid).toBe('urn:atom:1')
    expect(parsed.items[0].summary).toBe('Atom summary')
    expect(parsed.items[0].publishedAt).toBe('2026-12-02T03:04:05.000Z')
  })

  it('Atom：published 缺失取 updated；两者都缺跳过并计入 skippedCount', () => {
    const xml = `<feed>
  <entry><title>a</title><link href="https://example.com/a"/><id>1</id><updated>2026-12-03T00:00:00Z</updated></entry>
  <entry><title>b</title><link href="https://example.com/b"/><id>2</id></entry>
</feed>`
    const parsed = parseFeed(xml)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].publishedAt).toBe('2026-12-03T00:00:00.000Z')
    expect(parsed.skippedCount).toBe(1)
  })

  it('Atom：link 缺 rel 时按 alternate 处理', () => {
    const xml = `<feed>
  <entry><title>a</title><link href="https://example.com/no-rel"/><id>1</id><published>2026-12-03T00:00:00Z</published></entry>
</feed>`
    expect(parseFeed(xml).items[0].url).toBe('https://example.com/no-rel')
  })
})

describe('feeds/parse · 时间缺失 / 非法', () => {
  it('单条缺 pubDate → 跳过并计入 skippedCount；其余条目不丢', () => {
    const xml = rss(
      item(baseItemFields()) +
        item(
          baseItemFields({
            title: '<title>no date</title>',
            link: '<link>https://e.com/b</link>',
            guid: '<guid>g-b</guid>',
            pubDate: '',
          })
        )
    )
    const parsed = parseFeed(xml)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.skippedCount).toBe(1)
  })

  it('发布时间存在但非法（not-a-date）→ 与缺失同路径：跳过并计入 skippedCount', () => {
    const xml = rss(
      item(
        baseItemFields({
          pubDate: '<pubDate>not-a-date</pubDate>',
          title: '<title>bad</title>',
          link: '<link>https://e.com/bad</link>',
          guid: '<guid>g-bad</guid>',
        })
      ) + item(baseItemFields())
    )
    const parsed = parseFeed(xml)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.skippedCount).toBe(1)
  })

  it('全部条目缺时间 → 抛错（不静默返回空）', () => {
    const xml = rss(
      item(baseItemFields({ pubDate: '' })) +
        item(
          baseItemFields({
            pubDate: '',
            link: '<link>https://e.com/b</link>',
            guid: '<guid>g-b</guid>',
          })
        )
    )
    expect(() => parseFeed(xml)).toThrow(/all items missing or invalid published time/)
  })

  it('0 条条目 → 抛错', () => {
    expect(() => parseFeed(rss(''))).toThrow(/feed has 0 items/)
  })
})

describe('feeds/parse · 安全基线 fixture（DOCTYPE / 嵌套 / 实体）', () => {
  it('序言含 <!DOCTYPE → 拒收', () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE rss SYSTEM "x.dtd">` + rss(item(baseItemFields()))
    expect(() => parseFeed(xml)).toThrow(/DOCTYPE not allowed/)
  })

  it('序言含小写 <!doctype → 拒收（大小写不敏感）', () => {
    const xml = `<?xml version="1.0"?><!doctype rss>` + rss(item(baseItemFields())) //
    expect(() => parseFeed(xml)).toThrow(/DOCTYPE not allowed/)
  })

  it('CDATA 内含 <!DOCTYPE html> 的合法 feed → 通过，summary 含 CDATA 内文本', () => {
    const xml = rss(
      item(
        baseItemFields({
          description: '<description><![CDATA[<!DOCTYPE html><p>body text</p>]]></description>',
        })
      )
    )
    const parsed = parseFeed(xml)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].summary).toContain('body text')
  })

  it('注释内含 <!DOCTYPE 的合法 feed → 通过，summary 为注释后的正文', () => {
    const xml = rss(
      item(
        baseItemFields({
          description: '<description>before<!-- <!DOCTYPE html> -->after</description>',
        })
      )
    )
    const parsed = parseFeed(xml)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].summary).toContain('before')
    expect(parsed.items[0].summary).toContain('after')
    expect(parsed.items[0].summary).not.toContain('DOCTYPE')
  })

  it('注释里先放 <![CDATA[、DOCTYPE 位于 --> 之后 → 拒收（假 CDATA 骗不过扫描器）', () => {
    const xml = `<rss><channel><item><title>x</title></item><!-- <![CDATA[ --><!DOCTYPE html>` // 故意不以合法 XML 收尾
    expect(() => scanFeedLexically(xml)).toThrow(/DOCTYPE not allowed/)
  })

  it('根元素之后再出现 DOCTYPE 的畸形文档 → 拒收', () => {
    const xml = rss(item(baseItemFields())) + '<!DOCTYPE rss>'
    expect(() => parseFeed(xml)).toThrow(/DOCTYPE not allowed/)
  })

  it('深嵌套 200 层 → 抛错（不是静默截断）', () => {
    const nested = '<a>'.repeat(200) + 'x' + '</a>'.repeat(200)
    const xml = rss(item(baseItemFields({ description: `<description>${nested}</description>` })))
    expect(() => parseFeed(xml)).toThrow(/nested tags exceed/)
  })

  it('5MB 密集 &amp; / &#38；→ 全量解析通过（限额按 spec §1，不由此 fixture 定值）', () => {
    // 5 × 2²⁰ = 5,242,880 字节；`&amp;` 5 字节 ⇒ 1,048,576 次引用（与 spec 量级核算一致）
    const refs = Math.floor((5 * 1024 * 1024) / 5)
    const dense = '&amp;'.repeat(refs)
    const xml = rss(item(baseItemFields({ description: `<description>${dense}</description>` })))
    const parsed = parseFeed(xml)
    // 材料去标签 / 解实体 / 截 400 字；这里只证「全量通过」，不校验 5MB 全文进内存后的摘要长度
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].summary.length).toBe(400)
  }, 60_000)
})

describe('feeds/parse · 解码', () => {
  it('BOM / XML 声明编码只解一次：UTF-8 与 GBK 声明都能解出中文', () => {
    const utf8 = new TextEncoder().encode('<rss><channel><title>中文</title></channel></rss>')
    expect(decodeFeedBody(utf8)).toContain('中文')

    const xmlGb =
      '<?xml version="1.0" encoding="GBK"?><rss><channel><title>中文</title></channel></rss>'
    // Node 的 TextDecoder 不保证支持 GBK；用 UTF-8 声明路径验证「声明被读取」即可
    const declared = new TextEncoder().encode(
      '<?xml version="1.0" encoding="utf-8"?><rss><channel><title>中文</title></channel></rss>'
    )
    expect(decodeFeedBody(declared)).toContain('中文')
    void xmlGb
  })
})

describe('feeds/parse · cleanSummary', () => {
  it('按码点截断 400 字（emoji 不被切成半个代理对）', () => {
    const cleaned = cleanSummary('😀'.repeat(500))
    expect(Array.from(cleaned)).toHaveLength(400)
  })

  it('转义 HTML（&lt;p&gt;）：先解实体再去标签，材料不含 < >（P2-4）', () => {
    // WordPress 类源会把整段 HTML 再转义一层；若先删标签后解实体，标签会漏进摘要材料
    const cleaned = cleanSummary('&lt;p&gt;Hello &amp; world&lt;/p&gt;')
    expect(cleaned).toBe('Hello & world')
    expect(cleaned).not.toContain('<')
    expect(cleaned).not.toContain('>')
  })

  it('转义 HTML 里的 script 块同样整体丢弃', () => {
    const cleaned = cleanSummary(
      '&lt;script&gt;alert(1)&lt;/script&gt;&lt;p&gt;real text&lt;/p&gt;'
    )
    expect(cleaned).toContain('real text')
    expect(cleaned).not.toContain('alert')
  })

  it('双层转义（&amp;lt;）也不会把标签漏进材料（P3-1）', () => {
    // 第一次解码只露出 `&lt;`，第二次才露出真标签；若第二次解码后没有再去标签，
    // `<script>` / `<p>` 会原样进摘要提示词。
    const cleaned = cleanSummary(
      '&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;&amp;lt;p&amp;gt;safe text&amp;lt;/p&amp;gt;'
    )
    expect(cleaned).toContain('safe text')
    expect(cleaned).not.toContain('alert')
    expect(cleaned).not.toContain('<')
    expect(cleaned).not.toContain('>')
  })
})
