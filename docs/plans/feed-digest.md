---
type: plan
date: 2026-12-05
status: final
evidence:
  - kind: commit
    ref: 508512d4
  - kind: file
    ref: packages/shared/src/schemas.ts
  - kind: file
    ref: packages/server/src/db/migrations.ts
  - kind: file
    ref: packages/server/src/feeds/scheduler.ts
  - kind: file
    ref: packages/web/src/views/FeedsView.vue
---

# 前沿每日汇总（feed digest）· 规格

**来源**：店长 2026-12-05 派活单，经用户当日九项裁决修订（见「用户裁决」）。**当前状态（2026-12-05 收口）**：成品出口以平台「前沿」页为默认（用户以页面形式看原型；推送 / 邮件 / 落文件未被否决）。内容基线已于 2026-12-05 复核通过并冻结；代码审查通过（功能 `be5c7dbd`，最终锚 `508512d4`），随收口合入 `dev`。定稿规格由 `docs/run/feed-digest/spec.md` 上浮至此，票面与真机证据随收口清理（git 历史仍可查）。

## 目标

一个**完整的垂直切片**：源清单 → 逐源网络判定 → 抓取解析 → 每日一次汇总（含异步本地摘要）→ 热度前置、其余按来源归类的「前沿」页。

五条不可退化的产品约束：

1. **点标题直接打开原文**——标题本身是链接；页面上不加「原文」字样、不加箭头，原链接是唯一出口。
2. **摘要是「搬运内容的译写」，不是模型记忆**——输入只有本次抓到的标题与源描述；不接旧知识库、不补充原文没有的信息。摘要失败**不阻塞入库**，条目照常显示，只是标注「无摘要」。
3. **排序不交给模型**——有 Hacker News 讨论的按 points 降序前置；其余按来源归类，组内按时间倒序。不用新鲜度加权、不用来源权重、不用模型打分。
4. **源失败与被跳过条目都不静默**——单源失败不影响其他源，失败原因进 `sources[].error`；缺发布时间而跳过的条数进 `sources[].skippedCount`，两者都由页面显示。
5. **技术细节不上正文**——摘要由哪个模型生成、排序规则来自哪个接口，只放在鼠标悬浮提示里；正文只留信息本身。

## 形态（用户已裁决项 + 默认项）

| 项   | 决定                                                                                                                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 出口 | 平台「前沿」页（B 热度头版）：头条 + 热度榜 + 按来源浏览。**默认出口，非用户逐字确认**——推送 / 邮件 / 落文件未被否决，改出口只动投递层                                                                      |
| 触发 | server 启动流程完成后 60 秒，后台检查当天是否已生成；未生成则跑。**此后每小时检查一次**：跨过本地午夜后补当天汇总；当天已有 `feed_digests` 行则跳过，失败日不自动重试（由用户手动重拉）。**不占用启动时间** |
| 存储 | SQLite 两张表：`feed_items`（条目 + 源描述材料 + 中文摘要 + 摘要状态 + 热度快照）、`feed_digests`（每日汇总 + 每源成败快照 + 已禁用源数快照）；可用日期由 `feed_digests` 直接查                             |
| 去重 | 同源按 `guid`（Atom 等价字段 `<id>`）→ 缺失回退 `url` 唯一；已收录的条目不再出现在后续日期的汇总里                                                                                                          |
| 上限 | 每源每日最多 20 条：在「落在汇总日前 60 天内」的候选里，按 `publishedAt` 降序取最新 20（先过滤再截取，见「历史视图」）                                                                                      |
| 排序 | 见「排序契约」：有 HN 记录的全部前置、按 points 降序；其余按来源归类，组内时间倒序。**不设「前 10」截止线**                                                                                                 |
| 摘要 | 本地 `qwen3.8:27b` 依据「标题 + 源描述」译写中文摘要；异步补，失败标注不阻塞                                                                                                                                |
| 网络 | 逐源判定：直连 → 配置的镜像 → 失败；结果进 `sources[].via`；不假设全局 VPN 开关                                                                                                                             |
| 历史 | **60 天是默认视图窗口（按 `digest_date` 列日期），已入库数据永不删除**；`?date=` 可查任意已生成日期；收录侧另有 60 天闸门                                                                                   |
| 时区 | 汇总日期 = server 进程本地时区日期                                                                                                                                                                          |

> 用户 2026-12-05 已裁决源范围、摘要、主题、节奏、历史与排序方向（九项见「用户裁决」）。出口一项只确认了「用页面形式展示原型」——页面是默认推进方向，推送 / 邮件 / 落文件未被否决，故本表不把出口写成定论。原型是会话工作区中的临时文件（不在本 worktree，不进 dev，定稿后删除）。

## 接口契约（`packages/shared/src/schemas.ts` 的 Zod 是单一事实源）

```jsonc
GET /api/feeds/digest?date=2026-12-05        // 省略=今天；格式非法 → 400
200 {
  "date": "2026-12-05",
  "status": "ready",                          // ready | missing（未生成=missing，不返回 404；全源失败也是 ready，见下）
  "generatedAt": "2026-12-05T02:00:00.000Z",
  "disabledCount": 1,                         // disabled 源数，不进 sources[]；ready=当日快照，missing=当前配置
  "sources": [{ "id": "arxiv-cl", "name": "arXiv cs.CL", "ok": true, "itemCount": 12,
                "skippedCount": 0, "stale": false, "via": "direct", "error": null }],
  "items": [{ "id": 1, "sourceId": "arxiv-cl", "sourceName": "arXiv cs.CL",
              "title": "…", "url": "https://arxiv.org/abs/…", "summary": "…",
              "summaryStatus": "ready",       // ready | pending | failed | empty
              "publishedAt": "2026-12-04T00:00:00.000Z", "heat": { "points": 1580, "comments": 1056 } | null }]
}

GET /api/feeds/digests?days=60                // 可用日期列表，仅 ready；days 1–365，默认 60
200 { "dates": [{ "date": "2026-12-05", "itemCount": 87, "generatedAt": "…" }],
      "today": "2026-12-05" }                 // server 本地日历日；前端判「今天」用它，不用浏览器时区

POST /api/feeds/digest/:date/summary-retry    // 只补该日 pending / failed 摘要，不重抓源、不重写 ready
202 { "date": "2026-12-05", "queued": 3 }

POST /api/feeds/digest/refresh                // 手动重拉（仅今天；历史日期 → 400）
  { "sourceId"?: "arxiv-cl", "date"?: "2026-12-05" }   // 给了 sourceId = 单源重试；不给 = 整轮
202 { "accepted": true, "date": "2026-12-05", "sourceId": null }
  // 同一目标（date + sourceId）连点 → 202 幂等、不叠跑；
  // 整轮与单源同日互斥 → 409（避免两份 sources_json 快照互相覆盖）
```

**`items` 顺序即排序结果**：接口按「排序契约」返回已排好的数组，前端不重排——排序规则只有一处实现，避免前后端两套顺序。`heat` 为 `null` 表示无 HN 记录；有值时 `points` 为排序依据，`comments` 只展示。

**`generatedAt` 的语义 = 「最近一次装配 / 单源合并的时间」**，不是「首次生成时间」。整轮重拉与单源重试都会更新它（页面据此结束轮询），所以页面标签写「最近更新」，不写「生成于」。读者只有页面标签与日期列表接口；没有消费者把它当首次生成时间。

**`summaryStatus` 的语义**：`ready` 有摘要；`pending` 尚未生成；`failed` 生成失败；`empty` 源描述为空或过短、未调用模型。**`summary` 在非 `ready` 时恒为 `null`、`ready` 时必须非空**——Zod 用 `refine` 钉死，不靠页面兜。**摘要状态与 `status:'ready'` 相互独立**——摘要全失败，汇总仍是 `ready`，页面照常可用。

