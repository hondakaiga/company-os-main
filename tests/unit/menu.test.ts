/**
 * メニュー構成の検査。
 *
 * メニューは「どこに何があるか」そのものなので、権限の出し分けを間違えると
 * 見えてはいけない画面への入口を作るか、必要な画面に辿り着けなくする。
 * 現在地の判定を間違えると、別のタブに下線が付いて迷子になる。
 * どちらも画面を開かないと気づけないため、ここで固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  activeLink,
  activeSection,
  badgeCount,
  buildMenu,
  type FeatureFlags,
} from '@/modules/navigation/domain/menu'

type Role = Parameters<typeof buildMenu>[0]

const keys = (role: Role, flags: FeatureFlags = {}) =>
  buildMenu(role, flags).map((section) => section.key)
const labels = (role: Role, key: string, flags: FeatureFlags = {}) =>
  buildMenu(role, flags).find((section) => section.key === key)?.links.map((link) => link.label) ?? []

/** 実績管理を有効にした会社。 */
// 集計の区切り（ADR 0029）は既定で月次・週次とも使う
const WITH_PERFORMANCE: FeatureFlags = { performance: true, performanceMonthly: true, performanceWeekly: true }

describe('上部メニュー', () => {
  it('owner は 5 つすべてが出る', () => {
    expect(keys('owner')).toEqual(['home', 'expenses', 'invoices', 'settlements', 'settings'])
  })

  it('admin も 5 つすべてが出る（会社設定の中身は減る）', () => {
    expect(keys('admin')).toEqual(['home', 'expenses', 'invoices', 'settlements', 'settings'])
    expect(labels('admin', 'settings')).toEqual(['取引先', '経費の分類', '振込先', '社内規定'])
  })

  it('member には請求書・精算を出さない（押しても権限がないため。請求書は 048）。設定は社内規定だけ（054）', () => {
    expect(keys('member')).toEqual(['home', 'expenses', 'settings'])
    expect(labels('member', 'settings')).toEqual(['社内規定'])
  })

  it('viewer には承認待ちを出さないが、月次集計は出す', () => {
    expect(labels('viewer', 'expenses')).toEqual(['一覧', '月次集計'])
  })

  it('member の経費は一覧だけ（承認も月次集計も見せない）', () => {
    expect(labels('member', 'expenses')).toEqual(['一覧', '交通費'])
  })

  it('承認は独立したタブではなく、経費の中にある', () => {
    expect(keys('admin')).not.toContain('approvals')
    expect(labels('admin', 'expenses')).toContain('承認待ち')
  })

  it('請求書は発行・未入金を持つ（扱える人だけ。受領は 2026-11-13 に外した）', () => {
    expect(labels('owner', 'invoices')).toEqual(['発行', '未入金'])
    expect(labels('member', 'invoices')).toEqual([])
  })

  it('請求書を扱わないメンバーには、給与明細だけのタブとして出す（2026-11-12。048）', () => {
    const section = buildMenu('member', { payslip: true }).find((item) => item.key === 'invoices')
    expect(section?.label).toBe('給与明細')
    expect(section?.links.map((link) => link.label)).toEqual(['給与明細'])
    expect(section?.href).toBe('/payslips')
    // 請求書を扱う人には、これまでどおり「請求書」のタブ
    expect(buildMenu('owner', { payslip: true }).find((item) => item.key === 'invoices')?.label).toBe('請求書')
  })

  it('会社設定で請求書を止めると、請求書・受領・取引先を出さない（2026-11-12）', () => {
    const off = { invoicesOff: true, partnersOff: true }
    expect(keys('owner', off)).not.toContain('invoices')
    expect(labels('owner', 'settings', off)).not.toContain('取引先')
    // 給与明細を使う会社では、給与明細だけのタブになる
    const section = buildMenu('owner', { ...off, payslip: true }).find((item) => item.key === 'invoices')
    expect(section?.label).toBe('給与明細')
    expect(section?.links.map((link) => link.label)).toEqual(['給与明細'])
    // 実績のクライアントに取引先を使う会社は、請求書を止めても取引先を残す
    expect(labels('owner', 'settings', { invoicesOff: true })).toContain('取引先')
  })

  it('役職で「請求書を作る」だけを付けた人には、発行だけを出す', () => {
    const access = { role: 'member' as const, customRole: { id: 'r', name: '請求書担当', capabilities: ['invoice.create' as const] } }
    expect(buildMenu(access).find((item) => item.key === 'invoices')?.links.map((link) => link.label)).toEqual(['発行'])
  })
})

