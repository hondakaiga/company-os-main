/**
 * 請求書 PDF に載せる内容を組み立てる（純粋関数）。
 *
 * 【描画と内容を分ける】
 *   何を・どの順で・どう表記するかはここで決め、単体テストで確かめる。
 *   描画（modules/invoices/pdf.tsx）は、ここで決まった文字列を並べるだけにする。
 *
 * 【インボイス制度の必須項目（要件 6-6）】
 *   1. 発行者の名称と登録番号      → issuerLines
 *   2. 取引年月日                  → issueDate
 *   3. 取引内容（軽減税率は明示）   → rows（8% の品目に「※」）
 *   4. 税率ごとの税抜合計と税率     → totalRows
 *   5. 税率ごとの消費税額           → totalRows
 *   6. 交付を受ける事業者の名称     → billTo
 *   欠けている項目は missingRequired に入れ、承認画面で警告する。
 */

import { buildBillTo } from './bill-to'
import { formatDate } from './invoice'

export interface PdfInvoiceInput {
  invoiceNumber: string
  issueDate: string
  dueDate: string
  subject: string
  note: string | null
  billTo: {
    name: string
    department: string | null
    contactName: string | null
    /** 取引先の敬称（御中／様）。省略・null なら自動。 */
    honorific?: string | null
  }
  items: ReadonlyArray<{
    name: string
    quantity: number
    unitPrice: number
    taxRate: number
    lineAmount: number
  }>
  totals: {
    subtotal10: number
    tax10: number
    subtotal8: number
    tax8: number
    subtotalExempt: number
    total: number
  }
}

export interface PdfIssuerInput {
  companyName: string
  legalName: string | null
  registrationNumber: string | null
  postalCode: string | null
  address: string | null
  tel: string | null
  email: string | null
  bankName: string | null
  bankBranch: string | null
  bankAccountType: 'ordinary' | 'checking' | null
  bankAccountNumber: string | null
  bankAccountHolder: string | null
}

export interface PdfRow {
  name: string
  quantity: string
  unitPrice: string
  taxRate: string
  amount: string
}

export interface PdfModel {
  title: string
  invoiceNumber: string
  issueDate: string
  billToLines: string[]
  issuerLines: string[]
  subject: string
  dueDate: string
  totalAmount: string
  rows: PdfRow[]
  totalRows: Array<{ label: string; value: string; strong?: boolean }>
  bankLines: string[]
  notes: string[]
  /** インボイス制度の必須項目のうち欠けているもの。空なら問題なし。 */
  missingRequired: string[]
}

const YEN = new Intl.NumberFormat('ja-JP')

export function formatYen(value: number): string {
  return `${YEN.format(value)}円`
}

/** 数量は整数ならそのまま、小数は末尾の 0 を落として表示する。 */
export function formatQuantity(value: number): string {
  return Number.isInteger(value) ? YEN.format(value) : String(Number(value.toFixed(3)))
}

function rateLabel(rate: number): string {
  if (rate === 0) return '対象外'
  return `${rate}%`
}

export const REDUCED_RATE_NOTE = '※は軽減税率対象'

export function buildPdfModel(invoice: PdfInvoiceInput, issuer: PdfIssuerInput): PdfModel {
  const billTo = buildBillTo({
    companyName: invoice.billTo.name,
    department: invoice.billTo.department,
    contactName: invoice.billTo.contactName,
    // 取引先に敬称が設定されていれば、一番下の宛名にその敬称を付ける（GAS 版と同じ）
    ...(invoice.billTo.honorific
      ? { personHonorific: invoice.billTo.honorific, organizationHonorific: invoice.billTo.honorific }
      : {}),
  })

  const hasReduced = invoice.items.some((item) => item.taxRate === 8)

  const rows: PdfRow[] = invoice.items.map((item) => ({
    // 軽減税率の品目には「※」を付す（要件 6-6）
    name: item.taxRate === 8 ? `${item.name} ※` : item.name,
    quantity: formatQuantity(item.quantity),
    unitPrice: formatYen(item.unitPrice),
    taxRate: rateLabel(item.taxRate),
    amount: formatYen(item.lineAmount),
  }))

  const t = invoice.totals
  const totalRows: PdfModel['totalRows'] = [
    { label: '10%対象', value: formatYen(t.subtotal10) },
    { label: '消費税(10%)', value: formatYen(t.tax10) },
  ]

  // 8% 対象が 0 円なら 8% の 2 行を出さない（要件 6-6）
  if (t.subtotal8 !== 0) {
    totalRows.push(
      { label: '8%対象', value: formatYen(t.subtotal8) },
      { label: '消費税(8%)', value: formatYen(t.tax8) },
    )
  }
  if (t.subtotalExempt !== 0) {
    totalRows.push({ label: '対象外', value: formatYen(t.subtotalExempt) })
  }
  totalRows.push({ label: '合計', value: formatYen(t.total), strong: true })

  const issuerName = issuer.legalName ?? issuer.companyName
  const issuerLines = [
    issuerName,
    issuer.registrationNumber !== null ? `登録番号 ${issuer.registrationNumber}` : null,
    issuer.postalCode !== null ? `〒${issuer.postalCode}` : null,
    issuer.address,
    issuer.tel !== null ? `TEL ${issuer.tel}` : null,
    issuer.email,
  ].filter((line): line is string => line !== null && line.trim() !== '')

  const accountType =
    issuer.bankAccountType === 'ordinary' ? '普通' : issuer.bankAccountType === 'checking' ? '当座' : null
  const bankMain = [issuer.bankName, issuer.bankBranch, accountType, issuer.bankAccountNumber]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join(' ')
  const bankLines = [
    bankMain !== '' ? bankMain : null,
    issuer.bankAccountHolder !== null ? `口座名義 ${issuer.bankAccountHolder}` : null,
  ].filter((line): line is string => line !== null)

  const notes = [
    ...(invoice.note !== null && invoice.note.trim() !== '' ? [invoice.note.trim()] : []),
    // 軽減税率の注記は備考に自動で追記する（要件 6-6）
    ...(hasReduced ? [REDUCED_RATE_NOTE] : []),
  ]

  const missingRequired: string[] = []
  if (issuerName.trim() === '') missingRequired.push('発行者の名称')
  if (issuer.registrationNumber === null) missingRequired.push('登録番号（会社設定 → 会社情報）')
  if (invoice.billTo.name.trim() === '') missingRequired.push('請求先の名称')
  if (invoice.items.length === 0) missingRequired.push('取引内容（明細）')

  return {
    title: '請求書',
    invoiceNumber: invoice.invoiceNumber,
    issueDate: formatDate(invoice.issueDate),
    billToLines: billTo.lines,
    issuerLines,
    subject: invoice.subject,
    dueDate: formatDate(invoice.dueDate),
    totalAmount: formatYen(t.total),
    rows,
    totalRows,
    bankLines,
    notes,
    missingRequired,
  }
}
