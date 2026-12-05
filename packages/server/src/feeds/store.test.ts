import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb } from '../test-helpers.js'
import { setDb, resetDb } from '../db/index.js'
import {
  getFeedDigest,
  getFeedItemsByDate,
  hasFeedDigest,
  saveFeedDigest,
  upsertFeedItem,
  type FeedItemInput,
} from './store.js'

const baseItem: FeedItemInput = {
  sourceId: 'arxiv-cl',
  sourceName: 'arXiv cs.CL',
  guid: 'guid-1',
  title: 'Title 1',
  url: 'https://arxiv.org/abs/1',
  summary: 'summary 1',
  publishedAt: '2026-12-04T00:00:00.000Z',
  digestDate: '2026-12-05',
  fetchedAt: '2026-12-05T02:00:00.000Z',
}

describe('feeds/store', () => {
  beforeEach(() => {
    setDb(createTestDb())
  })
  afterEach(() => {
    resetDb()
  })

  it('同源同 guid 第二次 upsert 不新增行，只刷新内容；digest_date 保持首次收录日', () => {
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

  it('同 guid 不同源算两条（唯一键是 source_id + guid）', () => {
    expect(upsertFeedItem(baseItem)).toBe(true)
    expect(
      upsertFeedItem({ ...baseItem, sourceId: 'openai-news', sourceName: 'OpenAI News' })
    ).toBe(true)
    expect(getFeedItemsByDate('2026-12-05')).toHaveLength(2)
  })

  it('汇总写入/读取：同日覆盖、generated_at 与 sources_json 同步刷新', () => {
    saveFeedDigest('2026-12-05', '2026-12-05T02:00:00.000Z', [
      { id: 'arxiv-cl', name: 'arXiv cs.CL', ok: true, itemCount: 12, error: null },
    ])
    expect(hasFeedDigest('2026-12-05')).toBe(true)
    expect(hasFeedDigest('2026-12-04')).toBe(false)

    saveFeedDigest('2026-12-05', '2026-12-05T03:00:00.000Z', [
      { id: 'arxiv-cl', name: 'arXiv cs.CL', ok: false, itemCount: 0, error: 'HTTP 500' },
    ])
    const row = getFeedDigest('2026-12-05')
    expect(row?.generated_at).toBe('2026-12-05T03:00:00.000Z')
    expect(JSON.parse(row!.sources_json)).toEqual([
      { id: 'arxiv-cl', name: 'arXiv cs.CL', ok: false, itemCount: 0, error: 'HTTP 500' },
    ])
  })

  it('按日取条目：只取该 digest_date，按 published_at 倒序、id 倒序稳定', () => {
    upsertFeedItem({ ...baseItem, guid: 'g-old', publishedAt: '2026-12-01T00:00:00.000Z' })
    upsertFeedItem({ ...baseItem, guid: 'g-new', publishedAt: '2026-12-04T00:00:00.000Z' })
    upsertFeedItem({ ...baseItem, guid: 'g-other-day', digestDate: '2026-12-06' })

    const rows = getFeedItemsByDate('2026-12-05')
    expect(rows.map((r) => r.guid)).toEqual(['g-new', 'g-old'])
  })
})