describe('実績管理（業種特化機能の出し分け）', () => {
  it('会社設定が無効なら実績タブは出ない（既定）', () => {
    expect(keys('owner')).not.toContain('performance')
    expect(keys('owner', { performance: false })).not.toContain('performance')
  })

  it('会社設定が有効なら 6 つ目のタブとして出る。位置はホームの次', () => {
    expect(keys('owner', WITH_PERFORMANCE)).toEqual([
      'home',
      'performance',
      'expenses',
      'invoices',
      'settlements',
      'settings',
    ])
  })

  it('無効にすると既存の 5 タブの並びに戻る（既存の会社に影響しない）', () => {
    const before = keys('owner')
    const after = keys('owner', { performance: false })
    expect(after).toEqual(before)
  })

  it('member には「自分の実績」だけ出す（全体と提出設定は見せない）', () => {
    expect(labels('member', 'performance', WITH_PERFORMANCE)).toEqual(['自分の実績', 'カレンダー'])
  })

  it('viewer には全体とキャリア別を出すが、提出設定は出さない', () => {
    expect(labels('viewer', 'performance', WITH_PERFORMANCE)).toEqual([
      '自分の実績',
      '全体',
      '提出履歴',
      '内訳',
      '週次',
    ])
  })

  it('集計の区切りで使わない方のタブは出さない（ADR 0029）', () => {
    expect(labels('admin', 'performance', { performance: true, performanceWeekly: true })).toEqual([
      '自分の実績',
      'カレンダー',
      '全体',
      '提出履歴',
      '週次',
      '提出設定',
    ])
    expect(labels('admin', 'performance', { performance: true, performanceMonthly: true })).toEqual([
      '自分の実績',
      'カレンダー',
      '全体',
      '提出履歴',
      '内訳',
      '提出設定',
    ])
  })

  it('admin には提出設定まで出す', () => {
    expect(labels('admin', 'performance', WITH_PERFORMANCE)).toEqual([
      '自分の実績',
      'カレンダー',
      '全体',
      '提出履歴',
      '内訳',
      '週次',
      '提出設定',
    ])
  })

  it('実績のマスタは設定タブの中に入る（有効な会社のみ）', () => {
    expect(labels('admin', 'settings', WITH_PERFORMANCE)).toEqual([
      '取引先',
      '経費の分類',
      '振込先',
      '実績のマスタ',
      '社内規定',
    ])
    expect(labels('admin', 'settings')).not.toContain('実績のマスタ')
  })

  it('member には実績のマスタを出さない（master.manage が無い）', () => {
    expect(labels('member', 'settings', WITH_PERFORMANCE)).not.toContain('実績のマスタ')
  })
})

describe('現在地の判定', () => {
  const sections = buildMenu('owner', WITH_PERFORMANCE)
  const sectionOf = (pathname: string) => activeSection(sections, pathname)?.key ?? null

  it.each([
    ['/', 'home'],
    ['/expenses', 'expenses'],
    ['/expenses/new', 'expenses'],
    // 承認待ちと月次集計は経費タブの中
    ['/approvals', 'expenses'],
    ['/expenses/monthly', 'expenses'],
    ['/expenses/monthly/csv', 'expenses'],
    // 受領請求書は請求書タブの中
    ['/invoices', 'invoices'],
    ['/invoices/abc-123', 'invoices'],
    ['/settlements', 'settlements'],
    ['/settings', 'settings'],
    ['/settings/partners', 'settings'],
    ['/settings/bank-accounts', 'settings'],
    // 実績。サブパスはメニューに載せなくても親タブが現在地になる
    ['/performance', 'performance'],
    ['/performance/new', 'performance'],
    ['/performance/abc-123', 'performance'],
    ['/performance/summary', 'performance'],
    ['/performance/members/abc-123', 'performance'],
    ['/performance/submission-settings', 'performance'],
    // 実績のマスタは設定タブの中
    ['/settings/performance', 'settings'],
  ])('%s は %s タブ', (pathname, expected) => {
    expect(sectionOf(pathname)).toBe(expected)
  })

  it('実績が無効な会社では /performance はどのタブにも当たらない', () => {
    const withoutPerformance = buildMenu('owner')
    expect(activeSection(withoutPerformance, '/performance')).toBeNull()
  })

  it('ホームは完全一致のときだけ（他の画面がホーム扱いにならない）', () => {
    expect(sectionOf('/expenses')).not.toBe('home')
    expect(sectionOf('/')).toBe('home')
  })

  it('知らない画面はどのタブにも当てない', () => {
    expect(sectionOf('/unknown')).toBeNull()
  })

  it('タブの中でも、より長く一致するリンクを現在地にする', () => {
    const expenses = sections.find((section) => section.key === 'expenses')!
    expect(activeLink(expenses, '/expenses')).toBe('/expenses')
    expect(activeLink(expenses, '/expenses/monthly')).toBe('/expenses/monthly')
    expect(activeLink(expenses, '/approvals')).toBe('/approvals')

    const settings = sections.find((section) => section.key === 'settings')!
    expect(activeLink(settings, '/settings')).toBe('/settings')
    expect(activeLink(settings, '/settings/partners')).toBe('/settings/partners')
  })
})

