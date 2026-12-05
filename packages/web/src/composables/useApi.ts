import type {
  ExecutionMeta,
  FeedDigest,
  FeedDigestDates,
  FeedSummaryRetryResult,
  Message,
  SessionConfig,
  SessionGroup as SharedSessionGroup,
  TrashEntry as SharedTrashEntry,
} from '@cat-study/shared'

const BASE = '/api'
const DEFAULT_TIMEOUT = 10_000 // 10s，确保重试循环能推进

async function request<T>(path: string, options?: RequestInit & { timeout?: number }): Promise<T> {
  const { timeout = DEFAULT_TIMEOUT, ...fetchOptions } = options || {}
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)

  try {
    const hasBody = fetchOptions.body != null
    const res = await fetch(`${BASE}${path}`, {
      ...(hasBody ? { headers: { 'Content-Type': 'application/json' } } : {}),
      ...fetchOptions,
      signal: controller.signal,
    })
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      const detail = body?.message || body?.error || res.statusText
      // 根据状态码提供中文前缀
      let prefix = ''
      if (res.status === 404) prefix = '资源不存在：'
      else if (res.status === 409) prefix = '冲突：'
      else if (res.status >= 500) prefix = '服务器错误：'
      const err = new Error(`${prefix}${detail || `HTTP ${res.status}`}`) as any
      err.status = res.status
      err.body = body
      throw err
    }
    return res.json()
  } catch (err: any) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error(`请求超时 (${timeout / 1000}s)`) as any
      timeoutErr.status = 0
      throw timeoutErr
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 一条回复注入的**一节**记忆（服务端 `InjectedMemoryRef` 的投影，camelCase 由 server 出）。
 *
 * ⚠️ `bodyHead` 是**命中片**的正文全文，而注入进 prompt 的是 `getChunksBySection()`
 * 补齐的**整节**——二者不等价。抽屉文案与展开内容都**不得**声称「猫当时读到的就是这段」。
 */
export interface MemoryRef {
  docPath: string
  sectionAnchor: string
  breadcrumb: string | null
  sectionRank: number | null
  injectedPosition: number | null
  bodyHead: string | null
}

/**
 * 三态（**承重**）：混在一起会把「压根没查」算成「查了没用」，使用率的分母当场失真。
 * - `injected` 有节进 prompt
 * - `none` 检索跑了、一节没入选（`no-hit` / `filtered-empty` / `budget-exhausted` / `embed-failed` / `timeout` / `error`）
 * - `not-retrieved` **压根没检索**（无流水行，或 `reason ∈ {not-enabled, empty-query, skipped-a2a}`）
 */
export type MemoryRefState = 'injected' | 'none' | 'not-retrieved'

/**
 * 一条回复的记忆引用条目（`GET /api/sessions/:id/memory-refs` 的值）。
 *
 * 值**不是**裸 `MemoryRef[]`：裸数组装不下 `reason`，三态就分不开
 * （票面 §三 与 §四 A2 的冲突，取舍见 `routes/memory.ts` 头注）。
 */
export interface MemoryRefsEntry {
  state: MemoryRefState
  /** `retrieval_events.reason` 原值；`null` = 该消息没有检索流水行 */
  reason: string | null
  refs: MemoryRef[]
  /**
   * 回复正文里采纳的角标号（R14b，**读口派生、不落库**）；`state='injected'` 之外恒空。
   * 号 ↔ 节的映射按 `ref.injectedPosition` 匹配（不是 `refs` 的数组下标）。
   */
  markers: number[]
  /** 代码字面量（围栏 / 内联码）内的号——诊断列，**前端不渲染**（见 server `citationMarkers.ts`） */
  markersInCode: number[]
}

/**
 * 分组实体（契约：`docs/plans/session-groups-trash.md` §3.1）。T1 落地后直接用 shared 的
 * 类型，不再保留第二份「过渡类型」——字段漂移的窗口就此关闭。
 */
export type SessionGroup = SharedSessionGroup

/** 会话 + 所属分组（T1 起 `SessionConfig.groupId` 已是 `string | null`）。 */
export type GroupedSession = SessionConfig

/** 回收站条目（契约 `docs/plans/session-groups-trash.md` §3.1；shared 是唯一真相源）。 */
export type TrashEntry = SharedTrashEntry

/** 连接器绑定行——后端 snake_case 原样返回（routes/connectors.ts，无 camelCase 转换） */
export interface ConnectorBinding {
  id: string
  platform: string
  external_type: 'group' | 'private'
  external_id: string
  session_id: string
  created_at: string
}

/** OneBot/NapCat 生命周期状态——server 只读探测（TOKEN 服务端脱敏，只给掩码） */
export interface OneBotStatus {
  ok: boolean
  enabled: boolean
  apiBase: string
  running: boolean
  /** dev 启动时自动拉起 NapCat（.napcat-config.json autoStart，缺省 true）——与 config 契约同源 */
  autoStart: boolean
  launchCmdConfigured: boolean
  /** 启动命令就绪：模板非空且（无 {NAPCAT_PATH} 占位符 || 页面路径已配置）——start 按钮以此为准 */
  launchReady: boolean
  tokenConfigured: boolean
  tokenMasked: string
}

/** NapCat 启动路径配置（.napcat-config.json）——pathExists 在路径未配置时为 null；
 *  autoStart 缺省 true：旧配置无该字段 = 自动拉起（用户决策，行为不变） */
export interface NapcatConfig {
  ok: boolean
  napcatPath: string
  pathExists: boolean | null
  autoStart: boolean
}

/** NapCat 路径浏览条目（只读目录导航——浏览器拿不到本地路径，选择器走 server 列目录） */
export interface NapcatBrowseEntry {
  name: string
  type: 'dir' | 'file'
  executable: boolean
}

export interface NapcatBrowseResult {
  ok: boolean
  dir: string | null
  parent: string | null
  entries: NapcatBrowseEntry[]
}

/** context 阈值配置（context-config.json——80% 告警 / 90% 交接，服务端权威，缺文件返回默认值） */
export interface ContextConfig {
  warnThreshold: number
  handoffThreshold: number
  /** 上下文窗口上限（env MAX_CONTEXT_TOKENS 读，只读回显不回写） */
  maxContextTokens: number
}

