---
status: active
---

# 前沿每日汇总（feed digest）· 规格

**来源**：店长 2026-12-05 派活单。**当前状态（2026-12-05 修订）**：形态待用户裁决——用户当日质疑「为什么没跟我对需求，就开始派活工作了」，派活单里的形态、源范围、汇总口径均属店长单方推定，未经用户确认。已落地的阶段 1 代码保留在分支 `session/957c00d9-ds猫` 的提交 `7ffeb6dd`，**不合并、不推远端**；安全基线（见「安全基线」节）随形态定稿后冻结。本文件在形态裁决前不得作为新实施依据，也不得据此宣称需求已对准。

## 目标

一个**完整的垂直切片**：源清单 → 抓取解析 → 每日一次汇总 → 带**原链接**的「前沿」页。**出口形态待用户裁决**：若用户选推送、邮件或落文件，末段「前沿页」替换为对应投递面，前四段不变。

四条不可退化的产品约束（与出口形态无关）：

1. **每条都能点回原文核对**——页面保留原始链接，判断权留给用户。
2. **摘要只取源数据自带的 description/summary**，去 HTML 标签、解码实体、截 200 字；**禁止用 LLM 生成或翻译**。
3. **源失败不静默**——单源失败不影响其他源，失败原因进 `sources[].error` 并由输出层显示（页面形态下为顶部横幅）；全失败也不静默。
4. **被跳过的条目也不静默**——缺发布时间（或日期解析失败）而跳过的条数进 `sources[].skippedCount`，输出层必须显示（页面形态下为源行标注 / 页脚）；不能只写进 `error` 然后被“只渲染失败源”的 UI 吞掉。

## 形态（待用户裁决，实施不得据此推定）

| 项     | 决定                                                                                                                               |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 触发   | server 启动补跑一次 + 每小时 tick（当天已生成则跳过）+ 手动 CLI 作为后备                                                           |
| 存储   | SQLite 两张表：`feed_items`（条目）、`feed_digests`（每日汇总 + 每源成败快照）                                                     |
| 去重   | 同源按 `guid`（Atom 等价字段 `<id>`）→ 缺失回退 `url` 唯一；已收录的条目不再出现在后续日期的汇总里                                 |
| 上限   | 每源每日最多 20 条；发布时间早于 30 天的丢弃                                                                                       |
| 源失败 | 单源失败不影响其他源，失败原因进 `sources[].error` 并由输出层显示（页面形态下为顶部横幅）；**全失败也不静默**                      |
| 跳过   | 缺发布时间 / 日期非法的条目跳过并计入 `sources[].skippedCount`，由输出层单独显示（页面形态下为源行标注 / 页脚）；不与 `error` 混用 |
| 摘要   | 取源数据里的 description/summary，去 HTML 标签、解码实体、截 200 字；不调 LLM                                                      |
| 时区   | 汇总日期 = server 进程本地时区日期                                                                                                 |

> 上表是店长当时的单方选择，**不是用户裁决**。出口形态、源范围、汇总口径、主题范围、节奏五项待用户确认（见「待用户确认」节）；用户裁决与此表冲突时，以用户裁决为准，本表作废重写。

## 接口契约（`packages/shared/src/schemas.ts` 的 Zod 是单一事实源）

```jsonc
GET /api/feeds/digest?date=2026-12-05        // 省略=今天；格式非法 → 400
200 {
  "date": "2026-12-05",
  "status": "ready",                          // ready | missing（未生成=missing，不返回 404）
  "generatedAt": "2026-12-05T02:00:00.000Z",
  "sources": [{ "id": "arxiv-cl", "name": "arXiv cs.CL", "ok": true, "itemCount": 12,
                "skippedCount": 0, "error": null }],
  "items": [{ "id": 1, "sourceId": "arxiv-cl", "sourceName": "arXiv cs.CL",
              "title": "…", "url": "https://arxiv.org/abs/…", "summary": "…",
              "publishedAt": "2026-12-04T00:00:00.000Z" }]
}
```

**`skippedCount` 的语义**：只计「因缺发布时间或日期解析失败而跳过」的条数；`error` 只承载失败原因（`ok:false` 时非空），`ok:true` 时 `error` 恒为 `null`。两者不许混用——`error` 同时承载降级提示时，只筛 `!ok` 的页面会把提示整段吞掉。`skippedCount` 缺省为 0，老数据/老测试按 0 处理。

**契约落地状态（别把本节当已实现）**：上面这段是店长在 `f1016738` 之后对**契约的修订**，`packages/shared/src/schemas.ts` 的 `FeedSourceStatusSchema` 目前**还没有** `skippedCount`，`FeedsView.vue` 也还没渲染它。形态裁决前代码冻结，故本轮只改 spec，不动代码；下一笔正当提交同批改 shared schema（`skippedCount: z.number().int().nonnegative().default(0)`）、`store`/路由装配与页面。审查者若要验「契约已落地」，看这一段就是未落地。

