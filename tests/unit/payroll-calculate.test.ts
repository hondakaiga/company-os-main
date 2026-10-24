import { describe, expect, it } from 'vitest'

import {
  EMPTY_PAYROLL_PROFILE,
  calculatePayroll,
  contractWithholding,
  insuranceStatus,
  roundInsurance,
  standardMonthlyOf,
  withholdingKou,
  type PayrollCompany,
  type PayrollProfile,
} from '@/modules/payroll/domain/calculate'
import { HEALTH_GRADES, KYOKAI_HEALTH_RATES, PREFECTURE_CODES } from '@/modules/payroll/domain/rates'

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

function amounts(result: ReturnType<typeof calculatePayroll>): Record<string, number> {
  if (!result.ok) throw new Error(result.message)
  return Object.fromEntries(result.deductions.map((line) => [line.name, line.amount]))
}

describe('roundInsurance: 50 銭以下切り捨て・50 銭超切り上げ', () => {
  it('ちょうど 50 銭は切り捨て、それを超えると切り上げ', () => {
    expect(roundInsurance(20192_5, 10)).toBe(20192)
    expect(roundInsurance(20192_51, 100)).toBe(20193)
    expect(roundInsurance(20192_49, 100)).toBe(20192)
    expect(roundInsurance(1500, 1)).toBe(1500)
  })
})

describe('料率の表', () => {
  it('47 都道府県すべての健康保険料率がある（令和8年度）', () => {
    const rates = KYOKAI_HEALTH_RATES[0]!.rates
    expect(PREFECTURE_CODES).toHaveLength(47)
    for (const code of PREFECTURE_CODES) expect(rates[code]).toBeGreaterThan(9000)
    expect(rates.tokyo).toBe(9850)
    expect(rates.osaka).toBe(10130)
    expect(rates.saga).toBe(10550)
    expect(rates.niigata).toBe(9210)
  })

  it('標準報酬月額は 50 等級で、報酬月額の境目どおりに引ける', () => {
    expect(HEALTH_GRADES).toHaveLength(50)
    expect(standardMonthlyOf(62999)).toBe(58000)
    expect(standardMonthlyOf(63000)).toBe(68000)
    expect(standardMonthlyOf(394999)).toBe(380000)
    expect(standardMonthlyOf(395000)).toBe(410000)
    expect(standardMonthlyOf(5000000)).toBe(1390000)
  })
})

describe('社会保険料（協会けんぽ 東京都・令和8年度の保険料額表と一致）', () => {
  it('標準報酬月額 41 万円・介護あり: 健保 20,192／支援金 472／介護 3,321／厚年 37,515', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 410000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 },
      { ...EMPLOYEE, birthDate: '1980-04-10', standardMonthly: 410000, employmentInsurance: false },
      TOKYO,
    )
    const lines = amounts(result)
    expect(lines['健康保険料']).toBe(20192)
    expect(lines['子ども・子育て支援金']).toBe(472)
    expect(lines['介護保険料']).toBe(3321)
    expect(lines['厚生年金保険料']).toBe(37515)
  })

  it('標準報酬月額 30 万円・介護なし: 健保 14,775／支援金 345／厚年 27,450（額表の折半額）', () => {
    const lines = amounts(
      calculatePayroll(
        { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 },
        { ...EMPLOYEE, employmentInsurance: false },
        TOKYO,
      ),
    )
    expect(lines['健康保険料']).toBe(14775)
    expect(lines['子ども・子育て支援金']).toBe(345)
    expect(lines['介護保険料']).toBeUndefined()
    expect(lines['厚生年金保険料']).toBe(27450)
  })

  it('子ども・子育て支援金は 4 月分から（翌月徴収で 4 月に払う給与は 3 月分 = 支援金なし）', () => {
    const april = amounts(
      calculatePayroll(
        { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-04-25', year: 2026, month: 3 },
        { ...EMPLOYEE, employmentInsurance: false },
        TOKYO,
      ),
    )
    expect(april['子ども・子育て支援金']).toBeUndefined()
    const may = amounts(
      calculatePayroll(
        { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-05-25', year: 2026, month: 4 },
        { ...EMPLOYEE, employmentInsurance: false },
        TOKYO,
      ),
    )
    expect(may['子ども・子育て支援金']).toBe(345)
  })

  it('料率が未登録の月は計算しない（古い料率で黙って計算しない）', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-03-25', year: 2026, month: 2 },
      EMPLOYEE,
      TOKYO,
    )
    expect(result.ok).toBe(false)
  })

  it('都道府県も組合の料率も無ければ止める', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 },
      EMPLOYEE,
      { ...TOKYO, prefecture: null },
    )
    expect(result.ok).toBe(false)
  })

  it('健康保険組合の料率を入れればそちらを使う', () => {
    const lines = amounts(
      calculatePayroll(
        { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 },
        { ...EMPLOYEE, employmentInsurance: false },
        { ...TOKYO, prefecture: null, healthRatePercent: 9.2, careRatePercent: 1.6 },
      ),
    )
    // 300,000 × 9.2% ÷ 2 = 13,800
    expect(lines['健康保険料']).toBe(13800)
  })

  it('標準報酬月額が未登録ならその月の総額から仮に決め、注意を出す', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 305000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 },
      { ...EMPLOYEE, standardMonthly: null, employmentInsurance: false },
      TOKYO,
    )
    expect(amounts(result)['健康保険料']).toBe(14775)
    expect(result.ok && result.warnings.some((text) => text.includes('標準報酬月額'))).toBe(true)
  })

  it('厚生年金は 88,000〜650,000 円に収める', () => {
    const lines = amounts(
      calculatePayroll(
        { kind: 'salary', gross: 1000000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 },
        { ...EMPLOYEE, standardMonthly: 980000, employmentInsurance: false },
        TOKYO,
      ),
    )
    expect(lines['厚生年金保険料']).toBe(59475)
  })
})

