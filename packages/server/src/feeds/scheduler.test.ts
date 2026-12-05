import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb } from '../test-helpers.js'
import { setDb, resetDb } from '../db/index.js'
import { setLogLevel } from '../logger.js'
import { getFeedDigest, saveFeedDigest } from './store.js'
import { localDateString } from './date.js'
import {
  FEEDS_INITIAL_DELAY_MS,
  FEEDS_TICK_INTERVAL_MS,
  isFeedsEnabled,
  startFeedsScheduler,
} from './scheduler.js'

/** 固定本地时钟：不依赖跑批机器的时区（`localDateString` 读的就是本地年月日） */
const fixedNow = (): Date => new Date(2026, 11, 5, 2, 0, 0)
const TODAY = '2026-12-05'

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

describe('feeds/scheduler', () => {
  let captured: string[] = []
  let stdoutSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    setDb(createTestDb())
    // 测试配置 LOG_LEVEL=error 会把 warn 过滤掉；本组要断 A5 的日志串，先放开。
    setLogLevel('debug')
    vi.useFakeTimers()
    vi.stubEnv('FEEDS_ENABLED', '1')
    vi.stubEnv('CATSTUDY_PROBE_MODE', '')
    captured = []
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => {
      captured.push(String(chunk))
      return true
    })
  })

  afterEach(() => {
    stdoutSpy.mockRestore()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    resetDb()
    setLogLevel('error')
  })

  it('FEEDS_ENABLED 取值口径：0/false 关闭，未设置/其它值开启', () => {
    expect(isFeedsEnabled({})).toBe(true)
    expect(isFeedsEnabled({ FEEDS_ENABLED: '' })).toBe(true)
    expect(isFeedsEnabled({ FEEDS_ENABLED: '1' })).toBe(true)
    expect(isFeedsEnabled({ FEEDS_ENABLED: ' FaLsE ' })).toBe(false)
    expect(isFeedsEnabled({ FEEDS_ENABLED: '0' })).toBe(false)
  })

  it('probe 模式：跳过并打 warn，不调用 runner（A5 判据串）', async () => {
    vi.stubEnv('CATSTUDY_PROBE_MODE', '1')
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, initialDelayMs: 10 })

    await vi.advanceTimersByTimeAsync(500)

    expect(run).not.toHaveBeenCalled()
    expect(captured.join('')).toContain('feeds scheduler skipped (probe mode)')
    stop()
  })

  it('FEEDS_ENABLED=0：不启动任何定时器', async () => {
    vi.stubEnv('FEEDS_ENABLED', '0')
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, initialDelayMs: 10 })

    await vi.advanceTimersByTimeAsync(500)
    expect(run).not.toHaveBeenCalled()
    stop()
  })

  it('启动流程完成后 60s 首跑；当天已生成后小时 tick 不重复跑', async () => {
    expect(FEEDS_INITIAL_DELAY_MS).toBe(60_000)
    expect(FEEDS_TICK_INTERVAL_MS).toBe(60 * 60 * 1000)
    // 真实 runner 会写 feed_digests 行；桩也照此写，才能测「当天已生成就跳过」
    const run = vi.fn(async () => {
      saveFeedDigest(TODAY, new Date().toISOString(), [status], 1)
    })
    const stop = startFeedsScheduler({ run, now: fixedNow })

    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS - 1)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000)
    expect(run).toHaveBeenCalledTimes(1)
    stop()
  })

  it('跨天：进程连续运行跨过本地午夜后，第二天会自动补跑一次（P1-1）', async () => {
    let nowMs = new Date(2026, 11, 5, 23, 0, 0).getTime()
    const now = (): Date => new Date(nowMs)
    const run = vi.fn(async () => {
      saveFeedDigest(localDateString(now()), new Date().toISOString(), [status], 1)
    })
    const stop = startFeedsScheduler({ run, now })

    // 23:01 首跑（12-05）
    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS)
    expect(run).toHaveBeenCalledTimes(1)
    expect(localDateString(now())).toBe('2026-12-05')

    // 跨到 12-06 之后的下一个整点 tick（00:01）再跑一次
    nowMs = new Date(2026, 11, 6, 0, 0, 0).getTime()
    await vi.advanceTimersByTimeAsync(FEEDS_TICK_INTERVAL_MS)
    expect(run).toHaveBeenCalledTimes(2)
    expect(getFeedDigest('2026-12-06')).toBeDefined()

    // 12-06 已生成后，下一个 tick 不重复
    await vi.advanceTimersByTimeAsync(FEEDS_TICK_INTERVAL_MS)
    expect(run).toHaveBeenCalledTimes(2)
    stop()
  })

  it('当天已生成（feed_digests 有行）⇒ 不调用 runner', async () => {
    saveFeedDigest(TODAY, '2026-12-05T02:00:00.000Z', [status], 1)
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, now: fixedNow })

    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS)
    expect(run).not.toHaveBeenCalled()
    stop()
  })

  it('单轮失败不抛出、错误进日志，且当天不自动重跑（跨天恢复）', async () => {
    const run = vi.fn()
    run.mockRejectedValueOnce(new Error('boom'))
    const stop = startFeedsScheduler({ run, now: fixedNow })

    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS)
    expect(run).toHaveBeenCalledTimes(1)
    expect(captured.join('')).toContain('feeds 汇总失败')
    expect(captured.join('')).toContain('boom')

    // 失败日没有 feed_digests 行，但本进程记住「今天已尝试」，小时 tick 不再重试
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000)
    expect(run).toHaveBeenCalledTimes(1)
    stop()
  })

  it('stop() 后定时器不再触发（幂等：重复调用不抛）', async () => {
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, initialDelayMs: 10, now: fixedNow })
    stop()
    stop()

    await vi.advanceTimersByTimeAsync(1000)
    expect(run).not.toHaveBeenCalled()
  })
})
