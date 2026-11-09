import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { pickBusiness } from '@/modules/performance/domain/business'
import { listBusinesses, listCarriers, listSites } from '@/modules/performance/repository'

import { PerformanceMasterView } from './master-view'

export const metadata = { title: '実績のマスタ' }

/**
 * 実績のマスタ（事業・1〜3 段目）。032 で事業ごとのタブにした。
 *
 * 【初期データを入れない】
 *   キャリア名などは会社によって違うため、新規顧客の構築 SQL には何も書かない。
 *   使う会社がこの画面から登録する。
 */
export default async function PerformanceMasterPage({
  searchParams,
}: {
  searchParams: Promise<{ b?: string; new?: string }>
}) {
  const { b, new: adding } = await searchParams
  const context = await requireMember()

  // 実績管理を使わない会社ではこの画面を開かせない
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.access, 'master.performance')) redirect('/settings/no-permission')

  const businesses = await listBusinesses(context.organizationId)
  const business = pickBusiness(businesses, b)

  const [carriers, sites] =
    business === null
      ? [[], []]
      : await Promise.all([
          listCarriers(context.organizationId, { businessId: business.id }),
          listSites(context.organizationId),
        ])
  const carrierIds = new Set(carriers.map((carrier) => carrier.id))

  return (
    <PerformanceMasterView
      businesses={businesses}
      business={business}
      adding={adding === '1'}
      carriers={carriers}
      sites={sites.filter((site) => carrierIds.has(site.carrierId))}
      weeklyView={context.settings.performance_weekly_view}
    />
  )
}