describe('insuranceStatus: 年齢による資格', () => {
  it('介護保険は 40 歳到達日（誕生日の前日）の月から', () => {
    // 1986-05-01 生まれ → 到達日 2026-04-30 → 4 月分から
    expect(insuranceStatus('1986-05-01', { year: 2026, month: 3 }).care).toBe(false)
    expect(insuranceStatus('1986-05-01', { year: 2026, month: 4 }).care).toBe(true)
    // 1986-05-02 生まれ → 到達日 2026-05-01 → 5 月分から
    expect(insuranceStatus('1986-05-02', { year: 2026, month: 4 }).care).toBe(false)
    expect(insuranceStatus('1986-05-02', { year: 2026, month: 5 }).care).toBe(true)
  })

  it('介護保険は 65 歳到達日の月から外れる。厚生年金は 70 歳、健康保険は 75 歳で外れる', () => {
    expect(insuranceStatus('1961-07-10', { year: 2026, month: 6 }).care).toBe(true)
    expect(insuranceStatus('1961-07-10', { year: 2026, month: 7 }).care).toBe(false)
    expect(insuranceStatus('1956-07-10', { year: 2026, month: 6 }).pension).toBe(true)
    expect(insuranceStatus('1956-07-10', { year: 2026, month: 7 }).pension).toBe(false)
    expect(insuranceStatus('1951-07-10', { year: 2026, month: 6 }).health).toBe(true)
    expect(insuranceStatus('1951-07-10', { year: 2026, month: 7 }).health).toBe(false)
  })

  it('1 日生まれは前月から（到達日が前月末になる）', () => {
    expect(insuranceStatus('1956-07-01', { year: 2026, month: 6 }).pension).toBe(false)
  })
})

describe('withholdingKou: 月額表の甲欄（電子計算機等による計算・令和8年分）', () => {
  // 月額表の行の中ほどの金額で、表の税額と一致することを確かめる
  it.each([
    [168000, 0, 3200],
    [168000, 1, 1580],
    [300500, 0, 7930],
    [300500, 1, 6320],
    [300500, 2, 4700],
    [501500, 0, 28190],
    [740000, 0, 71680],
    [102000, 0, 0],
  ])('A = %i 円・扶養 %i 人 → %i 円', (amount, dependents, expected) => {
    expect(withholdingKou(amount, dependents, 2026)).toBe(expected)
  })

  it('令和9年分は基礎控除・給与所得控除の引上げで税額が下がる', () => {
    expect(withholdingKou(300500, 0, 2027)!).toBeLessThan(withholdingKou(300500, 0, 2026)!)
  })

  it('表が無い年は null（手入力に戻す）', () => {
    expect(withholdingKou(300000, 0, 2025)).toBeNull()
  })
})

