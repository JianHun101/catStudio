/**
 * 迁移数组 —— 库结构的**唯一真相源**（票 `db-schema-governance` 票 1）。
 *
 * 定稿规格：`docs/plans/db-schema-governance.md` §3.1。四条纪律，改这个文件前先读：
 *
 * 1. **append-only**：数组只许**追加**；已登记条目的 `sql` **一个字节都不许改**
 *    （改 = 台账 checksum 对不上 = 拒启）。历史迁移的「最后一次合法改写窗口」就是
 *    压扁重放那一次，窗口已关闭。要改结构 → 在**数组末尾**追加一条 fix-forward。
 * 2. **`name` 是台账主键**：同名同一条；改名 = 删旧 + 增新（台账里会留一条无主的旧行，
 *    无害，但别指望改名能改语义）。
 * 3. **`sql` 是正文**：checksum = 它的 sha256 原文（不归一化），所以格式化也算改。
 * 4. **失败即拒启**：runner 每条一个 `BEGIN IMMEDIATE` 事务，零吞咽、零「预期错误」白名单。
 *
 * ## 这一版是「压扁」产物（②-a）
 *
 * 台账上船前，61 条历史迁移被一次性压扁成**基线集**：每张表一条 `CREATE TABLE`
 * 直接写**最新形状**（历史 ALTER 列并入列清单、`widenReviewVerdictsCheck` 的 CHECK
 * 放宽誊进 `review_verdicts` 基线），索引各归其位。压扁的正确性由
 * `migrations.test.ts` 的「誊写校验」钉死：空库重放基线集后的 `sqlite_master`
 * 必须与**改动前**旧码产物逐行一致（基准 `__fixtures__/schema-baseline.json`）。
 *
 * ## `verify` 探针（②-b）
 *
 * 挂探针的**判据**是「效果是否已成立」，两条路径同一把尺子（下详）。主要触发场景是
 * **静默失败型**条目——那些「失败不报错、只在运行时静默劣化」的重建类迁移；另有一类
 * **无 `IF NOT EXISTS` 的形状**（`ALTER TABLE ADD COLUMN`）：库里已有该列但台账无记录时
 * 它会**永久拒启**（`duplicate column name`），探针把这条路径收敛成「跳过 + 登记」。
 * 两类都落在同一判据上，只是失败形态不同（一个静默、一个响亮但无法自愈）。
 *
 * - 探针 `true` ⇒ 效果已成立（或目标对象不存在、无事可做）⇒ **跳过执行**，只登记；
 * - 探针 `false` ⇒ **真执行**（全新库 = 首次落地；老库补登 = 矫正路径）。
 *
 * 全量审计结论（票 1 实施时逐条过了一遍 61 条的压扁源）：
 * - **挂探针 3 条**：`widen review_verdicts …`、`chunk_vectors distance_metric=cosine`、
 *   `drop memories chain tables`——三条都是「效果缺失不报错、只静默劣化」。
 *   前两条是规格点名的候选；第三条是审计新增：`DROP TABLE IF EXISTS` 对缺表是 no-op，
 *   老库若仍留着两张死表，启动**不会有任何提示**，而 `db/index.test.ts` 有用例钉着
 *   「老库跑完 initDb 后两表必须消失」。不挂探针 = 该用例在老库路径上必然静默失效。
 *
 * ## 追加区（fix-forward）
 *
 * 台账立闸后的一切结构变更都追加到文件末尾的 `APPENDED_MIGRATIONS`，**不带** `baseline`
 * 标记 ⇒ 新库老库走**同一条增量路径**（真执行）。**按票号序**排列：
 * 票 1 的 fix-forward 补建（补主库缺失的 `retrieval_*` / `spans` 五表九索引，OQ1 实测 +
 * 店长裁决 ②）、票 2 的三条索引（spec §3.2）、票 5 的 `messages` 重建（spec §4.4 纪律 7
 * 过程式通道）、票 6 批一的 D3 归一 + 7 张叶子表重建（B 范围 FK/CHECK/时间口径）、票 7 的
 * `sessions.archived_at` 列与活跃列表部分索引（spec §4.1 归档）、T1 的分组两轴模型
 * （`session_groups` + `sessions.group_id/deleted_at` + 活跃索引换 `idx_sessions_live`）
 * ——来龙去脉见各条上方注释。
 * （上句原以「当前挂着十五条，」开头，票 10 已删——那是**每次追加都要改的计数**，而数量
 * 早已被 `toHaveLength` 断言钉死，留着只是一处人人要碰的必撞点。）
 *
 * 票号序不是排版洁癖：追加区里**同一条数据的迁移链有先后依赖**（D3 归一必须先于
 * `review_verdicts` 重建），乱序会让迁移**按错的顺序落地**。
 *
 * （2026-09-18 · 票 10 更正）本段原写「且测试用『票 N 首条』当下标锚点切分数组
 * （`T6_START`/`T6_END`），乱序会让夹具静默取错区间」——**该机制已退役**：测试改按
 * `ticket` 字段认亲（`MIGRATIONS.filter(m => m.ticket === 'T6')`）。留此更正痕而非删句，
 * 是因为下标锚点正是本票要治的病（拿位置当身份），读者在原处看到「它为什么被换掉」
 * 比看到一句凭空消失的话有用。
 *
 * - **不挂探针 38 条**：其余 CREATE TABLE / CREATE INDEX / DROP 条目要么是纯新物体
 *   （缺了会在首次使用时响亮报错），要么效果由后续条目独立保证。加列类历史 ALTER 已
 *   并入基线列清单，老库「缺列」这条路径根本不成立（旧机制每次启动全量重跑，缺列会
 *   以 SELECT 报错的形式当场暴露，不会静默）。**基线集里一条 ALTER 都不剩**——`ADD
 *   COLUMN` 没有 `IF NOT EXISTS`，正因如此压扁时全部并进了建表列清单；追加区新增的
 *   `sessions.archived_at` 是台账立闸后**第一条**加列条目，故它挂探针是特例而非常态
 *   （详见上节第二类触发场景）。票 7 之后 `T1（分组两轴模型）` 又加了两列
 *   （`sessions.group_id` / `sessions.deleted_at`），同一条迁移里还建表/换索引，故它的
 *   探针判「整条效果是否已齐」而非单列存在性（见该条目 `verify`）。
 */
import type Database from 'better-sqlite3'
import { rebuildTable, type RebuildColumn } from './rebuild.js'

/** 一条迁移：`name` 台账主键 / `sql` 正文（checksum 原文）/ `verify` 可选矫正探针 */
export interface Migration {
  name: string
  sql: string
  verify?: (db: Database.Database) => boolean
  /**
   * **过程式通道**（spec §4.4 纪律 7，店长裁决 2026-09-17）——给必须跑 `rebuildTable`
   * 的重建类条目用。
   *
   * 为什么 `sql` 装不下它：runner 对 `sql` 条目一律包 `BEGIN IMMEDIATE`，而重建**必须**
   * 在事务外发起——`rebuildTable` 自带事务，且 `PRAGMA foreign_keys` 在事务内是 no-op
   * （关不掉 FK ⇒ `DROP` 旧表要么拒启、要么静默 CASCADE 清空子表，实测 dev
   * `retrieval_events` 重建会静默清掉 `retrieval_queries`/`retrieval_candidates` 共 9723 行）。
   * 给了 `run` ⇒ runner **不包事务**，事务归属交给 hook 自己（与 `rebuildTable` 一致）。
   *
   * `sql` 仍然**必填**：它是 checksum 正文，也是 hook 里 `createSql` 的唯一来源。本文件的
   * `rebuildMigration` 工厂把两者钉成**同一个变量**，`createSql === m.sql` 因此是结构性
   * 成立而不是靠自觉——checksum 只管 `sql` 一个面，管不到 hook 正文，工厂补上这个缺口。
   *
   * `record` 由 runner 注入，写的是**本条**的台账行（name / checksum / 时间 / note 全由
   * runner 绑定，hook 无从写错）。hook 必须在收尾调用它，否则 runner 抛错拒启——漏登记
   * 会让这条迁移**每次启动都重跑**，是静默劣化，故按硬错误处理。
   *
   * `verify` 对 run 条目**跳过**：探针问的是「效果是否已成立」，而 run 条目执行完结构
   * 必然已是新形状，探针没有可做的事。
   */
  run?: (db: Database.Database, record: () => void) => void
  /**
   * **基线标记**（②-a / ②-b 的岔路口）：`true` = 台账上船前「历史已在此库发生」的压扁
   * 条目，老库对它**只登记不执行**（除非探针报效果缺失，走矫正）。
   *
   * 台账立闸后追加的迁移**一律不带**这个标记——它们从未在任何老库上发生过，走的是与新库
   * 同一条增量路径（真执行）。漏带 = 老库静默缺结构 + 台账记假历史，正是本票要消灭的失败类；
   * 故基线集不靠手写标记，而是由文件末尾的 `BASELINE_MIGRATIONS` 常量**结构性**盖上（见
   * 那里的纪律说明），测试另钉着「基线集条数冻结」。
   */
  baseline?: boolean
  /**
   * **身份标记**（票 10，2026-09-18 用户拍板）：这条迁移属于哪张票。
   *
   * 为什么不能靠下标：追加区是「人人往后接」的共享追加点，而测试曾用「票 N 首条」当下标
   * 锚点切区间（`T6_START`/`T6_END`）——那是**拿座位当身份**。票 7 一接上去就切错区间，
   * git 不报冲突（两侧改的是文件不同位置）、只有跑测试才露；这正是墙 #2/#3 的结构性来源
   * 之一。按 `ticket` 认亲后，各票条目各自成组，两票并行合入不再抢同一片位置。
   *
   * 取值是**票号字面量**（`'T1'` / `'T2'` / `'T5'` / `'T6'` / `'T7'` …），由作者写条目时
   * **人工标注**、不做运行时推导——任何推导最终都要回到「按位置猜」，正是本条要消灭的东西。
   *
   * 刻意**不设成联合类型**（`'T1' | 'T2' | …`）：联合类型本身就是一行「每开一张新票都要改」
   * 的共享行，等于把刚拆掉的追加点原样搬进类型声明里。代价如实记账——非 T6 票的**拼写
   * 错误**没有结构性兜底（`filter` 会静默少收），靠「追加区每条必有 ticket」+ 各票自己的
   * 集合断言（如 T6 的 8 条名字冻结）覆盖，见交付说明 OQ-2。
   *
   * **追加区每条必填、基线区一律不补**：基线集是封存的历史（`baseline` 由拼接点统一盖），
   * 给它补票号既无消费方，又会在「41 条基线」这层再造一个逐条手写面。
   */
  ticket?: string
}

