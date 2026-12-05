---
status: active
---

# 票 FD-1 · 前沿每日汇总（feed digest）

**规格**：`docs/run/feed-digest/spec.md`（v2，2026-12-05 用户裁决后修订）。
**来源**：店长 2026-12-05 派活单 + 用户当日九项裁决。**当前状态**：需求已对准（出口=页面（默认，推送/邮件未否决）、排序=HN 前置 + 来源分组、摘要=本地 27b、60 天视图、AI 单主题、启动后异步、逐源网络）。阶段 1 已落地于提交 `7ffeb6dd`；spec v2 已复核通过并冻结，**阶段 2 已实施，待审查**（依赖已批，无阻塞）。

## 票 FD-1-S1 · 阶段 1（不碰依赖）—— 已实施，待随阶段 2 返工

### 范围（已落地于 `7ffeb6dd`）

- `packages/shared/src/schemas.ts`：`FeedItemSchema` / `FeedSourceStatusSchema` /
  `FeedDigestSchema` + `z.infer` 类型导出；`packages/shared/src/schemas.test.ts` 新增
  ready / missing / 非法形状用例。
- `packages/server/src/db/migrations.ts`：`ticket: 'FD-1'` 三条——`feed_items`
  （`UNIQUE(source_id, guid)`）、`idx_feed_items_digest_date`、`feed_digests`
  （`date` 主键 + `sources_json`）。`migrations.test.ts` 的「追加区净增物体」清单
  12 → 15、`PRE_T1_APPENDED_NET_OBJECTS` 8 → 11 同批更新（**没有删断言**）。
- `packages/server/src/feeds/sources.json` + `sources.ts`：6 个启用源 + 1 个
  `disabled` 的 arXiv cs.CV；加载期 Zod 校验 + id 唯一 + http(s) 校验，非法即抛。
- `packages/server/src/feeds/store.ts`：同源同 guid 去重（冲突只刷新内容列、不改
  `digest_date`）、每日汇总写入/读取、按日取条目。
- `packages/server/src/feeds/scheduler.ts`：启动后 60s 首跑 + 每小时 tick、当天已生成
  （判 `feed_digests` 行）跳过、`CATSTUDY_PROBE_MODE=1` 跳过并 warn、`FEEDS_ENABLED=0` 关闭、
  单轮失败不阻塞且当天不自动重试（`attemptedDate`）、在飞不叠抓取、`stop()` 清两个定时器。
- `packages/server/src/routes/feeds.ts` + `index.ts`：`GET /api/feeds/digest` 注册；
  `missing` 是 200；日期形状/日历日非法 400；启动/关停接 scheduler。
- `packages/web/src/views/FeedsView.vue` + `useApi.getFeedDigest` + `App.vue` 根级轨道
  入口（评估下方、设置上方，文案「前沿」）；三态 + 请求失败重试 + 源失败横幅。
- `.env.example`：`FEEDS_ENABLED`、`FEED_FETCH_TIMEOUT_MS`。

### 阶段 2 必须同批返工的阶段 1 面

1. **调度节奏（已按此落地，勿再改回「只启动一次」）**：启动流程完成后 **60 秒**首跑；
   之后**每小时检查一次**「今天有没有 `feed_digests` 行」，没有才跑——小时 tick 只用于
   **跨天补当天**，当天已有行（含失败日已写 `ready` 行）就跳过，所以**不是自动重试**；
   进程内 `attemptedDate` 再压一层「失败日当天不重跑」。`FEEDS_ENABLED` 与探针跳过保留。
   历史教训：4028dc49 之前的 spec/tickets/ADR 曾写「删掉每小时 tick」，那会让连续运行
   跨过午夜的进程第二天不生成汇总；判定依据是 `scheduler.ts::FEEDS_TICK_INTERVAL_MS`。
2. **契约字段**：`FeedSourceStatusSchema` 补 `skippedCount`（默认 0）、`stale`（默认
   `false`）与 `via`（`'direct' | 'mirror' | null`）；`FeedDigestSchema` 顶层补
   `disabledCount`（默认 0，`disabled` 源不进 `sources[]`）；`FeedItemSchema` 补 `summaryStatus`
   （`'ready' | 'pending' | 'failed' | 'empty'`）、`summary` 可空（`ready` 非空 refine）与
   `heat`（`{ points, comments } | null`）。
   store / 路由装配同批补；新增 `POST /api/feeds/digest/:date/summary-retry`。
   **`stale` 用于区分两类 `itemCount:0`**：该源 feed 至少 1 条但全在窗口外（`true`）vs 窗口内
   全已收录（`false`），不许塞进 `error`；feed 合法返回 0 条归 `false`。
