/**
 * 給与の集計・給与仕訳・源泉所得税と住民税の納付一覧（純粋関数。2026-10-26）。
 *
 * 【利用者の指示 2026-10-26】範囲に「給与仕訳・住民税の納付一覧」を選択。
 *
 * 【もとにする明細】
 *   支払日がその月にある、送信済みの明細（訂正版を送った元の明細は除く）。
 *   源泉所得税と住民税は、支払った月の翌月 10 日までに納める（納期の特例を受けている会社は半年ごと）。
 *
 * 【給与仕訳】
 *   支払日・明細の種類（給与・賞与・業務委託）ごとに 1 つの仕訳にまとめる（人ごとには分けない）。
 *   借方: 給与（役員は役員報酬）・賞与・外注費、通勤手当、立替経費の精算
 *   貸方: 預り金（社会保険料・所得税・住民税・そのほかの控除）、差引支給額（未払金など）
 *   勘定科目の名前は会社設定（payroll_journal_accounts）で変えられる。
 *   会社が負担する社会保険料（法定福利費）は明細に無いため、ここでは作らない。
 *
 * 【行の分け方は名前で】
 *   通勤手当: 名前に「通勤」を含む支給の行
 *   立替経費: 名前に「立替」「精算」を含む支給の行、業務委託の課税でない行
 *   年末調整: 「年末調整還付」（支給）・「年末調整徴収」（控除）の行は所得税の預り金を増減させる
 */

import { isEmploymentKind, type PayslipKind } from '@/modules/payslips/domain/payslip'

import {
  INCOME_TAX_NAME,
  SOCIAL_DEDUCTION_NAMES,
  YEAR_END_COLLECT_NAME,
  YEAR_END_REFUND_NAME,
  type PaidSlip,
} from './ledger'

/** 業務委託の源泉徴収税の行の名前 */
export const CONTRACT_TAX_NAME = '源泉徴収税'
/** 住民税の行の名前 */
export const RESIDENT_TAX_NAME = '住民税'

// ---------------------------------------------------------------------------
// 勘定科目
// ---------------------------------------------------------------------------

export const JOURNAL_ACCOUNT_KEYS = [
  'salary',
  'officer',
  'bonus',
  'officer_bonus',
  'contract',
  'commute',
  'reimburse',
  'deposit',
  'payable',
] as const
export type JournalAccountKey = (typeof JOURNAL_ACCOUNT_KEYS)[number]
export type JournalAccounts = Record<JournalAccountKey, string>

export const JOURNAL_ACCOUNT_LABELS: Record<JournalAccountKey, string> = {
  salary: '給与（社員）',
  officer: '給与（役員）',
  bonus: '賞与（社員）',
  officer_bonus: '賞与（役員）',
  contract: '業務委託の報酬',
  commute: '通勤手当',
  reimburse: '立替経費の精算',
  deposit: '控除した額（社会保険料・所得税・住民税など）',
  payable: '差引支給額（支払う額）',
}

/** 既定の勘定科目（一般的な名前。会社設定で変えられる） */
export const DEFAULT_JOURNAL_ACCOUNTS: JournalAccounts = {
  salary: '給料手当',
  officer: '役員報酬',
  bonus: '賞与',
  officer_bonus: '役員賞与',
  contract: '外注費',
  commute: '旅費交通費',
  reimburse: '未払金',
  deposit: '預り金',
  payable: '未払金',
}

export function journalAccountsOf(value: Partial<Record<string, string>> | null | undefined): JournalAccounts {
  const accounts = { ...DEFAULT_JOURNAL_ACCOUNTS }
  for (const key of JOURNAL_ACCOUNT_KEYS) {
    const raw = value?.[key]
    if (typeof raw === 'string' && raw.trim() !== '') accounts[key] = raw.trim()
  }
  return accounts
}

// ---------------------------------------------------------------------------
// 行の分け方
// ---------------------------------------------------------------------------

export type EarningClass = 'pay' | 'commute' | 'reimburse' | 'year_end_refund'

export function classifyEarning(kind: PayslipKind, item: { name: string; taxable: boolean }): EarningClass {
  const name = item.name.trim()
  if (name === YEAR_END_REFUND_NAME) return 'year_end_refund'
  if (kind === 'contract') return item.taxable ? 'pay' : 'reimburse'
  if (/立替|精算/.test(name)) return 'reimburse'
  if (/通勤/.test(name)) return 'commute'
  return 'pay'
}

export type DeductionClass = 'social' | 'income_tax' | 'resident_tax' | 'other'

