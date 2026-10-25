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
import { renderPayslipPdf } from './pdf'
import type { Payslip, PayslipItem } from './repository'
import { previewNumber } from '@/modules/shared/domain/document-number'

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

export function payslipPdfModelFor(
  payslip: Payslip,
  items: readonly PayslipItem[],
  profile: OrganizationProfile,
): PayslipPdfModel {
  return buildPayslipPdfModel(
    {
      slipNumber: previewNumber(payslip.slipNumber, 'payslip'),
      showNumber: profile.settings.payslip_show_number,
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
    },
    issuerForPayslip(profile),
  )
}

export async function renderPdfForPayslip(
  payslip: Payslip,
  items: readonly PayslipItem[],
  profile: OrganizationProfile,
): Promise<{ model: PayslipPdfModel; bytes: Buffer }> {
  const model = payslipPdfModelFor(payslip, items, profile)
  return { model, bytes: await renderPayslipPdf(model) }
}

/**
 * 明細の PDF を保存する。
 *
 * 【取引先ではなく人と月で分ける】
 *   請求書は取引先ごとにまとめるが、明細は「誰の・いつの分か」で探す。
 *   年 → 月 → 人 の順に置くと、月締めの作業とフォルダの並びが一致する。
 *
 * 【名前が重なったときは番号を足す】
 *   破棄して作り直すと同じ人・同じ月の PDF が 2 つできる。
 *   先に明細番号つきの名前へ逃がす（storeDocument が順に試す）。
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

  return storeDocument({
    organizationId: input.organizationId,
    uploadedBy: input.uploadedBy,
    folders: ['payslips', String(payslip.year), month],
    fileNames: [
      `${payslip.year}-${month}_${safeName}.pdf`,
      `${payslip.year}-${month}_${safeName}_${payslip.slipNumber ?? 'draft'}.pdf`,
      `${payslip.year}-${month}_${safeName}_${payslip.slipNumber ?? 'draft'}_${Date.now()}.pdf`,
    ],
    mimeType: 'application/pdf',
    bytes: input.pdf,
  })
}
