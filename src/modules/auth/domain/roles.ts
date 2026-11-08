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

/** 画面に出すロールの名前（ヘッダー・メンバー一覧・権限がない画面で同じ言葉を使う） */
export const ROLE_LABELS: Record<MemberRole, string> = {
  owner: 'オーナー',
  admin: '管理者',
  member: 'メンバー',
  viewer: '閲覧のみ',
}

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

/**
 * 画面で選べる標準のロール（2026-11-08 利用者の指示
 * 「標準のメンバーロールをメンバーとオーナーのみにしてください。そこから各社でカスタマイズをお願いする方がいい」）。
 *
 * 管理者（admin）・閲覧のみ（viewer）は DB の値として残す（古い行・検証データ・2 社目の検証のため）が、
 * 画面・API からは付けられない（DB のトリガ app.guard_standard_roles。045・ADR 0031）。
 * その間の権限が欲しい会社は、有料オプションの「役職」で作る（ADR 0030）。
 */
export const STANDARD_ROLES = ['member', 'owner'] as const satisfies readonly MemberRole[]
export type StandardRole = (typeof STANDARD_ROLES)[number]

export function isStandardRole(value: unknown): value is StandardRole {
  return typeof value === 'string' && (STANDARD_ROLES as readonly string[]).includes(value)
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
 *
 * 役職の無い人の既定。画面・処理では can(access, 'expense.view_all') などを使う（役職を考えるため。ADR 0030）。
 */
export function canViewAll(role: MemberRole): boolean {
  return role === 'viewer' || role === 'admin' || role === 'owner'
}

/**
 * 操作の種類（できること）。DB のポリシーと画面の出し分けの両方で使う。
 * DB の app.capabilities_all() と一致させること（043・ADR 0030）。
 */
export const CAPABILITIES = [
  'expense.create',
  'expense.view_all',
  'expense.approve',
  'settlement.execute',
  'invoice.create',
  'invoice.view_all',
  'invoice.send',
  'received_invoice.create',
  'received_invoice.manage',
  'performance.create',
  'performance.view_all',
  'performance.manage',
  'payslip.manage',
  'master.manage',
  'line.manage',
  'audit.view',
  'organization.manage',
] as const
export type Capability = (typeof CAPABILITIES)[number]

export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && (CAPABILITIES as readonly string[]).includes(value)
}

/** 画面に出す名前（役職の画面のチェックの文言） */
export const CAPABILITY_LABELS: Record<Capability, string> = {
  'expense.create': '経費を申請する（交通費を含む）',
  'expense.view_all': '経費・精算の全員分を見る',
  'expense.approve': '経費を承認・差し戻す（ほかの人の交通費を入れる）',
  'settlement.execute': '精算する',
  'invoice.create': '請求書を作る',
  'invoice.view_all': '未入金の一覧を見る',
  'invoice.send': '請求書を承認・送信する、入金を記録する',
  'received_invoice.create': '受け取った請求書を登録する',
  'received_invoice.manage': '受け取った請求書を確認・支払済にする',
  'performance.create': '実績を登録する',
  'performance.view_all': '実績の全員分・提出状況を見る',
  'performance.manage': '実績の代理入力・過去の修正・提出設定',
  'payslip.manage': '給与明細を作る・送る（全員分を見る）',
  'master.manage': 'マスタ（取引先・経費の分類・振込先・実績のマスタ）を直す',
  'line.manage': 'LINE 連携の状況を見る・解除する',
  'audit.view': '監査ログを見る',
  'organization.manage': '会社設定・メンバー・役職（オーナーだけ）',
}

/** 役職に付けられるもの（会社設定・メンバー・役職はオーナーだけ。DB の app.capabilities_for_roles()） */
export const ROLE_ASSIGNABLE_CAPABILITIES: readonly Capability[] = CAPABILITIES.filter(
  (capability) => capability !== 'organization.manage',
)

/** 役職の画面での分け方 */
export const CAPABILITY_GROUPS: readonly { label: string; capabilities: readonly Capability[] }[] = [
  { label: '経費', capabilities: ['expense.create', 'expense.view_all', 'expense.approve', 'settlement.execute'] },
  { label: '請求書', capabilities: ['invoice.create', 'invoice.view_all', 'invoice.send', 'received_invoice.create', 'received_invoice.manage'] },
  { label: '実績', capabilities: ['performance.create', 'performance.view_all', 'performance.manage'] },
  { label: '給与', capabilities: ['payslip.manage'] },
  { label: '管理', capabilities: ['master.manage', 'line.manage', 'audit.view'] },
]

