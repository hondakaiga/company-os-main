import { describe, expect, it } from 'vitest'

import { employerShareOf, socialDueDateOf, socialPartOf, sumEmployerShares } from '@/modules/payroll/domain/employer'
import type { LedgerItem, PaidSlip } from '@/modules/payroll/domain/ledger'
import { buildPayrollJournal, DEFAULT_JOURNAL_ACCOUNTS } from '@/modules/payroll/domain/totals'

let seq = 0
function item(section: LedgerItem['section'], name: string, amount: number, category: LedgerItem['category']): LedgerItem {
  seq += 1
  return { section, name, amount, taxable: category === 'pay', lineNo: seq, category }
}

function slip(items: LedgerItem[], over: Partial<PaidSlip> = {}): PaidSlip {
  const gross = items.filter((row) => row.section === 'earning').reduce((acc, row) => acc + row.amount, 0)
  const deduction = items.filter((row) => row.section === 'deduction').reduce((acc, row) => acc + row.amount, 0)
  return {
    id: `s${seq}`,
    memberId: 'm1',
    recipientName: '佐藤 花子',
    kind: 'salary',
    year: 2026,
    month: 10,
    payDate: '2026-10-25',
    attendance: {},
    grossTotal: gross,
    deductionTotal: deduction,
    netTotal: gross - deduction,
    taxableTotal: gross,
    consumptionTax: 0,
    sent: true,
    corrected: false,
    items,
    ...over,
  }
}

// 標準報酬 300,000 円・東京（令和8年度）の本人負担の例
const salary = (): PaidSlip =>
  slip([
    item('earning', '基本給', 290000, 'pay'),
    item('earning', '通勤手当', 10000, 'commute'),
    item('earning', '立替精算', 5000, 'reimburse'),
    item('deduction', '健康保険料', 14775, 'social'),
    item('deduction', '子ども・子育て支援金', 345, 'social'),
    item('deduction', '厚生年金保険料', 27450, 'social'),
    item('deduction', '雇用保険料', 1500, 'social'),
    item('deduction', '所得税', 6000, 'income_tax'),
  ])

const context = { officer: false, business: 'general' as const, workersCompRate: 300, healthSplit: null }

describe('会社負担の見込み', () => {
  it('社会保険は本人と同じ額、拠出金は厚生年金の標準報酬 × 0.36%、雇用保険は賃金 × 8.5/1000', () => {
    const share = employerShareOf(salary(), context)
    expect(share.health).toBe(14775)
    expect(share.childSupport).toBe(345)
    expect(share.pension).toBe(27450)
    // 300,000 × 0.36% = 1,080
    expect(share.childContribution).toBe(1080)
    // 賃金は通勤手当を含み、立替経費を除く: 300,000 × 8.5/1000
    expect(share.laborWage).toBe(300000)
    expect(share.employment).toBe(2550)
    // 労災 3/1000・一般拠出金 0.02/1000
    expect(share.workersComp).toBe(900)
    expect(share.generalContribution).toBe(6)
    expect(share.employeeSocial).toBe(14775 + 345 + 27450)
    expect(share.socialTotal).toBe(14775 + 345 + 27450 + 1080)
    expect(share.laborTotal).toBe(2550 + 906)
  })

  it('役員は労災保険の対象外。雇用保険料を引いていない人は雇用保険の会社負担も無い', () => {
    const officer = employerShareOf(
      slip([item('earning', '役員報酬', 500000, 'pay'), item('deduction', '厚生年金保険料', 45750, 'social')]),
      { ...context, officer: true },
    )
    expect(officer.employment).toBe(0)
    expect(officer.workersComp).toBe(0)
    expect(officer.pension).toBe(45750)
  })

  it('健康保険組合で会社負担が多いときは、本人負担から割り戻す', () => {
    const share = employerShareOf(slip([item('earning', '基本給', 300000, 'pay'), item('deduction', '健康保険料', 12000, 'social')]), {
      ...context,
      healthSplit: { totalPercent: 9.5, employerPercent: 5.5 },
    })
    // 本人 4.0% = 12,000 → 会社 5.5% = 16,500
    expect(share.health).toBe(16500)
  })

  it('業務委託は対象外。名前で見分けられない社会保険料は折半として数え、知らせる', () => {
    expect(employerShareOf(slip([item('earning', '報酬', 100000, 'pay')], { kind: 'contract' }), context).socialTotal).toBe(0)
    const share = employerShareOf(slip([item('earning', '基本給', 1, 'pay'), item('deduction', '社会保険料', 100, 'social')]), context)
    expect(share.health).toBe(100)
    expect(share.notes[0]).toContain('社会保険料')
  })

  it('保険の種類の見分けと合計', () => {
    expect(socialPartOf('協会けんぽ')).toBe('health')
    expect(socialPartOf('介護保険料')).toBe('care')
    expect(socialPartOf('厚生年金')).toBe('pension')
    expect(socialPartOf('雇用保険料')).toBe('employment')
    expect(socialPartOf('子ども・子育て支援金')).toBe('child_support')
    const total = sumEmployerShares([employerShareOf(salary(), context), employerShareOf(salary(), { ...context })])
    expect(total.people).toBe(1)
    expect(total.childContribution).toBe(2160)
  })

  it('納める期限: 翌月徴収の給与は引いた月の末日、当月徴収と賞与は翌月末', () => {
    expect(socialDueDateOf({ year: 2026, month: 10 }, 'salary', 'next_month')).toBe('2026-10-31')
    expect(socialDueDateOf({ year: 2026, month: 10 }, 'salary', 'same_month')).toBe('2026-11-30')
    expect(socialDueDateOf({ year: 2026, month: 12 }, 'bonus', 'next_month')).toBe('2027-01-31')
    expect(socialDueDateOf({ year: 2027, month: 1 }, 'bonus', 'next_month')).toBe('2027-02-28')
  })

  it('給与仕訳に「法定福利費 / 未払費用」が入り、借方と貸方が一致する', () => {
    const target = salary()
    const share = employerShareOf(target, context)
    const [entry] = buildPayrollJournal([target], new Set(), DEFAULT_JOURNAL_ACCOUNTS, new Map([[target.id, share]]))
    expect(entry!.lines.find((line) => line.account === '法定福利費')?.amount).toBe(share.socialTotal)
    expect(entry!.lines.find((line) => line.account === '未払費用')?.amount).toBe(share.socialTotal)
    expect(entry!.debitTotal).toBe(entry!.creditTotal)
  })
})
