/**
 * 交通費（出勤日ごとに 1 行）。
 *
 * 【なぜ経費と別の画面にするか】
 *   経費の入力は 1 件ずつ、領収書を撮って内容を確かめる作りになっている。
 *   交通費は「毎日の少額が 20 件」なので、同じ作りでは 20 回操作することになる。
 *   入れ方だけを変え、行そのものは経費として作る（承認も精算も既存のまま）。
 *
 * 【出勤した日を先に並べる】
 *   実績を登録した日を行として出す。空いている行がそのまま入れ忘れになる。
 *   実績管理が無効な会社では、その月のすべての日を出す。
 *
 * 【本人と管理者】
 *   自分の交通費は本人が入れる。管理者はほかの人の分も入れられる（代理入力）。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listTransportExpenses } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'
import { WEEKDAY_LABELS, WEEKDAYS } from '@/modules/performance/domain/submission'
import { listDays, listSites, listCarriers } from '@/modules/performance/repository'
import {
  formatYearMonth,
  monthRange,
  parseYearMonth,
  recentYearMonths,
  yearMonthOfDate,
  daysInMonth,
  type YearMonth,
} from '@/modules/shared/domain/month'

import { TransportForm, type SiteOption, type TransportDay } from './transport-form'

export const metadata = { title: '交通費' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/** 月曜を 0 とした曜日の位置。 */
function weekdayOf(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  const index = (parsed.getUTCDay() + 6) % 7
  const weekday = WEEKDAYS[index]
  return weekday === undefined ? '' : WEEKDAY_LABELS[weekday]
}

export default async function TransportPage({
  searchParams,
}: {
  searchParams: Promise<{ member?: string; ym?: string }>
}) {
  const { member, ym } = await searchParams
  const context = await requireMember()

  if (!can(context.access, 'expense.create')) redirect('/settings/no-permission')

  const today = todayInJst()
  const thisMonth = yearMonthOfDate(today) ?? { year: 2026, month: 1 }
  const target: YearMonth = parseYearMonth(ym) ?? thisMonth
  const months = recentYearMonths(thisMonth, 3)

  // 立替を代理で入れられるのは承認者（管理者）だけ
  const canEnterForOthers = can(context.access, 'expense.approve')
  const members = await listMembers(context.organizationId)
  const activeMembers = members.filter((item) => item.isActive)

  const targetMemberId =
    canEnterForOthers && member !== undefined && member !== '' ? member : context.memberId
  const targetMember = activeMembers.find((item) => item.id === targetMemberId)

  if (targetMember === undefined) {
    return (
      <main>
        <h1>交通費</h1>
        <p className="notice error">対象のメンバーが見つかりません。</p>
        <p>
          <Link href="/expenses/transport">自分の交通費に戻る</Link>
        </p>
      </main>
    )
  }

  const targetName = targetMember.displayName ?? targetMember.invitedEmail
  const range = monthRange(target)
  const usesPerformance = context.settings.performance_enabled

  const [transport, workedDays, sites, carriers] = await Promise.all([
    listTransportExpenses(context.organizationId, targetMemberId, range),
    usesPerformance
      ? listDays(context.organizationId, {
          memberId: targetMemberId,
          from: range.from,
          to: range.to,
          limit: 100,
        })
      : Promise.resolve([]),
    usesPerformance ? listSites(context.organizationId, { activeOnly: true }) : Promise.resolve([]),
    usesPerformance ? listCarriers(context.organizationId, { activeOnly: true }) : Promise.resolve([]),
  ])

  const savedByDate = new Map(transport.map((item) => [item.usedOn, item]))
  const workedByDate = new Set(workedDays.filter((item) => item.worked).map((item) => item.workDate))

  const total = daysInMonth(target.year, target.month)
  const days: TransportDay[] = []
  for (let day = 1; day <= total; day += 1) {
    const date = `${target.year}-${String(target.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    const saved = savedByDate.get(date)

    // 実績管理が有効なら、出勤した日と入力済みの日だけを出す。
    // 1 か月 31 行を全部出すと、出勤していない日まで並んで探しにくくなる。
    if (usesPerformance && !workedByDate.has(date) && saved === undefined) continue

    days.push({
      date,
      day,
      weekday: weekdayOf(date),
      worked: workedByDate.has(date),
      saved:
        saved === undefined
          ? null
          : {
              amount: saved.amount,
              status: saved.status,
              siteId: saved.siteId,
              destination: saved.destination,
              route: saved.route,
              roundTrip: saved.roundTrip,
              note: saved.note,
            },
    })
  }

  // 現場はキャリアごとに別レコードなので、どのキャリアの現場かを添えて見分けられるようにする
  const carrierName = new Map(carriers.map((item) => [item.id, item.label]))
  const siteOptions: SiteOption[] = sites.map((site) => ({
    id: site.id,
    label: `${site.name}（${carrierName.get(site.carrierId) ?? '—'}）`,
  }))

  return (
    <main>
      <div className="page-head">
        <h1>交通費</h1>
        <Link href="/expenses" className="button secondary">
          経費の一覧
        </Link>
      </div>

      <p className="muted">
        出勤した日ごとに金額を入れて、最後に 1 回保存します。
        保存したものは通常の経費として承認・精算されます。
        電車賃は領収書が出ないのが普通なので、「領収書なし」の要確認にはなりません
        （30,000 円を超える日は領収書が必要です）。
      </p>

      {canEnterForOthers && activeMembers.length > 1 && (
        <section className="panel">
          <h2>誰の交通費か</h2>
          <nav className="button-row filter-row" aria-label="メンバーの切り替え">
            {activeMembers.map((item) => (
              <Link
                key={item.id}
                href={`/expenses/transport?member=${item.id}&ym=${formatYearMonth(target)}`}
                className={item.id === targetMemberId ? 'button' : 'button secondary'}
                aria-current={item.id === targetMemberId ? 'page' : undefined}
              >
                {item.displayName ?? item.invitedEmail}
              </Link>
            ))}
          </nav>
        </section>
      )}

      <section className="panel">
        <h2>
          {targetName}さん・{target.year}年{target.month}月
        </h2>

        <nav className="button-row filter-row" aria-label="月の切り替え">
          {months.map((item) => (
            <Link
              key={formatYearMonth(item)}
              href={`/expenses/transport?member=${targetMemberId}&ym=${formatYearMonth(item)}`}
              className={
                formatYearMonth(item) === formatYearMonth(target) ? 'button' : 'button secondary'
              }
              aria-current={formatYearMonth(item) === formatYearMonth(target) ? 'page' : undefined}
            >
              {item.year}年{item.month}月
            </Link>
          ))}
        </nav>

        {days.length === 0 ? (
          <p className="muted">
            {usesPerformance
              ? 'この月はまだ実績が登録されていません。実績を登録すると、その日がここに並びます。'
              : 'この月の交通費はまだありません。'}
          </p>
        ) : (
          <TransportForm
            key={`${targetMemberId}-${formatYearMonth(target)}`}
            memberId={targetMemberId}
            days={days}
            sites={siteOptions}
          />
        )}
      </section>

      <p className="muted">
        {usesPerformance
          ? '実績を登録した日と、すでに交通費を入れた日だけが並びます。出勤していない日に交通費を入れたいときは、経費の画面から 1 件ずつ登録してください。'
          : '実績管理を使っている会社では、出勤した日だけが自動で並びます。'}
      </p>
    </main>
  )
}