**实施期补充（不改契约主体，只补未画出的那一态）**：`status:'missing'` 时 `generatedAt` 为
`null`、`sources` / `items` 为空数组。理由：未生成没有「生成时刻」可给，写空串或伪造时间
都会让前端把「没生成」读成「生成过但为空」。Zod 的 `generatedAt` 因此是 `string | null`。
**此条已定，不再作为待裁项**（tickets 的 OQ2 已按本段关闭）；若要改成「缺省不返回」，需重开这一条。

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
- 除解析库（`fast-xml-parser`）外的新依赖

**待定（随出口形态）**：推送 / 邮件 / 落文件投递本身——用户未选之前，既不列为「不做」，也不列为一期必做。若选推送 / 邮件 / 落文件，只允许代码从 DB 字段装配文本，不得由 LLM 撰写（见「待用户确认」第 6 项）。

## 待用户确认（阻塞：形态裁决）

用户 2026-12-05 质疑「未对需求即派活」，以下六项必须由用户裁决。**裁决前：阶段 2 不接线、不碰 `package.json`、阶段 1 代码不合并不推远端。**

1. **出口形态**：平台页面（当前阶段 1 实现）/ 每天推送一条进会话 / 邮件或落文件？
2. **源范围**：只 RSS/Atom 够不够？LMArena、Artificial Analysis 这类榜单页要不要？（要则单开 HTML 抓取单：另一条供应链、无 schema、有反爬，不并入本期）
3. **汇总内容**：只搬标题、来源、时间、原链接；还是允许模型做摘要与中文翻译？
4. **主题范围**：只做 AI 前沿一个固定主题，还是任意主题可配？
5. **节奏**：每小时 tick 补跑 + 同日已生成即跳过，够不够？还是要固定时点一次？
6. **若选推送 / 邮件 / 落文件**：汇总文本必须由代码从 DB 字段装配，不得由 LLM 撰写——否则「禁止 LLM 摘要」会在投递层失效。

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

选型 `fast-xml-parser@^5.12.1`：6 个运行时依赖（strnum / is-unsafe / xml-naming / fast-xml-builder / @nodable/entities / path-expression-matcher），解压约 1.3 MB，5.12.1 走 OIDC provenance 发布。**不写「零依赖、体积小」**——那是旧记忆，实测不成立。

**为什么把 DOCTYPE 当硬拒收（不依赖「升到最新版」）**：近一年同族 CWE-776 实体膨胀 DoS 有三条，其中两条是同一套限额机制被绕过——升版本只能挡已知样本，不能替代调用侧的拒收。落进文档避免会话压缩后失去依据：

| CVE            | 影响版本             | 修复版本 |
| -------------- | -------------------- | -------- |
| CVE-2026-26278 | 4.1.3 – 5.3.5        | 5.3.6    |
| CVE-2026-33036 | 4.0.0-beta.3 – 5.5.5 | 5.5.6    |
| CVE-2026-73569 | 5.9.3 – 5.10.0       | 5.10.1   |

选项事实核对自 `https://unpkg.com/fast-xml-parser@5.12.1/lib/fxp.d.cts` 与同版本 `package.json`（2026-12-05）。本节只记「怎么落」。

### 1. 解析选项（随形态定稿冻结；此前不得称「已冻结」）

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
| 发布时间      | RSS 取 `pubDate`；Atom 取 `published`，缺失取 `updated`；**禁止用抓取时刻兜底**（那会把旧条目伪装成今天，直接废掉「30 天外丢弃」）             |
| 时间缺失      | 单条两字段都缺 → 跳过该条（不入摘要、不参与 30 天过滤），该源 `skippedCount += 1`；该源**全部**条目都缺 → 判源失败（`ok:false`），不静默返回空 |
| 时间非法      | 字段存在但 `new Date` 得 Invalid Date → 与「时间缺失」同路径处理并计入 `skippedCount`，不许静默放行或乱序                                      |

> **「抓取时刻兜底」旧口径的复述面共 4 处，阶段 2 同批扫掉**（按 AGENTS.md「改规则语义必须扫复述文本」，只改一处等于留三句假话）：
>
> 1. `packages/shared/src/schemas.ts` 的 `FeedItemSchema` 注释；
> 2. `packages/server/src/feeds/store.ts` 的 `FeedItemRow.publishedAt` 注释；
> 3. `packages/server/src/db/migrations.ts` 的 `published_at` 列注释；
> 4. `packages/web/src/views/FeedsView.vue` 文件头注释仍写「三条不可退化的产品约束」（spec 已四条）。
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

