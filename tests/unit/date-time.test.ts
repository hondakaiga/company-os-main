import { describe, expect, it } from 'vitest'

import { formatJstMinute, formatJstShortMinute, formatJstTime } from '@/modules/shared/domain/date-time'

describe('日時の表示（日本時間・分まで）', () => {
  it('秒は出さない', () => {
    expect(formatJstMinute('2026-11-06T12:03:45Z')).toBe('2026/11/06 21:03')
    expect(formatJstShortMinute('2026-11-06T12:03:45Z')).toBe('11/06 21:03')
    expect(formatJstTime('2026-11-06T12:03:59.999Z')).toBe('21:03')
  })

  it('日本時間で日付が変わる', () => {
    expect(formatJstMinute('2026-11-06T15:05:00Z')).toBe('2026/11/07 00:05')
    expect(formatJstTime('2026-11-06T15:00:00Z')).toBe('00:00')
  })

  it('空・壊れた値は —', () => {
    expect(formatJstMinute(null)).toBe('—')
    expect(formatJstShortMinute('x')).toBe('—')
    expect(formatJstTime(null)).toBe('—')
  })
})
