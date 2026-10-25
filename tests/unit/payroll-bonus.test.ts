/**
 * 賞与の控除の計算（ADR 0021）。
 *
 * 期待値は、標準賞与額・料率・端数処理（50 銭以下切り捨て）を式どおりに手で計算したもの。
 * 算出率の表は国税庁の PDF（令和 8 年分）の値と、表の行のつながり（上の行の上限 = 次の行の下限）を確かめる。
 */

import { describe, expect, it } from 'vitest'

import { bonusRate, calculateBonus, standardBonusOf, type BonusInput } from '@/modules/payroll/domain/bonus'
import {
  EMPTY_PAYROLL_PROFILE,
  withholdingKou,
  type PayrollCompany,
  type PayrollProfile,
} from '@/modules/payroll/domain/calculate'
import { bonusLeaveExemption, longerThanOneMonth } from '@/modules/payroll/domain/eligibility'
import { BONUS_RATE_TABLES } from '@/modules/payroll/domain/rates'

const TOKYO: PayrollCompany = {
  prefecture: 'tokyo',
  healthRatePercent: null,
  careRatePercent: null,
  employmentBusiness: 'general',
  collection: 'next_month',
}

const EMPLOYEE: PayrollProfile = {
  ...EMPTY_PAYROLL_PROFILE,
  employmentType: 'employee',
  birthDate: '1990-01-15',
  socialInsurance: true,
  employmentInsurance: true,
  withholdingColumn: 'kou',
  dependents: 0,
}

const BASE: BonusInput = {
  gross: 500_500,
  payDate: '2026-12-10',
  previousSalary: 300_000,
  longPeriod: false,
  priorBonuses: [],
}

function amount(result: ReturnType<typeof calculateBonus>, name: string): number {
  if (!result.ok) throw new Error(result.message)
  return result.deductions.find((line) => line.name === name)?.amount ?? 0
}

/** 50 銭以下切り捨て・50 銭超切り上げ */
function round50(num: number, den: number): number {
  const q = Math.floor(num / den)
  return (num - q * den) * 2 <= den ? q : q + 1
}

describe('賞与の算出率の表（令和 8 年分）', () => {
  const table = BONUS_RATE_TABLES.find((item) => item.year === 2026)!

  it('率は 0% から 45.945% まで 21 段', () => {
    expect(table.rates).toHaveLength(21)
    expect(table.rates[0]).toBe(0)
    expect(table.rates[20]).toBe(45945)
  })

  it('甲欄は扶養 0〜7 人以上の 8 列、それぞれ 20 の下限が小さい順に並ぶ', () => {
    expect(table.kou).toHaveLength(8)
    for (const column of table.kou) {
      expect(column).toHaveLength(20)
      for (let i = 1; i < column.length; i += 1) expect(column[i]!).toBeGreaterThanOrEqual(column[i - 1]!)
    }
  })

  it('国税庁の表の値（抜き取り）', () => {
    expect(table.kou[0]!.slice(0, 3)).toEqual([82, 94, 260])
    expect(table.kou[3]![16]).toBe(1391)
    expect(table.kou[7]![19]).toBe(3717)
    expect(table.otsu).toEqual([
      [224, 20420],
      [295, 30630],
      [527, 38798],
      [1118, 45945],
    ])
  })

  it('率を選ぶ: 下限ちょうどはその行、1 円下は前の行', () => {
    expect(bonusRate(81_999, 'kou', 0, 2026)).toBe(0)
    expect(bonusRate(82_000, 'kou', 0, 2026)).toBe(2042)
    expect(bonusRate(300_000, 'kou', 0, 2026)).toBe(6126)
    expect(bonusRate(3_495_000, 'kou', 0, 2026)).toBe(45945)
    expect(bonusRate(300_000, 'kou', 3, 2026)).toBe(4084)
    // 7 人を超えても 7 人以上の列
    expect(bonusRate(400_000, 'kou', 9, 2026)).toBe(bonusRate(400_000, 'kou', 7, 2026))
    expect(bonusRate(223_999, 'otsu', 0, 2026)).toBe(10210)
    expect(bonusRate(224_000, 'otsu', 0, 2026)).toBe(20420)
    expect(bonusRate(1_118_000, 'otsu', 0, 2026)).toBe(45945)
    expect(bonusRate(300_000, 'kou', 0, 2099)).toBeNull()
  })
})

