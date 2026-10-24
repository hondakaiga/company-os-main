import { describe, expect, it } from 'vitest'

import { buildMenu } from '@/modules/navigation/domain/menu'
import { normaliseForSearch, SCREENS, searchScreens } from '@/modules/navigation/domain/search'

const ALL = { performance: true, payslip: true, line: true }

describe('画面の検索', () => {
  it('名前で見つかり、押すとその画面へ行く', () => {
    expect(searchScreens('振込先', 'owner', ALL)[0]).toEqual({ href: '/settings/bank-accounts', label: '振込先', place: '設定' })
  })

  it('言い換えでも見つかる（給料 → 給与明細、口座 → 振込先、勘定科目 → 経費の分類）', () => {
    expect(searchScreens('給料', 'owner', ALL).map((hit) => hit.href)).toContain('/payslips')
    expect(searchScreens('口座', 'owner', ALL)[0]?.href).toBe('/settings/bank-accounts')
    expect(searchScreens('勘定科目', 'owner', ALL)[0]?.href).toBe('/settings/categories')
  })

  it('カタカナ・ひらがな・全角半角の違いを無視する', () => {
    expect(normaliseForSearch('キャリア')).toBe(normaliseForSearch('きゃりあ'))
    expect(searchScreens('ｌｉｎｅ', 'member', ALL)[0]?.href).toBe('/settings/line')
    expect(searchScreens('しふと', 'member', ALL)[0]?.href).toBe('/performance/schedule')
  })

  it('名前で始まるものを先に出す', () => {
    expect(searchScreens('給与', 'owner', ALL)[0]?.href).toBe('/payslips')
  })

  it('その人のメニューに出ない画面は出さない（権限と機能のオン・オフ）', () => {
    expect(searchScreens('会社情報', 'admin', ALL)).toEqual([])
    expect(searchScreens('給与明細を作る', 'member', ALL).map((hit) => hit.href)).not.toContain('/payslips/new')
    // 実績を使っていない会社でも、オン・オフを切り替える「実績の設定」だけは出る
    expect(searchScreens('実績', 'owner', { payslip: true }).map((hit) => hit.href)).toEqual(['/settings?tab=performance'])
  })

  it('空の言葉では何も出さない', () => {
    expect(searchScreens('  ', 'owner', ALL)).toEqual([])
  })

  it('メニューにある画面は、すべて検索でも見つかる', () => {
    const menuHrefs = buildMenu('owner', ALL).flatMap((section) => [section.href, ...section.links.map((l) => l.href)])
    const screenHrefs = new Set(SCREENS.map((screen) => screen.href))
    for (const href of menuHrefs) expect(screenHrefs.has(href)).toBe(true)
  })
})

describe('漢字に変える前のひらがなでも見つかる', () => {
  it('きゅうよ → 給与明細、ふりこみ → 振込先', () => {
    expect(searchScreens('きゅうよ', 'owner', ALL)[0]?.href).toBe('/payslips')
    expect(searchScreens('ふりこみ', 'owner', ALL).map((hit) => hit.href)).toContain('/settings/bank-accounts')
  })
})
