/**
 * 摘要提示词与请求体（票 FD-1-S2，摘要契约的**唯一模板源**）。
 *
 * 可证伪边界：
 * - `buildSummaryRequest` 的返回值只含 `title` / `sourceDescription` / `sourceName` /
 *   `promptVersion` —— 不含任何记忆、检索、会话字段（单测对对象做快照，变更即需审查）；
 * - 模板常量本身入库并快照，必须含「只依据给定材料」与 `[材料不足]` 哨兵；
 * - `sourceDescription` 的材料来自 `feed_items.summary` 列（清洗、截 400 字后），
 *   **不是** API 的 `items[].summary`（那是 `summary_zh` 产物）。
 */
import { SUMMARY_MATERIAL_MAX_CHARS } from './parse.js'

/** 模板版本号：请求体快照的一部分，改模板必须升版本 */
export const SUMMARY_PROMPT_VERSION = 'feed-summary-v2'

/** 材料不足哨兵：模型原样输出即按 `empty` 处理，不把哨兵写进页面 */
export const INSUFFICIENT_MATERIAL_SENTINEL = '[材料不足]'

export const SUMMARY_SYSTEM_PROMPT = `你是前沿信息的搬运工，不是评论员。
只依据下面给出的「标题 + 源描述材料」写一段简体中文摘要，不检索、不补充材料里没有的事实。
规则：
1. 只依据给定材料；材料不足就只输出 ${INSUFFICIENT_MATERIAL_SENTINEL}，不要推测、不要补全。
2. 输出不超过 120 个汉字，单段，不要 Markdown、不要列表、不要标题。
3. 不要写「本文」「作者认为」这类套话，直接陈述事实。
4. 保留专有名词与模型名原文，不要翻译人名/公司名/模型名。
5. 人名、职务、机构只能照抄材料：材料没有明说的归属关系（谁是哪家公司 CEO、谁是谁的父亲）不要补全，宁可不写。`

export interface SummaryRequest {
  title: string
  /** 落库材料（`feed_items.summary`），已清洗、截断；这里再钳一次上限防御调用方 */
  sourceDescription: string
  sourceName: string
  promptVersion: string
}

/** 构造请求体；这是**可快照**的边界，任何新字段都意味着摘要输入越界 */
export function buildSummaryRequest(item: {
  title: string
  sourceName: string
  summary: string
}): SummaryRequest {
  return {
    title: item.title,
    sourceDescription: Array.from(item.summary).slice(0, SUMMARY_MATERIAL_MAX_CHARS).join(''),
    sourceName: item.sourceName,
    promptVersion: SUMMARY_PROMPT_VERSION,
  }
}

/** 拼成给模型的 user 消息（只由请求体三个字段组成，无隐藏上下文） */
export function buildSummaryUserMessage(request: SummaryRequest): string {
  return [
    `标题：${request.title}`,
    `来源：${request.sourceName}`,
    `材料：${request.sourceDescription}`,
  ].join('\n')
}