/**
 * 役職の無い人の既定（DB の app.capability_default() と一致させる）。
 * これまでのロールの判定（要件 4-3 の表と canViewAll）と同じ結果になる。
 */
const REQUIRED_ROLE: Record<Exclude<Capability, `${string}.view_all`>, MemberRole> = {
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
  // 実績: 登録と自分の分の修正は member、代理入力・過去日の修正・提出設定は admin 以上
  // （018 の app.save_performance_day() / app.set_submission_setting() と一致）
  'performance.create': 'member',
  'performance.manage': 'admin',
  // 給与明細の作成・送信・破棄・全員分を見るのは owner だけ（2026-11-08 利用者の指示「給与明細の閲覧はオーナーのみ」。045）。
  // 本人は自分の分だけ見られる（RLS。025 / 027）。役職（有料オプション）で担当を付けることはできる。
  // 給与は個人の収入そのものなので、「全員分を見る」（viewer を含む）は使わない。
  'payslip.manage': 'owner',
  'line.manage': 'admin',
}

function capabilityDefault(role: MemberRole, capability: Capability): boolean {
  // 「全員分を見る」は viewer・admin・owner（閲覧の範囲は階層と逆転する。要件 4-3）
  if (capability === 'expense.view_all' || capability === 'invoice.view_all' || capability === 'performance.view_all') {
    return canViewAll(role)
  }
  return hasRole(role, REQUIRED_ROLE[capability])
}

/**
 * 役職のできることに含まれるか（DB の app.role_grants() と一致させる）。
 * 操作に要る「見る」「作る」は操作から引き継ぐ（承認・精算できる人は経費の全員分を、
 * 代理入力できる人は実績の全員分を、送信できる人は未入金の一覧を見られないと操作できないため。
 * 承認・代理入力・送信の関数は、先に「作る」を確かめるため）。
 */
export function roleGrants(capabilities: readonly Capability[], capability: Capability): boolean {
  if (capabilities.includes(capability)) return true
  if (capability === 'expense.view_all') return capabilities.includes('expense.approve') || capabilities.includes('settlement.execute')
  if (capability === 'performance.view_all') return capabilities.includes('performance.manage')
  if (capability === 'invoice.view_all') return capabilities.includes('invoice.send')
  // 承認・代理入力・送信できる人は、その分野の「作る」もできる（DB の関数が先に「作る」を確かめるため）
  if (capability === 'expense.create') return capabilities.includes('expense.approve')
  if (capability === 'performance.create') return capabilities.includes('performance.manage')
  if (capability === 'invoice.create') return capabilities.includes('invoice.send')
  return false
}

/** 会社ごとの役職（鍵 custom_roles のある会社で、有効な役職を付けた人だけ） */
export interface CustomRoleAccess {
  id: string
  name: string
  /** 配列にしているのは、画面（クライアント）へそのまま渡せるようにするため */
  capabilities: readonly Capability[]
}

/**
 * その人の権限。判定は can() に渡す。
 * customRole は「鍵があり、役職が有効なとき」だけ入れる（無ければロールで決まる。DB の app.has_capability() と同じ）。
 */
export interface Access {
  role: MemberRole
  customRole: CustomRoleAccess | null
}

export function accessOf(role: MemberRole, customRole: CustomRoleAccess | null = null): Access {
  // 役職を付けられるのは member だけ（DB の check と同じ）。owner は常に何でもできる
  return { role, customRole: role === 'member' ? customRole : null }
}

/** 画面に出す権限の名前（役職があれば役職の名前） */
export function accessLabel(access: Access): string {
  return access.customRole?.name ?? ROLE_LABELS[access.role]
}

/**
 * その操作をしてよいか（DB の app.has_capability() と同じ規則）。
 * ロールだけを渡したときは役職の無い人として判定する（テストと、役職を持たない画面のため）。
 */
export function can(subject: MemberRole | Access, capability: Capability): boolean {
  const access = typeof subject === 'string' ? accessOf(subject) : subject
  if (access.role === 'owner') return true
  if (access.customRole !== null) return roleGrants(access.customRole.capabilities, capability)
  return capabilityDefault(access.role, capability)
}

/**
 * 役職の無い人で、その操作に要る最低のロール。
 * 「全員分を見る」は階層と逆転する（viewer は見られて member は見られない）ため 'viewer' を返す。判定は can() で行う。
 */
export function requiredRoleFor(capability: Capability): MemberRole {
  if (capability === 'expense.view_all' || capability === 'invoice.view_all' || capability === 'performance.view_all') {
    return 'viewer'
  }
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
