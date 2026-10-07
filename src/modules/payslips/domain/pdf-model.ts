/**
 * 給与明細 / 支払明細書の PDF に出す内容（純粋関数）。
 *
 * 【描画と分ける理由】
 *   請求書と同じ考え方。何を出すかをここで決め、どう描くかは pdf.tsx が受け持つ。
 *   こうすると「金額の並べ方」「表題の出し分け」を単体テストで固定できる。
 *
 * 【請求書の PdfModel を使い回さない】
 *   請求書は品目・数量・単価・税率の表で、インボイス制度の必須項目を検査する。
 *   給与明細は支給と控除の 2 つの並びで、消費税も数量も出てこない。
 *   同じ型に押し込むと、どちらの検査も中途半端になる。
 */

import {
  DEDUCTION_LABELS,
  EARNING_LABELS,
  NET_LABELS,
  PAYSLIP_TITLES,
  type PayslipKind,
} from './payslip'

const YEN = new Intl.NumberFormat('ja-JP')

export function formatYen(value: number): string {
  return `${YEN.format(value)}円`
}

export interface PayslipPdfInput {
  slipNumber: string
  kind: PayslipKind
  year: number
  month: number
  payDate: string | null
  note: string | null
  recipient: { name: string; employeeCode: string | null }
  earnings: ReadonlyArray<{ name: string; amount: number }>
  deductions: ReadonlyArray<{ name: string; amount: number }>
  totals: { gross: number; deduction: number; net: number }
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

export interface PayslipPdfModel {
  title: string
  slipNumber: string
  /** 「2026年10月分」 */
  period: string
  payDateLine: string
  recipientLines: string[]
  issuerLines: string[]
  /** いちばん大きく出す金額（差引支給額）。 */
  netLabel: string
  netAmount: string
  earningLabel: string
  deductionLabel: string
  earnings: PayslipPdfRow[]
  deductions: PayslipPdfRow[]
  earningTotal: string
  deductionTotal: string
  notes: string[]
}

export function buildPayslipPdfModel(
  payslip: PayslipPdfInput,
  issuer: PayslipIssuerInput,
): PayslipPdfModel {
  const recipientLines: string[] = []
  recipientLines.push(`${payslip.recipient.name} 様`)
  if (payslip.recipient.employeeCode !== null && payslip.recipient.employeeCode !== '') {
    recipientLines.push(`社員番号: ${payslip.recipient.employeeCode}`)
  }

  const issuerLines: string[] = []
  issuerLines.push(issuer.legalName ?? issuer.companyName)
  if (issuer.postalCode !== null && issuer.postalCode !== '') issuerLines.push(`〒${issuer.postalCode}`)
  if (issuer.address !== null && issuer.address !== '') issuerLines.push(issuer.address)
  if (issuer.tel !== null && issuer.tel !== '') issuerLines.push(`TEL: ${issuer.tel}`)
  if (issuer.email !== null && issuer.email !== '') issuerLines.push(issuer.email)

  const notes: string[] = []
  if (payslip.note !== null && payslip.note !== '') notes.push(payslip.note)
  // 支払の性質が後から分かるようにしておく。税の扱いが雇用と業務委託で違うため
  notes.push(
    payslip.kind === 'contract'
      ? '業務委託に対する報酬の明細です。源泉徴収税は控除として記載しています。'
      : '雇用契約に基づく給与の明細です。',
  )

  return {
    title: PAYSLIP_TITLES[payslip.kind],
    slipNumber: payslip.slipNumber,
    period: `${payslip.year}年${payslip.month}月分`,
    payDateLine:
      payslip.payDate === null || payslip.payDate === ''
        ? '支払日: —'
        : `支払日: ${payslip.payDate.replaceAll('-', '/')}`,
    recipientLines,
    issuerLines,
    netLabel: NET_LABELS[payslip.kind],
    netAmount: formatYen(payslip.totals.net),
    earningLabel: EARNING_LABELS[payslip.kind],
    deductionLabel: DEDUCTION_LABELS[payslip.kind],
    earnings: payslip.earnings.map((item) => ({
      name: item.name,
      amount: formatYen(item.amount),
    })),
    deductions: payslip.deductions.map((item) => ({
      name: item.name,
      amount: formatYen(item.amount),
    })),
    earningTotal: formatYen(payslip.totals.gross),
    deductionTotal: formatYen(payslip.totals.deduction),
    notes,
  }
}
