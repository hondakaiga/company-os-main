import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import {
  findDayByMemberAndDate,
  listCarriers,
  listClients,
  listDays,
  listSites,
} from '@/modules/performance/repository'

import { openSubmitDates } from '@/modules/performance/domain/validate'
import { businessChoices, loadPerformanceScope } from '@/modules/performance/scope'

import { ReportTabs } from '../report-tabs'
import { transportFieldFor } from '../transport-field'
import { PerformanceForm, type RecentCombination } from './performance-form'

export const metadata = { title: '実績を登録' }

/** JST の今日。ドメイン層は現在時刻を持てないため、ここで求めて渡す。 */
function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function NewPerformancePage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; member?: string }>
}) {
  const context = await requireMember()

  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.access, 'performance.create')) redirect('/settings/no-permission')

  const { date, member } = await searchParams
  const today = todayInJst()
  const isAdmin = can(context.access, 'performance.proxy')

  // 代理入力は管理者のみ。URL を直接書き換えられても自分の分として扱う。
  const memberId = isAdmin && member !== undefined && member !== '' ? member : context.memberId
  const onBehalf = memberId !== context.memberId

  const workDate = date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today

  /*
    二重登録の確認とマスタの取得を同時に走らせる。
    順番に待つと、毎回その往復ぶんだけ入力画面が出るのが遅くなる。
    すでに登録済みだったときはマスタを捨てることになるが、
    それは稀な場合なので、毎日の入力を速くするほうを取る。
  */
  // クライアント（発注元）を記録する会社か。記録しない会社では取引先を読まない
  const useClients = context.settings.performance_client_enabled

  const [existing, carriers, sites, clients, members, recentDays, transport, scope] = await Promise.all([
    findDayByMemberAndDate(context.organizationId, memberId, workDate),
    listCarriers(context.organizationId, { activeOnly: true }),
    listSites(context.organizationId, { activeOnly: true }),
    useClients ? listClients(context.organizationId) : Promise.resolve([]),
    isAdmin ? listMembers(context.organizationId) : Promise.resolve([]),
    // 直近に使った組み合わせを初期値にするため、自分の最近の実績を 1 件読む
    listDays(context.organizationId, { memberId, limit: 5 }),
    // 交通費の欄（会社設定で無効なら undefined）
    transportFieldFor(context, memberId, workDate),
    loadPerformanceScope(context.organizationId, context.settings, null),
  ])

  // すでに登録済みの日なら、新規ではなく編集へ回す（黙って上書きしない）
  if (existing !== null) redirect(`/performance/${existing.id}?reason=duplicate`)

  const target = members.find((item) => item.id === memberId)
  const memberName = onBehalf
    ? (target?.displayName ?? target?.invitedEmail ?? '対象のメンバー')
    : (context.displayName ?? context.email)

  // 毎日同じ現場に行く人のタップ数を減らす。
  // 直近の実績のうち、いまも有効なキャリア・現場・クライアントだけを初期値にする。
  const recent: RecentCombination | null = (() => {
    for (const day of recentDays) {
      const entry = day.entries[0]
      if (entry === undefined) continue
      const carrierOk = carriers.some((carrier) => carrier.id === entry.carrierId)
      const siteOk = sites.some((site) => site.id === entry.siteId)
      const clientOk = !useClients || clients.some((client) => client.id === entry.clientId)
      if (carrierOk && siteOk && clientOk) {
        return {
          carrierId: entry.carrierId,
          siteId: entry.siteId,
          clientId: useClients ? entry.clientId : '',
        }
      }
    }
    return null
  })()

  return (
    <main>
      <h1>実績を登録</h1>
      {/* 店舗の実績（052・ADR 0039）を使う会社では、個人と店舗を切り替えられる。代理入力のときは出さない */}
      {context.settings.performance_store_reports_enabled && !onBehalf && <ReportTabs current="member" date={workDate} />}

      <p className="muted">
        稼働した日は{scope.multiple ? '事業・' : ''}{scope.business.levels.level1}・{scope.business.levels.level3}{useClients ? '・クライアント' : ''}ごとに件数を入力します。
        休みの日は「稼働なし」を選んで登録してください。
      </p>

      <PerformanceForm
        businesses={businessChoices(scope)}
        carriers={carriers.map((carrier) => ({
          id: carrier.id,
          businessId: carrier.businessId,
          name: carrier.label,
          usage: carrier.usage,
        }))}
        sites={sites.map((site) => ({ id: site.id, carrierId: site.carrierId, name: site.name }))}
        clients={clients.map((client) => ({ id: client.id, name: client.name }))}
        useClients={useClients}
        defaultDate={workDate}
        maxDate={today}
        recent={recent}
        memberId={memberId}
        memberName={memberName}
        onBehalf={onBehalf}
        transport={transport}
        // 本人の登録では、まだ出していない日を「別の日を登録する」の行き先にする。
        // 管理者は 3 日より前も登録できるので、日付を選ばせる（渡さない）
        {...(isAdmin ? {} : { openDates: openSubmitDates(today, recentDays.map((day) => day.workDate)) })}
      />
    </main>
  )
}