- **A1** worktree 内测试全绿，命令必须是能直接跑的那条：仓库根 `node node_modules/vitest/vitest.mjs run`（全量，190 files / 4363 tests），或 `packages/server` 目录下 `node node_modules/vitest/vitest.mjs run`（只跑 server）。**不写 `pnpm test:server`**——worktree 里它的 `pnpm --filter` 入口会被 `node_modules` junction 拒（tickets「验收证据」已记这条实测）。新增测试覆盖：RSS/Atom/CDATA/实体、0 条抛错、同日二次调用零网络请求、单源 500 隔离、同 guid 去重、30 天外丢弃、**缺时间/非法时间计入 `skippedCount` 且 `ok:true` 时 `error:null`**；**「安全基线」§6 的 fixture 清单全部通过**（含 DOCTYPE 拒收、CDATA/注释内 DOCTYPE 放行、假 CDATA 对抗、5MB body 上限、深嵌套 200 层、密集实体引用全量通过）。
- **A2** 从 `packages/server` 目录跑 `node --import tsx src/feeds/cli.ts --force`（`tsx` 已在 server devDependencies；同 A1，worktree 里 `pnpm --filter` 入口不可用，`feeds:fetch` script 只在主仓库用），退出码 0，打印每源状态与今日条数（**与出口形态无关**）；随后探针实例 `CATSTUDY_PROBE_MODE=1` 起 server，`/api/feeds/digest` 返回同一批，≥3 源 `ok:true`，每条 `url` 以 `http` 开头（**这半句仅用户选「平台页面」时适用；若选推送 / 邮件 / 落文件，按投递层改写为「投递文本含同一批条目且逐条带原链接」**）。
- **A3**（仅用户选「平台页面」时适用；若选推送 / 邮件 / 落文件，换投递层验收，本节重写）页面真机自证：入口可见、列表可读、点标题新标签打开原链接、源失败横幅、**`ok:true` 且 `skippedCount>0` 的源显示「N 条缺发布时间已跳过」（不能只渲染失败源把它吞掉）**、空态；**附截图路径**。
- **A4** 断网（或注入全失败 fetch）跑 A2 的同一条 CLI（`packages/server` 目录下 `node --import tsx src/feeds/cli.ts --force`）：接口仍 200，`sources` 全 `ok:false` 且 `error` 有文本（**「接口仍 200」半句仅平台页面 / 保留 HTTP 接口时适用；推送 / 邮件 / 落文件形态下改为「投递层仍产出全失败报告，不静默跳过」**）。
- **A5** 探针启动日志出现 `feeds scheduler skipped (probe mode)`，且不发起抓取。

## 阶段划分

- **阶段 1（不碰依赖，已落地于提交 `7ffeb6dd`，当前不合并不推远端）**：shared Zod schema；迁移两张表；源清单 + 配置校验；store；scheduler；路由 + 注册；`FeedsView` + App 入口；`.env.example`；本 spec + `tickets.md`。
- **阶段 2（依赖已批，但阻塞于形态裁决；形态定稿且安全基线冻结后启动）**：`feeds/parse.ts`（RSS 2.0/Atom 自动判别、实体 + CDATA、0 条有内容即抛错）、`feeds/fetch.ts`（10s 超时、逐源隔离）、`feeds/digest.ts`（装配 + 落库）、`feeds/cli.ts` + `package.json` 的 `feeds:fetch`、上述模块单测；再把 scheduler 的默认 runner 换成 `digest.ts` 入口。

**阶段 1 的已知未完成项**：`scheduler.ts` 的默认 runner 显式抛错，不是静默空转；但错误文案
原文是 `feeds digest runner 尚未接线：阶段 2（parse/fetch/digest）待 fast-xml-parser 依赖审批`——**该原因已过时**（依赖已批，真实阻塞是形态裁决）。这不是行为缺陷，
阶段 2 接线时同批改文案；**不为改这一句单独提交**，免得在形态未定时再动分支。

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
- **跳过条数用独立字段 `skippedCount`，不复用 `error`**：`error` 的语义是「源失败原因」，
  页面只对 `!ok` 的源渲染它；若把「N 条缺发布时间」塞进 `ok:true` 的 `error`，这条提示
  在 UI 上没有任何出口，等于从「没记录」变成「记录了没人看」。落点：源状态条上的
  琥珀色标记（仅一次性原型中的示意；该原型不在本 worktree，定稿后按 `grilling.md`
  删除，**不作为设计依据，也不表示用户已确认**——形态仍待用户裁决）。

## 相关文件

- 契约：`packages/shared/src/schemas.ts`（`FeedItemSchema` / `FeedSourceStatusSchema` / `FeedDigestSchema`）
- 迁移：`packages/server/src/db/migrations.ts`（`ticket: 'FD-1'` 三条）
- 源：`packages/server/src/feeds/sources.json` + `sources.ts`
- 读写：`packages/server/src/feeds/store.ts`
- 调度：`packages/server/src/feeds/scheduler.ts`
- 路由：`packages/server/src/routes/feeds.ts`（注册于 `packages/server/src/index.ts`）
- 页面：`packages/web/src/views/FeedsView.vue`（入口在 `packages/web/src/App.vue`）
- 环境变量：`.env.example` 的「前沿每日汇总」段
