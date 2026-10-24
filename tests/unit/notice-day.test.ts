import { describe, expect, it } from 'vitest'

import { jstDayRangeIso } from '@/modules/performance/domain/notice-day'

describe('実績のお知らせの「その日」（日本時間）', () => {
  it('日本時間の 0 時〜翌 0 時を UTC で返す', () => {
    expect(jstDayRangeIso('2026-10-25')).toEqual({
      from: '2026-10-24T15:00:00.000Z',
      to: '2026-10-25T15:00:00.000Z',
    })
  })

  it('月・年をまたいでも正しい', () => {
    expect(jstDayRangeIso('2027-01-01')).toEqual({
      from: '2026-12-31T15:00:00.000Z',
      to: '2027-01-01T15:00:00.000Z',
    })
  })

  it('形の違う日付は null', () => {
    expect(jstDayRangeIso('2026/10/25')).toBeNull()
    expect(jstDayRangeIso('')).toBeNull()
  })
})
