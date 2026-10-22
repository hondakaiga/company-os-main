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
  loginMethodFromAmr,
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
  display_name: z.string().nullable().optional(),
  organizations: z
    .object({
      name: z.string(),
      is_active: z.boolean(),
      // 会社設定も同じ問い合わせで取る（往復を 1 回減らすため）
      organization_settings: z.array(z.object({ key: z.string(), value: z.unknown() })).nullish(),
    })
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

  // 【getClaims を使う理由】
  //   getUser() は必ず Supabase Auth サーバーへ問い合わせる。画面を開くたびに
  //   往復が 1 回増え、体感速度に直結する。
  //   getClaims() は署名鍵が非対称なら手元で検証を完結させ、対称鍵のままなら
  //   getUser() と同じくサーバーへ問い合わせる。つまり遅くなることはない。
  //   どちらの場合も「Cookie を信用するだけ」にはならないため、認可判断に使える。
  //   （getSession() は Cookie を信用するだけなので、ここで使ってはならない）
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims()
  const claims = claimsData?.claims
  if (claimsError || !claims?.sub) return { ok: false, reason: 'not_authenticated' }

  const userId = claims.sub
  const email = typeof claims.email === 'string' ? claims.email : null
  if (!email) return { ok: false, reason: 'not_a_member' }

  const metadata = (claims.user_metadata ?? {}) as Record<string, unknown>

  const { data: rows, error: membershipError } = await supabase
    .from('organization_members')
    // 会社設定は organizations 経由でまとめて取る。
    // 別々に問い合わせると往復が 1 回増え、画面表示が目に見えて遅くなる。
    .select(
      'id, organization_id, role, is_active, deleted_at, display_name, organizations(name, is_active, organization_settings(key, value))',
    )
    .eq('user_id', userId)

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
    const candidateRow = usable.find((row) => row.id === candidate.memberId)
    const settingRows = candidateRow?.organizations?.organization_settings ?? []
    const parsedSettings = z.array(settingRowSchema).safeParse(settingRows)
    settings = parseOrganizationSettings(parsedSettings.success ? parsedSettings.data : []).settings
  }

  const decision = decideAccess({
    email,
    memberships,
    allowedEmailDomains: settings.allowed_email_domains,
    googleLoginEnabled: settings.google_login_enabled,
    loginMethod: loginMethodFromAmr(claims['amr']),
  })

  if (!decision.allowed) return { ok: false, reason: decision.reason }

  const organizationName =
    usable.find((row) => row.id === decision.membership.memberId)?.organizations?.name ?? ''

  return {
    ok: true,
    context: {
      userId,
      email,
      // 会社で付けた表示名（メンバー画面で変えられる）を優先し、無ければ Google の氏名
      displayName:
        usable.find((row) => row.id === decision.membership.memberId)?.display_name ??
        (metadata['full_name'] as string | undefined) ??
        (metadata['name'] as string | undefined) ??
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
