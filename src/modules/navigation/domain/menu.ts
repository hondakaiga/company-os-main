/**
 * 画面のメニュー構成（純粋関数）。
 *
 * 【なぜ 1 か所にまとめるか】
 *   以前は上部に 13 個のリンクが横一列に並んでいた。
 *   毎日使うもの（経費・請求書）と、導入時に一度触るだけのもの
 *   （勘定科目・振込先・外部連携）が同じ大きさで並び、
 *   どこを見ればよいか分からない状態だった。
 *
 *   上部は 5 つに絞り、それぞれの中にサブメニューを置く。
 *   「承認」は独立したタブにせず、承認する対象の業務の中に入れる。
 *   経費の承認は経費の中、請求書の承認は請求書の中にある方が、
 *   「何を承認するのか」が分かりやすい。
 *
 * 【「5 つまで」の例外】
 *   実績管理は毎日使う主要機能なので 6 つ目のタブにしている。
 *   ルールの意図は「毎日使うものと、導入時に一度触るだけのものを
 *   同じ大きさで並べない」ことであり、毎日使う機能を独立させることは
 *   その意図に反しない。
 *   加えて実績管理は業種特化機能のため、会社設定で無効な会社では
 *   このタブは出ず、上部メニューは 5 つに戻る。
 *
 * 【ここに表示条件も書く】
 *   どのロールに何を見せるかをこのファイルだけで決める。
 *   画面側に散らすと、権限を変えたときに出し分けの漏れが出る。
 *   ただし表示を隠すのは親切のためであり、実際の遮断は各ページと RLS が行う。
 */

import { can, type Access, type Capability, type MemberRole } from '@/modules/auth/domain/roles'

export interface MenuLink {
  href: string
  label: string
}

export interface MenuSection {
  key: string
  label: string
  /** タブを押したときに開く画面。 */
  href: string
  /** 中のサブメニュー。1 つ以下ならサブメニューは出さない。 */
  links: MenuLink[]
}

export interface LinkDefinition {
  href: string
  label: string
  /** この操作ができる人にだけ見せる。配列なら、すべてできる人だけ（例: 月次集計 = 経費の全員分を見る ＋ 集計・CSV を出す） */
  capability?: Capability | readonly Capability[]
  /** このうち 1 つでもできる人に見せる（例: 請求書の一覧 = 作る人（自分の分）か、全員分を見る人） */
  anyCapability?: readonly Capability[]
  /**
   * タブの中で見えるのがこのリンクだけのとき、タブの名前をこれにする。
   * 例: 請求書を扱わないメンバーには「請求書」タブの中に給与明細だけが残る。
   *     そのままでは「請求書」を押すと給与明細が開き、何のタブか分からない
   */
  soloSectionLabel?: string
  /** 会社設定で無効なら出さない（設定タブの中のリンクに使う）。複数なら、すべて有効なときだけ出す */
  featureFlag?: FeatureFlag | readonly FeatureFlag[]
  /**
   * この印が立っていたら出さない。既定で使える機能を、会社設定で止めたときに使う
   * （featureFlag は「未指定は無効」なので、既定で有効な機能には使えない）
   */
  hiddenBy?: FeatureFlag
}

interface SectionDefinition {
  key: string
  label: string
  href: string
  /**
   * 会社設定で無効になっていたら、タブごと出さない。
   *
   * 【なぜロールとは別の軸が必要か】
   *   業種特化の機能（実績管理など）は、使わない導入先がある。
   *   「権限はあるが、この会社では使わない」をロールで表すことはできない。
   */
  featureFlag?: FeatureFlag
  links: LinkDefinition[]
}

/**
 * 機能ごとの有効・無効。会社設定（organization_settings）から渡す。
 *
 * 画面側は `context.settings.performance_enabled` のように取り出して渡す。
 * ここで settings 全体を受け取らないのは、ドメイン層が
 * 会社設定の型に依存しないようにするため。
 */
export type FeatureFlag =
  | 'performance'
  | 'payslip'
  | 'line'
  /** 実績の月ごとの集計（内訳）・週ごとの集計（週次）を使うか（ADR 0029） */
  | 'performanceMonthly'
  | 'performanceWeekly'
  /** 希望休の申請を使う（050・ADR 0037。導入先A社 の 049・ADR 0035） */
  | 'performanceLeave'
  /** 会社設定で請求書を止めている（invoice_enabled = false。2026-11-12） */
  | 'invoicesOff'
  /** 取引先のマスタを使わない（請求書を止めていて、実績のクライアントも使わない） */
  | 'partnersOff'

export type FeatureFlags = Partial<Record<FeatureFlag, boolean>>

