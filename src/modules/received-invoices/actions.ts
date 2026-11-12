'use server'

/**
 * 受領請求書の Server Action（要件 6-8）。
 *
 *   画面から登録 → uploadReceivedInvoiceAction   （member 以上。必ず「未確認」で入る）
 *   内容の修正・確認 → saveReceivedInvoiceAction （admin 以上）
 *   支払済にする → markReceivedInvoicePaidAction （admin 以上）
 *   確認を取り消す → unconfirmReceivedInvoiceAction（admin 以上。支払済は戻せない）
 *   対象外にする → dismissReceivedInvoiceAction    （admin 以上。未確認のものだけ）
 *   対象外から戻す → restoreReceivedInvoiceAction  （admin 以上）
 *
 * 状態の遷移と、確認済・支払済の内容の保護は DB のトリガ（015 の 14）が最終的に守る。
 */

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { linkAiReview, recordAcceptedForTarget } from '@/modules/ai/repository'
import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { DEFAULT_PAPER_SIZE } from '@/modules/files/domain/image-requirements'
import { uploadFile } from '@/modules/files/upload'
import { parsePlainDate } from '@/modules/invoices/domain/due-date'
import { listPartners } from '@/modules/partners/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { checkbox, integer, requiredText, text } from '@/modules/shared/form-data'

import {
  canDismiss,
  checkDismissReason,
  RECEIVED_STATUS_LABELS,
} from './domain/received-invoice'
import { readInvoiceDraft } from './intake'
import {
  getReceivedInvoice,
  insertUploadedReceivedInvoice,
  updateReceivedInvoice,
  type ReceivedInvoiceFields,
} from './repository'

const PATH = '/received-invoices'

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

// ---------------------------------------------------------------------------
// 画面から登録（郵送・手渡し・転送設定前の請求書）
// ---------------------------------------------------------------------------

export async function uploadReceivedInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'received_invoice.create')

  const file = formData.get('file')
  if (!(file instanceof File) || file.size === 0) {
    return failure('請求書の PDF または画像を選んでください。', { file: 'ファイルを選んでください。' })
  }

  const bytes = new Uint8Array(await file.arrayBuffer())
  // 紙で受け取った請求書を撮影・スキャンしたものは、スキャナ保存の要件（解像度など）を満たす必要がある。
  // メールで受け取った PDF をここから登録する場合は、電子取引データなので適用しない。
  const fromPaper = checkbox(formData, 'from_paper')

  const uploaded = await uploadFile({
    context,
    bytes,
    fileName: file.name,
    folders: ['received-invoices'],
    paperSize: DEFAULT_PAPER_SIZE,
    enforceScannerRequirements: fromPaper,
  })

  if (!uploaded.ok) {
    const detail = uploaded.violations?.length ? `\n${uploaded.violations.join('\n')}` : ''
    return failure(`${uploaded.message}${detail}`, { file: uploaded.message })
  }

  const partners = await listPartners(context.organizationId)
  const draft = await readInvoiceDraft(
    context.organizationId,
    bytes,
    uploaded.file.mimeType,
    partners.map((p) => ({ id: p.id, name: p.name, invoiceRegistrationNumber: p.invoiceRegistrationNumber })),
  )

  const id = await insertUploadedReceivedInvoice(context.organizationId, {
    fileId: uploaded.file.fileId,
    partnerId: draft.partnerId,
    issuerName: draft.issuerName,
    invoiceNumber: draft.invoiceNumber,
    amount: draft.amount,
    issueDate: draft.issueDate,
    dueDate: draft.dueDate,
    note: text(formData, 'note'),
    aiConfidence: draft.aiConfidence,
  })

  if (draft.aiReviewId !== null) await linkAiReview(draft.aiReviewId, context.organizationId, id)

  await recordAudit(context, {
    action: 'received_invoice.received',
    targetType: 'received_invoice',
    targetId: id,
    after: { source: 'upload', fileName: file.name, amount: draft.amount, aiConfidence: draft.aiConfidence },
  })

  revalidatePath(PATH)
  redirect(`${PATH}/${id}?saved=uploaded`)
}

// ---------------------------------------------------------------------------
// 内容の修正・確認
// ---------------------------------------------------------------------------

