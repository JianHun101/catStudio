import { z } from 'zod'

// ─── Agent ──────────────────────────────────────────

export const AgentConfigSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  avatar: z.string(),
  systemPrompt: z.string(),
  llmProvider: z.string(),
  llmModel: z.string(),
  llmApiKey: z.string(),
  llmBaseUrl: z.string().optional(),
  effortLevel: z.enum(['low', 'medium', 'high', 'max']).optional(),
  // per-agent 静态运行配置：用户显式配置，严格校验（与 .env 容错哲学不同——非法值直接 400 暴露前端 bug）
  llmMaxTokens: z.number().int().min(1).max(131072).optional(),
  llmTemperature: z.number().min(0).max(2).optional(),
})

export const AgentCreateSchema = AgentConfigSchema.omit({ id: true })

// PATCH 入参：与 AgentCreate 对齐，但所有字段可缺省（partial）。llmEnvExtra 是 PATCH 独有字段
// （宽容字符串：JSON 原样落库、registry 消费时解析，无特殊校验），不在 AgentConfigSchema 中——
// 故在此 extend 而非改 AgentConfigSchema，避免 POST 行为变化。
export const AgentUpdateSchema = AgentConfigSchema.omit({ id: true }).partial().extend({
  llmEnvExtra: z.string().optional(),
})

// ─── Session ────────────────────────────────────────

export const SessionCreateSchema = z.object({
  title: z.string().min(1).max(100),
  agentIds: z.array(z.string()).min(1),
})

export const SessionUpdateSchema = z.object({
  title: z.string().min(1).max(100).optional(),
  addAgentIds: z.array(z.string()).optional(),
  removeAgentIds: z.array(z.string()).optional(),
  broadcastMode: z.boolean().optional(),
  /** 移动到分组；`null` = 回未分组。组是否存在/已删由路由查库判定（400），schema 只管形状 */
  groupId: z.string().min(1).nullable().optional(),
})

/**
 * 同会话回退（T1）：`POST /api/sessions/:id/rollback` 的 body。
 *
 * 只收一个 id——**删除范围由服务端算**（目标消息之后的全部消息）。前端传「要删哪些」
 * 会让排序键在两个进程里各算一次；传目标、服务端定序，是「判据单源」的落法。
 */
export const SessionRollbackSchema = z.object({
  messageId: z.string().min(1),
})

// ─── Message ────────────────────────────────────────

export const MessageSendSchema = z.object({
  sessionId: z.string(),
  content: z.string().min(1),
  mentions: z.array(z.string()).default([]),
  /** 用户消息附带的图片（base64 dataURL）。数量/大小上限由 server 运行时守卫执行（socketio.ts / routes/messages.ts），与 socket 路径行为一致 */
  images: z.array(z.string()).optional(),
  taskId: z.string().optional(),
})

// ─── Embedding Config ───────────────────────────────

export const EmbeddingConfigSchema = z.object({
  provider: z.string(),
  model: z.string(),
  apiKey: z.string(),
  baseUrl: z.string().optional(),
})

// ─── Document Block（多模态知识库契约，ADR 0009）───────
// 解析层 → 嵌入层的 ABI：所有来源（文本/图片/表格）归一为文档块。
// 开放枚举：text/image 一期用，table 槽位预留、结构到二期解析层定义（占位，无生产者产出）。
// 元数据核心字段钉死，其余 `.passthrough()` 自由扩展、向后兼容。

export const DocumentBlockMetaSchema = z
  .object({
    source: z.string(),
    page: z.number().int().optional(),
    headingLevel: z.number().int().min(1).optional(),
    crawledAt: z.string(),
  })
  .passthrough()

const DocumentBlockTextSchema = z.object({
  type: z.literal('text'),
  content: z.string(),
  meta: DocumentBlockMetaSchema,
})

const DocumentBlockImageSchema = z.object({
  type: z.literal('image'),
  content: z.string(),
  meta: DocumentBlockMetaSchema,
})

// table 为占位成员：结构（内容/阅读顺序/行列）二期解析层定义，一期无生产者产出。
const DocumentBlockTableSchema = z.object({
  type: z.literal('table'),
  meta: DocumentBlockMetaSchema,
})

export const DocumentBlockSchema = z.discriminatedUnion('type', [
  DocumentBlockTextSchema,
  DocumentBlockImageSchema,
  DocumentBlockTableSchema,
])

export type DocumentBlock = z.infer<typeof DocumentBlockSchema>
export type DocumentBlockMeta = z.infer<typeof DocumentBlockMetaSchema>

// ─── 前沿每日汇总（feed digest，票 FD-1 / FD-2）──────────────
// 契约的**单一事实源**：server 路由与 web 页面都从这里的 `z.infer` 取类型。
// `status='missing'`（今日还没生成）是合法响应，不是 404 —— 此时 `generatedAt` 为
// `null`、`sources` / `items` 为空数组；`ready` 时 `generatedAt` 必有值。
// `publishedAt` 由解析层归一为 ISO 8601 字符串；**缺失/非法时间的条目不进库**
// （不是用抓取时刻兜底 —— 那会把旧条目伪装成今天，直接废掉 60 天收录闸门）。

