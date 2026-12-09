/**
 * 追加の法定控除（ADR 0043）: コードを変えずに、新しい種類の控除を足せる。
 *
 * 表（EXTRA_DEDUCTION_RULES）は、公開された法令値ファイルで届く。ここでは、取り込んだ表が
 * 給与・賞与の計算・もう一度計算するときの置き換え・会社負担の見込みに働くこと、
 * 表が空のときは何も変わらないこと、変な表を取り込まないことを確かめる。
 */

import { afterEach, describe, expect, it } from 'vitest'

import { calculateBonus, type BonusInput } from '@/modules/payroll/domain/bonus'
import {
  EMPTY_PAYROLL_PROFILE,
  autoDeductionNames,
  calculatePayroll,
  type PayrollCompany,
  type PayrollProfile,
} from '@/modules/payroll/domain/calculate'
import { employerShareOf } from '@/modules/payroll/domain/employer'
import { activeExtraRules } from '@/modules/payroll/domain/extra-deductions'
import type { LedgerItem, PaidSlip } from '@/modules/payroll/domain/ledger'
import { EXTRA_DEDUCTION_RULES } from '@/modules/payroll/domain/rates'
import { applyRulesPack, parseRulesPack, resetRulesPackForTests } from '@/modules/payroll/domain/rules-pack'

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
  standardMonthly: 300000,
}

const SALARY = { kind: 'salary' as const, gross: 300000, commute: 0, payDate: '2026-10-25', year: 2026, month: 9 }
const BONUS: BonusInput = { gross: 500_500, payDate: '2026-12-10', previousSalary: 300_000, longPeriod: false, priorBonuses: [] }

function rule(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    code: 'new_levy',
    name: '新しい拠出金',
    from: { year: 2026, month: 9 },
    to: { year: 2027, month: 8 },
    appliesTo: 'health_insured',
    base: 'standard',
    employeeRate: 200,
    employerRate: 200,
    rounding: 'insurance',
    deductibleFromTax: true,
    ...over,
  }
}

function pack(rules: Array<Record<string, unknown>>): Record<string, unknown> {
  return {
    schema: 1,
    packVersion: 'extra.1',
    publishedAt: '2026-12-09',
    reviewedOn: '2026-10-26',
    reviewBy: '2027-02-20',
    tables: { EXTRA_DEDUCTION_RULES: rules },
  }
}

function load(rules: Array<Record<string, unknown>>): void {
  const parsed = parseRulesPack(pack(rules))
  if (!parsed.ok) throw new Error(parsed.message)
  applyRulesPack(parsed.pack)
}

function lines(result: ReturnType<typeof calculatePayroll>): Record<string, number> {
  if (!result.ok) throw new Error(result.message)
  return Object.fromEntries(result.deductions.map((line) => [line.name, line.amount]))
}

afterEach(() => resetRulesPackForTests())

describe('追加の法定控除: 表が空のとき', () => {
  it('何も変わらない（表は空で、自動の行の名前も増えない）', () => {
    expect(EXTRA_DEDUCTION_RULES).toHaveLength(0)
    expect(autoDeductionNames()).not.toContain('新しい拠出金')
    expect(lines(calculatePayroll(SALARY, EMPLOYEE, TOKYO))['新しい拠出金']).toBeUndefined()
  })
})

describe('追加の法定控除: 給与', () => {
  it('標準報酬月額 × 本人負担率を、50 銭以下切り捨てで引く。所得税の計算で社会保険料として差し引く', () => {
    const before = lines(calculatePayroll(SALARY, EMPLOYEE, TOKYO))
    load([rule()])
    const result = calculatePayroll(SALARY, EMPLOYEE, TOKYO)
    const after = lines(result)

    // 300,000 × 0.2% = 600
    expect(after['新しい拠出金']).toBe(600)
    expect(result.ok && result.deductions.find((line) => line.name === '新しい拠出金')?.category).toBe('social')
    // 社会保険料が 600 円増えた分、所得税の対象が減る（税額は増えない）
    expect(after['所得税']!).toBeLessThanOrEqual(before['所得税']!)
    // ほかの行は変わらない
    expect(after['健康保険料']).toBe(before['健康保険料'])
    expect(after['厚生年金保険料']).toBe(before['厚生年金保険料'])
    expect(autoDeductionNames()).toContain('新しい拠出金')
  })

  it('所得税で差し引かない控除は、種類が「そのほか」で、所得税に影響しない', () => {
    const before = lines(calculatePayroll(SALARY, EMPLOYEE, TOKYO))
    load([rule({ deductibleFromTax: false })])
    const result = calculatePayroll(SALARY, EMPLOYEE, TOKYO)

    expect(lines(result)['新しい拠出金']).toBe(600)
    expect(result.ok && result.deductions.find((line) => line.name === '新しい拠出金')?.category).toBe('other')
    expect(lines(result)['所得税']).toBe(before['所得税'])
  })

  it('総額にかける控除・切り捨て・四捨五入', () => {
    load([rule({ base: 'gross', employeeRate: 333, rounding: 'floor' })])
    // 300,000 × 0.333% = 999
    expect(lines(calculatePayroll(SALARY, EMPLOYEE, TOKYO))['新しい拠出金']).toBe(999)
    resetRulesPackForTests()
    load([rule({ base: 'gross', employeeRate: 333, rounding: 'round', code: 'round_levy', name: '丸めの拠出金' })])
    expect(lines(calculatePayroll({ ...SALARY, gross: 300001 }, EMPLOYEE, TOKYO))['丸めの拠出金']).toBe(999)
  })

  it('対象の保険に入っていない人・期間の外の月には引かない', () => {
    load([rule({ appliesTo: 'employment_insured' })])
    expect(lines(calculatePayroll(SALARY, { ...EMPLOYEE, employmentInsurance: false }, TOKYO))['新しい拠出金']).toBeUndefined()
    expect(lines(calculatePayroll(SALARY, EMPLOYEE, TOKYO))['新しい拠出金']).toBe(600)
    // 保険料の対象月は前月（翌月徴収）。2026-10 払い = 9 月分。8 月分（9 月払い）は期間の外
    expect(
      lines(calculatePayroll({ ...SALARY, payDate: '2026-09-25', month: 8 }, EMPLOYEE, TOKYO))['新しい拠出金'],
    ).toBeUndefined()
  })
})

