import { inferCategory } from '@/modules/payslips/domain/item-category'
import { describe, expect, it } from 'vitest'

import { EMPTY_PAYROLL_PROFILE, calculatePayroll, withholdingHei, type PayrollCompany } from '@/modules/payroll/domain/calculate'
import {
  buildWageLedger,
  buildWithholdingLedger,
  ledgerTableRows,
  ledgerWarnings,
  withholdingLedgerTable,
  type LedgerItem,
  type PaidSlip,
} from '@/modules/payroll/domain/ledger'
import {
  buildPayrollJournal,
  buildResidentTaxList,
  buildWithholdingSummary,
  dueDateOf,
  journalAccountsOf,
  journalCsvRows,
  specialPeriodOf,
  summarizeByKind,
  DEFAULT_JOURNAL_ACCOUNTS,
} from '@/modules/payroll/domain/totals'

let seq = 0
function item(
  section: LedgerItem['section'],
  name: string,
  amount: number,
  taxable = true,
  category?: LedgerItem['category'],
): LedgerItem {
  seq += 1
  return { section, name, amount, taxable, lineNo: seq, category: category ?? inferCategory('salary', section, name, taxable) }
}

function slip(over: Partial<PaidSlip> & { items: LedgerItem[] }): PaidSlip {
  const earnings = over.items.filter((row) => row.section === 'earning')
  const deductions = over.items.filter((row) => row.section === 'deduction')
  const gross = earnings.reduce((acc, row) => acc + row.amount, 0) + (over.consumptionTax ?? 0)
  const deduction = deductions.reduce((acc, row) => acc + row.amount, 0)
  return {
    id: over.id ?? `slip-${seq}`,
    memberId: over.memberId ?? 'm1',
    recipientName: over.recipientName ?? '佐藤 花子',
    kind: over.kind ?? 'salary',
    year: over.year ?? 2026,
    month: over.month ?? 9,
    payDate: over.payDate === undefined ? '2026-10-25' : over.payDate,
    attendance: over.attendance ?? {},
    grossTotal: gross,
    deductionTotal: deduction,
    netTotal: gross - deduction,
    taxableTotal: earnings.filter((row) => row.taxable).reduce((acc, row) => acc + row.amount, 0),
    consumptionTax: over.consumptionTax ?? 0,
    sent: over.sent ?? true,
    corrected: over.corrected ?? false,
    items: over.items,
  }
}

const salaryItems = (base: number): LedgerItem[] => [
  item('earning', '基本給', base),
  item('earning', '通勤手当', 10000, false),
  item('deduction', '健康保険料', 14850),
  item('deduction', '厚生年金保険料', 27450),
  item('deduction', '雇用保険料', 1650),
  item('deduction', '所得税', 6640),
  item('deduction', '住民税', 12000),
]

describe('賃金台帳', () => {
  it('列は支払日の順、項目は明細に出てきた順。合計の列を持つ', () => {
    const table = buildWageLedger([
      slip({ id: 'b', month: 10, payDate: '2026-11-25', items: [...salaryItems(300000), item('earning', '時間外手当', 20000)] }),
      slip({ id: 'a', month: 9, payDate: '2026-10-25', items: salaryItems(300000), attendance: { work_days: 20, work_hours: 160 } }),
    ])
    expect(table.columns).toEqual(['9月分', '10月分'])
    const labels = table.rows.map((row) => row.label)
    expect(labels.indexOf('基本給')).toBeLessThan(labels.indexOf('時間外手当'))
    const overtime = table.rows.find((row) => row.label === '時間外手当')!
    expect(overtime.values).toEqual([null, 20000])
    expect(overtime.total).toBe(20000)
    const gross = table.rows.find((row) => row.label === '支給合計')!
    expect(gross.total).toBe(310000 + 330000)
    const days = table.rows.find((row) => row.label === '労働日数')!
    expect(days.values).toEqual([20, null])
    // 記録の無い勤怠の項目（深夜など）は行を出さない。労働日数・労働時間数は出す
    expect(labels).not.toContain('深夜労働時間数')
    expect(labels).toContain('労働時間数')
  })

  it('賞与は「賞与」の列。訂正版は印を付ける', () => {
    const table = buildWageLedger([
      slip({ kind: 'bonus', month: 12, payDate: '2026-12-10', items: [item('earning', '賞与', 500000)] }),
      slip({ month: 11, payDate: '2026-12-10', corrected: true, items: salaryItems(300000) }),
    ])
    expect(table.columns).toEqual(['11月分（訂正）', '賞与'])
  })

  it('CSV の行: 見出し・項目・合計', () => {
    const rows = ledgerTableRows(buildWageLedger([slip({ items: salaryItems(300000) })]), true)
    expect(rows[0]).toEqual(['項目', '9月分', '合計'])
    expect(rows.some((row) => row[0] === '【支給】')).toBe(true)
  })
})

