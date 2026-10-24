/**
 * 会社設定の画面のタブ。
 *
 * 1 画面に全部の欄を並べると長くて探しにくいため、内容ごとにタブで分ける。
 * どの欄も保存は欄ごと（フォームが別）なので、タブで分けても保存の動きは変わらない。
 */
export const SETTINGS_TABS = [
  { key: 'company', label: '会社' },
  { key: 'invoice', label: '請求書・メール' },
  { key: 'expense', label: '経費' },
  { key: 'performance', label: '実績' },
  { key: 'payroll', label: '給与' },
  { key: 'line', label: 'LINE' },
] as const

export type SettingsTab = (typeof SETTINGS_TABS)[number]['key']

/** URL の ?tab= を、知っているタブに直す。知らない値や空は「会社」。 */
export function resolveSettingsTab(value: string | string[] | undefined): SettingsTab {
  const raw = Array.isArray(value) ? value[0] : value
  const found = SETTINGS_TABS.find((tab) => tab.key === raw)
  return found?.key ?? 'company'
}

export function settingsTabHref(tab: SettingsTab): string {
  return tab === 'company' ? '/settings' : `/settings?tab=${tab}`
}
