/**
 * 週次の集計（029）。キャリアごと・会社ごと・現場ごとのタブ。
 *
 * 週の区切りは現場ごとの「週のはじまり」（実績のマスタで入れる）。
 * 見られるのは組織全体を見られる人（閲覧のみ・管理者・オーナー）。
 */

import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { BusinessTabs } from '@/components/business-tabs'
import {
  aggregateWeekly,
  weeklyFetchRange,
  weekOverrideRange,
  type WeeklyCarrier,
  type WeeklyGroupBy,
  type WeeklySite,
} from '@/modules/performance/domain/weekly'
import { listCarriers, listEntriesInRange, listSites, listSiteWeekOverrides } from '@/modules/performance/repository'
import { loadPerformanceScope, withBusiness } from '@/modules/performance/scope'
import { WeeklyView } from './weekly-view'
import {
  formatYearMonth,
  parseYearMonth,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'

export const metadata = { title: '週次の実績' }

const GROUPS: readonly WeeklyGroupBy[] = ['carrier', 'company', 'site']

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function WeeklyPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; by?: string; b?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  // 会社設定の「集計の区切り」で使わないことにした集計（ADR 0029）
  if (!context.settings.performance_weekly_view) redirect('/performance/summary')
  if (!can(context.access, 'performance.view_all')) redirect('/settings/no-permission')

  const { month, by, b } = await searchParams
  const scope = await loadPerformanceScope(context.organizationId, context.settings, b)
  const { business } = scope
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const monthKey = formatYearMonth(selected)
  const requestedGroup: WeeklyGroupBy = GROUPS.includes(by as WeeklyGroupBy) ? (by as WeeklyGroupBy) : 'carrier'
  // 2 段目を使わない事業では「2 段目ごと」は無い
  const group: WeeklyGroupBy =
    requestedGroup === 'company' && business.levels.level2 === null ? 'carrier' : requestedGroup

  const [carriers, sites, entries, overrides] = await Promise.all([
    // 事業の 1 段目＋2 段目だけ（ほかの事業の明細は集計に入らない）
    listCarriers(context.organizationId, { businessId: business.id === '' ? undefined : business.id }),
    listSites(context.organizationId),
    listEntriesInRange(context.organizationId, weeklyFetchRange(monthKey)),
    // 現場ごとに直した週の区切り（042）
    listSiteWeekOverrides(context.organizationId, weekOverrideRange(monthKey)),
  ])

  const { rows, skippedSites } = aggregateWeekly({
    entries,
    sites: new Map<string, WeeklySite>(
      sites.map((site) => [
        site.id,
        { name: site.name, carrierId: site.carrierId, weekStart: site.weekStart, weekOverrides: overrides.get(site.id) },
      ]),
    ),
    carriers: new Map<string, WeeklyCarrier>(
      carriers.map((carrier) => [carrier.id, { code: carrier.code, name: carrier.name }]),
    ),
    by: group,
    month: monthKey,
  })

  return (
    <WeeklyView
      rows={rows}
      skippedSites={skippedSites}
      group={group}
      selected={selected}
      thisMonth={thisMonth}
      monthKey={monthKey}
      itemSet={business.itemSet}
      levels={business.levels}
      businessId={scope.multiple ? business.id : null}
      canEditWeeks={can(context.access, 'master.performance')}
      businessTabs={
        <BusinessTabs
          businesses={scope.businesses}
          selectedId={business.id}
          hrefFor={(id) => withBusiness('/performance/weekly', { month: monthKey, by: group }, id)}
        />
      }
    />
  )
}
