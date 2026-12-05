import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb } from '../test-helpers.js'
import { setDb, resetDb } from '../db/index.js'
import {
  FEED_WINDOW_DAYS,
  refreshFeedSource,
  runFeedDigest,
  sortFeedItems,
  windowStartMs,
  type DigestDeps,
} from './digest.js'
import { getFeedDigest, getFeedItemsByDate, updateFeedHeat, upsertFeedItem } from './store.js'
import type { ParsedFeed, ParsedFeedItem } from './parse.js'
import type { FeedSource } from './sources.js'

const DATE = '2026-12-05'
const NOW = () => new Date(2026, 11, 5, 2, 0, 0)

function parsedItem(over: Partial<ParsedFeedItem> = {}): ParsedFeedItem {
  return {
    guid: 'g1',
    title: 'Title 1',
    url: 'https://example.com/1',
    summary: '这是一段足够长的源描述材料，用于让摘要状态初始化为 pending。',
    publishedAt: '2026-11-20T00:00:00.000Z',
    ...over,
  }
}

function src(id: string, name = id): FeedSource {
  return { id, name, url: `https://example.com/${id}.xml` }
}

/** 所有源都返回同一份 parse 结果；lookupHeat 默认「查过、无热度」 */
function deps(parsed: ParsedFeed, over: Partial<DigestDeps> = {}): DigestDeps {
  return {
    fetchFeed: async () => ({ text: '<rss/>', via: 'direct' }),
    parse: () => parsed,
    lookupHeat: async (items) => items.map(() => ({ heat: null, checked: true })),
    ...over,
  }
}

