/**
 * 賃金台帳・源泉徴収簿（純粋関数。2026-10-26）。
 *
 * 【利用者の指示 2026-10-26】
 *   「給与周りを終わらせてください。フリーウェイ給与計算と同等の機能を」
 *   → 送った給与明細書・賞与明細書から、1 人・1 年ぶんの帳簿を作る。
 *
 * 【どの明細を載せるか】
 *   送信済みで、訂正版を送っていないもの（= 本人に届いた最新の内容。ZIP と同じ isArchivable）。
 *   作りかけ・送信待ち・破棄した明細は載せない（確定していない数字を帳簿にしない）。
 *   業務委託の支払明細書は載せない（給与ではない。支払調書で扱う）。
 *   年は支払日の年で分ける（所得税は支払の確定した日の年に属する）。支払日が無い明細は対象月の年。
 *
 * 【賃金台帳（労働基準法 108 条・施行規則 54 条）】
 *   載せる事項: 氏名・性別・賃金計算期間・労働日数・労働時間数・時間外／休日／深夜の労働時間数・
 *   基本給や手当などの種類ごとの額・控除の額。
 *   紙の台帳と同じく、行が項目・列が月（と賞与）。項目の行は明細に出てきた名前の順にそろえる。
 *
 * 【源泉徴収簿（国税庁の様式に合わせた集計）】
 *   給料・手当等と賞与等に分け、総支給金額（所得税の対象の支給）・社会保険料等の控除額・
 *   社会保険料等控除後の金額・算出税額（「所得税」の行）・年末調整による過不足・差引徴収税額を並べる。
 *   社会保険料等は、控除の行のうち SOCIAL_DEDUCTION_NAMES の名前の行の合計。
 *   名前で数えるので、行の名前を変えた明細は正しく数えられない（画面に注意を出す）。
 */

import type { Attendance, AttendanceKey, PayslipKind } from '@/modules/payslips/domain/payslip'

/** 社会保険料等として数える控除の行の名前（自動計算で入れる名前と同じ） */
export const SOCIAL_DEDUCTION_NAMES: readonly string[] = [
  '健康保険料',
  '介護保険料',
  '子ども・子育て支援金',
  '厚生年金保険料',
  '雇用保険料',
]

/** 所得税として数える控除の行の名前 */
export const INCOME_TAX_NAME = '所得税'

/** 年末調整の過不足を 12 月（など）の給与明細書に入れるときの行の名前 */
export const YEAR_END_REFUND_NAME = '年末調整還付'
export const YEAR_END_COLLECT_NAME = '年末調整徴収'

export interface LedgerItem {
  section: 'earning' | 'deduction'
  name: string
  amount: number
  taxable: boolean
  lineNo: number
}

export interface LedgerSlip {
  id: string
  kind: 'salary' | 'bonus'
  /** 対象月（賃金の締めの月） */
  year: number
  month: number
  payDate: string | null
  attendance: Attendance
  grossTotal: number
  deductionTotal: number
  netTotal: number
  /** 所得税の対象の支給の合計 */
  taxableTotal: number
  /** 訂正版か */
  corrected: boolean
  items: readonly LedgerItem[]
}

/** 送信済みの明細（業務委託の支払明細書を含む）。給与仕訳・納付一覧に使う */
export interface PaidSlip extends Omit<LedgerSlip, 'kind'> {
  kind: PayslipKind
  memberId: string
  recipientName: string
  /** 業務委託の消費税（給与・賞与は 0） */
  consumptionTax: number
  /** 送信済みか（年末調整では作りかけの明細も数えるため） */
  sent: boolean
}

/** 支払日の年（無ければ対象月の年） */
export function ledgerYearOf(slip: { payDate: string | null; year: number }): number {
  return slip.payDate !== null ? Number(slip.payDate.slice(0, 4)) : slip.year
}

