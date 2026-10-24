import { describe, expect, it } from 'vitest'

import {
  EMPTY_PAYROLL_PROFILE,
  calculatePayroll,
  type PayrollCompany,
  type PayrollInput,
  type PayrollProfile,
} from '@/modules/payroll/domain/calculate'
import { commuteLimit, vehicleLimit } from '@/modules/payroll/domain/commute'
import {
  leaveExemption,
  residentTaxMonths,
  residentTaxSlot,
  socialMembership,
  standardFor,
} from '@/modules/payroll/domain/eligibility'
import {
  parseLeavesInput,
  parseResidentTaxInput,
  parseStandardHistoryInput,
  readLeaves,
  readResidentTaxTable,
  readStandardHistory,
  writeStandardHistory,
} from '@/modules/payroll/domain/profile-json'

const TOKYO: PayrollCompany = {
  prefecture: 'tokyo',
  healthRatePercent: null,
  careRatePercent: null,
  employmentBusiness: 'general',
  collection: 'next_month',
}

const EMPLOYEE: PayrollProfile = {
  ...EMPTY_PAYROLL_PROFILE,
  birthDate: '1990-01-15',
  socialInsurance: true,
  employmentInsurance: true,
  standardMonthly: 300000,
}

// 10 月 25 日払い・翌月徴収 → 9 月分の保険料
const OCTOBER: PayrollInput = { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-10-25', year: 2026, month: 10 }

function lines(result: ReturnType<typeof calculatePayroll>): Record<string, number> {
  if (!result.ok) throw new Error(result.message)
  return Object.fromEntries(result.deductions.map((line) => [line.name, line.amount]))
}

describe('通勤手当の非課税限度額', () => {
  it('車などは片道距離の区分（令和7年4月以後の表）', () => {
    expect(vehicleLimit(1.9, '2026-03-25')).toBe(0)
    expect(vehicleLimit(2, '2026-03-25')).toBe(4200)
    expect(vehicleLimit(12, '2026-03-25')).toBe(7300)
    expect(vehicleLimit(70, '2026-03-25')).toBe(38700) // 65km 以上の区分はまだ無い
  })

  it('令和8年4月以後は 65km 以上の区分が増える', () => {
    expect(vehicleLimit(70, '2026-04-25')).toBe(45700)
    expect(vehicleLimit(100, '2026-04-25')).toBe(66400)
    expect(vehicleLimit(54.9, '2026-04-25')).toBe(32300)
  })

  it('令和7年4月より前の支払日は表が無い', () => {
    expect(vehicleLimit(10, '2025-03-25')).toBeNull()
  })

  it('電車・バスは運賃等の額（上限 15 万円）', () => {
    const base = { distanceKm: null, parkingMonthly: 0 }
    expect(commuteLimit({ ...base, method: 'transit', transitMonthly: 12000 }, '2026-10-25')).toMatchObject({ ok: true, limit: 12000 })
    expect(commuteLimit({ ...base, method: 'transit', transitMonthly: 200000 }, '2026-10-25')).toMatchObject({ ok: true, limit: 150000 })
  })

  it('駐車場の料金は令和8年4月以後、2km 以上で 5,000 円まで足せる', () => {
    const car = { method: 'vehicle' as const, distanceKm: 12, transitMonthly: 0, parkingMonthly: 8000 }
    expect(commuteLimit(car, '2026-10-25')).toMatchObject({ ok: true, limit: 7300 + 5000 })
    expect(commuteLimit(car, '2026-03-25')).toMatchObject({ ok: true, limit: 7300 })
    expect(commuteLimit({ ...car, distanceKm: 1 }, '2026-10-25')).toMatchObject({ ok: true, limit: 0 })
  })

  it('併用は運賃等 ＋ 距離の区分（上限 15 万円）', () => {
    const both = { method: 'both' as const, distanceKm: 3, transitMonthly: 10000, parkingMonthly: 0 }
    expect(commuteLimit(both, '2026-10-25')).toMatchObject({ ok: true, limit: 14200 })
    expect(commuteLimit({ ...both, transitMonthly: 149000 }, '2026-10-25')).toMatchObject({ ok: true, limit: 150000 })
  })

  it('車なのに距離が無ければ止める', () => {
    expect(commuteLimit({ method: 'vehicle', distanceKm: null, transitMonthly: 0, parkingMonthly: 0 }, '2026-10-25').ok).toBe(false)
  })

  it('限度額を超えた通勤手当は所得税の対象になる', () => {
    const profile = { ...EMPLOYEE, commute: { method: 'vehicle' as const, distanceKm: 5, transitMonthly: 0, parkingMonthly: 0 } }
    const within = lines(calculatePayroll({ ...OCTOBER, gross: 304200, commute: 4200 }, profile, TOKYO))
    const over = calculatePayroll({ ...OCTOBER, gross: 310000, commute: 10000 }, profile, TOKYO)
    // 限度額を超える 5,800 円が所得税の対象に入るので、所得税が増える
    expect(lines(over)['所得税']!).toBeGreaterThan(within['所得税']!)
    expect(over.ok && over.basis.some((line) => line.includes('5,800 円は所得税の対象'))).toBe(true)
  })
})

describe('資格の取得・喪失', () => {
  it('取得日の月からかかり、喪失日の月からかからない', () => {
    expect(socialMembership({ year: 2026, month: 3 }, '2026-04-01', null).covered).toBe(false)
    expect(socialMembership({ year: 2026, month: 4 }, '2026-04-20', null).covered).toBe(true)
    // 3/31 退職 → 喪失日 4/1 → 3 月分までかかる
    expect(socialMembership({ year: 2026, month: 3 }, null, '2026-04-01').covered).toBe(true)
    expect(socialMembership({ year: 2026, month: 4 }, null, '2026-04-01').covered).toBe(false)
    // 3/30 退職 → 喪失日 3/31 → 3 月分はかからない
    expect(socialMembership({ year: 2026, month: 3 }, null, '2026-03-31').covered).toBe(false)
  })

  it('同じ月に取って失ったら、その月はかかる（同月得喪）', () => {
    const result = socialMembership({ year: 2026, month: 5 }, '2026-05-10', '2026-05-25')
    expect(result.covered).toBe(true)
  })

  it('資格の無い月は社会保険料を出さず、雇用保険・所得税は出す', () => {
    // 10/25 払い・翌月徴収 → 9 月分。10/1 に取得した人には 9 月分がかからない
    const result = lines(calculatePayroll(OCTOBER, { ...EMPLOYEE, socialAcquiredOn: '2026-10-01' }, TOKYO))
    expect(result['健康保険料']).toBeUndefined()
    expect(result['厚生年金保険料']).toBeUndefined()
    expect(result['雇用保険料']).toBeGreaterThan(0)
    expect(result['所得税']).toBeGreaterThan(0)
  })

  it('退職が近いと、2 か月分の徴収の注意を出す', () => {
    const result = calculatePayroll(OCTOBER, { ...EMPLOYEE, socialLostOn: '2026-11-01' }, TOKYO)
    expect(result.ok && result.warnings.some((line) => line.includes('2 か月分'))).toBe(true)
  })
})

describe('産前産後休業・育児休業', () => {
  it('始めた月から、終わった日の翌日の月の前月まで免除', () => {
    const leave = [{ kind: 'maternity' as const, startsOn: '2026-05-10', endsOn: '2026-08-31' }]
    expect(leaveExemption({ year: 2026, month: 4 }, leave)).toBeNull()
    expect(leaveExemption({ year: 2026, month: 5 }, leave)).not.toBeNull()
    expect(leaveExemption({ year: 2026, month: 8 }, leave)).not.toBeNull() // 8/31 終了 → 翌日 9/1 → 8 月まで
    expect(leaveExemption({ year: 2026, month: 9 }, leave)).toBeNull()
  })

  it('月の途中で終わると、その月はかかる', () => {
    const leave = [{ kind: 'childcare' as const, startsOn: '2026-05-01', endsOn: '2026-08-20' }]
    expect(leaveExemption({ year: 2026, month: 7 }, leave)).not.toBeNull()
    expect(leaveExemption({ year: 2026, month: 8 }, leave)).toBeNull()
  })

  it('育児休業: 同じ月で 14 日以上なら免除、13 日なら免除しない', () => {
    expect(leaveExemption({ year: 2026, month: 6 }, [{ kind: 'childcare', startsOn: '2026-06-01', endsOn: '2026-06-14' }])).not.toBeNull()
    expect(leaveExemption({ year: 2026, month: 6 }, [{ kind: 'childcare', startsOn: '2026-06-01', endsOn: '2026-06-13' }])).toBeNull()
    // 産前産後休業には 14 日の決まりは無い
    expect(leaveExemption({ year: 2026, month: 6 }, [{ kind: 'maternity', startsOn: '2026-06-01', endsOn: '2026-06-20' }])).toBeNull()
  })

  it('終了日が未定なら、始めた月からずっと免除', () => {
    expect(leaveExemption({ year: 2027, month: 3 }, [{ kind: 'childcare', startsOn: '2026-06-01', endsOn: null }])).not.toBeNull()
  })

  it('免除の月は社会保険料を出さないが、雇用保険料は出す', () => {
    const profile = { ...EMPLOYEE, leaves: [{ kind: 'childcare' as const, startsOn: '2026-09-01', endsOn: null }] }
    const result = lines(calculatePayroll(OCTOBER, profile, TOKYO))
    expect(result['健康保険料']).toBeUndefined()
    expect(result['厚生年金保険料']).toBeUndefined()
    expect(result['雇用保険料']).toBe(1500)
  })
})

describe('標準報酬月額の履歴', () => {
  const history = [
    { from: { year: 2026, month: 4 }, amount: 280000, reason: 'acquisition' as const },
    { from: { year: 2026, month: 9 }, amount: 320000, reason: 'regular' as const },
  ]

  it('対象月に効いている値を使う', () => {
    expect(standardFor({ year: 2026, month: 3 }, history)).toBeNull()
    expect(standardFor({ year: 2026, month: 8 }, history)?.amount).toBe(280000)
    expect(standardFor({ year: 2026, month: 9 }, history)?.amount).toBe(320000)
  })

  it('計算でも、履歴が単独の登録値より優先される', () => {
    // 9 月分の保険料 → 定時決定の 320,000 円。320,000 × 9.85% ÷ 2 = 15,760
    const result = calculatePayroll(OCTOBER, { ...EMPLOYEE, standardMonthly: 300000, standardHistory: history }, TOKYO)
    expect(lines(result)['健康保険料']).toBe(15760)
    expect(result.ok && result.basis.some((line) => line.includes('定時決定'))).toBe(true)
  })
})

describe('役員・非居住者', () => {
  it('役員は雇用保険料がかからない', () => {
    const result = calculatePayroll(OCTOBER, { ...EMPLOYEE, isOfficer: true }, TOKYO)
    expect(lines(result)['雇用保険料']).toBeUndefined()
    expect(result.ok && result.warnings.some((line) => line.includes('兼務役員'))).toBe(true)
  })

  it('非居住者の所得税は 20.42%（社会保険料を引かない額に対して）', () => {
    const result = lines(calculatePayroll({ ...OCTOBER, commute: 0 }, { ...EMPLOYEE, nonResident: true }, TOKYO))
    expect(result['所得税']).toBe(61260) // 300,000 × 20.42%
  })
})

describe('住民税の 12 か月の表', () => {
  it('支払月の年度と位置', () => {
    expect(residentTaxSlot({ year: 2026, month: 6 })).toEqual({ fiscalYear: 2026, index: 0 })
    expect(residentTaxSlot({ year: 2027, month: 5 })).toEqual({ fiscalYear: 2026, index: 11 })
    expect(residentTaxSlot({ year: 2027, month: 1 })).toEqual({ fiscalYear: 2026, index: 7 })
  })

  it('表があればその月の額、無ければ 6 月分 / 7 月以降の額', () => {
    const months = residentTaxMonths(12300, 11800)
    months[4] = 9000 // 10 月だけ変更通知で変わった
    const profile = { ...EMPLOYEE, residentTaxJune: 1, residentTaxMonthly: 2, residentTaxTable: { '2026': months } }
    expect(lines(calculatePayroll(OCTOBER, profile, TOKYO))['住民税']).toBe(9000)
    expect(lines(calculatePayroll({ ...OCTOBER, payDate: '2026-11-25', month: 11 }, profile, TOKYO))['住民税']).toBe(11800)
    // 2027 年 6 月払いは 2027 年度。表が無いので登録額（6 月分）
    // （社会保険・雇用保険の 2027 年度の料率はまだ無いので、加入なしの人で確かめる）
    const noInsurance = { ...profile, socialInsurance: false, employmentInsurance: false }
    expect(
      lines(calculatePayroll({ ...OCTOBER, payDate: '2027-06-25', year: 2027, month: 6 }, noInsurance, TOKYO))['住民税'],
    ).toBe(1)
  })
})

describe('jsonb の読み書き', () => {
  it('壊れた要素は読むときに捨てる', () => {
    expect(readStandardHistory([{ from: '2026-09', amount: 300000, reason: 'regular' }, { from: 'x', amount: 1 }])).toHaveLength(1)
    expect(readStandardHistory([{ from: '2026-09', amount: 123, reason: 'regular' }])).toHaveLength(0) // 等級に無い額
    expect(readLeaves([{ kind: 'childcare', startsOn: '2026-06-10', endsOn: '2026-06-01' }])).toHaveLength(0)
    expect(readResidentTaxTable({ '2026': [1, 2, 3], '2027': Array(12).fill(100) })).toEqual({ '2027': Array(12).fill(100) })
    expect(readResidentTaxTable(null)).toEqual({})
  })

  it('画面からの入力は、1 件でもおかしければ止める', () => {
    expect(parseStandardHistoryInput('[{"from":"2026-09","amount":300000,"reason":"regular"}]').ok).toBe(true)
    expect(parseStandardHistoryInput('[{"from":"2026-13","amount":300000,"reason":"regular"}]').ok).toBe(false)
    expect(
      parseStandardHistoryInput(
        '[{"from":"2026-09","amount":300000,"reason":"regular"},{"from":"2026-09","amount":320000,"reason":"change"}]',
      ).ok,
    ).toBe(false)
    expect(parseLeavesInput('[{"kind":"maternity","startsOn":"2026-02-30","endsOn":null}]').ok).toBe(false)
    expect(parseResidentTaxInput('{"2026":[1,2,3]}').ok).toBe(false)
    expect(parseResidentTaxInput('').ok).toBe(true)
    expect(parseStandardHistoryInput('not json').ok).toBe(false)
  })

  it('書くときは年月の順に並べ、"YYYY-MM" にする', () => {
    expect(
      writeStandardHistory([
        { from: { year: 2026, month: 9 }, amount: 320000, reason: 'regular' },
        { from: { year: 2026, month: 4 }, amount: 280000, reason: 'acquisition' },
      ]).map((item) => item.from),
    ).toEqual(['2026-04', '2026-09'])
  })
})
