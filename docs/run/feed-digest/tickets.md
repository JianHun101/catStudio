---
status: active
---

# 票 FD-1 · 前沿每日汇总（feed digest）

**规格**：`docs/run/feed-digest/spec.md`（边界 / 契约 / 源可达性实测；其中 Gate Report 已作废）。
**来源**：店长 2026-12-05 派活单。**当前状态**：形态待用户裁决（见 spec「待用户确认」六项）；阶段 1 已落地于提交 `7ffeb6dd`，**不合并不推远端**。阶段 2 的依赖已批，真实阻塞是形态未定，不是依赖审批。

## 票 FD-1-S1 · 阶段 1（不碰依赖）—— 已实施，阻塞于形态裁决（不合并）

### 范围（已落地）

- `packages/shared/src/schemas.ts`：`FeedItemSchema` / `FeedSourceStatusSchema` /
  `FeedDigestSchema` + `z.infer` 类型导出；`packages/shared/src/schemas.test.ts` 新增
  ready / missing / 非法形状用例。
  **待返工（`skippedCount` 契约那一半）**：`FeedSourceStatusSchema` 加
  `skippedCount: z.number().int().nonnegative().default(0)`，`store` / 路由装配同批补；
  spec 契约示例已写该字段，但代码未动（形态裁决前冻结）——**审「契约是否已落地」时
  以 `packages/shared/src/schemas.ts` 为准，此刻尚未落地**，下一笔正当提交一并做。
- `packages/server/src/db/migrations.ts`：`ticket: 'FD-1'` 三条——`feed_items`
  （`UNIQUE(source_id, guid)`）、`idx_feed_items_digest_date`、`feed_digests`
  （`date` 主键 + `sources_json`）。`migrations.test.ts` 的「追加区净增物体」清单
  12 → 15、`PRE_T1_APPENDED_NET_OBJECTS` 8 → 11 同批更新（**没有删断言**）。
- `packages/server/src/feeds/sources.json` + `sources.ts`：6 个启用源 + 1 个
  `disabled` 的 arXiv cs.CV；加载期 Zod 校验 + id 唯一 + http(s) 校验，非法即抛。
- `packages/server/src/feeds/store.ts`：同源同 guid 去重（冲突只刷新内容列、不改
  `digest_date`）、每日汇总写入/读取、按日取条目。
- `packages/server/src/feeds/scheduler.ts`：启动 10s 首跑 + 每小时 tick、当天已生成
  跳过、`CATSTUDY_PROBE_MODE=1` 跳过并 warn、`FEEDS_ENABLED=0` 关闭、单轮失败不阻塞、
  在飞不叠抓取、`stop()` 清两个定时器。**默认 runner 显式抛错**（阶段 2 待接线）。
- `packages/server/src/routes/feeds.ts` + `index.ts`：`GET /api/feeds/digest` 注册；
  `missing` 是 200；日期形状/日历日非法 400；启动/关停接 scheduler。
- `packages/web/src/views/FeedsView.vue` + `useApi.getFeedDigest` + `App.vue` 根级轨道
  入口（评估下方、设置上方，文案「前沿」）；三态 + 请求失败重试 + 源失败横幅。
  **待返工（`skippedCount` 页面那一半）**：源状态条另渲染 `ok:true && skippedCount>0` 的「N 条缺发布时间已跳过」，
  不能只筛 `!ok`——否则解析层跳过的条目在 UI 上没有出口。
- `.env.example`：`FEEDS_ENABLED`、`FEED_FETCH_TIMEOUT_MS`。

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

**A1–A5 状态**：A1 的**阶段 1 面**已覆盖（去重 / 同日跳过 / 单源状态契约 / 迁移 /
路由）；RSS/Atom/CDATA/实体/0 条抛错/单源 500 隔离/30 天丢弃属于阶段 2，未实施。
A2/A4 需要 CLI + 真实 fetch，阶段 2；A3 真机截图待阶段 2 有数据后跑；A5 的
`feeds scheduler skipped (probe mode)` 已有单测钉住，**真机探针实例留阶段 2 一并自证**。

### Open Questions