/** 摘要配置（SUMMARY_MODEL/SUMMARY_API_KEY——写 .env 行级 patch，重启生效；key 不出 server 只给掩码） */
export interface SummaryConfig {
  summaryModel: string
  summaryBaseUrl: string
  summaryApiKeyMasked: string
  hasKey: boolean
  /** POST 后为 true——.env 写回需重启 server 才生效 */
  needsRestart: boolean
}

/** 铁律全文（GET /api/iron-laws——settings 表优先、seed-data.ts 常量兜底，运行期注入的全局策略） */
export interface IronLaws {
  coder: string
  reviewer: string
}

// ─── Eval 评估中心（E4-A 后端契约，snake_case 原样返回）─────────

/** 评分行（EvalScoreRow + join agents 的猫名；agent 已删除时 agent_name 为 null） */
export interface EvalScoreRow {
  id: string
  message_id: string
  session_id: string
  agent_id: string | null
  score: number
  dimensions: string | null
  judge_model: string
  sample_reason: string
  created_at: string
  agent_name: string | null
}

/** 按猫聚合（count / avg_score / low_score_rate≤2 占比，服务端 ROUND 2 位） */
export interface ScoreAggregate {
  agent_id: string | null
  agent_name: string | null
  count: number
  avg_score: number
  low_score_rate: number
}

/** 待回标样本（low_score 且无 user_feedback，附回复全文 + 前置上下文数组） */
export interface PendingReviewScore extends EvalScoreRow {
  reply_content: string
  reply_created_at: string
  context: Array<{
    id: string
    role: string
    agent_id: string | null
    content: string
    created_at: string
  }>
}

/** 盲标池一行（J1）。**刻意没有判官分字段**——不是漏了：盲标是方法论硬要求，
 *  标注界面显示判官分会把「一致性」测成「锚定后的顺从」。类型层面也不给，加字段
 *  就得先改这里（契约变更点集中在一处）。 */
export interface LabelPoolRow {
  id: string
  session_id: string
  agent_id: string | null
  content: string
  created_at: string
  agent_name: string | null
  /** 回复**之前**最近 10 条上下文（E1 契约 D）。没有它标注者只看得到孤零零一句回复，
   *  「这句答得对不对」在无上下文的条件下根本判不了。与回标 tab 的 `context` 同一份
   *  取数（`getContextBefore`，同一路由文件里逐字同款）。 */
  context: Array<{
    id: string
    role: string
    agent_id: string | null
    content: string
    created_at: string
  }>
}

/** 任务结局分布（E4-B 契约缺口裁决补充的路由）：U 根/H 根 outcome 计数 + open + 版本偏差 */
export interface EpisodeStats {
  versionStale: number
  uRoot: Record<string, number>
  hRoot: Record<string, number>
  open: number
}

// ─── E1 检索跑批报告（GET /eval/retrieval/*）─────────────────────────
// 报告本体是 `scripts/eval/retrieval-baseline.mjs` 的**手工跑批**产物（跑批要起嵌入
// sidecar，前端不能触发）⇒ 页面数字永远是「上一次跑批」的快照，不是实时水位。

/** 报告清单一行（日期选择器用）。`writtenAt` 取自**文件 mtime**——报告本体零时间量
 *  （B1：同树同库两跑逐字节一致，`.md` 与 `.json` 两份产物各自成立），
 *  所以「生成时刻」只能由文件系统给。 */
export interface RetrievalReportSummary {
  date: string
  file: string
  writtenAt: string | null
}

/** 明细里一个未命中锚点的归因行（与跑批脚本的 `scoreEntry.details` 同形，
 *  snake_case 的 `doc_path` 到这一层已被换成 `docPath`——**报告 json 里就是 camelCase**）。 */
export interface RetrievalAnchorDetail {
  docPath: string
  sectionAnchor: string
  status: string
  drop: string | null
  distance?: number | null
  channel?: string | null
  queryIndex?: number
  rank?: number
  source?: string
}

/** 一条黄金集条目的评分（real / constructed / negative 三类同形）。 */
export interface RetrievalScoreRow {
  id: string
  kind: string
  reason: string
  expectTotal: number
  hit: number
  /** `null` = 该条 `expect` 为空，「没标」与「没命中」不是一回事 */
  recall: number | null
  preThreshold: number
  preThresholdRate: number | null
  details: RetrievalAnchorDetail[]
  forbidHit: Array<{ docPath: string; sectionAnchor: string }>
}

/** 一组条目的汇总（`recallMean` / `preThresholdRateMean` = **集均**；micro 版另列备查） */
export interface RetrievalGroupSummary {
  n: number
  scoredN: number
  expectTotal: number
  hit: number
  recallMean: number | null
  microRecall: number | null
  preThreshold: number
  preThresholdRateMean: number | null
  microPreThresholdRate: number | null
}

/** 报告本体 = 跑批脚本喂给 `renderReport` 的**同一份 ctx** + 顶层 `schema`。
 *  字段名随生产类型（camelCase）——与 md 报告是同一份数据的两种渲染。 */
export interface RetrievalReport {
  schema: number
  date: string
  dbPath: string
  dbRows: number
  dbDocs: number
  goldenFile: string
  goldenData: { version: number; entries: unknown[]; meta?: { frozenCorpusRef?: string } }
  goldenCounts: Record<string, number>
  liveDocs: number
  rotten: number
  indexFreshness: { checked: number; stale: number }
  /** `topKSource` 是 2026-11 起新增的来源读数；旧报告 JSON 没有该字段 ⇒ 可选 */
  params: {
    topK: number
    maxDistance: number
    probeN: number
    topKSource?: 'settings' | 'env' | 'default'
  }
  /** `handshaked` 是**加工后的布尔**，不是端口号本身——端口每跑一变，落进产物就破 B1
   *  （见跑批脚本 `reportCtx.embed` 的注释）。布尔承载「这次跑批有没有握手到 sidecar」
   *  这个信号（md 侧渲染它）；**界面只消费上面的 `model` / `dim`**，端口号没有消费方。
   *  `handshaked` **必填**：`reportCtx.embed` 恒产出布尔（由 `port > 0` 推导），
   *  写成可选只会让消费方多一条「字段可能缺失」的假分支。 */
  embed: { model?: string | null; dim?: number | null; handshaked: boolean }
  groups: { real: RetrievalGroupSummary; constructed: RetrievalGroupSummary }
  scores: RetrievalScoreRow[]
  /** canary 反对照（测量工具真空性）：必中条目必须满分、必不中必须零分 */
  canary: Array<RetrievalScoreRow & { query: string; expectKind: string; ok: boolean }>
  negatives: RetrievalScoreRow[]
  maxDistance: number
  recheck: { entries: number }
}