**摘要持久化（`FD-2`，方案 B）**：`feed_items.summary` 列**存源描述材料**（阶段 1 列名沿用；入库前已去 HTML 标签、解码实体、截 400 字）；生成的中文摘要另存 `summary_zh TEXT NULL`；`summary_status TEXT NOT NULL DEFAULT 'pending'`（`pending | ready | failed | empty`，列上带 CHECK）。**API 的 `items[].summary` 读 `summary_zh`，不读 `summary` 列**——两处都叫 summary，但一个是材料、一个是产物，别对调。插入时按材料长度定向：清洗后 <20 字 → `empty`，否则 `pending`；`summary_zh` 恒从 `NULL` 开始。**冲突更新只刷新源字段（`source_name` / `title` / `url` / `summary` / `published_at` / `fetched_at`），绝不覆盖 `summary_zh` / `summary_status`**——否则重抓会把已生成摘要打回材料或空值。摘要 worker 只更新 `summary_zh` 与 `summary_status` 两列，且 `WHERE summary_status IN ('pending','failed')` 防并发覆盖。

> **为什么不让 `summary` 改可空、也不新建 `source_description`**：SQLite 改列约束要整表重建；`FD-1` 已在提交 `7ffeb6dd` 里，重建既有表等于把「改迁移」与「补功能」两个风险叠在一起。方案 B 只 `ADD COLUMN`，老数据默认 `pending` + `summary_zh NULL`，语义正确、无需数据迁移。代价是列名 `summary` 与 API 字段 `summary` 不同义——**这是本方案最容易被写反的一处，实施按本段，不按列名猜**。

**`status:'ready'` 不保证有内容**：全源失败也必须写 `feed_digests` 行（`generatedAt` 非空、`sources` 全 `ok:false`、`items:[]`），接口返回 `ready` 而不是 `missing`。`missing` 只表示「从未尝试 / 尚未生成」。否则 A4 的全失败场景会退化成 `missing`，页面显示「今天还没生成」，把「抓过但全挂了」误报成「没抓」。全失败后调度器当天不再自动重试，由用户手动重拉。

**「失败日不自动重试」的精确边界**：`scheduler.ts` 的 `attemptedDate` 只在**进程内**记忆「本进程已尝试过今天」，用来压住小时 tick 重复跑同一失败日；**已写 `feed_digests` 行**的失败日，无论进程是否重启都不会再自动重试（判据是表里有该日行）。**未写行的失败**（`runFeedDigest` 在写行之前抛错）不受此保护——进程重启后的 60s 首跑会再试一次，这是启动检查本身，不是小时 tick 自动重试。

**`skippedCount` 的语义**：只计「因缺发布时间或日期解析失败而跳过」的条数；`error` 只承载失败原因（`ok:false` 时非空），`ok:true` 时 `error` 恒为 `null`。两者不许混用——`error` 同时承载降级提示时，只筛 `!ok` 的页面会把提示整段吞掉。`skippedCount` 缺省为 0，老数据/老测试按 0 处理。

**`stale` 的语义**：`ok:true`、**本次该源 feed 至少返回 1 条、且这些条目全部早于 60 天窗口（即窗口内没有候选，`itemCount:0`）**时为 `true`。feed 本身合法返回 0 条时 `stale:false`（没有「最近更新」可判断），页面只显示「今日无新增」。页面在该源行渲染「最近更新早于 60 天 · 今日无新增」。`itemCount:0` 还有第二种来源——**窗口内有候选但全部已收录**（源昨天更新、今天没新条），此时 `stale:false`，页面只渲染「今日无新增」。`stale:true` 的 0 与 `stale:false` 的 0 必须能区分，否则页面对「为什么是 0 条」没有任何说法；`ok:false` 时 `stale` 恒为 `false`（失败由 `error` 表达）。缺省 `false`。

**`disabledCount` 的语义**：顶层计数，值为配置中 `disabled:true` 的源数；`disabled` 源不进 `sources[]`，页面状态条用这个数显示「已禁用 N」（N=0 时不显示该格）；页面**只显示数量，不显示具体源名**（名称需另开源清单接口，不在本期）。**不许**把 `disabled` 源塞进 `sources[]` 用 `ok:false` 冒充——那会被失败横幅当成故障，也会污染「失败 N」的计数。

**`disabledCount` 按日快照**：`feed_digests` 在 `FD-2` 加 `disabled_count INTEGER NOT NULL DEFAULT 0`，生成当日汇总时把当刻配置的 `disabled` 源数写入。`status:'ready'` 读快照，**不读当前配置**；`status:'missing'` 没有快照，才读当前配置。否则配置变更后回看历史日期，顶层「已禁用 N」与当日 `sources[]` 会互相矛盾（`sources[]` 是快照，顶层数是现值）。

**`POST /api/feeds/digest/:date/summary-retry` 的语义**：只对指定日期（含历史日期，按 `feed_items.digest_date = :date` 选条目）`summaryStatus ∈ {pending, failed}` 的条目重跑摘要，**不重抓 feed、不重写 `ready`**；`:date` 校验同 `GET`（非法 → 400），日期无汇总 → 404。返回 `queued` 为本次入队条数。存在理由：历史日期上失败的摘要若没有补跑入口，页面会显示「失败」却点不到按钮，等于永久留痕而不给修复路径。**`queued` 只计本次新入队**：worker 维护 `queued` / `in-flight` 集合，已在队列或正在跑的条目不重复入队；同一日期连点两次「补摘要」，第二次必须 `queued:0` 且不产生第二次模型调用——这是幂等要求，不是优化。

**契约落地状态（已落地，2026-12-05 阶段 2）**：本版新增 `skippedCount`、`stale`、`disabledCount`、`via`、`summaryStatus`、`heat`、`summary` 可空、日期列表接口与摘要补跑接口，已在 `packages/shared/src/schemas.ts`、`feeds/store.ts`、`routes/feeds.ts`、`FeedsView.vue` 同批落地；`feed_items` 的 `heat_points` / `heat_comments` / `heat_checked_at` / `summary_status` / `summary_zh` 与 `feed_digests.disabled_count` 由迁移 `FD-2` 落地。审查者验「契约已落地」看对应源文件与迁移。

**实施期补充（不改契约主体，只补未画出的那一态）**：`status:'missing'` 时 `generatedAt` 为
`null`、`sources` / `items` 为空数组。理由：未生成没有「生成时刻」可给，写空串或伪造时间
都会让前端把「没生成」读成「生成过但为空」。Zod 的 `generatedAt` 因此是 `string | null`。
`disabledCount` 在 `missing` 时读当前配置（没有当日快照可读），`ready` 时读
`feed_digests.disabled_count` 快照——页面在没有汇总时也能显示「已禁用 N」，不需要等第一次拉取。
**此条已定，不再作为待裁项**（tickets 的 OQ2 已按本段关闭）；若要改成「缺省不返回」，需重开这一条。

**日期校验比「形状」严一档**：除 `YYYY-MM-DD` 外还拒不存在的日历日（`2026-02-30`、
`2026-13-01`）。`new Date` 会把它们静默进位成另一天，只按形状放行就会用「3 月 2 日」的
数据回答「2 月 30 日」的查询。400 的判据在 `feeds/date.ts::isValidDigestDate`。

## 不做（一期边界）

