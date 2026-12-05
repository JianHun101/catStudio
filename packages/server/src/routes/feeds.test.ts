import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildTestApp, createTestDb } from '../test-helpers.js'
import { setDb, resetDb } from '../db/index.js'
import { localDateString } from '../feeds/date.js'
import { saveFeedDigest, upsertFeedItem } from '../feeds/store.js'
import { feedRoutes } from './feeds.js'

const DATE = '2026-12-05'

describe('GET /api/feeds/digest', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await buildTestApp()
    await app.register(feedRoutes)
  })
  afterAll(async () => {
    await app.close()
  })
  beforeEach(() => {
    setDb(createTestDb())
  })
  afterEach(() => {
    resetDb()
  })

  it('未生成 → 200 + status:missing（不是 404），generatedAt null、数组为空', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/feeds/digest?date=${DATE}` })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      date: DATE,
      status: 'missing',
      generatedAt: null,
      sources: [],
      items: [],
    })
  })

  it('已生成 → 契约字段齐全，条目 snake_case 已换成 camelCase', async () => {
    upsertFeedItem({
      sourceId: 'arxiv-cl',
      sourceName: 'arXiv cs.CL',
      guid: 'g1',
      title: 'A paper',
      url: 'https://arxiv.org/abs/1',
      summary: '摘要',
      publishedAt: '2026-12-04T00:00:00.000Z',
      digestDate: DATE,
      fetchedAt: '2026-12-05T02:00:00.000Z',
    })
    saveFeedDigest(DATE, '2026-12-05T02:00:00.000Z', [
      { id: 'arxiv-cl', name: 'arXiv cs.CL', ok: true, itemCount: 1, error: null },
      { id: 'qbitai', name: '量子位', ok: false, itemCount: 0, error: 'HTTP 500' },
    ])

    const res = await app.inject({ method: 'GET', url: `/api/feeds/digest?date=${DATE}` })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body).toMatchObject({
      date: DATE,
      status: 'ready',
      generatedAt: '2026-12-05T02:00:00.000Z',
    })
    expect(body.sources).toEqual([
      { id: 'arxiv-cl', name: 'arXiv cs.CL', ok: true, itemCount: 1, error: null },
      { id: 'qbitai', name: '量子位', ok: false, itemCount: 0, error: 'HTTP 500' },
    ])
    expect(body.items).toEqual([
      {
        id: 1,
        sourceId: 'arxiv-cl',
        sourceName: 'arXiv cs.CL',
        title: 'A paper',
        url: 'https://arxiv.org/abs/1',
        summary: '摘要',
        publishedAt: '2026-12-04T00:00:00.000Z',
      },
    ])
  })

  it('省略 date / date= 空串 → 今天（本地时区日期）', async () => {
    const today = localDateString()
    saveFeedDigest(today, '2026-12-05T02:00:00.000Z', [])
    for (const url of ['/api/feeds/digest', '/api/feeds/digest?date=']) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode).toBe(200)
      expect(res.json().date).toBe(today)
      expect(res.json().status).toBe('ready')
    }
  })

  it('date 形状/日历日非法 → 400（不是静默回今天、也不是 missing）', async () => {
    for (const bad of ['2026-12-5', '2026-02-30', '2026-13-01', 'abc', '2026/12/05']) {
      const res = await app.inject({ method: 'GET', url: `/api/feeds/digest?date=${bad}` })
      expect(res.statusCode, bad).toBe(400)
      expect(res.json().error).toMatch(/date must be a valid YYYY-MM-DD/)
    }
  })

  it('不同日期的汇总互不串数据', async () => {
    upsertFeedItem({
      sourceId: 'qbitai',
      sourceName: '量子位',
      guid: 'g1',
      title: '12-05 的条目',
      url: 'https://example.com/1',
      summary: '',
      publishedAt: '2026-12-05T00:00:00.000Z',
      digestDate: DATE,
      fetchedAt: '2026-12-05T02:00:00.000Z',
    })
    saveFeedDigest(DATE, '2026-12-05T02:00:00.000Z', [])
    saveFeedDigest('2026-12-06', '2026-12-06T02:00:00.000Z', [])

    const other = await app.inject({
      method: 'GET',
      url: '/api/feeds/digest?date=2026-12-06',
    })
    expect(other.json().items).toEqual([])
  })
})