describe('buildMenu: タブの行き先はその人が開ける画面', () => {
  const hrefOf = (role: Parameters<typeof buildMenu>[0], key: string, flags = {}) =>
    buildMenu(role, flags).find((section) => section.key === key)?.href

  it('オーナーの設定タブは会社情報', () => {
    expect(hrefOf('owner', 'settings')).toBe('/settings')
  })

  it('管理者の設定タブは、会社情報（オーナーだけ）ではなく最初に見える項目', () => {
    expect(hrefOf('admin', 'settings')).toBe('/settings/partners')
  })

  it('メンバーの設定タブは LINE 連携、LINE を使わない会社では社内規定（社内規定は全員が開けるのでタブは必ず出る）', () => {
    expect(hrefOf('member', 'settings', { line: true })).toBe('/settings/line')
    expect(hrefOf('member', 'settings')).toBe('/settings/policies')
  })

  it('ホームは常に /', () => {
    expect(hrefOf('member', 'home')).toBe('/')
  })
})

describe('取引先のマスタを使うか（partnersMasterEnabled）', () => {
  it('請求書を使う会社か、実績でクライアントを記録する会社', async () => {
    const { partnersMasterEnabled } = await import('@/modules/organizations/settings')
    expect(partnersMasterEnabled({ invoice_enabled: true, performance_enabled: false, performance_client_enabled: false })).toBe(true)
    expect(partnersMasterEnabled({ invoice_enabled: false, performance_enabled: false, performance_client_enabled: false })).toBe(false)
    expect(partnersMasterEnabled({ invoice_enabled: false, performance_enabled: true, performance_client_enabled: true })).toBe(true)
    expect(partnersMasterEnabled({ invoice_enabled: false, performance_enabled: false, performance_client_enabled: true })).toBe(false)
  })
})

describe('受け取った請求書（受領）は外した（2026-11-13・ADR 0034）', () => {
  it('メニューにも役職の画面にも出さない', async () => {
    const { CAPABILITY_GROUPS, ROLE_ASSIGNABLE_CAPABILITIES } = await import('@/modules/auth/domain/roles')
    for (const role of ['owner', 'member'] as const) {
      expect(buildMenu(role, { payslip: true }).flatMap((section) => section.links.map((link) => link.href))).not.toContain('/received-invoices')
    }
    const shown = CAPABILITY_GROUPS.flatMap((group) => group.capabilities)
    expect(shown).not.toContain('received_invoice.create')
    expect(shown).not.toContain('received_invoice.manage')
    expect(ROLE_ASSIGNABLE_CAPABILITIES).not.toContain('received_invoice.create')
  })
})


describe('未対応の件数（赤い点）', () => {
  it('見えているリンクの件数だけを足す', () => {
    const links = [{ href: '/performance' }, { href: '/performance/leave' }]
    expect(badgeCount(links, { '/performance/leave': 3 })).toBe(3)
    expect(badgeCount(links, { '/performance/leave': 3, '/performance': 2 })).toBe(5)
  })

  it('件数が無い・0 以下・渡されないときは 0', () => {
    const links = [{ href: '/performance/leave' }]
    expect(badgeCount(links, {})).toBe(0)
    expect(badgeCount(links, { '/performance/leave': 0 })).toBe(0)
    expect(badgeCount(links, { '/performance/leave': -2 })).toBe(0)
    expect(badgeCount(links, undefined)).toBe(0)
  })

  it('別の画面の件数は数えない', () => {
    expect(badgeCount([{ href: '/expenses' }], { '/performance/leave': 5 })).toBe(0)
  })
})