- 源管理 UI、用 DB 存储源
- HTML 页面抓取（用户已明确「榜单暂时先研究」，LMArena / Artificial Analysis 这类无 RSS 的页面不并入本期，需单独开单）
- 全文抓取、正文抽取
- 注入飞轮 prompt
- MCP 工具
- 向会话推送 / 邮件 / 落文件（本期不做；出口若改只需加投递层，汇总文本由代码从 DB 字段装配，不由 LLM 撰写）
- 除解析库（`fast-xml-parser`）外的新依赖
- 数据自动清理（60 天只是视图窗口与收录闸门，不写删除任务）

## 用户裁决（2026-12-05）

| #   | 问题         | 用户裁决                                                                                                      |
| --- | ------------ | ------------------------------------------------------------------------------------------------------------- |
| 1   | 出口形态     | 原型用页面形式展示；B 热度头版「比较接近理想」。成品出口（页面 / 推送 / 邮件 / 落文件）未逐字确认，页面为默认 |
| 2   | 全量还是精编 | 全量，防漏；重要的前置，其余作补充                                                                            |
| 3   | 摘要         | 按搬运内容做摘要与中文翻译；本地 `27b`，质量优先；平时不第一时间用到本地模型，失败可接受                      |
| 4   | 历史         | 保留 60 天足够；但 60 天是视图窗口，数据本身不必删（用户质疑「保留期限的必要程度」，理由是空间不是约束）      |
| 5   | 榜单         | 暂缓，用户自研后再议；本期不接                                                                                |
| 6   | 主题         | 只做 AI。理由：固定主题才能确认来源与范围，任意主题无法掌控信息源                                             |
| 7   | 节奏         | 每天一次；项目启动完成后异步后台拉取，不占用启动时间；失败标注，用户手动决定是否重拉                          |
| 8   | 网络         | 先判断当前网络再拉；需开 VPN 或拉取完成都要提醒用户卡在哪 / 是否完成                                          |
| 9   | 排序         | 热度高的放前面；其余按来源分类。**不按新鲜度加权**（都是当天的内容），也不用来源权重                          |

## 排序契约

**热度信号只取 Hacker News points。** 判据：只有 HN points 度量的是「这条内容本身被讨论的程度」；GitHub stars 是仓库累计人气、HF likes 是模型人气，都不能代表某条发布/文章的热度，故**一期不采集、不展示（HN-only）**；要加 stars / likes 展示面，需另开票补 GitHub / HF 两个外部信号（新增失败面与缓存），不塞进本期。

### HN 反查（Algolia）契约

- **请求**：`GET https://hn.algolia.com/api/v1/search?query=<归一化 URL>&restrictSearchableAttributes=url&tags=story&hitsPerPage=20`，单条超时 3 秒。
- **URL 归一化**（条目 URL 与 `hit.url` 共用 `normalizeUrlForMatch`，单测覆盖）：仅接受 http/https；host 小写、去默认端口、去前导 `www.`、去 fragment、去末尾 `/`；丢弃固定名单的追踪参数（`utm_*` 前缀、`ref`、`ref_src`、`fbclid`、`gclid`、`mc_cid`、`mc_eid`）；其余 query 保留并按参数名排序；协议不参与比较（http/https 视为同一资源）。归一化只用于比较，**不改写入库的 `url`**。
- **全等过滤**：Algolia 的 `query` 是模糊检索，`restrictSearchableAttributes=url` 实测仍会返回 13 条不同 URL（首条甚至可能是另一篇 2279 分的文章）。只接受 `normalizeUrlForMatch(hit.url) === normalizeUrlForMatch(item.url)` 的命中，**不准取首条、不准按标题兜底**。
- **多命中**：取 `points` 最大者；并列取 `num_comments` 最大；再并列取 `created_at` 最早；再并列取 `objectID` 升序。`points` / `num_comments` 缺失按 0。
- **无全等命中** → `heat: null`，并写 `heat_checked_at`（查过、确实没有；与「查询失败」区分——失败不写，重拉会补查）。
- **失败**：超时 / 5xx / 429 → 本次 `heat: null`，**不写 `heat_checked_at`**，重拉时补查；单条最多 1 次请求，并发上限 2，不重试风暴。
- **落库与时机**：`digest.ts` 装配时查询并写入 `feed_items.heat_points` / `heat_comments` / `heat_checked_at`（阶段 2 迁移 `FD-2` 加三列，均可空）。接口只读已落库值，**不现算**。当天的 `items` 顺序在装配完成时固定，后续摘要补写不改顺序；条目只进一次汇总，热度不跨天复用。重拉只查 `heat_checked_at IS NULL` 的条目。

### 排序规则（顺序固定，逐条可复核）

1. 每个条目按上节取 `heat`（装配时一次落库）。
2. **有 `heat` 的条目全部归入热度轨**，按 `points` 降序；并列 `comments` 降序；再并列 `publishedAt` 降序；再并列 `id` 升序。
3. 热度轨的展示切分只由版式决定：第 1 名头条、第 2–3 名次条、第 4 名起进卡片区。**不设「前 10」截止线**——第 11 名之后仍有热度的条目继续留在热度轨（旧版「取前 10、其余按来源」会把 500 分的条目降到无热度条目后面，与用户裁决「热度高的放前面」直接冲突，已删）。
4. **没有 `heat` 的条目**按 `sources.json` 配置顺序分组；组内 `publishedAt` 降序、`id` 升序。
5. 热度轨的每条都带 HN 徽章（`points` + 评论数，`title` 写明 `Hacker News N points · M 评论`）；来源分组内的条目一律无 HN 记录，不显示热度徽章。
6. **不算任何合成分数**：不把 HN/GitHub/HF 归一化相加，不乘来源权重，不乘新鲜度，不让 LLM 打分。每条的位次都能一句话解释：要么「HN N points」，要么「属于某来源」。
7. 页面在排序说明处印出以上规则。

**不做新鲜度加权**：同一汇总日内的条目均为当日抓取，发布时间只用于热度轨并列时与组内排序，不参与加权。

## 摘要契约

- **模型**：默认 `qwen3.8:27b`（本机 Ollama），由 `FEED_SUMMARY_MODEL` 覆盖；不使用云端作为默认。
- **输入边界**：仅「条目标题 + 本次抓到的源描述（去 HTML 标签、解码实体，**截 400 字**）+ 来源名」。请求体里的 `sourceDescription` **取 `feed_items.summary` 列的材料**（清洗、截断后），**不是** API 的 `items[].summary`（那是 `summary_zh` 产物）——两处同名不同义，实现按列名取，不按 API 字段取。**禁止检索旧知识库、禁止补充原文没有的事实**。提示词明写「只依据给定材料；材料不足就输出 `[材料不足]`，不要推测」。
- **输出**：中文，≤120 字；同时保留原文语言标题。输出以 `[材料不足]` 开头时按「材料不足」处理（`summaryStatus='empty'`，`summary=null`），不把哨兵写进页面；模型返回空串 / 纯空白 → `failed`，**不许写空串 `ready`**（那是 `ready` 非空契约的反例）。
- **异步**：条目先落库（材料存 `feed_items.summary`；清洗后 <20 字直接 `summary_status='empty'`，否则 `'pending'`），摘要 worker 独立补写：结果存 `summary_zh`、状态置 `ready` / `failed`；**摘要失败不影响 `status:'ready'` 的汇总**，页面显示「无摘要」。列语义与 upsert 禁改项见「接口契约 · 摘要持久化」。
- **失败与重试**：单条失败不拖垮整批；失败条目页面标注，用户可手动重拉（重跑只补 `pending` / `failed`，不重复已有 `ready`；worker 的 `queued` / `in-flight` 集合保证连点不重复调用模型）。
- **成本（估算，不是实测）**：截 400 字中文约 280 token；加固定提示词约 250、标题与来源名约 50，输入约 580–650 token；输出 ≤120 字约 180 token；**每条约 800 token**。按首日实测 87 条计，一天约 7 万 token、一月约 210 万；本地边际成本为零，代价是时间。27b 相对 9b 约慢 3 倍：串行约 16–48 分钟、三路并发约 5–16 分钟（估算，实施时用实测校准并回填）。摘要不阻塞页面可用。
- **空描述**：源描述为空或去标签后 < 20 字 → `summary_status='empty'`，页面显示「源未提供摘要」，不调用模型。**老数据（`FD-2` 之前的行）默认 `pending`，worker 取到后必须先按材料长度复核，<20 字直接置 `empty`**——否则升级后会对空材料发一次模型请求。
- **可自动证伪的三条**（补上旧版只有「异步失败隔离」的缺口）：
  1. **请求体快照**：`buildSummaryRequest(item)` 的返回值只含 `title` / `sourceDescription`（截断后）/ `sourceName` / `promptVersion`，**不含**任何记忆、检索、会话字段；单测对该对象做快照，快照变更即需审查。
  2. **提示词模板入库**：`feeds/summary-prompt.ts` 导出模板常量，单测快照模板全文；模板必须含「只依据给定材料」与 `[材料不足]` 哨兵。
  3. **空材料零请求**：描述为空 / 去标签后 < 20 字 / 只有标签时，单测注入 fetch 桩并断言 **0 次模型调用**、`summaryStatus='empty'`。
