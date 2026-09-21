/**
 * ロールと権限の判定（純粋関数）。
 *
 * 【DB の RLS と同じ規則をここにも書く理由】
 *   RLS だけに頼ると、アプリのバグで RLS を迂回する経路ができたときに無防備になる。
 *   アプリ層だけに頼ると SQL の直叩きで抜ける。両方に置く。
 *
 *   このファイルの規則は supabase/migrations/002_organizations.sql の
 *   app.role_rank() / app.can_view_all() と一致させること。
 */

export const MEMBER_ROLES = ['viewer', 'member', 'admin', 'owner'] as const
export type MemberRole = (typeof MEMBER_ROLES)[number]

/** ロールの強さ。DB の app.role_rank() と一致させる。 */
const ROLE_RANK: Record<MemberRole, number> = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4,
}

export function roleRank(role: MemberRole): number {
  return ROLE_RANK[role]
}

export function isMemberRole(value: unknown): value is MemberRole {
  return typeof value === 'string' && (MEMBER_ROLES as readonly string[]).includes(value)
}

/** role が minRole 以上か。 */
export function hasRole(role: MemberRole, minRole: MemberRole): boolean {
  return roleRank(role) >= roleRank(minRole)
}

/**
 * 組織の全データを閲覧できるか。
 *
 * viewer は「閲覧のみ」ロールなので全件を見られる。
 * member は「申請者」ロールなので自分の分だけ。
 * 階層の数値では viewer < member だが、閲覧範囲は逆転する（要件 4-3）。
 */
export function canViewAll(role: MemberRole): boolean {
  return role === 'viewer' || role === 'admin' || role === 'owner'
}

/**
 * 操作の種類。DB のポリシーと画面の出し分けの両方で使う。
 */
export type Capability =
  | 'expense.create'
  | 'expense.approve'
  | 'settlement.execute'
  | 'invoice.create'
  | 'invoice.send'
  | 'received_invoice.create'
  | 'received_invoice.manage'
  | 'master.manage'
  | 'organization.manage'
  | 'audit.view'

/** 各操作に必要な最低ロール（要件 4-3 の表）。 */
const REQUIRED_ROLE: Record<Capability, MemberRole> = {
  'expense.create': 'member',
  'expense.approve': 'admin',
  // 精算の実行と請求書の送信は admin 以上に限定する（要件 4-3 の「重要」）
  'settlement.execute': 'admin',
  'invoice.create': 'member',
  'invoice.send': 'admin',
  // 受領請求書: 登録は member、確認・支払の記録は admin 以上（009 / 015 の RLS と一致）
  'received_invoice.create': 'member',
  'received_invoice.manage': 'admin',
  'master.manage': 'admin',
  'organization.manage': 'owner',
  'audit.view': 'admin',
}

export function can(role: MemberRole, capability: Capability): boolean {
  return hasRole(role, REQUIRED_ROLE[capability])
}

export function requiredRoleFor(capability: Capability): MemberRole {
  return REQUIRED_ROLE[capability]
}

/**
 * 自分が申請した経費を自分で承認できるか。
 *
 * 既定は禁止。owner が 1 人しかいない組織のために、
 * 会社設定 allow_self_approval で許可できる。
 */
export function canApproveOwn(allowSelfApproval: boolean): boolean {
  return allowSelfApproval
}
