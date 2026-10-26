import { describe, expect, it } from 'vitest'

import { buildPaymentReportModel, buildWithholdingSlipModel, eraDate } from '@/modules/payroll/domain/withholding-slip'
import { calculateYearEnd, declarationSchema, filingDeadlineOf, yearEndLineOf, yearEndPayrollOf } from '@/modules/payroll/domain/year-end'

describe('元号の日付', () => {
  it('改元の日で分ける', () => {
    expect(eraDate('1989-01-07')).toBe('昭和64年1月7日')
    expect(eraDate('1989-01-08')).toBe('平成元年1月8日')
    expect(eraDate('2019-04-30')).toBe('平成31年4月30日')
    expect(eraDate('2019-05-01')).toBe('令和元年5月1日')
    expect(eraDate('2026-12-31')).toBe('令和8年12月31日')
    expect(eraDate(null)).toBe('')
  })
})

describe('期限', () => {
  it('翌年 1 月 31 日。土日なら翌月曜', () => {
    expect(filingDeadlineOf(2026)).toBe('2027-02-01') // 2027-01-31 は日曜
    expect(filingDeadlineOf(2027)).toBe('2028-01-31') // 月曜
  })
})

describe('明細から集める額と、明細に入れる行', () => {
  it('所得税の行だけを徴収税額に、年末調整の行は数えない', () => {
    const payroll = yearEndPayrollOf([
      {
        kind: 'salary',
        taxableTotal: 300000,
        sent: true,
        items: [
          { section: 'deduction', amount: 6000, category: 'income_tax' },
          { section: 'deduction', amount: 15000, category: 'social' },
          { section: 'deduction', amount: 3000, category: 'year_end' },
        ],
      },
      { kind: 'bonus', taxableTotal: 500000, sent: false, items: [{ section: 'deduction', amount: 20000, category: 'income_tax' }] },
      { kind: 'contract', taxableTotal: 100000, sent: true, items: [] },
    ])
    expect(payroll).toEqual({ paid: 800000, withheld: 26000, socialPayroll: 15000, count: 2, unsent: 1 })
  })

  it('還付は非課税の支給、徴収は控除', () => {
    expect(yearEndLineOf(-5000)).toEqual({ section: 'earning', name: '年末調整還付', amount: 5000, taxable: false, category: 'year_end' })
    expect(yearEndLineOf(3000)?.section).toBe('deduction')
    expect(yearEndLineOf(0)).toBeNull()
  })
})

describe('源泉徴収票', () => {
  const base = {
    year: 2026,
    recipient: { name: '佐藤 花子', kana: 'サトウ ハナコ', address: '東京都品川区1-2-3', birthDate: '1990-04-01', employeeCode: 'A001' },
    payer: { name: '株式会社サンプル', address: '東京都中央区', tel: '03-0000-0000' },
    payroll: { paid: 5000000, withheld: 120000, socialPayroll: 750000, hasBonus: true },
    column: 'kou' as const,
    hiredOn: '2026-04-01',
    retiredOn: null,
  }

  it('年末調整をしていなければ、支払金額と徴収した税額だけ', () => {
    const model = buildWithholdingSlipModel({ ...base, adjusted: null })
    expect(model.title).toBe('令和8年分　給与所得の源泉徴収票')
    expect(model.paid).toBe('5,000,000')
    expect(model.tax).toBe('120,000')
    expect(model.afterAdjustment).toBe('')
    expect(model.note).toContain('年末調整未済')
    expect(model.kind).toBe('給料・賞与')
    expect(model.career).toEqual({ kind: '就職', date: '令和8年4月1日' })
  })

  it('確定した年末調整の結果と家族を載せる', () => {
    const declaration = declarationSchema.parse({
      spouse: { name: '佐藤 一郎', kana: 'サトウ イチロウ', birthDate: '1988-01-01', income: 0 },
      relatives: [
        { name: '子 1', birthDate: '2010-05-01' },
        { name: '子 2', birthDate: '2015-05-01' },
        { name: '子 3', birthDate: '2006-05-01', income: 900000 },
      ],
      lifeNew: 100000,
      previousJobs: [{ payer: '前の会社', paid: 1000000, social: 150000, tax: 20000 }],
    })
    const outcome = calculateYearEnd({ year: 2026, paid: 4000000, withheld: 100000, socialPayroll: 600000, declaration, column: 'kou', nonResident: false, retiredOn: null })
    if (!outcome.ok) throw new Error(outcome.message)
    const model = buildWithholdingSlipModel({ ...base, adjusted: { result: outcome.result, declaration } })
    expect(model.paid).toBe('5,000,000')
    expect(model.tax).toBe(outcome.result.annualTax.toLocaleString('ja-JP'))
    expect(model.spouse.has).toBe('有')
    expect(model.dependents.other).toBe('1')
    expect(model.dependents.specificRelative).toBe('1')
    expect(model.under16).toBe('1')
    expect(model.relatives.map((item) => item.name)).toEqual(['子 1'])
    expect(model.under16Relatives.map((item) => item.name)).toEqual(['子 2'])
    expect(model.note.some((line) => line.startsWith('前職 前の会社'))).toBe(true)
    expect(model.note.some((line) => line.includes('特定親族 子 3'))).toBe(true)
    expect(model.spousePerson.name).toBe('佐藤 一郎')
    expect(model.extra.find(([label]) => label === '基礎控除の額')?.[1]).toBe('1,040,000')
  })
})

describe('支払調書', () => {
  it('支払金額は税抜、消費税は摘要に', () => {
    const model = buildPaymentReportModel({
      year: 2026,
      recipient: { name: '鈴木 一郎', kana: null, address: '東京都', tradeName: 'スズキデザイン', registrationNumber: 'T1234567890123' },
      payer: { name: '株式会社サンプル', address: null, tel: null },
      category: 'デザイン料',
      paid: 600000,
      consumptionTax: 60000,
      tax: 61260,
      count: 6,
    })
    expect(model.rows.find(([label]) => label === '支払金額')?.[1]).toBe('600,000 円')
    expect(model.rows.find(([label]) => label === '支払を受ける者　氏名又は名称')?.[1]).toBe('鈴木 一郎（スズキデザイン）')
    expect(model.note[0]).toBe('消費税等の額 60,000 円（支払金額は税抜）')
  })
})