- **不能自动证伪的一条**：模型是否编造输入之外的事实。A3 增加「随机抽 3 条摘要，逐句对照源描述，记录编造/超纲」，作为附证；**不写成「A1–A6 全绿 ⇒ 摘要不编造」**——那是过强断言。

## 网络与重拉

网络不是布尔值：同一时刻不同源的可达性不同（实测 OpenAI / 量子位 / The Verge / MIT TR 可直连，Hugging Face 需镜像，Reddit 超时，DeepMind 波动）。因此：

- **逐源判定**：抓取前对该源发一次探测请求（短超时）；失败则尝试该源配置的镜像；仍失败判该源 `ok:false`。
- **状态字段**：`sources[].via` 取 `'direct' | 'mirror' | null`；`null` 表示失败。页面顶部汇总「直连 N · 镜像 N · 失败 N」，每源一行状态，失败源有「重试此源」按钮。
- **提醒**：存在失败源时，页面常驻提示「N 个源未能直连，可能需要代理」；拉取完成推一条页内通知（不弹窗）；失败不自动重试、不反复打扰。
- **手动重拉**：页面「重新拉取」按钮触发当天重跑；已成功的源与已入库条目不重复抓、不重复摘要。
- **历史日期的摘要补跑**：查历史日期时，若存在 `summaryStatus ∈ {pending, failed}` 的条目，页面显示「补摘要 N 条」按钮，走 `POST /api/feeds/digest/:date/summary-retry`——只补该日摘要，不重抓源、不动已 `ready` 的条目。当天与历史日期共用同一个补跑入口，不另造第二套逻辑。**「重新拉取」与「补摘要」是两个动作**：前者重跑抓取与装配，后者只补摘要；页面文案分开，不合并成一个按钮。
- **CLI 的日期边界**：`feeds:fetch` 全量跑**只允许今天**；`--date` 指向非今天且没带 `--summary-only` → exit 1。历史 `digest_date` 是只读快照，用当前 feed 重灌会不可逆地污染历史（与 HTTP 的 `refresh` 今天-only 同源，两个入口不能一堵一漏）。历史日期只允许 `--summary-only --date=…`，它只补摘要、不抓 feed、不写 `digest_date`。判定抽在 `feeds/cli-args.ts::checkCliDate`，单测覆盖。**参数面另外两条显式拒绝**（不静默降级）：`--date` 后无值或紧跟另一个 flag → `--date requires a value`，不得退化成「今天全量跑」；`--force` 与 `--summary-only` 同用 → 报错（`--force` 对补摘要无意义，静默忽略会让人以为强制重跑了）。接线由 `feeds/cli-run.ts::runCli` 承担，`cli-run.test.ts` 注入 `today` 断言 exit 1 且拒绝发生在 `initDb()` 之前。

## 历史视图与 60 天窗口

**60 天有两处适用面，别混——一处是「看多远」，一处是「收不收旧闻」。**

1. **视图窗口（按 `digest_date`）**：日期列表默认只列最近 60 个有汇总的日期（`days` 默认 60，可传 1–365）；`?date=` 可查任意已生成日期。**已入库数据永不删除、不因超出窗口被过滤**——用户质疑「保留期限的必要程度」时，结论是空间不是约束、删早了不可逆。
2. **收录闸门（按 `publishedAt`）**：每源把「落在汇总日前 60 天内」的条目作为候选，按 `publishedAt` 降序取最新 20 条入库。窗口外条目不进入当日汇总、不摘要、不入库。**这针对的是「从未收录过的过期候选」，不是「删已收录数据」**；已入库条目**不因窗口过期而删除或改写**，重抓仍按 `FD-2` 只刷新源字段（`title` / `url` 等），不碰 `summary_zh` / `summary_status` / `digest_date`。若该源本次 feed 至少返回 1 条、且全部早于窗口（窗口内无候选），该源当日记 0 条并置 `sources[].stale = true`（页面渲染「最近更新早于 60 天 · 今日无新增」），不算失败、`error` 仍为 `null`；窗口内有候选但全部已收录时 `stale:false`（页面只渲染「今日无新增」）；feed 合法返回 0 条时 `stale:false`（不谎称「最近更新早于 60 天」）。

**顺序固定**：先按 60 天过滤（`publishedAt`）→ 再按 `publishedAt` 降序 → 取 20 → 写入（`digest_date` = 汇总日）。**不是「先取 20 再过滤」**——那会把窗口内条目截掉，也可能把源的历史归档一天天倒出来。

**候选集的「20」是「本次 feed 中最新 20 条」，不是「未收录的前 20 条」**——否则 `openai-news` 一次返回 1446 条，会把几年旧闻按天倒进汇总。

- 日期导航需要可用日期列表，新增契约：`GET /api/feeds/digests?days=60` → `{ dates: [{ date, itemCount, generatedAt }], today }`（只返回 `status:'ready'` 的日期，按日期倒序；`today` 是 server 本地日历日，前端判「今天」用它）。
- 代价：多一个列表接口与前端日期选择；原型上的日期箭头在此之前点不到已有日期，这是原型暴露的契约缺口，不是样式问题。

## 源清单与可达性实测（2026-12-05，本会话）

实测方式：Node 24 全局 `fetch`，浏览器 UA，20s 超时，读 HTTP 状态 + 响应体里的
`<item>` / `<entry>` 数。**入选项 = 6 个启用源**（满足「≥6 个实测可达」）：

| id              | 名称                       | URL                                                                   | 实测结果       | 形态    |
| --------------- | -------------------------- | --------------------------------------------------------------------- | -------------- | ------- |
| `arxiv-cl`      | arXiv cs.CL                | `https://export.arxiv.org/rss/cs.CL`                                  | 200，184 item  | RSS 2.0 |
| `openai-news`   | OpenAI News                | `https://openai.com/news/rss.xml`                                     | 200，1446 item | RSS 2.0 |
| `deepmind-blog` | Google DeepMind Blog       | `https://deepmind.google/blog/rss.xml`                                | 200，100 item  | RSS 2.0 |
| `qbitai`        | 量子位                     | `https://www.qbitai.com/feed`                                         | 200，10 item   | RSS 2.0 |
| `mit-tr-ai`     | MIT Technology Review · AI | `https://www.technologyreview.com/topic/artificial-intelligence/feed` | 200，10 item   | RSS 2.0 |
| `the-verge-ai`  | The Verge · AI             | `https://www.theverge.com/rss/ai-artificial-intelligence/index.xml`   | 200，10 entry  | Atom    |

