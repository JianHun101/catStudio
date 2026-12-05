---
status: active
---

# 前沿每日汇总（feed digest）· 规格

**来源**：店长 2026-12-05 派活单。**当前状态（2026-12-05 修订）**：形态待用户裁决——用户当日质疑「为什么没跟我对需求，就开始派活工作了」，派活单里的形态、源范围、汇总口径均属店长单方推定，未经用户确认。已落地的阶段 1 代码保留在分支 `session/957c00d9-ds猫` 的提交 `7ffeb6dd`，**不合并、不推远端**；安全基线（见「安全基线」节）随形态定稿后冻结。本文件在形态裁决前不得作为新实施依据，也不得据此宣称需求已对准。

## 目标

一个**完整的垂直切片**：源清单 → 抓取解析 → 每日一次汇总 → 带**原链接**的「前沿」页。

三条不可退化的产品约束：

1. **每条都能点回原文核对**——页面保留原始链接，判断权留给用户。
2. **摘要只取源数据自带的 description/summary**，去 HTML 标签、解码实体、截 200 字；**禁止用 LLM 生成或翻译**。
3. **源失败不静默**——单源失败不影响其他源，失败原因进 `sources[].error` 并在页面顶部显示；全失败也不静默。

## 形态（待用户裁决，实施不得据此推定）

| 项     | 决定                                                                                               |
| ------ | -------------------------------------------------------------------------------------------------- |
| 触发   | server 启动补跑一次 + 每小时 tick（当天已生成则跳过）+ 手动 CLI 作为后备                           |
| 存储   | SQLite 两张表：`feed_items`（条目）、`feed_digests`（每日汇总 + 每源成败快照）                     |
| 去重   | 同源按 `guid`（Atom 等价字段 `<id>`）→ 缺失回退 `url` 唯一；已收录的条目不再出现在后续日期的汇总里 |
| 上限   | 每源每日最多 20 条；发布时间早于 30 天的丢弃                                                       |
| 源失败 | 单源失败不影响其他源，失败原因进 `sources[].error` 并在页面顶部显示；**全失败也不静默**            |
| 摘要   | 取源数据里的 description/summary，去 HTML 标签、解码实体、截 200 字；不调 LLM                      |
| 时区   | 汇总日期 = server 进程本地时区日期                                                                 |

> 下表是店长当时的单方选择，**不是用户裁决**。出口形态、源范围、汇总口径、主题范围、节奏五项待用户确认（见「待用户确认」节）；用户裁决与此表冲突时，以用户裁决为准，本表作废重写。

## 接口契约（`packages/shared/src/schemas.ts` 的 Zod 是单一事实源）

```jsonc
GET /api/feeds/digest?date=2026-12-05        // 省略=今天；格式非法 → 400
200 {
  "date": "2026-12-05",
  "status": "ready",                          // ready | missing（未生成=missing，不返回 404）
  "generatedAt": "2026-12-05T02:00:00.000Z",
  "sources": [{ "id": "arxiv-cl", "name": "arXiv cs.CL", "ok": true, "itemCount": 12, "error": null }],
  "items": [{ "id": 1, "sourceId": "arxiv-cl", "sourceName": "arXiv cs.CL",
              "title": "…", "url": "https://arxiv.org/abs/…", "summary": "…",
              "publishedAt": "2026-12-04T00:00:00.000Z" }]
}
```

**实施期补充（不改契约主体，只补未画出的那一态）**：`status:'missing'` 时 `generatedAt` 为
`null`、`sources` / `items` 为空数组。理由：未生成没有「生成时刻」可给，写空串或伪造时间
都会让前端把「没生成」读成「生成过但为空」。Zod 的 `generatedAt` 因此是 `string | null`。

**日期校验比「形状」严一档**：除 `YYYY-MM-DD` 外还拒不存在的日历日（`2026-02-30`、
`2026-13-01`）。`new Date` 会把它们静默进位成另一天，只按形状放行就会用「3 月 2 日」的
数据回答「2 月 30 日」的查询。400 的判据在 `feeds/date.ts::isValidDigestDate`。