/**
 * `schema_migrations` 台账建表语句。放在本文件而不是 runner 里：`db/index.ts` 从此
 * **一句 DDL 都不含**（静态源断言钉着这条，见 `migrations.test.ts` 验收 5）。
 *
 * `note` 留空 = 正常落地；`note='baseline'` = 老库补登行（没真执行过，只是「历史已
 * 在此库发生」的登记）。`checksum` = 条目 `sql` 的 sha256 原文。
 */
export const SCHEMA_MIGRATIONS_DDL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  note TEXT
)`

/** 取某张表的建表原文（不存在 → `undefined`）。虚拟表在 `sqlite_master` 里同样是 `type='table'`。 */
function tableSql(db: Database.Database, name: string): string | undefined {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name) as { sql: string } | undefined
  return row?.sql
}

/** 某表是否已有某列（表不存在 → `false`）。`ALTER TABLE ADD COLUMN` 的存在性探针用。 */
function columnExists(db: Database.Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return rows.some((r) => r.name === column)
}

/** 某索引是否已存在（`sqlite_master` 口径，部分索引同样是 `type='index'`）。 */
function indexExists(db: Database.Database, name: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) !==
    undefined
  )
}

/**
 * `chunk_vectors` 的 vec0 表体 —— 基线建表与量纲校正**共用一份**，防两处漂移。
 * `distance_metric=cosine` 是与全仓阈值口径对齐的关键：vec0 不写这句默认是 **L2**，
 * 而 `MEMORY_MAX_DISTANCE` / knowledge 阈值 / `searchChunksByVector` 文档全是余弦口径，
 * 混用会让阈值静默变严（不报错的召回劣化）。
 */
const CHUNK_VECTORS_VEC0_BODY = `vec0(
        chunk_id INTEGER PRIMARY KEY,
        embedding float[512] distance_metric=cosine
      )`
/** 基线建表用（全新库安全） */
const CHUNK_VECTORS_DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS chunk_vectors USING ${CHUNK_VECTORS_VEC0_BODY}`
/** 量纲校正用（前置 `DROP` 已执行 ⇒ 不带 `IF NOT EXISTS`，建表失败必须响亮） */
const CHUNK_VECTORS_RECREATE_DDL = `CREATE VIRTUAL TABLE chunk_vectors USING ${CHUNK_VECTORS_VEC0_BODY}`

/**
 * `chunk_vectors` 量纲校正的**有序**执行序列 —— **顺序即契约**，导出给测试按前缀穷举。
 *
 * 先清数据再重建向量表：`chunk_vectors` 一重建，原有 `chunks` 行的向量就没了，而扫描器
 * 按 `origin_id` 增量比对 ⇒ 这些行会被判「没变」而跳过，向量永远补不上（静默不可召回）。
 * 三表同清 ⇒ 下次扫描全量重建 + 重嵌入——`chunks` 是 MD 的派生投影，清空可无损重建。
 *
 * ⚠️ 旧实现靠「顺序 + 每次启动重跑」把崩溃窗口一点点收敛；现在整条序列在**一个事务**里
 * 跑（`BEGIN IMMEDIATE`），崩在中间 = 整体回滚 = 状态退回「满库 + L2 表」，下次启动整条
 * 重来。顺序保留，但它不再是收敛性的唯一保证。
 */
export const CHUNK_VECTOR_METRIC_FIX_SEQUENCE: ReadonlyArray<string> = [
  // ① 先清数据（表存在性由探针保证：探针 false ⇒ chunk_vectors 存在 ⇒ 两张数据表也在）
  'DELETE FROM chunks_fts',
  'DELETE FROM chunks',
  // ② 再重建向量表（失败必须响亮——静默 = 量纲没校正却以为校正了）
  'DROP TABLE IF EXISTS chunk_vectors',
  CHUNK_VECTORS_RECREATE_DDL,
]

// ─── 基线集（②-a 压扁重放）────────────────────────────────────────────────
// 顺序 = 建表依赖序（FK 目标先建）。全新库按序重放；老库逐条**只登记不执行**。
// 每条 `sql` 的空白排版可读即可——誊写校验比对的是归一化后的词法（见测试文件），
// 但**任何 token 的增删改序都会被拦下**。
//
// ⚠️ **这个常量是封存的历史，不许再往里加东西**（加了 = 老库会静默跳过它）。新迁移一律
// 追加到文件末尾的 `APPENDED_MIGRATIONS`。

