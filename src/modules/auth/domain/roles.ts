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
 * その間の権限は、各社のオーナーが「役職」で作る（どの会社でも使える標準の機能。046・ADR 0032）。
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
 * DB の app.capabilities_all() と一致させること（043・047・ADR 0030 / 0032）。
 *
 * 2026-11-09 に 17 → 28 に分けた（利用者の指示「役職は鍵にはしません。基本に組み込み各自編集にします」
 * 「なので操作を細かく分ける必要があると思います」）。各社が役職を自分で作るため、
 * 性格の違う操作（取引先と振込先、給与明細と年末調整 など）を別々に付けられるようにした。
 */
export const CAPABILITIES = [
  // 経費
  'expense.create',
  'expense.view_all',
  'expense.approve',
  'expense.proxy',
  'settlement.execute',
  // 請求書
  'invoice.create',
  'invoice.view_all',
  'invoice.send',
  'invoice.payment',
  'received_invoice.create',
  'received_invoice.manage',
  // 実績
  'performance.create',
  'performance.view_all',
  'performance.proxy',
  'performance.submission',
  'performance.shift',
  // 希望休に対応する（承認・却下。2026-12-04 Vertex から移した。050・ADR 0037）
  'performance.leave',
  // 店舗の実績を見る・直す（2026-12-08。053・ADR 0041）
  'performance.store_view',
  'performance.store_edit',
  // 給与
  'payslip.view_all',
  'payslip.manage',
  'payroll.profile',
  'payroll.year_end',
  // マスタ
  'master.partners',
  'master.expense',
  'master.bank',
  'master.performance',
  // その他
  'audit.view',
  'line.manage',
  'report.export',
  'email.view',
  // オーナーだけ
  'organization.manage',
] as const
export type Capability = (typeof CAPABILITIES)[number]

export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && (CAPABILITIES as readonly string[]).includes(value)
}

/** 画面に出す名前（役職の画面のチェックの文言） */
export const CAPABILITY_LABELS: Record<Capability, string> = {
  'expense.create': '経費を申請する（自分の分。交通費を含む）',
  'expense.view_all': '経費・精算の全員分を見る',
  'expense.approve': '経費を承認・差し戻す・却下する',
  'expense.proxy': 'ほかの人の経費・交通費を代わりに入れる',
  'settlement.execute': '精算する',
  'invoice.create': '請求書を作る',
  'invoice.view_all': '請求書の全員分・未入金を見る',
  'invoice.send': '請求書を承認・送信・予約・破棄する',
  'invoice.payment': '入金を記録する・取り消す',
  'received_invoice.create': '受け取った請求書を登録する',
  'received_invoice.manage': '受け取った請求書を確認・支払済にする',
  'performance.create': '実績を登録する（自分の分）',
  'performance.view_all': '実績の全員分・提出状況・提出履歴を見る',
  'performance.proxy': '実績を代わりに登録する・過去の分を直す・消す',
  'performance.submission': '提出設定・全員の出勤予定・対象外の日を決める',
  'performance.shift': 'シフト表を取り込む（全員の出勤予定をまとめて入れる）',
  'performance.leave': '希望休に対応する（承認・却下）',
  'performance.store_view': '店舗の実績を見る',
  'performance.store_edit': '店舗の実績を直す（入力済みの日・過去の日）',
  'payslip.view_all': '給与明細の全員分を見る',
  'payslip.manage': '給与明細を作る・送る・訂正・破棄する',
  'payroll.profile': '人ごとの給与設定（生年月日・住民税・振込先）を見る・直す',
  'payroll.year_end': '年末調整・源泉徴収票の交付',
  'master.partners': '取引先・支払条件を直す',
  'master.expense': '経費の分類・部門を直す',
  'master.bank': '会社の振込先（口座）を直す',
  'master.performance': '実績のマスタ（事業・キャリア・現場・週の区切り）を直す',
  'audit.view': '監査ログを見る',
  'line.manage': 'LINE 連携の状況を見る・解除する',
  'report.export': '月次集計・CSV を出す',
  'email.view': 'メール送信の記録を見る',
  'organization.manage': '会社設定・メンバー・役職・外部連携（オーナーだけ）',
}

