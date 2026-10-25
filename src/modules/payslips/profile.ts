/**
 * 明細の PDF の組み立て・生成・保存。
 *
 * 会社情報の読み込みは請求書と同じものを使い回す（loadOrganizationProfile）。
 * 変えるのは「何を載せるか」と「どこに置くか」だけにする。
 */

import 'server-only'

import { storeDocument } from '@/modules/files/documents'
import { loadOrganizationProfile, type OrganizationProfile } from '@/modules/invoices/profile'

import {
  buildPayslipPdfModel,
  type PayslipIssuerInput,
  type PayslipPdfModel,
} from './domain/pdf-model'
import { PAYSLIP_TITLES } from './domain/payslip'
import { renderPayslipPdf } from './pdf'
import { getPayslip, type Payslip, type PayslipItem } from './repository'

export { loadOrganizationProfile }
export type { OrganizationProfile }

export function issuerForPayslip(profile: OrganizationProfile): PayslipIssuerInput {
  const s = profile.settings
  return {
    companyName: profile.name,
    legalName: profile.legalName,
    postalCode: s.postal_code,
    address: s.address,
    tel: s.tel,
    email: s.contact_email,
  }
}

/**
 * 訂正版なら、元の明細を送った日時（038）。PDF とメールに「◯月◯日にお送りした明細の訂正」と書くのに使う。
 * 訂正版でなければ null。
 */
export async function loadCorrectionOf(
  organizationId: string,
  payslip: Payslip,
): Promise<{ originalSentAt: string } | null> {
  if (payslip.correctsPayslipId === null) return null
  const original = await getPayslip(organizationId, payslip.correctsPayslipId)
  const sentAt = original?.payslip.sentAt ?? null
  return sentAt === null ? null : { originalSentAt: sentAt }
}

export function payslipPdfModelFor(
  payslip: Payslip,
  items: readonly PayslipItem[],
  profile: OrganizationProfile,
  correctionOf: { originalSentAt: string } | null = null,
): PayslipPdfModel {
  return buildPayslipPdfModel(
    {
      kind: payslip.kind,
      year: payslip.year,
      month: payslip.month,
      payDate: payslip.payDate,
      note: payslip.note,
      recipient: {
        name: payslip.recipient.name,
        employeeCode: payslip.recipient.employeeCode,
        registrationNumber: payslip.recipient.registrationNumber,
        tradeName: payslip.recipient.tradeName,
      },
      earnings: items.filter((item) => item.section === 'earning'),
      deductions: items.filter((item) => item.section === 'deduction'),
      totals: {
        gross: payslip.grossTotal,
        deduction: payslip.deductionTotal,
        net: payslip.netTotal,
      },
      attendance: payslip.attendance,
      taxableTotal: payslip.taxableTotal,
      consumptionTaxRate: payslip.consumptionTaxRate,
      consumptionTax: payslip.consumptionTax,
      correctionOf,
    },
    issuerForPayslip(profile),
  )
}

export async function renderPdfForPayslip(
  payslip: Payslip,
  items: readonly PayslipItem[],
  profile: OrganizationProfile,
  correctionOf: { originalSentAt: string } | null = null,
): Promise<{ model: PayslipPdfModel; bytes: Buffer }> {
  const model = payslipPdfModelFor(payslip, items, profile, correctionOf)
  return { model, bytes: await renderPayslipPdf(model) }
}

/**
 * 明細の PDF を保存する。
 *
 * 【取引先ではなく人と月で分ける】
 *   請求書は取引先ごとにまとめるが、明細は「誰の・いつの分か」で探す。
 *   年 → 月 → 人 の順に置くと、月締めの作業とフォルダの並びが一致する。
 *
 * 【名前が重なったときは時刻を足す】
 *   破棄して作り直すと同じ人・同じ月の PDF が 2 つできる。
 *   時刻を足した名前へ逃がす（storeDocument が順に試す）。
 */
export async function storePayslipPdf(input: {
  payslip: Payslip
  pdf: Uint8Array
  uploadedBy: string | null
  organizationId: string
}): Promise<string> {
  const { payslip } = input
  const month = String(payslip.month).padStart(2, '0')
  const safeName = payslip.recipient.name.replace(/[\\/:*?"<>|]/g, '_')
  // 訂正版は名前で見分けられるようにする（038）
  const suffix = payslip.correctsPayslipId !== null ? '（訂正）' : ''

  return storeDocument({
    organizationId: input.organizationId,
    uploadedBy: input.uploadedBy,
    folders: ['payslips', String(payslip.year), month],
    fileNames: [
      `${payslip.year}-${month}_${PAYSLIP_TITLES[payslip.kind]}${suffix}_${safeName}.pdf`,
      `${payslip.year}-${month}_${PAYSLIP_TITLES[payslip.kind]}${suffix}_${safeName}_${Date.now()}.pdf`,
    ],
    mimeType: 'application/pdf',
    bytes: input.pdf,
  })
}
