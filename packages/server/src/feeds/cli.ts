/**
 * 前沿汇总 CLI（票 FD-1-S2，`feeds:fetch`）。
 *
 * 用法（`packages/server` 目录下）：
 *   node --import tsx src/feeds/cli.ts [--force] [--date=YYYY-MM-DD] [--no-summary]
 *   node --import tsx src/feeds/cli.ts --date=YYYY-MM-DD --summary-only
 *
 * - 不带 `--force`：当天已生成则跳过（零网络）；
 * - `--force`：重跑当日（覆盖当日汇总快照；已收录条目不重复进汇总，摘要不重写 ready）；
 * - `--summary-only`：只补该日 pending/failed 摘要，不抓 feed、不重跑装配；
 * - `--no-summary`：跑完装配立即退出，不等摘要（默认会等队列跑完，便于人工核对）。
 *
 * 退出码：参数非法 / 无汇总走 1；单源失败**不**让进程失败（全源失败也写 ready 行，
 * 这正是 A4 要验证的路径）。
 */
import '../env.js'
import { initDb } from '../db/index.js'
import { isValidDigestDate, localDateString } from './date.js'
import { runFeedDigest } from './digest.js'
import { getFeedDigest, getFeedItemsByDate } from './store.js'
import { __flushSummaries, enqueueSummaryRun } from './summary.js'

interface CliArgs {
  date?: string
  force: boolean
  summaryOnly: boolean
  noSummary: boolean
}

function parseArgs(argv: ReadonlyArray<string>): CliArgs | string {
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
      args.date = argv[i + 1]
      i += 1
      continue
    }
    if (arg.startsWith('--date=')) {
      args.date = arg.slice('--date='.length)
      continue
    }
    return `unknown argument: ${arg}`
  }
  if (args.date !== undefined && !isValidDigestDate(args.date)) {
    return `invalid --date: ${args.date} (expected YYYY-MM-DD)`
  }
  return args
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2))
  if (typeof parsed === 'string') {
    console.error(`[feeds-cli] ${parsed}`)
    return 1
  }

  initDb()
  const date = parsed.date ?? localDateString()

  if (parsed.summaryOnly) {
    if (getFeedDigest(date) === undefined) {
      console.error(`[feeds-cli] no feed digest for ${date}; run without --summary-only first`)
      return 1
    }
    const queued = enqueueSummaryRun(date)
    console.log(`[feeds-cli] summary-retry date=${date} queued=${queued}`)
    await __flushSummaries()
    console.log(`[feeds-cli] summary-retry finished date=${date}`)
    return 0
  }

  const result = await runFeedDigest({
    date,
    force: parsed.force,
    enqueueSummaries: !parsed.noSummary,
  })

  if (!result.created) {
    console.log(`[feeds-cli] digest already exists for ${date}; use --force to rerun`)
  }
  for (const source of result.sources) {
    const state = source.ok ? 'ok' : 'FAIL'
    console.log(
      `[feeds-cli] ${state.padEnd(4)} ${source.id} via=${source.via ?? 'null'} items=${source.itemCount} skipped=${source.skippedCount} stale=${source.stale}` +
        (source.error ? ` error=${source.error}` : '')
    )
  }
  console.log(
    `[feeds-cli] date=${result.date} items=${getFeedItemsByDate(result.date).length} sources_ok=${result.sources.filter((s) => s.ok).length}/${result.sources.length}`
  )

  if (!parsed.noSummary) {
    // runFeedDigest 已异步入队；这里等它跑完，CLI 退出前摘要已落库
    enqueueSummaryRun(date)
    await __flushSummaries()
    const rows = getFeedItemsByDate(date)
    const counts = { ready: 0, pending: 0, failed: 0, empty: 0 }
    for (const row of rows) counts[row.summary_status] += 1
    console.log(
      `[feeds-cli] summaries ready=${counts.ready} pending=${counts.pending} failed=${counts.failed} empty=${counts.empty}`
    )
  }

  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((err) => {
    console.error('[feeds-cli] fatal:', err instanceof Error ? (err.stack ?? err.message) : err)
    process.exitCode = 1
  })
