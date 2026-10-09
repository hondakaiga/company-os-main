/**
 * LINE でログインさせる処理。ADR 0014。
 *
 * 流れ:
 *   1. LINE の ID トークンを LINE に確かめさせる（login-provider.ts）
 *   2. 中身をこちらでも確かめる（domain/login.ts の checkIdTokenClaims）
 *   3. その LINE ユーザー ID に連携済みのメンバーを探す
 *   4. ログインさせてよいかを決める（domain/login.ts の decideLineLogin）
 *   5. そのメンバーの Supabase ユーザー（Google でログインしたときと同じ人）として
 *      セッションを作り、Cookie に書く
 *
 * 【なぜ秘密キー（service_role）を使うのか】
 *   この時点では利用者はまだログインしていないため、RLS の下では
 *   line_accounts も organization_members も 1 行も読めない。
 *   また Supabase には LINE ログインを直接つなぐ標準の方法が無いため、
 *   「確かめた人のセッションを作る」ところを管理用 API で行う必要がある。
 *
 *   秘密キーを使うのは、LINE が本物だと確かめた ID トークンを受け取った後だけ。
 *   読むのは LINE ユーザー ID で絞った行だけで、組織をまたいで一覧することはない。
 *
 * 【セッションの作り方】
 *   管理用 API で「ログイン用のリンク」を発行し（メールは送られない）、
 *   その中の使い捨ての値をその場でセッションに換える。
 *   作られるのは通常のログインと同じセッションなので、以降はメンバー確認・
 *   メールドメインの制限・ロール・RLS がすべていつもどおりに効く。
 */

import 'server-only'

import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { recordLoginAudit } from '@/modules/audit/record'

import {
  checkIdTokenClaims,
  decideLineLogin,
  type LineLoginCandidate,
  type LineLoginRefusal,
} from './domain/login'
import { resolveLineLoginConfig, verifyIdToken } from './login-provider'

export type LineLoginOutcome =
  | { ok: true; organizationId: string; memberId: string }
  | { ok: false; reason: LineLoginRefusal | 'invalid_token' | 'not_configured' | 'session_failed' }

/**
 * LINE の ID トークンでログインさせる。
 *
 * @param nonce Web のログイン（認可コード）では、認可画面に渡した nonce。
 *              LIFF では LIFF が nonce を管理するため null。
 * @param via   どの入口から来たか。監査ログに残す
 */
export async function signInWithLineIdToken(
  idToken: string,
  nonce: string | null,
  via: 'web' | 'liff',
): Promise<LineLoginOutcome> {
  const config = resolveLineLoginConfig()
  if (config === null) return { ok: false, reason: 'not_configured' }

  const verified = await verifyIdToken(config, { idToken, nonce })
  if (!verified.ok) {
    console.warn('[line-login] ID トークンの検証に失敗しました', verified.error)
    return { ok: false, reason: 'invalid_token' }
  }

  const checked = checkIdTokenClaims(verified.value, {
    channelId: config.channelId,
    nonce,
    nowSeconds: Math.floor(Date.now() / 1000),
  })
  if (!checked.ok) {
    console.warn('[line-login] ID トークンの中身が想定と違います', checked.problem)
    return { ok: false, reason: 'invalid_token' }
  }

  const candidates = await findCandidates(checked.lineUserId)
  const decision = decideLineLogin(candidates)
  if (!decision.allowed) return { ok: false, reason: decision.reason }

  const session = await establishSession(decision.userId)
  if (!session.ok) {
    console.error('[line-login] セッションを作れませんでした', session.error)
    return { ok: false, reason: 'session_failed' }
  }

  if (!session.reused) {
    await recordLoginAudit(decision.organizationId, decision.userId, {
      action: 'auth.line_login',
      targetType: 'organization_member',
      targetId: decision.memberId,
      after: { via },
    })
  }

  return { ok: true, organizationId: decision.organizationId, memberId: decision.memberId }
}

