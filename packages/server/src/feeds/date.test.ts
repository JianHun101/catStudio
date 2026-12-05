import { describe, it, expect } from 'vitest'
import { DIGEST_DATE_RE, isValidDigestDate, localDateString } from './date.js'

describe('feeds/date', () => {
  it('localDateString 用本地时区的年月日（不转 UTC）', () => {
    // 本地时间 2026-12-05 00:30：UTC 可能仍是 12-04，本函数必须给 12-05
    expect(localDateString(new Date(2026, 11, 5, 0, 30, 0))).toBe('2026-12-05')
    expect(localDateString(new Date(2026, 0, 1, 23, 59, 0))).toBe('2026-01-01')
  })

  it('DIGEST_DATE_RE 只认固定宽度 YYYY-MM-DD', () => {
    expect(DIGEST_DATE_RE.test('2026-12-05')).toBe(true)
    expect(DIGEST_DATE_RE.test('2026-12-5')).toBe(false)
    expect(DIGEST_DATE_RE.test('2026/12/05')).toBe(false)
  })

  it('isValidDigestDate 拒绝不存在的日历日（不让 Date 静默进位）', () => {
    expect(isValidDigestDate('2026-12-05')).toBe(true)
    expect(isValidDigestDate('2024-02-29')).toBe(true)
    expect(isValidDigestDate('2026-02-29')).toBe(false)
    expect(isValidDigestDate('2026-02-30')).toBe(false)
    expect(isValidDigestDate('2026-13-01')).toBe(false)
    expect(isValidDigestDate('2026-00-10')).toBe(false)
    expect(isValidDigestDate('2026-12-05T00:00:00Z')).toBe(false)
  })
})
