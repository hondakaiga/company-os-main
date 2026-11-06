import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { summarizeTransportByMember } from '@/modules/expenses/domain/transport'
import { listTransportAmounts } from '@/modules/expenses/repository'
import { formatDate } from '@/modules/invoices/domain/invoice'
import { listMembers } from '@/modules/members/repository'
import {
  comparisonRange,
  describeComparison,
  formatMonthOverMonth,
  monthOverMonth,
  monthOverMonthTone,
} from '@/modules/performance/domain/month-over-month'
import { PERFORMANCE_ITEMS, ZERO_COUNTS, addCounts } from '@/modules/performance/domain/performance'
import {
  availableModes,
  caseCount,
  caseFormula,
  formatProductivity,
  modeFor,
  parseProductivityMode,
  productivity,
  productivityFormula,
  productivityModeLabel,
  sumTotals,
} from '@/modules/performance/domain/productivity'
import { loadPerformanceScope, withBusiness } from '@/modules/performance/scope'
import { buildMonthCalendar } from '@/modules/performance/domain/calendar'
import { describeWeekdays } from '@/modules/performance/domain/submission'
import {
  listCarriers,
  listClients,
  listDays,
  listMonthlyByMonths,
  listSites,
  listSubmissionExceptionRange,
  listSubmissionSettings,
  sumRange,
} from '@/modules/performance/repository'
import {
  formatYearMonth,
  monthRange,
  parseYearMonth,
  previousYearMonth,
  recentYearMonths,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'

import { BusinessTabs } from '@/components/business-tabs'
import { LineChart } from '@/components/line-chart'
import { MonthCalendarTable } from '@/components/month-calendar'
import { formatJstShortMinute } from '@/modules/shared/domain/date-time'

export const metadata = { title: '登録者別の実績' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/** 登録者 1 人の月次履歴と日ごとの実績。 */
export default async function PerformanceMemberPage({
  params,
  searchParams,
}: {
  params: Promise<{ memberId: string }>
  searchParams: Promise<{ month?: string; mode?: string; b?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.access, 'performance.view_all')) redirect('/settings/no-permission')

  const { memberId } = await params
  const { month, mode: modeParam, b } = await searchParams

  const today = todayInJst()
  const scope = await loadPerformanceScope(context.organizationId, context.settings, b)
  const { business } = scope
  const { itemSet, rule } = business
  const businessId = scope.filterBusinessId
  const bParam = scope.multiple ? `&b=${business.id}` : ''
  const mode = modeFor(parseProductivityMode(modeParam), rule)
  const thisMonth = yearMonthOfDate(today) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const previous = previousYearMonth(selected)
  const range = monthRange(selected)
  const comparison = comparisonRange(selected, today)

  const trendMonths = recentYearMonths(thisMonth, 6)

  /*
    問い合わせは 1 回の Promise.all にまとめる。
    メンバーの確認のために先に 1 回待つと、その往復ぶんだけ画面が遅れる。
    知らない memberId かどうかは、返ってきてから確かめれば足りる。
  */
  const [members, days, carriers, sites, clients, settings, currentRange, previousRange, monthlyRows, exceptions, transportRows] =
    await Promise.all([
      listMembers(context.organizationId),
      listDays(context.organizationId, {
        memberId,
        from: range.from,
        to: range.to,
        limit: 100,
      }),
      listCarriers(context.organizationId),
      listSites(context.organizationId),
      listClients(context.organizationId),
      listSubmissionSettings(context.organizationId),
      sumRange(
        context.organizationId,
        { from: range.from, to: comparison.currentUntil },
        { memberId, businessId },
      ),
      sumRange(
        context.organizationId,
        {
          from: `${previous.year}-${String(previous.month).padStart(2, '0')}-01`,
          to: comparison.previousUntil,
        },
        { memberId, businessId },
      ),
      // 直近 6 か月を 1 回で取る（月ごとに取ると往復が 6 倍になる）。
      // 全員ぶんを取り、本人の行と全体の平均をこの 1 組から作る。
      listMonthlyByMonths(context.organizationId, trendMonths, { businessId }),
      listSubmissionExceptionRange(context.organizationId, { from: range.from, to: range.to }),
      listTransportAmounts(context.organizationId, range, { memberId }),
    ])

  const carrierIds = new Set(
    carriers.filter((carrier) => carrier.businessId === business.id).map((carrier) => carrier.id),
  )
  const member = members.find((item) => item.id === memberId)
  const transport = summarizeTransportByMember(transportRows).get(memberId) ?? { total: 0, days: 0 }
  if (member === undefined) notFound()

  const history = trendMonths.map((item) => ({
    yearMonth: item,
    allRows: monthlyRows
      .filter((row) => row.yearMonth.year === item.year && row.yearMonth.month === item.month)
      .map((row) => row.totals),
  }))

  const displayName = member.displayName ?? member.invitedEmail
  const setting = settings.find((item) => item.memberId === memberId)

  const carrierName = (id: string): string =>
    carriers.find((carrier) => carrier.id === id)?.label ?? '（不明）'
  const siteName = (id: string): string => sites.find((site) => site.id === id)?.name ?? '（不明）'
  const clientName = (id: string): string =>
    clients.find((client) => client.id === id)?.name ?? '（不明）'

  const currentProductivity = productivity(currentRange.counts, currentRange.workedDays, mode, rule)

  // 月次履歴（本人ぶん）。表とグラフは同じこの配列から作る。
  const history6 = history.map(({ yearMonth, allRows }) => {
    const mine = allRows.filter((row) => row.memberId === memberId)
    return {
      yearMonth,
      label: `${yearMonth.month}月`,
      mine: sumTotals(mine),
      all: sumTotals(allRows),
      hasMine: mine.length > 0,
      hasAll: allRows.length > 0,
    }
  })

  // 実績が無い月は null。0 にすると「成果が 0 だった月」に見えてしまう。
  // グラフは左が古い月・右が新しい月（表は新しい順のまま。2026-10-28）
  const chronological = [...history6].reverse()
  const mineSeries = chronological.map((row) => ({
    label: row.label,
    value: row.hasMine ? productivity(row.mine.counts, row.mine.workedDays, mode, rule) : null,
  }))
  const allSeries = chronological.map((row) => ({
    label: row.label,
    value: row.hasAll ? productivity(row.all.counts, row.all.workedDays, mode, rule) : null,
  }))

  // カレンダー。提出義務の判定は提出状況の画面と同じ順序で行う。
  const calendar = buildMonthCalendar({
    year: selected.year,
    month: selected.month,
    today,
    setting:
      setting === undefined
        ? null
        : {
            isRequired: setting.isRequired,
            weekdays: setting.weekdays,
            usesSchedule: setting.usesSchedule,
          },
    exceptions: new Map(
      exceptions
        .filter((item) => item.memberId === memberId)
        .map((item) => [item.workDate, { memberId: item.memberId, isRequired: item.isRequired, note: item.note }]),
    ),
    days: days.map((day) => ({
      workDate: day.workDate,
      worked: day.worked,
      dayId: day.id,
      caseCount: caseCount(
        day.entries
          .filter((entry) => !scope.multiple || carrierIds.has(entry.carrierId))
          .reduce((acc, entry) => addCounts(acc, entry.counts), { ...ZERO_COUNTS }),
        rule,
      ),
      entryCount: day.entries.length,
    })),
  })
  const change = monthOverMonth(
    currentProductivity,
    productivity(previousRange.counts, previousRange.workedDays, mode, rule),
  )

  return (
    <main>
      <div className="page-head">
        <h1>{displayName} の実績</h1>
        <div className="button-row">
          {/* 本人が出し忘れた日を、管理者が代わりに登録する（本人は 3 日前までしか登録できない） */}
          {can(context.access, 'performance.manage') && (
            <Link href={`/performance/new?member=${memberId}`} className="button">
              代わりに登録
            </Link>
          )}
          <Link href="/performance/summary" className="button secondary">
            全体へ戻る
          </Link>
        </div>
      </div>

      <p className="muted">
        提出対象:{' '}
        {setting === undefined
          ? '未設定'
          : !setting.isRequired
            ? '対象外'
            : setting.usesSchedule
              ? '出勤予定で選んだ日'
              : describeWeekdays(setting.weekdays)}
        {setting?.note !== null && setting?.note !== undefined && `（${setting.note}）`}
      </p>

      <BusinessTabs
        businesses={scope.businesses}
        selectedId={business.id}
        hrefFor={(id) => withBusiness(`/performance/members/${memberId}`, { month: formatYearMonth(selected), mode }, id)}
      />

      {availableModes(rule).length > 1 && (
        <nav className="button-row filter-row" aria-label="生産性の表示">
          {availableModes(rule).map((item) => (
            <Link
              key={item}
              href={`/performance/members/${memberId}?month=${formatYearMonth(selected)}&mode=${item}${bParam}`}
              className={item === mode ? 'button' : 'button secondary'}
              aria-current={item === mode ? 'page' : undefined}
            >
              {productivityModeLabel(item, rule, itemSet)}
            </Link>
          ))}
        </nav>
      )}

      <nav className="button-row filter-row" aria-label="月の切り替え">
        {recentYearMonths(thisMonth, 6).map((item) => (
          <Link
            key={formatYearMonth(item)}
            href={`/performance/members/${memberId}?month=${formatYearMonth(item)}&mode=${mode}${bParam}`}
            className={
              formatYearMonth(item) === formatYearMonth(selected) ? 'button' : 'button secondary'
            }
            aria-current={formatYearMonth(item) === formatYearMonth(selected) ? 'page' : undefined}
          >
            {item.year}/{String(item.month).padStart(2, '0')}
          </Link>
        ))}
      </nav>

      {/* ── 当月 ─────────────────────────────────────────── */}
      <section className="panel">
        <h2>
          {selected.year} 年 {selected.month} 月
        </h2>

        <div className="stat-grid">
          <div className="stat emphasise">
            <div className="stat-label">生産性（{productivityModeLabel(mode, rule, itemSet)}）</div>
            <div className="stat-value">{formatProductivity(currentProductivity)}</div>
            <div className="stat-hint">{productivityFormula(rule, itemSet, mode)}</div>
          </div>

          <div className="stat">
            <div className="stat-label">前月比</div>
            <div className="stat-value">
              <span
                className={
                  monthOverMonthTone(change) === 'none'
                    ? undefined
                    : `badge tone-${monthOverMonthTone(change) === 'green' ? 'green' : 'red'}`
                }
              >
                {formatMonthOverMonth(change)}
              </span>
            </div>
            <div className="stat-hint">{describeComparison(selected, comparison)}</div>
          </div>

          <div className="stat">
            <div className="stat-label">稼働日数</div>
            <div className="stat-value">{currentRange.workedDays}</div>
            <div className="stat-hint">提出 {currentRange.submittedDays} 日</div>
          </div>

          <div className="stat">
            <div className="stat-label">案件数</div>
            <div className="stat-value">{caseCount(currentRange.counts, rule)}</div>
            <div className="stat-hint">{caseFormula(rule, itemSet)}</div>
          </div>

          {itemSet.visible.map((item) => (
            <div className="stat" key={item}>
              <div className="stat-label">{itemSet.labels[item]}</div>
              <div className="stat-value">{currentRange.counts[item]}</div>
            </div>
          ))}

          {/* 交通費（見るだけ）。申請済み以降のものだけを数える */}
          <div className="stat">
            <div className="stat-label">交通費（月の累計）</div>
            <div className="stat-value">{YEN.format(transport.total)}</div>
            <div className="stat-hint">{transport.days} 日分</div>
          </div>
        </div>
      </section>

      {/* ── 月間カレンダー ───────────────────────────────── */}
      <section className="panel">
        <h2>
          {selected.month} 月のカレンダー
        </h2>
        <p className="muted">
          提出した日・休みの日・出していない日が一目で分かります。記録がある日は押すと詳細へ移動します。
        </p>
        <MonthCalendarTable
          calendar={calendar}
          caption={`${displayName} の ${selected.year} 年 ${selected.month} 月の提出状況`}
        />
      </section>

      {/* ── 月次履歴 ─────────────────────────────────────── */}
      <section className="panel">
        <h2>月次の推移（直近 6 か月）</h2>

        <LineChart
          series={[
            { name: `${displayName} の生産性`, points: mineSeries },
            { name: '全体の平均', points: allSeries, context: true },
          ]}
          valueLabel={`生産性（${productivityModeLabel(mode, rule, itemSet)}）`}
          format={(value) => value.toFixed(1)}
        />

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>年月</th>
                <th className="amount">稼働日数</th>
                <th className="amount">生産性</th>
                <th className="amount">案件数</th>
                {itemSet.visible.map((item) => (
                  <th key={item} className="amount">
                    {itemSet.labels[item]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history6.map(({ yearMonth, mine: totals }) => {
                const isSelected = formatYearMonth(yearMonth) === formatYearMonth(selected)

                return (
                  <tr key={formatYearMonth(yearMonth)} className={isSelected ? undefined : 'inactive'}>
                    <td>
                      <Link
                        href={`/performance/members/${memberId}?month=${formatYearMonth(yearMonth)}&mode=${mode}${bParam}`}
                      >
                        {yearMonth.year}/{String(yearMonth.month).padStart(2, '0')}
                      </Link>
                    </td>
                    <td className="amount">{totals.workedDays}</td>
                    <td className="amount">
                      {formatProductivity(productivity(totals.counts, totals.workedDays, mode, rule))}
                    </td>
                    <td className="amount">{caseCount(totals.counts, rule)}</td>
                    {itemSet.visible.map((item) => (
                      <td key={item} className="amount">
                        {totals.counts[item]}
                      </td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <p className="muted">
          運用を始める前の月は実績がありません（過去のデータは移行していないため）。
        </p>
      </section>

      {/* ── 日ごと ───────────────────────────────────────── */}
      <section className="panel">
        <h2>
          {selected.month} 月の日ごとの実績（{days.length} 日分）
        </h2>

        {days.length === 0 ? (
          <p className="muted">この月の実績はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>使用日</th>
                  <th>稼働</th>
                  <th>提出</th>
                  <th>内訳</th>
                  {itemSet.visible.map((item) => (
                    <th key={item} className="amount">
                      {itemSet.labels[item]}
                    </th>
                  ))}
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {days.map((rawDay) => {
                  // 事業が複数あるときは、その事業の明細だけを数える
                  const day = scope.multiple
                    ? { ...rawDay, entries: rawDay.entries.filter((entry) => carrierIds.has(entry.carrierId)) }
                    : rawDay
                  const dayTotals = day.entries.reduce(
                    (acc, entry) => {
                      for (const item of PERFORMANCE_ITEMS) acc[item] += entry.counts[item]
                      return acc
                    },
                    { ...ZERO_COUNTS },
                  )

                  return (
                    <tr key={day.id}>
                      <td>{formatDate(day.workDate)}</td>
                      <td>
                        {day.worked ? (
                          <span className="badge tone-green">稼働あり</span>
                        ) : (
                          <span className="badge">稼働なし</span>
                        )}
                      </td>
                      {/* 提出した時刻（分まで。2026-11-06 利用者の指示） */}
                      <td className="nowrap">{formatJstShortMinute(day.createdAt)}</td>
                      <td>
                        {day.entries.length === 0 ? (
                          <span className="muted">—</span>
                        ) : (
                          <span className="muted">
                            {day.entries
                              .map(
                                (entry) =>
                                  // クライアントは記録した明細だけ出す（記録しない会社では空）
                                  [carrierName(entry.carrierId), siteName(entry.siteId)]
                                    .concat(entry.clientId === '' ? [] : [clientName(entry.clientId)])
                                    .join(' / '),
                              )
                              .join('、')}
                          </span>
                        )}
                      </td>
                      {itemSet.visible.map((item) => (
                        <td key={item} className="amount">
                          {dayTotals[item]}
                        </td>
                      ))}
                      <td>
                        <Link href={`/performance/${day.id}`} className="button secondary">
                          詳細
                        </Link>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  )
}

const YEN = new Intl.NumberFormat('ja-JP')