/**
 * できることごとの、具体的にできる操作と見られる画面（2026-11-30 利用者の指示
 * 「具体的なアクション内容や閲覧内容などあるとわかりやすいかも」）。
 * 役職の画面の「それぞれのできること」と、管理者用の説明書 2-3 の表に同じ言葉で出す。
 */
export const CAPABILITY_DETAILS: Record<Capability, string> = {
  'expense.create': '経費 →「一覧」の「経費を申請」と「交通費」で、自分の経費・交通費を出す。自分の申請と精算の状況を見る',
  'expense.view_all': '経費 →「一覧」で全員分の申請と、まだ精算していない金額を見る（見るだけ）',
  'expense.approve': '経費 →「承認待ち」で、経費を承認・差し戻し・却下する（自分の申請は、会社設定で許可したときだけ）',
  'expense.proxy': 'ほかの人の経費・交通費を、本人の代わりに入れる',
  'settlement.execute': '「精算」で、承認済みの経費を人ごとにまとめて精算済みにする',
  'invoice.create': '請求書 →「発行」で請求書を作る・下書きを直す（見えるのは自分が作った請求書だけ）',
  'invoice.view_all': '請求書 →「発行」「未入金」で、全員が作った請求書と未入金の一覧を見る（見るだけ）',
  'invoice.send': '請求書を承認して取引先にメールで送る・送信を予約する・破棄する',
  'invoice.payment': '請求書 →「未入金」で、入金があった請求書に入金を記録する・取り消す',
  'received_invoice.create': '（使っていない機能）',
  'received_invoice.manage': '（使っていない機能）',
  'performance.create': '実績 →「自分の実績」で毎日の実績を登録し、「カレンダー」で自分の出勤予定を入れる',
  'performance.view_all': '実績 →「全体」「提出履歴」「内訳」「週次」で、全員分の実績と提出状況を見る（見るだけ）',
  'performance.proxy': '本人の代わりに実績を登録する。過去の実績を直す・消す',
  'performance.submission': '実績 →「提出設定」で誰がいつ提出するかを決め、全員のカレンダーと日ごとの対象外を入れる',
  'performance.shift': 'スプレッドシートのシフト表を貼って（または登録したスプレッドシートから読んで）、全員の出勤予定を 1 か月分まとめて入れる',
  'performance.leave': '実績 →「希望休」で、社員の希望休を承認・却下する（シフト表と連携していれば、承認した日を書き込む）',
  'performance.store_view': '店舗の実績の数字（入力欄に入っている数字・「全体」の店舗別）を見る',
  'performance.store_edit': '店舗の実績の入力済みの日を直す・過去の日を入れる（見るも一緒に付く）',
  'payslip.view_all': '全員の給与明細を見る（作る・送るは「給与明細を作る」）',
  'payslip.manage': '給与明細を作る・本人に送る・訂正する・破棄する',
  'payroll.profile': '給与 →「人」で、生年月日・住民税・振込先などの給与設定を見る・直す',
  'payroll.year_end': '年末調整の申告を受け付け、源泉徴収票を交付する',
  'master.partners': '取引先（請求先・支払先）と支払条件を登録する・直す',
  'master.expense': '経費の分類（勘定科目）と部門を登録する・直す',
  'master.bank': '請求書に載せる会社の振込先口座を登録する・直す',
  'master.performance': '実績の事業・キャリア・現場・週の区切りを登録する・直す',
  'audit.view': '誰がいつ何を変えたかの記録（監査ログ）を見る',
  'line.manage': '全員の LINE 連携の状況と今月の通数を見る。連携を解除する',
  'report.export': '経費の月次集計を見る・CSV を出す（経費の全員分を見るも要る）',
  'email.view': '送ったメール（請求書など）の記録と、届いたかどうかを見る',
  'organization.manage': '会社設定・メンバー・役職・外部連携（オーナーだけ）',
}

/**
 * 外した機能の項目（役職の画面に出さず、付けられない）。
 * 受け取った請求書（受領）は 2026-11-13 に外した（利用者の指示「請求書の受信だけ全機能なしに。
 * 責任が負えないため」。ADR 0034）。DB の一覧（app.capabilities_all）と既定はそのまま残す
 * （取り込み済みの行を電子帳簿保存法で 7 年残すため。表・RLS も消さない）。
 */