/** 摘要四态：`ready` 有产物；`pending` 未生成；`failed` 失败；`empty` 材料不足未调模型 */
export const FeedSummaryStatusSchema = z.enum(['ready', 'pending', 'failed', 'empty'])

/** HN 热度快照（只有 points 参与排序，comments 只展示） */
export const FeedHeatSchema = z.object({
  points: z.number().int().nonnegative(),
  comments: z.number().int().nonnegative(),
})

export const FeedItemSchema = z
  .object({
    id: z.number().int(),
    sourceId: z.string().min(1),
    sourceName: z.string().min(1),
    title: z.string(),
    // 原链接是承重字段：只收 http(s)（zod 的 `.url()` 会放行 ftp 等协议）
    url: z
      .string()
      .url()
      .refine((v) => /^https?:\/\//i.test(v), 'url 必须是 http(s) 链接'),
    /** API 字段 = `summary_zh` 产物；非 `ready` 恒 `null` */
    summary: z.string().nullable(),
    summaryStatus: FeedSummaryStatusSchema,
    publishedAt: z.string(),
    heat: FeedHeatSchema.nullable(),
  })
  .superRefine((item, ctx) => {
    // 两条一起钉：ready 必须非空（空串 ready 是反例），非 ready 必须是 null
    if (item.summaryStatus === 'ready' && (item.summary === null || item.summary.trim() === '')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['summary'],
        message: 'summaryStatus=ready 时 summary 必须非空',
      })
    }
    if (item.summaryStatus !== 'ready' && item.summary !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['summary'],
        message: 'summaryStatus 非 ready 时 summary 必须为 null',
      })
    }
  })

export const FeedSourceStatusSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    ok: z.boolean(),
    itemCount: z.number().int().nonnegative(),
    /** 缺发布时间 / 时间非法而跳过的条数；`ok:true` 时也要能显示（不与 error 混用） */
    skippedCount: z.number().int().nonnegative().default(0),
    /** 本次 feed 有内容但全部早于 60 天窗口（窗口内 0 候选） */
    stale: z.boolean().default(false),
    /** 实际抓取通道；`null` = 失败 */
    via: z.enum(['direct', 'mirror']).nullable().default(null),
    error: z.string().nullable(),
  })
  .superRefine((source, ctx) => {
    // 成功源不带失败原因：契约层兜住「ok:true 却 error 有值」的装配错误
    if (source.ok && source.error !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['error'],
        message: 'ok:true 时 error 必须为 null',
      })
    }
  })

export const FeedDigestSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    status: z.enum(['ready', 'missing']),
    generatedAt: z.string().nullable(),
    /** disabled 源数；ready 读当日快照，missing 读当前配置 */
    disabledCount: z.number().int().nonnegative().default(0),
    sources: z.array(FeedSourceStatusSchema),
    items: z.array(FeedItemSchema),
  })
  .superRefine((digest, ctx) => {
    // ready 必有生成时间；missing 必无（两态不能混，否则页面「生成于」会显示错）
    if (digest.status === 'ready' && digest.generatedAt === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['generatedAt'],
        message: 'status=ready 时 generatedAt 必须非空',
      })
    }
    if (digest.status === 'missing' && digest.generatedAt !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['generatedAt'],
        message: 'status=missing 时 generatedAt 必须为 null',
      })
    }
  })

/** 可用日期列表（`GET /api/feeds/digests`）；只列 ready 日期 */
export const FeedDigestDateSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  itemCount: z.number().int().nonnegative(),
  generatedAt: z.string(),
})

export const FeedDigestDatesSchema = z.object({
  dates: z.array(FeedDigestDateSchema),
  /** server 本地日历日；前端判断「是不是今天」用它，不用浏览器时区 */
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})

/** 摘要补跑响应（`POST /api/feeds/digest/:date/summary-retry`）；`queued` 只计本次新入队 */
export const FeedSummaryRetryResultSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  queued: z.number().int().nonnegative(),
})

export type FeedItem = z.infer<typeof FeedItemSchema>
export type FeedSourceStatus = z.infer<typeof FeedSourceStatusSchema>
export type FeedDigest = z.infer<typeof FeedDigestSchema>
export type FeedDigestDate = z.infer<typeof FeedDigestDateSchema>
export type FeedDigestDates = z.infer<typeof FeedDigestDatesSchema>
export type FeedSummaryStatus = z.infer<typeof FeedSummaryStatusSchema>
export type FeedHeat = z.infer<typeof FeedHeatSchema>
export type FeedSummaryRetryResult = z.infer<typeof FeedSummaryRetryResultSchema>
