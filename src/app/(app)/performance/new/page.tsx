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

import { transportFieldFor } from '../transport-field'

import { PerformanceForm, type RecentCombination } from './performance-form'

export const metadata = { title: '実績を登録 | Company OS' }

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
  if (!can(context.role, 'performance.create')) redirect('/settings/no-permission')

  const { date, member } = await searchParams
  const today = todayInJst()
  const isAdmin = can(context.role, 'performance.manage')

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
  const [existing, carriers, sites, clients, members, recentDays, transport] = await Promise.all([
    findDayByMemberAndDate(context.organizationId, memberId, workDate),
    listCarriers(context.organizationId, { activeOnly: true }),
    listSites(context.organizationId, { activeOnly: true }),
    listClients(context.organizationId),
    isAdmin ? listMembers(context.organizationId) : Promise.resolve([]),
    // 直近に使った組み合わせを初期値にするため、自分の最近の実績を 1 件読む
    listDays(context.organizationId, { memberId, limit: 5 }),
    // 交通費の欄（会社設定で有効なときだけ）。前日の金額を初期値にする
    transportFieldFor(context, memberId, workDate),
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
      const clientOk = clients.some((client) => client.id === entry.clientId)
      if (carrierOk && siteOk && clientOk) {
        return { carrierId: entry.carrierId, siteId: entry.siteId, clientId: entry.clientId }
      }
    }
    return null
  })()

  return (
    <main>
      <h1>実績を登録</h1>

      <p className="muted">
        稼働した日はキャリア・現場・クライアントごとに件数を入力します。
        休みの日は「稼働なし」を選んで登録してください。
      </p>

      <PerformanceForm
        carriers={carriers.map((carrier) => ({
          id: carrier.id,
          name: carrier.name,
          usage: carrier.usage,
        }))}
        sites={sites.map((site) => ({ id: site.id, carrierId: site.carrierId, name: site.name }))}
        clients={clients.map((client) => ({ id: client.id, name: client.name }))}
        defaultDate={workDate}
        maxDate={today}
        recent={recent}
        memberId={memberId}
        memberName={memberName}
        onBehalf={onBehalf}
        transport={transport}
      />
    </main>
  )
}