// ─── P1 链路视图（GET /eval/l1-metrics + GET /eval/chains，契约由 P1-A 冻结在字段级）──
// 两条响应均为**平铺**（无 `ok` 外壳）——与上方 E4-A 的 `{ ok, … }` 不同，照契约读顶层字段。

/** 评估告警字段（settings 表 `eval_alert_config` 的 key 集合） */
export type EvalAlertField =
  'successRate' | 'timeoutRate' | 'reworkRate' | 'minExecutions' | 'minVerdicts'

/** 评估告警配置（三条告警线是小数，0.3 = 30%；两个门限是条数整数） */
export interface EvalAlertConfig {
  successRate: number
  timeoutRate: number
  reworkRate: number
  minExecutions: number
  minVerdicts: number
}

/** GET/POST /api/config/eval-alert 响应：source 是每字段生效来源（settings 优先、env 兜底） */
export interface EvalAlertConfigResponse {
  ok: boolean
  config: EvalAlertConfig
  source: Record<EvalAlertField, 'settings' | 'env'>
}

/** 检索 topK 的生效来源（settings 表 `memory_top_k` > `MEMORY_TOP_K` > 默认 3） */
export type RetrievalTopKSource = 'settings' | 'env' | 'default'

/** GET /api/config/retrieval 响应：生效 topK + 来源 + 回落/默认读数 */
export interface RetrievalConfig {
  topK: number
  topKSource: RetrievalTopKSource
  /** env 读数（未设置 / 空串 / 坏值 ⇒ null） */
  envTopK: number | null
  defaultTopK: number
  /** 距离阈值只读回显（本票不开放配置） */
  maxDistance: number
}

/** POST/DELETE /api/config/retrieval 响应（带 ok 外壳） */
export interface RetrievalConfigResponse extends RetrievalConfig {
  ok: true
}

/** 一条破线 / 样本不足读数（服务端 `ThresholdBreach` 原样） */
export interface ThresholdBreach {
  key: 'successRate' | 'timeoutRate' | 'reworkRate'
  value: number
  threshold: number
  text: string
}

/** L1 八口径（服务端 `aggregateMetrics()` 原样）。`avgLatencyMs` 为 null = 窗口内无 completed
 *  样本（或 latency 采集修复前的存量窗口）。「无数据」≠「0」，展示端必须区分。
 *  `breaches` / `insufficient` 由服务端分档，前端不重算。 */
export interface EvalL1Metrics {
  windowDays: number
  successRate: number
  timeoutRate: number
  avgLatencyMs: number | null
  totalTokens: number
  suggestRate: number
  rejectRate: number
  parseFailureRate: number
  infraFailures: number
  sampleTotal: number
  /** 审查判词样本量（返工率分母） */
  verdictTotal: number
  thresholds: EvalAlertConfig
  breaches: ThresholdBreach[]
  insufficient: ThresholdBreach[]
}

/** 卡点标记（P1 裁决：四值互不排斥、全标不筛选——先看到真实分布再定阈值） */
export type HopFlag = 'failed' | 'no_reply' | 'slow' | 'no_data'

/** 一跳 = 一条 execution_logs（执行跳，**不是**一条 messages 行）。
 *  失败跳没有回复消息，但**必须**出现在 `hops[]` 里——按消息行分组会把卡点静默吞掉。 */
export interface ChainHop {
  executionLogId: string
  agentId: string
  agentName: string
  status: string
  errorType: string | null
  /** UTC 串，**两种形态都可能**（票 6 起 `execution_logs` 已是 ISO 毫秒；存量库仍是
   *  SQLite `datetime('now')` 的空格分隔秒级串）——**消费必须走 `utils/time.ts`**
   *  （唯一解析入口，两种形态都吃；直喂 `new Date` 会按本地时区解析，差 8 小时） */
  startedAt: string | null
  /** null = 该跳仍在飞（展示「进行中」+ 耗时 `—`） */
  endedAt: string | null
  /** 毫秒精度（票 6 起两端均 ISO 毫秒；存量行为秒级）；`endedAt` 为 null → null */
  totalMs: number | null
  /** = `latency_ms`（毫秒精度）。语义 = 上下文过滤 + 记忆检索 + LLM 流式 + 落库（不只是 LLM） */
  replyMs: number | null
  /** = `totalMs − replyMs`。语义 = 等 token 锁 + 编排收尾 + 建行开销——**禁用「等锁」类命名** */
  nonReplyMs: number | null
  /** true = `totalMs − replyMs < 0`（两端精度已同档，仅剩时钟/口径缝隙）——已钳位但显式暴露，不静默 */
  segmentClamped: boolean
  flags: HopFlag[]
  triggerMessageId: string
  replyMessageId: string | null
}

/** 一条链（后端已按 `spanMs` 降序排好并截断，前端不重排） */
export interface EvalChain {
  /** 链锚 = `coalesce(reply.task_id, trigger.task_id)` */
  chainId: string
  startedAt: string | null
  /** 链内有在飞跳时是**已结束跳的下界**，故 `spanMs` 偏小 */
  endedAt: string | null
  spanMs: number | null
  hopCount: number
  completedCount: number
  failedCount: number
  hops: ChainHop[]
}

export interface EvalChainTotals {
  chains: number
  hops: number
  orphanHops: number
  avgHopsPerChain: number
  maxHops: number
}

/** GET /eval/chains 响应体（窗口全量口径在 `totals`，`chains[]` 是被 `limit` 截断的那部分） */
export interface EvalChainsResponse {
  windowDays: number
  anchor: string
  slowMs: number
  totals: EvalChainTotals
  chains: EvalChain[]
  /** 链锚为 NULL 的孤儿跳。**恒在**——无孤儿时 `{ chainId: null, hopCount: 0, hops: [] }` */
  orphanChain: { chainId: null; hopCount: number; hops: ChainHop[] }
}

// ─── R3 段分解（GET /eval/spans，契约由 R3 票面 §二 冻结在字段级）──