describe('源泉徴収簿', () => {
  it('総支給金額は所得税の対象の支給、社会保険料等は保険料の行、差引徴収税額は年末調整を含む', () => {
    const ledger = buildWithholdingLedger([
      slip({ month: 11, payDate: '2026-11-25', items: salaryItems(300000) }),
      slip({
        month: 12,
        payDate: '2026-12-25',
        items: [...salaryItems(300000), item('earning', '年末調整還付', 8000, false)],
      }),
      slip({ kind: 'bonus', month: 12, payDate: '2026-12-10', items: [item('earning', '賞与', 500000), item('deduction', '所得税', 30000)] }),
    ])
    expect(ledger.salary).toHaveLength(2)
    expect(ledger.salary[0]!.taxable).toBe(300000)
    expect(ledger.salary[0]!.social).toBe(14850 + 27450 + 1650)
    expect(ledger.salary[0]!.afterSocial).toBe(300000 - 43950)
    expect(ledger.salary[1]!.yearEnd).toBe(-8000)
    expect(ledger.salary[1]!.withheld).toBe(6640 - 8000)
    expect(ledger.bonusTotal.tax).toBe(30000)
    expect(ledger.total.tax).toBe(6640 * 2 + 30000)
    const table = withholdingLedgerTable(ledger)
    expect(table.rows.at(-1)!.label).toBe('合計')
  })

  it('種類が「そのほか」の保険・税らしい行があれば知らせる', () => {
    expect(
      ledgerWarnings([slip({ items: [item('earning', '基本給', 1), item('deduction', '社会保険料', 1, true, 'other')] })])[0],
    ).toContain('社会保険料')
    expect(ledgerWarnings([slip({ items: salaryItems(1) })])).toEqual([])
  })
})

describe('日額表の丙欄', () => {
  it('表の値（国税庁の令和8年分）', () => {
    expect(withholdingHei(3499, 2026)).toBe(0)
    expect(withholdingHei(9799, 2026)).toBe(0)
    expect(withholdingHei(9800, 2026)).toBe(1)
    expect(withholdingHei(12382, 2026)).toBe(90) // 源泉徴収のあらまし 設例
    expect(withholdingHei(13150, 2026)).toBe(119)
    expect(withholdingHei(23999, 2026)).toBe(738)
  })

  it('24,000 円以上は基準額の税額 ＋ 超える部分 × 率（1 円未満切り捨て）', () => {
    expect(withholdingHei(24000, 2026)).toBe(746)
    expect(withholdingHei(25000, 2026)).toBe(746 + Math.floor(1000 * 0.1021))
    expect(withholdingHei(26500, 2026)).toBe(1001)
    expect(withholdingHei(57500, 2026)).toBe(8608)
    expect(withholdingHei(116500, 2026)).toBe(28486)
    expect(withholdingHei(120000, 2026)).toBe(28486 + Math.floor(3500 * 0.4084))
  })

  it('表の無い年は null', () => {
    expect(withholdingHei(10000, 2030)).toBeNull()
  })

  const company: PayrollCompany = {
    prefecture: 'tokyo',
    healthRatePercent: null,
    careRatePercent: null,
    employmentBusiness: 'general',
    collection: 'next_month',
  }

  it('月にまとめて払う給与は、出勤日数で 1 日あたりにして引き、日数を掛ける', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 130000, commute: 0, payDate: '2026-10-25', year: 2026, month: 10, workDays: 10 },
      { ...EMPTY_PAYROLL_PROFILE, withholdingColumn: 'hei' },
      company,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // 1 日 13,000 円 → 115 円 × 10 日
    expect(result.deductions.find((row) => row.name === '所得税')?.amount).toBe(1150)
  })

  it('出勤日数が無ければ所得税を入れずに知らせる', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 130000, commute: 0, payDate: '2026-10-25', year: 2026, month: 10 },
      { ...EMPTY_PAYROLL_PROFILE, withholdingColumn: 'hei' },
      company,
    )
    expect(result.ok && result.deductions.some((row) => row.name === '所得税')).toBe(false)
    expect(result.ok && result.warnings.some((text) => text.includes('出勤日数'))).toBe(true)
  })

  it('入社から 2 か月を超えたら知らせる', () => {
    const result = calculatePayroll(
      { kind: 'salary', gross: 130000, commute: 0, payDate: '2026-10-25', year: 2026, month: 10, workDays: 10 },
      { ...EMPTY_PAYROLL_PROFILE, withholdingColumn: 'hei', hiredOn: '2026-08-01' },
      company,
    )
    expect(result.ok && result.warnings.some((text) => text.includes('2 か月を超えて'))).toBe(true)
  })
})

