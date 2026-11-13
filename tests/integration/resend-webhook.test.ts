/**
 * Resend Webhook の処理（送信したメールの配信結果だけを記録する）。
 * 受け取った請求書の取り込みは外した（2026-11-13・ADR 0034）。email.received は何もしない。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const inserts: Array<{ table: string; row: Record<string, unknown> }> = []

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          limit: () => ({
            maybeSingle: async () => ({ data: { id: 'msg-1', organization_id: 'org-a' }, error: null }),
          }),
        }),
      }),
      insert: async (row: Record<string, unknown>) => {
        inserts.push({ table, row })
        return { error: null }
      },
    }),
  }),
}))

const { handleResendWebhook } = await import('@/modules/mail/resend-webhook')

describe('Resend Webhook', () => {
  beforeEach(() => {
    inserts.length = 0
  })

  it('受信メール（email.received）は取り込まない', async () => {
    const outcome = await handleResendWebhook({
      type: 'email.received',
      data: { email_id: 'mail-1', from: 'ap@vendor.example.com', to: ['invoice@a.resend.app'], attachments: [{ id: 'att-1' }] },
    })
    expect(outcome).toEqual({ handled: 'ignored', reason: 'receiving_disabled' })
    expect(inserts).toEqual([])
  })

  it('配信結果は記録する', async () => {
    const outcome = await handleResendWebhook({ type: 'email.delivered', data: { email_id: 'prov-1' } })
    expect(outcome).toEqual({ handled: 'event', recorded: true })
    expect(inserts).toHaveLength(1)
    expect(inserts[0]?.table).toBe('email_events')
    expect(inserts[0]?.row['event']).toBe('delivered')
  })

  it('形の違う呼び出しは何もしない', async () => {
    expect(await handleResendWebhook({ foo: 1 })).toEqual({ handled: 'ignored', reason: 'unknown_payload' })
  })
})