/** 一行段（R2 `spans` 表原样 snake_case）。
 *  ⚠️ `start_at` 是 **ISO 毫秒 UTC**（`2026-09-14T13:20:00.000Z`）；`execution_logs`
 *  两列自票 6 起也是 ISO 毫秒（存量库仍是空格分隔秒级串）——**两种形态都可能出现**，
 *  但 `utils/time.ts` 通吃（老实现遇到 ISO 串会 `+ 'Z'` 出 `...ZZ` 而原样回显），
 *  消费一律走它，别再按形态各写一份。 */
export interface SpanRow {
  id: number
  span_id: string
  /** NULL = 该执行的根段（`invoke_agent`） */
  parent_span_id: string | null
  chain_id: string | null
  /** = `ChainHop.executionLogId`（同值，故前端零契约变更） */
  execution_id: string
  session_id: string | null
  agent_id: string | null
  /** 段名——闭集 11 条（R2 §五） */
  name: string
  operation_name: string | null
  start_at: string
  duration_ms: number
  status: string
  error_type: string | null
  error_message: string | null
  item_count: number | null
}

/** `llm.chat` 段专属详情（`span_llm` 表）。**camelCase**——服务端换算过，不是 DB 列名 */
export interface LlmSpanDetail {
  provider: string
  model: string
  inputTokens: number | null
  outputTokens: number | null
  /** 首 chunk 延迟（毫秒）；本仓存毫秒，导出 OTel 时才换算成秒 */
  ttftMs: number | null
  stream: boolean
  maxTokens: number | null
}

/** 段 + **内联**的 LLM 详情。非 `llm.chat` 段 `llm` 恒 `null`；
 *  内联而非单开端点，是为了掐掉前端 N+1（11 段各发一次请求）。 */
export interface SpanDto extends SpanRow {
  llm: LlmSpanDetail | null
}

/** 本会话**每只猫的最后一次执行**（R4 §A，右侧面板内联 trace 用）。
 *  **camelCase**——随 eval 面 chains 面惯例（同构的 `ChainHop` 亦是 camelCase；
 *  `SpanDto` 走 snake_case 是因为它直接透传 DB 行，两者别混）。 */
export interface SessionTraceDto {
  agentId: string
  executionId: string
  status: string
  startedAt: string
  /** 在飞恒 `null` ⇒ 耗时不可得：前端必须显式显示「采集中」，不是 `0` 也不是空白 */
  endedAt: string | null
  totalMs: number | null
}

/** 技能清单条目（GET /api/skills——成员资格 = skills/ 含 SKILL.md 的目录；
 *  description 由 manifest 手写优先、缺失回退 SKILL.md frontmatter 自述） */
export interface SkillEntry {
  name: string
  description: string
  category: string
}

// ─── T2 执行追踪查询页的契约类型（服务端 `routes/eval.ts` 的 DTO 投影）─────────

/** 列表过滤条件。**全是可选的**：不给 = 该维不限（与「给空串」不同面）。 */
export interface TraceExecutionsQuery {
  sessionId?: string
  agentId?: string
  /** `running` / `completed` / `failed`；不给 = 全部 */
  status?: string
  /** 只留耗时 ≥ 该值（毫秒）。服务端**排除耗时为空的行**（「耗时 > N」对无耗时行无意义） */
  minLatencyMs?: number
  /** 勾选「仅看报错」= status 锁 failed（服务端让前者优先，不取交集——取交集会得空列表） */
  errorsOnly?: boolean
  limit?: number
  offset?: number
}

/** 列表行。`summary` / `injectedSections` / `citationCount` 回答「这条回复经历了什么」——
 *  「猫没动静」类问题在**列表层**就能看到答案（`errorType` 直接写在行上）。 */
export interface ExecutionTraceRow {
  executionId: string
  sessionId: string
  sessionName: string | null
  agentId: string
  agentName: string | null
  agentAvatar: string | null
  status: string
  startedAt: string | null
  endedAt: string | null
  /** 总耗时；`null` = 在飞或失败未收口，**不回落 0**（回落会把「没数」显示成「0ms」） */
  totalMs: number | null
  promptTokens: number | null
  completionTokens: number | null
  messageId: string | null
  triggerMessageId: string
  traceId: string
  errorType: string | null
  errorMessage: string | null
  summary: string
  /** 检索漏斗：注入节数（与「📎 记忆」行同口径） */
  injectedSections: number
  /** 该回复里的角标号个数（与气泡角标同一判据函数） */
  citationCount: number
  /** `skipped-a2a` ⇒ 行显示「未检索（A2A）」；`null` = 无检索流水行 */
  retrievalReason: string | null
}

/** 一条上下文去向（详情页「上下文决策」小节的一行）。
 *  `decision` 四档互斥且穷尽——见服务端 `traceDetails.ts` 的 `ContextDecision` 头注。 */
export interface ContextDecisionRow {
  ordinal: number
  message_id: string | null
  stage: string
  decision: 'kept' | 'invisible' | 'summary_replaced' | 'budget'
  detail: string | null
  agent_id: string | null
  role: string | null
  content_head: string | null
}

/** prompt 快照的一节**元数据**（无正文——正文走 `getPromptSection` 懒加载） */
export interface PromptSectionMeta {
  sectionKey: string
  label: string
  status: 'injected' | 'empty' | 'truncated'
  charCount: number
}

/** 检索流水的一趟查询 / 一片候选（DB 行原样 snake_case——与 `/spans` 段行同款，
 *  服务端对本组**不做 camelCase 换算**） */
export interface RetrievalQueryRow {
  id: number
  query_index: number
  query_text: string
  query_embed_ok: number
}

export interface RetrievalCandidateRow {
  id: number
  query_id: number
  source: string
  channel: string | null
  doc_path: string
  section_anchor: string
  distance: number | null
  rank: number | null
  rrf_score: number | null
  final_rank: number | null
  passed_status_filter: number | null
  injected: number
  section_rank: number | null
  injected_position: number | null
  dropped_reason: string | null
  body_head: string | null
  breadcrumb: string | null
}