## 不做（一期边界）

- 源管理 UI、用 DB 存储源
- HTML 页面抓取（LMArena 这类纯榜单页一期不接，需单独开一单）
- LLM 摘要或翻译
- 全文抓取
- 注入飞轮 prompt
- MCP 工具
- 推送（出口形态待用户裁决；若用户选推送，本节改为「不做 LLM 撰写摘要」，投递本身移出「不做」）
- 除解析库（`fast-xml-parser`）外的新依赖

## 待用户确认（阻塞：形态裁决）

用户 2026-12-05 质疑「未对需求即派活」，以下六项必须由用户裁决。**裁决前：阶段 2 不接线、不碰 `package.json`、阶段 1 代码不合并不推远端。**

1. **出口形态**：平台页面（当前阶段 1 实现）/ 每天推送一条进会话 / 邮件或落文件？
2. **源范围**：只 RSS/Atom 够不够？LMArena、Artificial Analysis 这类榜单页要不要？（要则单开 HTML 抓取单：另一条供应链、无 schema、有反爬，不并入本期）
3. **汇总内容**：只搬标题、来源、时间、原链接；还是允许模型做摘要与中文翻译？
4. **主题范围**：只做 AI 前沿一个固定主题，还是任意主题可配？
5. **节奏**：每小时 tick 补跑 + 同日已生成即跳过，够不够？还是要固定时点一次？
6. **若选推送**：汇总文本必须由代码从 DB 字段装配，不得由 LLM 撰写——否则「禁止 LLM 摘要」会在投递层失效。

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

`openai-news` 单次返回 1446 条，靠阶段 2 的「每源每日最多 20 条 + 30 天外丢弃」收敛；
本阶段不抓取，故不触发。

## 安全基线（实施口径已定，冻结随形态定稿）

> **冻结状态**：本节选项、fixture 与停止条件已按 2026-12-05 两轮审查意见修订，但**尚未冻结**——冻结需在用户裁决形态后由审查者确认。此前任何「已冻结」的引用都是错的；阶段 2 不得以本节「已定」为由启动。

选型 `fast-xml-parser@^5.12.1`：6 个运行时依赖（strnum / is-unsafe / xml-naming / fast-xml-builder / @nodable/entities / path-expression-matcher），解压约 1.3 MB，5.12.1 走 OIDC provenance 发布。**不写「零依赖、体积小」**——那是旧记忆，实测不成立。批准边界与 CVE 往来见本会话审查消息；选项事实核对自 `https://unpkg.com/fast-xml-parser@5.12.1/lib/fxp.d.cts` 与同版本 `package.json`（2026-12-05）。本节只记「怎么落」。

### 1. 解析选项（冻结）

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

| 项            | 规则                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RSS `<link>`  | `isArray` 已把 channel / item 的 `link` 都变数组 → 取 `link[0]`                                                                                                 |
| Atom `<link>` | 从 `link[]` 取 `rel === 'alternate'`；**缺 `rel` 时默认即 alternate**，按 alternate 处理                                                                        |
| RSS `<guid>`  | 带属性时解析成 `{ '@_isPermaLink': 'false', '#text': 'abc' }` → 取 `#text`，不把对象塞给 `z.string()`                                                           |
| 去重键        | `guid` / Atom `id` → 缺失回退 `url`；顺序固定，Atom 不许静默退化成 url 去重                                                                                     |
| 纯数字标题    | `parseTagValue:false` 已挡住 strnum；映射层不再做类型猜测                                                                                                       |
| 发布时间      | RSS 取 `pubDate`；Atom 取 `published`，缺失取 `updated`；**禁止用抓取时刻兜底**（那会把旧条目伪装成今天，直接废掉「30 天外丢弃」）                              |
| 时间缺失      | 单条两字段都缺 → 跳过该条（不入摘要、不参与 30 天过滤），并入该源 `error` 的「N 条缺发布时间」提示；该源**全部**条目都缺 → 判源失败（`ok:false`），不静默返回空 |

