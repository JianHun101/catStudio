import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb } from '../test-helpers.js'
import { setDb, resetDb } from '../db/index.js'
import {
  countFeedItemsByDateSource,
  getFeedDigest,
  getFeedItemsByDate,
  getHeatPendingItems,
  getSummaryCandidateItems,
  hasFeedDigest,
  listReadyFeedDates,
  saveFeedDigest,
  updateFeedDigestSources,
  updateFeedHeat,
  updateFeedSummary,
  upsertFeedItem,
  type FeedItemInput,
} from './store.js'

const baseItem: FeedItemInput = {
  sourceId: 'arxiv-cl',
  sourceName: 'arXiv cs.CL',
  guid: 'guid-1',
  title: 'Title 1',
  url: 'https://arxiv.org/abs/1',
  summary: '这是一段足够长的源描述材料，用于让摘要状态初始化为 pending。',
  publishedAt: '2026-12-04T00:00:00.000Z',
  digestDate: '2026-12-05',
  fetchedAt: '2026-12-05T02:00:00.000Z',
}

const status = {
  id: 'arxiv-cl',
  name: 'arXiv cs.CL',
  ok: true,
  itemCount: 12,
  skippedCount: 0,
  stale: false,
  via: 'direct' as const,
  error: null,
}

describe('feeds/store', () => {
  beforeEach(() => {
    setDb(createTestDb())
  })
  afterEach(() => {
    resetDb()
  })

  it('同源同 guid 第二次 upsert 不新增行，只刷新源字段；digest_date 保持首次收录日', () => {
    expect(upsertFeedItem(baseItem)).toBe(true)
    const second = upsertFeedItem({
      ...baseItem,
      title: 'Title 1（修订）',
      summary: 'summary 1（修订）',
      digestDate: '2026-12-06',
    })
    expect(second).toBe(false)

    const rows = getFeedItemsByDate('2026-12-05')
    expect(rows).toHaveLength(1)
    expect(rows[0].title).toBe('Title 1（修订）')
    expect(rows[0].summary).toBe('summary 1（修订）')
    // 首次收录日不被覆盖 ⇒ 旧条目不会重新出现在 12-06 的汇总里
    expect(rows[0].digest_date).toBe('2026-12-05')
    expect(getFeedItemsByDate('2026-12-06')).toEqual([])
  })

  it('重抓不覆盖已生成摘要：summary_zh / summary_status 保持 ready', () => {
    upsertFeedItem(baseItem)
    const [row] = getFeedItemsByDate('2026-12-05')
    expect(row.summary_status).toBe('pending')
    expect(row.summary_zh).toBeNull()

    expect(updateFeedSummary(row.id, 'ready', '这是生成的中文摘要')).toBe(true)
    upsertFeedItem({
      ...baseItem,
      title: 'Title 1（重抓）',
      summary: '重抓后的材料',
    })

    const [after] = getFeedItemsByDate('2026-12-05')
    expect(after.title).toBe('Title 1（重抓）')
    expect(after.summary).toBe('重抓后的材料')
    expect(after.summary_zh).toBe('这是生成的中文摘要')
    expect(after.summary_status).toBe('ready')
  })

  it('插入时按材料长度定向：<20 字 → empty；足够长 → pending', () => {
    upsertFeedItem({ ...baseItem, guid: 'short', summary: '太短' })
    upsertFeedItem({ ...baseItem, guid: 'long' })
    const rows = getFeedItemsByDate('2026-12-05')
    const byGuid = new Map(rows.map((r) => [r.guid, r]))
    expect(byGuid.get('short')?.summary_status).toBe('empty')
    expect(byGuid.get('long')?.summary_status).toBe('pending')
  })

  it('摘要更新带 WHERE pending/failed：ready 不被覆盖；候选列表排除 ready/empty', () => {
    upsertFeedItem({ ...baseItem, guid: 'a' })
    const [row] = getFeedItemsByDate('2026-12-05')

    expect(updateFeedSummary(row.id, 'ready', '第一版')).toBe(true)
    expect(updateFeedSummary(row.id, 'failed', null)).toBe(false)
    expect(getFeedItemsByDate('2026-12-05')[0].summary_zh).toBe('第一版')

    upsertFeedItem({ ...baseItem, guid: 'b', summary: '太短' })
    upsertFeedItem({ ...baseItem, guid: 'c' })
    const candidates = getSummaryCandidateItems('2026-12-05')
    expect(candidates.map((r) => r.guid)).toEqual(['c'])
  })

  it('同 guid 不同源算两条（唯一键是 source_id + guid）', () => {
    expect(upsertFeedItem(baseItem)).toBe(true)
    expect(
      upsertFeedItem({ ...baseItem, sourceId: 'openai-news', sourceName: 'OpenAI News' })
    ).toBe(true)
    expect(getFeedItemsByDate('2026-12-05')).toHaveLength(2)
    expect(countFeedItemsByDateSource('2026-12-05', 'arxiv-cl')).toBe(1)
  })

  it('汇总写入/读取：同日覆盖、disabledCount 快照、sources 快照可单独回写', () => {
    saveFeedDigest('2026-12-05', '2026-12-05T02:00:00.000Z', [status], 1)
    expect(hasFeedDigest('2026-12-05')).toBe(true)
    expect(hasFeedDigest('2026-12-04')).toBe(false)
    expect(getFeedDigest('2026-12-05')?.disabled_count).toBe(1)

    saveFeedDigest(
      '2026-12-05',
      '2026-12-05T03:00:00.000Z',
      [{ ...status, ok: false, itemCount: 0, error: 'HTTP 500' }],
      0
    )
    const row = getFeedDigest('2026-12-05')
    expect(row?.generated_at).toBe('2026-12-05T03:00:00.000Z')
    expect(row?.disabled_count).toBe(0)
    expect(JSON.parse(row!.sources_json)[0].error).toBe('HTTP 500')

    updateFeedDigestSources('2026-12-05', [status])
    expect(JSON.parse(getFeedDigest('2026-12-05')!.sources_json)).toEqual([status])
    // 不传 generatedAt 时只回写 sources_json（兼容路径）
    expect(getFeedDigest('2026-12-05')?.generated_at).toBe('2026-12-05T03:00:00.000Z')

    // 单源重试传入新时间戳：页面靠它判定「本轮已结束」
    updateFeedDigestSources('2026-12-05', [status], '2026-12-05T04:00:00.000Z')
    expect(getFeedDigest('2026-12-05')?.generated_at).toBe('2026-12-05T04:00:00.000Z')
  })

  it('按日取条目：只取该 digest_date，按 published_at 倒序、id 倒序稳定', () => {
    upsertFeedItem({ ...baseItem, guid: 'g-old', publishedAt: '2026-12-01T00:00:00.000Z' })
    upsertFeedItem({ ...baseItem, guid: 'g-new', publishedAt: '2026-12-04T00:00:00.000Z' })
    upsertFeedItem({ ...baseItem, guid: 'g-other-day', digestDate: '2026-12-06' })

    const rows = getFeedItemsByDate('2026-12-05')
    expect(rows.map((r) => r.guid)).toEqual(['g-new', 'g-old'])
  })

  it('热度：只查 heat_checked_at IS NULL；落库后不再进候选', () => {
    upsertFeedItem(baseItem)
    const [row] = getFeedItemsByDate('2026-12-05')
    expect(getHeatPendingItems('2026-12-05')).toHaveLength(1)

    updateFeedHeat(row.id, { points: 42, comments: 7 }, '2026-12-05T02:00:00.000Z')
    const [after] = getFeedItemsByDate('2026-12-05')
    expect(after.heat_points).toBe(42)
    expect(after.heat_comments).toBe(7)
    expect(after.heat_checked_at).toBe('2026-12-05T02:00:00.000Z')
    expect(getHeatPendingItems('2026-12-05')).toHaveLength(0)
  })

  it('可用日期列表：只列 ready 汇总，按日期倒序，LIMIT 生效', () => {
    upsertFeedItem(baseItem)
    saveFeedDigest('2026-12-03', '2026-12-03T02:00:00.000Z', [status], 0)
    saveFeedDigest('2026-12-04', '2026-12-04T02:00:00.000Z', [status], 0)
    saveFeedDigest('2026-12-05', '2026-12-05T02:00:00.000Z', [status], 0)

    const dates = listReadyFeedDates(2)
    expect(dates.map((d) => d.date)).toEqual(['2026-12-05', '2026-12-04'])
    expect(dates[0].item_count).toBe(1)
  })
})
