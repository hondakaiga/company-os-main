import { describe, expect, it } from 'vitest'

import type { StandardHistoryEntry } from '@/modules/payroll/domain/eligibility'
import {
  findChangeCandidates,
  groupByPayMonth,
  healthGradeOf,
  regularYearOf,
  reviewRegular,
  reviewStandard,
  type RemunerationSlip,
  type ReviewInput,
} from '@/modules/payroll/domain/standard-review'
import { monthIndex } from '@/modules/payroll/domain/rates'

/** 毎月 25 日払いの給与明細書 */
function slip(year: number, month: number, base: number, extra: Partial<{ overtime: number; commute: number; reimburse: number; days: number }> = {}): RemunerationSlip {
  const earnings = [{ name: '基本給', amount: base }]
  if (extra.overtime !== undefined) earnings.push({ name: '時間外手当', amount: extra.overtime })
  if (extra.commute !== undefined) earnings.push({ name: '通勤手当', amount: extra.commute })
  if (extra.reimburse !== undefined) earnings.push({ name: '立替精算', amount: extra.reimburse })
  return {
    payDate: `${year}-${String(month).padStart(2, '0')}-25`,
    earnings,
    ...(extra.days !== undefined ? { workDays: extra.days } : {}),
  }
}

function input(slips: RemunerationSlip[], over: Partial<ReviewInput> = {}): ReviewInput {
  return {
    slips,
    history: [],
    standardMonthly: null,
    socialAcquiredOn: '2020-04-01',
    socialLostOn: null,
    today: { year: 2026, month: 10 },
    ...over,
  }
}

const H = (year: number, month: number, amount: number, reason: StandardHistoryEntry['reason'] = 'regular'): StandardHistoryEntry => ({
  from: { year, month },
  amount,
  reason,
})

describe('報酬・固定的賃金・支払基礎日数', () => {
  it('通勤手当は報酬にも固定的賃金にも入り、立替精算はどちらにも入らない。時間外は報酬だけ', () => {
    const months = groupByPayMonth([slip(2026, 4, 300000, { overtime: 20000, commute: 10000, reimburse: 5000, days: 20 })])
    const april = months.get(monthIndex(2026, 4))!
    expect(april.remuneration).toBe(330000)
    expect(april.fixed).toBe(310000)
    expect(april.baseDays).toBe(20)
    expect(april.counted).toBe(true)
  })

  it('同じ月に 2 枚払えば足す。有給休暇は支払基礎日数に入る', () => {
    const months = groupByPayMonth([
      { payDate: '2026-05-10', earnings: [{ name: '基本給', amount: 100000 }], workDays: 8, paidLeaveDays: 2 },
      { payDate: '2026-05-25', earnings: [{ name: '基本給', amount: 120000 }], workDays: 9 },
    ])
    const may = months.get(monthIndex(2026, 5))!
    expect(may.remuneration).toBe(220000)
    expect(may.baseDays).toBe(19)
    expect(may.counted).toBe(true)
  })

  it('勤怠が無い月は不明として平均に入れ、17 日未満の月は入れない', () => {
    const months = groupByPayMonth([slip(2026, 4, 300000), slip(2026, 5, 300000, { days: 16 })])
    expect(months.get(monthIndex(2026, 4))!.baseDays).toBeNull()
    expect(months.get(monthIndex(2026, 4))!.counted).toBe(true)
    expect(months.get(monthIndex(2026, 5))!.counted).toBe(false)
  })

  it('等級', () => {
    expect(healthGradeOf(58000)).toBe(1)
    expect(healthGradeOf(300000)! - healthGradeOf(260000)!).toBe(2)
    expect(healthGradeOf(123456)).toBeNull()
  })
})

describe('定時決定', () => {
  it('7 月を過ぎていればその年、まだなら前の年', () => {
    expect(regularYearOf({ year: 2026, month: 7 })).toBe(2026)
    expect(regularYearOf({ year: 2026, month: 6 })).toBe(2025)
  })

  it('4〜6 月の報酬の平均（1 円未満切り捨て）で決め、9 月から使う', () => {
    const result = reviewRegular(
      input([
        slip(2026, 4, 300000, { commute: 10000, reimburse: 5000, days: 20 }),
        slip(2026, 5, 310000, { commute: 10000, days: 20 }),
        slip(2026, 6, 320000, { commute: 10001, days: 20 }),
      ], { history: [H(2025, 9, 300000)] }),
      [],
    )
    expect(result.kind).toBe('decided')
    if (result.kind !== 'decided') return
    expect(result.average).toBe(320000) // (310000 + 320000 + 330001) / 3 = 320000.33…
    expect(result.next).toBe(320000)
    expect(result.previous).toBe(300000)
    expect(result.from).toEqual({ year: 2026, month: 9 })
    expect(result.registered).toBeNull()
  })

  it('支払基礎日数が 17 日未満の月は除いて平均する', () => {
    const result = reviewRegular(
      input([slip(2026, 4, 300000, { days: 20 }), slip(2026, 5, 100000, { days: 8 }), slip(2026, 6, 320000, { days: 20 })]),
      [],
    )
    expect(result.kind === 'decided' && result.average).toBe(310000)
  })

  it('6 月 1 日以降に資格を取った人は対象外', () => {
    const result = reviewRegular(input([slip(2026, 6, 300000)], { socialAcquiredOn: '2026-06-01' }), [])
    expect(result.kind).toBe('excluded')
  })

  it('7 月 1 日より前に資格を失った人は対象外', () => {
    const result = reviewRegular(input([slip(2026, 4, 300000)], { socialLostOn: '2026-06-30' }), [])
    expect(result.kind).toBe('excluded')
  })

  it('7〜9 月に随時改定がある人は対象外（登録済みの履歴でも、候補でも）', () => {
    const slips = [slip(2026, 4, 300000), slip(2026, 5, 300000), slip(2026, 6, 300000)]
    expect(reviewRegular(input(slips, { history: [H(2026, 8, 300000, 'change')] }), []).kind).toBe('excluded')
  })

  it('17 日以上の月が無ければ、それまでの額のまま', () => {
    const result = reviewRegular(
      input([slip(2026, 4, 100000, { days: 5 })], { standardMonthly: 280000 }),
      [],
    )
    expect(result.kind).toBe('keep')
    expect(result.kind === 'keep' && result.previous).toBe(280000)
  })

  it('同じ月から始まる履歴があれば「登録済み」として返す', () => {
    const result = reviewRegular(
      input([slip(2026, 4, 300000), slip(2026, 5, 300000), slip(2026, 6, 300000)], { history: [H(2026, 9, 300000)] }),
      [],
    )
    expect(result.kind === 'decided' && result.registered?.amount).toBe(300000)
  })
})