/** `/eval/execution-detail` 的完整响应 */
export interface ExecutionDetailResponse {
  ok: boolean
  /** `false` = 存量行（T2 之前的所有执行都没这两张表的行）。
   *  **不能靠「数组为空」判**——真跑过但两表为空是另一态。 */
  hasDetails: boolean
  execution: {
    executionId: string
    sessionId: string
    agentId: string
    status: string
    startedAt: string | null
    endedAt: string | null
    totalMs: number | null
    promptTokens: number | null
    completionTokens: number | null
    messageId: string | null
    triggerMessageId: string
    traceId: string
    errorType: string | null
    errorMessage: string | null
  }
  context: {
    /** 四档计数 + 已回复标注数。`kept` 应与 `context.compress` 段的 `item_count` 相等 */
    counts: { kept: number; invisible: number; summary_replaced: number; budget: number }
    repliedCount: number
    total: number
    decisions: ContextDecisionRow[]
  }
  promptSections: PromptSectionMeta[]
  /** `null` = 本轮没有检索流水行（与「检索了但空手而归」由 `reason` 分开） */
  retrieval: {
    reason: string
    retrievalMs: number | null
    contextTokens: number | null
    budgetTokens: number | null
    truncated: boolean
    thresholdMaxDistance: number
    paramTopK: number
    paramProbeN: number | null
    paramPoolN: number | null
    taskId: string | null
  } | null
}

/**
 * 右栏历史面板的日期索引（`GET /api/sessions/:id/messages/facets`）。
 *
 * `date` / `month` 是**按 tzOffset 换算后**的本地日期，前端直接展示，不再二次换算；
 * `total` 含 system（人看的历史视图不排除运维通告）。
 */
export interface SessionMessageFacets {
  total: number
  days: Array<{ date: string; count: number }>
  months: Array<{ month: string }>
}

