/**
 * メール転送（Webhook）からの受領請求書の登録（service_role）。
 *
 * 【なぜ service_role か】
 *   Webhook には利用者のセッションが無い。RLS を通せないため、
 *   ここでは組織 ID を必ず明示して絞り込む。組織の特定は、会社設定の
 *   inbound_address と宛先の照合（domain/received-invoice.ts の routeInboundEmail）で行う。
 */

import 'server-only'

import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/admin'
import type { Json } from '@/lib/supabase/database.types'

import type { InboundRoute, PartnerCandidate } from '../domain/received-invoice'

/** 全組織の受信アドレス設定を読む。 */
export async function loadInboundRoutes(): Promise<InboundRoute[]> {
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('organization_settings')
    .select('organization_id, value')
    .eq('key', 'inbound_address')

  if (error) throw new Error(`受信アドレスの設定を読めませんでした: ${error.message}`)

  return z
    .array(z.object({ organization_id: z.string(), value: z.unknown() }))
    .parse(data ?? [])
    .flatMap((row) =>
      typeof row.value === 'string' && row.value.trim() !== ''
        ? [{ organizationId: row.organization_id, inboundAddress: row.value }]
        : [],
    )
}

export async function listPartnerCandidatesForSystem(organizationId: string): Promise<PartnerCandidate[]> {
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('partners')
    .select('id, name, invoice_registration_number')
    .eq('organization_id', organizationId)
    .is('deleted_at', null)

  if (error) throw new Error(`取引先の取得に失敗しました: ${error.message}`)

  return z
    .array(z.object({ id: z.string(), name: z.string(), invoice_registration_number: z.string().nullable() }))
    .parse(data ?? [])
    .map((row) => ({ id: row.id, name: row.name, invoiceRegistrationNumber: row.invoice_registration_number }))
}

/** 同じメールの同じ添付を、すでに取り込んでいるか。 */
export async function isAlreadyReceived(
  organizationId: string,
  emailId: string,
  attachmentKey: string,
): Promise<boolean> {
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('received_invoices')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('inbound_email_id', emailId)
    .eq('inbound_attachment_key', attachmentKey)
    .limit(1)

  if (error) throw new Error(`受領請求書の確認に失敗しました: ${error.message}`)
  return (data ?? []).length > 0
}

export interface InboundReceivedInvoiceInput {
  organizationId: string
  emailId: string
  attachmentKey: string
  senderEmail: string | null
  subject: string | null
  fileId: string | null
  partnerId: string | null
  issuerName: string | null
  invoiceNumber: string | null
  amount: number | null
  issueDate: string | null
  dueDate: string | null
  aiConfidence: number | null
  rawEmail: Record<string, unknown>
}

/**
 * 登録する。Webhook の再送で同時に 2 回来た場合は、一意索引で片方が弾かれる。
 * @returns 登録した ID。重複で登録しなかったときは null。
 */
export async function insertInboundReceivedInvoice(input: InboundReceivedInvoiceInput): Promise<string | null> {
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('received_invoices')
    .insert({
      organization_id: input.organizationId,
      source: 'inbound_email',
      status: 'unconfirmed',
      inbound_email_id: input.emailId,
      inbound_attachment_key: input.attachmentKey,
      sender_email: input.senderEmail,
      subject: input.subject,
      file_id: input.fileId,
      partner_id: input.partnerId,
      issuer_name_raw: input.issuerName,
      invoice_number_raw: input.invoiceNumber,
      amount: input.amount,
      issue_date: input.issueDate,
      due_date: input.dueDate,
      ai_confidence: input.aiConfidence,
      raw_email: JSON.parse(JSON.stringify(input.rawEmail)) as Json,
    })
    .select('id')
    .single()

  if (error) {
    if (error.code === '23505') return null
    throw new Error(`受領請求書の登録に失敗しました: ${error.message}`)
  }

  return z.object({ id: z.string() }).parse(data).id
}

/** 送信したメールの配信結果（配達・不達など）を記録する。 */
export async function recordEmailEvent(
  providerMessageId: string,
  event: string,
  payload: unknown,
): Promise<boolean> {
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('email_messages')
    .select('id, organization_id')
    .eq('provider_message_id', providerMessageId)
    .limit(1)
    .maybeSingle()

  if (error) throw new Error(`送信記録の検索に失敗しました: ${error.message}`)
  if (data === null) return false

  const message = z.object({ id: z.string(), organization_id: z.string() }).parse(data)

  const { error: insertError } = await supabase.from('email_events').insert({
    organization_id: message.organization_id,
    email_message_id: message.id,
    event,
    payload: JSON.parse(JSON.stringify(payload ?? null)) as Json,
  })

  if (insertError) throw new Error(`配信結果の記録に失敗しました: ${insertError.message}`)
  return true
}