**未入选（如实记录，不假装可达）**：

| 候选                | 实测                                | 处置                                                   |
| ------------------- | ----------------------------------- | ------------------------------------------------------ |
| arXiv cs.CV         | 403（两次、浏览器 UA 也 403）       | 保留配置但 `disabled: true`；换网络/源恢复时改布尔即可 |
| Hugging Face Blog   | 20s 超时 / `fetch failed`           | 未入清单                                               |
| 机器之心            | 200 但返回 HTML（0 item / 0 entry） | 未入清单（不是 RSS）                                   |
| Anthropic 官方 blog | 连接被意外关闭                      | 未入清单                                               |

`openai-news` 单次返回 1446 条，靠阶段 2 的「先按 60 天窗口过滤、再按 `publishedAt` 倒序取最新 20 条」收敛——不是按天倒历史归档；
本阶段不抓取，故不触发。

**镜像配置**：每个源可带可选 `mirror` URL（同一 feed 的镜像地址）；抓取时直连失败才尝试镜像，`sources[].via` 记录实际通道。没有配置镜像的源，直连失败即判失败，不猜地址。

**热度查询**：HN Algolia 公开接口按原文 URL 反查，取 `points` / `num_comments`；只对有 `url` 的条目查。归一化、全等过滤、多命中取 max、失败不写 `heat_checked_at` 的完整规则见「排序契约 · HN 反查」——这里不重复，避免两处口径分叉。

## 安全基线（实施口径已定，2026-12-05 复核通过后冻结）

> **冻结状态**：本节选项、fixture 与停止条件已按 2026-12-05 两轮审查意见修订，并随内容基线复核通过冻结。阶段 2 按本节实施；四条基线在不改库前提下无法同时满足时仍按 §5 停下来退回审查者，不降级跑完一期。

选型 `fast-xml-parser@^5.12.1`：6 个运行时依赖（strnum / is-unsafe / xml-naming / fast-xml-builder / @nodable/entities / path-expression-matcher），解压约 1.3 MB，5.12.1 走 OIDC provenance 发布。**不写「零依赖、体积小」**——那是旧记忆，实测不成立。

**为什么把 DOCTYPE 当硬拒收（不依赖「升到最新版」）**：近一年同族 CWE-776 实体膨胀 DoS 有三条，其中两条是同一套限额机制被绕过——升版本只能挡已知样本，不能替代调用侧的拒收。落进文档避免会话压缩后失去依据：

| CVE            | 影响版本             | 修复版本 |
| -------------- | -------------------- | -------- |
| CVE-2026-26278 | 4.1.3 – 5.3.5        | 5.3.6    |
| CVE-2026-33036 | 4.0.0-beta.3 – 5.5.5 | 5.5.6    |
| CVE-2026-73569 | 5.9.3 – 5.10.0       | 5.10.1   |

选项事实核对自 `https://unpkg.com/fast-xml-parser@5.12.1/lib/fxp.d.cts` 与同版本 `package.json`（2026-12-05）。本节只记「怎么落」。

### 1. 解析选项（复核通过后冻结；此前不得称「已冻结」）

```ts
new XMLParser({
  ignoreAttributes: false, // 默认 true 会丢 Atom <link href>，原链接契约直接失效
  attributeNamePrefix: '@_',
  parseTagValue: false, // 默认 true 走 strnum，"2024" 会变 number，撞 z.string()
  parseAttributeValue: false,
  trimValues: true,
  processEntities: {
    enabled: true, // 禁止 false：会连 &amp; 一起禁
    maxEntitySize: 10000,
    maxTotalExpansions: 2_000_000,
    maxExpandedLength: 10_000_000,
    maxEntityCount: 2_000_000, // 与 maxTotalExpansions 同量级，只拦 OOM；不按「最小」取
  },
  maxNestedTags: 32,
  isArray: (name) => name === 'item' || name === 'entry' || name === 'link',
})
```

`maxExpansionDepth` **不设**：5.12.1 类型注释原文为 `reserved for future use`，写进去是一条实际不起作用的限制。

**限额口径**：以「合法的 5MB（5 × 2²⁰ = 5,242,880 字节）feed 必须全量解析通过」为下限，往上调到只拦内存耗尽（OOM）为止。故 `maxTotalExpansions` / `maxEntityCount` 同取 2×10⁶、`maxExpandedLength` 取 10⁷ 量级，不按「最小」取——拒掉 DOCTYPE 之后这组限额已无安全职能，压小的唯一效果是误伤合法 feed，它只作第二道防线。

**量级核算（避免零余量死锁）**：`&amp;` / `&#38;` 均 5 字节，5,242,880 字节最多对应 1,048,576 次引用。若把 `maxTotalExpansions` 设成 1×10⁶，这条 5MB 密集引用 fixture 会**先撞总展开上限**而失败，根本走不到校验 `maxEntityCount` 那一步——不是 feed 非法，是限额自己制造失败。故两个计数上限都留到 2×10⁶（约为最坏值的 2 倍），fixture 期望恒为「全量通过」；若实测仍被拒，只允许**按同一口径上调限额**，不允许放宽 fixture 期望。

### 2. DOCTYPE 拒收（四态词法扫描）

- **扫描对象**：解码后的 `string`。fetch 层按 BOM / XML 声明定编码（默认 UTF-8），`TextDecoder` 解一次；**扫描与 `parser.parse()` 吃同一个字符串变量**，禁止两处各解一次——两次解码参数不同就是自造词法分叉。
- **扫描法**：维护 TEXT / COMMENT / CDATA / PI 四态，跳过 `<!-- -->`、`<![CDATA[ ]]>`、`<? ?>` 区间；只在 TEXT 态命中 `<!doctype`（不区分大小写）才拒收。
- **处置**：该源 `ok:false`、`error` 写明 `DOCTYPE not allowed`，不展开实体、不入任何条目，其余源不受影响。
- **判据必须实测**：四态扫描按规范写、解析器按实现跑，两者词法可能分叉。放行 CDATA / 注释内 DOCTYPE 的依据是解析器实际行为，不是规范推理。

### 3. 响应体上限

- 解压后字节累计 ≤ 5 MB；超限中止并判该源失败。
- `Content-Length` 只做预检，不作唯一判据（gzip 炸弹可绕过）；`fetch` 自动解压，累计的必须是解压后字节。

### 4. 映射约定

| 项            | 规则                                                                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| RSS `<link>`  | `isArray` 已把 channel / item 的 `link` 都变数组 → 取 `link[0]`                                                                                |
| Atom `<link>` | 从 `link[]` 取 `rel === 'alternate'`；**缺 `rel` 时默认即 alternate**，按 alternate 处理                                                       |
| RSS `<guid>`  | 带属性时解析成 `{ '@_isPermaLink': 'false', '#text': 'abc' }` → 取 `#text`，不把对象塞给 `z.string()`                                          |
| 去重键        | `guid` / Atom `id` → 缺失回退 `url`；顺序固定，Atom 不许静默退化成 url 去重                                                                    |
| 纯数字标题    | `parseTagValue:false` 已挡住 strnum；映射层不再做类型猜测                                                                                      |
| 发布时间      | RSS 取 `pubDate`；Atom 取 `published`，缺失取 `updated`；**禁止用抓取时刻兜底**（那会把旧条目伪装成今天，直接废掉「60 天收录闸门」）           |
| 时间缺失      | 单条两字段都缺 → 跳过该条（不入摘要、不参与 60 天过滤），该源 `skippedCount += 1`；该源**全部**条目都缺 → 判源失败（`ok:false`），不静默返回空 |
| 时间非法      | 字段存在但 `new Date` 得 Invalid Date → 与「时间缺失」同路径处理并计入 `skippedCount`，不许静默放行或乱序                                      |

