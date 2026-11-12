import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import {
  SETTINGS_TABS,
  resolveSettingsTab,
  settingsTabHref,
  type SettingsTab,
} from '@/modules/organizations/domain/settings-tabs'
import { listMembers } from '@/modules/members/repository'
import { getOrganization, getSettings } from '@/modules/organizations/repository'

import {
  CompanyTab,
  ExpenseTab,
  InvoiceTab,
  LineTab,
  PayrollTab,
  PerformanceTab,
} from './settings-sections'

export const metadata = { title: '会社設定' }

type Members = Awaited<ReturnType<typeof listMembers>>

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>
}) {
  const context = await requireMember()

  // 組織設定は owner のみ。RLS でも守られるが、画面に出さないほうが親切。
  if (!can(context.access, 'organization.manage')) redirect('/settings/no-permission')

  const tab = resolveSettingsTab((await searchParams).tab)

  const [organization, { settings, warnings }, members] = await Promise.all([
    getOrganization(context.organizationId),
    getSettings(context.organizationId),
    // LINE の「出来事ごとの宛先」で選ぶため（LINE のタブだけで使う）
    tab === 'line' ? listMembers(context.organizationId) : Promise.resolve([] as Members),
  ])

  // 機能ごとのオン・オフをタブに小さく出す（オフの機能を探して迷わないように）
  const off: Partial<Record<SettingsTab, boolean>> = {
    invoice: !settings.invoice_enabled,
    performance: !settings.performance_enabled,
    payroll: !settings.payslip_enabled,
    line: !settings.line_enabled,
  }

  return (
    <main>
      <h1>会社設定</h1>

      {warnings.length > 0 && (
        <ul className="notice error">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}

      <nav className="page-tabs settings-tabs" aria-label="会社設定の切り替え">
        {SETTINGS_TABS.map((item) => (
          <Link
            key={item.key}
            href={settingsTabHref(item.key)}
            aria-current={item.key === tab ? 'page' : undefined}
            prefetch={false}
          >
            {item.label}
            {off[item.key] === true && <small className="tab-off">オフ</small>}
          </Link>
        ))}
      </nav>

      <p className="hint settings-note">欄ごとに「保存する」を押します（押した欄だけが保存されます）。</p>

      {tab === 'company' && <CompanyTab organization={organization} settings={settings} />}
      {tab === 'invoice' && <InvoiceTab settings={settings} />}
      {tab === 'expense' && <ExpenseTab settings={settings} />}
      {tab === 'performance' && <PerformanceTab settings={settings} />}
      {tab === 'payroll' && <PayrollTab settings={settings} />}
      {tab === 'line' && <LineTab settings={settings} members={members} />}
    </main>
  )
}