3. **页面**：标题即链接，删掉可见的「原文 / 箭头」（`title` 悬浮提示里的不算）；热度前置 +
   按来源分组；技术说明只进 `title` 悬浮提示；`ok:true && skippedCount>0` 的源渲染「N 条缺
   发布时间已跳过」；`stale:true` 渲染「最近更新早于 60 天 · 今日无新增」，`stale:false` 且
   `itemCount:0` 只渲染「今日无新增」；状态条「已禁用 N」读顶层 `disabledCount`；摘要汇总写
   「N 条无摘要（X 失败 · Y 源未提供）」，不把 `empty` 算进失败；历史日期有 `pending`/`failed`
   时显示「补摘要 N 条」；日期导航改用可用日期列表接口。
4. **环境变量**：`FEED_SUMMARY_MODEL`（默认 `qwen3.8:27b`）、`FEED_SUMMARY_TIMEOUT_MS`、
   `FEED_HEAT_TIMEOUT_MS`；源配置加可选 `mirror`。
5. **迁移 `FD-2`**：`feed_items` 加 `heat_points` / `heat_comments` / `heat_checked_at`（均可空）、
   `summary_status`（NOT NULL DEFAULT `'pending'`，CHECK 四态）与 `summary_zh`（可空）；
   `feed_digests` 加 `disabled_count`（NOT NULL DEFAULT 0，按日快照）。热度装配时落库、接口只读，
   重拉只查 `heat_checked_at IS NULL`。
6. **摘要持久化（方案 B）**：`feed_items.summary` 继续存**源描述材料**（清洗后截 400 字），
   `summary_zh` 存生成产物，`summary_status` 四态；`store.ts` 的 upsert **只刷新源字段**，
   绝不覆盖 `summary_zh` / `summary_status`；插入时按材料长度定向 `pending` / `empty`；
   摘要 worker 只更新 `summary_zh` / `summary_status` 两列，且 `WHERE summary_status IN
('pending','failed')`。**API 的 `summary` 读 `summary_zh`**，`ready` 非空、其余三态恒 `null`
   （Zod refine）。

### 验收证据（提交 `7ffeb6dd` 前实跑）

| 项              | 结果                                                                                                                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 根全量测试      | `pnpm test` → **190 files / 4363 tests passed**（含 scripts project；worktree 内 `pnpm test:server` 这类 `--filter` 入口会被 node_modules junction 拒，故单包用 `node node_modules/vitest/vitest.mjs run`） |
| server 全量测试 | **129 files / 2651 tests passed**                                                                                                                                                                           |
| 新增 feed 测试  | 28 条：`date` 3 / `sources` 7 / `store` 4 / `scheduler` 9 / `routes/feeds` 5；migrations 73 条全过                                                                                                          |
| shared 全量     | 3 files / 62 tests passed（其中新增 feed schema 5 条）                                                                                                                                                      |
| web 全量        | 34 files / 857 tests passed（其中 `FeedsView` 8 条、`App` 29 条）                                                                                                                                           |
| lint            | `node scripts/lint.js` → 3 个包类型检查通过                                                                                                                                                                 |
| 构建            | `tsc` 通过；`dist/server/src/feeds/sources.json` 已随 import 产出（构建版不会缺 JSON）                                                                                                                      |

**A1–A6 状态（阶段 2 `c5452e37`、返工 `8881312` / `be5c7dbd` 后）**：A1/A2/A4/A5/A6 已实跑覆盖（全量测试、
真实 CLI、探针实例日志、补摘要幂等）；A3 真机截图与 3 条摘要抽检见
`docs/run/feed-digest/a3-evidence.md`。上表是阶段 1 的历史证据，保留不改写。

### Open Questions

1. ~~**阶段 1 的默认 runner 抛错**~~：阶段 2 已接真实 `runFeedDigest`，旧文案不再存在。
2. **`generatedAt` 在 `missing` 态为 `null`**：已写进 shared schema 与 spec，**按该段定稿，
   不再是待裁项**。
3. **arXiv cs.CV 当前 403**：配置保留 `disabled: true`；若要求 6 个启用源必须含它，
   需换网络出口或等源恢复，属外部条件。
4. **`FEED_FETCH_TIMEOUT_MS`** 阶段 1 尚未被消费；阶段 2 的 `fetch.ts` 读取。

## 票 FD-1-S2 · 阶段 2 —— 已实施，审查返工中