/** 支払日 → 対象月 → 給与が先 の順 */
export function sortLedgerSlips<T extends LedgerSlip>(slips: readonly T[]): T[] {
  const key = (slip: LedgerSlip): string =>
    `${slip.payDate ?? `${slip.year}-${String(slip.month).padStart(2, '0')}-99`}|${slip.year * 100 + slip.month}|${slip.kind === 'salary' ? 0 : 1}`
  return [...slips].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
}

function payDateText(value: string | null): string {
  if (value === null) return ''
  const [year, month, day] = value.split('-')
  return `${Number(year)}/${Number(month)}/${Number(day)}`
}

/** 列の見出し（給与は「1月分」、賞与は「賞与」。訂正版は印を付ける） */
export function ledgerColumnLabel(slip: LedgerSlip): string {
  const base = slip.kind === 'salary' ? `${slip.month}月分` : '賞与'
  return slip.corrected ? `${base}（訂正）` : base
}

// ---------------------------------------------------------------------------
// 表の形（画面・CSV・PDF で同じものを使う）
// ---------------------------------------------------------------------------

export type LedgerCell = number | string | null

export interface LedgerRow {
  label: string
  /** 'group' は見出しの行（値を持たない） */
  kind: 'group' | 'value' | 'total'
  values: LedgerCell[]
  total: LedgerCell
}

export interface LedgerTable {
  columns: string[]
  rows: LedgerRow[]
}

function sum(values: readonly LedgerCell[]): number {
  return values.reduce<number>((acc, value) => acc + (typeof value === 'number' ? value : 0), 0)
}

/** 小数の誤差を消す（勤怠の時間は小数 2 桁まで） */
function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/** 明細に出てきた順（明細の順 → 行の順）に、名前を重ねずに並べる */
function itemNames(slips: readonly LedgerSlip[], section: LedgerItem['section']): string[] {
  const names: string[] = []
  for (const slip of slips) {
    const items = slip.items.filter((item) => item.section === section).sort((a, b) => a.lineNo - b.lineNo)
    for (const item of items) {
      const name = item.name.trim()
      if (!names.includes(name)) names.push(name)
    }
  }
  return names
}

function amountOf(slip: LedgerSlip, section: LedgerItem['section'], name: string): number | null {
  const items = slip.items.filter((item) => item.section === section && item.name.trim() === name)
  return items.length === 0 ? null : items.reduce((acc, item) => acc + item.amount, 0)
}

const LEDGER_ATTENDANCE: ReadonlyArray<{ key: AttendanceKey; label: string }> = [
  { key: 'work_days', label: '労働日数' },
  { key: 'work_hours', label: '労働時間数' },
  { key: 'overtime_hours', label: '時間外労働時間数' },
  { key: 'holiday_hours', label: '休日労働時間数' },
  { key: 'late_night_hours', label: '深夜労働時間数' },
  { key: 'absence_days', label: '欠勤日数' },
  { key: 'paid_leave_days', label: '有給休暇の日数' },
]

/** 業務委託の支払明細書を除く（帳簿は給与・賞与だけ） */
function employmentOnly(input: ReadonlyArray<Omit<LedgerSlip, 'kind'> & { kind: PayslipKind }>): LedgerSlip[] {
  return input.filter((slip): slip is LedgerSlip => slip.kind !== 'contract')
}

type AnySlip = Omit<LedgerSlip, 'kind'> & { kind: PayslipKind }

