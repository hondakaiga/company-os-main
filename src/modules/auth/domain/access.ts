/**
 * ログイン可否の判定（純粋関数）。
 *
 * 要件 4-1:
 *   本人確認（Google・メールのコード・LINE）に成功 AND organization_members に登録済み → ログイン可
 *   未登録ユーザーは、認証に成功してもアクセスを拒否する。
 *
 * 【この判定を純粋関数にしている理由】
 *   「誰が入れるか」は最も間違えたくない判定なので、
 *   DB もネットワークも介さずに全パターンをテストできる形にしておく。
 */

import type { MemberRole } from './roles'

/** 許可メールドメインの判定に使う、正規化済みのメールアドレス。 */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function emailDomain(email: string): string | null {
  const normalised = normaliseEmail(email)
  const at = normalised.lastIndexOf('@')
  if (at <= 0 || at === normalised.length - 1) return null
  return normalised.slice(at + 1)
}

/**
 * 許可メールドメインに含まれるか。
 *
 * allowedDomains が空配列のときは制限しない。
 * （ドメイン制限がなくても、メンバー登録が別途必要なので誰でも入れるわけではない）
 */
export function isEmailDomainAllowed(email: string, allowedDomains: readonly string[]): boolean {
  if (allowedDomains.length === 0) return true

  const domain = emailDomain(email)
  if (domain === null) return false

  return allowedDomains.some((allowed) => {
    const normalised = allowed.trim().toLowerCase().replace(/^@/, '')
    if (normalised === '') return false
    // サブドメインも許可する（example.co.jp は sales.example.co.jp を含む）
    return domain === normalised || domain.endsWith(`.${normalised}`)
  })
}

/** organization_members の 1 行のうち、判定に必要な部分。 */
export interface MembershipRecord {
  organizationId: string
  memberId: string
  role: MemberRole
  isActive: boolean
  deletedAt: string | null
}

export type AccessDecision =
  | { allowed: true; membership: MembershipRecord }
  | { allowed: false; reason: AccessDeniedReason }

export type AccessDeniedReason =
  /** organization_members に行が無い */
  | 'not_a_member'
  /** 行はあるが無効化されている（退職など） */
  | 'membership_inactive'
  /** 許可メールドメインに含まれない */
  | 'email_domain_not_allowed'
  /** Google でログインしたが、Google ログインが会社設定で無効 */
  | 'google_login_disabled'

/**
 * いまのセッションがどの方法で作られたか。
 *
 * - google: Google でログインした
 * - other:  メールのコード・LINE でログインした（どちらも Supabase の上では使い捨てのコード）
 *
 * Google ログインを無効にしたとき、止めるのは Google で作られたセッションだけにする。
 * メールのコードと LINE の可否は、それぞれの入口（コードを送る・LINE の確認）で判定している。
 */
export type LoginMethod = 'google' | 'other'

export interface AccessInput {
  email: string
  memberships: readonly MembershipRecord[]
  allowedEmailDomains: readonly string[]
  googleLoginEnabled: boolean
  loginMethod: LoginMethod
}

/**
 * セッションの amr（どの方法で本人確認したか）から、ログインの方法を決める。
 *
 * Supabase は Google でのログインを 'oauth'、メールのコード・LINE（管理用 API の
 * 使い捨ての値）を 'otp' / 'magiclink' として記録する。
 * amr が読めないときは Google として扱う（Google ログインを無効にした会社で、
 * 判別できないセッションを通さないため。従来と同じ厳しさ）。
 */
export function loginMethodFromAmr(amr: unknown): LoginMethod {
  if (!Array.isArray(amr) || amr.length === 0) return 'google'

  const methods = amr.map((entry: unknown) =>
    typeof entry === 'string'
      ? entry
      : typeof entry === 'object' && entry !== null && typeof (entry as { method?: unknown }).method === 'string'
        ? (entry as { method: string }).method
        : '',
  )

  if (methods.includes('oauth')) return 'google'
  if (methods.some((method) => method === 'otp' || method === 'magiclink')) return 'other'
  return 'google'
}

/**
 * ログインを許可するかを判定する。
 *
 * 複数組織に所属する場合は、最初に見つかった有効なメンバーシップを返す。
 * （1 環境 1 組織の運用では常に 1 件だが、設計としては複数を前提にする）
 */
export function decideAccess(input: AccessInput): AccessDecision {
  if (input.loginMethod === 'google' && !input.googleLoginEnabled) {
    return { allowed: false, reason: 'google_login_disabled' }
  }

  if (!isEmailDomainAllowed(input.email, input.allowedEmailDomains)) {
    return { allowed: false, reason: 'email_domain_not_allowed' }
  }

  if (input.memberships.length === 0) {
    return { allowed: false, reason: 'not_a_member' }
  }

  const active = input.memberships.find((m) => m.isActive && m.deletedAt === null)
  if (!active) {
    return { allowed: false, reason: 'membership_inactive' }
  }

  return { allowed: true, membership: active }
}

/** 拒否理由を利用者向けの日本語にする。 */
export function accessDeniedMessage(reason: AccessDeniedReason): string {
  switch (reason) {
    case 'not_a_member':
      return 'このアカウントは利用登録されていません。管理者に登録を依頼してください。'
    case 'membership_inactive':
      return 'このアカウントの利用は停止されています。管理者にお問い合わせください。'
    case 'email_domain_not_allowed':
      return 'このメールアドレスのドメインは許可されていません。会社のアカウントでログインしてください。'
    case 'google_login_disabled':
      return 'Google でのログインは現在無効になっています。いったんログアウトしてから、メールアドレスでログインしてください。'
  }
}