describe('賞与の控除', () => {
  it('標準賞与額は 1,000 円未満を切り捨てる', () => {
    expect(standardBonusOf(500_500)).toBe(500_000)
    expect(standardBonusOf(999)).toBe(0)
  })

  it('ふつうの例: 社会保険料は標準賞与額に、雇用保険料は賞与の額に、所得税は算出率で', () => {
    const result = calculateBonus(BASE, EMPLOYEE, TOKYO)
    // 東京 9.85%、子ども・子育て支援金 0.23%、厚生年金 18.3%、雇用保険 0.5%
    expect(amount(result, '健康保険料')).toBe(24_625)
    expect(amount(result, '子ども・子育て支援金')).toBe(575)
    expect(amount(result, '介護保険料')).toBe(0)
    expect(amount(result, '厚生年金保険料')).toBe(45_750)
    expect(amount(result, '雇用保険料')).toBe(2_502)
    // (500,500 − 73,452) × 6.126%（前月 30 万円・扶養 0 人）
    expect(amount(result, '所得税')).toBe(26_160)
    // 住民税は賞与からは引かない
    expect(amount(result, '住民税')).toBe(0)
  })

  it('40〜64 歳は介護保険料もかかる', () => {
    const result = calculateBonus(BASE, { ...EMPLOYEE, birthDate: '1980-05-01' }, TOKYO)
    // 9.85 + 0.23 + 1.62 = 11.70% の半分を合算で端数処理し、前の項目を引く
    expect(amount(result, '介護保険料')).toBe(round50(500_000 * 11700, 200_000) - round50(500_000 * 10080, 200_000))
  })

  it('健康保険は年度の累計 573 万円まで（4 月〜翌 3 月）', () => {
    const result = calculateBonus(
      { ...BASE, priorBonuses: [{ payDate: '2026-07-10', gross: 5_500_000 }, { payDate: '2026-03-10', gross: 900_000 }] },
      EMPLOYEE,
      TOKYO,
    )
    // 前年度（2026-03）の分は数えない。残りは 230,000 円
    expect(amount(result, '健康保険料')).toBe(round50(230_000 * 9850, 200_000))
    // 厚生年金は月ごとの上限なので、別の月の賞与は関係ない
    expect(amount(result, '厚生年金保険料')).toBe(45_750)
  })

  it('厚生年金は同じ月の賞与の合計 150 万円まで', () => {
    const result = calculateBonus(
      { ...BASE, priorBonuses: [{ payDate: '2026-12-01', gross: 1_400_000 }] },
      EMPLOYEE,
      TOKYO,
    )
    expect(amount(result, '厚生年金保険料')).toBe(round50(100_000 * 18300, 200_000))
  })

  it('前月の給与が無いときは月額表で（賞与 ÷ 6 の税額 × 6）', () => {
    const input = { ...BASE, gross: 1_200_000, previousSalary: null }
    const result = calculateBonus(input, EMPLOYEE, TOKYO)
    if (!result.ok) throw new Error(result.message)
    const social = result.deductions
      .filter((line) => line.name !== '所得税')
      .reduce((sum, line) => sum + line.amount, 0)
    const share = Math.floor((1_200_000 - social) / 6)
    expect(amount(result, '所得税')).toBe(withholdingKou(share, 0, 2026)! * 6)
    expect(result.warnings.join('')).toContain('前月の給与が見つからなかった')
  })

  it('賞与が前月の給与の 10 倍を超えるときは月額表で（差額 × 6、期間が 6 か月を超えれば 12）', () => {
    const input = { ...BASE, previousSalary: 30_000 }
    const result = calculateBonus(input, EMPLOYEE, TOKYO)
    const share = Math.floor(427_048 / 6)
    expect(amount(result, '所得税')).toBe(
      (withholdingKou(30_000 + share, 0, 2026)! - withholdingKou(30_000, 0, 2026)!) * 6,
    )
    const long = calculateBonus({ ...input, longPeriod: true }, EMPLOYEE, TOKYO)
    const share12 = Math.floor(427_048 / 12)
    expect(amount(long, '所得税')).toBe(
      (withholdingKou(30_000 + share12, 0, 2026)! - withholdingKou(30_000, 0, 2026)!) * 12,
    )
  })

  it('乙欄で月額表を使う場合は自動で出さず、知らせる', () => {
    const result = calculateBonus({ ...BASE, previousSalary: null }, { ...EMPLOYEE, withholdingColumn: 'otsu' }, TOKYO)
    expect(amount(result, '所得税')).toBe(0)
    expect(result.ok && result.warnings.join('')).toContain('乙欄')
  })

  it('役員は雇用保険料がかからない。非居住者は賞与の額の 20.42%', () => {
    expect(amount(calculateBonus(BASE, { ...EMPLOYEE, isOfficer: true }, TOKYO), '雇用保険料')).toBe(0)
    expect(amount(calculateBonus(BASE, { ...EMPLOYEE, nonResident: true }, TOKYO), '所得税')).toBe(
      Math.floor((500_500 * 20420) / 100000),
    )
  })

  it('資格を失った月（退職日の翌日の月）に払った賞与には社会保険料がかからない', () => {
    const result = calculateBonus(BASE, { ...EMPLOYEE, socialLostOn: '2026-12-01' }, TOKYO)
    expect(amount(result, '健康保険料')).toBe(0)
    expect(amount(result, '厚生年金保険料')).toBe(0)
    expect(amount(result, '雇用保険料')).toBe(2_502)
  })

  it('支払日が無ければ計算しない', () => {
    expect(calculateBonus({ ...BASE, payDate: null }, EMPLOYEE, TOKYO).ok).toBe(false)
  })

  it('2027 年分の算出率の表はまだ無いので、黙って古い表を使わない', () => {
    const result = calculateBonus({ ...BASE, payDate: '2027-06-10' }, EMPLOYEE, TOKYO)
    expect(result.ok).toBe(false)
  })
})

