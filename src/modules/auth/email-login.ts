/**
 * メールアドレスとコードでログインさせる処理。ADR 0016。
 *
 * 流れ:
 *   送る:   アドレスで登録済みのメンバーを探す → 送ってよいか決める（domain/email-login.ts）
 *           → 送信を監査ログに記録 → Supabase にコードを発行させる → 会社のメールで送る
 *   入れる: メンバーを探す → 入力を監査ログに記録 → 回数と期限を確かめる
 *           → Supabase にコードを照合させ、セッションを Cookie に書く
 *
 * 【なぜ秘密キー（service_role）を使うのか】
 *   この時点では利用者はまだログインしていないため、RLS の下では
 *   organization_members も会社設定も 1 行も読めない。
 *   読むのは入力されたアドレスで絞った行だけで、組織をまたいで一覧することはない。
 *
 * 【コードの発行と照合は Supabase に任せる】
 *   管理用 API でコードを発行し（Supabase からはメールは送られない）、
 *   それを会社のメール（Resend）で送る。照合は通常の verifyOtp で行う。
 *   Supabase のメール送信の設定（SMTP）を会社ごとに用意しなくて済み、
 *   届くメールも請求書と同じ会社のドメインから出る。
 *
 * 【登録されているかを外から探らせない】
 *   画面には、登録の有無にかかわらず同じ文言を返す。
 *   送る処理は応答を返した後に行う（after）ため、応答までの時間でも見分けられない。
 */

import 'server-only'

import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { recordLoginAudit } from '@/modules/audit/record'
import { createResendProvider, resolveMailConfig } from '@/modules/mail/resend'
import { parseOrganizationSettings } from '@/modules/organizations/settings'

import { linkInvitedMemberships } from './link-membership'
import {
  chooseEmailLoginTarget,
  decideCodeSend,
  decideCodeVerify,
  loginCodeMail,
  type EmailCodeEvent,
  type EmailLoginCandidate,
  type EmailLoginTarget,
} from './domain/email-login'

const TARGET_TYPE = 'organization_member'

/**
 * コードを送る。送れなかった理由は画面には出さない（ログにだけ残す）。
 *
 * @param email parseLoginEmail で整えたアドレス
 */
export async function sendEmailLoginCode(email: string): Promise<void> {
  const candidates = await findCandidates(email)
  const target = chooseEmailLoginTarget(email, candidates.map((c) => c.candidate))
  if (target === null) {
    console.info('[email-login] 送信の対象外のアドレスです（未登録・停止中・無効など）')
    return
  }

  const now = new Date()
  const decision = decideCodeSend(await readCodeEvents(target, now), now)
  if (!decision.ok) {
    console.info('[email-login] 送信の間隔・回数の制限で送りませんでした', {
      memberId: target.memberId,
      reason: decision.reason,
    })
    return
  }

  const chosen = candidates.find((c) => c.candidate.memberId === target.memberId)!
  const config = resolveMailConfig(chosen.mailFromAddress, chosen.mailFromName)
  if (config === null) {
    console.error('[email-login] メールの設定（RESEND_API_KEY・差出人）が無いため、コードを送れません')
    return
  }

  // まだ一度もログインしていない人は、Supabase のユーザーを先に作る。
  // 作った時点で DB のトリガがメンバーに紐付ける。メールの確認は、コードを入れることで済む
  const admin = createAdminClient()
  if (target.userId === null) {
    const { error } = await admin.auth.admin.createUser({ email, email_confirm: true })
    // すでにユーザーがいる（招待より前に一度ログインを試した、など）なら、そのまま使う
    if (error && error.code !== 'email_exists') {
      console.error('[email-login] ユーザーを作れませんでした', error.message)
      return
    }
  }

  // 送信の記録を先に書く。記録できないまま送ると、回数と期限を数えられなくなる
  const recorded = await recordLoginAudit(target.organizationId, null, {
    action: 'auth.email_code_sent',
    targetType: TARGET_TYPE,
    targetId: target.memberId,
  })
  if (!recorded) return

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  const code = link?.properties?.email_otp
  if (linkError || code === undefined || code === '') {
    console.error('[email-login] コードを発行できませんでした', linkError?.message)
    return
  }

  const mail = loginCodeMail({ code, organizationName: chosen.organizationName })
  const provider = createResendProvider({
    ...config,
    // 宛先は登録済みのメンバー本人だけなので、取引先へ誤って送る心配が無い。
    // 安全モード（宛先の差し替え）中でも本人に届けないとログインできないため、差し替えない
    safeMode: false,
    safeAddress: null,
  })
  const result = await provider.send({
    to: [email],
    subject: mail.subject,
    text: mail.text,
    // 同じ人に同じ 1 分の間に重ねて送らない（同時に押された場合の保険）
    idempotencyKey: `login-code:${target.memberId}:${Math.floor(now.getTime() / 60_000)}`,
  })
  if (!result.ok) console.error('[email-login] コードのメールを送れませんでした', result.error)
}

export type EmailLoginVerifyResult = { ok: true } | { ok: false }