const SECTIONS: SectionDefinition[] = [
  {
    key: 'home',
    label: 'ホーム',
    href: '/',
    links: [],
  },
  // 実績は毎日使う主要機能なので、設定の中には入れず独立したタブにする。
  // ただし携帯販売代理店向けの業種特化機能であり、使わない会社がある。
  // 会社設定で無効なら、このタブは出ない（上部メニューは 5 つに戻る）。
  {
    key: 'performance',
    label: '実績',
    href: '/performance',
    featureFlag: 'performance',
    links: [
      { href: '/performance', label: '自分の実績' },
      // 出勤予定は本人も入れる（シフト制の会社では提出対象そのものになる）。
      // 実績を登録しない閲覧者には予定も無いので、member 以上に出す。
      { href: '/performance/schedule', label: 'カレンダー', capability: 'performance.create' },
      // 希望休の一覧（未対応・対応済み）。「希望休に対応する」役職の人とオーナーだけ（2026-11-16。050・ADR 0037）
      { href: '/performance/leave', label: '希望休', capability: 'performance.leave', featureFlag: 'performanceLeave' },
      // 全体サマリーと提出状況。組織全体を見られる人だけ
      { href: '/performance/summary', label: '全体', capability: 'performance.view_all' },
      // 過去の提出の見える化（2026-11-07）。日ごとの提出・未提出・遅れを社員ごとのカレンダーで見る
      { href: '/performance/submissions', label: '提出履歴', capability: 'performance.view_all' },
      // 月ごとの集計。会社設定で月次を使わない会社には出さない（ADR 0029）
      { href: '/performance/carriers', label: '内訳', capability: 'performance.view_all', featureFlag: 'performanceMonthly' },
      // 週次の集計（029）。キャリアごと・会社ごと・現場ごとのタブ。週次を使わない会社には出さない（ADR 0029）
      { href: '/performance/weekly', label: '週次', capability: 'performance.view_all', featureFlag: 'performanceWeekly' },
      // 誰がどの曜日に提出するかを管理者が決める画面
      { href: '/performance/submission-settings', label: '提出設定', capability: 'performance.submission' },
    ],
  },
  {
    key: 'expenses',
    label: '経費',
    href: '/expenses',
    links: [
      { href: '/expenses', label: '一覧' },
      // 承認は独立したタブにせず、承認する対象（経費）の中に置く
      { href: '/approvals', label: '承認待ち', capability: 'expense.approve' },
      // 交通費は出勤日ごとに 1 行。入れ方だけが違い、行は通常の経費として扱う（024）
      { href: '/expenses/transport', label: '交通費', capability: 'expense.create' },
      // 会社全体の金額を並べる画面なので、全件を見られる人だけ
      { href: '/expenses/monthly', label: '月次集計', capability: ['expense.view_all', 'report.export'] },
    ],
  },
  {
    key: 'invoices',
    label: '請求書',
    href: '/invoices',
    links: [
      // 請求書は、作る人（自分が作った分）か、全員分を見る人だけ（2026-11-12 利用者の指示「請求書は、オーナー以外には見えないようにしたい」。048）
      { href: '/invoices', label: '発行', anyCapability: ['invoice.create', 'invoice.view_all'], hiddenBy: 'invoicesOff' },
      // 会社全体の回収状況を並べる画面なので、全件を見られる人だけ
      { href: '/invoices/unpaid', label: '未入金', capability: 'invoice.view_all', hiddenBy: 'invoicesOff' },
      // 受け取った請求書（受領）は外した（2026-11-13 利用者の指示「請求書の受信だけ全機能なしに。責任が負えないため」。ADR 0034）
      // 給与明細／支払明細書。会社設定で有効にした会社だけに出す（025）。本人は自分の分を見るので、権限で絞らない
      {
        href: '/payslips',
        label: '給与明細',
        featureFlag: 'payslip',
        soloSectionLabel: '給与明細',
      },
    ],
  },
  {
    key: 'settlements',
    label: '精算',
    href: '/settlements',
    links: [{ href: '/settlements', label: '精算', capability: 'settlement.execute' }],
  },
  {
    key: 'settings',
    label: '設定',
    href: '/settings',
    links: [
      { href: '/settings', label: '会社情報', capability: 'organization.manage' },
      // 請求書を止めた会社では出さない（実績のクライアントに取引先を使う会社は残す）
      { href: '/settings/partners', label: '取引先', capability: 'master.partners', hiddenBy: 'partnersOff' },
      // 呼び名は会社設定で「勘定科目」にも「用途」にもなるため、
      // メニューはどちらにも通じる「経費の分類」にしている
      { href: '/settings/categories', label: '経費の分類', capability: 'master.expense' },
      { href: '/settings/bank-accounts', label: '振込先', capability: 'master.bank' },
      // 実績のキャリアと現場。実績管理が有効な会社だけ出す
      {
        href: '/settings/performance',
        label: '実績のマスタ',
        capability: 'master.performance',
        featureFlag: 'performance',
      },
      // LINE 連携は本人が自分で行うため、権限で絞らない。
      // member だけの人にも設定タブがこの 1 つだけで出る（それでよい）。
      { href: '/settings/line', label: 'LINE 連携', featureFlag: 'line' },
      // 社内規定（054・ADR 0044）。全員が開ける（見られる規定だけが出る）。登録はオーナーだけ
      { href: '/settings/policies', label: '社内規定' },
      { href: '/settings/members', label: 'メンバー', capability: 'organization.manage' },
      // 役職（オーナーだけ。046 で鍵をやめ、どの会社でも使える。ADR 0032）
      { href: '/settings/roles', label: '役職', capability: 'organization.manage' },
      { href: '/settings/integrations', label: '外部連携', capability: 'organization.manage' },
    ],
  },
]

