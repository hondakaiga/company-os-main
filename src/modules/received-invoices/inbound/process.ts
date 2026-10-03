/**
 * Resend Webhook の処理本体。
 *
 *   email.received … 転送されてきた請求書を取り込む（受領請求書・未確認）
 *   email.delivered / email.bounced など … 送信した請求書の配信結果を記録する
 *
 * 【添付のないメールは登録しない】
 *   請求書は必ずファイルで届く（PDF が大半、まれに Excel・Word）。
 *   添付が 1 つも無いメールは請求書ではないため、一覧に出さない。
 *   出すと、広告や連絡のメールが毎日並び、本当に見るべき請求書が埋もれる。
 *   ただし「届いたのに何も起きなかった」が追えないと障害調査ができないため、
 *   監査ログには残す（received_invoice.ignored）。
 *
 * 【PDF 以外の添付は登録する】
 *   Excel や Word で請求書を送ってくる取引先がまれにいる。
 *   中身は読み取れないが、「PDF ではない添付が届いた」ことは一覧に出し、
 *   人が開いて判断できるようにする。ここで捨てると支払いが落ちる。
 *
 * 【二重に取り込まない】
 *   Resend は応答が遅いと Webhook を再送する。メール ID と添付 ID の組で一意にしている。
 */

import 'server-only'

import { z } from 'zod'

import { linkAiReview } from '@/modules/ai/repository'
import { recordSystemAudit } from '@/modules/audit/record'
import { storeDocument } from '@/modules/files/documents'

import {
  acceptedAttachmentType,
  extractAddress,
  MAX_ATTACHMENT_BYTES,
  routeInboundEmail,
  safeAttachmentName,
} from '../domain/received-invoice'
import { EMPTY_DRAFT, readInvoiceDraft, type IntakeDraft } from '../intake'

import { downloadInboundAttachment, listInboundAttachments, type InboundAttachment } from './resend-api'
import {
  insertInboundReceivedInvoice,
  isAlreadyReceived,
  listPartnerCandidatesForSystem,
  loadInboundRoutes,
  recordEmailEvent,
} from './system-repository'

const addressList = z.union([z.string(), z.array(z.string())]).transform((v) => (Array.isArray(v) ? v : [v]))

const receivedSchema = z.object({
  type: z.literal('email.received'),
  data: z.object({
    email_id: z.string(),
    from: z.string().nullable().optional(),
    to: addressList.nullable().optional(),
    received_for: addressList.nullable().optional(),
    subject: z.string().nullable().optional(),
    attachments: z
      .array(
        z.object({
          id: z.string(),
          filename: z.string().nullable().optional(),
          content_type: z.string().nullable().optional(),
        }),
      )
      .nullable()
      .optional(),
  }),
})

const eventSchema = z.object({
  type: z.string(),
  data: z.object({ email_id: z.string().optional() }).passthrough(),
})

export type WebhookOutcome =
  | { handled: 'received'; organizationId: string | null; created: number; skipped: number }
  | { handled: 'event'; recorded: boolean }
  | { handled: 'ignored'; reason: string }

export async function handleResendWebhook(payload: unknown): Promise<WebhookOutcome> {
  const base = eventSchema.safeParse(payload)
  if (!base.success) return { handled: 'ignored', reason: 'unknown_payload' }

  if (base.data.type === 'email.received') {
    const parsed = receivedSchema.safeParse(payload)
    if (!parsed.success) return { handled: 'ignored', reason: 'invalid_received_payload' }
    return handleReceived(parsed.data.data)
  }

  // 送信したメールの配信結果（email.sent / delivered / bounced / complained / delivery_delayed など）
  if (base.data.type.startsWith('email.') && base.data.data.email_id !== undefined) {
    const recorded = await recordEmailEvent(
      base.data.data.email_id,
      base.data.type.slice('email.'.length),
      base.data.data,
    )
    return { handled: 'event', recorded }
  }

  return { handled: 'ignored', reason: `unsupported_type:${base.data.type}` }
}

type ReceivedData = z.infer<typeof receivedSchema>['data']

