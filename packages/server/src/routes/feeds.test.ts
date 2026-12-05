import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildTestApp, createTestDb } from '../test-helpers.js'
import { resetDb, setDb } from '../db/index.js'
import { localDateString } from '../feeds/date.js'
import {
  getFeedItemsByDate,
  saveFeedDigest,
  updateFeedHeat,
  updateFeedSummary,
  upsertFeedItem,
} from '../feeds/store.js'
import { enabledFeedSources } from '../feeds/sources.js'
import { __flushSummaries, __test_resetSummaryWorker } from '../feeds/summary.js'
import { feedRoutes, __test_inFlightKeys, __test_resetRefreshInFlight } from './feeds.js'

const DATE = '2026-12-05'

const status = {
  id: 'arxiv-cl',
  name: 'arXiv cs.CL',
  ok: true,
  itemCount: 1,
  skippedCount: 0,
  stale: false,
  via: 'direct' as const,
  error: null,
}

function seedItem(over: Partial<Parameters<typeof upsertFeedItem>[0]> = {}): void {
  upsertFeedItem({
    sourceId: 'arxiv-cl',
    sourceName: 'arXiv cs.CL',
    guid: 'g1',
    title: 'A paper',
    url: 'https://arxiv.org/abs/1',
    summary: '这是一段足够长的源描述材料，用于让摘要状态初始化为 pending。',
    publishedAt: '2026-12-04T00:00:00.000Z',
    digestDate: DATE,
    fetchedAt: '2026-12-05T02:00:00.000Z',
    ...over,
  })
}

