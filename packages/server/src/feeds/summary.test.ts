import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb } from '../test-helpers.js'
import { getDb, resetDb, setDb } from '../db/index.js'
import { getFeedItemsByDate, updateFeedSummary, upsertFeedItem } from './store.js'
import {
  SUMMARY_MAX_CHARS,
  __flushSummaries,
  __test_resetSummaryWorker,
  enqueueSummaryRun,
  type SummaryFetchLike,
} from './summary.js'
import {
  INSUFFICIENT_MATERIAL_SENTINEL,
  SUMMARY_PROMPT_VERSION,
  SUMMARY_SYSTEM_PROMPT,
  buildSummaryRequest,
} from './summary-prompt.js'

const DATE = '2026-12-05'
const MATERIAL = '这是一段足够长的源描述材料，用于生成中文摘要；它必须原样进入请求体。'

function seed(over: { guid?: string; summary?: string } = {}): number {
  upsertFeedItem({
    sourceId: 'arxiv-cl',
    sourceName: 'arXiv cs.CL',
    guid: over.guid ?? 'g1',
    title: 'A paper title',
    url: 'https://arxiv.org/abs/1',
    summary: over.summary ?? MATERIAL,
    publishedAt: '2026-12-04T00:00:00.000Z',
    digestDate: DATE,
    fetchedAt: '2026-12-05T02:00:00.000Z',
  })
  return getFeedItemsByDate(DATE).find((r) => r.guid === (over.guid ?? 'g1'))!.id
}