async function handleReceived(data: ReceivedData): Promise<WebhookOutcome> {
  const recipients = [...(data.received_for ?? []), ...(data.to ?? [])]
  const routes = await loadInboundRoutes()
  const organizationId = routeInboundEmail(recipients, routes)

  if (organizationId === null) {
    // どの会社の受信アドレスとも一致しない。取り込まずにログだけ残す（組織が分からないため DB に書けない）
    console.warn('[inbound] 受信アドレスが会社設定と一致しないため取り込みませんでした', {
      emailId: data.email_id,
      recipients,
    })
    return { handled: 'received', organizationId: null, created: 0, skipped: 1 }
  }

  const senderEmail = data.from ? extractAddress(data.from) : null
  const subject = data.subject?.slice(0, 300) ?? null
  const baseRaw = {
    email_id: data.email_id,
    from: data.from ?? null,
    to: data.to ?? [],
    received_for: data.received_for ?? [],
    subject,
    attachments: (data.attachments ?? []).map((a) => ({ id: a.id, filename: a.filename, content_type: a.content_type })),
  }

  // 添付の一覧は API から取り直す（Webhook の本文にはダウンロード先が無い）
  // 取得に失敗したら例外のまま返し、Resend に再送してもらう（一時的な障害の可能性が高い）
  const attachments: InboundAttachment[] =
    (data.attachments ?? []).length > 0 ? await listInboundAttachments(data.email_id) : []

  const targets = attachments.filter((a) => acceptedAttachmentType(a.content_type ?? null, a.filename ?? null) !== null)
  const partners = targets.length > 0 ? await listPartnerCandidatesForSystem(organizationId) : []

  let created = 0
  let skipped = 0

  // ── 添付が 1 つも無いメールは請求書ではない。登録せずログだけ残す ──
  if (attachments.length === 0) {
    console.warn('[inbound] 添付のないメールのため取り込みませんでした', {
      emailId: data.email_id,
      from: data.from ?? null,
      subject,
    })
    await recordSystemAudit(organizationId, 'webhook', {
      action: 'received_invoice.ignored',
      targetType: 'inbound_email',
      targetId: data.email_id,
      after: { reason: 'no_attachment', senderEmail, subject },
    })
    return { handled: 'received', organizationId, created: 0, skipped: 1 }
  }

  if (targets.length === 0) {
    const key = 'no-attachment'
    if (await isAlreadyReceived(organizationId, data.email_id, key)) {
      return { handled: 'received', organizationId, created: 0, skipped: 1 }
    }

    // ここに来るのは「添付はあるが PDF・画像ではない」場合だけ
    // （Excel・Word の請求書など。中身は読めないが、人が開いて判断できるようにする）
    const issue = 'PDF・画像以外の添付ファイルでした。元のメールを開いて確認してください。'

    const id = await insertInboundReceivedInvoice({
      organizationId,
      emailId: data.email_id,
      attachmentKey: key,
      senderEmail,
      subject,
      fileId: null,
      ...draftFields(EMPTY_DRAFT),
      rawEmail: { ...baseRaw, intake_issue: issue },
    })

    if (id !== null) {
      created += 1
      await audit(organizationId, id, { senderEmail, subject, issue })
    } else {
      skipped += 1
    }
    return { handled: 'received', organizationId, created, skipped }
  }

  for (const attachment of targets) {
    if (await isAlreadyReceived(organizationId, data.email_id, attachment.id)) {
      skipped += 1
      continue
    }

    const mimeType = acceptedAttachmentType(attachment.content_type ?? null, attachment.filename ?? null)!
    let fileId: string | null = null
    let draft: IntakeDraft = EMPTY_DRAFT
    let issue: string | null = null

    try {
      const bytes = await downloadInboundAttachment(attachment, MAX_ATTACHMENT_BYTES)
      const fileName = safeAttachmentName(attachment.filename ?? null, mimeType)
      const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)

      fileId = await storeDocument({
        organizationId,
        uploadedBy: null,
        folders: ['received-invoices'],
        fileNames: [fileName, `${stamp}_${fileName}`, `${stamp}_${attachment.id.slice(0, 8)}_${fileName}`],
        mimeType,
        bytes,
        system: true,
      })

      draft = await readInvoiceDraft(organizationId, bytes, mimeType, partners)
    } catch (cause) {
      issue = `添付ファイルを保存できませんでした: ${cause instanceof Error ? cause.message : '不明なエラー'}`
      console.error('[inbound] 添付ファイルの処理に失敗しました', data.email_id, attachment.id, cause)
    }

    const id = await insertInboundReceivedInvoice({
      organizationId,
      emailId: data.email_id,
      attachmentKey: attachment.id,
      senderEmail,
      subject,
      fileId,
      ...draftFields(draft),
      rawEmail: { ...baseRaw, attachment_id: attachment.id, ...(issue ? { intake_issue: issue } : {}) },
    })

    if (id === null) {
      skipped += 1
      continue
    }

    created += 1
    if (draft.aiReviewId !== null) await linkAiReview(draft.aiReviewId, organizationId, id)
    await audit(organizationId, id, {
      senderEmail,
      subject,
      fileName: attachment.filename ?? null,
      amount: draft.amount,
      aiConfidence: draft.aiConfidence,
      ...(issue ? { issue } : {}),
    })
  }

  return { handled: 'received', organizationId, created, skipped }
}

function draftFields(draft: IntakeDraft) {
  return {
    partnerId: draft.partnerId,
    issuerName: draft.issuerName,
    invoiceNumber: draft.invoiceNumber,
    amount: draft.amount,
    issueDate: draft.issueDate,
    dueDate: draft.dueDate,
    aiConfidence: draft.aiConfidence,
  }
}

async function audit(organizationId: string, id: string, after: Record<string, unknown>) {
  await recordSystemAudit(organizationId, 'webhook', {
    action: 'received_invoice.received',
    targetType: 'received_invoice',
    targetId: id,
    after,
  })
}
