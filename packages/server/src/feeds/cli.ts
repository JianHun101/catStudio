/**
 * 前沿汇总 CLI 进程入口（票 FD-1-S2，`feeds:fetch`）。
 *
 * 用法（`packages/server` 目录下）：
 *   node --import tsx src/feeds/cli.ts [--force] [--date=YYYY-MM-DD] [--no-summary]
 *   node --import tsx src/feeds/cli.ts --date=YYYY-MM-DD --summary-only
 *
 * - 不带 `--force`：当天已生成则跳过（零网络）；
 * - `--force`：重跑当日（覆盖当日汇总快照；已收录条目不重复进汇总，摘要不重写 ready）；
 * - `--summary-only`：只补该日 pending/failed 摘要，不抓 feed、不重跑装配；
 * - `--no-summary`：跑完装配立即退出，不等摘要（默认会等队列跑完，便于人工核对）；
 * - **全量跑只允许今天**（`--date` 非今天且没带 `--summary-only` → exit 1）：历史
 *   `digest_date` 是只读快照，用当前 feed 重灌会不可逆地污染历史（P2-B）。
 *
 * 退出码：参数非法 / 无汇总走 1；单源失败**不**让进程失败（全源失败也写 ready 行，
 * 这正是 A4 要验证的路径）。
 *
 * 本文件只做进程接线；执行体在 `cli-run.ts`（可注入 `today`，供接线级单测）。
 */
import { runCli } from './cli-run.js'

runCli(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((err) => {
    console.error('[feeds-cli] fatal:', err instanceof Error ? (err.stack ?? err.message) : err)
    process.exitCode = 1
  })
