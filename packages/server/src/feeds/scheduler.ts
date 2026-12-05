/**
 * 前沿每日汇总调度器（票 FD-1 / FD-2）。
 *
 * 契约（用户裁决 + 店长派活单）：
 * - server **启动流程完成后 60 秒**后台检查当天是否已生成，未生成则跑（不占用启动时间）；
 * - **每小时 tick 一次**：跨过本地午夜后补当天汇总，不会因为进程连续运行而缺一天；
 *   当天已有 `feed_digests` 行就跳过——失败日也已写过 ready 行，所以这**不是自动重试**，
 *   真正「失败标注、由用户手动决定是否重拉」的语义不变；
 * - **当天已生成则跳过**（判据是 `feed_digests` 有该日行，不是内存标记——进程重启后仍成立）；
 * - `CATSTUDY_PROBE_MODE=1` 跳过并打一条 warn（探针实例只读，不发起真实抓取）；
 * - `FEEDS_ENABLED=0` 关闭；
 * - 单轮失败**不阻塞**（记日志），且不自动重试。
 *
 * runner 由参数注入：默认是 `runFeedDigest`，测试注入桩即可验证「已生成跳过 / 探针跳过 /
 * 失败不抛出 / 跨天补跑」这些调度语义，不必真上网。
 */
import { createLogger } from '../logger.js'
import { isProbeMode } from '../probe-mode.js'
import { messageOf } from '../utils.js'
import { localDateString } from './date.js'
import { runFeedDigest } from './digest.js'
import { hasFeedDigest } from './store.js'

const log = createLogger('feeds')

/** 启动流程完成后首跑延迟（契约 60s；导出给测试与文档共用） */
export const FEEDS_INITIAL_DELAY_MS = 60_000
/** 首跑之后的检查周期：每小时看一次「今天有没有汇总」，跨天由此补上 */
export const FEEDS_TICK_INTERVAL_MS = 60 * 60 * 1000

/**
 * `FEEDS_ENABLED` 取值口径：显式关闭才关（`0` / `false`，大小写与首尾空白不敏感）。
 * 未设置 = 开启——与 `.env.example` 的默认值一致，避免「忘了配就静默没有功能」。
 */
export function isFeedsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.FEEDS_ENABLED ?? '').trim().toLowerCase()
  return raw !== '0' && raw !== 'false'
}

export interface FeedsSchedulerOptions {
  /** 抓取并落库一轮；不传 = `runFeedDigest`。 */
  run?: () => Promise<unknown>
  /** 时钟注入（测试固定「今天」用）；默认 `new Date()`。 */
  now?: () => Date
  initialDelayMs?: number
}

/**
 * 启动调度器，返回停止函数（幂等；shutdown 链调用）。
 *
 * 定时器都 `unref()`：不阻止进程退出。`stopped` / `running` 是闭包内状态——
 * 前者防停止后仍有在飞 tick 写库，后者防上一轮没结束就叠一轮。
 */
export function startFeedsScheduler(options: FeedsSchedulerOptions = {}): () => void {
  if (!isFeedsEnabled()) {
    log.info('feeds scheduler disabled (FEEDS_ENABLED=0)')
    return () => {}
  }
  if (isProbeMode()) {
    // A5 的判据串：探针启动日志里必须出现这一行，且不发起抓取。
    log.warn('feeds scheduler skipped (probe mode)')
    return () => {}
  }

  const run = options.run ?? (() => runFeedDigest())
  const now = options.now ?? (() => new Date())
  let running = false
  let stopped = false
  /** 本进程内已尝试过的日期：失败不自动重试（跨天后日期不同，自动恢复） */
  let attemptedDate: string | null = null

  const tick = async (): Promise<void> => {
    if (stopped) return
    if (running) {
      log.warn('上一轮 feeds 抓取未结束，跳过本轮')
      return
    }
    const date = localDateString(now())
    if (hasFeedDigest(date)) {
      log.debug('今日 feed 汇总已生成，跳过', { date })
      return
    }
    if (attemptedDate === date) {
      log.debug('今日 feed 汇总已尝试过且失败，不自动重试', { date })
      return
    }

    running = true
    attemptedDate = date
    try {
      await run()
      log.info('feeds 汇总完成', { date })
    } catch (err) {
      // 失败不自动重试：只记日志，页面按当日快照标失败，由用户手动重拉
      log.error('feeds 汇总失败（不自动重试）', { date, error: messageOf(err) })
    } finally {
      running = false
    }
  }

  const initial = setTimeout(() => void tick(), options.initialDelayMs ?? FEEDS_INITIAL_DELAY_MS)
  initial.unref?.()
  // 每小时检查一次：进程跨过本地午夜后，第二天由这里补跑（当天已有行则跳过）
  const interval = setInterval(() => void tick(), FEEDS_TICK_INTERVAL_MS)
  interval.unref?.()

  return () => {
    stopped = true
    clearTimeout(initial)
    clearInterval(interval)
  }
}
