import { describe, it, expect } from 'vitest'
import { checkCliDate, parseCliArgs, type CliArgs } from './cli-args.js'

const TODAY = '2026-12-05'

function args(over: Partial<CliArgs> = {}): CliArgs {
  return { force: false, summaryOnly: false, noSummary: false, ...over }
}

describe('feeds/cli-args · parseCliArgs', () => {
  it('无参数：默认全量、非 force、非 summary-only', () => {
    expect(parseCliArgs([])).toEqual({
      force: false,
      summaryOnly: false,
      noSummary: false,
    })
  })

  it('--date 两种写法（空格 / 等号）等价', () => {
    expect(parseCliArgs(['--date', TODAY])).toMatchObject({ date: TODAY })
    expect(parseCliArgs([`--date=${TODAY}`])).toMatchObject({ date: TODAY })
  })

  it('非法日期 / 未知参数 → 返回错误串（CLI exit 1）', () => {
    expect(parseCliArgs(['--date=2026-02-30'])).toMatch(/invalid --date/)
    expect(parseCliArgs(['--nope'])).toMatch(/unknown argument/)
  })

  it('--date 在末尾或紧跟另一个 flag → 错误，不退化成今天全量跑（P3-1）', () => {
    expect(parseCliArgs(['--date'])).toMatch(/--date requires a value/)
    expect(parseCliArgs(['--date', '--force'])).toMatch(/--date requires a value/)
  })

  it('--force 与 --summary-only 组合 → 错误（force 对补摘要无意义，P3-4）', () => {
    expect(parseCliArgs(['--force', '--summary-only'])).toMatch(/cannot be combined/)
    expect(parseCliArgs(['--force', '--summary-only', `--date=${TODAY}`])).toMatch(
      /cannot be combined/
    )
  })
})

describe('feeds/cli-args · checkCliDate（P2-B）', () => {
  it('不带 --date：允许（默认今天）', () => {
    expect(checkCliDate(args(), TODAY)).toBeNull()
  })

  it('全量跑 --date 非今天 → 拒绝（历史 digest_date 是只读快照）', () => {
    const error = checkCliDate(args({ date: '2026-12-04' }), TODAY)
    expect(error).toMatch(/only allowed with --summary-only/)
  })

  it('全量跑 --date 今天 → 允许；带 --force 也只允许今天', () => {
    expect(checkCliDate(args({ date: TODAY }), TODAY)).toBeNull()
    expect(checkCliDate(args({ date: TODAY, force: true }), TODAY)).toBeNull()
    expect(checkCliDate(args({ date: '2026-12-04', force: true }), TODAY)).not.toBeNull()
  })

  it('--summary-only 允许历史日期（只补摘要，不抓 feed、不写 digest_date）', () => {
    expect(checkCliDate(args({ date: '2026-12-04', summaryOnly: true }), TODAY)).toBeNull()
  })
})
