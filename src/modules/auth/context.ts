/**
 * リクエストごとの認証コンテキスト。
 *
 * Server Component と Server Action の入口で必ず呼び、
 * 「誰が・どの組織で・どのロールで」操作しているかを確定させる。
 *
 * 【RLS だけに頼らない理由】
 *   RLS は最後の防壁。アプリ層でも権限を確認することで、
 *   画面の出し分けとエラーメッセージを正しくできる。
 */

import 'server-only'

import { cache } from 'react'
import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import {
  decideAccess,
  type AccessDeniedReason,
  type MembershipRecord,
} from '@/modules/auth/domain/access'
import { can, isMemberRole, type Capability, type MemberRole } from '@/modules/auth/domain/roles'
import {
  parseOrganizationSettings,
  type OrganizationSettings,
} from '@/modules/organizations/settings'

export interface AuthContext {
  userId: string
  email: string
  displayName: string | null
  organizationId: string
  organizationName: string
  memberId: string
  role: MemberRole
  settings: OrganizationSettings
}

export type AuthResult =
  | { ok: true; context: AuthContext }
  | { ok: false; reason: AccessDeniedReason | 'not_authenticated' }

const membershipRowSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  role: z.string().refine(isMemberRole, 'unknown role'),
  is_active: z.boolean(),
  deleted_at: z.string().nullable(),
  organizations: z
    .object({ name: z.string(), is_active: z.boolean() })
    .nullable(),
})

const settingRowSchema = z.object({ key: z.string(), value: z.unknown() })

/**
 * 認証コンテキストを解決する。
 *
 * React の cache() で包んでいるため、同じリクエスト内で何度呼んでも
 * DB へのアクセスは 1 回だけになる。
 */
export const resolveAuth = cache(async (): Promise<AuthResult> => {
  const supabase = await createClient()

  // getUser() は Supabase Auth サーバーへ問い合わせてトークンを検証する。
  // getSession() は Cookie を信用するだけなので、認可判断に使ってはならない。
  const { data: userData, error: userError } = await supabase.auth.getUser()
  if (userError || !userData.user) return { ok: false, reason: 'not_authenticated' }

  const user = userData.user
  const email = user.email
  if (!email) return { ok: false, reason: 'not_a_member' }

  const { data: rows, error: membershipError } = await supabase
    .from('organization_members')
    .select('id, organization_id, role, is_active, deleted_at, organizations(name, is_active)')
    .eq('user_id', user.id)

  if (membershipError) {
    throw new Error(`所属の取得に失敗しました: ${membershipError.message}`)
  }

  const parsedRows = z.array(membershipRowSchema).safeParse(rows ?? [])
  if (!parsedRows.success) {
    throw new Error(`organization_members の形式が不正です: ${parsedRows.error.message}`)
  }

  // 無効化された組織は所属していないものとして扱う
  const usable = parsedRows.data.filter((row) => row.organizations?.is_active !== false)

  const memberships: MembershipRecord[] = usable.map((row) => ({
    organizationId: row.organization_id,
    memberId: row.id,
    role: row.role,
    isActive: row.is_active,
    deletedAt: row.deleted_at,
  }))

  // 会社設定は、所属候補の組織のものを読む。
  // まだ組織が確定していないため、ドメイン制限の判定には
  // 最初に見つかった有効なメンバーシップの組織設定を使う。
  const candidate = memberships.find((m) => m.isActive && m.deletedAt === null)

  let settings = parseOrganizationSettings([]).settings
  if (candidate) {
    const { data: settingRows, error: settingsError } = await supabase
      .from('organization_settings')
      .select('key, value')
      .eq('organization_id', candidate.organizationId)

    if (settingsError) {
      throw new Error(`組織設定の取得に失敗しました: ${settingsError.message}`)
    }

    const parsedSettings = z.array(settingRowSchema).safeParse(settingRows ?? [])
    settings = parseOrganizationSettings(parsedSettings.success ? parsedSettings.data : []).settings
  }

  const decision = decideAccess({
    email,
    memberships,
    allowedEmailDomains: settings.allowed_email_domains,
    googleLoginEnabled: settings.google_login_enabled,
  })

  if (!decision.allowed) return { ok: false, reason: decision.reason }

  const organizationName =
    usable.find((row) => row.id === decision.membership.memberId)?.organizations?.name ?? ''

  return {
    ok: true,
    context: {
      userId: user.id,
      email,
      displayName:
        (user.user_metadata?.['full_name'] as string | undefined) ??
        (user.user_metadata?.['name'] as string | undefined) ??
        null,
      organizationId: decision.membership.organizationId,
      organizationName,
      memberId: decision.membership.memberId,
      role: decision.membership.role,
      settings,
    },
  }
})

/** 認証コンテキストを要求する。取得できない場合は例外を投げる。 */
export async function requireMember(): Promise<AuthContext> {
  const result = await resolveAuth()
  if (!result.ok) {
    throw new AuthorizationError(
      result.reason === 'not_authenticated' ? 'ログインが必要です' : 'アクセスが許可されていません',
      result.reason,
    )
  }
  return result.context
}

/** 特定の操作権限を要求する。 */
export function requireCapability(context: AuthContext, capability: Capability): void {
  if (!can(context.role, capability)) {
    throw new AuthorizationError(`この操作を行う権限がありません（${capability}）`, 'insufficient_role')
  }
}

export class AuthorizationError extends Error {
  readonly reason: string

  constructor(message: string, reason: string) {
    super(message)
    this.name = 'AuthorizationError'
    this.reason = reason
  }
}