describe('feeds/digest · 60 天收录闸门', () => {
  beforeEach(() => setDb(createTestDb()))
  afterEach(() => resetDb())

  it('窗口是 60 天，起点按本地零点算', () => {
    expect(FEED_WINDOW_DAYS).toBe(60)
    const start = new Date(windowStartMs(DATE))
    expect(start.getFullYear()).toBe(2026)
    expect(start.getMonth()).toBe(9) // 10 月
    expect(start.getDate()).toBe(6)
  })

  it('先过滤再取 20：30 条窗口内 + 5 条窗口外 → 入库 20 条且全部窗口内', async () => {
    const inWindow = Array.from({ length: 30 }, (_, i) =>
      parsedItem({
        guid: `in-${i}`,
        url: `https://example.com/in-${i}`,
        publishedAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
      })
    )
    const outside = Array.from({ length: 5 }, (_, i) =>
      parsedItem({
        guid: `out-${i}`,
        url: `https://example.com/out-${i}`,
        publishedAt: new Date(Date.UTC(2026, 7, 1 + i)).toISOString(),
      })
    )

    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: [...outside, ...inWindow], skippedCount: 0 }),
    })

    expect(result.sources[0]).toMatchObject({
      ok: true,
      itemCount: 20,
      stale: false,
      via: 'direct',
    })
    const rows = getFeedItemsByDate(DATE)
    expect(rows).toHaveLength(20)
    expect(rows.every((r) => Date.parse(r.published_at) >= windowStartMs(DATE))).toBe(true)
    // 20 条 = 窗口内最新的 20 条（11 月 11–30 日）
    expect(rows.every((r) => Date.parse(r.published_at) >= Date.UTC(2026, 10, 11))).toBe(true)
  })

  it('同日 --force 重拉：每源当日集合不超过 20（新条目留给后续日期）', async () => {
    const first = Array.from({ length: 20 }, (_, i) =>
      parsedItem({
        guid: `d1-${i}`,
        url: `https://e.com/d1-${i}`,
        publishedAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
      })
    )
    await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: first, skippedCount: 0 }),
    })
    expect(getFeedItemsByDate(DATE)).toHaveLength(20)

    const second = Array.from({ length: 20 }, (_, i) =>
      parsedItem({
        guid: `d2-${i}`,
        url: `https://e.com/d2-${i}`,
        publishedAt: new Date(Date.UTC(2026, 11, 1)).toISOString(),
        title: `Second ${i}`,
      })
    )
    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      force: true,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: second, skippedCount: 0 }),
    })
    expect(result.sources[0].itemCount).toBe(20)
    expect(getFeedItemsByDate(DATE)).toHaveLength(20)
  })

  it('单源重试成功更新 generatedAt（页面轮询据此判定本轮结束，P2-1）', async () => {
    await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: [parsedItem()], skippedCount: 0 }),
    })
    const before = getFeedDigest(DATE)!.generated_at

    await refreshFeedSource('a', {
      date: DATE,
      now: () => new Date(2026, 11, 5, 4, 0, 0),
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: [parsedItem()], skippedCount: 0 }),
    })

    expect(getFeedDigest(DATE)!.generated_at).not.toBe(before)
  })

  it('源失败时 itemCount 读当日实际条目数，不写成 0（快照与列表不矛盾）', async () => {
    upsertFeedItem({
      sourceId: 'a',
      sourceName: 'a',
      guid: 'keep-1',
      title: 'T1',
      url: 'https://e.com/keep-1',
      summary: '材料足够长足够长足够长足够长',
      publishedAt: '2026-11-20T00:00:00.000Z',
      digestDate: DATE,
      fetchedAt: '2026-12-05T02:00:00.000Z',
    })
    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      force: true,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps(
        { items: [], skippedCount: 0 },
        {
          fetchFeed: async () => {
            throw new Error('HTTP 500')
          },
        }
      ),
    })
    expect(result.sources[0]).toMatchObject({ ok: false, itemCount: 1, error: 'HTTP 500' })
  })

  it('stale:true —— 本次 feed 有内容但全部早于窗口：ok:true / itemCount:0 / error:null', async () => {
    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('old')],
      enqueueSummaries: false,
      ...deps({
        items: [
          parsedItem({ guid: 'old-1', publishedAt: '2025-01-01T00:00:00.000Z' }),
          parsedItem({
            guid: 'old-2',
            url: 'https://e.com/2',
            publishedAt: '2025-02-01T00:00:00.000Z',
          }),
        ],
        skippedCount: 0,
      }),
    })
    expect(result.sources[0]).toEqual({
      id: 'old',
      name: 'old',
      ok: true,
      itemCount: 0,
      skippedCount: 0,
      stale: true,
      via: 'direct',
      error: null,
    })
    expect(getFeedDigest(DATE)).toBeDefined()
    expect(getFeedItemsByDate(DATE)).toEqual([])
  })

  it('stale:false —— 窗口内有候选但全部已收录（digest_date 是更早日期）', async () => {
    for (let i = 0; i < 5; i += 1) {
      upsertFeedItem({
        sourceId: 'a',
        sourceName: 'a',
        guid: `g-${i}`,
        title: `T${i}`,
        url: `https://e.com/${i}`,
        summary: '材料足够长足够长足够长足够长',
        publishedAt: '2026-11-20T00:00:00.000Z',
        digestDate: '2026-12-04',
        fetchedAt: '2026-12-04T02:00:00.000Z',
      })
    }
    const items = Array.from({ length: 5 }, (_, i) =>
      parsedItem({ guid: `g-${i}`, url: `https://e.com/${i}` })
    )

    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items, skippedCount: 0 }),
    })
    expect(result.sources[0]).toMatchObject({
      ok: true,
      itemCount: 0,
      stale: false,
      error: null,
    })
  })

  it('stale:false —— feed 合法返回 0 条（不谎称「最近更新早于 60 天」）', async () => {
    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('empty')],
      enqueueSummaries: false,
      ...deps({ items: [], skippedCount: 0 }),
    })
    expect(result.sources[0]).toMatchObject({ ok: true, itemCount: 0, stale: false })
  })

  it('同 guid 跨天不重复：第二天再抓到同一条 → 当天 itemCount 0', async () => {
    const item = parsedItem({ guid: 'same' })
    await runFeedDigest({
      date: '2026-12-04',
      now: () => new Date(2026, 11, 4, 2, 0, 0),
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: [item], skippedCount: 0 }),
    })
    // 12-04 的条目 publishedAt 若仍在窗口内，第二天应视为「已收录」
    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: [item], skippedCount: 0 }),
    })
    expect(result.sources[0]).toMatchObject({ ok: true, itemCount: 0, stale: false })
    expect(getFeedItemsByDate(DATE)).toEqual([])
  })
})