**阻塞条件**：无。spec v2 已复核通过并冻结（2026-12-05），依赖已批，阶段 2 已按票面实施；
当前处于审查返工轮（P2-A 调度复述、P2-B CLI 历史日期拦截）。

### 范围

- `packages/server/src/feeds/parse.ts`：按根标签自动判 RSS 2.0 / Atom；实体解码 +
  CDATA；**0 条有内容即抛错**（不静默返回空）；`guid` / Atom `id` → 缺失回退 `url`；
  DOCTYPE 四态拒收、响应体解压后 ≤5MB（安全基线 §2–§4）。
- `packages/server/src/feeds/fetch.ts`：逐源探测（直连 → 配置的镜像 → 失败），
  `FEED_FETCH_TIMEOUT_MS` 按源可覆盖（arXiv 实测 12s，不能用统一 10s）；解压后字节
  累计；单源失败只记该源；`sources[].via` 记录通道。
- `packages/server/src/feeds/heat.ts`：`normalizeUrlForMatch`（去追踪参数 / 尾斜杠 / fragment /
  `www.` / 默认端口，http↔https 等价）+ `restrictSearchableAttributes=url` + `hit.url` 全等过滤 +
  多命中取 max points；无全等命中 `heat:null`；超时 / 5xx / 429 不写 `heat_checked_at`；
  并发 2、单条 1 次，不重试风暴。
- `packages/server/src/feeds/summary.ts` + `summary-prompt.ts`：本地 `qwen3.8:27b` 异步摘要
  worker；**材料从 `feed_items.summary` 列直接读**（不重抓 feed、不再二次清洗，截 400 字在入库前
  已完成），输入只有「标题 + 该材料 + 来源名」，`buildSummaryRequest` 快照钉死不越界；
  模板入库并含 `[材料不足]` 哨兵；输出中文 ≤120 字；空材料零请求；失败标 `failed`，不阻塞入库；
  只补 `pending` / `failed`，不重写 `ready`；维护 `queued` / `in-flight` 集合，`queued` 只计
  新入队，连点不重复调用模型；worker 只更新 `summary_zh` / `summary_status`。
- `packages/server/src/feeds/digest.ts`：装配（先按发布时间的 60 天闸门过滤 → 按
  `publishedAt` 降序取每源 20 条 → 已收录不重复进后续日期 → **判定 `stale`**：该源本次 feed
  至少返回 1 条且全部早于窗口时置 `true`，窗口内有候选但全已收录时置 `false`，feed 合法返回
  0 条时置 `false`；前两者都是 `itemCount:0`）+
  **排序契约**（有 HN 记录的全部按 points 降序，**不设前 10 截止线**；其余按 `sources.json`
  配置顺序分组，组内时间倒序）+ 热度落库 `heat_points` / `heat_comments` / `heat_checked_at` +
  把当刻 `disabledCount` 写入 `feed_digests.disabled_count` 快照；**全源失败也写 `ready` 行**
  （`items:[]`、`sources` 全 `ok:false`），不落成 `missing`；把 `scheduler.ts` 的默认 runner 换成它。
- `packages/server/src/feeds/store.ts`：upsert 插入时按材料长度定向 `pending` / `empty`，
  冲突时**只刷新源字段**（`source_name` / `title` / `url` / `summary` / `published_at` /
  `fetched_at`），不碰 `summary_zh` / `summary_status` / `digest_date`；按日读条目时把
  `summary_zh` 映射为 API 的 `summary`，非 `ready` 返回 `null`；`saveFeedDigest` 增加
  `disabledCount` 参数写快照，`getFeedDigest` 返回 `disabled_count`。
- `packages/server/src/db/migrations.ts`：`ticket: 'FD-2'` 给 `feed_items` 加热度三列
  （`heat_points` / `heat_comments` / `heat_checked_at`，均可空）+ `summary_status`
  （NOT NULL DEFAULT `'pending'`，CHECK 四态）+ `summary_zh`（可空）；给 `feed_digests`
  加 `disabled_count`（NOT NULL DEFAULT 0）；`migrations.test.ts` 的净增清单同批更新，
  不删断言。
- `packages/server/src/routes/feeds.ts`：新增 `GET /api/feeds/digests?days=60`（只返回
  ready 日期，倒序）；新增 `POST /api/feeds/digest/:date/summary-retry`（只补该日
  `pending`/`failed` 摘要，不重抓 feed、不重写 `ready`；非法日期 400、无汇总 404）；
  `GET` 的 `disabledCount`：`ready` 读快照、`missing` 读当前配置。