describe('給与仕訳', () => {
  const slips = [
    slip({ memberId: 'm1', items: salaryItems(300000) }),
    slip({ memberId: 'boss', recipientName: '山田 太郎', items: [item('earning', '役員報酬', 500000), item('deduction', '所得税', 20000)] }),
    slip({
      memberId: 'c1',
      kind: 'contract',
      consumptionTax: 10000,
      items: [item('earning', '業務委託報酬', 100000), item('earning', '立替経費', 3000, false), item('deduction', '源泉徴収税', 10210)],
    }),
  ]
  const entries = buildPayrollJournal(slips, new Set(['boss']), DEFAULT_JOURNAL_ACCOUNTS)

  it('支払日・種類ごとに 1 つ。借方と貸方は一致する', () => {
    expect(entries).toHaveLength(2)
    for (const entry of entries) expect(entry.debitTotal).toBe(entry.creditTotal)
  })

  it('役員は役員報酬、通勤手当は旅費交通費、控除は預り金の補助科目に分ける', () => {
    const salary = entries[0]!
    const find = (side: 'debit' | 'credit', account: string, sub = ''): number | undefined =>
      salary.lines.find((line) => line.side === side && line.account === account && line.sub === sub)?.amount
    expect(find('debit', '給料手当')).toBe(300000)
    expect(find('debit', '役員報酬')).toBe(500000)
    expect(find('debit', '旅費交通費')).toBe(10000)
    expect(find('credit', '預り金', '所得税')).toBe(6640 + 20000)
    expect(find('credit', '預り金', '住民税')).toBe(12000)
    expect(salary.memo).toContain('（2 名）')
  })

  it('業務委託は税込の外注費・立替経費・源泉所得税', () => {
    const contract = entries[1]!
    expect(contract.lines.find((line) => line.account === '外注費')?.amount).toBe(110000)
    expect(contract.lines.find((line) => line.sub === '立替経費')?.amount).toBe(3000)
    expect(contract.lines.find((line) => line.sub === '源泉所得税')?.amount).toBe(10210)
  })

  it('年末調整の還付は預り金（所得税）の借方', () => {
    const [entry] = buildPayrollJournal(
      [slip({ items: [...salaryItems(300000), item('earning', '年末調整還付', 8000, false)] })],
      new Set(),
      DEFAULT_JOURNAL_ACCOUNTS,
    )
    expect(entry!.lines.find((line) => line.side === 'debit' && line.sub === '所得税')?.amount).toBe(8000)
    expect(entry!.debitTotal).toBe(entry!.creditTotal)
  })

  it('勘定科目は会社設定で変えられ、空は既定に戻る', () => {
    const accounts = journalAccountsOf({ salary: '給与手当', payable: ' ' })
    expect(accounts.salary).toBe('給与手当')
    expect(accounts.payable).toBe('未払金')
  })

  it('CSV は同じ伝票番号の行が続く', () => {
    const rows = journalCsvRows(entries)
    expect(rows[0]![0]).toBe('伝票番号')
    expect(rows.filter((row) => row[0] === 1).length).toBeGreaterThan(1)
  })

  it('立替・精算の行は給与ではない', () => {
    // 名前ではなく行の種類で数える（「交通費」でも立替経費として選んであれば給与にしない）
    const [entry] = buildPayrollJournal(
      [slip({ items: [item('earning', '基本給', 200000), item('earning', '交通費', 3000, false, 'reimburse')] })],
      new Set(),
      DEFAULT_JOURNAL_ACCOUNTS,
    )
    expect(entry!.lines.find((line) => line.side === 'debit' && line.sub === '立替経費')?.amount).toBe(3000)
    expect(entry!.lines.find((line) => line.side === 'debit' && line.account === DEFAULT_JOURNAL_ACCOUNTS.salary)?.amount).toBe(200000)
  })

  it('名前を変えた社会保険料の行も、種類が社会保険料なら社会保険料として数える', () => {
    const ledger = buildWithholdingLedger([
      slip({ items: [item('earning', '基本給', 300000), item('deduction', '協会けんぽ', 15000, true, 'social')] }),
    ])
    expect(ledger.salary[0]!.social).toBe(15000)
    expect(ledger.salary[0]!.afterSocial).toBe(285000)
  })
})

