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

/** 手动重拉在飞守卫：连点不叠跑，第二次仍回 202（幂等接受） */
let refreshInFlight: Promise<unknown> | null = null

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
    return reply.send({ dates })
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
   * 202 立即返回，后台跑完由页面轮询 `GET /digest` 看到新 `generatedAt`。
   */
  app.post('/api/feeds/digest/refresh', async (req, reply) => {
    const body = (req.body ?? {}) as { sourceId?: unknown; date?: unknown }
    const date = typeof body.date === 'string' && body.date !== '' ? body.date : localDateString()
    if (!isValidDigestDate(date)) {
      return reply.status(400).send({ error: 'date must be a valid YYYY-MM-DD date' })
    }

    const sourceId = typeof body.sourceId === 'string' ? body.sourceId : undefined
    if (sourceId !== undefined && !enabledFeedSources().some((s) => s.id === sourceId)) {
      return reply.status(400).send({ error: `unknown feed source: ${sourceId}` })
    }

    if (refreshInFlight === null) {
      refreshInFlight = (
        sourceId ? refreshFeedSource(sourceId, { date }) : refreshFeedDigest({ date })
      )
        .catch((err) => {
          log.error('手动重拉失败', { date, sourceId, error: messageOf(err) })
        })
        .finally(() => {
          refreshInFlight = null
        })
    }
    return reply.status(202).send({ accepted: true, date, sourceId: sourceId ?? null })
  })
}