> `packages/shared/src/schemas.ts` 的 `FeedItemSchema` 注释现写「源没有发布时间时用抓取时刻兜底」，与本表冲突。阶段 1 无解析层，该注释尚未成为行为；**阶段 2 写 `parse.ts` 时按本表实现，并同批改掉该注释**，不改契约字段类型。

**命名空间**：默认 `removeNSPrefix:false`，6 源实测均无前缀。若将来接入带 `atom:` 前缀的源，会得 0 条 → 按「0 条即抛错」响失败，不静默；届时单独开单决定是否开 `removeNSPrefix`。

### 5. 停止条件

阶段 2 复核时，若四条基线在**不改库**的前提下无法同时满足，或 `processEntities` 实际行为与类型定义不符，**停下来退回吐槽猫重新裁决，不降级跑完一期**。这不是中途换库，是批准条件不成立。

### 6. fixture 清单（阶段 2 单测入库）

| fixture                                                       | 期望                                                                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 正常 RSS 2.0 / Atom                                           | 条目数、字段、原链接正确                                                                    |
| 序言含 `<!DOCTYPE`                                            | 源失败，`error` 含 DOCTYPE                                                                  |
| 序言含小写 `<!doctype`                                        | 源失败（大小写不敏感）                                                                      |
| CDATA 内含 `<!DOCTYPE html>` 的合法 feed                      | **通过**                                                                                    |
| 注释内含 `<!DOCTYPE` 的合法 feed                              | **通过**                                                                                    |
| 注释里先放 `<![CDATA[`、**DOCTYPE 位于 `-->` 之后**的对抗样本 | **拒收**（DOCTYPE 已在注释结束后、属 TEXT 态，证明扫描器没被假 CDATA 骗过）                 |
| 根元素之后再出现 DOCTYPE 的畸形文档                           | 拒收                                                                                        |
| 解压后 5MB+ body                                              | 源失败（body 上限）                                                                         |
| `Content-Length` 远小于解压体积的 gzip 样本                   | 源失败（证明累计的是解压后字节，不是 `Content-Length`；identity 响应的 5MB 样本验不出这条） |
| Atom 条目缺 `published` 但有 `updated`                        | 用 `updated` 作为 `publishedAt`                                                             |
| Atom 条目两者都缺                                             | 跳过该条并在源 `error` 留 N 条提示；全缺则源失败                                            |
| 深嵌套 200 层                                                 | 按实测：抛错即通过；静默截断即不通过                                                        |
| 5MB 密集 `&amp;` / `&#38;`                                    | 全量解析通过（定 `maxEntityCount`）                                                         |
| 0 条有内容                                                    | 抛错                                                                                        |

## Gate Report（spec-gate，实施前检查）——⚠️ 已作废

> **作废原因**：本节写于 2026-12-05 派活前，其前提「需求是用户直接下达的，且形态唯一」在当日被用户当场推翻（用户质疑「为什么没跟我对需求，就开始派活工作了」）。原文保留供追溯，**不得作为任何后续实施的通过依据**；形态裁决后需按新需求重跑 spec-gate。

> ~~- **Gate A 需求对准**：✅ 每条都可被证伪——A1 用单测（单源失败、去重、同日重复不重复抓取）、A2 用真实 CLI 跑出 ≥3 个源 ok、A3 用真机截图、A4 断网看接口是否仍 200 且 `error` 可见、A5 探针模式看日志是否跳过。~~
>
> ~~- **Gate B 契约锁定**：✅ 边界（上表 + 不做清单）、契约（上面的 JSON 逐字段）、验收（A1–A5）均已钉死。~~
>
> ~~- **Gate C 反向证明**：✅ 若 A1–A5 全绿，则「每天一次、带原链接、失败可见、不伪造摘要」四条需求均被反证；无遗漏需求。~~
>
> ~~- **Gate Result**：✅ PASS → 进实施（跳过 grilling：需求是用户直接下达的，且形态唯一，无需压测；本 Gate Report 即留痕）。~~

**Gate Result（现行）**：⚠️ 作废（未对需求即派活）。

## 验收（A1–A5）

