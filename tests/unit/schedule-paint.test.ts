import { describe, expect, it } from 'vitest'

import { firstFullWeek, paintDates, repeatWeekPattern } from '@/modules/performance/domain/schedule'

describe('カレンダーをなぞって選ぶ', () => {
  it('外れている日から始めると、なぞった日がすべて付く（付いている日はそのまま）', () => {
    const before = new Set(['2026-12-02'])
    const after = paintDates(before, ['2026-12-01', '2026-12-02', '2026-12-03'], 'add')
    expect([...after].sort()).toEqual(['2026-12-01', '2026-12-02', '2026-12-03'])
    expect([...before]).toEqual(['2026-12-02'])
  })

  it('付いている日から始めると、なぞった日がすべて外れる', () => {
    const after = paintDates(new Set(['2026-12-01', '2026-12-02', '2026-12-05']), ['2026-12-01', '2026-12-02'], 'remove')
    expect([...after]).toEqual(['2026-12-05'])
  })

  it('変わらないときは同じ集まりを返す', () => {
    const before = new Set(['2026-12-01'])
    expect(paintDates(before, ['2026-12-01'], 'add')).toBe(before)
    expect(paintDates(before, ['2026-12-09'], 'remove')).toBe(before)
  })
})

describe('1 週目の曜日をくり返す', () => {
  it('最初の月曜〜日曜がそろった週', () => {
    // 2026-12-01 は火曜。そろった最初の週は 7 日（月）〜 13 日（日）
    expect(firstFullWeek(2026, 12)).toEqual([
      '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13',
    ])
    // 2026-06-01 は月曜
    expect(firstFullWeek(2026, 6)[0]).toBe('2026-06-01')
    // 2027-02（28 日）も必ず 7 日ある
    expect(firstFullWeek(2027, 2)).toHaveLength(7)
  })

  it('見本の週で選んだ曜日（月・水・土）を月全体に置き換える', () => {
    const week = firstFullWeek(2026, 12)
    const selected = new Set(['2026-12-07', '2026-12-09', '2026-12-12', '2026-12-25'])
    const dates = repeatWeekPattern(selected, week, 2026, 12)
    expect(dates).toContain('2026-12-02') // 水
    expect(dates).toContain('2026-12-28') // 月
    expect(dates).not.toContain('2026-12-25') // 金（見本の週で選んでいない曜日は外れる）
    expect(dates).toHaveLength(13)
  })

  it('見本の週で何も選んでいなければ空', () => {
    expect(repeatWeekPattern(new Set(['2026-12-01']), firstFullWeek(2026, 12), 2026, 12)).toEqual([])
  })
})
