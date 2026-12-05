/**
 * `cli-run.ts` 接线级单测（P3-2）：证明 `runCli` 真的调用了参数守卫与日期守卫，
 * 而不是只有 `cli-args.ts` 的纯函数被覆盖。拒绝路径必须发生在 `initDb()` 之前。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initDb } from '../db/index.js'
import { runCli } from './cli-run.js'

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>()
  return { ...actual, initDb: vi.fn() }
})

describe('feeds/cli-run · runCli 参数守卫接线', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.mocked(initDb).mockClear()
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    errorSpy.mockRestore()
    logSpy.mockRestore()
  })

  it('全量跑历史日期 → exit 1，且在 initDb 之前拒绝（不碰库/不抓网）', async () => {
    const code = await runCli(['--date=2026-12-04', '--no-summary'], { today: '2026-12-05' })
    expect(code).toBe(1)
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('only allowed with --summary-only')
    )
    expect(initDb).not.toHaveBeenCalled()
  })

  it('--force --summary-only 组合 → exit 1（force 被忽略会误导调用方）', async () => {
    const code = await runCli(['--force', '--summary-only'], { today: '2026-12-05' })
    expect(code).toBe(1)
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('cannot be combined'))
    expect(initDb).not.toHaveBeenCalled()
  })

  it('--date 后无值 → exit 1（不退化成今天全量跑）', async () => {
    const code = await runCli(['--date'], { today: '2026-12-05' })
    expect(code).toBe(1)
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('--date requires a value'))
    expect(initDb).not.toHaveBeenCalled()
  })

  it('非法日期 → exit 1，且在 initDb 之前拒绝', async () => {
    const code = await runCli(['--date=2026-02-30'], { today: '2026-12-05' })
    expect(code).toBe(1)
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('invalid --date'))
    expect(initDb).not.toHaveBeenCalled()
  })
})
