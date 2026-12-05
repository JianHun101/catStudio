/**
 * 前沿每日汇总 REST API（票 FD-1）。
 *
 * - `GET /api/feeds/digest?date=YYYY-MM-DD`（省略 = 今天）
 *   - 200 `{ date, status:'ready', generatedAt, sources[], items[] }`
 *   - 200 `{ date, status:'missing', generatedAt:null, sources:[], items:[] }`
 *     ——**未生成不是 404**（契约）；404 会让前端把「今天还没跑」写成异常分支。
 *   - 400：`date` 形状/日历日非法（`2026-02-30` / `2026-12-5`）。
 *
 * 纯读：只调 `feeds/store.ts`，不触发抓取（抓取归调度器/CLI）。字段换算只在这里发生
 * 一次：DB 行 `snake_case` → 契约 `camelCase`（`FeedItemSchema` 是单一事实源）。
 */
import type { FastifyInstance } from 'fastify'
import { FeedSourceStatusSchema, type FeedDigest, type FeedItem } from '@cat-study/shared'
import { isValidDigestDate, localDateString } from '../feeds/date.js'
import { getFeedDigest, getFeedItemsByDate } from '../feeds/store.js'

export async function feedRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/feeds/digest', async (req, reply) => {
    const { date: rawDate } = req.query as { date?: string }

    // 省略 / 空串 = 今天（与「格式非法」分开：前者是合法缺省，后者是调用方写错）
    if (rawDate !== undefined && rawDate !== '' && !isValidDigestDate(rawDate)) {
      return reply.status(400).send({ error: 'date must be a valid YYYY-MM-DD date' })
    }
    const date = rawDate !== undefined && rawDate !== '' ? rawDate : localDateString()

    const row = getFeedDigest(date)
    if (row === undefined) {
      const missing: FeedDigest = {
        date,
        status: 'missing',
        generatedAt: null,
        sources: [],
        items: [],
      }
      return reply.send(missing)
    }

    // 库里的快照是写入时 `JSON.stringify` 的产物；解析失败/形状漂移 = 数据损坏，
    // 让 Zod 抛错走 500（不静默回空数组——那会把「数据坏了」伪装成「没有源」）。
    const sources = FeedSourceStatusSchema.array().parse(JSON.parse(row.sources_json))
    const items: FeedItem[] = getFeedItemsByDate(date).map((item) => ({
      id: item.id,
      sourceId: item.source_id,
      sourceName: item.source_name,
      title: item.title,
      url: item.url,
      summary: item.summary,
      publishedAt: item.published_at,
    }))

    const digest: FeedDigest = {
      date: row.date,
      status: 'ready',
      generatedAt: row.generated_at,
      sources,
      items,
    }
    return reply.send(digest)
  })
}
