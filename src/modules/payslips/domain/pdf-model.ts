/**
 * 給与明細書・賞与明細書・支払明細書の PDF に出す内容（純粋関数）。ADR 0021。
 *
 * 【描画と分ける理由】
 *   請求書と同じ考え方。何を出すかをここで決め、どう描くかは pdf.tsx が受け持つ。
 *   こうすると「金額の並べ方」「表題の出し分け」を単体テストで固定できる。
 *
 * 【雇用と業務委託は書式がまったく違う】（2026-10-25 利用者の指示「全くの別物なのでフォーマット変更必須」）
 *   雇用（給与明細書・賞与明細書）
 *     勤怠（給与だけ）→ 支給 → 控除（社会保険料 → 税金 → そのほかの順。見出しは付けない）→ 合計（総支給額・控除合計・差引支給額）
 *   業務委託（支払明細書）
 *     支払先（屋号・登録番号）→ 報酬（税抜）・消費税・報酬の合計 → 立替経費 → 差引（源泉徴収税など）→ お支払額
 *     登録番号のある方には、インボイス制度の仕入明細書として使えるよう、確認の期限の一文を載せる
 *
 * 【請求書の PdfModel を使い回さない】
 *   請求書は品目・数量・単価・税率の表で、インボイス制度の必須項目を検査する。
 *   明細は支給と控除の並びで、数量も出てこない。同じ型に押し込むと、どちらの検査も中途半端になる。
 */

import { categoryOf, type ItemCategory } from './item-category'
import {
  ATTENDANCE_FIELDS,
  PAYSLIP_TITLES,
  correctionNotice,
  formatAttendanceValue,
  type Attendance,
  type PayslipKind,
} from './payslip'

const YEN = new Intl.NumberFormat('ja-JP')

export function formatYen(value: number): string {
  return `${YEN.format(value)}円`
}

export interface PayslipPdfInput {
  kind: PayslipKind
  year: number
  month: number
  payDate: string | null
  note: string | null
  recipient: {
    name: string
    employeeCode: string | null
    registrationNumber?: string | null
    tradeName?: string | null
  }
  earnings: ReadonlyArray<{ name: string; amount: number; taxable?: boolean; category?: ItemCategory | null }>
  deductions: ReadonlyArray<{ name: string; amount: number; category?: ItemCategory | null }>
  totals: { gross: number; deduction: number; net: number }
  attendance?: Attendance
  taxableTotal?: number
  consumptionTaxRate?: number | null
  consumptionTax?: number
  /** 訂正版のとき、元の明細を送った日時（038）。表題に「（訂正）」を付け、備考の頭に一文を載せる */
  correctionOf?: { originalSentAt: string } | null
}

export interface PayslipIssuerInput {
  companyName: string
  legalName: string | null
  postalCode: string | null
  address: string | null
  tel: string | null
  email: string | null
}

export interface PayslipPdfRow {
  name: string
  amount: string
}

interface CommonModel {
  title: string
  /** 「2026年10月分」 */
  period: string
  payDateLine: string
  recipientLines: string[]
  issuerLines: string[]
  /** いちばん大きく出す金額（差引支給額・お支払額）。 */
  netLabel: string
  netAmount: string
  notes: string[]
}

/** 給与明細書・賞与明細書 */
export interface EmploymentPdfModel extends CommonModel {
  format: 'employment'
  /** 勤怠（給与明細書だけ。入れた項目だけ） */
  attendance: Array<{ label: string; value: string }>
  earnings: PayslipPdfRow[]
  /** 総支給額 */
  earningTotal: string
  /**
   * 控除の行。社会保険料 → 税金 → そのほかの順に並べる（見出しは付けない）。
   * 2026-10-25 利用者の指示「（税）は不要なら無くして」で、〔社会保険〕〔税〕などの見出しをやめた。
   */
  deductions: PayslipPdfRow[]
  deductionTotal: string
  /** 合計の段 */
  summary: Array<{ label: string; value: string }>
}

