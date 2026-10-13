/**
 * 受領請求書の読み書き（利用者のセッション・RLS で動く）。
 *
 *   閲覧        … メンバー全員（RLS: is_member）
 *   画面から登録 … member 以上。必ず「未確認」「画面から登録」で入る（RLS + 015 のトリガ）
 *   確認・支払   … admin 以上（RLS: has_role admin）。遷移の順序は 015 のトリガが守る
 *
 * メール転送（Webhook）からの登録は inbound/system-repository.ts にある。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import { isReceivedInvoiceStatus, type ReceivedInvoiceStatus } from './domain/received-invoice'

const rowSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  partner_id: z.string().nullable(),
  issuer_name_raw: z.string().nullable(),
  invoice_number_raw: z.string().nullable(),
  amount: z.number().nullable(),
  issue_date: z.string().nullable(),
  due_date: z.string().nullable(),
  file_id: z.string().nullable(),
  status: z.string().refine(isReceivedInvoiceStatus),
  paid_on: z.string().nullable(),
  payment_method: z.string().nullable(),
  received_at: z.string(),
  source: z.string(),
  sender_email: z.string().nullable(),
  subject: z.string().nullable(),
  ai_confidence: z.union([z.number(), z.string()]).nullable(),
  confirmed_by: z.string().nullable(),
  confirmed_at: z.string().nullable(),
  note: z.string().nullable(),
  dismissed_at: z.string().nullable(),
  dismiss_reason: z.string().nullable(),
  raw_email: z.unknown().nullable(),
  partners: z.object({ name: z.string() }).nullable().optional(),
})

const SELECT =
  'id, organization_id, partner_id, issuer_name_raw, invoice_number_raw, amount, issue_date, due_date, file_id, ' +
  'status, paid_on, payment_method, received_at, source, sender_email, subject, ai_confidence, confirmed_by, ' +
  'confirmed_at, note, dismissed_at, dismiss_reason, raw_email, partners(name)'

export interface ReceivedInvoice {
  id: string
  partnerId: string | null
  /** 取引先マスタの名前。未紐付けなら AI・手入力の発行元名。 */
  partnerName: string | null
  issuerName: string | null
  invoiceNumber: string | null
  amount: number | null
  issueDate: string | null
  dueDate: string | null
  fileId: string | null
  status: ReceivedInvoiceStatus
  paidOn: string | null
  paymentMethod: string | null
  receivedAt: string
  source: string
  senderEmail: string | null
  subject: string | null
  aiConfidence: number | null
  confirmedBy: string | null
  confirmedAt: string | null
  note: string | null
  /** 請求書ではないと判断して一覧から外した日時。null なら通常の 1 件。 */
  dismissedAt: string | null
  /** 対象外にした理由。 */
  dismissReason: string | null
  /** 添付が無いメールなど、取り込めなかった理由（Webhook が記録する）。 */
  intakeIssue: string | null
}

function toReceived(row: z.infer<typeof rowSchema>): ReceivedInvoice {
  const raw = row.raw_email as { intake_issue?: unknown } | null
  return {
    id: row.id,
    partnerId: row.partner_id,
    partnerName: row.partners?.name ?? null,
    issuerName: row.issuer_name_raw,
    invoiceNumber: row.invoice_number_raw,
    amount: row.amount,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    fileId: row.file_id,
    status: row.status as ReceivedInvoiceStatus,
    paidOn: row.paid_on,
    paymentMethod: row.payment_method,
    receivedAt: row.received_at,
    source: row.source,
    senderEmail: row.sender_email,
    subject: row.subject,
    aiConfidence: row.ai_confidence === null ? null : Number(row.ai_confidence),
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at,
    note: row.note,
    dismissedAt: row.dismissed_at,
    dismissReason: row.dismiss_reason,
    intakeIssue: raw !== null && typeof raw?.intake_issue === 'string' ? raw.intake_issue : null,
  }
}

/**
 * 一覧。
 *
 * 【対象外は既定で出さない】
 *   請求書でないメールを「対象外」にしたものは、どの絞り込みにも出さない。
 *   消してはいないので、status: 'dismissed' を指定すれば見られる。
 */
export async function listReceivedInvoices(
  organizationId: string,
  filter: {
    status?: ReceivedInvoiceStatus | 'open' | 'dismissed'
    /** 受け取った日時で絞る（from 以上・before 未満）。済んだ請求書を月ごとに出すため */
    receivedFrom?: string
    receivedBefore?: string
  } = {},
): Promise<ReceivedInvoice[]> {
  const supabase = await createClient()

  let query = supabase
    .from('received_invoices')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .order('received_at', { ascending: false })
    .limit(1000)

  if (filter.receivedFrom !== undefined) query = query.gte('received_at', filter.receivedFrom)
  if (filter.receivedBefore !== undefined) query = query.lt('received_at', filter.receivedBefore)

  if (filter.status === 'dismissed') {
    query = query.not('dismissed_at', 'is', null)
  } else {
    query = query.is('dismissed_at', null)
    if (filter.status === 'open') query = query.neq('status', 'paid')
    else if (filter.status !== undefined) query = query.eq('status', filter.status)
  }

  const { data, error } = await query
  if (error) throw new Error(`受領請求書の取得に失敗しました: ${error.message}`)

  return z.array(rowSchema).parse(data ?? []).map(toReceived)
}

export async function getReceivedInvoice(organizationId: string, id: string): Promise<ReceivedInvoice | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('received_invoices')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (error) throw new Error(`受領請求書の取得に失敗しました: ${error.message}`)
  return data === null ? null : toReceived(rowSchema.parse(data))
}

export interface ReceivedInvoiceFields {
  partnerId: string | null
  issuerName: string | null
  invoiceNumber: string | null
  amount: number | null
  issueDate: string | null
  dueDate: string | null
  note: string | null
}

export async function insertUploadedReceivedInvoice(
  organizationId: string,
  input: ReceivedInvoiceFields & { fileId: string; aiConfidence: number | null },
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('received_invoices')
    .insert({
      organization_id: organizationId,
      source: 'upload',
      status: 'unconfirmed',
      file_id: input.fileId,
      partner_id: input.partnerId,
      issuer_name_raw: input.issuerName,
      invoice_number_raw: input.invoiceNumber,
      amount: input.amount,
      issue_date: input.issueDate,
      due_date: input.dueDate,
      note: input.note,
      ai_confidence: input.aiConfidence,
    })
    .select('id')
    .single()

  if (error) throw new Error(`受領請求書の登録に失敗しました: ${error.message}`)
  return z.object({ id: z.string() }).parse(data).id
}

/**
 * 更新する。状態の遷移と、確認済・支払済の内容の保護は DB のトリガが行う。
 * 失敗の理由（トリガのメッセージ）はそのまま利用者に見せられる文面にしてある。
 *
 * @returns 更新できたら null、できなければ理由
 */
export async function updateReceivedInvoice(
  organizationId: string,
  id: string,
  patch: Partial<{
    partner_id: string | null
    issuer_name_raw: string | null
    invoice_number_raw: string | null
    amount: number | null
    issue_date: string | null
    due_date: string | null
    note: string | null
    status: ReceivedInvoiceStatus
    paid_on: string | null
    payment_method: string | null
    dismissed_at: string | null
    dismiss_reason: string | null
  }>,
): Promise<string | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('received_invoices')
    .update(patch)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .select('id')

  if (error) {
    // トリガの raise exception（利用者向けの日本語）を返す
    return error.message
  }
  if ((data ?? []).length === 0) return 'この操作をする権限がないか、受領請求書が見つかりません。'
  return null
}
