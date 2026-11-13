/**
 * Resend Webhook の処理本体。送信したメール（請求書・給与明細など）の配信結果を記録する。
 *
 *   email.sent / delivered / bounced / complained / delivery_delayed など … 配信結果を記録する
 *   email.received … 何もしない（受け取った請求書の機能は外した。2026-11-13・ADR 0034）
 *
 * 【受け取った請求書を取り込まない理由】
 *   利用者の指示（2026-11-13）「請求書の受信だけ全機能なしにできますか？ 責任が負えないためです」。
 *   メールで届いた請求書を AI で読み取って支払いの一覧に並べる作りは、読み違い・取りこぼしが
 *   そのまま支払いの誤りになり、提供する側が責任を負えない。
 *   Resend 側に email.received の設定が残っていても、ここで受け取って捨てる（200 を返し、再送させない）。
 */

import 'server-only'

import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/admin'
import type { Json } from '@/lib/supabase/database.types'

const eventSchema = z.object({
  type: z.string(),
  data: z.object({ email_id: z.string().optional() }).passthrough(),
})

export type WebhookOutcome =
  | { handled: 'event'; recorded: boolean }
  | { handled: 'ignored'; reason: string }

export async function handleResendWebhook(payload: unknown): Promise<WebhookOutcome> {
  const base = eventSchema.safeParse(payload)
  if (!base.success) return { handled: 'ignored', reason: 'unknown_payload' }

  // 受け取った請求書の取り込みは外した（ADR 0034）。届いても登録しない
  if (base.data.type === 'email.received') {
    console.warn('[webhook] 受信メールは取り込みません（受け取った請求書の機能は外しています）', {
      emailId: base.data.data.email_id ?? null,
    })
    return { handled: 'ignored', reason: 'receiving_disabled' }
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

/** 送信したメールの配信結果（配達・不達など）を記録する。 */
async function recordEmailEvent(providerMessageId: string, event: string, payload: unknown): Promise<boolean> {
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