> **「抓取时刻兜底」旧口径的复述面共 4 处，阶段 2 同批扫掉**（按 AGENTS.md「改规则语义必须扫复述文本」，只改一处等于留三句假话）：
>
> 1. `packages/shared/src/schemas.ts` 的 `FeedItemSchema` 注释；
> 2. `packages/server/src/feeds/store.ts` 的 `FeedItemRow.publishedAt` 注释；
> 3. `packages/server/src/db/migrations.ts` 的 `published_at` 列注释；
> 4. `packages/web/src/views/FeedsView.vue` 文件头注释仍写「三条不可退化的产品约束」（spec 已五条）。
>
> 阶段 1 无解析层，前三处时间注释尚未成为行为；阶段 2 写 `parse.ts` 时按本表实现并同批改注释。`feed_items.published_at` **保持 NOT NULL**——缺时间的条目是「不入库」，不是「写 null」，不改列约束、不引入可空。

**命名空间**：默认 `removeNSPrefix:false`，6 源实测均无前缀。若将来接入带 `atom:` 前缀的源，会得 0 条 → 按「0 条即抛错」响失败，不静默；届时单独开单决定是否开 `removeNSPrefix`。

### 5. 停止条件

阶段 2 复核时，若四条基线在**不改库**的前提下无法同时满足，或 `processEntities` 实际行为与类型定义不符，**停下来退回吐槽猫重新裁决，不降级跑完一期**。这不是中途换库，是批准条件不成立。

### 6. fixture 清单（阶段 2 单测入库）

| fixture                                                       | 期望                                                                                                  |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 正常 RSS 2.0 / Atom                                           | 条目数、字段、原链接正确                                                                              |
| 序言含 `<!DOCTYPE`                                            | 源失败，`error` 含 DOCTYPE                                                                            |
| 序言含小写 `<!doctype`                                        | 源失败（大小写不敏感）                                                                                |
| CDATA 内含 `<!DOCTYPE html>` 的合法 feed                      | **通过 = 源 `ok:true` + 条目数正确 + 该条 `summary` 含 CDATA 内文本**（被丢成空串不算通过）           |
| 注释内含 `<!DOCTYPE` 的合法 feed                              | **通过 = 源 `ok:true` + 条目数正确 + `summary` 为注释后的正文**（不得把注释文本当内容，也不得丢条目） |
| 注释里先放 `<![CDATA[`、**DOCTYPE 位于 `-->` 之后**的对抗样本 | **拒收**（DOCTYPE 已在注释结束后、属 TEXT 态，证明扫描器没被假 CDATA 骗过）                           |
| 根元素之后再出现 DOCTYPE 的畸形文档                           | 拒收                                                                                                  |
| 解压后 5MB+ body                                              | 源失败（body 上限）                                                                                   |
| `Content-Length` 远小于解压体积的 gzip 样本                   | 源失败（证明累计的是解压后字节，不是 `Content-Length`；identity 响应的 5MB 样本验不出这条）           |
| Atom 条目缺 `published` 但有 `updated`                        | 用 `updated` 作为 `publishedAt`                                                                       |
| Atom 条目两者都缺                                             | 跳过该条并计入 `skippedCount`；全缺则源失败                                                           |
| 发布时间字段存在但值非法（`not-a-date`）                      | 与缺失同路径：跳过并计入 `skippedCount`，不静默放行                                                   |
| 深嵌套 200 层                                                 | 按实测：抛错即通过；静默截断即不通过                                                                  |
| 5MB 密集 `&amp;` / `&#38;`                                    | 全量解析通过（限额按 §1 口径，**不由此 fixture 定值**）                                               |
| 0 条有内容                                                    | 抛错                                                                                                  |

## Gate Report（spec-gate v2，2026-12-05 用户裁决后重跑）

- **Gate A 需求对准**：✅ 用户九项裁决逐条落成可证伪断言——出口=页面（默认，推送/邮件未否决）；排序=HN 前置、其余按来源；摘要=本地 27b 且只吃搬运内容；节奏=启动完成后 60s 异步 + 每小时检查跨天；网络=逐源判定；历史=60 天视图（已入库不删）；榜单=不做；主题=AI；全量防漏。
- **Gate B 契约锁定**：✅ 边界（「不做」清单）、接口（含 `via` / `summaryStatus` / `heat` / `summary` 可空 / `disabledCount` 快照 / 日期列表 / 摘要补跑）、摘要持久化（`summary` 材料 vs `summary_zh` 产物、upsert 禁改项）、排序（顺序唯一、无合成分数）、验收（A1–A6）均已钉死。
- **Gate C 反向证明**：✅ 若 A1–A6 全绿，则「点标题回原文、热度前置、其余按来源、失败可见、历史可回看、摘要输入不越界」六条需求均被反证；**「摘要输出不编造」不在此列**——它只能靠 A3 人工抽检，不能由自动测试反证。
- **Gate Result**：✅ PASS（待审查者复核；复核通过后安全基线随之冻结）。

**历史**：第一版 Gate Report 的前提「需求是用户直接下达的，且形态唯一」在当日被用户推翻（「为什么没跟我对需求，就开始派活工作了」），已作废，原文与作废原因见提交 `f1016738`（`d190c894` 是自动提交收走的中间版，不是作废原文）；本版按用户裁决重跑，不继承旧结论。

## 验收（A1–A6）

