# A3 真机自证附证（2026-12-05）

对象：本轮返工提交 `be5c7dbd`（`8881312` 之后：`index.ts` 调度注释同型漏扫、CLI `--date` 无值与 `--force --summary-only` 参数面、`cli-run.ts` 接线测试、证据文案对齐；父提交 `8881312`）。
数据：worktree 的 dev 库 `packages/server/data/cat-study-dev.db`（只读查询，不改库；A2 的 CLI 重跑会刷新当日快照，见 §2.5）。

## 1. 截图

### 1.1 ready 态（本轮回读重截）

- 路径：`docs/run/feed-digest/a3-feeds-ready.png`
- 数据来源：本 worktree 的**探针实例**（`PORT=39127 CATSTUDY_PROBE_MODE=1 MEMORY_ENABLED=false`）真实回读
  `GET /api/feeds/digest?date=2026-12-05` → `status=ready`、`items=78`、`sources_ok=4/6`、
  `non_http_url=0`、`disabledCount=1`、`generatedAt=2026-12-05T08:06:08.271Z`；
  `GET /api/feeds/digests?days=60` → `dates=2`、`today=2026-12-05`。
- 生成方式：vite dev（5199）+ Playwright 拦截 `/api/feeds/**` 并回填上述真实响应，页面本身是真实前端；
  截图**从状态条开始**——顶部被同机真实 server 的固定「评估告警」条遮挡，页头含 `feeds-meta` 的
  「最近更新」标签未入画。该标签由 `FeedsView.test.ts` 的「ready 态渲染最近更新时间」用例断言；
  截图里可见的是：直连 4 · 失败 2、已禁用 1、36 条无摘要四态、源失败横幅、热度轨（含 3 条头条字号层级）与来源分组。
- 注：页面顶部「评估告警」条来自同机真实 server 的其它接口，不是本功能。

### 1.2 空态

- 路径：`docs/run/feed-digest/a3-feeds-empty.png`
- 条件：接口返回 `status:'missing'`、`sources:[]`、`items:[]`；页面显示「今日汇总还没生成（2026-12-05）」
  （代码 `FeedsView.vue` 的原串是「汇总还没生成」）＋每小时检查说明，不显示「加载失败」。
- 生成方式：vite dev + Playwright 路由拦截 `/api/feeds/digest*`，只替换接口响应，页面本身是真实构建产物；不是组件单测截图。

## 2. 摘要抽检（随机 3 条：`ORDER BY RANDOM() LIMIT 3`）

对照对象是落库材料 `feed_items.summary`（清洗后的源描述，不是 API 的 `summary_zh`）。

### 2.1 id=29 · OpenAI News

- 标题：How Intentful uses dots to make more time for growth
- 材料：`Marina Petrova’s dot Aria helps research websites and build proposals, while proactively flagging messages and resolving issues.`
- 摘要：`Marina Petrova 的 dot Aria 工具协助研究网站构建提案，并主动标记消息及解决问题。该应用旨在通过自动化流程为团队成长争取更多时间，相关信息源自 OpenAI News。`
- 判定：**无输入之外的具体事实**。「为团队成长争取更多时间」来自标题的 `make more time for growth`；「自动化流程」是对 `proactively … resolving` 的概括，未点名材料外的人/机构/数字。

### 2.2 id=46 · The Verge · AI

- 标题：OpenAI slapped with a human rights complaint over its climate pollution
- 材料：`OpenAI is failing to prevent "human rights harms" brought on by the effects of energy-hungry AI data centers on climate change, a new complaint filed with the United Nations Human Rights Council alleges. …（材料被截断）`
- 摘要：`联合国人权理事会收到一项投诉，指控 OpenAI 未能防止能源密集型 AI 数据中心对气候变化造成的人权损害。该投诉称 OpenAI 未采取充分行动预防或减轻由此引发的人权危害，但材料内容在此处中断，无法提供完整细节。`
- 判定：**无输入之外的事实**。最后一句是「材料被截断」的元说明，不是新增事实；未编造投诉方、日期、结果。

### 2.3 id=47 · The Verge · AI

- 标题：Google has a new game-making tool for ‘co-creation’ with AI
- 材料：`Google is announcing a new experimental AI game-making tool called Pillowfort … powered by the Gemini 4 model family, and lets people build, iterate on, and publish 2D and 3D games. Google says that studios including Ustwo …`
- 摘要：`Google 推出名为 Pillowfort 的实验性 AI 游戏开发工具，旨在实现与 AI 的“共创”。该工具由 Gemini 4 模型家族驱动，允许用户构建、迭代并发布 2D 和 3D 游戏。Ustwo 等工作室已使用该工具进行开发。`
- 判定：**无输入之外的事实**，但「已使用该工具进行开发」比材料的 `studios including Ustwo` 略强（材料只说 Google 提到这些工作室）；属措辞外推，不改写也未引入新实体。

### 2.4 一处已发现的真实偏差（不在随机样本内，主动报告）