/**
 * 入力されたコードでログインさせる。成功すると Cookie にセッションが書かれる。
 *
 * 失敗の理由（コードの誤り・期限切れ・回数超過・未登録）は画面では区別しない。
 *
 * @param email parseLoginEmail で整えたアドレス
 * @param code  parseLoginCode で整えたコード
 */
export async function verifyEmailLoginCode(email: string, code: string): Promise<EmailLoginVerifyResult> {
  const candidates = await findCandidates(email)
  const target = chooseEmailLoginTarget(email, candidates.map((c) => c.candidate))
  if (target === null) return { ok: false }

  // 先に入力を記録してから数える。同時に大量に試されても、照合へ進めるのは早い 5 回だけになる
  const recorded = await recordLoginAudit(target.organizationId, null, {
    action: 'auth.email_code_attempt',
    targetType: TARGET_TYPE,
    targetId: target.memberId,
  })
  if (!recorded) return { ok: false }

  const now = new Date()
  const decision = decideCodeVerify(await readCodeEvents(target, now), now)
  if (!decision.ok) {
    console.info('[email-login] 照合しませんでした', { memberId: target.memberId, reason: decision.reason })
    return { ok: false }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' })
  const userId = data.user?.id
  if (error || data.session === null || userId === undefined) return { ok: false }

  // 招待より前に作られていたユーザーは、トリガではメンバーに紐付かない。ここで紐付ける
  await linkInvitedMemberships(userId, email)

  await recordLoginAudit(target.organizationId, userId, {
    action: 'auth.email_login',
    targetType: TARGET_TYPE,
    targetId: target.memberId,
  })

  return { ok: true }
}

interface CandidateWithMail {
  candidate: EmailLoginCandidate
  organizationName: string
  mailFromAddress: string | null
  mailFromName: string | null
}

/** アドレスで登録されているメンバーと、その会社の設定を集める。 */
async function findCandidates(email: string): Promise<CandidateWithMail[]> {
  const supabase = createAdminClient()

  // ilike は % と _ を「何でも」とみなすため、文字どおりに比べるよう打ち消す
  const pattern = email.replace(/[\\%_]/g, (char) => `\\${char}`)
  const { data: members, error } = await supabase
    .from('organization_members')
    .select('id, organization_id, user_id, invited_email, is_active, deleted_at')
    .ilike('invited_email', pattern)
  if (error) throw new Error(`メンバーの取得に失敗しました: ${error.message}`)

  // 念のため、大文字小文字を除いて完全に一致するものだけを残す
  const matched = (members ?? []).filter((row) => row.invited_email.trim().toLowerCase() === email)
  if (matched.length === 0) return []

  const organizationIds = [...new Set(matched.map((row) => row.organization_id))]
  const [organizations, settings] = await Promise.all([
    supabase.from('organizations').select('id, name, legal_name, is_active').in('id', organizationIds),
    supabase
      .from('organization_settings')
      .select('organization_id, key, value')
      .in('organization_id', organizationIds)
      .in('key', ['email_login_enabled', 'allowed_email_domains', 'mail_from_address', 'mail_from_name']),
  ])
  if (organizations.error) throw new Error(`組織の取得に失敗しました: ${organizations.error.message}`)
  if (settings.error) throw new Error(`会社設定の取得に失敗しました: ${settings.error.message}`)

  return matched.map((row) => {
    const organization = (organizations.data ?? []).find((org) => org.id === row.organization_id)
    const parsed = parseOrganizationSettings(
      (settings.data ?? [])
        .filter((setting) => setting.organization_id === row.organization_id)
        .map((setting) => ({ key: setting.key, value: setting.value })),
    ).settings

    return {
      candidate: {
        organizationId: row.organization_id,
        memberId: row.id,
        userId: row.user_id,
        memberActive: row.is_active && row.deleted_at === null,
        organizationActive: organization?.is_active === true,
        emailLoginEnabled: parsed.email_login_enabled,
        allowedEmailDomains: parsed.allowed_email_domains,
      },
      organizationName: organization?.legal_name ?? organization?.name ?? '',
      mailFromAddress: parsed.mail_from_address,
      mailFromName: parsed.mail_from_name,
    }
  })
}

/** そのメンバーへの直近 1 時間のコードの送信と入力を、監査ログから読む。 */
async function readCodeEvents(target: EmailLoginTarget, now: Date): Promise<EmailCodeEvent[]> {
  const supabase = createAdminClient()
  const since = new Date(now.getTime() - 60 * 60 * 1000).toISOString()

  const { data, error } = await supabase
    .from('audit_logs')
    .select('action, created_at')
    .eq('organization_id', target.organizationId)
    .eq('target_type', TARGET_TYPE)
    .eq('target_id', target.memberId)
    .in('action', ['auth.email_code_sent', 'auth.email_code_attempt'])
    .gte('created_at', since)
  if (error) throw new Error(`ログインの記録の取得に失敗しました: ${error.message}`)

  return (data ?? []).map((row) => ({
    kind: row.action === 'auth.email_code_sent' ? 'sent' : 'attempt',
    at: new Date(row.created_at),
  }))
}
