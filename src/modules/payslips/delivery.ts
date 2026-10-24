/**
 * 明細のメール送信。
 *
 * 【送るのは承認した時点の PDF】
 *   送信時に PDF を作り直さない。保存済みの PDF を読んで添付する。
 *   作り直すと、承認した内容と届く内容がずれる余地ができる（ADR 0007 決定 3 と同じ）。
 *
 * 【結果は必ず DB に戻す】
 *   戻さないと「送信中」のまま止まり、画面から再送できなくなる。
 */

import 'server-only'

import { readDocument } from '@/modules/files/documents'
import { recordEmail } from '@/modules/mail/repository'
import { createResendProvider, resolveMailConfig } from '@/modules/mail/resend'
import { loadOrganizationProfile } from '@/modules/invoices/profile'

import { PAYSLIP_TITLES, renderPayslipMail } from './domain/payslip'
import { finishPayslipSend, getPayslip } from './repository'

export type PayslipDeliveryOutcome =
  | { ok: true; slipNumber: string; recipients: string[]; safeMode: boolean }
  | { ok: false; slipNumber: string | null; message: string }

export async function deliverPayslip(
  organizationId: string,
  payslipId: string,
): Promise<PayslipDeliveryOutcome> {
  const loaded = await getPayslip(organizationId, payslipId)
  if (loaded === null) return { ok: false, slipNumber: null, message: '明細が見つかりません。' }

  const { payslip } = loaded

  const fail = async (message: string): Promise<PayslipDeliveryOutcome> => {
    await finishPayslipSend(payslipId, false, message)
    return { ok: false, slipNumber: payslip.slipNumber, message }
  }

  if (payslip.status !== 'sending') {
    return { ok: false, slipNumber: payslip.slipNumber, message: 'この明細は送信中ではありません。' }
  }
  // 送信中のものには必ず番号がある（034 の CHECK）。型のために確かめる
  const slipNumber = payslip.slipNumber
  if (slipNumber === null) return fail('明細番号がありません。もう一度お試しください。')
  if (payslip.pdfFileId === null) return fail('送信する PDF がありません。もう一度お試しください。')

  const profile = await loadOrganizationProfile(organizationId)
  const settings = profile.settings

  const config = resolveMailConfig(settings.mail_from_address, settings.mail_from_name)
  if (config === null) {
    return fail(
      'メール送信が設定されていません（会社設定 → メールの差出人アドレス、または RESEND_API_KEY）。',
    )
  }

  let pdf: Awaited<ReturnType<typeof readDocument>>
  try {
    pdf = await readDocument(organizationId, payslip.pdfFileId)
  } catch (cause) {
    return fail(
      `PDF を読み出せませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
  }
  if (pdf === null) return fail('PDF が見つかりません。もう一度お試しください。')

  const mail = renderPayslipMail({
    subjectTemplate: settings.payslip_mail_subject_template,
    bodyTemplate: settings.payslip_mail_body_template,
    kind: payslip.kind,
    year: payslip.year,
    month: payslip.month,
    recipientName: payslip.recipient.name,
    companyName: profile.legalName ?? profile.name,
    fromName: settings.mail_from_name,
    contactEmail: settings.contact_email,
  })

  const provider = createResendProvider(config)
  const result = await provider.send({
    to: payslip.recipients,
    // 給与は個人の情報なので、請求書と違って BCC に控えを送らない
    bcc: [],
    ...(settings.contact_email !== null ? { replyTo: [settings.contact_email] } : {}),
    subject: mail.subject,
    text: mail.text,
    attachments: [
      {
        filename: `${payslip.year}-${String(payslip.month).padStart(2, '0')}_${PAYSLIP_TITLES[payslip.kind]}.pdf`,
        content: pdf.bytes,
        contentType: 'application/pdf',
      },
    ],
    // 同じ試行を二重に送らない
    idempotencyKey: `payslip-${payslip.id}-${payslip.sendAttempts}`,
  })

  await recordEmail({
    organizationId,
    providerMessageId: result.providerMessageId,
    to: result.originalTo ?? payslip.recipients,
    cc: [],
    bcc: [],
    subject: mail.subject,
    body: mail.text,
    relatedType: 'payslip',
    relatedId: payslip.id,
    ok: result.ok,
    error: result.error,
  })

  if (!result.ok) return fail(result.error ?? 'メール送信に失敗しました。')

  await finishPayslipSend(payslipId, true, null)

  return {
    ok: true,
    slipNumber,
    recipients: payslip.recipients,
    safeMode: config.safeMode,
  }
}
