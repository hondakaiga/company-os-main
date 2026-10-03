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
 * 【ここに表示条件も書く】
 *   どのロールに何を見せるかをこのファイルだけで決める。
 *   画面側に散らすと、権限を変えたときに出し分けの漏れが出る。
 *   ただし表示を隠すのは親切のためであり、実際の遮断は各ページと RLS が行う。
 */

import { can, canViewAll, type Capability, type MemberRole } from '@/modules/auth/domain/roles'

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

interface LinkDefinition {
  href: string
  label: string
  /** この操作ができる人にだけ見せる。 */
  capability?: Capability
  /** 組織全体を見られる人にだけ見せる（viewer / admin / owner）。 */
  viewAllOnly?: true
}

interface SectionDefinition {
  key: string
  label: string
  href: string
  links: LinkDefinition[]
}

const SECTIONS: SectionDefinition[] = [
  {
    key: 'home',
    label: 'ホーム',
    href: '/',
    links: [],
  },
  {
    key: 'expenses',
    label: '経費',
    href: '/expenses',
    links: [
      { href: '/expenses', label: '一覧' },
      // 承認は独立したタブにせず、承認する対象（経費）の中に置く
      { href: '/approvals', label: '承認待ち', capability: 'expense.approve' },
      // 会社全体の金額を並べる画面なので、全件を見られる人だけ
      { href: '/expenses/monthly', label: '月次集計', viewAllOnly: true },
    ],
  },
  {
    key: 'invoices',
    label: '請求書',
    href: '/invoices',
    links: [
      { href: '/invoices', label: '発行' },
      { href: '/received-invoices', label: '受領' },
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
      { href: '/settings/partners', label: '取引先', capability: 'master.manage' },
      // 呼び名は会社設定で「勘定科目」にも「用途」にもなるため、
      // メニューはどちらにも通じる「経費の分類」にしている
      { href: '/settings/categories', label: '経費の分類', capability: 'master.manage' },
      { href: '/settings/bank-accounts', label: '振込先', capability: 'master.manage' },
      { href: '/settings/members', label: 'メンバー', capability: 'organization.manage' },
      { href: '/settings/integrations', label: '外部連携', capability: 'organization.manage' },
    ],
  },
]

function visible(link: LinkDefinition, role: MemberRole): boolean {
  if (link.viewAllOnly === true && !canViewAll(role)) return false
  if (link.capability !== undefined && !can(role, link.capability)) return false
  return true
}

/**
 * そのロールに見せるメニューを組み立てる。
 *
 * サブメニューが 1 つも残らないタブは、そのタブごと出さない
 * （押しても「権限がありません」に飛ぶだけのタブを残さないため）。
 * ホームだけはサブメニューを持たないので、常に出す。
 */
export function buildMenu(role: MemberRole): MenuSection[] {
  return SECTIONS.map((section) => ({
    key: section.key,
    label: section.label,
    href: section.href,
    links: section.links.filter((link) => visible(link, role)),
  })).filter((section) => section.key === 'home' || section.links.length > 0)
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