- **A1** worktree 内测试全绿，命令：仓库根 `node node_modules/vitest/vitest.mjs run`（全量）或 `packages/server` 目录下 `node node_modules/vitest/vitest.mjs run`（只跑 server）。**不写 `pnpm test:server`**——worktree 里它的 `pnpm --filter` 入口会被 `node_modules` junction 拒。新增测试覆盖：
  - **抓取 / 解析**：RSS/Atom/CDATA/实体、0 条抛错、同日二次调用零网络请求（**非 `--force` 路径**）、单源 500 隔离、同 guid 去重。
  - **60 天两处适用面**：收录闸门（窗口外候选不入库；源 30 条窗口内 + 5 条窗口外 → 入库 20 条且全部窗口内；顺序为「先过滤、后倒序、再取 20」）；视图窗口（`days=60` 只列最近 60 个日期；`?date=` 查 100 天前已生成日期仍 `ready`，不因超窗被过滤）。
  - **`stale` 的 0 可区分**：窗口内 0 条 + 窗口外 N 条（N≥1）→ `stale:true`、`itemCount:0`、`ok:true`、`error:null`；窗口内 5 条全部已收录 → `stale:false`、`itemCount:0`、`ok:true`；feed 合法返回 0 条 → `stale:false`。digest 层三条单测断言字段值；`FeedsView` 组件测试断言两种渲染文案不同（「最近更新早于 60 天 · 今日无新增」vs「今日无新增」）。
  - **`disabledCount`**：配置含 1 个 `disabled` 源时顶层 `disabledCount:1`，且该源不出现在 `sources[]` 里；0 个时为 0。**按日快照**：生成时快照 `1`，随后把配置改成 `0` 再查历史日期，仍返回 `1`；`missing` 日期返回当前配置值。
  - **时间缺失 / 非法**：计入 `skippedCount` 且 `ok:true` 时 `error:null`。
  - **排序契约**：热度轨全部按 points 降序（**含第 11 名之后**，不许退到来源分组）；无热度条目全部在热度轨之后、按源配置顺序分组；无新鲜度 / 权重因子。
  - **HN 反查**：URL 归一化（追踪参数 / 尾斜杠 / fragment / `www.` / http↔https）；模糊命中 13 条不同 URL 时只取全等那条；多命中取 max points；无全等命中 → `heat:null`；超时 → `heat:null` 且不写 `heat_checked_at`。
  - **摘要输入边界**：请求体快照只含 `title` / `sourceDescription` / `sourceName` / `promptVersion`；提示词模板快照含「只依据给定材料」与 `[材料不足]`；空材料 → 零模型调用、`summaryStatus='empty'`；模型输出 `[材料不足]` → `empty`。
  - **摘要持久化（`FD-2` 方案 B）**：`pending` 条目经映射后 `FeedItemSchema` 通过（`summary:null`）；`ready` 但 `summary:null` 被 Zod 拒绝；模型返回空串 / 纯空白 → `failed`（不是 `ready`）；重抓同一 guid 后 `summary_zh` / `summary_status` 不变；`summary-retry` 选 `pending`/`failed` 时，**请求体的 `sourceDescription` 等于该行落库的 `summary` 材料（截断后）**——只断言「零 feed 请求」不够，一个只用标题拼提示词的实现也能做到零 feed 请求；`ready` / `empty` 不入队；连点两次（**首轮仍处于 `queued`/`in-flight` 时**）第二次 `queued:0`、模型调用次数不增。
  - **摘要异步**：模型超时 / 报错时条目仍入库、`summaryStatus='failed'`、汇总仍 `ready`；**「补摘要」只补 `pending` / `failed`；「重新拉取」不重写已生成摘要**（`ready` 保持原值）。
  - **历史日期摘要补跑**：对 3 天前的日期调 `POST /api/feeds/digest/:date/summary-retry`，只对 `pending`/`failed` 入队，`ready` 条目不重跑、不重抓 feed（断言零 feed 请求）；非法日期 400、无汇总日期 404。
  - **全源失败**：所有源 `ok:false` 时仍写 `feed_digests` 行，`GET /api/feeds/digest` 返回 `status:'ready'`、`items:[]`、`sources` 全 `ok:false`、`generatedAt` 非空；`missing` 只在没有该行时出现。
  - **调度 / 刷新入口**：跨天 tick 补第二天、失败日小时 tick 不重试（fake timers）；历史日期 `refresh` → 400、页面历史视图隐藏「重新拉取/重试此源」；CLI 全量 `--date` 非今天 → exit 1、`--summary-only --date` 历史日期仍允许（`feeds/cli-args.test.ts`）；同一目标连点（含整轮）→ 202 幂等、不同源并发 → 各自执行。
  - 「安全基线」§6 的 fixture 清单全部通过。
- **A2** 从 `packages/server` 目录跑 `node --import tsx src/feeds/cli.ts --force`，退出码 0，打印每源状态、通道（直连/镜像）与今日条数；随后探针实例 `CATSTUDY_PROBE_MODE=1` 起 server，`/api/feeds/digest` 返回同一批，≥3 源 `ok:true`，每条 `url` 以 `http` 开头，有 HN 记录的条目 `heat.points` 非空、**全部排在任何无热度条目之前**，且热度轨内 `points` 非升序即失败。
- **A3** 页面真机自证：入口可见；**标题即链接，页面可见文本无「原文」字样、无箭头**（`title` 悬浮提示里的「原文」不算——技术说明按约束 #5 只能放在那里，不能为了这条验收去删它）；技术说明只在 `title` 悬浮提示里（摘要模型名、排序信号来源）；热度轨在前、来源分组在后；`ok:true` 且 `skippedCount>0` 的源显示「N 条缺发布时间已跳过」；`stale:true` 的源显示「最近更新早于 60 天 · 今日无新增」，`stale:false` 且 `itemCount:0` 的源只显示「今日无新增」（两者文案必须不同）；摘要 `failed` / `empty` 的条目分别显示「无摘要」/「源未提供摘要」，**状态条的汇总不得把 `empty` 算进「失败」**（写成「N 条无摘要（X 失败 · Y 源未提供）」）；**状态条「已禁用 N」在 N>0 时显示且等于 `disabledCount`，N=0 时该格不渲染**；源失败有顶部横幅（含源名与原因）与单源重试；**拉取完成后出现页内通知「今日汇总已生成 · N 条」，不弹窗**；存在失败源时顶部常驻「N 个源未能直连，可能需要代理」，不自动重试；**全源失败时显示失败横幅而不是「今天还没生成」空态**；查看历史日期且存在 `pending`/`failed` 条目时显示「补摘要 N 条」（**当天同样显示该按钮**，当天与历史日期共用同一入口）；空态；**附截图路径**；并随机抽 3 条摘要逐句对照源描述（`feed_items.summary` 材料），记录是否有输入之外的事实（人工附证，不作自动反证）。
- **A4** 断网（或注入全失败 fetch）跑 A2 的同一条 CLI：接口仍 200 且 `status:'ready'`（不是 `missing`），`items:[]`，`sources` 全 `ok:false` 且 `error` 有文本；页面显示「N 个源未能直连，可能需要代理」，不自动重试。**证据形式**：以「向 dev 库注入全失败快照」+ `feeds/digest.test.ts` 的「全源失败仍写 `ready` 行」用例作为等价证据（断言同一组字段），**不把「必须真断网」写成唯一形式**；CLI 断网路径未实跑（证据形式见本节口径）。
- **A5** 探针启动日志出现 `feeds scheduler skipped (probe mode)`，且不发起抓取。
- **A6** 摘要失败隔离：停掉本地 Ollama（或注入摘要失败）后重跑，条目全部入库、`summaryStatus='failed'`、页面显示「无摘要」，`/api/feeds/digest` 仍 `status:'ready'`；恢复后点「补摘要」只补 `failed` 条目，不重写已有 `ready`。**「重新拉取」是另一个动作**（重跑抓取与装配），不在本验收里混用。

## 阶段划分

- **阶段 1（已落地于提交 `7ffeb6dd`）**：shared Zod schema；迁移两张表；源清单 + 配置校验；store；scheduler；路由 + 注册；`FeedsView` + App 入口；`.env.example`；本规格。
- **阶段 2（已实施：`c5452e37`；审查返工：`4028dc49`、`8881312`、`be5c7dbd`）**：`feeds/parse.ts`、`feeds/fetch.ts`（逐源探测 + 镜像 + 解压后 5MB 上限）、`feeds/heat.ts`（HN Algolia 反查 + `normalizeUrlForMatch`）、`feeds/summary.ts`（本地 27b 异步 worker + 按 `digest_date` 补跑 + `queued`/`in-flight` 幂等集合）、`feeds/summary-prompt.ts`（模板常量）、`feeds/digest.ts`（60 天闸门 + `stale` 判定 + 20 条截取 + 排序 + 热度落库 + 全源失败也写 `ready` 行 + `disabled_count` 快照）、`feeds/cli.ts` + `feeds:fetch`、日期列表接口、摘要补跑接口（`POST /api/feeds/digest/:date/summary-retry`）；迁移 `FD-2` 给 `feed_items` 加 `heat_points` / `heat_comments` / `heat_checked_at`（均可空）、`summary_status`（NOT NULL DEFAULT `'pending'`，CHECK 四态）与 `summary_zh`（可空），给 `feed_digests` 加 `disabled_count`（NOT NULL DEFAULT 0）；`store.ts` 的 upsert 只刷新源字段、插入时定向 `pending`/`empty`，摘要 worker 只更新 `summary_zh` / `summary_status`；schema 补 `skippedCount` / `stale` / `disabledCount` / `via` / `summaryStatus` / `heat`，`summary` 改可空并加「ready 非空」refine；页面改热度前置 + 来源分组 + `stale` 源行 + 补摘要按钮 + tooltip；上述模块单测。
- **阶段 2 完成后**：按 A1–A6 验收，发起审查；合并收口由店长执行，实施者不自行合并、不 push。

