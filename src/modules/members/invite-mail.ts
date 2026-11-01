/**
 * 招待のメールを送る（2026-11-01）。文面は domain/invite.ts の inviteMail。
 *
 * 会社のメール（Resend）で送る。請求書・ログインのコードと同じ差出人。
 * 安全モード（MAIL_SAFE_MODE）のときは、ほかのメールと同じく確認用のアドレスへ差し替わる。
 */

import 'server-only'

import type { AuthContext } from '@/modules/auth/context'
import { resolveLineLoginConfig } from '@/modules/line/login-provider'
import { createResendProvider, resolveMailConfig } from '@/modules/mail/resend'
import { resolveAppUrl } from '@/modules/shared/domain/app-url'

import { inviteMail } from './domain/invite'

export type InviteMailResult = { ok: true } | { ok: false; reason: 'not_configured' | 'send_failed' }

export async function sendInviteMail(
  context: Pick<AuthContext, 'organizationName' | 'settings'>,
  invite: { email: string; displayName: string | null; memberId: string },
): Promise<InviteMailResult> {
  const config = resolveMailConfig(context.settings.mail_from_address, context.settings.mail_from_name)
  const appUrl = resolveAppUrl(process.env)
  if (config === null || appUrl === null) return { ok: false, reason: 'not_configured' }

  const friendUrl = context.settings.line_enabled ? context.settings.line_add_friend_url.trim() : ''
  const mail = inviteMail({
    organizationName: context.organizationName,
    displayName: invite.displayName,
    email: invite.email,
    appUrl,
    lineFriendUrl: friendUrl === '' ? null : friendUrl,
    lineOneTap: resolveLineLoginConfig() !== null && context.settings.line_liff_id.trim() !== '',
  })

  const result = await createResendProvider(config).send({
    to: [invite.email],
    subject: mail.subject,
    text: mail.text,
    // 同じ人への招待を、続けて押されても 1 通にする
    idempotencyKey: `invite:${invite.memberId}`,
  })
  if (!result.ok) {
    console.error('[invite] 招待のメールを送れませんでした', result.error)
    return { ok: false, reason: 'send_failed' }
  }
  return { ok: true }
}
