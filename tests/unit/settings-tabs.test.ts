import { describe, expect, it } from 'vitest'

import { resolveSettingsTab, settingsTabHref, SETTINGS_TABS } from '@/modules/organizations/domain/settings-tabs'
import { searchScreens } from '@/modules/navigation/domain/search'

const ALL = { performance: true, payslip: true, line: true }

describe('会社設定のタブ', () => {
  it('知らない値・空・配列は既定（会社）または先頭に直す', () => {
    expect(resolveSettingsTab(undefined)).toBe('company')
    expect(resolveSettingsTab('')).toBe('company')
    expect(resolveSettingsTab('nope')).toBe('company')
    expect(resolveSettingsTab('line')).toBe('line')
    expect(resolveSettingsTab(['payroll', 'line'])).toBe('payroll')
  })

  it('会社のタブは /settings、ほかは ?tab= を付ける', () => {
    expect(settingsTabHref('company')).toBe('/settings')
    expect(settingsTabHref('payroll')).toBe('/settings?tab=payroll')
  })

  it('タブのキーは重複しない', () => {
    const keys = SETTINGS_TABS.map((tab) => tab.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('検索から各タブへ飛べる（オーナーのみ）', () => {
    expect(searchScreens('健康保険', 'owner', ALL)[0]?.href).toBe('/settings?tab=payroll')
    expect(searchScreens('差出人', 'owner', ALL)[0]?.href).toBe('/settings?tab=invoice')
    expect(searchScreens('自己承認', 'owner', ALL)[0]?.href).toBe('/settings?tab=expense')
    expect(searchScreens('健康保険', 'admin', ALL).map((hit) => hit.href)).not.toContain('/settings?tab=payroll')
  })
})
