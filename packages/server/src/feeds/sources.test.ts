import { describe, it, expect } from 'vitest'
import {
  FEED_SOURCES,
  disabledFeedSourceCount,
  enabledFeedSources,
  parseFeedSources,
} from './sources.js'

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

  it('disabled 源保留在清单里，但不参与抓取；disabledCount 只数它们', () => {
    const disabled = FEED_SOURCES.filter((s) => s.disabled === true)
    expect(disabled.map((s) => s.id)).toContain('arxiv-cv')
    expect(enabledFeedSources().some((s) => s.id === 'arxiv-cv')).toBe(false)
    expect(disabledFeedSourceCount()).toBe(disabled.length)
  })

  it('arXiv 配了 20s 单源超时（实测 12s，不能用统一 10s）', () => {
    expect(FEED_SOURCES.find((s) => s.id === 'arxiv-cl')?.timeoutMs).toBe(20000)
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

  it('接受可选 mirror / timeoutMs；mirror 也必须是 http(s)', () => {
    const withExtras = [{ ...valid[0], mirror: 'https://mirror.example.com/rss', timeoutMs: 20000 }]
    expect(parseFeedSources(withExtras)).toEqual(withExtras)
    expect(() =>
      parseFeedSources([{ ...valid[0], mirror: 'ftp://mirror.example.com/rss' }])
    ).toThrow(/mirror 不是 http\(s\)/)
    expect(() => parseFeedSources([{ ...valid[0], timeoutMs: 0 }])).toThrow(/配置非法/)
  })
})
