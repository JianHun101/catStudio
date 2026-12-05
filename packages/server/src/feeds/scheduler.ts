/**
 * 前沿每日汇总调度器（票 FD-1）。
 *
 * 契约（店长派活单）：
 * - server 启动 **10s 后首跑**，之后每小时 tick 一次；
 * - **当天已生成则跳过**（判据是 `feed_digests` 有该日行，不是内存标记——进程重启后
 *   仍成立）；
 * - `CATSTUDY_PROBE_MODE=1` 跳过并打一条 warn（探针实例只读，不发起真实抓取）；
 * - `FEEDS_ENABLED=0` 关闭；
 * - 单轮失败**不阻塞后续轮次**，错误进日志。
 *
 * 为什么 runner 由参数注入：阶段 1 先落调度骨架，真正的抓取/解析在阶段 2（依赖
 * `fast-xml-parser`，审批通过后接线）。默认 runner **显式抛错**而不是空转——空转会让
 * 「调度器在跑但什么都没生成」看起来像正常；抛错至少每次都在日志里说明原因。
 */
import { createLogger } from '../logger.js'
import { isProbeMode } from '../probe-mode.js'
import { messageOf } from '../utils.js'
import { localDateString } from './date.js'
import { hasFeedDigest } from './store.js'

const log = createLogger('feeds')

/** 启动后首跑延迟（契约 10s；导出给测试与文档共用） */
export const FEEDS_INITIAL_DELAY_MS = 10_000
/** 周期（契约每小时） */
export const FEEDS_INTERVAL_MS = 60 * 60 * 1000

/**
 * `FEEDS_ENABLED` 取值口径：显式关闭才关（`0` / `false`，大小写与首尾空白不敏感）。
 * 未设置 = 开启——与 `.env.example` 的默认值一致，避免「忘了配就静默没有功能」。
 */
export function isFeedsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.FEEDS_ENABLED ?? '').trim().toLowerCase()
  return raw !== '0' && raw !== 'false'
}

/** 阶段 1 的占位 runner：阶段 2 由 `digest.ts` 的入口替换（见文件头）。 */
async function defaultRun(): Promise<void> {
  throw new Error(
    'feeds digest runner 尚未接线：阶段 2（parse/fetch/digest）待 fast-xml-parser 依赖审批'
  )
}

export interface FeedsSchedulerOptions {
  /** 抓取并落库一轮；不传 = 阶段 1 的显式抛错占位。 */
  run?: () => Promise<void>
  /** 时钟注入（测试固定「今天」用）；默认 `new Date()`。 */
  now?: () => Date
  initialDelayMs?: number
  intervalMs?: number
}

/**
 * 启动调度器，返回停止函数（幂等；shutdown 链调用）。
 *
 * 两个定时器都 `unref()`：不阻止进程退出。`stopped`/`running` 是闭包内状态——
 * 前者防停止后仍有在飞 tick 写库，后者防上一轮没结束就叠一轮（抓取可能超过 1 小时）。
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

  const run = options.run ?? defaultRun
  const now = options.now ?? (() => new Date())
  let running = false
  let stopped = false

  const tick = async (phase: 'startup' | 'hourly'): Promise<void> => {
    if (stopped) return
    if (running) {
      log.warn('上一轮 feeds 抓取未结束，跳过本轮', { phase })
      return
    }
    const date = localDateString(now())
    if (hasFeedDigest(date)) {
      log.debug('今日 feed 汇总已生成，跳过', { date, phase })
      return
    }

    running = true
    try {
      await run()
      log.info('feeds 汇总完成', { date, phase })
    } catch (err) {
      log.error('feeds 汇总失败（不阻塞后续轮次）', { date, phase, error: messageOf(err) })
    } finally {
      running = false
    }
  }

  const initial = setTimeout(
    () => void tick('startup'),
    options.initialDelayMs ?? FEEDS_INITIAL_DELAY_MS
  )
  const timer = setInterval(() => void tick('hourly'), options.intervalMs ?? FEEDS_INTERVAL_MS)
  initial.unref?.()
  timer.unref?.()

  return () => {
    stopped = true
    clearTimeout(initial)
    clearInterval(timer)
  }
}