/** LINE ユーザー ID に連携しているメンバーを、判定に必要な形で集める。 */
async function findCandidates(lineUserId: string): Promise<LineLoginCandidate[]> {
  const supabase = createAdminClient()

  const { data: accounts, error } = await supabase
    .from('line_accounts')
    .select('organization_id, member_id, status')
    .eq('line_user_id', lineUserId)
  if (error) throw new Error(`LINE 連携の取得に失敗しました: ${error.message}`)
  if (accounts === null || accounts.length === 0) return []

  const organizationIds = [...new Set(accounts.map((account) => account.organization_id))]
  const memberIds = accounts.map((account) => account.member_id)

  const [members, organizations, settings] = await Promise.all([
    supabase
      .from('organization_members')
      .select('id, organization_id, user_id, is_active, deleted_at')
      .in('id', memberIds)
      .in('organization_id', organizationIds),
    supabase.from('organizations').select('id, is_active').in('id', organizationIds),
    supabase
      .from('organization_settings')
      .select('organization_id, value')
      .eq('key', 'line_login_enabled')
      .in('organization_id', organizationIds),
  ])
  if (members.error) throw new Error(`メンバーの取得に失敗しました: ${members.error.message}`)
  if (organizations.error) throw new Error(`組織の取得に失敗しました: ${organizations.error.message}`)
  if (settings.error) throw new Error(`会社設定の取得に失敗しました: ${settings.error.message}`)

  return accounts.map((account) => {
    // 組織 ID でも突き合わせる。別組織のメンバー ID と取り違えないため
    const member = (members.data ?? []).find(
      (row) => row.id === account.member_id && row.organization_id === account.organization_id,
    )
    const organization = (organizations.data ?? []).find((row) => row.id === account.organization_id)
    const setting = (settings.data ?? []).find((row) => row.organization_id === account.organization_id)
    return {
      organizationId: account.organization_id,
      memberId: account.member_id,
      lineStatus: account.status,
      memberActive: member !== undefined && member.is_active && member.deleted_at === null,
      userId: member?.user_id ?? null,
      organizationActive: organization?.is_active === true,
      // 未設定は無効（既定 false）。true という値が明示されているときだけ有効
      lineLoginEnabled: setting?.value === true,
    }
  })
}

/**
 * 指定した Supabase ユーザーのセッションを作り、Cookie に書く。
 *
 * すでに同じ人でログインしているなら何もしない（LIFF を開くたびに
 * セッションを作り直さないため）。
 */
async function establishSession(
  userId: string,
): Promise<{ ok: true; reused: boolean } | { ok: false; error: string }> {
  const supabase = await createClient()

  const { data: current } = await supabase.auth.getClaims()
  if (current?.claims?.sub === userId) return { ok: true, reused: true }

  const admin = createAdminClient()
  const { data: userData, error: userError } = await admin.auth.admin.getUserById(userId)
  const email = userData?.user?.email
  if (userError || email === undefined || email === '') {
    return { ok: false, error: userError?.message ?? 'ユーザーにメールアドレスがありません' }
  }

  // ログイン用のリンクを発行する。管理用 API からの発行ではメールは送られない
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email,
  })
  const tokenHash = link?.properties?.hashed_token
  if (linkError || tokenHash === undefined || tokenHash === '') {
    return { ok: false, error: linkError?.message ?? 'ログイン用の値が発行されませんでした' }
  }

  // 使い捨ての値をセッションに換える。Cookie は createClient の setAll で書かれる
  const { data: verified, error: verifyError } = await supabase.auth.verifyOtp({
    type: 'magiclink',
    token_hash: tokenHash,
  })
  if (verifyError || verified.session === null) {
    return { ok: false, error: verifyError?.message ?? 'セッションが作られませんでした' }
  }
  // 念のため、作られたセッションが狙った人のものかを確かめる
  if (verified.user?.id !== userId) {
    await supabase.auth.signOut()
    return { ok: false, error: '別のユーザーのセッションが作られたため破棄しました' }
  }

  return { ok: true, reused: false }
}

/**
 * LIFF の入口（/liff/<組織>）で使う値を読む。
 *
 * ログイン前に開かれる画面なので秘密キーで読む。返すのは LIFF ID（LIFF の URL に
 * 含まれて誰にでも見える値）と、LINE ログインが有効かどうかだけ。
 * 組織 ID は URL から来るので、形を確かめてから使う。
 */
export async function getLiffEntry(
  organizationId: string,
): Promise<{ liffId: string; enabled: boolean } | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organizationId)) return null

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('organization_settings')
    .select('key, value')
    .eq('organization_id', organizationId)
    .in('key', ['line_liff_id', 'line_login_enabled'])
  if (error) throw new Error(`会社設定の取得に失敗しました: ${error.message}`)

  const liffId = data?.find((row) => row.key === 'line_liff_id')?.value
  const enabled = data?.find((row) => row.key === 'line_login_enabled')?.value === true
  if (typeof liffId !== 'string' || liffId === '') return null
  return { liffId, enabled }
}
