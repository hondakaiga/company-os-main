/**
 * 請求書 PDF の中身の組み立て・生成・保存（利用者のセッションで動く部分）。
 *
 *   承認時: 内容を読む → PDF を作る → 保存する → begin_invoice_send（DB）
 *
 * 送信そのもの（Cron からも呼ばれる）は send/delivery.ts にある。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { buildInvoiceFilePath } from '@/modules/files/domain/file-naming'
import { storeDocument } from '@/modules/files/documents'
import {
  parseOrganizationSettings,
  type OrganizationSettingRow,
  type OrganizationSettings,
} from '@/modules/organizations/settings'

import { isAccountType, type BankAccountSnapshot } from '@/modules/bank-accounts/domain/bank-account'

import { buildPdfModel, type PdfIssuerInput, type PdfModel } from './domain/pdf-model'
import { renderInvoicePdf } from './pdf'
import type { Invoice, InvoiceItem } from './repository'
import { previewNumber } from '@/modules/shared/domain/document-number'

// ---------------------------------------------------------------------------
// 会社情報（PDF の発行者欄・メールの差出人）
// ---------------------------------------------------------------------------

export interface OrganizationProfile {
  name: string
  legalName: string | null
  settings: OrganizationSettings
}

export async function loadOrganizationProfile(organizationId: string): Promise<OrganizationProfile> {
  const supabase = await createClient()

  const [{ data: org, error: orgError }, { data: rows, error: settingsError }] = await Promise.all([
    supabase.from('organizations').select('name, legal_name').eq('id', organizationId).single(),
    supabase.from('organization_settings').select('key, value').eq('organization_id', organizationId),
  ])

  if (orgError) throw new Error(`会社情報の取得に失敗しました: ${orgError.message}`)
  if (settingsError) throw new Error(`会社設定の取得に失敗しました: ${settingsError.message}`)

  const parsed = z.object({ name: z.string(), legal_name: z.string().nullable() }).parse(org)
  const { settings } = parseOrganizationSettings((rows ?? []) as OrganizationSettingRow[])

  return { name: parsed.name, legalName: parsed.legal_name, settings }
}

/**
 * PDF の発行者欄を組み立てる。
 *
 * 【振込先は請求書から取る】
 *   振込先は口座マスタ（bank_accounts）にあり、どの口座で請求したかは
 *   請求書に凍結されている（invoices.bank_snapshot）。
 *   後から口座を編集・削除しても、過去の請求書を再生成したときに
 *   振込先が変わってしまってはならないため、ここでは請求書側の内容を使う。
 *
 *   bank を渡さない場合（移行前に作られた請求書）は、会社設定の
 *   bank_* を予備として使う。新しい請求書は必ず bank を持つ。
 */
export function issuerFromProfile(
  profile: OrganizationProfile,
  bank: BankAccountSnapshot | null = null,
): PdfIssuerInput {
  const s = profile.settings
  return {
    companyName: profile.name,
    legalName: profile.legalName,
    registrationNumber: s.invoice_registration_number,
    postalCode: s.postal_code,
    address: s.address,
    tel: s.tel,
    email: s.contact_email,
    bankName: bank === null ? s.bank_name : nullIfBlank(bank.bankName),
    bankBranch: bank === null ? s.bank_branch : nullIfBlank(bank.bankBranch),
    bankAccountType: bank === null ? s.bank_account_type : accountTypeOrNull(bank.accountType),
    bankAccountNumber: bank === null ? s.bank_account_number : nullIfBlank(bank.accountNumber),
    bankAccountHolder: bank === null ? s.bank_account_holder : nullIfBlank(bank.accountHolder),
  }
}

function nullIfBlank(value: string): string | null {
  return value.trim() === '' ? null : value
}

/** 未知の種別は印字しない（「普通」「当座」以外を勝手に補わない）。 */
function accountTypeOrNull(value: string): 'ordinary' | 'checking' | null {
  return isAccountType(value) ? value : null
}

export function pdfModelFor(invoice: Invoice, items: readonly InvoiceItem[], profile: OrganizationProfile): PdfModel {
  return buildPdfModel(
    {
      invoiceNumber: previewNumber(invoice.invoiceNumber, 'invoice'),
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
      subject: invoice.subject,
      note: invoice.note,
      billTo: {
        name: invoice.billTo.name,
        department: invoice.billTo.department,
        contactName: invoice.billTo.contactName,
        honorific: invoice.billTo.honorific,
      },
      items,
      totals: {
        subtotal10: invoice.subtotal10,
        tax10: invoice.tax10,
        subtotal8: invoice.subtotal8,
        tax8: invoice.tax8,
        subtotalExempt: invoice.subtotalExempt,
        total: invoice.total,
      },
    },
    issuerFromProfile(profile, invoice.bank),
  )
}

// ---------------------------------------------------------------------------
// PDF の保存（要件 6-7）
// ---------------------------------------------------------------------------

/**
 * 承認時の PDF を保存し、ファイル ID を返す。
 *
 * 保存先: {区分フォルダ}/{取引先名}/{YYYYMMDD}_{請求概要}.pdf
 * 同名があれば請求書番号を付ける。修正して承認し直した場合は時刻も付ける。
 */
export async function storeInvoicePdf(input: {
  invoice: Invoice
  pdf: Uint8Array
  partnerCategory: string | null
  settings: OrganizationSettings
  uploadedBy: string | null
}): Promise<string> {
  const base = {
    partnerCategory: input.partnerCategory,
    partnerName: input.invoice.billTo.name,
    issueDate: input.invoice.issueDate,
    subject: input.invoice.subject,
    categoryMap: input.settings.file_categories,
  }

  const plain = buildInvoiceFilePath(base)
  const withNumber = buildInvoiceFilePath({ ...base, disambiguator: input.invoice.invoiceNumber })
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const withStamp = buildInvoiceFilePath({
    ...base,
    disambiguator: `${input.invoice.invoiceNumber}_${stamp}`,
  })

  return storeDocument({
    organizationId: input.invoice.organizationId,
    uploadedBy: input.uploadedBy,
    folders: ['invoices', ...plain.folders],
    fileNames: [plain.fileName, withNumber.fileName, withStamp.fileName],
    mimeType: 'application/pdf',
    bytes: input.pdf,
  })
}

export async function renderPdfFor(
  invoice: Invoice,
  items: readonly InvoiceItem[],
  profile: OrganizationProfile,
): Promise<{ model: PdfModel; bytes: Buffer }> {
  const model = pdfModelFor(invoice, items, profile)
  const bytes = await renderInvoicePdf(model)
  return { model, bytes }
}

