import { describe, expect, it } from 'vitest'

import { YEAR_END_TABLES } from '@/modules/payroll/domain/rates'
import {
  EMPTY_DECLARATION,
  ageAtLeast,
  calculateYearEnd,
  declarationSchema,
  earthquakeDeduction,
  employmentIncomeOf,
  incomeTaxOf,
  lifeInsuranceDeduction,
  readDeclaration,
  type YearEndDeclaration,
  type YearEndInput,
} from '@/modules/payroll/domain/year-end'

const R8 = YEAR_END_TABLES.find((table) => table.year === 2026)!

function input(over: Partial<YearEndInput> = {}, declaration: Partial<YearEndDeclaration> = {}): YearEndInput {
  return {
    year: 2026,
    paid: 5000000,
    withheld: 120000,
    socialPayroll: 750000,
    column: 'kou',
    nonResident: false,
    retiredOn: null,
    ...over,
    declaration: declarationSchema.parse({ ...declaration }),
  }
}

function result(over: Partial<YearEndInput> = {}, declaration: Partial<YearEndDeclaration> = {}) {
  const outcome = calculateYearEnd(input(over, declaration))
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.result
}

const relative = (birthDate: string, over: Record<string, unknown> = {}) => ({ name: '家族', birthDate, ...over })

describe('給与所得控除後の給与等の金額（令和8年分・国税庁 204.pdf / 114.pdf）', () => {
  it.each([
    [740999, 0],
    [741000, 1000],
    [2190999, 1450999],
    [2191000, 1451000],
    [2192999, 1451000],
    [2193000, 1453000],
    [2196000, 1456000],
    [2199999, 1456000],
    [2200000, 1460000],
    [2203999, 1460000],
    [2204000, 1462800],
    [2208000, 1465600],
    [3599999, 2437200],
    [3600000, 2440000],
    [5000000, 3560000],
    [6599999, 4836800],
    [6600000, 4840000],
    [7654321, 5788888],
    [8500000, 6550000],
    [20000000, 18050000],
  ])('%i 円 → %i 円', (total, expected) => {
    expect(employmentIncomeOf(total, R8)).toBe(expected)
  })
})

describe('速算表・保険料', () => {
  it('算出所得税額', () => {
    expect(incomeTaxOf(2696000)).toBe(172100) // 年末調整のしかた 109.pdf の例
    expect(incomeTaxOf(1950000)).toBe(97500)
    expect(incomeTaxOf(5080000)).toBe(588500)
    expect(incomeTaxOf(18050000)).toBe(18050000 * 0.4 - 2796000)
  })

  it('生命保険料: 新旧の両方は大きい方、3 つの合計は 12 万円まで、1 円未満は切り上げ', () => {
    expect(lifeInsuranceDeduction({ lifeNew: 50000, lifeOld: 60000, careMedical: 100000, pensionNew: 0, pensionOld: 200000 }, false)).toEqual({
      general: 40000,
      careMedical: 40000,
      pension: 50000,
      total: 120000,
    })
    expect(lifeInsuranceDeduction({ lifeNew: 30001, lifeOld: 0, careMedical: 0, pensionNew: 0, pensionOld: 0 }, false).general).toBe(25001)
    // 旧だけで 4 万円を超えるなら旧だけ（上限 5 万円）
    expect(lifeInsuranceDeduction({ lifeNew: 10000, lifeOld: 200000, careMedical: 0, pensionNew: 0, pensionOld: 0 }, false).general).toBe(50000)
  })

  it('23 歳未満の扶養親族がいれば、一般の生命保険料（新）は上限 6 万円', () => {
    expect(lifeInsuranceDeduction({ lifeNew: 100000, lifeOld: 0, careMedical: 0, pensionNew: 0, pensionOld: 0 }, true).general).toBe(55000)
    expect(lifeInsuranceDeduction({ lifeNew: 200000, lifeOld: 0, careMedical: 0, pensionNew: 0, pensionOld: 0 }, true).general).toBe(60000)
    // 新旧の合計の上限も 6 万円
    expect(lifeInsuranceDeduction({ lifeNew: 50000, lifeOld: 50000, careMedical: 0, pensionNew: 0, pensionOld: 0 }, true).general).toBe(60000)
  })

  it('地震保険料は合わせて 5 万円まで', () => {
    expect(earthquakeDeduction(40000, 15000)).toBe(50000)
    expect(earthquakeDeduction(0, 15000)).toBe(12500)
    expect(earthquakeDeduction(0, 30000)).toBe(15000)
  })

  it('年齢は 12 月 31 日で（誕生日の前日に上がる）', () => {
    expect(ageAtLeast('2011-01-01', 16, 2026)).toBe(true)
    expect(ageAtLeast('2011-01-02', 16, 2026)).toBe(false)
    expect(ageAtLeast('1957-01-01', 70, 2026)).toBe(true)
    expect(ageAtLeast('2004-01-02', 23, 2026)).toBe(false)
  })
})