export function classifyDeduction(name: string): DeductionClass {
  const trimmed = name.trim()
  if (SOCIAL_DEDUCTION_NAMES.includes(trimmed)) return 'social'
  if (trimmed === INCOME_TAX_NAME || trimmed === CONTRACT_TAX_NAME || trimmed === YEAR_END_COLLECT_NAME) return 'income_tax'
  if (trimmed === RESIDENT_TAX_NAME) return 'resident_tax'
  return 'other'
}

// ---------------------------------------------------------------------------
// 給与仕訳
// ---------------------------------------------------------------------------

export interface JournalLine {
  side: 'debit' | 'credit'
  account: string
  /** 補助科目（預り金の内訳など）。無ければ '' */
  sub: string
  amount: number
}

export interface JournalEntry {
  /** 伝票の番号（1 から。CSV で同じ仕訳の行をまとめる） */
  no: number
  date: string
  memo: string
  lines: JournalLine[]
  debitTotal: number
  creditTotal: number
}

const KIND_MEMO: Record<PayslipKind, string> = { salary: '給与', bonus: '賞与', contract: '業務委託の報酬' }

function addLine(lines: JournalLine[], side: JournalLine['side'], account: string, sub: string, amount: number): void {
  if (amount === 0) return
  const found = lines.find((line) => line.side === side && line.account === account && line.sub === sub)
  if (found !== undefined) found.amount += amount
  else lines.push({ side, account, sub, amount })
}

/**
 * 支払日・種類ごとの仕訳。officerIds は役員のメンバー（役員報酬・役員賞与に分ける）。
 * 借方と貸方は必ず一致する（支給の合計 ＝ 控除の合計 ＋ 差引支給額。明細の合計は DB が行から出している）。
 */
export function buildPayrollJournal(
  slips: readonly PaidSlip[],
  officerIds: ReadonlySet<string>,
  accounts: JournalAccounts,
): JournalEntry[] {
  const groups = new Map<string, PaidSlip[]>()
  for (const slip of slips) {
    const date = slip.payDate ?? `${slip.year}-${String(slip.month).padStart(2, '0')}-01`
    const key = `${date}|${slip.kind}`
    groups.set(key, [...(groups.get(key) ?? []), slip])
  }
  const order: Record<PayslipKind, number> = { salary: 0, bonus: 1, contract: 2 }
  const keys = [...groups.keys()].sort((a, b) => {
    const [dateA, kindA] = a.split('|') as [string, PayslipKind]
    const [dateB, kindB] = b.split('|') as [string, PayslipKind]
    return dateA < dateB ? -1 : dateA > dateB ? 1 : order[kindA] - order[kindB]
  })

  return keys.map((key, index) => {
    const [date, kind] = key.split('|') as [string, PayslipKind]
    const group = groups.get(key)!
    const lines: JournalLine[] = []
    for (const slip of group) {
      const officer = officerIds.has(slip.memberId)
      const payAccount =
        kind === 'contract'
          ? accounts.contract
          : kind === 'bonus'
            ? officer
              ? accounts.officer_bonus
              : accounts.bonus
            : officer
              ? accounts.officer
              : accounts.salary
      for (const item of slip.items) {
        if (item.section === 'earning') {
          const kindOf = classifyEarning(slip.kind, item)
          if (kindOf === 'pay') addLine(lines, 'debit', payAccount, '', item.amount)
          else if (kindOf === 'commute') addLine(lines, 'debit', accounts.commute, '', item.amount)
          else if (kindOf === 'reimburse') addLine(lines, 'debit', accounts.reimburse, '立替経費', item.amount)
          // 年末調整の還付: 預かっている所得税を本人に返す
          else addLine(lines, 'debit', accounts.deposit, INCOME_TAX_NAME, item.amount)
        } else {
          const kindOf = classifyDeduction(item.name)
          const sub =
            kindOf === 'income_tax'
              ? slip.kind === 'contract'
                ? '源泉所得税'
                : INCOME_TAX_NAME
              : item.name.trim()
          addLine(lines, 'credit', accounts.deposit, sub, item.amount)
        }
      }
      // 業務委託の消費税は報酬と同じ科目に入れる（税込の外注費）
      if (slip.consumptionTax > 0) addLine(lines, 'debit', payAccount, '', slip.consumptionTax)
      addLine(lines, 'credit', accounts.payable, kind === 'contract' ? '業務委託' : KIND_MEMO[kind], slip.netTotal)
    }
    const debitTotal = lines.filter((line) => line.side === 'debit').reduce((acc, line) => acc + line.amount, 0)
    const creditTotal = lines.filter((line) => line.side === 'credit').reduce((acc, line) => acc + line.amount, 0)
    const people = new Set(group.map((slip) => slip.memberId)).size
    const months = [...new Set(group.map((slip) => `${slip.year}年${slip.month}月分`))]
    return {
      no: index + 1,
      date,
      memo: `${months.join('・')} ${KIND_MEMO[kind]}（${people} 名）`,
      lines: [...lines.filter((line) => line.side === 'debit'), ...lines.filter((line) => line.side === 'credit')],
      debitTotal,
      creditTotal,
    }
  })
}

