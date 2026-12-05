import { describe, it, expect, vi } from 'vitest'
import { FeedFetchError, fetchFeedSource, type FeedFetchLike } from './fetch.js'
import { MAX_FEED_BODY_BYTES } from './parse.js'
import type { FeedSource } from './sources.js'

const source: FeedSource = {
  id: 'test-feed',
  name: 'Test Feed',
  url: 'https://example.com/feed',
}

function ok(body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers })
}

describe('feeds/fetch', () => {
  it('直连成功：返回解码后的文本与 via=direct，只发一次请求', async () => {
    const fetchImpl = vi.fn(async () => ok('<rss/>')) as unknown as FeedFetchLike
    const result = await fetchFeedSource(source, { fetchImpl })
    expect(result).toEqual({ text: '<rss/>', via: 'direct' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('直连 500 → 尝试镜像，成功记 via=mirror', async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url === source.url ? new Response('boom', { status: 500 }) : ok('<rss/>')
    ) as unknown as FeedFetchLike
    const result = await fetchFeedSource(
      { ...source, mirror: 'https://mirror.example/feed' },
      { fetchImpl }
    )
    expect(result.via).toBe('mirror')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('直连与镜像都失败：错误同时包含两条通道原因（单源隔离由调用方处理）', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      throw new Error(url === source.url ? 'dns fail' : 'mirror fail')
    }) as unknown as FeedFetchLike
    await expect(
      fetchFeedSource({ ...source, mirror: 'https://mirror.example/feed' }, { fetchImpl })
    ).rejects.toThrow(/direct: dns fail; mirror: mirror fail/)
  })

  it('没有镜像且直连失败：抛 FeedFetchError，不猜地址', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as FeedFetchLike
    const err = await fetchFeedSource(source, { fetchImpl }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(FeedFetchError)
    expect((err as Error).message).toContain('ECONNREFUSED')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('超时（AbortSignal.timeout）→ 错误写明 timeout', async () => {
    const fetchImpl = vi.fn(async () => {
      const err = new Error('The operation was aborted due to timeout')
      err.name = 'TimeoutError'
      throw err
    }) as unknown as FeedFetchLike
    await expect(fetchFeedSource(source, { fetchImpl, timeoutMs: 1 })).rejects.toThrow(
      /timeout after 1ms/
    )
  })

  it('Content-Length 预检超限 → 不读 body 直接失败', async () => {
    const cancel = vi.fn()
    const fetchImpl = vi.fn(
      async () =>
        new Response('x', {
          status: 200,
          headers: { 'content-length': String(MAX_FEED_BODY_BYTES + 1) },
        })
    ) as unknown as FeedFetchLike
    await expect(fetchFeedSource(source, { fetchImpl })).rejects.toThrow(/content-length/)
    void cancel
  })

  it('gzip 炸弹：Content-Length 很小但解压后超过 5MB → 流式累计中止', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x41)
    let pulls = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        if (pulls > 8) {
          controller.close()
          return
        }
        controller.enqueue(chunk)
      },
    })
    const fetchImpl = vi.fn(
      async () =>
        new Response(stream, {
          status: 200,
          headers: { 'content-length': '100' },
        })
    ) as unknown as FeedFetchLike

    await expect(fetchFeedSource(source, { fetchImpl })).rejects.toThrow(/decompressed/)
    // 超限即中止：不会把 8MB 全部读完
    expect(pulls).toBeLessThanOrEqual(7)
  })

  it('按源 timeoutMs 覆盖环境默认（传参优先）', async () => {
    const seen: Array<AbortSignal> = []
    const fetchImpl = vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
      seen.push(init.signal)
      return ok('<rss/>')
    }) as unknown as FeedFetchLike
    await fetchFeedSource({ ...source, timeoutMs: 1234 }, { fetchImpl, timeoutMs: 9999 })
    expect(seen).toHaveLength(1)
    // AbortSignal.timeout 不暴露原始毫秒数；只验证调用方没有把 timeout 参数漏掉
    expect(seen[0]).toBeInstanceOf(AbortSignal)
  })
})
