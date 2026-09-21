import 'server-only'

import { createAdminClient } from '@/lib/supabase/admin'

/**
 * 送信の記録（要件 7-4）。
 *
 * 成否・日時・宛先・エラー内容を必ず記録する。失敗時は再送できるようにする。
 * service_role で書くのは、authenticated に INSERT を与えていないため。
 */
export interface EmailRecordInput {
  organizationId: string
  providerMessageId: string | null
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  relatedType: string
  relatedId: string | null
  ok: boolean
  error: string | null
}

export async function recordEmail(input: EmailRecordInput): Promise<void> {
  try {
    const supabase = createAdminClient()

    const { error } = await supabase.from('email_messages').insert({
      organization_id: input.organizationId,
      provider_message_id: input.providerMessageId,
      to_addresses: input.to,
      cc_addresses: input.cc ?? [],
      bcc_addresses: input.bcc ?? [],
      subject: input.subject,
      body: input.body,
      related_type: input.relatedType,
      related_id: input.relatedId,
      status: input.ok ? 'sent' : 'failed',
      error: input.error,
      sent_at: input.ok ? new Date().toISOString() : null,
    })

    if (error) console.error('[mail] 送信記録に失敗しました', error.message)
  } catch (cause) {
    console.error('[mail] 送信記録に失敗しました', cause)
  }
}