function chat(content: string): Response {
  return new Response(JSON.stringify({ message: { content } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const opts = (fetchImpl: SummaryFetchLike) => ({ fetchImpl, model: 'test-model', timeoutMs: 1000 })

describe('feeds/summary · 输入边界（可证伪三条）', () => {
  beforeEach(() => {
    setDb(createTestDb())
    __test_resetSummaryWorker()
  })
  afterEach(() => {
    __test_resetSummaryWorker()
    resetDb()
  })

  it('请求体快照只含 title / sourceDescription / sourceName / promptVersion', () => {
    expect(buildSummaryRequest({ title: 'T', sourceName: 'S', summary: MATERIAL })).toEqual({
      title: 'T',
      sourceName: 'S',
      sourceDescription: MATERIAL,
      promptVersion: SUMMARY_PROMPT_VERSION,
    })
  })

  it('提示词模板快照：含「只依据给定材料」与 [材料不足] 哨兵', () => {
    expect(SUMMARY_SYSTEM_PROMPT).toContain('只依据给定材料')
    expect(SUMMARY_SYSTEM_PROMPT).toContain(INSUFFICIENT_MATERIAL_SENTINEL)
  })

  it('空材料 → 零模型调用、summaryStatus=empty（含老数据 pending + 空材料）', async () => {
    const id = seed()
    // 模拟 FD-2 之前的老数据：status pending 但材料为空
    getDb().prepare(`UPDATE feed_items SET summary = '' WHERE id = ?`).run(id)
    const fetchImpl = vi.fn(async () => chat('不该被调用'))
    const queued = enqueueSummaryRun(DATE, opts(fetchImpl))
    expect(queued).toBe(1)
    await __flushSummaries()

    expect(fetchImpl).not.toHaveBeenCalled()
    const [row] = getFeedItemsByDate(DATE)
    expect(row.summary_status).toBe('empty')
    expect(row.summary_zh).toBeNull()
  })

  it('请求体里的 sourceDescription = 落库的 summary 材料（不是 API 的 summary）', async () => {
    seed()
    const bodies: any[] = []
    const fetchImpl = vi.fn(async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body))
      return chat('生成的中文摘要')
    })
    enqueueSummaryRun(DATE, opts(fetchImpl as unknown as SummaryFetchLike))
    await __flushSummaries()

    expect(bodies).toHaveLength(1)
    expect(bodies[0].model).toBe('test-model')
    // qwen3.5 / 27b 默认先输出大段 thinking；不关会吃满 num_predict、content 为空 → 误判 failed
    expect(bodies[0].think).toBe(false)
    const user = bodies[0].messages[1].content as string
    expect(user).toContain(MATERIAL)
    expect(user).toContain('A paper title')
    expect(user).toContain('arXiv cs.CL')
    expect(user).not.toContain('生成的中文摘要')
  })
})

describe('feeds/summary · 输出四态与失败隔离', () => {
  beforeEach(() => {
    setDb(createTestDb())
    __test_resetSummaryWorker()
  })
  afterEach(() => {
    __test_resetSummaryWorker()
    resetDb()
  })

  it('成功 → ready + summary_zh；超过 120 字按码点截断', async () => {
    seed()
    const long = '摘要'.repeat(200)
    enqueueSummaryRun(DATE, opts(vi.fn(async () => chat(long)) as unknown as SummaryFetchLike))
    await __flushSummaries()
    const [row] = getFeedItemsByDate(DATE)
    expect(row.summary_status).toBe('ready')
    expect(Array.from(row.summary_zh ?? '')).toHaveLength(SUMMARY_MAX_CHARS)
  })

  it('[材料不足] 哨兵 → empty、不把哨兵写进页面字段', async () => {
    seed()
    enqueueSummaryRun(
      DATE,
      opts(
        vi.fn(async () =>
          chat(`${INSUFFICIENT_MATERIAL_SENTINEL} 无法摘要`)
        ) as unknown as SummaryFetchLike
      )
    )
    await __flushSummaries()
    const [row] = getFeedItemsByDate(DATE)
    expect(row.summary_status).toBe('empty')
    expect(row.summary_zh).toBeNull()
  })

  it('模型返回空串 / 纯空白 → failed（不许写空串 ready）', async () => {
    for (const output of ['', '   \n  ']) {
      __test_resetSummaryWorker()
      setDb(createTestDb())
      seed()
      enqueueSummaryRun(DATE, opts(vi.fn(async () => chat(output)) as unknown as SummaryFetchLike))
      await __flushSummaries()
      const [row] = getFeedItemsByDate(DATE)
      expect(row.summary_status).toBe('failed')
      expect(row.summary_zh).toBeNull()
    }
  })

  it('模型超时 / 报错 → 条目仍在、failed；不抛给调用方', async () => {
    seed()
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:11434')
    })
    enqueueSummaryRun(DATE, opts(fetchImpl as unknown as SummaryFetchLike))
    await __flushSummaries()
    const [row] = getFeedItemsByDate(DATE)
    expect(row).toBeDefined()
    expect(row.summary_status).toBe('failed')
  })

  it('只补 pending/failed：ready 条目不入队、不重写', async () => {
    const readyId = seed({ guid: 'ready' })
    updateFeedSummary(readyId, 'ready', '已有摘要')
    seed({ guid: 'pending' })

    const fetchImpl = vi.fn(async () => chat('补上的摘要'))
    const queued = enqueueSummaryRun(DATE, opts(fetchImpl as unknown as SummaryFetchLike))
    expect(queued).toBe(1)
    await __flushSummaries()

    const rows = getFeedItemsByDate(DATE)
    expect(rows.find((r) => r.guid === 'ready')?.summary_zh).toBe('已有摘要')
    expect(rows.find((r) => r.guid === 'pending')?.summary_status).toBe('ready')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

describe('feeds/summary · 幂等（连点第二次 queued:0）', () => {
  beforeEach(() => {
    setDb(createTestDb())
    __test_resetSummaryWorker()
  })
  afterEach(() => {
    __test_resetSummaryWorker()
    resetDb()
  })

  it('首轮仍在 in-flight 时第二次 enqueue 返回 0，模型调用不增', async () => {
    seed()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchImpl = vi.fn(async () => {
      await gate
      return chat('摘要')
    })

    expect(enqueueSummaryRun(DATE, opts(fetchImpl as unknown as SummaryFetchLike))).toBe(1)
    expect(enqueueSummaryRun(DATE, opts(fetchImpl as unknown as SummaryFetchLike))).toBe(0)

    release()
    await __flushSummaries()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(getFeedItemsByDate(DATE)[0].summary_status).toBe('ready')
  })
})