/** 会計ソフトに取り込む形の行（伝票番号・日付・借方・貸方・摘要）。複合仕訳は同じ伝票番号の行が続く */
export function journalCsvRows(entries: readonly JournalEntry[]): Array<Array<string | number>> {
  const header = ['伝票番号', '日付', '借方勘定科目', '借方補助科目', '借方金額', '貸方勘定科目', '貸方補助科目', '貸方金額', '摘要']
  const rows: Array<Array<string | number>> = [header]
  for (const entry of entries) {
    const date = entry.date.replaceAll('-', '/')
    const debits = entry.lines.filter((line) => line.side === 'debit')
    const credits = entry.lines.filter((line) => line.side === 'credit')
    const count = Math.max(debits.length, credits.length)
    for (let index = 0; index < count; index += 1) {
      const debit = debits[index]
      const credit = credits[index]
      rows.push([
        entry.no,
        date,
        debit?.account ?? '',
        debit?.sub ?? '',
        debit?.amount ?? '',
        credit?.account ?? '',
        credit?.sub ?? '',
        credit?.amount ?? '',
        entry.memo,
      ])
    }
  }
  return rows
}

// ---------------------------------------------------------------------------
// 源泉所得税の納付（給与所得・退職所得等の所得税徴収高計算書・報酬・料金等の所得税徴収高計算書）
// ---------------------------------------------------------------------------

export interface WithholdingRow {
  people: number
  /** 支給額（所得税の対象の支給。業務委託は税抜の報酬） */
  paid: number
  tax: number
}

export interface WithholdingSummary {
  salary: WithholdingRow
  bonus: WithholdingRow
  /** 年末調整による不足税額（徴収）と超過税額（還付） */
  yearEndCollect: number
  yearEndRefund: number
  /** 給与・賞与で納める額 = 税額 ＋ 不足税額 − 超過税額 */
  employmentDue: number
  /** 業務委託の報酬（源泉徴収したものだけ） */
  contract: WithholdingRow
}

function sumItems(slip: PaidSlip, section: 'earning' | 'deduction', names: readonly string[]): number {
  return slip.items
    .filter((item) => item.section === section && names.includes(item.name.trim()))
    .reduce((acc, item) => acc + item.amount, 0)
}

export function buildWithholdingSummary(slips: readonly PaidSlip[]): WithholdingSummary {
  const row = (kind: PayslipKind, taxName: string): WithholdingRow => {
    const target = slips.filter((slip) => slip.kind === kind)
    const taxed = kind === 'contract' ? target.filter((slip) => sumItems(slip, 'deduction', [taxName]) > 0) : target
    return {
      people: new Set(taxed.map((slip) => slip.memberId)).size,
      paid: taxed.reduce((acc, slip) => acc + slip.taxableTotal, 0),
      tax: taxed.reduce((acc, slip) => acc + sumItems(slip, 'deduction', [taxName]), 0),
    }
  }
  const salary = row('salary', INCOME_TAX_NAME)
  const bonus = row('bonus', INCOME_TAX_NAME)
  const employment = slips.filter((slip) => isEmploymentKind(slip.kind))
  const yearEndCollect = employment.reduce((acc, slip) => acc + sumItems(slip, 'deduction', [YEAR_END_COLLECT_NAME]), 0)
  const yearEndRefund = employment.reduce((acc, slip) => acc + sumItems(slip, 'earning', [YEAR_END_REFUND_NAME]), 0)
  return {
    salary,
    bonus,
    yearEndCollect,
    yearEndRefund,
    employmentDue: salary.tax + bonus.tax + yearEndCollect - yearEndRefund,
    contract: row('contract', CONTRACT_TAX_NAME),
  }
}

// ---------------------------------------------------------------------------
// 住民税（特別徴収）の納付一覧
// ---------------------------------------------------------------------------

export interface ResidentTaxCity {
  /** 市区町村。未登録は null */
  city: string | null
  people: Array<{ memberId: string; name: string; amount: number }>
  total: number
}