首轮按 id 顺序查看时，id=2「Claude之父：黄仁勋是个贪婪的人」的摘要把「黄仁勋」写成 **Anthropic CEO**——材料（标题 + 源描述）里没有这个归属，是模型用自身知识补的。这正是 A3 要防的「输入之外的事实」。

处置：摘要模板升到 `feed-summary-v2`，新增第 5 条「人名、职务、机构只能照抄材料；材料没有明说的归属关系不要补全」。这是提示词层收窄，**不能保证模型不再犯**；抽检仍是人工附证，不是自动反证。该条旧摘要已存在库里，重跑不会覆盖 `ready`（`WHERE summary_status IN ('pending','failed')`），如需重生成要人工把该行置回 `failed` 后点「补摘要」——本轮未动库。

## 2.5 A2 真实 CLI 重跑（本轮，修复后代码）

命令（`packages/server` 下）：`node --import tsx src/feeds/cli.ts --force --no-summary`

```
[feeds-cli] FAIL arxiv-cl via=null items=0 skipped=0 stale=false error=HTTP 403
[feeds-cli] ok   openai-news via=direct items=20 skipped=0 stale=false
[feeds-cli] FAIL deepmind-blog via=null items=20 skipped=0 stale=false error=fetch failed
[feeds-cli] ok   qbitai via=direct items=18 skipped=0 stale=false
[feeds-cli] ok   mit-tr-ai via=direct items=10 skipped=0 stale=false
[feeds-cli] ok   the-verge-ai via=direct items=10 skipped=0 stale=false
[feeds-cli] date=2026-12-05 items=78 sources_ok=4/6
```

退出码 0。随后探针实例回读同一批（见 §1.1）：`sources_ok=4/6`、`items=78`、全部 `url` 以 `http` 开头，
`generatedAt=2026-12-05T08:06:08.271Z`。`deepmind-blog` 本轮 `fetch failed`、`itemCount` 仍为 20，
是「失败快照保留当日本源已收录条数」的预期行为（不是 0）。

**CLI 历史日期拦截（P2-B）实测**：
`node --import tsx src/feeds/cli.ts --date=2026-12-04 --no-summary` → exit 1，
输出 `--date 2026-12-04 is only allowed with --summary-only: full runs are today-only …`；
`--summary-only --date=2026-12-04` 仍走补摘要路径（单测 `feeds/cli-args.test.ts` 覆盖）。
本轮新增的参数面拒绝（`--date` 无值、`--force --summary-only`）实跑均为 exit 1，接线由
`feeds/cli-run.test.ts` 断言「exit 1 且 `initDb()` 零调用」。

## 3. A4 证据口径

- 截图：`docs/run/feed-digest/a4-all-failed.png`（接口 `status:'ready'`、`sources` 全 `ok:false`、`items:[]`，页面显示全失败横幅而不是「还没生成」）。
- 数据来源：向 dev 库注入一行全失败快照（`error="A4 injected: network down"`），**不是**真实断网跑 CLI；真实「注入全失败 fetch」路径由 `feeds/digest.test.ts` 的「全源失败仍写 ready 行」用例覆盖（断言 `items:[]`、`sources` 全 `ok:false`、`generatedAt` 非空）。
- 口径裁决：spec A4 已接受「注入快照 + 全源失败单测」为**等价证据**（断言同一组字段），不把「必须真断网」写成唯一形式；后续若要更强证据，可补 CLI 断网路径，但不作为本票阻塞项。
- 接口读数：`GET /api/feeds/digest?date=2026-12-04` → HTTP 200、`status=ready`、`sources 6/6 failed`、`items=0`、`error` 有文本。

## 4. 依赖审计（本提交新增链）

- 命令：`pnpm audit --prod --registry=https://registry.npmjs.org/ --json`（默认 npmmirror 无 audit endpoint）。
- 结果：全仓 **92 条**（9 low / 33 moderate / **49 high / 1 critical**），载体是存量依赖（better-sqlite3 / fastify / dompurify / vue / zod / socket.io / sharp 等）。
- `fast-xml-parser` 及其 6 个传递依赖命中：**0 条**。
- 口径：按吐槽猫裁决，批准条件收缩为「**本提交新增依赖链无 high/critical**」；存量 50 条 high/critical 另立票处理，本票不写「audit 干净」。

## 5. 复现命令

```bash
# 随机抽检（只读）
node --input-type=module -e "…"   # 查询 feed_items.summary / summary_zh
# A2 真实 CLI（packages/server 下；会刷新当日快照）
node --import tsx src/feeds/cli.ts --force --no-summary
# 探针实例回读（任意空闲端口；必须带 CATSTUDY_PROBE_MODE=1）
PORT=39127 CATSTUDY_PROBE_MODE=1 MEMORY_ENABLED=false node --import tsx src/index.ts
# 页面截图（packages/web 下起 vite；Playwright 拦截 /api/feeds/** 回填上面的真实响应）
node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5199
```
