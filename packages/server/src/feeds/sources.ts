/**
 * 前沿订阅源配置（票 FD-1）。
 *
 * **单一事实源 = `sources.json`**：增删源只改 JSON，不改代码。JSON 在模块加载期解析、
 * 校验一遍——**非法配置启动即抛**（不是启动后某次抓取才失败）。三条硬校验：
 * 1. 至少一个源；2. `id` 唯一（去重/状态回填都以它为键）；3. URL 必须是 http(s)。
 *
 * `disabled: true` 是**保留槽位**：不参与抓取、不进入汇总的 `sources[]`。当前用它标记
 * 本机网络实测 403 的 arXiv cs.CV（见 `docs/run/feed-digest/spec.md` 的源可达性记录）——
 * 保留配置而不是删掉，是为了换网络/源恢复时只改一个布尔值。
 *
 * 为什么用 `import ... with { type: 'json' }` 而不是 `readFileSync`：server 构建走
 * `tsc`（`outDir: ./dist`），JSON 被 import 时 tsc 会一并产出到 `dist` 的同一相对路径；
 * 只用 `readFileSync` 的话产物里没有这份 JSON，构建版启动即崩。
 */
import { z } from 'zod'
import rawSources from './sources.json' with { type: 'json' }

/** 单源配置。`id` 是稳定键（状态快照、去重前缀都用它），只允许小写 kebab-case。 */
export const FeedSourceSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'id 只允许小写字母/数字/连字符'),
  name: z.string().min(1),
  url: z.string().url(),
  /** 同一 feed 的镜像地址；直连失败才尝试，`sources[].via` 记录实际通道 */
  mirror: z.string().url().optional(),
  /** 单源超时覆盖（毫秒）；不配走 `FEED_FETCH_TIMEOUT_MS`。arXiv 实测 12s，不能用统一 10s */
  timeoutMs: z.number().int().positive().optional(),
  disabled: z.boolean().optional(),
})

export type FeedSource = z.infer<typeof FeedSourceSchema>

/**
 * 解析并校验源清单。抛错即**拒绝启动**（调用点 `FEED_SOURCES` 在模块加载期执行）。
 *
 * 拆成独立函数是为了测试能喂非法样本——不测真实 `sources.json` 之外还得改文件。
 */
export function parseFeedSources(input: unknown): FeedSource[] {
  const result = z.array(FeedSourceSchema).min(1).safeParse(input)
  if (!result.success) {
    const detail = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}：${i.message}`)
      .join('；')
    throw new Error(`[feeds] sources.json 配置非法：${detail}`)
  }

  const ids = new Set<string>()
  for (const source of result.data) {
    if (!/^https?:\/\//i.test(source.url)) {
      throw new Error(`[feeds] sources.json 配置非法：源「${source.id}」的 URL 不是 http(s)`)
    }
    if (source.mirror !== undefined && !/^https?:\/\//i.test(source.mirror)) {
      throw new Error(`[feeds] sources.json 配置非法：源「${source.id}」的 mirror 不是 http(s)`)
    }
    if (ids.has(source.id)) {
      throw new Error(`[feeds] sources.json 配置非法：源 id 重复「${source.id}」`)
    }
    ids.add(source.id)
  }
  return result.data
}

/** 模块加载即校验：配置坏了启动就炸，不留到第一次抓取。 */
export const FEED_SOURCES: ReadonlyArray<FeedSource> = parseFeedSources(rawSources)

/** 参与抓取的源（`disabled !== true`）。disabled 源不进入汇总状态，也不发起请求。 */
export function enabledFeedSources(
  sources: ReadonlyArray<FeedSource> = FEED_SOURCES
): FeedSource[] {
  return sources.filter((s) => s.disabled !== true)
}

/** `disabled:true` 的源数（顶层 `disabledCount` 的当前配置值；不进 `sources[]`） */
export function disabledFeedSourceCount(sources: ReadonlyArray<FeedSource> = FEED_SOURCES): number {
  return sources.filter((s) => s.disabled === true).length
}