function enabled(flag: FeatureFlag | readonly FeatureFlag[] | undefined, flags: FeatureFlags): boolean {
  if (flag === undefined) return true
  // 未指定は無効として扱う。使う会社だけが会社設定で on にする。
  if (typeof flag !== 'string') return flag.every((item) => flags[item] === true)
  return flags[flag] === true
}

/** その人に見せてよい画面か（検索でも同じ規則を使う）。 */
export function isLinkVisible(link: LinkDefinition, access: MemberRole | Access, flags: FeatureFlags): boolean {
  if (!enabled(link.featureFlag, flags)) return false
  if (link.hiddenBy !== undefined && flags[link.hiddenBy] === true) return false
  if (link.capability !== undefined) {
    const required = typeof link.capability === 'string' ? [link.capability] : link.capability
    if (!required.every((capability) => can(access, capability))) return false
  }
  if (link.anyCapability !== undefined && !link.anyCapability.some((capability) => can(access, capability))) return false
  return true
}

/**
 * そのロールに見せるメニューを組み立てる。
 *
 * サブメニューが 1 つも残らないタブは、そのタブごと出さない
 * （押しても「権限がありません」に飛ぶだけのタブを残さないため）。
 * ホームだけはサブメニューを持たないので、常に出す。
 *
 * @param flags 会社設定による機能の有効・無効。省略すると業種特化の機能は出ない
 */
export function buildMenu(access: MemberRole | Access, flags: FeatureFlags = {}): MenuSection[] {
  return SECTIONS.filter((section) => enabled(section.featureFlag, flags))
    .map((section) => {
      const links = section.links.filter((link) => isLinkVisible(link, access, flags))
      const solo = links.length === 1 ? links[0]?.soloSectionLabel : undefined
      return {
        key: section.key,
        label: solo ?? section.label,
        // タブの行き先は、その人が開ける画面にする。
        // 例: 設定タブの既定は「会社情報」（オーナーだけ）なので、管理者・メンバーが押すと
        // 「権限がありません」に飛んでいた。その人に見えている最初の項目へ送る
        href:
          section.links.length === 0 || links.some((link) => link.href === section.href)
            ? section.href
            : (links[0]?.href ?? section.href),
        links,
      }
    })
    .filter((section) => section.key === 'home' || section.links.length > 0)
}

/**
 * メニューに出す「未対応の件数」（赤い点）。
 *   counts は 画面の行き先 → 件数（例: { '/performance/leave': 3 }）。
 *   タブには、その中に見えているリンクの件数の合計を出す。
 *   見えないリンク（権限が無い・機能が止まっている）の件数は数えない。
 */
export function badgeCount(links: readonly { href: string }[], counts: Record<string, number> | undefined): number {
  if (counts === undefined) return 0
  return links.reduce((total, link) => total + Math.max(0, counts[link.href] ?? 0), 0)
}

/**
 * いまいる画面が、どのリンクに当たるかの一致の長さ。
 *
 * '/' は完全一致のときだけ。そうしないと、すべての画面がホームに一致してしまう。
 */
function matchLength(href: string, pathname: string): number {
  if (href === '/') return pathname === '/' ? 1 : 0
  return pathname === href || pathname.startsWith(`${href}/`) ? href.length : 0
}

/**
 * いま開いているタブ。
 *
 * 一致したうちの最も長いものを選ぶ。
 * 例: /settings/partners は「設定」と「取引先」の両方に一致するが、長い方（取引先）を取り、
 * そのリンクを持つ「設定」タブが現在地になる。
 * 例: /approvals は「経費」タブの中のリンクなので、経費が現在地になる。
 */
export function activeSection(sections: readonly MenuSection[], pathname: string): MenuSection | null {
  let best: MenuSection | null = null
  let bestLength = 0

  for (const section of sections) {
    const length = Math.max(
      matchLength(section.href, pathname),
      ...section.links.map((link) => matchLength(link.href, pathname)),
    )
    if (length > bestLength) {
      best = section
      bestLength = length
    }
  }

  return best
}

/** タブの中で、いま開いているサブメニュー。 */
export function activeLink(section: MenuSection, pathname: string): string | null {
  let best: string | null = null
  let bestLength = 0

  for (const link of section.links) {
    const length = matchLength(link.href, pathname)
    if (length > bestLength) {
      best = link.href
      bestLength = length
    }
  }

  return best
}