1. **阶段 1 的默认 runner 抛错**：在阶段 1 实例上，10s 后的首跑会每轮打一条 error。
   文案原文是 `feeds digest runner 尚未接线：阶段 2（parse/fetch/digest）待 fast-xml-parser 依赖审批`，**该原因已过时**：依赖已批，真实阻塞是形态裁决。这是有意的
   「不静默空转」；阶段 2 接线时同批改文案，不为改这一句单独提交。若店长希望阶段 1
   完全不启动调度器，可改为 `FEEDS_ENABLED=0` 默认——但这与「启动 10s 首跑」契约相反，
   故未擅自改。
2. **`generatedAt` 在 `missing` 态为 `null`**：契约示例只画了 ready；本实现补的
   `string | null` 已写进 shared schema 与 spec「实施期补充」，**按该段定稿，本条
   不再是待裁项**（要改成缺省字段需重开 spec 那一段）。
3. **arXiv cs.CV 当前 403**：配置保留 `disabled: true`。若店长要求「6 个启用源里
   必须有 cs.CV」，需要换网络出口或等源恢复，属外部条件。
4. **`.env.example` 的 `FEED_FETCH_TIMEOUT_MS`** 阶段 1 尚未被消费（阶段 2 的
   `fetch.ts` 读取）；当前只是声明，避免阶段 2 再改一次 env 模板。

## 票 FD-1-S2 · 阶段 2（形态裁决 + 基线冻结后）—— BLOCKED

**阻塞条件**：形态待用户裁决（spec「待用户确认」六项）。依赖侧已解除——
`fast-xml-parser@^5.12.1` 已于 2026-12-05 获批（附四条实施基线，见 spec「安全基线」）。
**不要把「等依赖审批」当阻塞原因**，那是错的。

### 范围

- `packages/server/src/feeds/parse.ts`：按根标签自动判 RSS 2.0 / Atom；实体解码 +
  CDATA；**0 条有内容即抛错**（不静默返回空）；同源 `guid` 缺失回退 `url`。
- `packages/server/src/feeds/fetch.ts`：`FEED_FETCH_TIMEOUT_MS`（默认 10s）超时；
  逐源隔离（单源 500/超时只记该源失败）。
- `packages/server/src/feeds/digest.ts`：装配（每源每日 ≤20 条、30 天外丢弃、已收录
  不重复进后续日期）+ 落库；把 `scheduler.ts` 的默认 runner 换成它。
- `packages/server/src/feeds/cli.ts` + `packages/server/package.json` 的
  `feeds:fetch`（`--force` 重跑当日）。
- 对应 `*.test.ts`：RSS/Atom/CDATA/实体、0 条抛错、同日二次调用零网络请求、单源
  500 隔离、同 guid 去重、30 天外丢弃、**缺时间/非法时间计入 `skippedCount` 且
  `ok:true` 时 `error:null`**；**并逐条覆盖 spec「安全基线」§6 的 fixture
  清单**（DOCTYPE 拒收 / CDATA 与注释内 DOCTYPE 放行 / 假 CDATA 对抗 / 5MB body /
  gzip 炸弹 / 深嵌套 200 层 / 密集实体全量通过 / Atom 时间缺失）——票面必须带这份
  清单，否则 A1 的安全基线面会整段漏掉。
- 阶段 2 完成后跑 A2–A5 与 A3 真机截图。

### 依赖

**已批准**：`fast-xml-parser@^5.12.1`（审查者 2026-12-05 批准）。实测事实——**不写
「零依赖、体积小」，那是不成立的旧记忆**：6 个运行时依赖（strnum / is-unsafe /
xml-naming / fast-xml-builder / @nodable/entities / path-expression-matcher），解压约
1.3 MB；服务端模块、不进前端 bundle。批准附带四条实施基线（版本、DOCTYPE 拒收、
限额显式设、body 上限），见 spec「安全基线」；四条在不改库的前提下无法同时满足时
退回审查者重裁，**不降级跑完一期**。替代方案（手写标签提取）在实体 / CDATA /
命名空间边界上容易静默丢条目，与「源失败不静默」冲突，不推荐。