describe('feeds/digest · 失败与幂等', () => {
  beforeEach(() => setDb(createTestDb()))
  afterEach(() => resetDb())

  it('单源失败隔离：其余源照常入库，失败原因进 sources[].error', async () => {
    const fetchFeed = vi.fn(async (source: FeedSource) => {
      if (source.id === 'bad') throw new Error('HTTP 500')
      return { text: '<rss/>', via: 'direct' as const }
    })
    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('bad'), src('good')],
      enqueueSummaries: false,
      fetchFeed,
      parse: () => ({ items: [parsedItem()], skippedCount: 0 }),
      lookupHeat: async (items) => items.map(() => ({ heat: null, checked: true })),
    })
    const bad = result.sources.find((s) => s.id === 'bad')
    const good = result.sources.find((s) => s.id === 'good')
    expect(bad).toMatchObject({ ok: false, itemCount: 0, via: null })
    expect(bad?.error).toContain('HTTP 500')
    expect(good).toMatchObject({ ok: true, itemCount: 1 })
  })

  it('全源失败仍写 ready 行：items:[]、sources 全 ok:false、generatedAt 非空', async () => {
    const result = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a'), src('b')],
      enqueueSummaries: false,
      fetchFeed: async () => {
        throw new Error('network down')
      },
      parse: () => ({ items: [], skippedCount: 0 }),
      lookupHeat: async () => [],
    })
    expect(result.sources.every((s) => !s.ok)).toBe(true)
    const row = getFeedDigest(DATE)
    expect(row).toBeDefined()
    expect(row?.generated_at).toBeTruthy()
    expect(getFeedItemsByDate(DATE)).toEqual([])
  })

  it('同日第二次调用（非 --force）→ 零网络、created:false', async () => {
    const fetchFeed = vi.fn(async () => ({ text: '<rss/>', via: 'direct' as const }))
    const parse = vi.fn(() => ({ items: [parsedItem()], skippedCount: 0 }))
    const lookupHeat = vi.fn(async (items: ReadonlyArray<{ url: string }>) =>
      items.map(() => ({ heat: null, checked: true }))
    )
    const first = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      fetchFeed,
      parse,
      lookupHeat,
    })
    expect(first.created).toBe(true)
    expect(fetchFeed).toHaveBeenCalledTimes(1)

    const second = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      fetchFeed,
      parse,
      lookupHeat,
    })
    expect(second.created).toBe(false)
    expect(fetchFeed).toHaveBeenCalledTimes(1)
    expect(parse).toHaveBeenCalledTimes(1)
    expect(lookupHeat).toHaveBeenCalledTimes(1)
  })

  it('--force 重跑同日：覆盖 snapshot，已收录条目不重复，摘要不重写 ready', async () => {
    const first = await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: [parsedItem()], skippedCount: 0 }),
    })
    expect(first.sources[0].itemCount).toBe(1)

    const second = await runFeedDigest({
      date: DATE,
      now: () => new Date(2026, 11, 5, 3, 0, 0),
      force: true,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: [parsedItem({ title: '重抓标题' })], skippedCount: 0 }),
    })
    // 当日实际条目数仍是 1（不是本次插入数 0）
    expect(second.sources[0].itemCount).toBe(1)
    const rows = getFeedItemsByDate(DATE)
    expect(rows).toHaveLength(1)
    expect(rows[0].title).toBe('重抓标题')
    expect(getFeedDigest(DATE)?.generated_at).toBe(new Date(2026, 11, 5, 3, 0, 0).toISOString())
  })

  it('disabledCount 按当前配置快照（本仓 sources.json 有 1 个 disabled）', async () => {
    await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      ...deps({ items: [parsedItem()], skippedCount: 0 }),
    })
    expect(getFeedDigest(DATE)?.disabled_count).toBe(1)
  })
})

