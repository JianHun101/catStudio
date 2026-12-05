/**
 * `feeds:fetch` 的参数解析与日期判定（抽成纯函数，CLI 入口与单测共用）。
 *
 * 关键规则（P2-B）：**全量跑只允许今天**。历史日期是只读快照，全量跑会把
 * 「当前 feed」里的新条目写进历史 `digest_date`，而 `digest_date` 首次写入后不再改，
 * 是不可逆的历史污染。历史日期只允许 `--summary-only`（补摘要，不抓 feed、不重装配）。
 *
 * 这条规则与 `routes/feeds.ts` 的 refresh 今天-only 同源：HTTP 与 CLI 两个入口不能
 * 一个堵一个漏。
 */
import { isValidDigestDate, localDateString } from './date.js'

export interface CliArgs {
  date?: string
  force: boolean
  summaryOnly: boolean
  noSummary: boolean
}

/** 解析 argv；返回 `string` = 参数错误（CLI 打印后 exit 1） */
export function parseCliArgs(argv: ReadonlyArray<string>): CliArgs | string {
  const args: CliArgs = { force: false, summaryOnly: false, noSummary: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--force') {
      args.force = true
      continue
    }
    if (arg === '--summary-only') {
      args.summaryOnly = true
      continue
    }
    if (arg === '--no-summary') {
      args.noSummary = true
      continue
    }
    if (arg === '--date') {
      const value = argv[i + 1]
      // `--date` 在末尾或后面紧跟另一个 flag：不能静默退化成「今天全量跑」
      if (value === undefined || value.startsWith('--')) {
        return '--date requires a value (YYYY-MM-DD)'
      }
      args.date = value
      i += 1
      continue
    }
    if (arg.startsWith('--date=')) {
      args.date = arg.slice('--date='.length)
      continue
    }
    return `unknown argument: ${arg}`
  }
  if (args.summaryOnly && args.force) {
    // `--summary-only` 不抓 feed，`--force` 对它没有意义——静默忽略会让调用方
    // 以为「强制重跑了」，参数面直接拒绝（P3-4）
    return '--force cannot be combined with --summary-only'
  }
  if (args.date !== undefined && !isValidDigestDate(args.date)) {
    return `invalid --date: ${args.date} (expected YYYY-MM-DD)`
  }
  return args
}

/**
 * 校验「日期 × 动作」组合；返回 `null` = 允许，字符串 = 拒绝原因。
 *
 * 判据用**服务端本地日期**（`localDateString`），与汇总落库口径一致；
 * `today` 参数只为单测注入，生产不传。
 */
export function checkCliDate(args: CliArgs, today: string = localDateString()): string | null {
  if (args.date === undefined) return null
  if (args.summaryOnly) return null
  if (args.date === today) return null
  return (
    `--date ${args.date} is only allowed with --summary-only: ` +
    'full runs are today-only (historical dates are read-only snapshots; ' +
    "re-fetching today's feed into a historical digest_date would be irreversible)"
  )
}
