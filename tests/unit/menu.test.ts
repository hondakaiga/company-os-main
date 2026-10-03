/**
 * メニュー構成の検査。
 *
 * メニューは「どこに何があるか」そのものなので、権限の出し分けを間違えると
 * 見えてはいけない画面への入口を作るか、必要な画面に辿り着けなくする。
 * 現在地の判定を間違えると、別のタブに下線が付いて迷子になる。
 * どちらも画面を開かないと気づけないため、ここで固定する。
 */

import { describe, expect, it } from 'vitest'

import { activeLink, activeSection, buildMenu } from '@/modules/navigation/domain/menu'

const keys = (role: Parameters<typeof buildMenu>[0]) => buildMenu(role).map((section) => section.key)
const labels = (role: Parameters<typeof buildMenu>[0], key: string) =>
  buildMenu(role).find((section) => section.key === key)?.links.map((link) => link.label) ?? []

describe('上部メニュー', () => {
  it('owner は 5 つすべてが出る', () => {
    expect(keys('owner')).toEqual(['home', 'expenses', 'invoices', 'settlements', 'settings'])
  })

  it('admin も 5 つすべてが出る（会社設定の中身は減る）', () => {
    expect(keys('admin')).toEqual(['home', 'expenses', 'invoices', 'settlements', 'settings'])
    expect(labels('admin', 'settings')).toEqual(['取引先', '経費の分類', '振込先'])
  })

  it('member には精算と設定を出さない（押しても権限がないため）', () => {
    expect(keys('member')).toEqual(['home', 'expenses', 'invoices'])
  })

  it('viewer には承認待ちを出さないが、月次集計は出す', () => {
    expect(labels('viewer', 'expenses')).toEqual(['一覧', '月次集計'])
  })

  it('member の経費は一覧だけ（承認も月次集計も見せない）', () => {
    expect(labels('member', 'expenses')).toEqual(['一覧'])
  })

  it('承認は独立したタブではなく、経費の中にある', () => {
    expect(keys('admin')).not.toContain('approvals')
    expect(labels('admin', 'expenses')).toContain('承認待ち')
  })

  it('請求書は発行と受領の 2 つを持つ', () => {
    expect(labels('member', 'invoices')).toEqual(['発行', '受領'])
  })
})

describe('現在地の判定', () => {
  const sections = buildMenu('owner')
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
    ['/received-invoices', 'invoices'],
    ['/received-invoices/abc-123', 'invoices'],
    ['/settlements', 'settlements'],
    ['/settings', 'settings'],
    ['/settings/partners', 'settings'],
    ['/settings/bank-accounts', 'settings'],
  ])('%s は %s タブ', (pathname, expected) => {
    expect(sectionOf(pathname)).toBe(expected)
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