export const RETIRED_CAPABILITIES: readonly Capability[] = ['received_invoice.create', 'received_invoice.manage']

/** 役職に付けられるもの（会社設定・メンバー・役職はオーナーだけ。DB の app.capabilities_for_roles()） */
export const ROLE_ASSIGNABLE_CAPABILITIES: readonly Capability[] = CAPABILITIES.filter(
  (capability) => capability !== 'organization.manage' && !RETIRED_CAPABILITIES.includes(capability),
)

/** 役職の画面での分け方 */
export const CAPABILITY_GROUPS: readonly { label: string; capabilities: readonly Capability[] }[] = [
  { label: '経費', capabilities: ['expense.create', 'expense.view_all', 'expense.approve', 'expense.proxy', 'settlement.execute'] },
  {
    label: '請求書',
    capabilities: ['invoice.create', 'invoice.view_all', 'invoice.send', 'invoice.payment'],
  },
  { label: '実績', capabilities: ['performance.create', 'performance.view_all', 'performance.proxy', 'performance.submission', 'performance.shift', 'performance.leave', 'performance.store_view', 'performance.store_edit'] },
  { label: '給与', capabilities: ['payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end'] },
  { label: 'マスタ', capabilities: ['master.partners', 'master.expense', 'master.bank', 'master.performance'] },
  { label: 'その他', capabilities: ['audit.view', 'line.manage', 'report.export', 'email.view'] },
]

/** 「全員分を見る」と、それと同じ人が使える集計・CSV（viewer・admin・owner。要件 4-3） */
const VIEW_ALL_LIKE: readonly Capability[] = ['expense.view_all', 'invoice.view_all', 'performance.view_all', 'report.export']

/**
 * 役職の無い人の既定（DB の app.capability_default() と一致させる）。
 * 分ける前（043〜045）のロールの判定と同じ結果になる（分けた項目は、元の項目と同じロール）。
 */
const REQUIRED_ROLE: Record<Exclude<Capability, (typeof VIEW_ALL_LIKE)[number]>, MemberRole> = {
  'expense.create': 'member',
  'expense.approve': 'admin',
  'expense.proxy': 'admin',
  // 精算の実行と請求書の送信は admin 以上に限定する（要件 4-3 の「重要」）
  'settlement.execute': 'admin',
  // 請求書を作る・受け取った請求書を登録するは admin 以上（2026-11-12 利用者の指示
  // 「請求書は、オーナー以外には見えないようにしたい」。048）。標準のメンバーは経費と実績だけ。
  // 請求書を任せる人には役職で付ける
  'invoice.create': 'admin',
  'invoice.send': 'admin',
  'invoice.payment': 'admin',
  // 受領請求書: 登録・確認・支払の記録は admin 以上（048。以前は登録だけ member）
  'received_invoice.create': 'admin',
  'received_invoice.manage': 'admin',
  'master.partners': 'admin',
  'master.expense': 'admin',
  'master.bank': 'admin',
  'master.performance': 'admin',
  'organization.manage': 'owner',
  'audit.view': 'admin',
  'email.view': 'admin',
  // 実績: 登録と自分の分の修正は member、代理入力・過去日の修正・提出設定は admin 以上
  'performance.create': 'member',
  'performance.proxy': 'admin',
  'performance.submission': 'admin',
  'performance.shift': 'admin',
  'performance.leave': 'admin',
  'performance.store_view': 'admin',
  'performance.store_edit': 'admin',
  // 給与は owner だけ（2026-11-08 利用者の指示「給与明細の閲覧はオーナーのみ」。045）。
  // 本人は自分の分だけ見られる（RLS。025 / 027）。役職で担当を付けることはできる。
  // 給与は個人の収入そのものなので、「全員分を見る」（viewer を含む）は使わない。
  'payslip.view_all': 'owner',
  'payslip.manage': 'owner',
  'payroll.profile': 'owner',
  'payroll.year_end': 'owner',
  'line.manage': 'admin',
}