export const api = {
  // Agents
  getAgents: () => request<any[]>('/agents'),

  /** 技能清单（斜杠命令补全数据源；CLI 原生消费 skill，本端点只喂下拉不做注入） */
  getSkills: () => request<{ ok: boolean; skills: SkillEntry[] }>('/skills'),

  /** 前沿每日汇总（FD-1）。省略 `date` = 今天；`status:'missing'` 是合法空态（不是 404）。 */
  getFeedDigest: (date?: string) =>
    request<FeedDigest>(`/feeds/digest${date ? `?date=${encodeURIComponent(date)}` : ''}`),

  /** 可用日期列表（FD-2）：只列 ready 汇总，`days` 默认 60（1–365） */
  getFeedDigests: (days = 60) =>
    request<FeedDigestDates>(`/feeds/digests?days=${encodeURIComponent(String(days))}`),

  /** 补摘要（FD-2）：只补该日 pending/failed，不重抓源；返回本次新入队条数 */
  retryFeedSummaries: (date: string) =>
    request<FeedSummaryRetryResult>(`/feeds/digest/${encodeURIComponent(date)}/summary-retry`, {
      method: 'POST',
    }),

  /** 手动重拉（FD-2）：`sourceId` 给了 = 只重抓该源；不给 = 整轮重跑。202 立即返回 */
  refreshFeedDigest: (opts: { sourceId?: string; date?: string } = {}) =>
    request<{ accepted: boolean; date: string; sourceId: string | null }>('/feeds/digest/refresh', {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  createAgent: (data: {
    name: string
    avatar: string
    systemPrompt: string
    llmProvider: string
    llmModel: string
    llmApiKey: string
    llmBaseUrl?: string
    effortLevel?: string
  }) =>
    request<any>('/agents', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateAgent: (
    id: string,
    data: Partial<{
      name: string
      avatar: string
      systemPrompt: string
      llmProvider: string
      llmModel: string
      llmApiKey: string
      llmBaseUrl: string
      effortLevel: string
      /** 静态运行配置（单 A 契约：maxTokens 正整数 1..131072、temperature 0..2） */
      llmMaxTokens: number
      llmTemperature: number
      /** 额外环境变量（JSON 字符串原样，如 {"HTTPS_PROXY":"http://127.0.0.1:7897"}） */
      llmEnvExtra: string
    }>
  ) =>
    request<any>(`/agents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  deleteAgent: (id: string) => request<any>(`/agents/${id}`, { method: 'DELETE' }),

  getAgentStats: (id: string, sessionId?: string) => {
    const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
    return request<any>(`/agents/${id}/stats${query}`)
  },

  // Sessions
  /** 会话列表（未删除；归档面已退役，无兼容参数） */
  getSessions: () => request<any[]>('/sessions'),

  getSession: (id: string) => request<any>(`/sessions/${id}`),

  createSession: (data: { title: string; agentIds: string[] }) =>
    request<any>('/sessions', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  /** 更新会话成员（PATCH /api/sessions/:id——server 契约：addAgentIds/removeAgentIds 均可选，删除后空列表 400 由后端兜底） */
  updateSessionAgents: (
    sessionId: string,
    data: { addAgentIds?: string[]; removeAgentIds?: string[] }
  ) =>
    request<any>(`/sessions/${sessionId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  deleteSession: (id: string) => request<any>(`/sessions/${id}`, { method: 'DELETE' }),

  // ─── 分组（会话管理 v2，T3）───────────────────────────────────────────
  // 契约：`docs/plans/session-groups-trash.md` §3.2。移动会话复用既有
  // `PATCH /sessions/:id`（只多一个 `groupId` 字段），不另开端点。
  getSessionGroups: () => request<{ groups: SessionGroup[] }>('/session-groups'),

  createSessionGroup: (name: string) =>
    request<SessionGroup>('/session-groups', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  updateSessionGroup: (id: string, data: { name?: string; collapsed?: boolean }) =>
    request<SessionGroup>(`/session-groups/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  /** 不带 `withSessions` = 仅解散（组行消失、会话回未分组）；带 = 组与同批会话一起进回收站。 */
  deleteSessionGroup: (id: string, withSessions = false) =>
    request<{ mode: 'dissolve' | 'trash'; id: string }>(
      `/session-groups/${id}${withSessions ? '?withSessions=1' : ''}`,
      { method: 'DELETE' }
    ),

  /** 会话归组（`groupId=null` = 回未分组）。服务端不该改 `updated_at`，前端也不重排。 */
  moveSessionToGroup: (sessionId: string, groupId: string | null) =>
    request<GroupedSession>(`/sessions/${sessionId}`, {
      method: 'PATCH',
      body: JSON.stringify({ groupId }),
    }),

  // ─── 回收站（会话管理 v2，T4）────────────────────────────────────────
  // 契约：`docs/plans/session-groups-trash.md` §3.2。条目粒度 = 删除动作粒度：
  // `kind:'group'` 的成员只能走组级恢复/清除（单条接口对它们返回 409）。
  /** 未过期条目（服务端 `deleted_at DESC`，`daysLeft`/`purgeAfter` 都由服务端算）。 */
  getTrash: () => request<{ entries: TrashEntry[] }>('/sessions/trash'),

  /** 恢复单条（原组已删 → 返回 `groupId=null`）。 */
  restoreSession: (id: string) =>
    request<{ session: SessionConfig; groupId: string | null }>(`/sessions/${id}/restore`, {
      method: 'POST',
    }),

  /** 彻底删除单条（只接受回收站里的会话；活会话 409）。 */
  purgeSession: (id: string) =>
    request<{ id: string }>(`/sessions/${id}/purge`, { method: 'DELETE' }),

  /** 恢复整组（只清与组同批的会话；同名活组存在时服务端会先改名）。 */
  restoreSessionGroup: (id: string) =>
    request<{ group: SessionGroup; sessions: SessionConfig[] }>(`/session-groups/${id}/restore`, {
      method: 'POST',
    }),

  /** 彻底删除已删组 + 同批会话（组行未清成 → 500 `GROUP_PURGE_INCOMPLETE`）。 */
  purgeSessionGroup: (id: string) =>
    request<{ id: string }>(`/session-groups/${id}/purge`, { method: 'DELETE' }),

  /** 清空回收站（含过期未扫条目）。 */
  emptyTrash: () =>
    request<{ purged: { groups: number; sessions: number } }>('/trash', { method: 'DELETE' }),

  clearSessionMessages: (id: string) =>
    request<any>(`/sessions/${id}/messages`, { method: 'DELETE' }),

  // 同会话回退（T1）：删掉 `messageId` 之后的全部消息，会话从该节点继续（目标本身保留）。
  // 只传目标——删除范围由服务端按 (created_at, id) 定序算，前端不重复这份判据。
  rollbackSession: (id: string, messageId: string) =>
    request<{ ok: boolean; messageId: string; removedIds: string[]; removedCount: number }>(
      `/sessions/${id}/rollback`,
      { method: 'POST', body: JSON.stringify({ messageId }) }
    ),

  markSessionRead: (id: string) =>
    request<{ ok: boolean }>(`/sessions/${id}/read`, { method: 'POST' }),

  // 会话历史翻页（懒加载更早消息）：`before` 是排他消息 id 游标，返回**严格早于**它的一批。
  // wire 形状与既有 GET /sessions/:id/messages 一致（DESC 数组）；前插所需的 ASC 反转由调用方做。
  // `from`/`to` 是 created_at 时间窗（右栏历史面板按日浏览时用），服务端按整秒含入归一。
  getSessionMessages: (
    id: string,
    opts: { before?: string; limit?: number; from?: string; to?: string } = {}
  ) => {
    const q = new URLSearchParams()
    if (opts.before) q.set('before', opts.before)
    if (opts.limit !== undefined) q.set('limit', String(opts.limit))
    if (opts.from) q.set('from', opts.from)
    if (opts.to) q.set('to', opts.to)
    const query = q.toString()
    return request<Message[]>(`/sessions/${id}/messages${query ? `?${query}` : ''}`)
  },

  // 右栏历史面板的日期索引：哪些天/月有消息、各多少条（`tzOffset` = 分钟，东八区 480）。
  // 分组由服务端按偏移换算后做——前端拿到的 date 就是本地日期，不再二次换算。
  getSessionMessageFacets: (id: string, tzOffset: number) =>
    request<SessionMessageFacets>(
      `/sessions/${id}/messages/facets?tzOffset=${encodeURIComponent(String(tzOffset))}`
    ),

  // 右栏历史面板的**默认列表**（无搜索词）：与 `/messages` 不同，`role` 缺省时含 system
  // （人看的历史视图是全貌），并返回 `total`（列表与 total 同一 WHERE）。
  // `role=user|agent` 时过滤与 total 都下推服务端，前端不再二次过滤。
  getSessionBrowseMessages: (
    id: string,
    opts: {
      before?: string
      limit?: number
      from?: string
      to?: string
      role?: 'user' | 'agent'
    } = {}
  ) => {
    const q = new URLSearchParams()
    if (opts.before) q.set('before', opts.before)
    if (opts.limit !== undefined) q.set('limit', String(opts.limit))
    if (opts.from) q.set('from', opts.from)
    if (opts.to) q.set('to', opts.to)
    if (opts.role) q.set('role', opts.role)
    const query = q.toString()
    return request<{ rows: Message[]; total: number }>(
      `/sessions/${id}/messages/browse${query ? `?${query}` : ''}`
    )
  },

  // 右栏历史面板的全文搜索：`q` 必填（服务端校验 trim 非空、≤200），rows 投影与 /messages 逐字一致，
  // `total` 是匹配总数（不受 before/limit 影响，用于「更多」判断）；`role` 与列表同一口径。
  searchSessionMessages: (
    id: string,
    opts: {
      q: string
      limit?: number
      before?: string
      from?: string
      to?: string
      role?: 'user' | 'agent'
    }
  ) => {
    const q = new URLSearchParams()
    q.set('q', opts.q)
    if (opts.limit !== undefined) q.set('limit', String(opts.limit))
    if (opts.before) q.set('before', opts.before)
    if (opts.from) q.set('from', opts.from)
    if (opts.to) q.set('to', opts.to)
    if (opts.role) q.set('role', opts.role)
    return request<{ rows: Message[]; total: number }>(
      `/sessions/${id}/messages/search?${q.toString()}`
    )
  },

  // 执行元数据（气泡 footer 耗时/token 的落库稳定数据源——execution_logs.message_id 关联回复消息，
  // GET /api/sessions/:id/executions，camelCase 由 server 转换；空 session 返回 { executions: [] }）
  getSessionExecutions: (id: string) =>
    request<{ executions: ExecutionMeta[] }>(`/sessions/${id}/executions`),

  // 记忆引用（M1）：一条回复用了哪些记忆。**批量口**——一页 N 条消息发 1 次请求（防 N+1）。
  // 响应是 `{ [messageId]: MemoryRefsEntry }`：请求中每个属于该会话的消息都有键。
  // 越权（请求了不属于该会话的消息 id）→ server 端 400，不静默返回空。
  getSessionMemoryRefs: (id: string, messageIds: string[]) =>
    request<Record<string, MemoryRefsEntry>>(
      `/sessions/${id}/memory-refs?messageIds=${encodeURIComponent(messageIds.join(','))}`
    ),

  // 形态乙的次级链接：抽屉里「打开当前文档」。**返回当前检出上的文档，不是当时的快照**。
  // server 端白名单锁死扫描器前缀，越界一律 400（不是 404——见 routes/memory.ts）。
  getMemoryDoc: (path: string) =>
    request<{ path: string; content: string }>(`/memory/doc?path=${encodeURIComponent(path)}`),

  // Connector bindings (QQ / OneBot)
  getConnectorBindings: (platform?: string) => {
    const query = platform ? `?platform=${encodeURIComponent(platform)}` : ''
    return request<{ ok: boolean; bindings: ConnectorBinding[] }>(`/connectors/bindings${query}`)
  },

  createConnectorBinding: (data: {
    platform: string
    externalType: 'group' | 'private'
    externalId: string
    sessionId: string
  }) =>
    request<{ ok: boolean; binding: ConnectorBinding }>('/connectors/bindings', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  deleteConnectorBinding: (data: {
    platform: string
    externalType: 'group' | 'private'
    externalId: string
  }) =>
    request<{ ok: boolean }>('/connectors/bindings', {
      method: 'DELETE',
      body: JSON.stringify(data),
    }),

  // NapCat / OneBot 生命周期薄桥（server 零 spawn，只读探测 + 写请求文件）
  getOneBotStatus: () => request<OneBotStatus>('/connectors/onebot/status'),

  napcatControl: (action: 'start' | 'stop') =>
    request<{ ok: boolean }>('/connectors/napcat/control', {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  // NapCat 启动路径配置（.napcat-config.json——页面保存路径 + autoStart 开关，dev.js 拉起时读）
  getNapcatConfig: () => request<NapcatConfig>('/connectors/napcat/config'),

  saveNapcatConfig: (data: { napcatPath: string; autoStart?: boolean }) =>
    request<{ ok: boolean; napcatPath: string }>('/connectors/napcat/config', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // NapCat 路径浏览（只读目录导航：dir 空 → 盘符列表；dir 存在 → 目录条目）
  browseNapcatDir: (dir?: string) => {
    const query = dir ? `?dir=${encodeURIComponent(dir)}` : ''
    return request<NapcatBrowseResult>(`/connectors/napcat/browse${query}`)
  },

  // context 阈值配置（80% 告警 / 90% 交接——单 A 契约：GET 缺文件返回默认；POST 未传字段 → 默认）
  getContextConfig: () => request<ContextConfig>('/config/context'),

  saveContextConfig: (data: { warnThreshold?: number; handoffThreshold?: number }) =>
    request<ContextConfig>('/config/context', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // 摘要配置（SUMMARY_MODEL/SUMMARY_API_KEY——写 .env 行级 patch，needsRestart 驱动「重启后生效」提示；
  // POST 可选字段：summaryApiKey 未传=保持现状、空串=清空回退 DS_KEY，前端留空不传避免误清空）
  getSummaryConfig: () => request<SummaryConfig>('/config/summary'),

  saveSummaryConfig: (data: { summaryModel?: string; summaryApiKey?: string }) =>
    request<SummaryConfig>('/config/summary', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // 评估告警阈值（GET/POST /api/config/eval-alert——settings 表优先、env 兜底；
  // 保存后下一轮聚合生效，无需重启。告警线传小数，不做隐式百分比换算）
  getEvalAlertConfig: () => request<EvalAlertConfigResponse>('/config/eval-alert'),

  saveEvalAlertConfig: (partial: Partial<EvalAlertConfig>) =>
    request<EvalAlertConfigResponse>('/config/eval-alert', {
      method: 'POST',
      body: JSON.stringify(partial),
    }),

  // 检索配置（GET/POST/DELETE /api/config/retrieval——settings 表优先、env 回落、默认 3；
  // 保存/恢复后下一轮检索立即生效，无需重启。只开放 topK，maxDistance 只读回显）
  getRetrievalConfig: () => request<RetrievalConfig>('/config/retrieval'),

  saveRetrievalConfig: (topK: number) =>
    request<RetrievalConfigResponse>('/config/retrieval', {
      method: 'POST',
      body: JSON.stringify({ topK }),
    }),

  resetRetrievalConfig: () =>
    request<RetrievalConfigResponse>('/config/retrieval', { method: 'DELETE' }),

  // 铁律读写（GET/POST /api/iron-laws——settings 表优先、常量兜底；编辑后下一轮回复立即生效）
  getIronLaws: () => request<IronLaws>('/iron-laws'),

  putIronLaws: (payload: { coder: string; reviewer: string }) =>
    request<IronLaws>('/iron-laws', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Eval 评估中心（E4-A 后端四接口 + E4-B 契约缺口裁决补充的 episode-stats；纯展示 + 回标写入零 LLM）
  getEvalScores: (limit?: number, agentId?: string) => {
    const params = new URLSearchParams()
    if (limit) params.set('limit', String(limit))
    if (agentId) params.set('agent_id', agentId)
    const qs = params.toString()
    return request<{ ok: boolean; scores: EvalScoreRow[] }>(`/eval/scores${qs ? `?${qs}` : ''}`)
  },

  getEvalAggregates: () =>
    request<{ ok: boolean; aggregates: ScoreAggregate[] }>('/eval/aggregates'),

  getEvalPending: () =>
    request<{ ok: boolean; pending: PendingReviewScore[] }>('/eval/review/pending'),

  /** 提交回标（重复提交同一 eval_score_id → 后端覆盖 + log 留痕，covered=true） */
  submitEvalReview: (evalScoreId: string, data: { score: number; comment?: string }) =>
    request<{ ok: boolean; covered: boolean }>(`/eval/review/${evalScoreId}`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  /** 盲标池（J1）：跨会话分散、排除已标注、**响应不含判官分**。`days` 不传 = 不限时间窗。 */
  getEvalLabelPool: (params?: { limit?: number; perSession?: number; days?: number }) => {
    const qs = new URLSearchParams()
    if (params?.limit) qs.set('limit', String(params.limit))
    if (params?.perSession) qs.set('perSession', String(params.perSession))
    if (params?.days) qs.set('days', String(params.days))
    const q = qs.toString()
    return request<{ ok: boolean; pool: LabelPoolRow[] }>(`/eval/label/pool${q ? `?${q}` : ''}`)
  },

  /** 提交人工标注（J1）。重复提交同一 message_id → 后端覆盖 + log 留痕（covered=true）。 */
  submitEvalLabel: (messageId: string, data: { score: number; comment?: string }) =>
    request<{ ok: boolean; covered: boolean }>(`/eval/label/${messageId}`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getEvalEpisodeStats: () => request<{ ok: boolean; stats: EpisodeStats }>('/eval/episode-stats'),

  /** L1 八口径（纯读；窗口由服务端 env 控制——P1 不做筛选交互，故不传参） */
  getEvalL1Metrics: () => request<EvalL1Metrics>('/eval/l1-metrics'),

  /** 链路视图（后端已排序 + 截断；孤儿跳只在 `orphanChain`，不在 `chains[]` 内） */
  getEvalChains: () => request<EvalChainsResponse>('/eval/chains'),

  /** 一次执行的段分解时间轴（R3）。**空数组是合法响应**——running 中 / 采集修复前的
   *  存量行都回 `[]`，不是 404；前端据「跳是否结束」区分文案，不靠这个空数组。 */
  getEvalSpans: (executionId: string) =>
    request<{ ok: boolean; spans: SpanDto[] }>(
      `/eval/spans?execution_id=${encodeURIComponent(executionId)}`
    ),

  /** 本会话**每只有执行的猫的最后一次执行**（R4 §A，右侧面板内联 trace 的入口）。
   *  契约（派活单钉死）：每猫取 `started_at` 最大的一条、**不看状态**；在飞
   *  （`endedAt == null`）**照样返回**；本会话零执行的猫**不出现**在数组里
   *  （不是 `0` 不是空白——前端据此显示「本会话暂无执行」）。
   *  段数据**不内联**：拿到 `executionId` 后再调 `getEvalSpans` 懒加载。 */
  /** 检索跑批报告清单（E1）。**空数组是合法响应**——报告是手工跑批产物，「还没跑过批」
   *  就是空，不是错误（后端为此刻意不返 404）。 */
  getRetrievalReports: () =>
    request<{ ok: boolean; reports: RetrievalReportSummary[] }>('/eval/retrieval/reports'),

  /** 一份检索跑批报告（E1）。`date` 不传 = **最新那份**；那天没有 → 404（调用方按
   *  「无数据」处置，与「清单为空」分开）。 */
  getRetrievalReport: (date?: string) =>
    request<{ ok: boolean; report: RetrievalReport } & RetrievalReportSummary>(
      `/eval/retrieval/report${date ? `?date=${encodeURIComponent(date)}` : ''}`
    ),

  getSessionTraces: (sessionId: string) =>
    request<{ ok: boolean; traces: SessionTraceDto[] }>(
      `/eval/session-traces?session_id=${encodeURIComponent(sessionId)}`
    ),

  // ─── T2 执行追踪查询页 ────────────────────────────────────────────────

  /** 执行列表（T2 过滤栏数据面）。**没给的过滤维 = 不限**（不是「用默认值」）——
   *  `sessionId` 不传就是跨会话看全部，这是合法诉求。 */
  getTraceExecutions: (q: TraceExecutionsQuery = {}) =>
    request<{
      ok: boolean
      total: number
      limit: number
      offset: number
      executions: ExecutionTraceRow[]
    }>(`/eval/executions${buildTraceQuery(q)}`),

  /** 一次执行的展开详情（执行行 + 决策逐条 + 节清单无正文）。**行已被删 → 404**
   *  （回退删消息会连带删 execution_logs 行），调用方按「该执行已不存在」处置。 */
  getExecutionDetail: (executionId: string) =>
    request<ExecutionDetailResponse>(
      `/eval/execution-detail?execution_id=${encodeURIComponent(executionId)}`
    ),

  /** 单节快照**当次注入原文**（懒加载）。节不存在 → 404（「这一节没记」与
   *  「这一节内容为空」是两态，后者是 200 + `content: ''`）。 */
  getPromptSection: (executionId: string, key: string) =>
    request<{ ok: boolean; key: string; content: string; charCount: number }>(
      `/eval/prompt-section?execution_id=${encodeURIComponent(executionId)}&key=${encodeURIComponent(key)}`
    ),

  /** 检索明细（懒加载）。**无检索事件不是错误**：`reason: null` + 空数组。 */
  getRetrievalDetail: (executionId: string) =>
    request<{
      ok: boolean
      reason: string | null
      queries: RetrievalQueryRow[]
      candidates: RetrievalCandidateRow[]
      droppedReasons?: Record<string, number>
    }>(`/eval/retrieval-detail?execution_id=${encodeURIComponent(executionId)}`),

  /** messageId → executionId（气泡 ⚙ 的**权威回退**：store 缓存未就绪时用它）。
   *  `session_id` 必填是服务端越权约束。查不到 → 404（该气泡没有执行行）。 */
  getExecutionByMessage: (messageId: string, sessionId: string) =>
    request<{
      ok: boolean
      executionId: string
      agentId: string
      status: string
      startedAt: string | null
      totalMs: number | null
    }>(
      `/eval/execution-by-message?message_id=${encodeURIComponent(messageId)}&session_id=${encodeURIComponent(sessionId)}`
    ),
}

/** 拼 T2 列表的查询串：只拼**给了值**的维（空串/undefined 一律不拼——
 *  拼成 `?status=` 会让服务端拿到空串，那与「不限」不是一回事）。 */
function buildTraceQuery(q: TraceExecutionsQuery): string {
  const parts: string[] = []
  const push = (k: string, v: string | number | undefined) => {
    if (v !== undefined && v !== '') parts.push(`${k}=${encodeURIComponent(String(v))}`)
  }
  push('session_id', q.sessionId)
  push('agent_id', q.agentId)
  push('status', q.status)
  push('min_latency_ms', q.minLatencyMs)
  push('limit', q.limit)
  push('offset', q.offset)
  if (q.errorsOnly) parts.push('errors_only=1')
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}
