import { describe, it, expect, vi } from 'vitest'
import {
  HEAT_CONCURRENCY,
  normalizeUrlForMatch,
  pickBestHeatHit,
  lookupHeat,
  lookupHeatBatch,
} from './heat.js'

describe('feeds/heat · URL 归一化', () => {
  it('去追踪参数 / 尾斜杠 / fragment / www. / 默认端口，http↔https 等价', () => {
    expect(normalizeUrlForMatch('https://www.Example.com:443/path/?utm_source=x&a=1#frag')).toBe(
      normalizeUrlForMatch('http://example.com/path?a=1')
    )
  })

  it('同一资源不同写法归一化后全等', () => {
    const a = normalizeUrlForMatch('https://example.com/post/')
    const b = normalizeUrlForMatch('http://www.example.com/post#comments')
    expect(a).toBe(b)
  })

  it('保留非追踪参数并按参数名排序；同名多值保留', () => {
    expect(normalizeUrlForMatch('https://e.com/p?b=2&a=1&utm_medium=x')).toBe('e.com/p?a=1&b=2')
    expect(normalizeUrlForMatch('https://e.com/p?tag=b&tag=a')).toBe('e.com/p?tag=a&tag=b')
  })

  it('非 http(s) / 非法 URL → null', () => {
    expect(normalizeUrlForMatch('ftp://example.com/x')).toBeNull()
    expect(normalizeUrlForMatch('not a url')).toBeNull()
  })
})

describe('feeds/heat · 全等过滤与多命中取 max', () => {
  const target = 'https://example.com/article'

  it('模糊命中 13 条不同 URL 时只取全等那条（不取首条）', () => {
    const hits = Array.from({ length: 13 }, (_, i) => ({
      url: `https://example.com/other-${i}`,
      points: 2000 - i,
      num_comments: 1,
      objectID: String(i),
    }))
    hits.push({
      url: 'https://example.com/article?utm_source=hn',
      points: 12,
      num_comments: 3,
      objectID: 'x',
    })
    expect(pickBestHeatHit(target, hits)).toEqual({ points: 12, comments: 3 })
  })

  it('多命中取 points 最大；并列取 comments 最大；再并列取 created_at 更早；再并列取 objectID 升序', () => {
    expect(
      pickBestHeatHit(target, [
        { url: target, points: 10, num_comments: 100, objectID: 'a' },
        { url: target, points: 50, num_comments: 1, objectID: 'b' },
        { url: target, points: 50, num_comments: 9, objectID: 'c' },
      ])
    ).toEqual({ points: 50, comments: 9 })

    expect(
      pickBestHeatHit(target, [
        {
          url: target,
          points: 5,
          num_comments: 1,
          created_at: '2026-01-02T00:00:00Z',
          objectID: 'z',
        },
        {
          url: target,
          points: 5,
          num_comments: 1,
          created_at: '2026-01-01T00:00:00Z',
          objectID: 'y',
        },
      ])
    ).toEqual({ points: 5, comments: 1 })
  })

  it('无全等命中 → null；空 / 非法 hits 不抛', () => {
    expect(pickBestHeatHit(target, [])).toBeNull()
    expect(pickBestHeatHit(target, [{ url: 'https://example.com/other', points: 999 }])).toBeNull()
    expect(pickBestHeatHit(target, null)).toBeNull()
    expect(pickBestHeatHit(target, [{ points: 1 }])).toBeNull()
  })
})

describe('feeds/heat · 查询失败不写 checked', () => {
  it('429 / 5xx / 超时 → heat:null 且 checked:false（重拉补查）', async () => {
    for (const response of [
      new Response('rate limited', { status: 429 }),
      new Response('boom', { status: 500 }),
    ]) {
      const fetchImpl = vi.fn(async () => response)
      await expect(lookupHeat('https://e.com/a', { fetchImpl })).resolves.toEqual({
        heat: null,
        checked: false,
      })
    }

    const fetchImpl = vi.fn(async () => {
      const err = new Error('timeout')
      err.name = 'TimeoutError'
      throw err
    })
    await expect(lookupHeat('https://e.com/a', { fetchImpl })).resolves.toEqual({
      heat: null,
      checked: false,
    })
  })

  it('查询成功但无全等命中 → heat:null 且 checked:true（查过、没有）', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ hits: [{ url: 'https://e.com/other', points: 1 }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    )
    await expect(lookupHeat('https://e.com/a', { fetchImpl })).resolves.toEqual({
      heat: null,
      checked: true,
    })
  })

  it('成功命中 → points/comments', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ hits: [{ url: 'https://e.com/a', points: 1580, num_comments: 1056 }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    )
    await expect(lookupHeat('https://e.com/a', { fetchImpl })).resolves.toEqual({
      heat: { points: 1580, comments: 1056 },
      checked: true,
    })
  })
})

describe('feeds/heat · 批量并发上限', () => {
  it(`并发不超过 ${HEAT_CONCURRENCY}`, async () => {
    let active = 0
    let maxActive = 0
    const fetchImpl = vi.fn(async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return new Response(JSON.stringify({ hits: [] }), { status: 200 })
    })
    const items = Array.from({ length: 7 }, (_, i) => ({ url: `https://e.com/${i}` }))
    const results = await lookupHeatBatch(items, { fetchImpl })
    expect(results).toHaveLength(7)
    expect(maxActive).toBeLessThanOrEqual(HEAT_CONCURRENCY)
    expect(fetchImpl).toHaveBeenCalledTimes(7)
  })
})