describe('随時改定', () => {
  const before = [slip(2025, 10, 250000, { days: 20 }), slip(2025, 11, 250000, { days: 20 }), slip(2025, 12, 250000, { days: 20 })]
  const history = [H(2025, 9, 260000)]

  it('固定的賃金が上がり、3 か月の平均が 2 等級以上違えば、4 か月目から改定の候補', () => {
    const { candidates } = findChangeCandidates(
      input([...before, slip(2026, 1, 290000, { days: 20 }), slip(2026, 2, 290000, { days: 20 }), slip(2026, 3, 290000, { days: 20 })], {
        history,
        today: { year: 2026, month: 4 },
      }),
    )
    expect(candidates).toHaveLength(1)
    const [candidate] = candidates
    expect(candidate!.changedIn).toEqual({ year: 2026, month: 1 })
    expect(candidate!.direction).toBe('up')
    expect(candidate!.previous).toBe(260000)
    expect(candidate!.next).toBe(300000)
    expect(candidate!.gradeDiff).toBe(2)
    expect(candidate!.from).toEqual({ year: 2026, month: 4 })
  })

  it('平均には時間外手当も入る（固定的賃金の変化は小さくても、2 等級以上なら候補）', () => {
    const { candidates } = findChangeCandidates(
      input(
        [
          ...before,
          slip(2026, 1, 255000, { overtime: 40000, days: 20 }),
          slip(2026, 2, 255000, { overtime: 40000, days: 20 }),
          slip(2026, 3, 255000, { overtime: 40000, days: 20 }),
        ],
        { history },
      ),
    )
    expect(candidates.map((item) => item.next)).toEqual([300000])
  })

  it('差が 1 等級なら改定しない', () => {
    const { candidates, skipped } = findChangeCandidates(
      input([...before, slip(2026, 1, 270000), slip(2026, 2, 270000), slip(2026, 3, 270000)], { history }),
    )
    expect(candidates).toHaveLength(0)
    expect(skipped[0]!.reason).toContain('2 等級未満')
  })

  it('固定的賃金が上がったのに平均が下がったら改定しない', () => {
    const { candidates, skipped } = findChangeCandidates(
      input(
        [
          slip(2025, 12, 250000, { overtime: 100000 }),
          slip(2026, 1, 260000),
          slip(2026, 2, 260000),
          slip(2026, 3, 200000 + 10000),
        ],
        { history: [H(2025, 9, 340000)] },
      ),
    )
    expect(candidates).toHaveLength(0)
    expect(skipped.some((item) => item.reason.includes('上がった'))).toBe(true)
  })

  it('3 か月のうち 17 日未満の月があれば対象にならない', () => {
    const { candidates, skipped } = findChangeCandidates(
      input([...before, slip(2026, 1, 320000, { days: 20 }), slip(2026, 2, 320000, { days: 10 }), slip(2026, 3, 320000, { days: 20 })], {
        history,
      }),
    )
    expect(candidates).toHaveLength(0)
    expect(skipped[0]!.reason).toContain('17 日未満')
  })

  it('3 か月そろっていなければ、待つ', () => {
    const { candidates, skipped } = findChangeCandidates(
      input([...before, slip(2026, 1, 320000), slip(2026, 2, 320000)], { history, today: { year: 2026, month: 3 } }),
    )
    expect(candidates).toHaveLength(0)
    expect(skipped[0]!.reason).toContain('まだそろっていません')
  })

  it('それまでの額が無ければ比べない（履歴が無ければ登録した 1 つの値と比べる）', () => {
    const slips = [...before, slip(2026, 1, 320000), slip(2026, 2, 320000), slip(2026, 3, 320000)]
    expect(findChangeCandidates(input(slips)).candidates).toHaveLength(0)
    expect(findChangeCandidates(input(slips, { standardMonthly: 260000 })).candidates[0]!.next).toBe(320000)
  })

  it('4 か月目が 7〜9 月なら、その年の定時決定は行わない', () => {
    const result = reviewStandard(
      input(
        [
          slip(2026, 3, 250000),
          slip(2026, 4, 320000),
          slip(2026, 5, 320000),
          slip(2026, 6, 320000),
        ],
        { history },
      ),
    )
    expect(result.changes[0]!.from).toEqual({ year: 2026, month: 7 })
    expect(result.regular.kind).toBe('excluded')
  })
})
