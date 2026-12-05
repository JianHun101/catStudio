import { describe, it, expect } from 'vitest'
import { FEED_SOURCES, enabledFeedSources, parseFeedSources } from './sources.js'

describe('feeds/sources —— 真实配置', () => {
  it('至少 6 个启用源；id 唯一；URL 全是 http(s)', () => {
    const enabled = enabledFeedSources()
    expect(enabled.length).toBeGreaterThanOrEqual(6)
    expect(new Set(FEED_SOURCES.map((s) => s.id)).size).toBe(FEED_SOURCES.length)
    for (const source of FEED_SOURCES) {
      expect(source.id).toMatch(/^[a-z0-9][a-z0-9-]*$/)
      expect(source.name.length).toBeGreaterThan(0)
      expect(source.url).toMatch(/^https?:\/\//)
    }
  })

  it('disabled 源保留在清单里，但不参与抓取', () => {
    const disabled = FEED_SOURCES.filter((s) => s.disabled === true)
    expect(disabled.map((s) => s.id)).toContain('arxiv-cv')
    expect(enabledFeedSources().some((s) => s.id === 'arxiv-cv')).toBe(false)
  })
})

describe('feeds/sources —— 配置校验（非法即抛）', () => {
  const valid = [{ id: 'a', name: 'A', url: 'https://example.com/rss' }]

  it('接受合法单源', () => {
    expect(parseFeedSources(valid)).toEqual(valid)
  })

  it('拒绝空清单', () => {
    expect(() => parseFeedSources([])).toThrow(/配置非法/)
  })

  it('拒绝重复 id', () => {
    expect(() => parseFeedSources([valid[0], { ...valid[0] }])).toThrow(/id 重复/)
  })

  it('拒绝非 http(s) URL（zod 的 url 会放行 ftp，必须再挡一道）', () => {
    expect(() => parseFeedSources([{ ...valid[0], url: 'ftp://example.com/rss' }])).toThrow(
      /不是 http\(s\)/
    )
  })

  it('拒绝缺字段 / 非法 id 形状', () => {
    expect(() => parseFeedSources([{ id: 'a', url: 'https://example.com' }])).toThrow(/配置非法/)
    expect(() => parseFeedSources([{ ...valid[0], id: 'A Bad Id' }])).toThrow(/配置非法/)
  })
})