describe('源泉所得税・住民税の納付', () => {
  const slips = [
    slip({ memberId: 'm1', items: salaryItems(300000) }),
    slip({ memberId: 'm1', kind: 'bonus', items: [item('earning', '賞与', 500000), item('deduction', '所得税', 30000)] }),
    slip({ memberId: 'm2', recipientName: '鈴木 一郎', items: salaryItems(250000) }),
    slip({ memberId: 'c1', kind: 'contract', items: [item('earning', '報酬', 100000), item('deduction', '源泉徴収税', 10210)] }),
    slip({ memberId: 'c2', kind: 'contract', items: [item('earning', '報酬', 50000)] }),
  ]

  it('給与・賞与の人員・支給額・税額。業務委託は源泉徴収した人だけ', () => {
    const summary = buildWithholdingSummary(slips)
    expect(summary.salary).toEqual({ people: 2, paid: 550000, tax: 6640 * 2 })
    expect(summary.bonus).toEqual({ people: 1, paid: 500000, tax: 30000 })
    expect(summary.employmentDue).toBe(6640 * 2 + 30000)
    expect(summary.contract).toEqual({ people: 1, paid: 100000, tax: 10210 })
  })

  it('住民税は市区町村ごと、未登録は最後', () => {
    const list = buildResidentTaxList(slips, (id) => (id === 'm1' ? '東京都品川区' : null))
    expect(list.map((city) => city.city)).toEqual(['東京都品川区', null])
    expect(list[0]!.total).toBe(12000)
  })

  it('種類ごとの集計', () => {
    const totals = summarizeByKind(slips)
    expect(totals.map((row) => row.kind)).toEqual(['salary', 'bonus', 'contract'])
    expect(totals[0]!.residentTax).toBe(24000)
    expect(totals[2]!.incomeTax).toBe(10210)
  })

  it('納める期限', () => {
    expect(dueDateOf({ year: 2026, month: 10 }, 'income_tax', false)).toBe('2026-11-10')
    expect(dueDateOf({ year: 2026, month: 12 }, 'income_tax', false)).toBe('2027-01-10')
    expect(dueDateOf({ year: 2026, month: 3 }, 'income_tax', true)).toBe('2026-07-10')
    expect(dueDateOf({ year: 2026, month: 10 }, 'income_tax', true)).toBe('2027-01-20')
    expect(dueDateOf({ year: 2026, month: 8 }, 'resident_tax', true)).toBe('2026-12-10')
    expect(dueDateOf({ year: 2026, month: 12 }, 'resident_tax', true)).toBe('2027-06-10')
    expect(dueDateOf({ year: 2027, month: 2 }, 'resident_tax', true)).toBe('2027-06-10')
    expect(specialPeriodOf({ year: 2027, month: 2 }, 'resident_tax')).toEqual({
      from: { year: 2026, month: 12 },
      to: { year: 2027, month: 5 },
    })
  })
})
