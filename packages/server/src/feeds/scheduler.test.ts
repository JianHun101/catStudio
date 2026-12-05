import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb } from '../test-helpers.js'
import { setDb, resetDb } from '../db/index.js'
import { setLogLevel } from '../logger.js'
import { saveFeedDigest } from './store.js'
import {
  FEEDS_INITIAL_DELAY_MS,
  FEEDS_INTERVAL_MS,
  isFeedsEnabled,
  startFeedsScheduler,
} from './scheduler.js'

/** 固定本地时钟：不依赖跑批机器的时区（`localDateString` 读的就是本地年月日） */
const fixedNow = (): Date => new Date(2026, 11, 5, 2, 0, 0)
const TODAY = '2026-12-05'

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

  it('probe 模式：跳过并打 warn，推进到首跑/周期都不调用 runner', async () => {
    vi.stubEnv('CATSTUDY_PROBE_MODE', '1')
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, initialDelayMs: 10, intervalMs: 100 })

    await vi.advanceTimersByTimeAsync(500)

    expect(run).not.toHaveBeenCalled()
    expect(captured.join('')).toContain('feeds scheduler skipped (probe mode)')
    stop()
  })

  it('FEEDS_ENABLED=0：不启动任何定时器', async () => {
    vi.stubEnv('FEEDS_ENABLED', '0')
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, initialDelayMs: 10, intervalMs: 100 })

    await vi.advanceTimersByTimeAsync(500)
    expect(run).not.toHaveBeenCalled()
    stop()
  })

  it('启动 10s 后首跑；同一日已有汇总则跳过', async () => {
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, now: fixedNow })

    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS - 1)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)

    // 第二轮：runner 没落库 ⇒ 仍未生成，照跑（判据是 DB 行，不是内存标记）
    await vi.advanceTimersByTimeAsync(FEEDS_INTERVAL_MS)
    expect(run).toHaveBeenCalledTimes(2)
    stop()
  })

  it('当天已生成（feed_digests 有行）⇒ 首跑与周期 tick 都不调用 runner', async () => {
    saveFeedDigest(TODAY, '2026-12-05T02:00:00.000Z', [])
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, now: fixedNow })

    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS + FEEDS_INTERVAL_MS)
    expect(run).not.toHaveBeenCalled()
    stop()
  })

  it('runner 落库后，同一日的下一个 tick 跳过', async () => {
    const run = vi.fn(async () => {
      saveFeedDigest(TODAY, '2026-12-05T02:00:00.000Z', [])
    })
    const stop = startFeedsScheduler({ run, now: fixedNow })

    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(FEEDS_INTERVAL_MS)
    expect(run).toHaveBeenCalledTimes(1)
    stop()
  })

  it('单轮失败不阻塞后续轮次：错误进日志，下一小时照跑', async () => {
    const run = vi.fn()
    run.mockRejectedValueOnce(new Error('boom'))
    run.mockResolvedValue(undefined)
    const stop = startFeedsScheduler({ run, now: fixedNow })

    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS)
    expect(run).toHaveBeenCalledTimes(1)
    expect(captured.join('')).toContain('feeds 汇总失败')
    expect(captured.join('')).toContain('boom')

    await vi.advanceTimersByTimeAsync(FEEDS_INTERVAL_MS)
    expect(run).toHaveBeenCalledTimes(2)
    stop()
  })

  it('上一轮未结束：下一个 tick 跳过（不叠抓取）', async () => {
    let resolveRun!: () => void
    const gate = new Promise<void>((resolve) => {
      resolveRun = resolve
    })
    const run = vi.fn(async () => {
      await gate
    })
    const stop = startFeedsScheduler({ run, now: fixedNow })

    await vi.advanceTimersByTimeAsync(FEEDS_INITIAL_DELAY_MS)
    expect(run).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(FEEDS_INTERVAL_MS)
    expect(run).toHaveBeenCalledTimes(1)
    expect(captured.join('')).toContain('上一轮 feeds 抓取未结束')

    resolveRun()
    await vi.advanceTimersByTimeAsync(0)
    stop()
  })

  it('stop() 后定时器不再触发', async () => {
    const run = vi.fn(async () => {})
    const stop = startFeedsScheduler({ run, initialDelayMs: 10, intervalMs: 100, now: fixedNow })
    stop()

    await vi.advanceTimersByTimeAsync(1000)
    expect(run).not.toHaveBeenCalled()
  })
})