**阶段 1 的已知未完成项**：`scheduler.ts` 的默认 runner 显式抛错，不是静默空转；错误文案里的「待 fast-xml-parser 依赖审批」已过时（依赖已批），阶段 2 接线时同批改文案，不为改这一句单独提交。

## 决策留痕

- **`status:'missing'` 用 `generatedAt:null`**：见上「实施期补充」。
- **`disabled` 源不进 `sources[]`**：它没参与抓取，给 `ok:false` 会被失败横幅当成故障、给 `ok:true` 又是假话。配置里保留它，抓取面 `enabledFeedSources()` 过滤。页面若要显示这个数，读顶层 `disabledCount`——不从 `sources[]` 反推（反推不出来），也不把它算进「失败 N」。
- **`stale` 单独一个字段，不复用 `itemCount`**：`itemCount:0` 的主要两种原因（该源 feed 全在窗口外 / 窗口内全已收录）共用一个 0 就解释不了「为什么今天没内容」；写进 `error` 又与「`ok:true` 时 `error` 恒为 null」冲突。故用 `stale:boolean` 单列，页面文案分两档（合法空 feed 归 `stale:false`，只显示「今日无新增」）。
- **历史日期的失败摘要必须能补**：`POST /api/feeds/digest/:date/summary-retry` 只补 `pending`/`failed`、不重抓源、不重写 `ready`。否则「失败可见」只在当天成立，历史日期上等于永久留痕无修复路径。
- **摘要持久化走方案 B（`summary` 存材料、`summary_zh` 存产物）**：只 `ADD COLUMN`，不重建 `FD-1` 已提交的 `feed_items` 表（改列约束要整表重建，会把迁移风险叠进来）；老数据默认 `pending` + `summary_zh NULL`，语义正好正确。代价是列名与 API 字段同名不同义，已在接口契约段标死「API 读 `summary_zh`」。
- **`disabledCount` 按日快照**：写进 `feed_digests.disabled_count`，`ready` 读快照、`missing` 读当前配置。否则配置一变，历史日期的顶层计数与当日 `sources[]` 快照会互相矛盾。
- **全源失败仍写 `ready` 行**：`missing` 只表示「从未尝试/尚未生成」。全失败写 `ready` + `items:[]` + `sources` 全 `ok:false`，页面才能把「抓过但全挂了」和「今天没抓」分开；全失败后当天不自动重试，交给用户手动重拉。
- **时间列一律 ISO 毫秒 TEXT、不挂 DEFAULT**：沿用库内既有口径（记录时间归写入层生成，漏传撞 NOT NULL 当场报错），不在新表上开秒级 DEFAULT 的口子。
- **`feed_items.digest_date` 不随 upsert 更新**：它是「首次收录日」，更新它等于让旧条目重新出现在今天的汇总里，去重语义直接失效。
- **调度器 runner 由参数注入**：阶段 1 用显式抛错的占位；阶段 2 传真实入口。避免为了可编译先造一个「什么都不做」的假实现。
- **跳过条数用独立字段 `skippedCount`，不复用 `error`**：`error` 的语义是「源失败原因」，页面只对 `!ok` 的源渲染它；若把「N 条缺发布时间」塞进 `ok:true` 的 `error`，这条提示在 UI 上没有任何出口。落点：源状态条上的琥珀色标记。
- **热度排序只用 HN points**：GitHub stars / HF likes 是仓库与模型的人气，不是单条内容的热度；混进来会把「老牌仓库发个补丁」顶到「真正被讨论的新闻」前面，且三种量纲归一化只能拍换算率，等于把主观判断藏进数字。故**一期不采集、不展示 stars / likes（HN-only）**；要加展示面另开票。
- **不用新鲜度加权**：同一汇总日的条目都是当天抓取，发布时间只用于组内排序，不参与加权；用户原话「理论上都是当天的文章，为什么还会有新鲜度区别」。
- **摘要默认本地 27b 且异步**：用户选择质量优先，且不第一时间需要；摘要失败不阻塞入库，页面显示「无摘要」，比「模型编一段」更诚实。
- **60 天是视图窗口 + 收录闸门，不是删除线**：视图窗口按 `digest_date` 只列最近 60 个日期，`?date=` 仍可查更早；收录闸门按 `publishedAt` 挡掉从未收录的过期候选。**已入库数据永不删除**（60 天约 7200 条、120 条/天 × 60，十几 MB），删早了不可逆。
- **HN 反查必须全等过滤**：Algolia 的 `query` 是模糊检索，同一 URL 前缀实测能命中 13 条不同文章；取首条等于把别人的 2279 分算给本条。归一化 + `hit.url` 全等 + 多命中取 max，三者缺一不可。
- **热度装配时落库、顺序冻结**：`feed_items` 存 `heat_points` / `heat_comments` / `heat_checked_at`，接口只读。否则每次打开页面都重新发请求，既撞限流，顺序也会随查询结果漂移。
- **热度轨不设「前 10」截止线**：1 头条 + 2 次条 + 6 卡片 = 9 个位置，第 10 名无处安放；而第 11 名之后的有热度条目若退回来源组，会出现「500 分的排在无热度条目后面」，与用户裁决直接冲突。改为：有热度的一条轨全排，版式只决定前 3 的展示尺寸。
- **摘要可证伪的边界**：请求体快照、模板入库、空材料短路三条自动测；「输出有没有编造」只能人工抽检 3 条，不写成自动反证（旧版 Gate C 的过强断言已改）。
- **技术细节只进 hover**：摘要模型名、排序信号来源写在 `title` 里，正文只留信息内容；用户原话「这些最多作为一个可以鼠标悬浮的提示，甚至一点不重要」。

## 相关文件

- 契约：`packages/shared/src/schemas.ts`（`FeedItemSchema` / `FeedSourceStatusSchema` / `FeedDigestSchema`）
- 迁移：`packages/server/src/db/migrations.ts`（`ticket: 'FD-1'` 三条；阶段 2 加 `ticket: 'FD-2'`：热度三列 + `summary_status` / `summary_zh` + `feed_digests.disabled_count`）
- 源：`packages/server/src/feeds/sources.json` + `sources.ts`
- 读写：`packages/server/src/feeds/store.ts`
- 调度：`packages/server/src/feeds/scheduler.ts`
- 抓取 / 解析 / 热度 / 摘要（阶段 2）：`packages/server/src/feeds/fetch.ts`、`parse.ts`、`heat.ts`、`summary.ts`、`summary-prompt.ts`
- 路由：`packages/server/src/routes/feeds.ts`（注册于 `packages/server/src/index.ts`）
- 页面：`packages/web/src/views/FeedsView.vue`（入口在 `packages/web/src/App.vue`）
- 环境变量：`.env.example` 的「前沿每日汇总」段
- 决策：`docs/adr/0017-feed-digest-ranking-and-summary.md`
