/**
 * 前沿每日汇总 REST API（票 FD-1 / FD-2）。
 *
 * - `GET /api/feeds/digest?date=YYYY-MM-DD`（省略 = 今天）
 *   - 200 `{ date, status:'ready', generatedAt, disabledCount, sources[], items[] }`
 *   - 200 `{ date, status:'missing', generatedAt:null, disabledCount, sources:[], items:[] }`
 *     ——**未生成不是 404**（契约）；404 会让前端把「今天还没跑」写成异常分支。
 *   - 400：`date` 形状/日历日非法（`2026-02-30` / `2026-12-5`）。
 * - `GET /api/feeds/digests?days=60`：可用日期列表（只列 ready，倒序）。
 * - `POST /api/feeds/digest/:date/summary-retry`：只补该日 pending/failed 摘要。
 * - `POST /api/feeds/digest/refresh`：手动重拉（页面「重新拉取」/「重试此源」），202。
 *
 * 纯读接口只调 `feeds/store.ts`，不触发抓取；字段换算只在这里发生一次：
 * DB 行 `snake_case` → 契约 `camelCase`（`FeedItemSchema` 是单一事实源）。
 * **API 的 `items[].summary` 读 `summary_zh`**（产物），不是 `feed_items.summary`（材料）。
 */
import type { FastifyInstance } from 'fastify'
import {
  FeedSourceStatusSchema,
  type FeedDigest,
  type FeedItem,
  type FeedSourceStatus,
  type FeedSummaryRetryResult,
} from '@cat-study/shared'
import { createLogger } from '../logger.js'
import { messageOf } from '../utils.js'
import { isValidDigestDate, localDateString } from '../feeds/date.js'
import { refreshFeedDigest, refreshFeedSource, sortFeedItems } from '../feeds/digest.js'
import { disabledFeedSourceCount, enabledFeedSources } from '../feeds/sources.js'
import { getFeedDigest, getFeedItemsByDate, listReadyFeedDates } from '../feeds/store.js'
import { enqueueSummaryRun } from '../feeds/summary.js'

const log = createLogger('feeds')

/**
 * 手动重拉在飞守卫，按 `${date}:${sourceId ?? '*'}` 分键：
 * - 同一目标连点 → 幂等接受（202，不叠跑）；
 * - 同日不同源 → 各自执行（不能因为源 A 在飞就静默吞掉源 B）；
 * - 整轮重拉与单源重试互斥（避免两份 sources_json 快照互相覆盖）→ 409。
 */
const refreshInFlight = new Map<string, Promise<unknown>>()

/** 测试用：清空模块级在飞表（用例间隔离） */
export function __test_resetRefreshInFlight(): void {
  refreshInFlight.clear()
}

/** 测试用：当前在飞键（断言「不同源并发都执行」） */
export function __test_inFlightKeys(): string[] {
  return [...refreshInFlight.keys()]
}

function inFlightKeysForDate(date: string): string[] {
  const prefix = `${date}:`
  return [...refreshInFlight.keys()].filter((key) => key.startsWith(prefix))
}

/** 当日已生成但需要读当前配置的只有 `missing`；ready 读快照 */
function currentDisabledCount(): number {
  return disabledFeedSourceCount()
}

function mapItem(row: ReturnType<typeof getFeedItemsByDate>[number]): FeedItem {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    title: row.title,
    url: row.url,
    summary: row.summary_status === 'ready' ? row.summary_zh : null,
    summaryStatus: row.summary_status,
    publishedAt: row.published_at,
    heat:
      row.heat_points === null
        ? null
        : { points: row.heat_points, comments: row.heat_comments ?? 0 },
  }
}

function parseDateQuery(raw: string | undefined): string | null {
  if (raw === undefined || raw === '') return localDateString()
  return isValidDigestDate(raw) ? raw : null
}

