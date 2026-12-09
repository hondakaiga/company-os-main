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
import { licensedFeatures, type LicenseFeature } from '@/lib/license/license'
import { LICENSE_PUBLIC_KEY_PEM } from '@/lib/license/public-key'
import { ensurePayrollRules } from '@/lib/rules-pack/loader'
import {
  accessOf,
  can,
  normalizeCapabilities,
  isMemberRole,
  type Access,
  type Capability,
  type CustomRoleAccess,
  type MemberRole,
} from '@/modules/auth/domain/roles'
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
  /** ロール（標準はオーナー・メンバー。古い行には管理者・閲覧のみも残る。045）。権限の判定には access を使う */
  role: MemberRole
  /** 権限（ロールと、付いていれば役職）。判定は can(context.access, ...)（ADR 0030・0032） */
  access: Access
  /** 有料オプションの鍵で開いている機能（署名と会社の番号を確かめたもの）。今は鍵で出し分ける機能は無い（ADR 0032） */
  licensedFeatures: ReadonlySet<LicenseFeature>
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
  // 役職（043）。043 を流す前の DB では取らない（下の MEMBERSHIP_COLUMNS_BEFORE_043）
  custom_role_id: z.string().nullable().optional(),
  organizations: z
    .object({
      name: z.string(),
      is_active: z.boolean(),
      // 会社設定も同じ問い合わせで取る（往復を 1 回減らすため）
      organization_settings: z.array(z.object({ key: z.string(), value: z.unknown() })).nullish(),
      organization_licenses: z
        .array(z.object({ license_key: z.string(), revoked_at: z.string().nullable() }))
        .nullish(),
    })
    .nullable(),
})

const MEMBERSHIP_COLUMNS: string =
  'id, organization_id, role, is_active, deleted_at, display_name, custom_role_id, ' +
  'organizations(name, is_active, organization_settings(key, value), organization_licenses(license_key, revoked_at))'

// 043（役職・鍵）を流す前の DB でもログインできるように、無い列・表を読まない形も持つ
const MEMBERSHIP_COLUMNS_BEFORE_043: string =
  'id, organization_id, role, is_active, deleted_at, display_name, organizations(name, is_active, organization_settings(key, value))'

/** 043 の列・表・関係がまだ無い DB で出る誤り（列が無い・表が無い・関係が無い） */
function isMissingSchemaError(error: { code?: string } | null): boolean {
  return error !== null && ['42703', '42P01', 'PGRST200', 'PGRST204', 'PGRST205'].includes(error.code ?? '')
}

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

  // 会社設定・役職・鍵は organizations 経由でまとめて取る。
  // 別々に問い合わせると往復が 1 回増え、画面表示が目に見えて遅くなる。
  let { data: rows, error: membershipError } = await supabase
    .from('organization_members')
    .select(MEMBERSHIP_COLUMNS)
    .eq('user_id', userId)
  if (isMissingSchemaError(membershipError)) {
    // ここに来るのは 043 を流す前の DB だけのはず。流した後に来たら、鍵・役職が効かない（ロールで動く）ので知らせる
    console.warn('[auth] 役職・鍵の列を読めませんでした。043 を流したか確かめてください:', membershipError?.code)
    ;({ data: rows, error: membershipError } = await supabase
      .from('organization_members')
      .select(MEMBERSHIP_COLUMNS_BEFORE_043)
      .eq('user_id', userId))
  }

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

  const memberRow = usable.find((row) => row.id === decision.membership.memberId)
  const organizationName = memberRow?.organizations?.name ?? ''

  // 鍵は署名と会社の番号を確かめてから使う（DB に行があるだけでは開けない。ADR 0030）
  const features = licensedFeatures(
    (memberRow?.organizations?.organization_licenses ?? []).map((row) => ({
      licenseKey: row.license_key,
      revokedAt: row.revoked_at,
    })),
    decision.membership.organizationId,
    LICENSE_PUBLIC_KEY_PEM,
  )
  // 役職は、役職が付いている人だけ読む（ほとんどの人は往復が増えない）。
  // 役職は鍵の無い標準の機能（2026-11-09。046・ADR 0032）
  let customRole: CustomRoleAccess | null = null
  const customRoleId = memberRow?.custom_role_id ?? null
  if (customRoleId !== null && decision.membership.role === 'member') {
    const { data: roleRow, error: roleError } = await supabase
      .from('organization_roles')
      .select('id, name, capabilities, is_active')
      .eq('organization_id', decision.membership.organizationId)
      .eq('id', customRoleId)
      .maybeSingle()
    if (roleError) throw new Error(`役職の取得に失敗しました: ${roleError.message}`)
    // 無効にした役職の人は何もできない（DB の app.has_capability() と同じ。ロールの既定には戻さない）
    customRole = {
      id: customRoleId,
      name: roleRow?.name ?? '役職なし',
      capabilities: roleRow !== null && roleRow.is_active ? normalizeCapabilities(roleRow.capabilities) : [],
    }
  }

  return {
    ok: true,
    context: {
      userId,
      email,
      // 会社で付けた表示名（メンバー画面で変えられる）を優先し、無ければ Google の氏名
      displayName:
        memberRow?.display_name ??
        (metadata['full_name'] as string | undefined) ??
        (metadata['name'] as string | undefined) ??
        null,
      organizationId: decision.membership.organizationId,
      organizationName,
      memberId: decision.membership.memberId,
      role: decision.membership.role,
      access: accessOf(decision.membership.role, customRole),
      licensedFeatures: features,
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
  // 給与明細を使う会社だけ、公開された法令値ファイルを（古ければ）取りに行く。失敗しても止めない（ADR 0042）
  if (result.context.settings.payslip_enabled) await ensurePayrollRules()
  return result.context
}

/** 特定の操作権限を要求する。 */
export function requireCapability(context: AuthContext, capability: Capability): void {
  if (!can(context.access, capability)) {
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