function capabilityDefault(role: MemberRole, capability: Capability): boolean {
  // 「全員分を見る」・集計は viewer・admin・owner（閲覧の範囲は階層と逆転する。要件 4-3）
  if (VIEW_ALL_LIKE.includes(capability)) return canViewAll(role)
  return hasRole(role, REQUIRED_ROLE[capability as keyof typeof REQUIRED_ROLE])
}

/**
 * 役職のできることから引き継ぐもの（DB の app.role_grants() と一致させる）。
 * 操作に要る「見る」「作る」は操作から引き継ぐ（見られない画面で承認する、が起きないように。
 * また DB の関数は、代理入力・ほかの人の交通費・送信の前に「作る」を確かめるため）。
 */
const IMPLIED_BY: Partial<Record<Capability, readonly Capability[]>> = {
  'expense.view_all': ['expense.approve', 'expense.proxy', 'settlement.execute'],
  'expense.create': ['expense.approve', 'expense.proxy'],
  'invoice.view_all': ['invoice.send', 'invoice.payment'],
  'invoice.create': ['invoice.send'],
  'email.view': ['invoice.send'],
  'performance.view_all': ['performance.proxy', 'performance.submission'],
  'performance.create': ['performance.proxy', 'performance.submission'],
  // 全員の出勤予定を 1 人ずつ入れられる人は、シフト表からまとめて入れることもできる（049・利用者の回答 2026-11-30）
  'performance.shift': ['performance.submission'],
  // 店舗の実績を直す人は、直す前の数字が見えないと直せない（053）
  'performance.store_view': ['performance.store_edit'],
  // 給与明細を作る・年末調整をする人は、全員分の明細と人ごとの給与設定を見られないと計算できない
  'payslip.view_all': ['payslip.manage', 'payroll.year_end'],
  'payroll.profile': ['payslip.manage', 'payroll.year_end'],
}

export function roleGrants(capabilities: readonly Capability[], capability: Capability): boolean {
  if (capabilities.includes(capability)) return true
  return (IMPLIED_BY[capability] ?? []).some((source) => capabilities.includes(source))
}

/** 役職の画面で「付けると一緒に付くもの」を出すため（例: 承認 → 経費の全員分を見る） */
export function impliedCapabilities(capabilities: readonly Capability[]): Capability[] {
  return CAPABILITIES.filter((capability) => !capabilities.includes(capability) && roleGrants(capabilities, capability))
}

/**
 * 古い（分ける前の）項目を、今の項目に付け替える（DB の 047 と同じ対応）。
 * DB に古い名前が残っていた場合でも、同じことができるように読むため。
 */
export const LEGACY_CAPABILITY_MAP: Readonly<Record<string, readonly Capability[]>> = {
  'performance.manage': ['performance.proxy', 'performance.submission'],
  'master.manage': ['master.partners', 'master.expense', 'master.bank', 'master.performance'],
}

/**
 * DB から読んだ役職のできることを、今の項目にそろえる（知らない名前は捨て、古い名前は付け替える）。
 * 047 を流す前の DB・流した後の DB のどちらでも、同じ結果になるようにするため。
 */
export function normalizeCapabilities(raw: readonly string[]): Capability[] {
  const out = new Set<Capability>()
  for (const value of raw) {
    if (isCapability(value)) out.add(value)
    for (const mapped of LEGACY_CAPABILITY_MAP[value] ?? []) out.add(mapped)
  }
  return CAPABILITIES.filter((capability) => out.has(capability))
}

/** 会社ごとの役職（有効な役職を付けた人だけ。046 で鍵の条件を外した） */
export interface CustomRoleAccess {
  id: string
  name: string
  /** 配列にしているのは、画面（クライアント）へそのまま渡せるようにするため */
  capabilities: readonly Capability[]
}

/**
 * その人の権限。判定は can() に渡す。
 * customRole は「役職を付けていて、その役職が有効なとき」に入れる（無ければロールで決まる。DB の app.has_capability() と同じ）。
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
  if (VIEW_ALL_LIKE.includes(capability)) return 'viewer'
  return REQUIRED_ROLE[capability as keyof typeof REQUIRED_ROLE]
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
