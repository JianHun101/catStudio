/**
 * 汇总日期口径 —— **唯一实现点**（scheduler 与 route 共用，不各写一份）。
 *
 * 契约（店长派活单）：汇总日期 = **server 进程本地时区**日期，不是 UTC 日期。
 * 理由：用户在本地 00:00 前后点开页面，读到的应是「今天」；用 UTC 日期会让东八区
 * 早上 8 点前的汇总落到前一天，页面上的「今日」与人的日历对不上。
 *
 * `isValidDigestDate` 除了 `YYYY-MM-DD` 形状，还拒**不存在的日历日**
 * （`2026-02-30` / `2026-13-01`）：`new Date(Date.UTC(...))` 会把它们静默进位成
 * 另一天，接口若只按形状放行，就会用「3 月 2 日」的数据回答「2 月 30 日」的查询。
 */

/** 契约形状：`YYYY-MM-DD`（route 的 400 闸与 store 的日期键共用） */
export const DIGEST_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 本地时区日期串（`YYYY-MM-DD`） */
export function localDateString(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 形状 + 真实日历日双重校验（`2026-02-29` 在非闰年也拒） */
export function isValidDigestDate(value: string): boolean {
  if (!DIGEST_DATE_RE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const utc = new Date(Date.UTC(year, month - 1, day))
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  )
}
