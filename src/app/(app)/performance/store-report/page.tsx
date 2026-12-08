/**
 * 店舗の実績を入れる（店舗の日報。2026-12-08 利用者の指示。052・ADR 0039）。
 *
 * まだ入っていない日は、実績を登録できる人なら誰でも、どの店舗（現場）の分でも入れられる。
 * 入力済みの日の上書き・過去の日は「店舗の実績を直す」の人だけ。入っている数字を見られるのは
 * 「店舗の実績を見る」の人だけ（2026-12-08 利用者の指示。053・ADR 0041）。
 * 項目は個人の実績と同じ。MNP と新規は「全体」と「うちブース」の 2 つ（足し合わせない）。
 */

import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { BOOTH_ITEMS, storeItems, type BoothItem } from '@/modules/performance/domain/store-report'
import { getSiteReport, listCarriers, listSites } from '@/modules/performance/repository'
import { businessChoices, loadPerformanceScope } from '@/modules/performance/scope'
import { todayInJst } from '@/modules/shared/domain/month'

import { ReportTabs } from '../report-tabs'
import { StoreReportForm } from './store-report-form'

export const metadata = { title: '店舗の実績を入れる' }

const DATE_TIME = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

export default async function StoreReportPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; site?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled || !context.settings.performance_store_reports_enabled) {
    redirect('/performance/new')
  }
  const canEdit = can(context.access, 'performance.store_edit')
  const canView = can(context.access, 'performance.store_view')
  if (!can(context.access, 'performance.create') && !canEdit) redirect('/settings/no-permission')

  const { date, site } = await searchParams
  const today = todayInJst()
  const workDate = date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today ? date : today

  const [carriers, sites, scope] = await Promise.all([
    listCarriers(context.organizationId, { activeOnly: true }),
    listSites(context.organizationId, { activeOnly: true }),
    loadPerformanceScope(context.organizationId, context.settings, null),
  ])
  const businesses = businessChoices(scope)
  const carrierById = new Map(carriers.map((carrier) => [carrier.id, carrier]))

  // 店舗の選択肢（キャリアの並び → 店舗名の順。事業が 2 つ以上なら事業名も添える）
  const choices = sites
    .filter((item) => carrierById.has(item.carrierId))
    .map((item) => {
      const carrier = carrierById.get(item.carrierId)!
      const business = businesses.find((entry) => entry.id === carrier.businessId) ?? businesses[0]!
      return {
        id: item.id,
        name: item.name,
        group: scope.multiple ? `${business.name}／${carrier.label}` : carrier.label,
        sortKey: `${String(carrier.sortOrder).padStart(6, '0')}|${item.name}`,
        carrier,
        business,
      }
    })
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'ja'))

  const selected = choices.find((item) => item.id === site) ?? null
  const [existing, members] = await Promise.all([
    // 入っている数字は「店舗の実績を見る」の人だけに出す（RLS でも見えない）
    selected === null || !canView ? Promise.resolve(null) : getSiteReport(context.organizationId, selected.id, workDate),
    selected === null || !canView ? Promise.resolve([]) : listMembers(context.organizationId),
  ])
  const updatedByName =
    existing?.updatedBy == null
      ? null
      : (() => {
          const member = members.find((item) => item.userId === existing.updatedBy)
          return member?.displayName ?? member?.invitedEmail ?? '（退職した人）'
        })()

  const groups = [...new Set(choices.map((item) => item.group))]
  const level3 = scope.business.levels.level3

  return (
    <main>
      <h1>実績を登録</h1>
      <ReportTabs current="store" date={workDate} />

      <p className="muted">
        {level3}ごとの 1 日の実績を入れます。MNP と新規は「全体」と「うちブース」を入れます（ブースは全体に含まれる数です）。
        {canEdit
          ? '入力済みの日も直せます（前の数字と入れた人は記録に残ります）。過去の日も入れられます。'
          : 'まだ入っていない日を入れられます。入力済みの日を直すときは、権限のある人に頼んでください。'}
      </p>

      <form method="get" className="panel stack" action="/performance/store-report">
        <div className="field">
          <label htmlFor="store-date">日付</label>
          <input id="store-date" name="date" type="date" defaultValue={workDate} max={today} required />
          {!canEdit && <p className="hint">過去の日は、直近の日まで入れられます（それより前は権限のある人が入れます）。</p>}
        </div>
        <div className="field">
          <label htmlFor="store-site">{level3}</label>
          <select id="store-site" name="site" defaultValue={selected?.id ?? ''} required>
            <option value="" disabled>
              選んでください
            </option>
            {groups.map((group) => (
              <optgroup key={group} label={group}>
                {choices
                  .filter((item) => item.group === group)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          {choices.length === 0 && (
            <p className="hint">{level3}がまだ登録されていません（実績のマスタで登録します）。</p>
          )}
        </div>
        <div className="button-row">
          <button type="submit" className="button secondary">
            この日・この{level3}を開く
          </button>
        </div>
      </form>

      {selected !== null && (
        <StoreReportForm
          key={`${selected.id}|${workDate}`}
          siteId={selected.id}
          siteName={`${selected.name}（${selected.carrier.label}）`}
          workDate={workDate}
          items={storeItems(selected.business.itemSet, selected.carrier.usage).map((item) => ({
            key: item,
            label: selected.business.itemSet.labels[item],
            value: existing === null ? '' : String(existing.counts[item]),
            booth: (BOOTH_ITEMS as readonly string[]).includes(item)
              ? { value: existing === null ? '' : String(existing.booth[item as BoothItem]) }
              : null,
          }))}
          canView={canView}
          canEdit={canEdit}
          note={existing?.note ?? ''}
          lastSaved={
            existing === null
              ? null
              : `${DATE_TIME.format(new Date(existing.updatedAt))} に ${updatedByName ?? '（不明）'} が入力`
          }
        />
      )}
    </main>
  )
}
