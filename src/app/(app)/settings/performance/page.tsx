import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { resolveItemSettings } from '@/modules/performance/domain/performance'
import { listCarriers, listSites } from '@/modules/performance/repository'

import { PerformanceMasterView } from './master-view'

export const metadata = { title: '実績のマスタ | Company OS' }

/**
 * 実績のキャリアと現場のマスタ。
 *
 * 【1 画面に 2 つ入れる理由】
 *   どちらも導入時に一度登録したら、あとは現場が増えたときだけ触る。
 *   設定メニューの項目を 2 つ増やすより、1 画面に 2 パネル置くほうが探しやすい
 *   （会社設定が 7 パネルを 1 画面に収めているのと同じ）。
 *
 * 【初期データを入れない】
 *   キャリア名は会社によって違うため、新規顧客の構築 SQL には何も書かない。
 *   使う会社がこの画面から登録する。
 */
export default async function PerformanceMasterPage() {
  const context = await requireMember()

  // 実績管理を使わない会社ではこの画面を開かせない
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'master.manage')) redirect('/settings/no-permission')

  const [carriers, sites] = await Promise.all([
    listCarriers(context.organizationId),
    listSites(context.organizationId),
  ])

  return (
    <PerformanceMasterView
      carriers={carriers}
      sites={sites}
      itemSet={resolveItemSettings(
        context.settings.performance_item_labels,
        context.settings.performance_items_hidden,
      )}
      canEditItems={can(context.role, 'organization.manage')}
    />
  )
}