- **A1** `pnpm test:server` 全绿；新增测试覆盖：RSS/Atom/CDATA/实体、0 条抛错、同日二次调用零网络请求、单源 500 隔离、同 guid 去重、30 天外丢弃；**「安全基线」§6 的 fixture 清单全部通过**（含 DOCTYPE 拒收、CDATA/注释内 DOCTYPE 放行、假 CDATA 对抗、5MB body 上限、深嵌套 200 层、密集实体引用全量通过）。
- **A2** worktree 内 `pnpm --filter @cat-study/server feeds:fetch` 退出码 0，打印每源状态与今日条数；随后探针实例 `CATSTUDY_PROBE_MODE=1` 起 server，`/api/feeds/digest` 返回同一批，≥3 源 `ok:true`，每条 `url` 以 `http` 开头。
- **A3**（仅用户选「平台页面」时适用；若选推送/邮件，换投递层验收，本节重写）页面真机自证：入口可见、列表可读、点标题新标签打开原链接、源失败横幅、空态；**附截图路径**。
- **A4** 断网（或注入全失败 fetch）跑 `feeds:fetch --force`：接口仍 200，`sources` 全 `ok:false` 且 `error` 有文本。
- **A5** 探针启动日志出现 `feeds scheduler skipped (probe mode)`，且不发起抓取。

## 阶段划分

- **阶段 1（不碰依赖，已落地于提交 `7ffeb6dd`，当前不合并不推远端）**：shared Zod schema；迁移两张表；源清单 + 配置校验；store；scheduler；路由 + 注册；`FeedsView` + App 入口；`.env.example`；本 spec + `tickets.md`。
- **阶段 2（依赖已批，但阻塞于形态裁决；形态定稿且安全基线冻结后启动）**：`feeds/parse.ts`（RSS 2.0/Atom 自动判别、实体 + CDATA、0 条有内容即抛错）、`feeds/fetch.ts`（10s 超时、逐源隔离）、`feeds/digest.ts`（装配 + 落库）、`feeds/cli.ts` + `package.json` 的 `feeds:fetch`、上述模块单测；再把 scheduler 的默认 runner 换成 `digest.ts` 入口。

**阶段 1 的已知未完成项**：`scheduler.ts` 的默认 runner 显式抛错（「阶段 2 待依赖审批」），
不是静默空转。这样在阶段 1 实例上，10s 后的首跑会在日志里明确说明「抓取层还没接线」；
阶段 2 接线后该错误消失。

## 决策留痕

- **`status:'missing'` 用 `generatedAt:null`**：见上「实施期补充」。
- **`disabled` 源不进 `sources[]`**：它没参与抓取，给 `ok:false` 会被失败横幅当成故障、给
  `ok:true` 又是假话。配置里保留它，抓取面 `enabledFeedSources()` 过滤。
- **时间列一律 ISO 毫秒 TEXT、不挂 DEFAULT**：沿用库内既有口径（记录时间归写入层生成，
  漏传撞 NOT NULL 当场报错），不在新表上开秒级 DEFAULT 的口子。
- **`feed_items.digest_date` 不随 upsert 更新**：它是「首次收录日」，更新它等于让旧条目
  重新出现在今天的汇总里，去重语义直接失效。
- **调度器 runner 由参数注入**：阶段 1 用显式抛错的占位；阶段 2 传真实入口。避免为了
  可编译先造一个「什么都不做」的假实现。

## 相关文件

- 契约：`packages/shared/src/schemas.ts`（`FeedItemSchema` / `FeedSourceStatusSchema` / `FeedDigestSchema`）
- 迁移：`packages/server/src/db/migrations.ts`（`ticket: 'FD-1'` 三条）
- 源：`packages/server/src/feeds/sources.json` + `sources.ts`
- 读写：`packages/server/src/feeds/store.ts`
- 调度：`packages/server/src/feeds/scheduler.ts`
- 路由：`packages/server/src/routes/feeds.ts`（注册于 `packages/server/src/index.ts`）
- 页面：`packages/web/src/views/FeedsView.vue`（入口在 `packages/web/src/App.vue`）
- 环境变量：`.env.example` 的「前沿每日汇总」段