describe('追加の法定控除: 賞与', () => {
  it('標準賞与額（1,000 円未満切り捨て）にかける', () => {
    load([rule({ from: { year: 2026, month: 12 }, to: { year: 2027, month: 11 } })])
    const result = calculateBonus(BONUS, EMPLOYEE, TOKYO)
    if (!result.ok) throw new Error(result.message)
    // 標準賞与額 500,000 × 0.2% = 1,000
    expect(result.deductions.find((line) => line.name === '新しい拠出金')?.amount).toBe(1000)
  })
})

describe('追加の法定控除: 同じ識別子の行が重なったとき', () => {
  it('二重に引かず、from が一番新しい 1 行だけを使う', () => {
    load([
      rule({ from: { year: 2026, month: 4 }, to: { year: 2027, month: 3 }, employeeRate: 100 }),
      rule({ from: { year: 2026, month: 9 }, to: { year: 2027, month: 8 }, employeeRate: 300 }),
    ])
    expect(activeExtraRules(EXTRA_DEDUCTION_RULES, { year: 2026, month: 9 })).toHaveLength(1)
    // 300,000 × 0.3% = 900
    expect(lines(calculatePayroll(SALARY, EMPLOYEE, TOKYO))['新しい拠出金']).toBe(900)
  })
})

describe('追加の法定控除: 会社負担の見込み', () => {
  it('本人の額 × 会社負担率 / 本人負担率を、会社負担に足す', () => {
    load([rule({ employerRate: 300 })])
    const item = (name: string, amount: number, category: LedgerItem['category'], lineNo: number): LedgerItem => ({
      section: 'deduction',
      name,
      amount,
      taxable: false,
      lineNo,
      category,
    })
    const slip: PaidSlip = {
      id: 's1',
      memberId: 'm1',
      recipientName: '佐藤 花子',
      kind: 'salary',
      year: 2026,
      month: 10,
      payDate: '2026-10-25',
      attendance: {},
      grossTotal: 300000,
      deductionTotal: 600,
      netTotal: 299400,
      taxableTotal: 300000,
      consumptionTax: 0,
      sent: true,
      corrected: false,
      items: [
        { section: 'earning', name: '基本給', amount: 300000, taxable: true, lineNo: 1, category: 'pay' },
        item('新しい拠出金', 600, 'social', 2),
      ],
    }
    const share = employerShareOf(slip, { officer: false, business: 'general', workersCompRate: null, healthSplit: null })

    // 600 × 300 / 200 = 900
    expect(share.extra).toBe(900)
    expect(share.socialTotal).toBe(900)
    expect(share.employeeSocial).toBe(600)
    // 「保険の種類を名前で見分けられない」の注意は出ない
    expect(share.notes).toEqual([])
  })
})

describe('追加の法定控除: 取り込まない表', () => {
  it('自動の行と同じ名前・同じ識別子で違う名前・本人負担率 0 は、ファイル全体を使わない', () => {
    expect(parseRulesPack(pack([rule({ name: '健康保険料' })])).ok).toBe(false)
    expect(parseRulesPack(pack([rule(), rule({ from: { year: 2027, month: 9 }, to: { year: 2028, month: 8 }, name: '別の名前' })])).ok).toBe(false)
    expect(parseRulesPack(pack([rule({ employeeRate: 0 })])).ok).toBe(false)
    expect(parseRulesPack(pack([rule({ code: 'Bad Code' })])).ok).toBe(false)
    expect(parseRulesPack(pack([rule({ rounding: 'ceil' })])).ok).toBe(false)
  })

  it('すでに入っている識別子と違う名前で足すことはできない', () => {
    load([rule()])
    expect(parseRulesPack(pack([rule({ from: { year: 2027, month: 9 }, to: { year: 2028, month: 8 }, name: '改名した拠出金' })])).ok).toBe(false)
    expect(parseRulesPack(pack([rule({ from: { year: 2027, month: 9 }, to: { year: 2028, month: 8 } })])).ok).toBe(true)
  })
})