describe('年税額と過不足', () => {
  it('配偶者・16 歳以上の子・16 歳未満の子・生命保険・地震保険（還付になる例）', () => {
    const r = result(
      {},
      {
        spouse: { name: '配偶者', birthDate: '1990-04-01', income: 0 } as YearEndDeclaration['spouse'],
        relatives: [relative('2010-05-01'), relative('2015-05-01')] as YearEndDeclaration['relatives'],
        lifeNew: 100000,
        earthquake: 30000,
      },
    )
    expect(r.employmentIncome).toBe(3560000)
    expect(r.life.general).toBe(55000) // 23 歳未満の扶養親族がいるので特例
    expect(r.spouseDeduction).toBe(380000)
    expect(r.dependentDeduction).toBe(380000)
    expect(r.counts.under16).toBe(1)
    expect(r.basic).toBe(1040000)
    expect(r.totalDeductions).toBe(750000 + 55000 + 30000 + 380000 + 380000 + 1040000)
    expect(r.taxableIncome).toBe(925000)
    expect(r.computedTax).toBe(46250)
    expect(r.annualTax).toBe(47200)
    expect(r.difference).toBe(47200 - 120000)
  })

  it('850 万円を超え、23 歳未満の扶養親族がいれば所得金額調整控除（不足になる例）', () => {
    const r = result(
      { paid: 9000000, socialPayroll: 1300000, withheld: 500000 },
      { relatives: [relative('2016-01-01')] as YearEndDeclaration['relatives'] },
    )
    expect(r.incomeAdjustment).toBe(50000)
    expect(r.afterAdjustment).toBe(7000000)
    expect(r.basic).toBe(620000)
    expect(r.taxableIncome).toBe(5080000)
    expect(r.annualTax).toBe(600800)
    expect(r.difference).toBe(100800)
  })

  it('所得金額調整控除は 1,000 万円で頭打ち・対象の家族がいなければ無い', () => {
    expect(result({ paid: 12000000 }, { relatives: [relative('2016-01-01')] as YearEndDeclaration['relatives'] }).incomeAdjustment).toBe(150000)
    expect(result({ paid: 12000000 }).incomeAdjustment).toBe(0)
  })

  it('基礎控除は合計所得金額で変わる（489 万円以下 104 万円、655 万円以下 67 万円、それより上 62 万円）', () => {
    expect(result({ paid: 6500000 }).totalIncome).toBe(4760000)
    expect(result({ paid: 6500000 }).basic).toBe(1040000)
    expect(result({ paid: 8000000 }).basic).toBe(670000) // 給与所得 6,100,000 円
    expect(result({ paid: 9000000 }).basic).toBe(620000) // 給与所得 7,050,000 円
  })

  it('給与以外の所得も合計所得金額に入れて判定する', () => {
    expect(result({ paid: 6000000 }).totalIncome).toBe(4360000)
    expect(result({ paid: 6000000 }).basic).toBe(1040000)
    expect(result({ paid: 6000000 }, { otherIncome: 600000 }).basic).toBe(670000)
  })

  it('配偶者特別控除と本人の所得の区分', () => {
    const spouse = (income: number) => ({ spouse: { name: '配偶者', birthDate: '1990-04-01', income } as YearEndDeclaration['spouse'] })
    expect(result({}, spouse(620001)).spouseDeduction).toBe(380000)
    expect(result({}, spouse(620001)).spouseKind).toBe('special')
    expect(result({}, spouse(1000000)).spouseDeduction).toBe(360000)
    expect(result({}, spouse(1330000)).spouseDeduction).toBe(30000)
    expect(result({}, spouse(1330001)).spouseDeduction).toBe(0)
    // 本人の合計所得金額 900 万円超 950 万円以下
    expect(result({ paid: 11000000 }, spouse(0)).spouseDeduction).toBe(260000)
    // 1,000 万円超は無し
    expect(result({ paid: 13000000 }, spouse(0)).spouseDeduction).toBe(0)
    // 老人控除対象配偶者
    expect(result({}, { spouse: { name: '配偶者', birthDate: '1957-01-01', income: 0 } as YearEndDeclaration['spouse'] }).spouseDeduction).toBe(480000)
  })

  it('特定扶養親族・特定親族特別控除・同居老親等', () => {
    const r = result(
      {},
      {
        relatives: [
          relative('2005-06-01', { income: 620000 }),
          relative('2006-06-01', { income: 900000 }),
          relative('2006-06-01', { income: 1230001 }),
          relative('1950-01-01', { cohabitingParent: true }),
          relative('1950-01-01'),
        ] as YearEndDeclaration['relatives'],
      },
    )
    expect(r.counts.specific).toBe(1)
    expect(r.counts.specificRelative).toBe(1)
    expect(r.specificRelativeDeduction).toBe(610000)
    expect(r.counts.elderly).toBe(2)
    expect(r.counts.elderlyCohabiting).toBe(1)
    expect(r.dependentDeduction).toBe(630000 + 580000 + 480000)
  })

  it('障害者控除（16 歳未満にも使える）・寡婦・ひとり親・勤労学生', () => {
    const r = result(
      {},
      {
        disability: 'general',
        widow: 'single_parent',
        relatives: [relative('2018-01-01', { disability: 'special_cohabiting' })] as YearEndDeclaration['relatives'],
      },
    )
    expect(r.disabilityDeduction).toBe(270000 + 750000)
    expect(r.counts.disabledSpecialCohabiting).toBe(1)
    expect(r.widowDeduction).toBe(350000)
    expect(result({ paid: 1000000 }, { workingStudent: true }).workingStudentDeduction).toBe(270000)
    // 合計所得金額 89 万円超は勤労学生控除なし
    expect(result({ paid: 2000000 }, { workingStudent: true }).workingStudentDeduction).toBe(0)
  })

  it('国外に住む 30〜69 歳は、留学・障害者・送金に当たらなければ扶養控除の対象外', () => {
    const abroad = (qualified: boolean) =>
      result({}, { relatives: [relative('1980-01-01', { nonResident: true, nonResidentQualified: qualified })] as YearEndDeclaration['relatives'] })
    expect(abroad(false).dependentDeduction).toBe(0)
    expect(abroad(true).dependentDeduction).toBe(380000)
    expect(abroad(true).counts.nonResidentRelatives).toBe(1)
  })

  it('住宅借入金等特別控除は算出所得税額まで', () => {
    const r = result({}, { housingLoan: 300000 })
    expect(r.housingLoanApplied).toBe(r.computedTax)
    expect(r.annualTax).toBe(0)
    expect(r.notes.some((note) => note.includes('引ききれません'))).toBe(true)
  })

  it('前の勤務先の給与・税額・社会保険料を足す', () => {
    const r = result({ paid: 3000000, withheld: 50000, socialPayroll: 450000 }, {
      previousJobs: [{ payer: '前の会社', paid: 2000000, social: 300000, tax: 40000 }] as YearEndDeclaration['previousJobs'],
    })
    expect(r.paid).toBe(5000000)
    expect(r.withheld).toBe(90000)
    expect(r.socialPayroll).toBe(750000)
  })

  it('所得が少なければ年税額 0、預かった分は全部返す', () => {
    const r = result({ paid: 1000000, withheld: 3000, socialPayroll: 150000 })
    expect(r.annualTax).toBe(0)
    expect(r.difference).toBe(-3000)
  })
})