describe('feeds routes', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await buildTestApp()
    await app.register(feedRoutes)
  })
  afterAll(async () => {
    await app.close()
  })
  beforeEach(() => {
    __test_resetSummaryWorker()
    __test_resetRefreshInFlight()
    setDb(createTestDb())
  })
  afterEach(async () => {
    await __flushSummaries()
    __test_resetSummaryWorker()
    vi.unstubAllGlobals()
    resetDb()
  })

  it('未生成 → 200 + status:missing（不是 404），generatedAt null、disabledCount 读当前配置', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/feeds/digest?date=${DATE}` })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      date: DATE,
      status: 'missing',
      generatedAt: null,
      disabledCount: 1,
      sources: [],
      items: [],
    })
  })

  it('已生成 → 契约字段齐全；items[].summary 读 summary_zh；heat 映射；按热度前置排序', async () => {
    seedItem({ guid: 'plain', url: 'https://arxiv.org/abs/plain' })
    seedItem({
      guid: 'hot',
      url: 'https://arxiv.org/abs/hot',
      publishedAt: '2026-12-03T00:00:00.000Z',
    })
    const rows = getFeedItemsByDate(DATE)
    const hot = rows.find((r) => r.guid === 'hot')!
    const plain = rows.find((r) => r.guid === 'plain')!
    updateFeedSummary(hot.id, 'ready', '热度条目的中文摘要')
    updateFeedHeat(hot.id, { points: 1580, comments: 1056 }, '2026-12-05T02:00:00.000Z')
    updateFeedSummary(plain.id, 'empty', null)

    saveFeedDigest(DATE, '2026-12-05T02:00:00.000Z', [{ ...status, itemCount: 2 }], 1)

    const res = await app.inject({ method: 'GET', url: `/api/feeds/digest?date=${DATE}` })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body).toMatchObject({
      date: DATE,
      status: 'ready',
      generatedAt: '2026-12-05T02:00:00.000Z',
      disabledCount: 1,
    })
    expect(body.sources).toEqual([{ ...status, itemCount: 2 }])
    // 热度条目前置
    expect(body.items.map((i: { title: string }) => i.title)).toEqual(['A paper', 'A paper'])
    expect(body.items[0].heat).toEqual({ points: 1580, comments: 1056 })
    expect(body.items[0].summary).toBe('热度条目的中文摘要')
    expect(body.items[0].summaryStatus).toBe('ready')
    expect(body.items[1].heat).toBeNull()
    expect(body.items[1].summary).toBeNull()
    expect(body.items[1].summaryStatus).toBe('empty')
  })

  it('老快照缺 skippedCount/stale/via 时由 schema 默认补 0/false/null（向后兼容）', async () => {
    saveFeedDigest(
      DATE,
      '2026-12-05T02:00:00.000Z',
      [{ id: 'a', name: 'A', ok: true, itemCount: 0, error: null } as never],
      0
    )
    const res = await app.inject({ method: 'GET', url: `/api/feeds/digest?date=${DATE}` })
    expect(res.json().sources[0]).toEqual({
      id: 'a',
      name: 'A',
      ok: true,
      itemCount: 0,
      skippedCount: 0,
      stale: false,
      via: null,
      error: null,
    })
  })

  it('省略 date / date= 空串 → 今天（本地时区日期）', async () => {
    const today = localDateString()
    saveFeedDigest(today, '2026-12-05T02:00:00.000Z', [], 0)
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
    seedItem()
    saveFeedDigest(DATE, '2026-12-05T02:00:00.000Z', [], 0)
    saveFeedDigest('2026-12-06', '2026-12-06T02:00:00.000Z', [], 0)

    const other = await app.inject({ method: 'GET', url: '/api/feeds/digest?date=2026-12-06' })
    expect(other.json().items).toEqual([])
  })

  describe('GET /api/feeds/digests', () => {
    it('只列 ready 日期，按日期倒序，days 限定条数', async () => {
      saveFeedDigest('2026-12-03', '2026-12-03T02:00:00.000Z', [], 0)
      saveFeedDigest('2026-12-04', '2026-12-04T02:00:00.000Z', [], 0)
      saveFeedDigest('2026-12-05', '2026-12-05T02:00:00.000Z', [], 0)

      const res = await app.inject({ method: 'GET', url: '/api/feeds/digests?days=2' })
      expect(res.statusCode).toBe(200)
      expect(res.json().dates.map((d: { date: string }) => d.date)).toEqual([
        '2026-12-05',
        '2026-12-04',
      ])
      // 「今天」由 server 下发（浏览器时区可能不同），前端据此判断可否重拉
      expect(res.json().today).toBe(localDateString())
    })

    it('days 非法（0 / 366 / 非整数）→ 400', async () => {
      for (const bad of ['0', '366', '1.5', 'abc']) {
        const res = await app.inject({ method: 'GET', url: `/api/feeds/digests?days=${bad}` })
        expect(res.statusCode, bad).toBe(400)
      }
    })
  })

  describe('POST /api/feeds/digest/:date/summary-retry', () => {
    it('非法日期 → 400；无汇总 → 404', async () => {
      const bad = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/2026-02-30/summary-retry',
      })
      expect(bad.statusCode).toBe(400)

      const missing = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/2026-12-01/summary-retry',
      })
      expect(missing.statusCode).toBe(404)
    })

    it('只补 pending/failed：202 + queued；同日期连点第二次 queued:0 且模型调用不增', async () => {
      seedItem()
      saveFeedDigest(DATE, '2026-12-05T02:00:00.000Z', [status], 0)

      const fetchStub = vi.fn(
        async () =>
          new Response(JSON.stringify({ message: { content: '补上的摘要' } }), { status: 200 })
      )
      vi.stubGlobal('fetch', fetchStub)

      const first = await app.inject({
        method: 'POST',
        url: `/api/feeds/digest/${DATE}/summary-retry`,
      })
      expect(first.statusCode).toBe(202)
      expect(first.json()).toEqual({ date: DATE, queued: 1 })

      const second = await app.inject({
        method: 'POST',
        url: `/api/feeds/digest/${DATE}/summary-retry`,
      })
      expect(second.statusCode).toBe(202)
      expect(second.json().queued).toBe(0)

      await __flushSummaries()
      expect(fetchStub).toHaveBeenCalledTimes(1)
      expect(getFeedItemsByDate(DATE)[0].summary_status).toBe('ready')
    })
  })

  describe('POST /api/feeds/digest/refresh', () => {
    it('未知 sourceId → 400（不发请求）', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: { sourceId: 'no-such-source' },
      })
      expect(res.statusCode).toBe(400)
      expect(res.json().error).toMatch(/unknown feed source/)
    })

    it('date 非法 → 400', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: { date: '2026-02-30' },
      })
      expect(res.statusCode).toBe(400)
    })

    it('历史日期 → 400（历史只读，抓当前 feed 写历史 digest_date 会不可逆污染）', async () => {
      const yesterday = (() => {
        const d = new Date()
        d.setDate(d.getDate() - 1)
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      })()
      const res = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: { date: yesterday },
      })
      expect(res.statusCode).toBe(400)
      expect(res.json().error).toMatch(/only allowed for today/)
    })

    it('两个不同源并发重试：都执行（不因全局单飞被静默吞掉）', async () => {
      saveFeedDigest(localDateString(), '2026-12-05T02:00:00.000Z', [], 0)
      const pending: Array<(res: Response) => void> = []
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              pending.push(resolve)
            })
        )
      )

      const first = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: { sourceId: enabledFeedSources()[0].id },
      })
      const second = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: { sourceId: enabledFeedSources()[1].id },
      })
      expect(first.statusCode).toBe(202)
      expect(second.statusCode).toBe(202)

      await vi.waitFor(() => {
        expect(__test_inFlightKeys().length).toBe(2)
      })
      expect(pending.length).toBe(2)

      for (const resolve of pending) resolve(new Response('boom', { status: 500 }))
      await vi.waitFor(() => {
        expect(__test_inFlightKeys()).toEqual([])
      })
    })

    it('同一目标连点：整轮重复请求也是 202 幂等，不叠跑（P3-2）', async () => {
      saveFeedDigest(localDateString(), '2026-12-05T02:00:00.000Z', [], 0)
      const pending: Array<(res: Response) => void> = []
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              pending.push(resolve)
            })
        )
      )

      const first = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: {},
      })
      const second = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: {},
      })
      expect(first.statusCode).toBe(202)
      expect(second.statusCode).toBe(202)
      // 只执行一轮：在飞键只有一个整轮键，第二次没有新起抓取
      expect(__test_inFlightKeys()).toEqual([`${localDateString()}:*`])
      expect(pending.length).toBe(enabledFeedSources().length)

      for (const resolve of pending) resolve(new Response('boom', { status: 500 }))
      await vi.waitFor(() => {
        expect(__test_inFlightKeys()).toEqual([])
      })
    })

    it('整轮重拉与单源重试互斥 → 409（避免两份 sources_json 互相覆盖）', async () => {
      saveFeedDigest(localDateString(), '2026-12-05T02:00:00.000Z', [], 0)
      const pending: Array<(res: Response) => void> = []
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              pending.push(resolve)
            })
        )
      )

      const sourceRes = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: { sourceId: 'arxiv-cl' },
      })
      expect(sourceRes.statusCode).toBe(202)

      const full = await app.inject({
        method: 'POST',
        url: '/api/feeds/digest/refresh',
        payload: {},
      })
      expect(full.statusCode).toBe(409)

      for (const resolve of pending) resolve(new Response('boom', { status: 500 }))
      await vi.waitFor(() => {
        expect(__test_inFlightKeys()).toEqual([])
      })
    })
  })
})
