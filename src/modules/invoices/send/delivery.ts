/**
 * 請求書のメール送信（ユースケース）。
 *
 *   即時送信 : 承認画面から呼ばれる（利用者のセッション）
 *   予約送信 : Cron が claim_due_invoices で取り、同じ関数で送る（system）
 *
 * 【送るのは承認者が見た PDF】
 *   送信時に PDF を作り直さない（ADR 0007 決定 3）。保存済みの PDF を読んで添付する。
 */

import 'server-only'

import { recordSystemAudit } from '@/modules/audit/record'
import { readDocument } from '@/modules/files/documents'
import { recordEmail } from '@/modules/mail/repository'
import { createResendProvider, resolveMailConfig } from '@/modules/mail/resend'

import { renderInvoiceMail } from '../domain/invoice'
import { loadOrganizationProfile } from '../profile'
import { finishInvoiceSend, getInvoice } from '../repository'
import {
  finishInvoiceSendForSystem,
  getInvoiceForSystem,
  loadOrganizationProfileForSystem,
} from './system-repository'

export type DeliveryOutcome =
  | { ok: true; invoiceNumber: string; recipients: string[]; safeMode: boolean }
  | { ok: false; invoiceNumber: string | null; message: string }

/**
 * 「送信中」になった請求書を実際に送る。
 *
 * 呼び出し元:
 *   - 承認画面の「送信する」（system = false。利用者のセッションで記録する）
 *   - 予約送信の Cron（system = true）
 *
 * どちらの場合も、結果は必ず finish_invoice_send で DB に戻す。
 * 戻さないと「送信中」のまま止まり、画面から再送できなくなる。
 */
export async function deliverInvoice(
  organizationId: string,
  invoiceId: string,
  options: { system?: boolean } = {},
): Promise<DeliveryOutcome> {
  const system = options.system === true

  const loaded = system
    ? await getInvoiceForSystem(organizationId, invoiceId)
    : await getInvoice(organizationId, invoiceId)
  if (loaded === null) return { ok: false, invoiceNumber: null, message: '請求書が見つかりません。' }

  const { invoice } = loaded

  const finish = (succeeded: boolean, message: string | null) =>
    system
      ? finishInvoiceSendForSystem(invoiceId, succeeded, message)
      : finishInvoiceSend(invoiceId, succeeded, message)

  const fail = async (message: string): Promise<DeliveryOutcome> => {
    await finish(false, message)
    return { ok: false, invoiceNumber: invoice.invoiceNumber, message }
  }

  if (invoice.status !== 'sending') {
    return { ok: false, invoiceNumber: invoice.invoiceNumber, message: 'この請求書は送信中ではありません。' }
  }
  // 送信中のものには必ず番号がある（034 の CHECK）。型のために確かめる
  const invoiceNumber = invoice.invoiceNumber
  if (invoiceNumber === null) return fail('請求書番号がありません。承認し直してください。')
  if (invoice.pdfFileId === null) return fail('送信する PDF がありません。承認し直してください。')

  const profile = system
    ? await loadOrganizationProfileForSystem(organizationId)
    : await loadOrganizationProfile(organizationId)
  const settings = profile.settings

  const config = resolveMailConfig(settings.mail_from_address, settings.mail_from_name)
  if (config === null) {
    return fail(
      'メール送信が設定されていません（会社設定 → メールの差出人アドレス、または RESEND_API_KEY）。',
    )
  }

  let pdf: Awaited<ReturnType<typeof readDocument>>
  try {
    pdf = await readDocument(organizationId, invoice.pdfFileId, { system })
  } catch (cause) {
    return fail(`PDF を読み出せませんでした: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
  if (pdf === null) return fail('PDF が見つかりません。承認し直してください。')

  const mail = renderInvoiceMail({
    subjectTemplate: settings.invoice_mail_subject_template,
    bodyTemplate: settings.invoice_mail_body_template,
    subject: invoice.subject,
    companyName: profile.legalName ?? profile.name,
    partnerName: invoice.billTo.name,
    fromName: settings.mail_from_name,
    contactEmail: settings.contact_email,
  })

  const provider = createResendProvider(config)
  const result = await provider.send({
    to: invoice.recipients,
    ...(invoice.cc.length > 0 ? { cc: invoice.cc } : {}),
    bcc: settings.mail_bcc,
    ...(settings.contact_email !== null ? { replyTo: [settings.contact_email] } : {}),
    subject: mail.subject,
    text: mail.text,
    attachments: [{ filename: `${invoiceNumber}.pdf`, content: pdf.bytes, contentType: 'application/pdf' }],
    // 同じ試行を二重に送らない（ADR 0007 決定 5）
    idempotencyKey: `invoice-${invoice.id}-${invoice.sendAttempts}`,
  })

  await recordEmail({
    organizationId,
    providerMessageId: result.providerMessageId,
    to: result.originalTo ?? invoice.recipients,
    cc: invoice.cc,
    bcc: settings.mail_bcc,
    subject: mail.subject,
    body: mail.text,
    relatedType: 'invoice',
    relatedId: invoice.id,
    ok: result.ok,
    error: result.error,
  })

  if (!result.ok) return fail(result.error ?? 'メール送信に失敗しました。')

  await finish(true, null)

  if (system) {
    await recordSystemAudit(organizationId, 'cron', {
      action: 'invoice.sent',
      targetType: 'invoice',
      targetId: invoice.id,
      after: {
        invoiceNumber,
        recipients: invoice.recipients,
        total: invoice.total,
        scheduledAt: invoice.scheduledAt,
        // 予約を承認した人。Cron が勝手に送ったのではないことを残す。
        approvedBy: invoice.approvedBy,
      },
    })
  }

  return { ok: true, invoiceNumber, recipients: invoice.recipients, safeMode: config.safeMode }
}