export async function feedRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/feeds/digest', async (req, reply) => {
    const { date: rawDate } = req.query as { date?: string }
    const date = parseDateQuery(rawDate)
    if (date === null) {
      return reply.status(400).send({ error: 'date must be a valid YYYY-MM-DD date' })
    }

    const row = getFeedDigest(date)
    if (row === undefined) {
      const missing: FeedDigest = {
        date,
        status: 'missing',
        generatedAt: null,
        disabledCount: currentDisabledCount(),
        sources: [],
        items: [],
      }
      return reply.send(missing)
    }

    // 库里的快照是写入时 `JSON.stringify` 的产物；解析失败/形状漂移 = 数据损坏，
    // 让 Zod 抛错走 500（不静默回空数组——那会把「数据坏了」伪装成「没有源」）。
    // 老快照缺 `skippedCount` / `stale` / `via` 时由 schema 的 default 补 0/false/null。
    const sources: FeedSourceStatus[] = FeedSourceStatusSchema.array().parse(
      JSON.parse(row.sources_json)
    )
    const rows = getFeedItemsByDate(date)
    const items = sortFeedItems(
      rows,
      enabledFeedSources().map((s) => s.id)
    ).map(mapItem)

    const digest: FeedDigest = {
      date: row.date,
      status: 'ready',
      generatedAt: row.generated_at,
      disabledCount: row.disabled_count,
      sources,
      items,
    }
    return reply.send(digest)
  })

  app.get('/api/feeds/digests', async (req, reply) => {
    const { days: rawDays } = req.query as { days?: string }
    const days = rawDays === undefined || rawDays === '' ? 60 : Number(rawDays)
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      return reply.status(400).send({ error: 'days must be an integer between 1 and 365' })
    }

    const dates = listReadyFeedDates(days).map((row) => ({
      date: row.date,
      itemCount: row.item_count,
      generatedAt: row.generated_at,
    }))
    // `today` 由 server 下发：浏览器时区可能与 server 不同，前端不能用本地日历日判断
    // 「这个日期是不是今天」（否则远端浏览器会看不到/看错「重新拉取」按钮）。
    return reply.send({ dates, today: localDateString() })
  })

  app.post('/api/feeds/digest/:date/summary-retry', async (req, reply) => {
    const { date } = req.params as { date: string }
    if (!isValidDigestDate(date)) {
      return reply.status(400).send({ error: 'date must be a valid YYYY-MM-DD date' })
    }
    if (getFeedDigest(date) === undefined) {
      return reply.status(404).send({ error: `no feed digest for ${date}` })
    }

    const queued = enqueueSummaryRun(date)
    const body: FeedSummaryRetryResult = { date, queued }
    return reply.status(202).send(body)
  })

  /**
   * 手动重拉：`{ sourceId?, date? }`。
   * - `sourceId` 给了 = 只重抓该源并合并回当日快照（页面失败源行「重试此源」）；
   * - 没给 = 整轮重跑（页面「重新拉取」）。
   * **只允许今天**：历史日期是只读快照，抓的是「当前 feed」，写进历史 `digest_date` 会
   * 不可逆地污染历史（P2-2）；历史日期只能走 `summary-retry` 补摘要。
   * 202 立即返回，后台跑完由页面轮询 `GET /digest` 看到新 `generatedAt`。
   */
  app.post('/api/feeds/digest/refresh', async (req, reply) => {
    const body = (req.body ?? {}) as { sourceId?: unknown; date?: unknown }
    const date = typeof body.date === 'string' && body.date !== '' ? body.date : localDateString()
    if (!isValidDigestDate(date)) {
      return reply.status(400).send({ error: 'date must be a valid YYYY-MM-DD date' })
    }
    if (date !== localDateString()) {
      return reply.status(400).send({
        error:
          'refresh is only allowed for today; historical dates are read-only (use summary-retry)',
      })
    }

    const sourceId = typeof body.sourceId === 'string' ? body.sourceId : undefined
    if (sourceId !== undefined && !enabledFeedSources().some((s) => s.id === sourceId)) {
      return reply.status(400).send({ error: `unknown feed source: ${sourceId}` })
    }

    const key = `${date}:${sourceId ?? '*'}`
    // 同一目标连点必须先于「忙」判定：否则整轮连点会得到 409，与注释/文档写的
    // 「同一目标幂等接受 202」不符（P3-2）。
    if (refreshInFlight.has(key)) {
      return reply.status(202).send({ accepted: true, date, sourceId: sourceId ?? null })
    }
    const busy = inFlightKeysForDate(date)
    const wholeDayBusy = busy.includes(`${date}:*`)
    if (sourceId === undefined && busy.length > 0) {
      return reply.status(409).send({ error: 'a refresh for this date is already in progress' })
    }
    if (sourceId !== undefined && wholeDayBusy) {
      return reply
        .status(409)
        .send({ error: 'a full refresh for this date is already in progress' })
    }

    const task = (sourceId ? refreshFeedSource(sourceId, { date }) : refreshFeedDigest({ date }))
      .catch((err) => {
        log.error('手动重拉失败', { date, sourceId, error: messageOf(err) })
      })
      .finally(() => {
        refreshInFlight.delete(key)
      })
    refreshInFlight.set(key, task)
    return reply.status(202).send({ accepted: true, date, sourceId: sourceId ?? null })
  })
}
