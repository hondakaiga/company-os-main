import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can, canViewAll } from '@/modules/auth/domain/roles'
import { formatDate, formatJstDateTime } from '@/modules/invoices/domain/invoice'
import { listMembers } from '@/modules/members/repository'
import { PERFORMANCE_ITEMS, ZERO_COUNTS } from '@/modules/performance/domain/performance'
import { caseCount } from '@/modules/performance/domain/productivity'
import { getDay, listCarriers, listClients, listSites } from '@/modules/performance/repository'
import { businessChoices, loadPerformanceScope } from '@/modules/performance/scope'

import { PerformanceForm } from '../new/performance-form'
import { transportFieldFor } from '../transport-field'

export const metadata = { title: '実績の詳細 | Company OS' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function PerformanceDayPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ reason?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')

  const { id } = await params
  const { reason } = await searchParams

  /*
    実績とマスタを同時に取る。
    実績を先に待ってからマスタを取ると、その往復ぶんだけ画面が遅れる。
    見えない実績だったときはマスタを捨てることになるが、それは稀な場合。

    停止したキャリア・現場も「名前を出す」ためだけに必要になる
    （過去の実績がそれを指しているため）。
    以前は有効なものと全部とで 2 回ずつ問い合わせていたが、
    全部を 1 回取って、入力欄に出すぶんだけ手元で絞れば足りる。
  */
  // クライアント（発注元）を記録する会社か（会社設定）。記録しない会社では列も入力欄も出さない
  const useClients = context.settings.performance_client_enabled

  const [day, allCarriers, allSites, clients, members, scope] = await Promise.all([
    getDay(context.organizationId, id),
    listCarriers(context.organizationId),
    listSites(context.organizationId),
    useClients ? listClients(context.organizationId) : Promise.resolve([]),
    canViewAll(context.role) ? listMembers(context.organizationId) : Promise.resolve([]),
    loadPerformanceScope(context.organizationId, context.settings, null),
  ])

  // 他人の実績は RLS で見えないため、ここで 404 になる
  if (day === null) notFound()

  const carriers = allCarriers.filter((carrier) => carrier.isActive)
  const sites = allSites.filter((site) => site.isActive)

  const today = todayInJst()
  const isAdmin = can(context.role, 'performance.manage')
  const isOwnRecord = day.memberId === context.memberId

  /**
   * 編集できるか。
   *
   * 編集（登録済みの数字を直す）は当日のみ本人。過去日は管理者のみ。
   * DB の app.save_performance_day() が最終判定を行うが、
   * 直せないものを編集フォームとして出さない。
   */
  const canEdit = isAdmin || (isOwnRecord && day.workDate === today)
  // 交通費の欄（修正できるときだけ。会社設定で無効なら undefined）
  const transport = canEdit
    ? await transportFieldFor(context, day.memberId, day.workDate)
    : undefined

  const carrierName = (carrierId: string): string =>
    allCarriers.find((carrier) => carrier.id === carrierId)?.label ?? '（不明）'
  const siteName = (siteId: string): string =>
    allSites.find((site) => site.id === siteId)?.name ?? '（不明）'
  const clientName = (clientId: string): string =>
    clientId === '' ? '—' : (clients.find((client) => client.id === clientId)?.name ?? '（不明）')

  const target = members.find((member) => member.id === day.memberId)
  const memberName = isOwnRecord
    ? (context.displayName ?? context.email)
    : (target?.displayName ?? target?.invitedEmail ?? '（他のメンバー）')

  // 明細を事業ごとに分ける（事業ごとに項目の名前と数え方が違うため。032）
  const businesses = businessChoices(scope)
  const businessOf = (carrierId: string) => {
    const id = allCarriers.find((carrier) => carrier.id === carrierId)?.businessId
    return businesses.find((business) => business.id === id) ?? businesses[0]!
  }
  const groups = businesses
    .map((business) => {
      const entries = day.entries.filter((entry) => businessOf(entry.carrierId).id === business.id)
      const totals = entries.reduce(
        (acc, entry) => {
          for (const item of PERFORMANCE_ITEMS) acc[item] += entry.counts[item]
          return acc
        },
        { ...ZERO_COUNTS },
      )
      return { business, entries, totals }
    })
    .filter((group) => group.entries.length > 0)
  const dayCaseCount = groups.reduce((sum, group) => sum + caseCount(group.totals, group.business.rule), 0)

  return (
    <main>
      <div className="page-head">
        <h1>
          {formatDate(day.workDate)} の実績
          {!isOwnRecord && <span className="badge">{memberName}</span>}
        </h1>
        <Link href="/performance" className="button secondary">
          一覧へ戻る
        </Link>
      </div>

      {reason === 'duplicate' && (
        <p className="notice" role="status">
          この日の実績はすでに登録されています。内容を確認して、必要なら修正してください。
        </p>
      )}

      {/* ── 内容 ─────────────────────────────────────────── */}
      <section className="panel">
        <h2>内容</h2>

        <dl className="kv">
          <dt>使用日</dt>
          <dd>{formatDate(day.workDate)}</dd>

          <dt>担当者</dt>
          <dd>{memberName}</dd>

          <dt>稼働</dt>
          <dd>
            {day.worked ? (
              <span className="badge tone-green">稼働あり</span>
            ) : (
              <span className="badge">稼働なし</span>
            )}
          </dd>

          <dt>稼働日数</dt>
          <dd>{day.worked ? '1 日' : '0 日'}</dd>

          {day.worked && (
            <>
              <dt>明細</dt>
              <dd>{day.entries.length} 件</dd>

              <dt>案件数</dt>
              <dd>{dayCaseCount} 件</dd>
            </>
          )}

          <dt>備考</dt>
          <dd>{day.note ?? '—'}</dd>

          <dt>登録</dt>
          <dd>{formatJstDateTime(day.createdAt)}</dd>

          <dt>最終更新</dt>
          <dd>{formatJstDateTime(day.updatedAt)}</dd>
        </dl>

        {day.worked &&
          groups.map(({ business, entries, totals }) => {
            const { itemSet, levels } = business
            return (
              <div className="table-scroll" key={business.id}>
                {groups.length > 1 || scope.multiple ? <h3 style={{ fontSize: '1rem' }}>{business.name}</h3> : null}
                <table>
                  <thead>
                    <tr>
                      <th>{levels.level2 === null ? levels.level1 : `${levels.level1}（${levels.level2}）`}</th>
                      <th>{levels.level3}</th>
                      {useClients && <th>クライアント</th>}
                      {itemSet.visible.map((item) => (
                        <th key={item} className="amount">
                          {itemSet.labels[item]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <tr key={entry.id}>
                        <td>{carrierName(entry.carrierId)}</td>
                        <td>{siteName(entry.siteId)}</td>
                        {useClients && <td>{clientName(entry.clientId)}</td>}
                        {itemSet.visible.map((item) => (
                          <td key={item} className="amount">
                            {entry.counts[item]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={useClients ? 3 : 2}>合計</td>
                      {itemSet.visible.map((item) => (
                        <td key={item} className="amount">
                          {totals[item]}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          })}

        {day.worked && day.entries.length === 0 && (
          <p className="muted">稼働しましたが、実績の明細はありません（成果 0 件）。</p>
        )}
      </section>

      {/* ── 修正 ─────────────────────────────────────────── */}
      {canEdit ? (
        <section className="stack">
          <h2>修正する</h2>
          <PerformanceForm
            businesses={businesses}
            carriers={carriers.map((carrier) => ({
              id: carrier.id,
              businessId: carrier.businessId,
              name: carrier.label,
              usage: carrier.usage,
            }))}
            sites={sites.map((site) => ({
              id: site.id,
              carrierId: site.carrierId,
              name: site.name,
            }))}
            clients={clients.map((client) => ({ id: client.id, name: client.name }))}
            useClients={useClients}
            defaultDate={day.workDate}
            maxDate={today}
            recent={null}
            existing={{
              dayId: day.id,
              worked: day.worked,
              note: day.note,
              entries: day.entries.map((entry) => ({
                carrierId: entry.carrierId,
                siteId: entry.siteId,
                clientId: entry.clientId,
                counts: entry.counts,
              })),
            }}
            memberId={day.memberId}
            memberName={memberName}
            onBehalf={!isOwnRecord}
            transport={transport}
          />
        </section>
      ) : (
        <section className="panel">
          <h2>修正について</h2>
          <p className="muted">
            {isOwnRecord
              ? '登録済みの実績を修正できるのは当日のみです。過去の分の修正は管理者に依頼してください。'
              : '他の人の実績は管理者のみ修正できます。'}
          </p>
        </section>
      )}
    </main>
  )
}
