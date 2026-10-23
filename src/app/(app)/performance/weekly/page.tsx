/**
 * 週次の集計（029）。キャリアごと・会社ごと・現場ごとのタブ。
 *
 * 週の区切りは現場ごとの「週のはじまり」（実績のマスタで入れる）。
 * 見られるのは組織全体を見られる人（閲覧のみ・管理者・オーナー）。
 */

import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { canViewAll } from '@/modules/auth/domain/roles'
import { resolveItemSettings } from '@/modules/performance/domain/performance'
import {
  aggregateWeekly,
  weeklyFetchRange,
  type WeeklyCarrier,
  type WeeklyGroupBy,
  type WeeklySite,
} from '@/modules/performance/domain/weekly'
import { listCarriers, listEntriesInRange, listSites } from '@/modules/performance/repository'
import { WeeklyView } from './weekly-view'
import {
  formatYearMonth,
  parseYearMonth,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'

export const metadata = { title: '週次の実績 | Company OS' }

const GROUPS: readonly WeeklyGroupBy[] = ['carrier', 'company', 'site']

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function WeeklyPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; by?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!canViewAll(context.role)) redirect('/settings/no-permission')

  const { month, by } = await searchParams
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const monthKey = formatYearMonth(selected)
  const group: WeeklyGroupBy = GROUPS.includes(by as WeeklyGroupBy) ? (by as WeeklyGroupBy) : 'carrier'

  const [carriers, sites, entries] = await Promise.all([
    listCarriers(context.organizationId),
    listSites(context.organizationId),
    listEntriesInRange(context.organizationId, weeklyFetchRange(monthKey)),
  ])

  const { rows, skippedSites } = aggregateWeekly({
    entries,
    sites: new Map<string, WeeklySite>(
      sites.map((site) => [site.id, { name: site.name, carrierId: site.carrierId, weekStart: site.weekStart }]),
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
      itemSet={resolveItemSettings(
        context.settings.performance_item_labels,
        context.settings.performance_items_hidden,
      )}
    />
  )
}