/** 賃金台帳 */
export function buildWageLedger(input: readonly AnySlip[]): LedgerTable {
  const slips = sortLedgerSlips(employmentOnly(input))
  const rows: LedgerRow[] = []
  const valueRow = (label: string, values: LedgerCell[], kind: LedgerRow['kind'] = 'value', total: LedgerCell = sum(values)): void => {
    rows.push({ label, kind, values, total })
  }

  // 列が多いので短く書く（賃金計算期間は「2025/12」、支払日は年を省いた「1/25」。帳簿は支払日の年ごと）
  valueRow(
    '賃金計算期間',
    slips.map((slip) => (slip.kind === 'salary' ? `${slip.year}/${slip.month}` : '賞与')),
    'value',
    null,
  )
  valueRow('支払日', slips.map((slip) => payDateText(slip.payDate).replace(/^\d{4}\//, '')), 'value', null)

  rows.push({ label: '勤怠', kind: 'group', values: slips.map(() => null), total: null })
  for (const field of LEDGER_ATTENDANCE) {
    const values = slips.map((slip) => (slip.kind === 'salary' ? (slip.attendance[field.key] ?? null) : null))
    // 1 か月も記録が無い項目は行ごと出さない（労働日数と労働時間数は必ず出す）
    if (values.every((value) => value === null) && field.key !== 'work_days' && field.key !== 'work_hours') continue
    valueRow(field.label, values, 'value', round2(sum(values)))
  }

  rows.push({ label: '支給', kind: 'group', values: slips.map(() => null), total: null })
  for (const name of itemNames(slips, 'earning')) {
    valueRow(name, slips.map((slip) => amountOf(slip, 'earning', name)))
  }
  valueRow('支給合計', slips.map((slip) => slip.grossTotal), 'total')

  rows.push({ label: '控除', kind: 'group', values: slips.map(() => null), total: null })
  for (const name of itemNames(slips, 'deduction')) {
    valueRow(name, slips.map((slip) => amountOf(slip, 'deduction', name)))
  }
  valueRow('控除合計', slips.map((slip) => slip.deductionTotal), 'total')
  valueRow('差引支給額', slips.map((slip) => slip.netTotal), 'total')

  return { columns: slips.map(ledgerColumnLabel), rows }
}

// ---------------------------------------------------------------------------
// 源泉徴収簿
// ---------------------------------------------------------------------------

export interface WithholdingLine {
  slipId: string
  kind: 'salary' | 'bonus'
  label: string
  payDate: string | null
  /** 総支給金額（所得税の対象の支給） */
  taxable: number
  /** 社会保険料等の控除額 */
  social: number
  /** 社会保険料等控除後の金額 */
  afterSocial: number
  /** 算出税額（「所得税」の行） */
  tax: number
  /** 年末調整による過不足（徴収は＋、還付は−） */
  yearEnd: number
  /** 差引徴収税額 = 算出税額 ＋ 年末調整の過不足 */
  withheld: number
}

export interface WithholdingTotals {
  taxable: number
  social: number
  afterSocial: number
  tax: number
  yearEnd: number
  withheld: number
}

export interface WithholdingLedger {
  salary: WithholdingLine[]
  bonus: WithholdingLine[]
  salaryTotal: WithholdingTotals
  bonusTotal: WithholdingTotals
  total: WithholdingTotals
}

function sumBy(slip: LedgerSlip, section: LedgerItem['section'], names: readonly string[]): number {
  return slip.items
    .filter((item) => item.section === section && names.includes(item.name.trim()))
    .reduce((acc, item) => acc + item.amount, 0)
}

export function withholdingLineOf(slip: LedgerSlip): WithholdingLine {
  const social = sumBy(slip, 'deduction', SOCIAL_DEDUCTION_NAMES)
  const tax = sumBy(slip, 'deduction', [INCOME_TAX_NAME])
  const yearEnd = sumBy(slip, 'deduction', [YEAR_END_COLLECT_NAME]) - sumBy(slip, 'earning', [YEAR_END_REFUND_NAME])
  return {
    slipId: slip.id,
    kind: slip.kind,
    // 前の年の 12 月分を 1 月に払ったときなど、支払日の年と違う月は年を付ける
    label:
      slip.kind === 'salary' && slip.year !== ledgerYearOf(slip)
        ? `${slip.year}年${ledgerColumnLabel(slip)}`
        : ledgerColumnLabel(slip),
    payDate: slip.payDate,
    taxable: slip.taxableTotal,
    social,
    afterSocial: Math.max(0, slip.taxableTotal - social),
    tax,
    yearEnd,
    withheld: tax + yearEnd,
  }
}

function totalsOf(lines: readonly WithholdingLine[]): WithholdingTotals {
  const add = (key: keyof WithholdingTotals): number => lines.reduce((acc, line) => acc + line[key], 0)
  return {
    taxable: add('taxable'),
    social: add('social'),
    afterSocial: add('afterSocial'),
    tax: add('tax'),
    yearEnd: add('yearEnd'),
    withheld: add('withheld'),
  }
}

export function buildWithholdingLedger(input: readonly AnySlip[]): WithholdingLedger {
  const slips = sortLedgerSlips(employmentOnly(input))
  const salary = slips.filter((slip) => slip.kind === 'salary').map(withholdingLineOf)
  const bonus = slips.filter((slip) => slip.kind === 'bonus').map(withholdingLineOf)
  return {
    salary,
    bonus,
    salaryTotal: totalsOf(salary),
    bonusTotal: totalsOf(bonus),
    total: totalsOf([...salary, ...bonus]),
  }
}

/** 源泉徴収簿を表の形にする（行が月・列が項目。国税庁の様式と同じ向き） */
export function withholdingLedgerTable(ledger: WithholdingLedger): LedgerTable {
  const columns = ['支払日', '総支給金額', '社会保険料等の控除額', '社会保険料等控除後の金額', '算出税額', '年末調整による過不足税額', '差引徴収税額']
  const rows: LedgerRow[] = []
  const line = (item: WithholdingLine): LedgerRow => ({
    label: item.label,
    kind: 'value',
    values: [payDateText(item.payDate), item.taxable, item.social, item.afterSocial, item.tax, item.yearEnd === 0 ? null : item.yearEnd, item.withheld],
    total: null,
  })
  const totalRow = (label: string, totals: WithholdingTotals): LedgerRow => ({
    label,
    kind: 'total',
    values: [null, totals.taxable, totals.social, totals.afterSocial, totals.tax, totals.yearEnd === 0 ? null : totals.yearEnd, totals.withheld],
    total: null,
  })
  rows.push({ label: '給料・手当等', kind: 'group', values: columns.map(() => null), total: null })
  rows.push(...ledger.salary.map(line))
  rows.push(totalRow('給料・手当等の計', ledger.salaryTotal))
  rows.push({ label: '賞与等', kind: 'group', values: columns.map(() => null), total: null })
  rows.push(...ledger.bonus.map(line))
  rows.push(totalRow('賞与等の計', ledger.bonusTotal))
  rows.push(totalRow('合計', ledger.total))
  return { columns, rows }
}

// ---------------------------------------------------------------------------
// 注意（名前で数えるための落とし穴を知らせる）
// ---------------------------------------------------------------------------

/** 源泉徴収簿の数え方で拾えていないかもしれない行 */
export function ledgerWarnings(input: readonly AnySlip[]): string[] {
  const warnings: string[] = []
  const known = new Set([...SOCIAL_DEDUCTION_NAMES, INCOME_TAX_NAME, YEAR_END_COLLECT_NAME])
  const suspicious = new Set<string>()
  for (const slip of input) {
    for (const item of slip.items) {
      const name = item.name.trim()
      if (item.section !== 'deduction' || known.has(name)) continue
      if (/保険|年金|所得税|源泉/.test(name)) suspicious.add(name)
    }
  }
  if (suspicious.size > 0) {
    warnings.push(
      `控除の行「${[...suspicious].join('」「')}」は、源泉徴収簿の社会保険料等・所得税に数えていません。` +
        `数える行は「${[...SOCIAL_DEDUCTION_NAMES, INCOME_TAX_NAME].join('」「')}」の名前の行だけです。`,
    )
  }
  return warnings
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** 表を CSV の行にする（先頭の列が項目、最後が合計）。見出しの行は項目名だけ */
export function ledgerTableRows(table: LedgerTable, withTotal: boolean): LedgerCell[][] {
  const header: LedgerCell[] = ['項目', ...table.columns, ...(withTotal ? ['合計'] : [])]
  return [
    header,
    ...table.rows.map((row) =>
      row.kind === 'group'
        ? [`【${row.label}】`]
        : [row.label, ...row.values, ...(withTotal ? [row.total] : [])],
    ),
  ]
}