describe('賞与と休業の免除', () => {
  it('育児休業は連続して 1 か月を超えるときだけ免除', () => {
    const pay = { year: 2026, month: 12 }
    expect(bonusLeaveExemption(pay, [{ kind: 'childcare', startsOn: '2026-11-01', endsOn: '2027-01-10' }])).not.toBeNull()
    // 12/1〜12/31 はちょうど 1 か月（超えない）
    expect(bonusLeaveExemption(pay, [{ kind: 'childcare', startsOn: '2026-12-01', endsOn: '2026-12-31' }])).toBeNull()
    // 月の給与では免除になる「同じ月に 14 日以上」も、賞与では免除にならない
    expect(bonusLeaveExemption(pay, [{ kind: 'childcare', startsOn: '2026-12-01', endsOn: '2026-12-20' }])).toBeNull()
    // 終わった日の翌日の月（12 月）は免除の範囲外
    expect(bonusLeaveExemption(pay, [{ kind: 'childcare', startsOn: '2026-10-01', endsOn: '2026-12-15' }])).toBeNull()
  })

  it('産前産後休業は月の範囲だけで決まる', () => {
    const pay = { year: 2026, month: 12 }
    expect(bonusLeaveExemption(pay, [{ kind: 'maternity', startsOn: '2026-12-10', endsOn: '2026-12-31' }])).not.toBeNull()
  })

  it('終了日が未定の育児休業は免除として扱い、知らせる', () => {
    const result = calculateBonus(
      BASE,
      { ...EMPLOYEE, leaves: [{ kind: 'childcare', startsOn: '2026-11-01', endsOn: null }] },
      TOKYO,
    )
    expect(amount(result, '健康保険料')).toBe(0)
    expect(amount(result, '雇用保険料')).toBe(2_502)
    expect(result.ok && result.warnings.join('')).toContain('1 か月を超える')
  })

  it('1 か月の数え方（翌月の同じ日の前日まで。無い日は月末）', () => {
    expect(longerThanOneMonth('2026-03-15', '2026-04-14')).toBe(false)
    expect(longerThanOneMonth('2026-03-15', '2026-04-15')).toBe(true)
    expect(longerThanOneMonth('2026-03-01', '2026-03-31')).toBe(false)
    expect(longerThanOneMonth('2026-03-01', '2026-04-01')).toBe(true)
    expect(longerThanOneMonth('2026-01-31', '2026-02-28')).toBe(false)
    expect(longerThanOneMonth('2026-01-31', '2026-03-01')).toBe(true)
  })
})

describe('保険のチェックが無いときは知らせる', () => {
  it('社会保険・雇用保険のチェックが無ければ、計算しなかったことを注意に出す（黙って 0 円にしない）', () => {
    const result = calculateBonus(BASE, { ...EMPLOYEE, socialInsurance: false, employmentInsurance: false }, TOKYO)
    if (!result.ok) throw new Error(result.message)
    expect(result.warnings.join('')).toContain('社会保険に入っている')
    expect(result.warnings.join('')).toContain('雇用保険に入っている')
  })

  it('役員は雇用保険のチェックが無くても知らせない', () => {
    const result = calculateBonus(BASE, { ...EMPLOYEE, isOfficer: true, employmentInsurance: false }, TOKYO)
    expect(result.ok && result.warnings.join('')).not.toContain('雇用保険に入っている')
  })
})