describe('calculatePayroll: 雇用の一式', () => {
  it('雇用保険は通勤手当を含む総額に、所得税は通勤手当と社会保険料を除いた額にかかる', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 320000, commute: 20000, payDate: '2026-10-25', year: 2026, month: 9 },
      { ...EMPLOYEE, standardMonthly: 320000, residentTaxJune: 15000, residentTaxMonthly: 12000 },
      TOKYO,
    )
    const lines = amounts(result)
    expect(lines['雇用保険料']).toBe(1600) // 320,000 × 5/1,000
    expect(lines['健康保険料']).toBe(15760)
    expect(lines['子ども・子育て支援金']).toBe(368)
    expect(lines['厚生年金保険料']).toBe(29280)
    const social = 15760 + 368 + 29280 + 1600
    expect(lines['所得税']).toBe(withholdingKou(320000 - 20000 - social, 0, 2026))
    expect(lines['住民税']).toBe(12000)
  })

  it('6 月に払う給与は住民税の 6 月分', () => {
    const lines = amounts(
      calculatePayroll(
        { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-06-25', year: 2026, month: 5 },
        { ...EMPLOYEE, residentTaxJune: 15000, residentTaxMonthly: 12000 },
        TOKYO,
      ),
    )
    expect(lines['住民税']).toBe(15000)
  })

  it('支払日が無ければ計算しない', () => {
    expect(
      calculatePayroll(
        { kind: 'salary', gross: 300000, commute: 0, payDate: null, year: 2026, month: 9 },
        EMPLOYEE,
        TOKYO,
      ).ok,
    ).toBe(false)
  })

  it('乙欄で範囲を超えると所得税は出さず、注意を出す', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 300000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 },
      { ...EMPLOYEE, withholdingColumn: 'otsu' },
      TOKYO,
    )
    expect(amounts(result)['所得税']).toBeUndefined()
    expect(result.ok && result.warnings.some((text) => text.includes('乙欄'))).toBe(true)
  })

  it('社会保険・雇用保険に入っていなければ所得税と住民税だけ', () => {
    const lines = amounts(
      calculatePayroll(
        { kind: 'salary', gross: 120000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 },
        { ...EMPTY_PAYROLL_PROFILE },
        TOKYO,
      ),
    )
    expect(Object.keys(lines)).toEqual(['所得税'])
  })
})

describe('contractWithholding: 業務委託の源泉徴収', () => {
  it('報酬・料金は 10.21%、100 万円を超える部分は 20.42%', () => {
    expect(contractWithholding(100000, 'fee')).toBe(10210)
    expect(contractWithholding(1000000, 'fee')).toBe(102100)
    expect(contractWithholding(1500000, 'fee')).toBe(102100 + 102100)
    expect(contractWithholding(33333, 'fee')).toBe(3403) // 3,403.29 → 切り捨て
  })

  it('外交員報酬は 12 万円を引いた残りの 10.21%', () => {
    expect(contractWithholding(120000, 'salesperson')).toBe(0)
    expect(contractWithholding(300000, 'salesperson')).toBe(18378)
  })

  it('「しない」なら 0 で、注意を出す', () => {
    const result = calculatePayroll(
      { kind: 'contract', gross: 300000, commute: 0, payDate: null, year: 2026, month: 9 },
      EMPTY_PAYROLL_PROFILE,
      TOKYO,
    )
    expect(result.ok && result.deductions).toEqual([])
    expect(result.ok && result.warnings.length).toBe(1)
  })
})

describe('人ごとの健康保険の都道府県（033）', () => {
  const input = { kind: 'salary' as const, gross: 300000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 }

  it('人ごとに入れた都道府県の料率を使う（会社は東京、本人は大阪の事業所）', () => {
    const result = calculatePayroll(input, { ...EMPLOYEE, employmentInsurance: false, healthPrefecture: 'osaka' }, TOKYO)
    // 300,000 × 10.13% ÷ 2 = 15,195
    expect(amounts(result)['健康保険料']).toBe(15195)
    expect(result.ok && result.basis.some((line) => line.includes('大阪府（人ごとの設定）'))).toBe(true)
  })

  it('入れていなければ会社の都道府県', () => {
    expect(amounts(calculatePayroll(input, { ...EMPLOYEE, employmentInsurance: false }, TOKYO))['健康保険料']).toBe(14775)
  })

  it('会社に都道府県が無くても、人ごとに入っていれば計算できる', () => {
    const result = calculatePayroll(input, { ...EMPLOYEE, healthPrefecture: 'osaka' }, { ...TOKYO, prefecture: null })
    expect(amounts(result)['健康保険料']).toBe(15195)
  })

  it('健康保険組合の会社では組合の料率を使い、注意を出す', () => {
    const result = calculatePayroll(
      input,
      { ...EMPLOYEE, employmentInsurance: false, healthPrefecture: 'osaka' },
      { ...TOKYO, prefecture: null, healthRatePercent: 9.2, careRatePercent: 1.6 },
    )
    expect(amounts(result)['健康保険料']).toBe(13800)
    expect(result.ok && result.warnings.some((line) => line.includes('健康保険組合の料率で計算しました'))).toBe(true)
  })
})
