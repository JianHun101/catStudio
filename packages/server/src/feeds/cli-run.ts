/**
 * `feeds:fetch` 的执行体（可从测试调用，`cli.ts` 只做进程入口）。
 *
 * 拆出来的唯一目的是让「参数守卫 + 退出码」这条接线可测：`cli-args.test.ts` 只测
 * 纯函数，如果有人删掉 `runCli` 里的 `checkCliDate` 调用，纯函数用例仍全绿（P3-2）。
 * 本模块导出 `runCli(argv, { today })`，测试注入 `today` 即可断言历史日期 exit 1，
 * 且守卫在 `initDb()` 之前——拒绝路径不碰库。
 *
 * 语义与 `cli.ts` 头注释一致：全量跑只允许今天；`--summary-only --date` 补历史摘要。
 */
import '../env.js'
import { initDb } from '../db/index.js'
import { checkCliDate, parseCliArgs } from './cli-args.js'
import { localDateString } from './date.js'
import { runFeedDigest } from './digest.js'
import { getFeedDigest, getFeedItemsByDate } from './store.js'
import { __flushSummaries, enqueueSummaryRun } from './summary.js'

export interface RunCliDeps {
  /** 服务端本地「今天」；只为单测注入，生产不传（默认 `localDateString()`） */
  today?: string
}

/** 返回进程退出码：0 成功，1 参数非法 / 无汇总可补 */
export async function runCli(argv: ReadonlyArray<string>, deps: RunCliDeps = {}): Promise<number> {
  const parsed = parseCliArgs(argv)
  if (typeof parsed === 'string') {
    console.error(`[feeds-cli] ${parsed}`)
    return 1
  }

  const today = deps.today ?? localDateString()
  const dateError = checkCliDate(parsed, today)
  if (dateError !== null) {
    console.error(`[feeds-cli] ${dateError}`)
    return 1
  }

  initDb()
  const date = parsed.date ?? today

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