function readFields(formData: FormData): { fields: ReceivedInvoiceFields; errors: Record<string, string> } {
  const errors: Record<string, string> = {}

  const amountText = text(formData, 'amount')
  const amount = amountText === null ? null : integer(formData, 'amount')
  if (amountText !== null && (amount === null || amount <= 0)) errors['amount'] = '金額は 1 以上の整数（円）で入力してください。'

  const dateField = (name: string, label: string): string | null => {
    const value = text(formData, name)
    if (value === null) return null
    if (parsePlainDate(value) === null) {
      errors[name] = `${label}を正しく入力してください。`
      return null
    }
    return value
  }

  const fields: ReceivedInvoiceFields = {
    partnerId: text(formData, 'partner_id'),
    issuerName: text(formData, 'issuer_name'),
    invoiceNumber: text(formData, 'invoice_number'),
    amount,
    issueDate: dateField('issue_date', '請求日'),
    dueDate: dateField('due_date', '支払期日'),
    note: text(formData, 'note'),
  }

  return { fields, errors }
}

export async function saveReceivedInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'received_invoice.manage')

  const id = requiredText(formData, 'id')
  const confirm = text(formData, 'intent') === 'confirm'

  const current = await getReceivedInvoice(context.organizationId, id)
  if (current === null) return failure('受領請求書が見つかりません。')

  // 支払済は備考だけ、確認済は（取り消すまで）備考だけ変えられる
  if (current.status !== 'unconfirmed') {
    const note = text(formData, 'note')
    const reason = await updateReceivedInvoice(context.organizationId, id, { note })
    if (reason !== null) return failure(reason)
    revalidatePath(`${PATH}/${id}`)
    return success('備考を保存しました。')
  }

  const { fields, errors } = readFields(formData)

  if (fields.partnerId !== null) {
    const partners = await listPartners(context.organizationId)
    if (!partners.some((p) => p.id === fields.partnerId)) errors['partner_id'] = '取引先を一覧から選び直してください。'
  }

  if (confirm) {
    if (fields.amount === null) errors['amount'] ??= '確認済にするには金額が必要です。'
    if (fields.dueDate === null) errors['due_date'] ??= '確認済にするには支払期日が必要です。'
    if (fields.partnerId === null && fields.issuerName === null) {
      errors['partner_id'] = '取引先を選ぶか、発行元の名前を入力してください。'
    }
  }

  if (Object.keys(errors).length > 0) return failure('入力内容を確認してください。', errors)

  const reason = await updateReceivedInvoice(context.organizationId, id, {
    partner_id: fields.partnerId,
    issuer_name_raw: fields.issuerName,
    invoice_number_raw: fields.invoiceNumber,
    amount: fields.amount,
    issue_date: fields.issueDate,
    due_date: fields.dueDate,
    note: fields.note,
    ...(confirm ? { status: 'confirmed' as const } : {}),
  })
  if (reason !== null) return failure(reason)

  const before = {
    partnerId: current.partnerId,
    issuerName: current.issuerName,
    invoiceNumber: current.invoiceNumber,
    amount: current.amount,
    issueDate: current.issueDate,
    dueDate: current.dueDate,
  }
  const after = {
    partnerId: fields.partnerId,
    issuerName: fields.issuerName,
    invoiceNumber: fields.invoiceNumber,
    amount: fields.amount,
    issueDate: fields.issueDate,
    dueDate: fields.dueDate,
  }

  await recordAudit(context, {
    action: confirm ? 'received_invoice.confirmed' : 'received_invoice.updated',
    targetType: 'received_invoice',
    targetId: id,
    before,
    after,
  })

  // AI が読んだ値と、人が確定した値の差（誤読率）を残す
  if (confirm) await recordAcceptedForTarget(context.organizationId, 'received_invoice', id, after)

  revalidatePath(PATH)
  revalidatePath(`${PATH}/${id}`)

  // 確認済にすると入力の欄ごと消えるため、結果は画面の上に出す（2026-11-01）
  if (confirm) redirect(`${PATH}/${id}?saved=confirmed`)
  return success('保存しました。内容が正しければ「確認済にする」を押してください。')
}

// ---------------------------------------------------------------------------
// 支払済にする / 確認を取り消す
// ---------------------------------------------------------------------------

export async function markReceivedInvoicePaidAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'received_invoice.manage')

  const id = requiredText(formData, 'id')
  const paidOn = text(formData, 'paid_on') ?? todayInJst()
  if (parsePlainDate(paidOn) === null) return failure('支払日を正しく入力してください。', { paid_on: '日付を選んでください。' })
  const paymentMethod = text(formData, 'payment_method')

  const current = await getReceivedInvoice(context.organizationId, id)
  if (current === null) return failure('受領請求書が見つかりません。')
  if (current.status !== 'confirmed') {
    return failure(`「${RECEIVED_STATUS_LABELS[current.status]}」の請求書は支払済にできません。先に内容を確認してください。`)
  }

  const reason = await updateReceivedInvoice(context.organizationId, id, {
    status: 'paid',
    paid_on: paidOn,
    payment_method: paymentMethod,
  })
  if (reason !== null) return failure(reason)

  await recordAudit(context, {
    action: 'received_invoice.paid',
    targetType: 'received_invoice',
    targetId: id,
    after: { paidOn, paymentMethod, amount: current.amount },
  })

  revalidatePath(PATH)
  revalidatePath(`${PATH}/${id}`)
  // 支払済にすると欄ごと消えるため、結果は画面の上に出す（2026-11-01）
  redirect(`${PATH}/${id}?saved=paid`)
}

export async function unconfirmReceivedInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'received_invoice.manage')

  const id = requiredText(formData, 'id')
  const reason = await updateReceivedInvoice(context.organizationId, id, { status: 'unconfirmed' })
  if (reason !== null) return failure(reason)

  await recordAudit(context, {
    action: 'received_invoice.unconfirmed',
    targetType: 'received_invoice',
    targetId: id,
  })

  revalidatePath(PATH)
  revalidatePath(`${PATH}/${id}`)
  return success('確認を取り消しました。内容を修正して、もう一度「確認済にする」を押してください。')
}

// ---------------------------------------------------------------------------
// 対象外にする / 戻す（請求書ではないメールの仕分け）
//
//   メール転送では、受信アドレスに届いたメールがすべて 1 件として登録される。
//   AI に請求書かどうかを判定させて自動で捨てる作りにはしていない。
//   本物の請求書を捨てて支払いを落とす方が、広告メールが 1 行並ぶより実害が大きい。
//   そのため人が理由を書いて外す。行は消さないので、いつでも戻せる。
// ---------------------------------------------------------------------------

export async function dismissReceivedInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'received_invoice.manage')

  const id = requiredText(formData, 'id')

  const checked = checkDismissReason(text(formData, 'dismiss_reason'))
  if (!checked.ok) return failure(checked.message, { dismiss_reason: checked.message })

  const current = await getReceivedInvoice(context.organizationId, id)
  if (current === null) return failure('受領請求書が見つかりません。')
  if (!canDismiss(current.status, current.dismissedAt)) {
    return failure(
      `「${RECEIVED_STATUS_LABELS[current.status]}」の請求書は対象外にできません。`
        + '先に「確認を取り消して修正する」で未確認に戻してください。',
    )
  }

  const reason = await updateReceivedInvoice(context.organizationId, id, {
    dismissed_at: new Date().toISOString(),
    dismiss_reason: checked.reason,
  })
  if (reason !== null) return failure(reason)

  await recordAudit(context, {
    action: 'received_invoice.dismissed',
    targetType: 'received_invoice',
    targetId: id,
    before: { status: current.status, subject: current.subject, senderEmail: current.senderEmail },
    after: { dismissReason: checked.reason },
  })

  revalidatePath(PATH)
  revalidatePath(`${PATH}/${id}`)
  return success('対象外にしました。一覧には出なくなりますが、記録は残っています。')
}

export async function restoreReceivedInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'received_invoice.manage')

  const id = requiredText(formData, 'id')

  const current = await getReceivedInvoice(context.organizationId, id)
  if (current === null) return failure('受領請求書が見つかりません。')
  if (current.dismissedAt === null) return failure('この請求書は対象外になっていません。')

  const reason = await updateReceivedInvoice(context.organizationId, id, { dismissed_at: null })
  if (reason !== null) return failure(reason)

  await recordAudit(context, {
    action: 'received_invoice.restored',
    targetType: 'received_invoice',
    targetId: id,
    before: { dismissReason: current.dismissReason },
  })

  revalidatePath(PATH)
  revalidatePath(`${PATH}/${id}`)
  return success('対象外から戻しました。内容を確かめて「確認済にする」を押してください。')
}