describe('feeds/digest · 热度落库', () => {
  beforeEach(() => setDb(createTestDb()))
  afterEach(() => resetDb())

  it('查询失败（checked:false）不写 heat_checked_at，重拉会补查；无命中（checked:true）写 null', async () => {
    const lookupHeat = vi
      .fn()
      .mockResolvedValueOnce([{ heat: null, checked: false }])
      .mockResolvedValueOnce([{ heat: { points: 9, comments: 3 }, checked: true }])

    await runFeedDigest({
      date: DATE,
      now: NOW,
      sources: [src('a')],
      enqueueSummaries: false,
      fetchFeed: async () => ({ text: '<rss/>', via: 'direct' }),
      parse: () => ({ items: [parsedItem()], skippedCount: 0 }),
      lookupHeat,
    })
    let [row] = getFeedItemsByDate(DATE)
    expect(row.heat_checked_at).toBeNull()
    expect(row.heat_points).toBeNull()

    // 重拉：只查 heat_checked_at IS NULL 的条目
    await runFeedDigest({
      date: DATE,
      now: NOW,
      force: true,
      sources: [src('a')],
      enqueueSummaries: false,
      fetchFeed: async () => ({ text: '<rss/>', via: 'direct' }),
      parse: () => ({ items: [parsedItem()], skippedCount: 0 }),
      lookupHeat,
    })
    ;[row] = getFeedItemsByDate(DATE)
    expect(row.heat_points).toBe(9)
    expect(row.heat_comments).toBe(3)
    expect(row.heat_checked_at).not.toBeNull()
  })
})

describe('feeds/digest · 排序契约', () => {
  beforeEach(() => setDb(createTestDb()))
  afterEach(() => resetDb())

  function seed(id: string, sourceId: string, publishedAt: string, points: number | null): void {
    upsertFeedItem({
      sourceId,
      sourceName: sourceId,
      guid: id,
      title: id,
      url: `https://e.com/${id}`,
      summary: '材料材料材料材料材料材料材料材料材料材料',
      publishedAt,
      digestDate: DATE,
      fetchedAt: '2026-12-05T02:00:00.000Z',
    })
    if (points !== null) {
      const row = getFeedItemsByDate(DATE).find((r) => r.guid === id)!
      updateFeedHeat(row.id, { points, comments: 0 }, '2026-12-05T02:00:00.000Z')
    }
  }

  it('有热度全部前置并按 points 降序（含第 11 名之后，无前 10 截止线）', () => {
    for (let i = 0; i < 12; i += 1) {
      seed(`h-${i}`, 'b', `2026-11-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`, 1000 - i)
    }
    seed('plain-a', 'a', '2026-11-30T00:00:00.000Z', null)
    seed('plain-b', 'b', '2026-11-29T00:00:00.000Z', null)

    const sorted = sortFeedItems(getFeedItemsByDate(DATE), ['a', 'b'])
    const heat = sorted.filter((r) => r.heat_points !== null)
    expect(heat).toHaveLength(12)
    // 第 11/12 名仍留在热度轨：全部先于任何无热度条目
    const lastHeatIndex = sorted.findIndex(
      (r) => r.heat_points === Math.min(...heat.map((x) => x.heat_points ?? 0))
    )
    const firstPlainIndex = sorted.findIndex((r) => r.heat_points === null)
    expect(lastHeatIndex).toBeLessThan(firstPlainIndex)
    for (let i = 1; i < heat.length; i += 1) {
      expect(heat[i - 1].heat_points!).toBeGreaterThanOrEqual(heat[i].heat_points!)
    }
  })

  it('无热度条目按 sources.json 配置顺序分组，组内 publishedAt 降序', () => {
    seed('b-old', 'b', '2026-11-01T00:00:00.000Z', null)
    seed('a-1', 'a', '2026-11-02T00:00:00.000Z', null)
    seed('b-new', 'b', '2026-11-03T00:00:00.000Z', null)
    seed('a-2', 'a', '2026-11-04T00:00:00.000Z', null)

    const sorted = sortFeedItems(getFeedItemsByDate(DATE), ['a', 'b'])
    expect(sorted.map((r) => r.guid)).toEqual(['a-2', 'a-1', 'b-new', 'b-old'])
  })
})
