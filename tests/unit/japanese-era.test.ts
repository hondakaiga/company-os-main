import { describe, expect, it } from 'vitest'

import { japaneseEraOf, joinDate, splitDate } from '@/modules/shared/domain/japanese-era'

describe('和暦', () => {
  it('西暦の年に和暦を添える', () => {
    expect(japaneseEraOf(1990)).toBe('平成2')
    expect(japaneseEraOf(1975)).toBe('昭和50')
    expect(japaneseEraOf(2026)).toBe('令和8')
    expect(japaneseEraOf(1920)).toBe('大正9')
  })

  it('改元の年は両方を出す', () => {
    expect(japaneseEraOf(1989)).toBe('昭和64・平成元')
    expect(japaneseEraOf(2019)).toBe('平成31・令和元')
    expect(japaneseEraOf(1926)).toBe('大正15・昭和元')
  })
})

describe('年・月・日', () => {
  it('分けて、そろえば戻す', () => {
    expect(splitDate('1990-04-01')).toEqual({ year: 1990, month: 4, day: 1 })
    expect(splitDate(null)).toBeNull()
    expect(joinDate(1990, 4, 1)).toBe('1990-04-01')
  })

  it('そろわない・無い日は空にする（未登録のまま）', () => {
    expect(joinDate(1990, null, 1)).toBe('')
    expect(joinDate(2023, 2, 29)).toBe('')
    expect(joinDate(2024, 2, 29)).toBe('2024-02-29')
  })
})