describe('年末調整の対象', () => {
  it('乙欄・丙欄・非居住者・2,000 万円超は対象外', () => {
    expect(calculateYearEnd(input({ column: 'otsu' })).ok).toBe(false)
    expect(calculateYearEnd(input({ column: 'hei' })).ok).toBe(false)
    expect(calculateYearEnd(input({ nonResident: true })).ok).toBe(false)
    expect(calculateYearEnd(input({ paid: 20000001 })).ok).toBe(false)
  })

  it('年の途中の退職者は、印を付けたときだけ', () => {
    expect(calculateYearEnd(input({ retiredOn: '2026-08-31' })).ok).toBe(false)
    expect(calculateYearEnd(input({ retiredOn: '2026-08-31' }, { retireeAdjust: true })).ok).toBe(true)
    expect(calculateYearEnd(input({ retiredOn: '2026-12-31' })).ok).toBe(true)
  })

  it('表の無い年は計算しない', () => {
    const outcome = calculateYearEnd(input({ year: 2030 }))
    expect(!outcome.ok && outcome.reason).toBe('no_table')
  })
})

describe('申告内容の読み込み', () => {
  it('空でも読め、壊れていれば空として読む', () => {
    expect(readDeclaration({}).declaration).toEqual(EMPTY_DECLARATION)
    expect(readDeclaration({ relatives: 'x' }).broken).toBe(true)
    expect(EMPTY_DECLARATION.applyMonth).toBe(12)
  })
})