- `packages/server/src/feeds/cli.ts` + `feeds/cli-args.ts` + `packages/server/package.json` 的
  `feeds:fetch`（`--force` 重跑当日；`--date=YYYY-MM-DD --summary-only` 走同一个补跑函数）。
  **全量跑只允许今天**：`--date` 非今天且没带 `--summary-only` → exit 1；历史日期只允许补摘要，
  避免用当前 feed 重灌历史 `digest_date`（与 HTTP `refresh` 今天-only 同源）。
- `packages/web/src/views/FeedsView.vue`：热度区 + 来源分组；标题即链接；技术细节只进
  `title`；悬浮提示；跳过条目提示；`stale` 源行文案（两档）；「已禁用 N」（N=0 不渲染该格）；
  失败源**顶部横幅**（源名 + 原因）与单源重试；拉取完成页内通知、不弹窗；全源失败显示失败
  横幅而非「今天还没生成」空态；代理提示；日期列表导航；摘要「无摘要 / 源未提供摘要」态；
  「补摘要 N 条」按钮；摘要汇总不把 `empty` 算进失败。
- 对应 `*.test.ts`：RSS/Atom/CDATA/实体、0 条抛错、同日二次调用零网络请求（非 `--force` 路径）、单源
  500 隔离、同 guid 去重；**60 天两处适用面**（收录闸门先过滤后取 20；视图窗口 `?date=`
  查 100 天前仍 ready）；**`stale` 的 0 可区分**（该源本次 feed 至少返回 1 条且全早于窗口 →
  `stale:true`；窗口内 5 条全已收录 → `stale:false`；feed 合法返回 0 条 → `stale:false`；
  三者都 `ok:true`/`error:null`）；
  **`disabledCount`**（1 个 disabled 源 → 1 且不出现在 `sources[]`；生成后改配置，历史日期
  仍读快照 1）；**缺时间/非法时间计入 `skippedCount` 且 `ok:true` 时 `error:null`**；
  **排序契约**（热度轨含第 11 名之后仍按 points 降序、不退来源组）；**HN 反查**（归一化 /
  全等过滤 / 多命中 max / 超时不写 checked）；**摘要输入边界**（请求体快照、模板快照、
  空材料零请求、老数据 `pending` + 空材料 → worker 置 `empty` 零调用、`[材料不足]` 哨兵、
  空串输出 → `failed`）；**摘要持久化**（pending 条目映射后
  `summary:null` 通过 Zod、ready 但 `summary:null` 被拒、重抓后 `summary_zh`/`summary_status` 不变、补跑请求体
  `sourceDescription` 等于落库 `summary` 材料、`ready`/`empty` 不入队、首轮仍在 queued/in-flight 时连点第二次
  `queued:0` 且模型调用不增）；**摘要异步失败隔离**；**历史日期摘要补跑**（只补
  `pending`/`failed`、零 feed 请求、`ready` 不重跑、非法日期 400、无汇总 404）；
  **全源失败**（仍写 `ready` 行、`items:[]`、`sources` 全 `ok:false`）；**并逐条覆盖
  spec「安全基线」§6 的 fixture 清单**（DOCTYPE 拒收 / CDATA 与注释内 DOCTYPE 放行 /
  假 CDATA 对抗 / 5MB body / gzip 炸弹 / 深嵌套 200 层 / 密集实体全量通过 / Atom 时间缺失）——
  票面必须带这份清单，否则 A1 的安全基线面会整段漏掉。
- A1–A6 已跑：证据见 `docs/run/feed-digest/a3-evidence.md`（A4 以注入全失败快照 + 全源失败
  单测为等价证据，未实跑 CLI 断网路径）；跨天调度、历史 refresh 400、CLI 历史日期拦截
  各有单测。

### 依赖

**已批准**：`fast-xml-parser@^5.12.1`（审查者 2026-12-05 批准）。实测事实——**不写
「零依赖、体积小」，那是不成立的旧记忆**：6 个运行时依赖（strnum / is-unsafe /
xml-naming / fast-xml-builder / @nodable/entities / path-expression-matcher），解压约
1.3 MB；服务端模块、不进前端 bundle。批准附带四条实施基线（版本、DOCTYPE 拒收、
限额显式设、body 上限），见 spec「安全基线」；四条在不改库的前提下无法同时满足时
退回审查者重裁，**不降级跑完一期**。

**新增本地依赖**：无。摘要走本机 Ollama HTTP（`127.0.0.1:11434`），不装 npm 包；
模型不可用时降级为「无摘要」，不阻塞。