const BASELINE_MIGRATIONS: ReadonlyArray<Migration> = [
  // ── 会话 / 猫 ────────────────────────────────────────
  {
    name: 'sessions table',
    sql: `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      agent_ids TEXT NOT NULL DEFAULT '[]',
      broadcast_mode INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      running_summary TEXT,
      handoff_from TEXT,
      summary_msg_id TEXT,
      compressed_summaries TEXT
    )`,
  },
  {
    name: 'agents table',
    sql: `CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      avatar TEXT NOT NULL DEFAULT '🐱',
      system_prompt TEXT NOT NULL,
      llm_provider TEXT NOT NULL DEFAULT 'deepseek',
      llm_model TEXT NOT NULL DEFAULT 'deepseek-v4-pro',
      llm_api_key TEXT NOT NULL,
      llm_base_url TEXT,
      skill_modules TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      effort_level TEXT NOT NULL DEFAULT 'high',
      role TEXT NOT NULL DEFAULT 'unknown',
      llm_max_tokens INTEGER NOT NULL DEFAULT 2048,
      llm_temperature REAL NOT NULL DEFAULT 0.7,
      llm_env_extra TEXT NOT NULL DEFAULT '{}'
    )`,
  },
  {
    // 列序抄自压扁前的实际产物（`created_at` 在 ADD COLUMN 追加列**之前**，历史如此）
    name: 'messages table',
    sql: `CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      agent_id TEXT,
      role TEXT NOT NULL CHECK (role IN ('user', 'agent', 'system')),
      content TEXT NOT NULL,
      mentions TEXT NOT NULL DEFAULT '[]',
      task_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      images TEXT,
      thinking_content TEXT,
      tool_content TEXT,
      segments TEXT,
      dispatch_state TEXT DEFAULT NULL,
      extra TEXT DEFAULT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    )`,
  },
  {
    name: 'idx_messages_session',
    sql: `CREATE INDEX IF NOT EXISTS idx_messages_session
      ON messages(session_id, created_at)`,
  },
  // ── 知识库 ───────────────────────────────────────────
  {
    // ⚠️ 行内 `--` 注释是**建表原文的一部分**（SQLite 原样存进 sqlite_master），
    // 删掉就与旧码产物对不上——誊写校验会拦住。别顺手清理。
    name: 'knowledge table',
    sql: `CREATE TABLE IF NOT EXISTS knowledge (
      id         TEXT PRIMARY KEY,
      content    TEXT NOT NULL,
      embedding  BLOB,              -- 512-dim f32，同 memories.embedding 格式
      source     TEXT,              -- 来源标注（文档名/URL）
      tags       TEXT,              -- JSON 字符串数组，检索过滤预留
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  // ── 执行日志 ─────────────────────────────────────────
  {
    name: 'execution_logs table',
    sql: `CREATE TABLE IF NOT EXISTS execution_logs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      triggered_by_message_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
      trace_id TEXT NOT NULL DEFAULT '',
      started_at TEXT,
      ended_at TEXT,
      latency_ms INTEGER,
      error_message TEXT,
      message_id TEXT,
      commit_hash TEXT,
      packages_installed TEXT,
      prompt_chars INTEGER,
      reply_chars INTEGER,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      error_type TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id),
      FOREIGN KEY (agent_id) REFERENCES agents(id)
    )`,
  },
  {
    name: 'session_read_state table',
    sql: `CREATE TABLE IF NOT EXISTS session_read_state (
      session_id TEXT PRIMARY KEY,
      last_read_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    )`,
  },
  {
    name: 'connector_bindings table',
    sql: `CREATE TABLE IF NOT EXISTS connector_bindings (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      external_type TEXT NOT NULL CHECK (external_type IN ('group', 'private')),
      external_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (platform, external_type, external_id)
    )`,
  },
  // ── 审查 / 评估 ──────────────────────────────────────
  {
    // 基线直接写**放宽后**的 CHECK（含 'comment'，T-C 判词三档）——
    // 放宽本身对老库走下面那条探针条目
    name: 'review_verdicts table',
    sql: `CREATE TABLE IF NOT EXISTS review_verdicts (
      message_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      reviewer_agent_id TEXT NOT NULL,
      subject_agent_id TEXT,
      verdict TEXT NOT NULL CHECK (verdict IN ('approve', 'comment', 'suggest', 'reject')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  {
    // 老库矫正路径：旧 CHECK 不含 'comment' ⇒ 探针 false ⇒ 真跑一次重建（建新表 + 拷数据 + 换名）。
    // 全新库：上面那条基线已建出含 'comment' 的表 ⇒ 探针 true ⇒ 跳过（不白重建一次）。
    name: 'widen review_verdicts verdict CHECK (comment)',
    sql: `CREATE TABLE review_verdicts_widened (
        message_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        reviewer_agent_id TEXT NOT NULL,
        subject_agent_id TEXT,
        verdict TEXT NOT NULL CHECK (verdict IN ('approve', 'comment', 'suggest', 'reject')),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT OR IGNORE INTO review_verdicts_widened
        SELECT message_id, session_id, reviewer_agent_id, subject_agent_id, verdict, created_at
        FROM review_verdicts;
      DROP TABLE review_verdicts;
      ALTER TABLE review_verdicts_widened RENAME TO review_verdicts`,
    verify: (db) => {
      const sql = tableSql(db, 'review_verdicts')
      // 表不存在 = 无事可做（不自动重建：库状态对不上任何已知历史路径时，运行时会响亮暴露）
      return sql === undefined || sql.includes("'comment'")
    },
  },
  {
    name: 'review_parse_failures table',
    sql: `CREATE TABLE IF NOT EXISTS review_parse_failures (
      message_id TEXT PRIMARY KEY,
      reason TEXT NOT NULL CHECK (reason IN ('no_subject', 'bad_verdict')),
      raw TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  {
    name: 'eval_scores table (W2 L2 评估子系统)',
    sql: `CREATE TABLE IF NOT EXISTS eval_scores (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      agent_id TEXT,
      score REAL NOT NULL,
      dimensions TEXT,
      judge_model TEXT NOT NULL,
      sample_reason TEXT NOT NULL CHECK (sample_reason IN ('random', 'low_score', 'user_feedback')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  {
    // 同一条回复只评一次：UNIQUE 索引兜底（调用方仍先查后写省 judge 调用）
    name: 'idx_eval_scores_message_id',
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_eval_scores_message_id ON eval_scores(message_id)`,
  },
  {
    name: 'user_feedback table (W4 用户回标)',
    sql: `CREATE TABLE IF NOT EXISTS user_feedback (
      id TEXT PRIMARY KEY,
      eval_score_id TEXT NOT NULL UNIQUE,
      message_id TEXT,
      session_id TEXT,
      user_score REAL NOT NULL,
      comment TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  // ── episode 评估（v2）────────────────────────────────
  {
    name: 'episodes table (v2 episode 评估)',
    sql: `CREATE TABLE IF NOT EXISTS episodes (
      id TEXT PRIMARY KEY,
      root_trigger_message_id TEXT NOT NULL UNIQUE,
      root_triggered_by TEXT NOT NULL CHECK (root_triggered_by IN ('U', 'H')),
      root_message_id TEXT,
      task_id TEXT,
      chain_task_id TEXT,
      session_id TEXT,
      outcome TEXT CHECK (outcome IN ('success', 'corrected_success', 'needs_investigation', 'harness_fix_needed', 'routing_failure', 'abandoned', 'unclassified')),
      episode_state TEXT NOT NULL CHECK (episode_state IN ('open', 'classified', 'closed')),
      classification_ver TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  {
    name: 'episode_attributions table (E2 归因分流)',
    sql: `CREATE TABLE IF NOT EXISTS episode_attributions (
      id TEXT PRIMARY KEY,
      episode_id TEXT NOT NULL UNIQUE,
      outcome TEXT NOT NULL,
      root_cause TEXT,
      action_type TEXT NOT NULL CHECK (action_type IN ('investigation', 'harness_fix', 'replay', 'improvement')),
      action_detail TEXT,
      status TEXT NOT NULL DEFAULT 'dispatched' CHECK (status IN ('dispatched', 'resolved')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      delivery_message_id TEXT,
      FOREIGN KEY (episode_id) REFERENCES episodes(id)
    )`,
  },
  // ── 运行期全局设置 / 流程状态机 ───────────────────────
  {
    name: 'settings table (运行期全局设置)',
    sql: `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  {
    name: 'flow_states table (契约③ 当前状态)',
    sql: `CREATE TABLE IF NOT EXISTS flow_states (
      session_id TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      state TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (session_id, commit_sha)
    )`,
  },
  {
    name: 'flow_state_events table (契约③ 审计流水)',
    sql: `CREATE TABLE IF NOT EXISTS flow_state_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      intent TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  // ── 段三·记忆飞轮切片索引（chunks 三表）───────────────
  // chunks 是 **MD 的派生投影**（可无损重建）。表内**禁存任何扫描时间戳 / 运行态列**：
  // `scanned_at`/`updated_at`/`last_seen` 一落表，「删表 → 重扫 → 逐行等价」这条不变式
  // 必破（唯一例外 `date` 是 MD 里的历史事实，不是扫描时刻）。
  // 身份键 = (doc_path, section_anchor, content_hash)；`part_index`/`part_total` 是列、
  // 不进唯一键——它们是重扫时被覆盖的搬运工。
  {
    name: 'chunks table (段三切片索引)',
    sql: `CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_path TEXT NOT NULL,
      section_anchor TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      type TEXT,
      status TEXT,
      date TEXT,
      evidence TEXT,
      supersedes TEXT,
      superseded_by TEXT,
      valid_from TEXT,
      valid_to TEXT,
      part_index INTEGER NOT NULL,
      part_total INTEGER NOT NULL,
      hard_cut INTEGER NOT NULL DEFAULT 0,
      body TEXT NOT NULL,
      breadcrumb TEXT NOT NULL
    )`,
  },
  {
    name: 'chunks identity unique index (doc_path, section_anchor, content_hash)',
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_chunks_identity
      ON chunks(doc_path, section_anchor, content_hash)`,
  },
  {
    // 查询体过滤面：status 是节级硬排除维度
    name: 'idx_chunks_status',
    sql: `CREATE INDEX IF NOT EXISTS idx_chunks_status ON chunks(status)`,
  },
  {
    // 增量比对面：扫描器按 origin_id（= 扫描时 MD 的 git blob SHA）比对
    name: 'idx_chunks_origin',
    sql: `CREATE INDEX IF NOT EXISTS idx_chunks_origin ON chunks(origin_id)`,
  },
  {
    // ⚠️ vec0 写入侧地雷（本仓首次引入 vec0 时实测取证）：vec0 是虚拟表，**没有列的
    // INTEGER 亲和性**，PK 值必须原样以 SQLITE_INTEGER 抵达 xUpdate。better-sqlite3 把
    // JS number 一律按 REAL 绑定 ⇒ **显式写 chunk_id 必须传 BigInt**（`BigInt(chunkId)`）；
    // 让 SQLite 自增则不受影响。
    name: 'chunk_vectors table (sqlite-vec vec0)',
    sql: CHUNK_VECTORS_DDL,
  },
  {
    // 老库量纲校正（探针条目）：旧 L2 表 ⇒ 探针 false ⇒ 清三表 + 重建 cosine 表；
    // 全新库 / 已校正库 / 表不存在 ⇒ 探针 true ⇒ 跳过。详见序列处的注释。
    name: 'chunk_vectors distance_metric=cosine (量纲校正)',
    sql: CHUNK_VECTOR_METRIC_FIX_SEQUENCE.join(';\n'),
    verify: (db) => {
      const sql = tableSql(db, 'chunk_vectors')
      return sql === undefined || sql.includes('distance_metric=cosine')
    },
  },
  {
    // 关键词通道：content 列存 bigram 预分词串（空格 join，两侧对称），tokenize='unicode61'
    // 按空格切回 token（零中文分词器依赖）；rowid 映射 chunks.rowid，检索 JOIN 取原文
    name: 'chunks_fts table (FTS5 关键词通道)',
    sql: `CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        content,
        tokenize='unicode61'
      )`,
  },
  // ── 段四·记忆检索流水（retrieval_* 三表）──────────────
  // 定位：**只采不改**。三表按粒度分层：一 event 含 N query，一 query 含 N candidate。
  // 冗余判据：凡事后无法可靠重算的值（阈值/参数快照、人类可读快照）一律冗余进表。
  {
    name: 'retrieval_events table (段四检索流水·检索级)',
    sql: `CREATE TABLE IF NOT EXISTS retrieval_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      execution_id TEXT NOT NULL,
      session_id TEXT,
      agent_id TEXT,
      task_id TEXT,
      created_at TEXT NOT NULL,
      threshold_max_distance REAL NOT NULL,
      param_top_k INTEGER NOT NULL,
      param_probe_n INTEGER,
      reason TEXT NOT NULL,
      retrieval_ms INTEGER,
      context_tokens INTEGER,
      budget_tokens INTEGER,
      truncated INTEGER,
      param_pool_n INTEGER
    )`,
  },
  {
    name: 'idx_retrieval_events_execution',
    sql: `CREATE INDEX IF NOT EXISTS idx_retrieval_events_execution
        ON retrieval_events(execution_id)`,
  },
  {
    name: 'idx_retrieval_events_created',
    sql: `CREATE INDEX IF NOT EXISTS idx_retrieval_events_created
        ON retrieval_events(created_at)`,
  },
  {
    name: 'idx_retrieval_events_task',
    sql: `CREATE INDEX IF NOT EXISTS idx_retrieval_events_task
        ON retrieval_events(task_id)`,
  },
  {
    name: 'retrieval_queries table (段四检索流水·查询级)',
    sql: `CREATE TABLE IF NOT EXISTS retrieval_queries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      retrieval_id INTEGER NOT NULL REFERENCES retrieval_events(id) ON DELETE CASCADE,
      query_index INTEGER NOT NULL,
      query_text TEXT NOT NULL,
      query_embed_ok INTEGER NOT NULL,
      UNIQUE(retrieval_id, query_index)
    )`,
  },
  {
    // ⚠️ 两处口径易写错：`distance` 纯关键词命中写 **NULL**（不写 maxDistance 哨兵）；
    // `chunk_id` 是**诊断专用探针**（回查「现在的 chunk_id 还是不是同一片」），
    // **绝不作 join 键**——身份一律走 (doc_path, section_anchor, content_hash)。
    name: 'retrieval_candidates table (段四检索流水·候选级)',
    sql: `CREATE TABLE IF NOT EXISTS retrieval_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query_id INTEGER NOT NULL REFERENCES retrieval_queries(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      channel TEXT,
      doc_path TEXT NOT NULL,
      section_anchor TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      chunk_id INTEGER,
      breadcrumb TEXT,
      body_head TEXT,
      status_at_query TEXT,
      distance REAL,
      rank INTEGER,
      rrf_score REAL,
      final_rank INTEGER,
      passed_status_filter INTEGER,
      injected INTEGER NOT NULL,
      section_rank INTEGER,
      injected_position INTEGER,
      dropped_reason TEXT
    )`,
  },
  {
    name: 'idx_retrieval_candidates_query',
    sql: `CREATE INDEX IF NOT EXISTS idx_retrieval_candidates_query
        ON retrieval_candidates(query_id)`,
  },
  {
    name: 'idx_retrieval_candidates_content_hash',
    sql: `CREATE INDEX IF NOT EXISTS idx_retrieval_candidates_hash
        ON retrieval_candidates(content_hash)`,
  },
  // ── 段五·执行时间轴（spans 两表）──────────────────────
  // 形态：**窄骨架 + 类型详情表**。三条形态纪律（逐条有据，别「顺手统一」）：
  // 不设 trace_id 列（链锚列名取 chain_id，避免同库两个 trace_id 语义）、不设 created_at
  // （start_at 就是时间轴）、start_at 取 ISO 毫秒 TEXT（全库时间列 100% TEXT）。
  {
    name: 'spans table (段五执行时间轴·骨架)',
    sql: `CREATE TABLE IF NOT EXISTS spans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      span_id TEXT NOT NULL UNIQUE,
      parent_span_id TEXT REFERENCES spans(span_id),
      chain_id TEXT,
      execution_id TEXT NOT NULL,
      session_id TEXT,
      agent_id TEXT,
      name TEXT NOT NULL,
      operation_name TEXT,
      start_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL,
      error_type TEXT,
      error_message TEXT,
      item_count INTEGER
    )`,
  },
  {
    name: 'span_llm table (段五执行时间轴·LLM 详情)',
    sql: `CREATE TABLE IF NOT EXISTS span_llm (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      span_id TEXT NOT NULL UNIQUE REFERENCES spans(span_id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      ttft_ms INTEGER,
      stream INTEGER NOT NULL,
      max_tokens INTEGER
    )`,
  },
  {
    name: 'idx_spans_execution',
    sql: `CREATE INDEX IF NOT EXISTS idx_spans_execution ON spans(execution_id)`,
  },
  {
    name: 'idx_spans_chain',
    sql: `CREATE INDEX IF NOT EXISTS idx_spans_chain ON spans(chain_id)`,
  },
  {
    name: 'idx_spans_start',
    sql: `CREATE INDEX IF NOT EXISTS idx_spans_start ON spans(start_at)`,
  },
  {
    name: 'idx_spans_name',
    sql: `CREATE INDEX IF NOT EXISTS idx_spans_name ON spans(name)`,
  },
  // ── 旧链下线 ─────────────────────────────────────────
  {
    // ⚠️ **不可逆**：`chunks` 是 MD 的派生投影（可无损重建），`memories` 是**对话原话**
    // （没有源文件可重放，DROP 即永久丢失）。基线集里没有这两张表的 CREATE——全新库压根
    // 不会建出来；本条只为**老库**存在，由探针矫正：老库若仍留着两张死表 ⇒ 探针 false ⇒
    // 真删。表已不在 ⇒ 探针 true ⇒ 跳过（`DROP TABLE IF EXISTS` 对缺表本也是 no-op）。
    name: 'drop memories chain tables (票辛 旧链下线)',
    sql: `DROP TABLE IF EXISTS memories_fts;
          DROP TABLE IF EXISTS memories`,
    verify: (db) =>
      tableSql(db, 'memories') === undefined && tableSql(db, 'memories_fts') === undefined,
  },
]

// ─── 追加区（fix-forward）─────────────────────────────────────────────────
// **新迁移写在这里**，数组末尾往下追加，写完不许回头改（checksum 会拦）。
// 这些条目不带 `baseline` 标记 ⇒ runner 对老库也走增量路径**真执行**：
// 它们从未在任何老库上发生过，「没台账的老库」不构成跳过它们的理由。
// 若某条迁移的效果在个别库上已由手工 SQL 提前成立，给它挂 `verify` 探针（探针 true ⇒
// 只登记不执行），别用「老库」这个笼统判据去挡。

/**
 * 补建迁移要复原的 14 件物体（票 1 OQ1 实测 + 店长裁决 ②）——**顺序 = 建表依赖序**
 * （FK 目标先建：`retrieval_queries` 引用 `retrieval_events`、`retrieval_candidates` 引用
 * `retrieval_queries`、`span_llm` 引用 `spans`）。
 *
 * 为什么需要补建：本机制上船**之前**，迁移数组是每次启动全量重跑；某台库若在「段四/段五
 * 条目被加进数组」之前就停机了，它从未执行过这两段。上船**之后**，这种库命中「无台账 +
 * 有用户表」⇒ 被判老库 ⇒ 基线条目**只登记不执行** ⇒ 这 14 件物体永远不会被建回来，而台账
 * 却记成「历史已发生」（假历史）。实测：主库 `cat-study.db`（最后一次启动 08-25）正是
 * 此形态——33 件物体，缺这 14 件；dev 库 47/47 完好。
 *
 * 为什么用**名字**而不是把 14 条 DDL 再抄一遍：抄一遍 = 同一批物体两份正文，正是本票要
 * 消灭的平行真相源。补建的语义本来就是「把这几条基线条目补跑一遍」，故正文直接取自基线
 * 条目原文（它们在**同一个文件**里，且被 checksum 冻结，两处不可能分叉）。
 * 引用不存在的名字 = 编程错误 ⇒ 模块加载即抛，不留静默。
 *
 * 导出给测试：用来构造「主库形态」（把这些条目从数组里摘掉 = 这两段上船前就停机的库）。
 */
export const MAIN_DB_REPAIR_ENTRY_NAMES: ReadonlyArray<string> = [
  'retrieval_events table (段四检索流水·检索级)',
  'idx_retrieval_events_execution',
  'idx_retrieval_events_created',
  'idx_retrieval_events_task',
  'retrieval_queries table (段四检索流水·查询级)',
  'retrieval_candidates table (段四检索流水·候选级)',
  'idx_retrieval_candidates_query',
  'idx_retrieval_candidates_content_hash',
  'spans table (段五执行时间轴·骨架)',
  'span_llm table (段五执行时间轴·LLM 详情)',
  'idx_spans_execution',
  'idx_spans_chain',
  'idx_spans_start',
  'idx_spans_name',
]

/** 按名取基线条目正文（找不到 ⇒ 抛：名字是冻结契约，改了名就得同步这里） */
function baselineEntrySql(name: string): string {
  const entry = BASELINE_MIGRATIONS.find((m) => m.name === name)
  if (entry === undefined) {
    throw new Error(
      `[db] 补建迁移引用了不存在的基线条目「${name}」——基线条目名是 checksum 冻结的契约，` +
        `改名/删条目都必须同步 MAIN_DB_REPAIR_ENTRY_NAMES。`
    )
  }
  return entry.sql
}

/**
 * 秒级 UTC（`YYYY-MM-DD HH:MM:SS`，历史 `datetime('now')` 产物）→ ISO 8601 毫秒（spec §4.2 ⑤-a）。
 *
 * `GLOB` 只认**实测形态**（票 3 面 B：两库 16/19 列逐列取值为该形态，无例外）；不匹配的
 * 取值**原样保留**，不落 NULL——`strftime()` 对解析不了的输入返回 NULL，直接套用会把
 * 「不认识的取值」静默抹掉。转换必须无损单向（⑤-b）：宁可让后续校验响亮报错，也不许
 * 悄悄丢一行数据。
 *
 * 值本身：`%f` 给 `SS.SSS`；SQLite 把无时区后缀的字符串按 UTC 解释 ⇒ 转换不改时刻。
 */
function toIsoMs(col: string): string {
  return `CASE WHEN ${col} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]'
              THEN strftime('%Y-%m-%dT%H:%M:%fZ', ${col}) ELSE ${col} END`
}

/** SQL 侧的 ISO 毫秒「此刻」（迁移内部的时间戳：条目正文被 checksum 冻结，不能插 JS 值） */
const SQL_NOW_ISO = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

// ─── 7 表重建批（票 6 批一）共用的索引正文 ────────────────────────────────
// 重建 = `DROP TABLE` + `RENAME`，**索引随旧表一起消失**，而建索引的那两条迁移早已
// 登记（台账说「已发生」）⇒ 不会重跑。故重建条目必须自己把索引建回来。
// 正文抽成常量、与那两条迁移**共用一份**：抄一份 = 同一批物体两份定义，正是票 1 删掉
// `test-helpers.ts` 手抄 SCHEMA_SQL 的同一个理由。
/** `execution_logs` 会话级日志/恢复路径取数面（票 2 · 索引 2） */
const IDX_EXECUTION_LOGS_SESSION_STARTED = `CREATE INDEX IF NOT EXISTS idx_execution_logs_session_started
      ON execution_logs(session_id, started_at)`
/** `execution_logs` running 计数（票 2 · 索引 3） */
const IDX_EXECUTION_LOGS_STATUS = `CREATE INDEX IF NOT EXISTS idx_execution_logs_status ON execution_logs(status)`

/**
 * `messages` 重建目标形状（票 5；spec §4.1 FK/CHECK + §4.2 时间口径）。
 *
 * 换掉的三样，逐条对应决策：
 *
 * 1. **`agent_id → agents(id) ON DELETE RESTRICT`**（spec §4.1 已知缺口项）——此前该列
 *    只受 `session_id` 一条 FK 保护，agent 侧是裸列。RESTRICT 是全仓统一删除策略（物理
 *    删除一律 RESTRICT，CASCADE 只给纯成员关系行）。删 agent 的接口路径
 *    （`routes/agents.ts` 的 `deleteMessagesByAgent` 调用处）本就先删消息再删 agent，故这条 FK 不会
 *    给现有删除路径添新错误；「先查后删 → 409 契约」是票 8 的面。
 * 2. **`CHECK (dispatch_state IN ('queued','running','done'))`**——值域取**实测**
 *    （`repository/messages.ts` 的 `setDispatchState` 类型签名；两库读数 `done` 1079/1342
 *    行、`completed`/`failed` 零行）。派活初稿写的 `completed`/`failed` 属
 *    `execution_logs.status` 的值域，照字面落会让 fire-and-forget 的 `setDispatchState`
 *    撞约束 ⇒ **dispatch 队列持久化全静默失效**。NULL 天然放行（`IN` 遇 NULL 得 NULL，
 *    CHECK 只在 false 时拒绝）——`NULL` 语义是「从未调度」，是合法态。
 * 3. **`created_at` 秒级 → ISO 毫秒**（⑤-b 无损单向：毫秒位补 `.000`），转换表达式在
 *    条目 `columnMap` 里（`strftime('%Y-%m-%dT%H:%M:%fZ', created_at)`）——同批一次做完，
 *    不留第二次重建（§4.2 铁律）。
 *
 * `created_at` 的 DEFAULT 保留，但**换成了同口径的 ISO 毫秒**：⑤-c 那句「不使用数据库
 * DEFAULT 生成」的判据是**精度降档**（`datetime('now')` 只有秒），`strftime('%f')` 已给
 * 毫秒 ⇒ 判据不成立；而记录时间的**生成者**仍然是 repository 层（三条 INSERT 全部显式
 * 写 `nowIso()`），DEFAULT 只是裸 SQL 写入的兜底。去掉它的唯一后果是 115 处测试夹具
 * 补字面量（实测，25 个文件），零生产收益。**这一处按「实测偏离 + 点名」处置，请审查者
 * 对照 ⑤-c 原文判**。
 *
 * 索引正文一并带上：`rebuildTable` 会 `DROP` 旧表（连带 DROP 掉它的索引），`allowDropped`
 * 守卫按名字对账，丢了没重建的索引一律抛错——故这里以**票 2 升级后的三列版**为准重建。
 */
const MESSAGES_TABLE_DDL = `CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      agent_id TEXT REFERENCES agents(id) ON DELETE RESTRICT,
      role TEXT NOT NULL CHECK (role IN ('user', 'agent', 'system')),
      content TEXT NOT NULL,
      mentions TEXT NOT NULL DEFAULT '[]',
      task_id TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      images TEXT,
      thinking_content TEXT,
      tool_content TEXT,
      segments TEXT,
      dispatch_state TEXT DEFAULT NULL CHECK (dispatch_state IN ('queued', 'running', 'done')),
      extra TEXT DEFAULT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );
    CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at, id)`

/**
 * 过程式重建条目工厂 —— **票 5/6/8 的重建条目必须经它构造**（spec §4.4 纪律 7 的
 * 「同一形态」要求；各自发明接线 = 追加区两种机制并存，正是本活要消灭的平行真相源）。
 *
 * 它干的事只有一件但很关键：让 `createSql` 与条目的 `sql` 是**同一个变量**。checksum 只
 * 认 `sql`，hook 正文它管不到——手工写 `{ sql: A, run: (db) => rebuildTable(db,{createSql: B}) }`
 * 就能造出「台账指纹对得上、实际建的是另一张形状」的静默分叉。工厂把这个缺口结构性地封死。
 *
 * **崩溃窗（已知、可自愈）**：`rebuildTable` 自带事务并先提交，`record()` 在其后单独写台账
 * ——两者无法同事务（helper 拒绝在事务内被调用）。窗口内崩 ⇒ 结构已新、台账无行 ⇒ 下次
 * 启动重跑本条目。重跑是幂等的（对已是新形状的表再重建一次得到同一形状），故自愈无损伤，
 * 代价只是一次多余的重建。想彻底消掉这个窗就得改 `rebuildTable` 的签名（票 4 已审产物），
 * 不值得——按「已知窗口 + 自愈路径」记录。
 */
function rebuildMigration(opts: {
  name: string
  /**
   * 票号（票 10）。**这里刻意是必填**：工厂的唯一消费方就是追加区（票 5/6/8 的重建条目），
   * 而追加区每条必须有 `ticket`——必填让「新重建条目忘标」在 `tsc` 就炸，而不是等到
   * 「追加区每条必有 ticket」那条静态断言在运行期兜。
   */
  ticket: string
  table: string
  ddl: string
  columnMap?: ReadonlyArray<RebuildColumn>
  allowDropped?: ReadonlyArray<string>
}): Migration {
  return {
    name: opts.name,
    ticket: opts.ticket,
    sql: opts.ddl,
    run: (db, record) => {
      rebuildTable(db, {
        table: opts.table,
        createSql: opts.ddl,
        ...(opts.columnMap === undefined ? {} : { columnMap: opts.columnMap }),
        ...(opts.allowDropped === undefined ? {} : { allowDropped: opts.allowDropped }),
      })
      record()
    },
  }
}

const APPENDED_MIGRATIONS: ReadonlyArray<Migration> = [
  {
    name: 'fix-forward 补建 retrieval_*/spans 五表九索引（票 1 OQ1）',
    ticket: 'T1',
    // 14 条全是 `IF NOT EXISTS` ⇒ 对已完整的库是 no-op，对缺件的库才真建；挂不挂 `verify`
    // 都改不了这个结果，故按探针审计的判据（只给「失败不报错、只静默劣化」的重建类条目挂）
    // 不挂——探针清单因此仍等于审计定稿的 3 条。
    sql: MAIN_DB_REPAIR_ENTRY_NAMES.map(baselineEntrySql).join(';\n'),
  },
  // ── 票 2 · 索引三条（spec §3.2，首批 append 迁移）──────────────────────
  {
    // 会话历史拉取 + 翻页游标的 tie-break。服务的查询 `getSessionMessagesRange`
    // （`repository/messages.ts` 的会话范围游标）：
    //   WHERE session_id = ? AND (created_at < ? OR (created_at = ? AND id < ?))
    //   ORDER BY created_at DESC, id DESC
    // 两列版（基线里的 `idx_messages_session`）只能服务 `session_id` 等值 + `created_at`
    // 范围，末列 `id` 的 tie-break 与 ORDER BY 都落不到索引上。
    //
    // ⚠️ **必须先 DROP 再建**：留着旧的两列同名索引，`CREATE INDEX IF NOT EXISTS` 会在
    // 「索引已存在」上静默 no-op（老库、dev 库、全新库三者**全都**命中这条静默路径）
    // ⇒ 升级压根不会发生。同事务内 DROP + CREATE，中途失败整体回滚。
    name: 'idx_messages_session upgrade (session_id, created_at, id)',
    ticket: 'T2',
    sql: `DROP INDEX IF EXISTS idx_messages_session;
          CREATE INDEX idx_messages_session ON messages(session_id, created_at, id)`,
  },
  {
    // 会话级日志查询（`getExecutionsBySession`）与恢复路径（`getLatestExecutionPerAgent`）
    // 的取数面，两条都是 `WHERE session_id = ?`（两条都在 `repository/executionLogs.ts`）。
    // 该表此前零二级索引 ⇒ 会话日志页与右侧 trace 面板每次都全表扫。
    //
    // ⚠️ **列名是 `started_at` 不是 spec 写的 `created_at`**：`execution_logs` **没有**
    // `created_at` 列（本表时间列为 `started_at`/`ended_at`）。spec §3.2 那一行按字面实现
    // 会当场 `no such column: created_at` → 事务回滚 → **拒启**（实测，不是推断）。
    // 保持 spec 的**形状与用途**不变（`(session_id, <本表时间列>)`），只把列名落到真实列。
    // 同口径佐证散在既有代码里：`repository/query.ts` 的「execution_logs 无 created_at 列」注、
    // `eval/l1-aggregator.ts` 的同句注、`routes/internal.test.ts`「用 started_at DESC 排序」。
    name: 'idx_execution_logs_session_started',
    ticket: 'T2',
    sql: IDX_EXECUTION_LOGS_SESSION_STARTED,
  },
  {
    // running 计数（重启判据主查询）。**定形依据 = 实测调用面，不是二选一**（spec §3.2 留的
    // 判据是「查询总带 session_id 则用复合」）：
    //   - `scripts/dev.js` 的 `pollRestart` 主查询（用它判「还有执行在跑」）：
    //     `SELECT COUNT(*) AS cnt FROM execution_logs WHERE status = 'running'` —— 无 session_id
    //   - `src/index.ts` 的 `fixStuckExecutionLogs()` 调用处（启动自愈 `UPDATE … WHERE status = 'running'`）
    //   - `repository/executionLogs.ts` 的 `getRunningLogs()`：同上，无 session_id
    // 三条都不带 session_id ⇒ 复合索引 `(session_id, status)` 的前导列不匹配，**一条都服务
    // 不到**（这正是「对照实际 SQL 定形」要挡的形态：照抄复合版 = 建了个用不上的索引）。
    name: 'idx_execution_logs_status',
    ticket: 'T2',
    sql: IDX_EXECUTION_LOGS_STATUS,
  },
  // ── 票 5 · messages 重建（spec §4.4 纪律 7 过程式通道的首个消费方）──────────
  rebuildMigration({
    name: 'messages rebuild (FK agent_id / CHECK dispatch_state / created_at → ISO 毫秒)',
    ticket: 'T5',
    table: 'messages',
    ddl: MESSAGES_TABLE_DDL,
    // 时间列转换：秒级 → ISO 毫秒（⑤-b 无损单向）。拷贝清单由 helper 按 `PRAGMA table_info`
    // 双侧列名构造，`convert` 只覆盖这一列，其余同名列直拷——两库 messages 列序**不同**
    // （main `…created_at, task_id…` / dev `…task_id, created_at…`，老库 ALTER 追加列的历史
    // 产物），位置对齐会静默错列，故列名映射是硬契约（票 4 契约补充）。
    columnMap: [{ to: 'created_at', convert: `strftime('%Y-%m-%dT%H:%M:%fZ', created_at)` }],
  }),

  // ── 票 6 批一 · B 范围重建批（7 张**叶子表**：无子表引用，纯 SQL 即可换形）──────
  // 每张表一次重建做完该表全部结构变更（spec §4.2 铁律「不重建第二次」）：D1 孤儿清理
  // → 建新形表 → 按**列名**显式拷贝（时间列走 `toIsoMs` 无损转换）→ 删旧 → 改名 → 建回索引。
  //
  // **为什么是纯 SQL 而不是 `rebuildTable` helper**：helper 存在的前提是「DROP 会被子表
  // 挡」（episodes/spans/retrieval_events 三张，批二走 `run` 通道）；这 7 张**没有子表**，
  // 且 FK 开关按 SQLite 语义只能在事务外切——纯 SQL 在 runner 的单事务里就是完整语义，
  // 不必为它引入过程式通道（spec §4.4 纪律 7 的消费方是批二）。
  //
  // **FK 动作一律 `ON DELETE RESTRICT`**（spec §4.1 删除策略：物理删除全 RESTRICT）。
  // 连带影响：删除会话/清空消息/删 agent 时子行会挡路 ⇒ 删除路径已同步扩展为「按外键
  // 依赖顺序删除」（见 `db/repository` 各 delete* 函数内的 purge 调用）。
  //
  // **时间列一律去掉 `DEFAULT (datetime('now'))`**（⑤-c：记录时间归 repository 层生成，
  // 且秒级 DEFAULT 会把精度降档）——漏传 value 撞 `NOT NULL` 当场报错，不静默降级。
  {
    // 票 3 发现② / 店长 D3 拍板。**必须先于 review_verdicts 重建**（否则存量猫名直接
    // 撞 FK 拒启）。写入口自 T-N 修复起已取 `subject.id`（`eval/verdict-parser.ts`
    // 的 `subject: subject.id`，调用方 `execution/serial.ts` 的 `reviewedTargets` 取
    // `a.id`）——库里的猫名是**修复前的历史行**，故本条是纯数据归一，不改写入口代码。
    //
    // `COALESCE` 而非裸子查询：`agents.name` 有 UNIQUE 约束 ⇒ 至多命中一行；**解析不到
    // 的名字原样保留**，让紧随其后的重建 FK 响亮拒启（带迁移名）——归一不许有静默降级
    // （裸子查询解析不到会给 NULL，等于把一条审查结论的「审查对象」悄悄抹掉）。
    name: 'D3 review_verdicts.subject_agent_id 猫名→id 归一',
    ticket: 'T6',
    sql: `UPDATE review_verdicts
   SET subject_agent_id = COALESCE(
         (SELECT a.id FROM agents a WHERE a.name = review_verdicts.subject_agent_id),
         subject_agent_id)
 WHERE subject_agent_id IS NOT NULL
   AND subject_agent_id NOT IN (SELECT id FROM agents)`,
  },
  {
    // D2 补链：`message_id`（回复侧）与 `triggered_by_message_id`（触发侧）→ messages。
    // 第二条是**行为契约面**：任何触发过执行的用户消息从此不可被单独删除——这正是
    // `DELETE /api/sessions/:id/messages` 必须先删执行日志的原因（该路径早已如此）。
    //
    // 脏存量改判：迁移跑在启动链上，此刻的 `running` 行必是上次进程留下的残骸
    // （与 `fixStuckExecutionLogs()` 同语义：error_type='server_restart' 单独桶、
    // 不进成功率）。用 SQL 侧 ISO 毫秒补 `ended_at`（条目正文被 checksum 冻结，
    // 插不了 JS 值；此处是**一次性修复**，不是记录写入，故不走 repository helper）。
    name: 'rebuild execution_logs（FK 补链 + 时间口径 ISO + D1 孤儿清理）',
    ticket: 'T6',
    sql: `DELETE FROM execution_logs
 WHERE (message_id IS NOT NULL AND message_id NOT IN (SELECT id FROM messages))
    OR triggered_by_message_id NOT IN (SELECT id FROM messages);
UPDATE execution_logs
   SET status = 'failed', ended_at = ${SQL_NOW_ISO},
       error_message = 'server_restart', error_type = 'server_restart'
 WHERE status = 'running';
CREATE TABLE execution_logs_rebuilt (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      triggered_by_message_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
      trace_id TEXT NOT NULL DEFAULT '',
      started_at TEXT,
      ended_at TEXT,
      latency_ms INTEGER,
      error_message TEXT,
      message_id TEXT,
      commit_hash TEXT,
      packages_installed TEXT,
      prompt_chars INTEGER,
      reply_chars INTEGER,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      error_type TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE RESTRICT,
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE RESTRICT,
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE RESTRICT,
      FOREIGN KEY (triggered_by_message_id) REFERENCES messages(id) ON DELETE RESTRICT
    );
INSERT INTO execution_logs_rebuilt
  (id, session_id, agent_id, triggered_by_message_id, status, trace_id, started_at, ended_at,
   latency_ms, error_message, message_id, commit_hash, packages_installed, prompt_chars,
   reply_chars, prompt_tokens, completion_tokens, error_type)
SELECT id, session_id, agent_id, triggered_by_message_id, status, trace_id,
       ${toIsoMs('started_at')}, ${toIsoMs('ended_at')},
       latency_ms, error_message, message_id, commit_hash, packages_installed, prompt_chars,
       reply_chars, prompt_tokens, completion_tokens, error_type
FROM execution_logs;
DROP TABLE execution_logs;
ALTER TABLE execution_logs_rebuilt RENAME TO execution_logs;
${IDX_EXECUTION_LOGS_SESSION_STARTED};
${IDX_EXECUTION_LOGS_STATUS}`,
  },
  {
    // D2 补链：`session_id` → sessions。`updated_at` 去 DEFAULT 改由
    // `flowStates.ts::recordFlowTransition` 生成（⑤-c：记录时间归 repository 层）。
    name: 'rebuild flow_states（FK 补链 + 时间口径 ISO + D1 孤儿清理）',
    ticket: 'T6',
    sql: `DELETE FROM flow_states WHERE session_id NOT IN (SELECT id FROM sessions);
CREATE TABLE flow_states_rebuilt (
      session_id TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      state TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, commit_sha),
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE RESTRICT
    );
INSERT INTO flow_states_rebuilt (session_id, commit_sha, state, updated_at)
SELECT session_id, commit_sha, state, ${toIsoMs('updated_at')} FROM flow_states;
DROP TABLE flow_states;
ALTER TABLE flow_states_rebuilt RENAME TO flow_states`,
  },
  {
    // D2 补链：`session_id` → sessions。`AUTOINCREMENT` 保留（主键 id 显式拷贝 ⇒
    // `sqlite_sequence` 随 `RENAME` 一并改名，`max(id)` 不断档）。
    // **不加 CHECK**：`to_state` 值域非封闭（`execution/flow-state.ts::isOnMainChain()`
    // 的存在本身即证明主干道之外还有岔道取值），照 spec「封闭枚举才 CHECK」判据排除。
    name: 'rebuild flow_state_events（FK 补链 + 时间口径 ISO + D1 孤儿清理）',
    ticket: 'T6',
    sql: `DELETE FROM flow_state_events WHERE session_id NOT IN (SELECT id FROM sessions);
CREATE TABLE flow_state_events_rebuilt (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      intent TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE RESTRICT
    );
INSERT INTO flow_state_events_rebuilt
  (id, session_id, commit_sha, from_state, to_state, intent, created_at)
SELECT id, session_id, commit_sha, from_state, to_state, intent, ${toIsoMs('created_at')}
FROM flow_state_events;
DROP TABLE flow_state_events;
ALTER TABLE flow_state_events_rebuilt RENAME TO flow_state_events`,
  },
  {
    // D2 补链：`session_id` → sessions。**这条 FK 推翻了本模块原注释的既有边界**——
    // `connectorBindings.ts` 原写「session_id 无 FK，绑定指向的会话被删除后成为孤儿，
    // webhook 侧静默忽略」；立闸后改绑语义相反：**删会话前必须先解绑**（删除路径已
    // 同步清理），webhook 侧再也见不到悬空绑定。
    name: 'rebuild connector_bindings（FK 补链 + 时间口径 ISO + D1 孤儿清理）',
    ticket: 'T6',
    sql: `DELETE FROM connector_bindings WHERE session_id NOT IN (SELECT id FROM sessions);
CREATE TABLE connector_bindings_rebuilt (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      external_type TEXT NOT NULL CHECK (external_type IN ('group', 'private')),
      external_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (platform, external_type, external_id),
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE RESTRICT
    );
INSERT INTO connector_bindings_rebuilt
  (id, platform, external_type, external_id, session_id, created_at)
SELECT id, platform, external_type, external_id, session_id, ${toIsoMs('created_at')}
FROM connector_bindings;
DROP TABLE connector_bindings;
ALTER TABLE connector_bindings_rebuilt RENAME TO connector_bindings`,
  },
  {
    // D2 补链：`delivery_message_id` → messages（可空诊断链）。这条列是本批唯一
    // 非主键/非 NOT NULL 的引用列：孤儿行按 D1 拍板**删行**（与全批同一条规则），
    // 「删行 vs 把链接置 NULL」的取舍见交接文档 OQ。
    name: 'rebuild episode_attributions（FK 补链 + 时间口径 ISO + D1 孤儿清理）',
    ticket: 'T6',
    sql: `DELETE FROM episode_attributions
 WHERE delivery_message_id IS NOT NULL
   AND delivery_message_id NOT IN (SELECT id FROM messages);
CREATE TABLE episode_attributions_rebuilt (
      id TEXT PRIMARY KEY,
      episode_id TEXT NOT NULL UNIQUE,
      outcome TEXT NOT NULL,
      root_cause TEXT,
      action_type TEXT NOT NULL CHECK (action_type IN ('investigation', 'harness_fix', 'replay', 'improvement')),
      action_detail TEXT,
      status TEXT NOT NULL DEFAULT 'dispatched' CHECK (status IN ('dispatched', 'resolved')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      delivery_message_id TEXT,
      FOREIGN KEY (episode_id) REFERENCES episodes(id) ON DELETE RESTRICT,
      FOREIGN KEY (delivery_message_id) REFERENCES messages(id) ON DELETE RESTRICT
    );
INSERT INTO episode_attributions_rebuilt
  (id, episode_id, outcome, root_cause, action_type, action_detail, status,
   created_at, updated_at, delivery_message_id)
SELECT id, episode_id, outcome, root_cause, action_type, action_detail, status,
       ${toIsoMs('created_at')}, ${toIsoMs('updated_at')}, delivery_message_id
FROM episode_attributions;
DROP TABLE episode_attributions;
ALTER TABLE episode_attributions_rebuilt RENAME TO episode_attributions`,
  },
  {
    // D2 补链：四条引用各一（`message_id` 主键 / `session_id` / `reviewer_agent_id` /
    // `subject_agent_id`）。**前置于本条的 D3 归一**已把猫名解析成 id ⇒ 存量不撞 FK。
    // `verdict` 的 CHECK 值与基线一致（含 T-C 的 'comment'）——基线那条 `widen` 探针
    // 读的是本表的 `sqlite_master.sql`，重建后含 'comment' 仍然为真，不会被误判成缺失。
    name: 'rebuild review_verdicts（FK 补链 + 时间口径 ISO + D1 孤儿清理）',
    ticket: 'T6',
    sql: `DELETE FROM review_verdicts
 WHERE message_id NOT IN (SELECT id FROM messages)
    OR session_id NOT IN (SELECT id FROM sessions);
CREATE TABLE review_verdicts_rebuilt (
      message_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      reviewer_agent_id TEXT NOT NULL,
      subject_agent_id TEXT,
      verdict TEXT NOT NULL CHECK (verdict IN ('approve', 'comment', 'suggest', 'reject')),
      created_at TEXT NOT NULL,
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE RESTRICT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE RESTRICT,
      FOREIGN KEY (reviewer_agent_id) REFERENCES agents(id) ON DELETE RESTRICT,
      FOREIGN KEY (subject_agent_id) REFERENCES agents(id) ON DELETE RESTRICT
    );
INSERT INTO review_verdicts_rebuilt
  (message_id, session_id, reviewer_agent_id, subject_agent_id, verdict, created_at)
SELECT message_id, session_id, reviewer_agent_id, subject_agent_id, verdict,
       ${toIsoMs('created_at')}
FROM review_verdicts;
DROP TABLE review_verdicts;
ALTER TABLE review_verdicts_rebuilt RENAME TO review_verdicts`,
  },
  {
    // D2 补链：`message_id` → messages（主键即引用）。`reason` 的 CHECK 保持基线两值。
    name: 'rebuild review_parse_failures（FK 补链 + 时间口径 ISO + D1 孤儿清理）',
    ticket: 'T6',
    sql: `DELETE FROM review_parse_failures WHERE message_id NOT IN (SELECT id FROM messages);
CREATE TABLE review_parse_failures_rebuilt (
      message_id TEXT PRIMARY KEY,
      reason TEXT NOT NULL CHECK (reason IN ('no_subject', 'bad_verdict')),
      raw TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE RESTRICT
    );
INSERT INTO review_parse_failures_rebuilt (message_id, reason, raw, created_at)
SELECT message_id, reason, raw, ${toIsoMs('created_at')} FROM review_parse_failures;
DROP TABLE review_parse_failures;
ALTER TABLE review_parse_failures_rebuilt RENAME TO review_parse_failures`,
  },

  // ── 票 7 · 归档（spec §4.1「用户态『删除』= 归档」的产品决策）────────────────
  //
  // 轻量 ALTER，**不重建 sessions**：归档只加一列，现有行一列不动（票 8 重建 sessions 时
  // 必须把这一列并进新 DDL，票面已钉）。加列而非重建的另一个理由是它不需要——新增列对
  // 存量行的值天然是 NULL，正是「活跃」的语义，没有任何数据要改写。
  //
  // **挂探针的理由与头注「只给静默失败型挂」不同**，如实记在这里：这条不是静默失败型
  // （加列失败会响亮报 `duplicate column name`），探针挡的是**另一种**失败——库里已有
  // 该列但台账无记录（有人手工 SQL 补过、或台账上船前的历史遗留）。`ALTER TABLE ADD
  // COLUMN` 在 SQLite 里**没有 `IF NOT EXISTS`**，是追加区里唯一会因「状态已正确但未登记」
  // 而**永久拒启**的形状；探针把这条路径收敛成「跳过 + 登记」。判据仍是「效果是否已成立」，
  // 与既有探针同一把尺子，只是触发场景多了一种。
  {
    name: 'sessions archived_at 列（归档 = 用户态删除）',
    ticket: 'T7',
    sql: `ALTER TABLE sessions ADD COLUMN archived_at TEXT`,
    verify: (db) => columnExists(db, 'sessions', 'archived_at'),
  },
  {
    // 历史条目：票 7 的「用户态删除 = 归档」模型已退役（ADR 0016），`idx_sessions_active`
    // 已被 T1 迁移 DROP。这里只保留 checksum 冻结的原始 SQL，不再描述现行查询计划；
    // 活跃列表现在的索引是 T1 的 `idx_sessions_live`（谓词 `deleted_at IS NULL`）。
    name: 'idx_sessions_active（活跃会话列表部分索引）',
    ticket: 'T7',
    sql: `CREATE INDEX IF NOT EXISTS idx_sessions_active ON sessions(updated_at DESC) WHERE archived_at IS NULL`,
  },

  // ── 票 J1 · 人工标注独立表（盲标池落点 + 判官一致性度量的基准面）──────────────
  {
    // **为什么另立一张表、不动 `user_feedback`**（店长派活单拍板，理由一句话）：
    // `user_feedback` 的语义是「对**判官分**的回标」——`eval_score_id NOT NULL UNIQUE`
    // （基线段 `user_feedback table`）意味着**判官先打分，人工分才挂得上去**。而 J1 要建的
    // 是判官分的**基准**，样本选择权不能先交给被判定的对象：照那条链，只有判官自己判低分
    // 的样本才进得了队列，测出来的是「判官像不像它自己」，测不出判别力。
    // 分工：`user_feedback` = 对判官分的回标（**保留原样**）；`human_labels` = 独立人工
    // 标注（判官分不参与抽样）。同一 message 两表可各有行，J1 的一致性只用本表。
    //
    // **FK 口径照现行约定**（票 6 批一：物理删除全 `ON DELETE RESTRICT`）：`message_id`
    // 挂 RESTRICT，配套清理加在 `repository/dependents.ts::purgeMessageDependents`——那里
    // 是「删消息前先清子行」的集中落点，散在各调用点就是「谁忘了谁 500」。
    // `session_id` / `agent_id` **刻意不挂 FK**：它们是查询便利列（同 `user_feedback` 既有
    // 形态），挂上会多出两条与消息删除正交的阻塞边，而它们的父行删除路径已由消息删除覆盖。
    //
    // **`created_at` 不带 `DEFAULT (datetime('now'))`**（spec §4.2 ⑤-c：记录时间归
    // repository 层生成，秒级 DEFAULT 会把精度降档）——生成点见 `repository/time.ts::nowIso()`。
    //
    // `labeler` 是**标注源**（J1 §三-4 待钉：单源 vs 多源）：今天只有用户一人，列先落上，
    // 多源那天不必再动结构。
    name: 'human_labels table (J1 人工标注 / 判官一致性基准面)',
    ticket: 'J1',
    sql: `CREATE TABLE IF NOT EXISTS human_labels (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE RESTRICT,
      session_id TEXT,
      agent_id TEXT,
      labeler TEXT NOT NULL,
      score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
      comment TEXT,
      created_at TEXT NOT NULL
    )`,
  },

  // ── 票 T2 · 执行追踪查询页两表（上下文决策明细 + prompt 分节快照）────────────
  // **为什么另立表而不给 `execution_logs` 挂 JSON 列**（店长派活单裁 OQ-1）：
  // ① 快照含 system prompt 全文，单行可到数十 KB——挂列会让 `execution_logs` 每次
  //    列表查询（trace 页主区、`/session-traces`）都被迫拖上这坨；② 分节是**一对多**，
  //    挂 JSON 就得在应用层反序列化 + 过滤，SQL 面再也问不出「哪节的字符数最大」。
  // 形态照 `retrieval_*` 三表先例（同族流水表，键同为 `execution_id`）。
  //
  // **FK 取 `ON DELETE CASCADE`，与 `retrieval_events` 的不挂 FK 刻意不同**：
  // `purgeMessageDependents` 删消息时会连带删 `execution_logs` 行（回退 / 清空 / seed
  // --reset 三条路径都走它）。`retrieval_events` 不挂 FK ⇒ 那批行会**静默变孤儿**，
  // 本表若照抄就是**再添一个**孤儿源。CASCADE 不是 RESTRICT——它不新增删除阻塞边，
  // 父行一删子行随删，正是这里要的语义。
  {
    name: 'context_decisions table (T2 上下文决策明细·逐条消息)',
    ticket: 'T2',
    sql: `CREATE TABLE IF NOT EXISTS context_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      execution_id TEXT NOT NULL REFERENCES execution_logs(id) ON DELETE CASCADE,
      session_id TEXT,
      message_id TEXT,
      ordinal INTEGER NOT NULL,
      stage TEXT NOT NULL,
      decision TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL
    )`,
  },
  {
    name: 'idx_context_decisions_execution',
    ticket: 'T2',
    sql: `CREATE INDEX IF NOT EXISTS idx_context_decisions_execution
        ON context_decisions(execution_id)`,
  },
  {
    // 主键取 `(execution_id, section_key)`：一次执行的同名节唯一（写口恒为「先删后插」
    // 的幂等 upsert 语义，重跑同一 execution_id 不会留两行「系统提示」）。
    name: 'prompt_snapshots table (T2 prompt 分节快照·逐节全文)',
    ticket: 'T2',
    sql: `CREATE TABLE IF NOT EXISTS prompt_snapshots (
      execution_id TEXT NOT NULL REFERENCES execution_logs(id) ON DELETE CASCADE,
      section_key TEXT NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL,
      char_count INTEGER NOT NULL,
      content TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (execution_id, section_key)
    )`,
  },

  // ── 票 A · 启动账本（server_boots）──────────────────────────────────────
  // 每次 server 启动追加一行进程身份，补上「重启了没有」之外的另一半：**换成了哪一版
  // 代码**。只追加、不更新/删除；消费面是 `query_db(table='server_boots')`。
  //
  // 类型口径：`git_dirty` 存 INTEGER 0/1（不存布尔文本），判据里的 `= 0` 才不会踩
  // 类型；探测失败写 NULL（未知 ≠ 干净）。`started_at` 由写入层生成 ISO 毫秒 UTC
  // （`repository/time.ts::nowIso`），故本表不带 `DEFAULT (datetime('now'))`（⑤-c）。
  //
  // 票号：店长派活单写的是 `ticket: 'A'`，但既有闸的票号形态是
  // `^[A-Z]{1,4}-?\d+$`（`migrations.test.ts`），`'A'` 会被当场拒。按「不放宽断言」
  // 的票面纪律，这里取 `'A-1'`（票 A 的第 1 条迁移），已在交付说明点名。
  {
    name: 'server_boots table (A 票启动账本)',
    ticket: 'A-1',
    sql: `CREATE TABLE IF NOT EXISTS server_boots (
      boot_id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      pid INTEGER NOT NULL,
      port INTEGER,
      cwd TEXT,
      module_file TEXT,
      mode TEXT,
      probe_mode INTEGER NOT NULL DEFAULT 0,
      git_root TEXT,
      git_sha TEXT,
      git_dirty INTEGER,
      dirty_summary TEXT,
      db_file TEXT,
      node_version TEXT
    )`,
  },

  // ── T1 · 分组两轴模型（分组管收纳 + 回收站管删除；spec `session-groups-trash`）──
  //
  // **一条多语句迁移**：建表 + 唯一索引 + 两列 + 三条索引 + 退役旧索引 + 旧归档迁组。
  // runner 把整条包在一个 `BEGIN IMMEDIATE` 里，任一句失败整体回滚（`db/index.ts`）。
  //
  // 归组数据迁移为什么也在这条里：它就是「旧归档 → 普通组『归档』」的同一件事，
  // 拆成两条会留下「表建好了、数据没迁」的中间态窗口（进程在两条之间崩 ⇒ 下次启动
  // 第二条照跑，但第一条已登记；拆分本身不增加可恢复性，只增加一个半成品态）。
  //
  // 时间口径：新列/新表一律 ISO 毫秒 UTC。`SQL_NOW_ISO` 是 SQL 侧此刻（条目正文被
  // checksum 冻结，插不了 JS 值）；**绝不**拿它和秒级的 `sessions.created_at/updated_at`
  // 同框比较——ISO 首位 `T` 恒大于秒级串的空格，比较会整片判反。
  //
  // **探针判据 = 整条效果是否已齐**：`ADD COLUMN` 没有 `IF NOT EXISTS`，一个「结构已齐
  // 但台账无行」的库（人工 SQL 补过 / 台账上船前的历史遗留 / 测试夹具）若真执行会
  // `duplicate column name` 永久拒启。探针只查**正向结构**（表、两列、四索引），刻意
  // **不查** `idx_sessions_active` 是否已不存在：查它就是「负向效果」，会让结构已齐的库
  // 因一条残留索引反复真执行、再撞 duplicate column。真实老库没有这些结构 ⇒ 探针 false
  // ⇒ 真执行；台账有行的库在探针之前就按 checksum 跳过了。
  {
    name: 'session_groups 表 + sessions.group_id/deleted_at + 活跃索引替换（T1 分组两轴）',
    ticket: 'T1',
    sql: `CREATE TABLE IF NOT EXISTS session_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      collapsed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_session_groups_name_live
      ON session_groups(name) WHERE deleted_at IS NULL;
    ALTER TABLE sessions ADD COLUMN group_id TEXT
      REFERENCES session_groups(id) ON DELETE SET NULL;
    ALTER TABLE sessions ADD COLUMN deleted_at TEXT;
    CREATE INDEX IF NOT EXISTS idx_sessions_group ON sessions(group_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_live
      ON sessions(updated_at DESC) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_sessions_trash
      ON sessions(deleted_at) WHERE deleted_at IS NOT NULL;
    DROP INDEX IF EXISTS idx_sessions_active;
    INSERT OR IGNORE INTO session_groups (id, name, collapsed, created_at, updated_at)
      SELECT 'legacy-archive', '归档', 1, ${SQL_NOW_ISO}, ${SQL_NOW_ISO}
      WHERE EXISTS (SELECT 1 FROM sessions WHERE archived_at IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM session_groups WHERE name = '归档' AND deleted_at IS NULL
        );
    UPDATE sessions
       SET group_id = (
         SELECT id FROM session_groups
          WHERE name = '归档' AND deleted_at IS NULL
          ORDER BY created_at, id LIMIT 1
       )
     WHERE archived_at IS NOT NULL
       AND group_id IS NULL`,
    verify: (db) =>
      tableSql(db, 'session_groups') !== undefined &&
      columnExists(db, 'sessions', 'group_id') &&
      columnExists(db, 'sessions', 'deleted_at') &&
      indexExists(db, 'ux_session_groups_name_live') &&
      indexExists(db, 'idx_sessions_group') &&
      indexExists(db, 'idx_sessions_live') &&
      indexExists(db, 'idx_sessions_trash'),
  },

  // ── 票 TR-1 · trace 孤儿洞补齐（retrieval_events / spans 的 execution_id FK）──
  //
  // 问题：段四/段五两段流水表只以 `execution_id` **文本列**挂在执行上，没有 FK。父执行行
  // 一删（`purgeMessageDependents` / 回退 / 清空会话都会删 `execution_logs`），这些子行
  // 不会随删，只静默变孤儿。dev 库实测存量 85 条 events + 718 条 spans（时间跨度约两个月）。
  //
  // **为什么先删再重建、顺序固定**：`rebuildTable` 收尾会跑 `foreign_key_check(本表)`，
  // 存量孤儿会让它拒建、server 直接拒启。故每条重建前必须有一条纯 SQL 的清孤儿条目。
  // 两类孤儿都按「父执行已不存在」判定——retrieval_queries/candidates 与 span_llm 由既有
  // 的 `ON DELETE CASCADE` 随父行删掉，本票不碰它们的定义。
  //
  // **为什么是 CASCADE 而不是 RESTRICT**：这两张表是**诊断流水**，不是业务实体。父执行
  // 被删时「保留子行」没有语义（没有任何页面能回指进一个不存在的执行），而 RESTRICT 会给
  // 既有删除路径新增一条阻塞边（删会话/回退/seed --reset 会从「删得掉」变成 500）。CASCADE
  // 正是「trace 全链只需一条 DELETE execution_logs」的机制来源。
  //
  // **刻意不动**：`session_id` / `agent_id`（查询便利列，非本票）、`spans.parent_span_id`
  // 的删除动作（自引用树内关系，NO ACTION 原样保留）、`purgeMessageDependents`（CASCADE 后
  // 显式删是双保险，改它等于把两条删除路径绑在一起）。
  //
  // 索引正文直接取基线条目原文（`baselineEntrySql`）：重建 = DROP + RENAME，索引随旧表
  // 消失，而建索引的迁移早已登记、不会重跑；抄一份正文就是同一批物体两份定义。
  {
    name: 'TR-1 清理 retrieval_events 孤儿（补 FK 前置）',
    ticket: 'TR-1',
    sql: `DELETE FROM retrieval_events
 WHERE NOT EXISTS (SELECT 1 FROM execution_logs el WHERE el.id = retrieval_events.execution_id)`,
  },
  rebuildMigration({
    name: 'rebuild retrieval_events（execution_id → execution_logs ON DELETE CASCADE）',
    ticket: 'TR-1',
    table: 'retrieval_events',
    // 列序与基线形状逐字一致，唯一改动是 `execution_id` 的 REFERENCES 子句。
    ddl: `CREATE TABLE IF NOT EXISTS retrieval_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      execution_id TEXT NOT NULL REFERENCES execution_logs(id) ON DELETE CASCADE,
      session_id TEXT,
      agent_id TEXT,
      task_id TEXT,
      created_at TEXT NOT NULL,
      threshold_max_distance REAL NOT NULL,
      param_top_k INTEGER NOT NULL,
      param_probe_n INTEGER,
      reason TEXT NOT NULL,
      retrieval_ms INTEGER,
      context_tokens INTEGER,
      budget_tokens INTEGER,
      truncated INTEGER,
      param_pool_n INTEGER
    );
    ${baselineEntrySql('idx_retrieval_events_execution')};
    ${baselineEntrySql('idx_retrieval_events_created')};
    ${baselineEntrySql('idx_retrieval_events_task')}`,
  }),
  {
    name: 'TR-1 清理 spans 孤儿（补 FK 前置）',
    ticket: 'TR-1',
    sql: `DELETE FROM spans
 WHERE NOT EXISTS (SELECT 1 FROM execution_logs el WHERE el.id = spans.execution_id)`,
  },
  rebuildMigration({
    name: 'rebuild spans（execution_id → execution_logs ON DELETE CASCADE）',
    ticket: 'TR-1',
    table: 'spans',
    // 列序与基线形状逐字一致；`parent_span_id REFERENCES spans(span_id)` 原样保留
    // （NO ACTION），只给 `execution_id` 补父执行 FK。
    ddl: `CREATE TABLE IF NOT EXISTS spans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      span_id TEXT NOT NULL UNIQUE,
      parent_span_id TEXT REFERENCES spans(span_id),
      chain_id TEXT,
      execution_id TEXT NOT NULL REFERENCES execution_logs(id) ON DELETE CASCADE,
      session_id TEXT,
      agent_id TEXT,
      name TEXT NOT NULL,
      operation_name TEXT,
      start_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL,
      error_type TEXT,
      error_message TEXT,
      item_count INTEGER
    );
    ${baselineEntrySql('idx_spans_execution')};
    ${baselineEntrySql('idx_spans_chain')};
    ${baselineEntrySql('idx_spans_start')};
    ${baselineEntrySql('idx_spans_name')}`,
  }),

  // ── 票 FD-1 · 前沿每日汇总（feed digest）──────────────────────────────
  //
  // 两张表分工：`feed_items` 是**条目实体**（同源 guid 唯一 ⇒ 跨天不重复收录），
  // `feed_digests` 是**每日汇总 + 每源成败快照**（`sources_json` 保留当日每源 ok/error，
  // 供页面顶部失败横幅读；不是派生自 items 的统计）。
  //
  // 时间列一律 ISO 毫秒 TEXT、**不挂 DEFAULT**（spec §4.2 ⑤-c：记录时间归写入层生成，
  // 漏传撞 NOT NULL 当场报错）。`published_at` 非空：**缺发布时间/时间非法的条目直接跳过、
  // 不入库**（不是用抓取时刻兜底——那会把旧条目伪装成今天，废掉 60 天收录闸门）。
  //
  // `digest_date` 是**首次收录日**：`ON CONFLICT(source_id, guid)` 只更新标题/摘要等
  // 内容列、不改它 ⇒ 已收录条目不会在后续日期的汇总里再出现（去重语义的落点）。
  // `UNIQUE(source_id, guid)` 的隐式索引名以 `sqlite_autoindex_` 开头，不计入
  // `sqlite_master` 的显式物体清单（migrations.test 的净增计数只数显式索引）。
  {
    name: 'feed_items table (前沿条目·同源 guid 去重)',
    ticket: 'FD-1',
    sql: `CREATE TABLE IF NOT EXISTS feed_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      source_name TEXT NOT NULL,
      guid TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      summary TEXT NOT NULL,
      published_at TEXT NOT NULL,
      digest_date TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      UNIQUE(source_id, guid)
    )`,
  },
  {
    name: 'idx_feed_items_digest_date',
    ticket: 'FD-1',
    sql: `CREATE INDEX IF NOT EXISTS idx_feed_items_digest_date ON feed_items(digest_date)`,
  },
  {
    name: 'feed_digests table (前沿每日汇总 + 每源成败快照)',
    ticket: 'FD-1',
    sql: `CREATE TABLE IF NOT EXISTS feed_digests (
      date TEXT PRIMARY KEY,
      generated_at TEXT NOT NULL,
      sources_json TEXT NOT NULL
    )`,
  },

  // ── 票 FD-2 · 热度快照 + 中文摘要 + 禁用源计数 ─────────────────────────
  //
  // 全部 `ADD COLUMN`，**不重建 FD-1 已提交的表**（方案 B，见 spec「摘要持久化」）。
  // 列语义：`summary` 仍是**源描述材料**（FD-1 列名沿用），`summary_zh` 才是生成产物；
  // `summary_status` 四态由列级 CHECK 兜底。`published_at` 保持 NOT NULL —— 缺时间的
  // 条目是「不入库」，不是「写 null」。
  //
  // `heat_*` 均可空：`heat_checked_at IS NULL` 表示「还没查过/查询失败」，
  // 重拉时只补查这一批；查过但无全等命中也要写 `heat_checked_at`（见 heat.ts）。
  {
    name: 'feed_items 热度快照 + 中文摘要列（FD-2）',
    ticket: 'FD-2',
    // 探针：结构已在（例如夹具库已带 FD-2 列但台账缺行）⇒ 只登记、不重跑 ADD COLUMN
    verify: (db) =>
      columnExists(db, 'feed_items', 'heat_points') &&
      columnExists(db, 'feed_items', 'heat_comments') &&
      columnExists(db, 'feed_items', 'heat_checked_at') &&
      columnExists(db, 'feed_items', 'summary_status') &&
      columnExists(db, 'feed_items', 'summary_zh'),
    sql: `ALTER TABLE feed_items ADD COLUMN heat_points INTEGER;
      ALTER TABLE feed_items ADD COLUMN heat_comments INTEGER;
      ALTER TABLE feed_items ADD COLUMN heat_checked_at TEXT;
      ALTER TABLE feed_items ADD COLUMN summary_status TEXT NOT NULL DEFAULT 'pending' CHECK (summary_status IN ('pending', 'ready', 'failed', 'empty'));
      ALTER TABLE feed_items ADD COLUMN summary_zh TEXT;`,
  },
  {
    name: 'feed_digests.disabled_count（FD-2）',
    ticket: 'FD-2',
    verify: (db) => columnExists(db, 'feed_digests', 'disabled_count'),
    sql: `ALTER TABLE feed_digests ADD COLUMN disabled_count INTEGER NOT NULL DEFAULT 0`,
  },
]

/**
 * runner 的唯一输入 = 基线集（盖 `baseline` 标记）+ 追加区（原样，不带标记）。
 *
 * 结构上就这么分：基线标记不靠逐条手写（41 条里漏一个就是一处静默跳过），而是由这个
 * 拼接点统一盖上——加进 `BASELINE_MIGRATIONS` 的必然是历史，加进 `APPENDED_MIGRATIONS`
 * 的必然走增量路径，没有第三种。
 */
export const MIGRATIONS: ReadonlyArray<Migration> = [
  ...BASELINE_MIGRATIONS.map((m): Migration => ({ ...m, baseline: true })),
  ...APPENDED_MIGRATIONS,
]