/** 支払明細書（業務委託） */
export interface ContractPdfModel extends CommonModel {
  format: 'contract'
  /** 報酬（税抜）の行 */
  fees: PayslipPdfRow[]
  feeSubtotal: string
  /** 「消費税（10%）」。載せないなら null */
  taxLine: PayslipPdfRow | null
  /** 報酬の合計（税込） */
  feeTotal: string
  expenses: PayslipPdfRow[]
  expenseTotal: string
  withholdings: PayslipPdfRow[]
  deductionTotal: string
  summary: Array<{ label: string; value: string }>
}

export type PayslipPdfModel = EmploymentPdfModel | ContractPdfModel

/** 控除の行の組（社会保険料 → 税金 → そのほか）。行の種類で分ける（041。種類の無い古い行は名前から） */
const TAX_CATEGORIES: readonly ItemCategory[] = ['income_tax', 'year_end', 'resident_tax']

function rows(items: ReadonlyArray<{ name: string; amount: number }>): PayslipPdfRow[] {
  return items.map((item) => ({ name: item.name, amount: formatYen(item.amount) }))
}

function sum(items: ReadonlyArray<{ amount: number }>): number {
  return items.reduce((total, item) => total + item.amount, 0)
}

export function buildPayslipPdfModel(payslip: PayslipPdfInput, issuer: PayslipIssuerInput): PayslipPdfModel {
  const contract = payslip.kind === 'contract'
  const correction = payslip.correctionOf ?? null

  const recipientLines: string[] = []
  const tradeName = payslip.recipient.tradeName ?? null
  const registration = payslip.recipient.registrationNumber ?? null
  if (contract && tradeName !== null && tradeName !== '') {
    recipientLines.push(`${tradeName} ${payslip.recipient.name} 様`)
  } else {
    recipientLines.push(`${payslip.recipient.name} 様`)
  }
  if (!contract && payslip.recipient.employeeCode !== null && payslip.recipient.employeeCode !== '') {
    recipientLines.push(`社員番号: ${payslip.recipient.employeeCode}`)
  }
  if (contract) {
    recipientLines.push(registration !== null && registration !== '' ? `登録番号: ${registration}` : '登録番号: なし')
  }

  const issuerLines: string[] = []
  issuerLines.push(issuer.legalName ?? issuer.companyName)
  if (issuer.postalCode !== null && issuer.postalCode !== '') issuerLines.push(`〒${issuer.postalCode}`)
  if (issuer.address !== null && issuer.address !== '') issuerLines.push(issuer.address)
  if (issuer.tel !== null && issuer.tel !== '') issuerLines.push(`TEL: ${issuer.tel}`)
  if (issuer.email !== null && issuer.email !== '') issuerLines.push(issuer.email)

  const common: CommonModel = {
    title: correction !== null ? `${PAYSLIP_TITLES[payslip.kind]}（訂正）` : PAYSLIP_TITLES[payslip.kind],
    period: payslip.kind === 'bonus' ? `${payslip.year}年${payslip.month}月 賞与` : `${payslip.year}年${payslip.month}月分`,
    payDateLine:
      payslip.payDate === null || payslip.payDate === ''
        ? '支払日: —'
        : `支払日: ${payslip.payDate.replaceAll('-', '/')}`,
    recipientLines,
    issuerLines,
    netLabel: contract ? 'お支払額' : '差引支給額',
    netAmount: formatYen(payslip.totals.net),
    notes: [
      ...(correction !== null ? [correctionNotice(correction.originalSentAt)] : []),
      ...(payslip.note !== null && payslip.note !== '' ? [payslip.note] : []),
    ],
  }

  if (contract) {
    const fees = payslip.earnings.filter((item) => item.taxable !== false)
    const expenses = payslip.earnings.filter((item) => item.taxable === false)
    const rate = payslip.consumptionTaxRate ?? null
    const tax = payslip.consumptionTax ?? 0
    const feeSubtotal = sum(fees)

    const notes = [...common.notes]
    notes.push(
      rate === null
        ? '業務委託に対する報酬の明細です。源泉徴収税は差引として記載しています。'
        : `業務委託に対する報酬の明細です。消費税は税抜の報酬の合計に ${rate}% を掛けて 1 回だけ計算し、源泉徴収税は税抜の報酬に対して計算しています。`,
    )
    if (registration !== null && registration !== '' && rate !== null) {
      notes.push(
        '本書は、記載の取引について当社が作成した支払明細書（仕入明細書）です。記載内容に誤りがある場合は、受け取ってから 7 日以内にご連絡ください。ご連絡が無い場合は、内容をご確認いただいたものとして取り扱います。',
      )
    }

    return {
      ...common,
      format: 'contract',
      notes,
      fees: rows(fees),
      feeSubtotal: formatYen(feeSubtotal),
      taxLine: rate === null ? null : { name: `消費税（${rate}%）`, amount: formatYen(tax) },
      feeTotal: formatYen(feeSubtotal + tax),
      expenses: rows(expenses),
      expenseTotal: formatYen(sum(expenses)),
      withholdings: rows(payslip.deductions),
      deductionTotal: formatYen(payslip.totals.deduction),
      summary: [
        { label: '報酬の合計（税込）', value: formatYen(feeSubtotal + tax) },
        ...(expenses.length > 0 ? [{ label: '立替経費', value: formatYen(sum(expenses)) }] : []),
        { label: '差引の合計', value: formatYen(payslip.totals.deduction) },
      ],
    }
  }

  // 雇用（給与明細書・賞与明細書）
  const attendance =
    payslip.kind === 'salary'
      ? ATTENDANCE_FIELDS.filter((field) => payslip.attendance?.[field.key] !== undefined).map((field) => ({
          label: field.label,
          value: formatAttendanceValue(payslip.attendance![field.key]!, field.unit),
        }))
      : []

  const deductionCategory = (item: (typeof payslip.deductions)[number]): ItemCategory =>
    categoryOf(payslip.kind, { section: 'deduction', name: item.name, category: item.category ?? null })
  const social = payslip.deductions.filter((item) => deductionCategory(item) === 'social')
  const taxes = payslip.deductions.filter((item) => TAX_CATEGORIES.includes(deductionCategory(item)))
  const others = payslip.deductions.filter(
    (item) => deductionCategory(item) !== 'social' && !TAX_CATEGORIES.includes(deductionCategory(item)),
  )
  const deductions = rows([...social, ...taxes, ...others])

  const taxable = payslip.taxableTotal ?? sum(payslip.earnings.filter((item) => item.taxable !== false))
  const nonTaxable = sum(payslip.earnings.filter((item) => item.taxable === false))

  const summary = [
    { label: '総支給額', value: formatYen(payslip.totals.gross) },
    ...(nonTaxable > 0 ? [{ label: 'うち非課税', value: formatYen(nonTaxable) }] : []),
    ...(social.length > 0 ? [{ label: '社会保険料の合計', value: formatYen(sum(social)) }] : []),
    { label: '課税対象額', value: formatYen(Math.max(0, taxable - sum(social))) },
    { label: '控除合計', value: formatYen(payslip.totals.deduction) },
  ]

  return {
    ...common,
    format: 'employment',
    attendance,
    earnings: rows(payslip.earnings).map((row, index) =>
      payslip.earnings[index]!.taxable === false && !row.name.includes('非課税') ? { ...row, name: `${row.name}（非課税）` } : row,
    ),
    earningTotal: formatYen(payslip.totals.gross),
    deductions,
    deductionTotal: formatYen(payslip.totals.deduction),
    summary,
  }
}