/** 市区町村ごと（登録の無い人は最後に「未登録」としてまとめる） */
export function buildResidentTaxList(
  slips: readonly PaidSlip[],
  cityOf: (memberId: string) => string | null,
): ResidentTaxCity[] {
  const byCity = new Map<string | null, Map<string, { name: string; amount: number }>>()
  for (const slip of slips) {
    if (!isEmploymentKind(slip.kind)) continue
    const amount = sumItems(slip, 'deduction', [RESIDENT_TAX_NAME])
    if (amount === 0) continue
    const city = cityOf(slip.memberId)
    const people = byCity.get(city) ?? new Map<string, { name: string; amount: number }>()
    const current = people.get(slip.memberId) ?? { name: slip.recipientName, amount: 0 }
    current.amount += amount
    people.set(slip.memberId, current)
    byCity.set(city, people)
  }
  return [...byCity.entries()]
    .map(([city, people]) => {
      const list = [...people.entries()]
        .map(([memberId, value]) => ({ memberId, ...value }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ja'))
      return { city, people: list, total: list.reduce((acc, item) => acc + item.amount, 0) }
    })
    .sort((a, b) => (a.city === null ? 1 : b.city === null ? -1 : a.city.localeCompare(b.city, 'ja')))
}

// ---------------------------------------------------------------------------
// 納期限
// ---------------------------------------------------------------------------

/**
 * 支払った月の分を納める期限（'YYYY-MM-DD'）。土日祝日なら翌営業日になる（ここでは動かさない）。
 *   原則: 翌月 10 日
 *   納期の特例（源泉所得税）: 1〜6 月分は 7 月 10 日、7〜12 月分は翌年 1 月 20 日
 *   納期の特例（住民税）: 6〜11 月分は 12 月 10 日、12〜翌 5 月分は 6 月 10 日
 */
export function dueDateOf(
  pay: { year: number; month: number },
  kind: 'income_tax' | 'resident_tax',
  special: boolean,
): string {
  const ymd = (year: number, month: number, day: number): string =>
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  if (!special) {
    return pay.month === 12 ? ymd(pay.year + 1, 1, 10) : ymd(pay.year, pay.month + 1, 10)
  }
  if (kind === 'income_tax') {
    return pay.month <= 6 ? ymd(pay.year, 7, 10) : ymd(pay.year + 1, 1, 20)
  }
  if (pay.month >= 6 && pay.month <= 11) return ymd(pay.year, 12, 10)
  return pay.month === 12 ? ymd(pay.year + 1, 6, 10) : ymd(pay.year, 6, 10)
}

/** 納期の特例のとき、同じ期限にまとめて納める月の範囲（支払月） */
export function specialPeriodOf(
  pay: { year: number; month: number },
  kind: 'income_tax' | 'resident_tax',
): { from: { year: number; month: number }; to: { year: number; month: number } } {
  if (kind === 'income_tax') {
    return pay.month <= 6
      ? { from: { year: pay.year, month: 1 }, to: { year: pay.year, month: 6 } }
      : { from: { year: pay.year, month: 7 }, to: { year: pay.year, month: 12 } }
  }
  if (pay.month >= 6 && pay.month <= 11) {
    return { from: { year: pay.year, month: 6 }, to: { year: pay.year, month: 11 } }
  }
  return pay.month === 12
    ? { from: { year: pay.year, month: 12 }, to: { year: pay.year + 1, month: 5 } }
    : { from: { year: pay.year - 1, month: 12 }, to: { year: pay.year, month: 5 } }
}

// ---------------------------------------------------------------------------
// 月の集計（種類ごと）
// ---------------------------------------------------------------------------

export interface KindTotal {
  kind: PayslipKind
  slips: number
  people: number
  gross: number
  social: number
  incomeTax: number
  residentTax: number
  other: number
  deduction: number
  net: number
}

export function summarizeByKind(slips: readonly PaidSlip[]): KindTotal[] {
  const kinds: PayslipKind[] = ['salary', 'bonus', 'contract']
  return kinds
    .map((kind) => {
      const target = slips.filter((slip) => slip.kind === kind)
      const total: KindTotal = {
        kind,
        slips: target.length,
        people: new Set(target.map((slip) => slip.memberId)).size,
        gross: 0,
        social: 0,
        incomeTax: 0,
        residentTax: 0,
        other: 0,
        deduction: 0,
        net: 0,
      }
      for (const slip of target) {
        total.gross += slip.grossTotal
        total.deduction += slip.deductionTotal
        total.net += slip.netTotal
        for (const item of slip.items) {
          if (item.section !== 'deduction') continue
          const kindOf = classifyDeduction(item.name)
          if (kindOf === 'social') total.social += item.amount
          else if (kindOf === 'income_tax') total.incomeTax += item.amount
          else if (kindOf === 'resident_tax') total.residentTax += item.amount
          else total.other += item.amount
        }
      }
      return total
    })
    .filter((total) => total.slips > 0)
}
