import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Fragment } from 'react'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { formatDate } from '@/modules/invoices/domain/invoice'
import { summarizeTransportByMember } from '@/modules/expenses/domain/transport'
import { listTransportAmounts } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'
import {
  comparisonRange,
  describeComparison,
  formatMonthOverMonth,
  monthOverMonth,
  monthOverMonthTone,
} from '@/modules/performance/domain/month-over-month'
import {
  availableModes,
  caseCount,
  caseFormula,
  formatProductivity,
  modeFor,
  parseProductivityMode,
  productivity,
  productivityModeLabel,
  sumTotals,
} from '@/modules/performance/domain/productivity'
import {
  MEMBER_SORT_LABELS,
  MEMBER_SORTS,
  DEFAULT_MEMBER_SORT,
  parseMemberSort,
  sortMembers,
} from '@/modules/performance/domain/member-sort'
import { loadPerformanceScope, withBusiness } from '@/modules/performance/scope'
import {
  SUBMISSION_STATE_LABELS,
  submissionStateTone,
  submissionStatus,
  toSubmissionTargets,
  weekdayOf,
  type SubmissionException,
} from '@/modules/performance/domain/submission'
import { BOOTH_ITEMS, grandTotal, storeItems, sumByStore, type BoothItem } from '@/modules/performance/domain/store-report'
import {
  listCarriers,
  listDayRecordsInRange,
  listMonthlyByMonths,
  listSiteReports,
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
import { LineChart, Sparkline } from '@/components/line-chart'

import { DayDecisionButton } from './day-decision'
import { formatJstTime } from '@/modules/shared/domain/date-time'

export const metadata = { title: '実績の全体' }

/** 事業をまとめて見るタブの ?b= の値 */
const OVERVIEW = 'all'

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/** 'YYYY-MM-DD' の前日。 */
function previousDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  parsed.setUTCDate(parsed.getUTCDate() - 1)
  return parsed.toISOString().slice(0, 10)
}

/**
 * 実績の全体サマリーと本日の提出状況。
 *
 * 【生産性は加重平均】
 *   Σ件数 ÷ Σ稼働人日 であり、個人の生産性の単純平均ではない。
 *   稼働日数の多い人の影響が大きくなるのが正しい（1 日だけ出た人の 10.0 と
 *   20 日出た人の 2.0 を同じ重みで平均してはいけない）。画面にも注記する。
 */
/** うちブースを並べて出す項目（MNP・新規。054・ADR 0041） */
const isBooth = (item: string): item is BoothItem => (BOOTH_ITEMS as readonly string[]).includes(item)

export default async function PerformanceSummaryPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; mode?: string; b?: string; sort?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.access, 'performance.view_all')) redirect('/settings/no-permission')

  const { month, mode: modeParam, b, sort: sortParam } = await searchParams
  const today = todayInJst()
  const scope = await loadPerformanceScope(context.organizationId, context.settings, b)
  const { business } = scope
  const { itemSet, rule } = business
  const mode = modeFor(parseProductivityMode(modeParam), rule)
  // 事業が 2 つ以上あるとき、?b= が無い（または all）なら「事業をまとめて見る」タブを開く。
  // 2026-10-25 利用者の指示「全体の中にそれぞれの事業の実績の集計を入れて、タブのタイトルは自分で決めたい」
  const overview =
    scope.multiple && (b === undefined || b === OVERVIEW || !scope.businesses.some((item) => item.id === b))
  const businessId = overview ? undefined : scope.filterBusinessId
  const bParam = scope.multiple ? `&b=${overview ? OVERVIEW : business.id}` : ''
  // 社員別の表の並べ方（既定は生産性の高い順）。月・表示を切り替えても並べ方を保つ
  const sort = parseMemberSort(sortParam)
  const sortQuery = sort === DEFAULT_MEMBER_SORT ? '' : `&sort=${sort}`

  const thisMonth = yearMonthOfDate(today) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const previous = previousYearMonth(selected)

  // 月途中は前月を同じ日数で切って比べる（満月と比べると必ず悪く見える）
  const range = comparisonRange(selected, today)

  const weekday = weekdayOf(today)
  const yesterday = previousDay(today)
  const yesterdayWeekday = weekdayOf(yesterday)

  // 推移に使う月。選んでいる月が直近 6 か月の外（URL を書き換えた場合）でも
  // 当月ぶんを取りこぼさないよう、集合に足してから 1 回で取る。
  const trendMonths = recentYearMonths(thisMonth, 6)
  const neededMonths = trendMonths.some(
    (item) => item.year === selected.year && item.month === selected.month,
  )
    ? trendMonths
    : [...trendMonths, selected]

  /*
    問い合わせは 1 回の Promise.all にまとめる。
    ここを 2 段に分けると、前half が終わるまで後half が始まらず、
    往復の時間がそのまま画面が出るまでの時間に足される。
  */
  const [monthlyRows, members, currentRange, previousRange, dayRecords, settings, exceptions, transportRows] =
    await Promise.all([
      listMonthlyByMonths(context.organizationId, neededMonths, { businessId }),
      listMembers(context.organizationId),
      sumRange(
        context.organizationId,
        {
          from: `${selected.year}-${String(selected.month).padStart(2, '0')}-01`,
          to: range.currentUntil,
        },
        { businessId },
      ),
      sumRange(
        context.organizationId,
        {
          from: `${previous.year}-${String(previous.month).padStart(2, '0')}-01`,
          to: range.previousUntil,
        },
        { businessId },
      ),
      // 今日と昨日を 1 回で取る
      listDayRecordsInRange(context.organizationId, { from: yesterday, to: today }),
      listSubmissionSettings(context.organizationId),
      listSubmissionExceptionRange(context.organizationId, { from: yesterday, to: today }),
      // 社員別の表に、その月の交通費を並べる（見るだけ。入力は経費 → 交通費）
      listTransportAmounts(context.organizationId, monthRange(selected)),
    ])

  // 事業をまとめて見るタブ: 事業ごとに、その月（月の途中なら今日まで）と前月の同じ日数ぶんを集計する。
  // 事業ごとに項目や数え方が違うので、件数を事業をまたいで足さない。
  const businessStats = overview
    ? await Promise.all(
        scope.businesses.map(async (item) => {
          const [current, before] = await Promise.all([
            sumRange(
              context.organizationId,
              { from: `${selected.year}-${String(selected.month).padStart(2, '0')}-01`, to: range.currentUntil },
              { businessId: item.id },
            ),
            sumRange(
              context.organizationId,
              { from: `${previous.year}-${String(previous.month).padStart(2, '0')}-01`, to: range.previousUntil },
              { businessId: item.id },
            ),
          ])
          const itemMode = modeFor('all', item.rule)
          const now = productivity(current.counts, current.workedDays, itemMode, item.rule)
          const then = productivity(before.counts, before.workedDays, itemMode, item.rule)
          return { business: item, current, now, change: monthOverMonth(now, then) }
        }),
      )
    : []

  const activeMembers = members.filter((member) => member.isActive)
  const { targets, unset } = toSubmissionTargets(activeMembers, settings)

  const recordsOn = (date: string): Array<{ memberId: string; worked: boolean }> =>
    dayRecords.filter((row) => row.workDate === date)
  const exceptionsOn = (date: string): SubmissionException[] =>
    exceptions.filter((row) => row.workDate === date)

  const todayRecords = recordsOn(today)
  // 本日提出した時刻（分まで）。提出状況の表で、状態の下に出す
  const submittedAtToday = (memberId: string): string | null =>
    dayRecords.find((row) => row.workDate === today && row.memberId === memberId)?.submittedAt ?? null
  const yesterdayRecords = recordsOn(yesterday)
  const todayExceptions = exceptionsOn(today)
  const yesterdayExceptions = exceptionsOn(yesterday)

  // 月ごとに束ね直す（問い合わせは 1 回、束ねるのはメモリ上）
  const rowsOf = (target: { year: number; month: number }) =>
    monthlyRows
      .filter((row) => row.yearMonth.year === target.year && row.yearMonth.month === target.month)
      .map((row) => row.totals)

  const monthly = rowsOf(selected)
  // グラフは左が古い月・右が新しい月（trendMonths は新しい順なので逆にする。2026-10-28）
  const trend = [...trendMonths].reverse().map((item) => ({
    yearMonth: item,
    label: `${item.month}月`,
    rows: rowsOf(item),
  }))

  // 代わりに登録（未提出の人の行・昨日の未提出）は、実績を代わりに登録できる人だけ（047）
  const canManage = can(context.access, 'performance.proxy')

  const totals = sumTotals(monthly)
  const transport = summarizeTransportByMember(transportRows)
  const transportOf = (memberId: string): number => transport.get(memberId)?.total ?? 0
  // 合計は表に並んでいる人の分だけ（実績の無い人の交通費を足すと、行の合計と合わなくなる）
  const transportTotal = monthly.reduce((sum, row) => sum + transportOf(row.memberId), 0)
  const memberName = (memberId: string): string => {
    const member = members.find((item) => item.id === memberId)
    return member?.displayName ?? member?.invitedEmail ?? '（不明）'
  }
  // あいうえお順に使うよみ。よみがなが無い人は表示名で並べる（メンバーの画面で入れられる。044）
  const memberReading = (memberId: string): string => {
    const member = members.find((item) => item.id === memberId)
    return member?.displayNameKana ?? member?.displayName ?? member?.invitedEmail ?? ''
  }

  const currentProductivity = productivity(currentRange.counts, currentRange.workedDays, mode, rule)
  const previousProductivity = productivity(previousRange.counts, previousRange.workedDays, mode, rule)
  const change = monthOverMonth(currentProductivity, previousProductivity)

  const submission =
    weekday === null
      ? null
      : submissionStatus(targets, todayRecords, unset, weekday, todayExceptions)

  const yesterdaySubmission =
    yesterdayWeekday === null
      ? null
      : submissionStatus(targets, yesterdayRecords, unset, yesterdayWeekday, yesterdayExceptions)

  // 月ごとの集計を使うか（会社設定の「集計の区切り」。ADR 0029）
  const monthlyView = context.settings.performance_monthly_view

  // 登録者数は「その月に 1 日でも提出した人」
  const activeCount = monthly.filter((row) => row.submittedDays > 0).length

  // 店舗別（店舗の実績の数字だけで出す。個人の実績の合計は使わない。052・ADR 0039）
  const storeView =
    monthlyView && !overview && context.settings.performance_store_reports_enabled && can(context.access, 'performance.store_view')
      ? await (async () => {
          const [storeCarriers, storeSites, reports] = await Promise.all([
            listCarriers(context.organizationId, business.id === '' ? {} : { businessId: business.id }),
            listSites(context.organizationId),
            listSiteReports(context.organizationId, monthRange(selected)),
          ])
          const carrierById = new Map(storeCarriers.map((carrier) => [carrier.id, carrier]))
          const inBusiness = reports.filter((report) => carrierById.has(report.carrierId))
          const totals = sumByStore(inBusiness)
          // 有効な店舗と、この月に数字がある店舗（無効にした店舗も、数字があれば出す）
          const rows = storeSites
            .filter((site) => carrierById.has(site.carrierId) && (site.isActive || totals.has(site.id)))
            .map((site) => {
              const carrier = carrierById.get(site.carrierId)!
              return {
                id: site.id,
                name: site.name,
                carrierLabel: carrier.label,
                sortKey: `${String(carrier.sortOrder).padStart(6, '0')}|${site.name}`,
                items: storeItems(itemSet, carrier.usage),
                total: totals.get(site.id) ?? null,
              }
            })
            .sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'ja'))
          return { rows, sum: grandTotal(totals.values()) }
        })()
      : null

  return (
    <main>
      <div className="page-head">
        <h1>実績の全体</h1>
        {!overview && monthlyView && can(context.access, 'report.export') && (
          <Link
            href={`/performance/csv?month=${formatYearMonth(selected)}&scope=all${bParam}`}
            className="button secondary"
          >
            CSV で取得
          </Link>
        )}
      </div>

      {/* ── 本日の提出状況 ───────────────────────────────── */}
      <section className="panel">
        <h2>本日の提出状況（{formatDate(today)}）</h2>

        {submission === null ? (
          <p className="notice error" role="alert">
            本日の曜日を判定できませんでした。
          </p>
        ) : (
          <>
            <div className="stat-grid">
              <div className="stat emphasise">
                <div className="stat-label">未提出</div>
                <div className="stat-value">{submission.notSubmitted.length}</div>
                <div className="stat-hint">名</div>
              </div>
              <div className="stat">
                <div className="stat-label">稼働ありで提出</div>
                <div className="stat-value">{submission.submittedWorked.length}</div>
                <div className="stat-hint">名</div>
              </div>
              <div className="stat">
                <div className="stat-label">稼働なしで提出</div>
                <div className="stat-value">{submission.submittedNotWorked.length}</div>
                <div className="stat-hint">名</div>
              </div>
              <div className="stat">
                <div className="stat-label">本日の提出対象</div>
                <div className="stat-value">{submission.targetCount}</div>
                <div className="stat-hint">対象外 {submission.excluded.length} 名</div>
              </div>
            </div>

            {unset.length > 0 && (
              <p className="notice" role="status">
                提出設定が未設定のメンバーが <strong>{unset.length} 名</strong> います。
                未設定の人は提出対象になりません。
                {can(context.access, 'performance.submission') && (
                  <>
                    {' '}
                    <Link href="/performance/submission-settings">提出設定へ</Link>
                  </>
                )}
              </p>
            )}

            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>氏名</th>
                    <th>本日</th>
                    <th className="amount">稼働日数（当月）</th>
                    {!overview && <th className="amount">生産性（当月）</th>}
                    <th>備考</th>
                    {canManage && <th>操作</th>}
                  </tr>
                </thead>
                <tbody>
                  {submission.targetCount === 0 && (
                    <tr>
                      <td colSpan={6} className="muted">
                        本日の提出対象の人はいません。
                      </td>
                    </tr>
                  )}
                  {/* 対象外の人（その日にシフトが無い人など）は表に並べない。下の「▶ 本日の対象外」にたたむ（2026-12-03） */}
                  {submission.rows.filter((row) => row.state !== 'excluded').map((row) => {
                    const own = monthly.find((item) => item.memberId === row.memberId)
                    const tone = submissionStateTone(row.state)

                    return (
                      <tr
                        key={row.memberId}
                        className={
                          row.state === 'not_submitted'
                            ? 'row-unconfirmed'
                            : row.state === 'excluded'
                              ? 'inactive'
                              : undefined
                        }
                      >
                        <td>
                          <Link href={`/performance/members/${row.memberId}`}>{row.displayName}</Link>
                        </td>
                        <td>
                          <span className={tone === 'none' ? 'badge' : `badge tone-${tone}`}>
                            {SUBMISSION_STATE_LABELS[row.state]}
                          </span>
                          {submittedAtToday(row.memberId) !== null && (
                            <span className="submitted-time">
                              {formatJstTime(submittedAtToday(row.memberId))} 提出
                            </span>
                          )}
                        </td>
                        <td className="amount">{own?.workedDays ?? 0}</td>
                        {!overview && (
                          <td className="amount">
                            {formatProductivity(
                              own === undefined
                                ? null
                                : productivity(own.counts, own.workedDays, mode, rule),
                            )}
                          </td>
                        )}
                        <td>
                          <span className="muted">{row.note ?? '—'}</span>
                        </td>
                        {canManage && (
                          <td>
                            {/*
                              未提出の人は「休みだった」可能性があるのでその場で外せる。
                              対象外の人は、外したのが誤りだったときに戻せる。
                              2 つのボタンは横に並べる（縦に積むと行が倍の高さになる。2026-10-28）
                            */}
                            <div className="cell-actions">
                            {row.state === 'not_submitted' && (
                              <Link
                                href={`/performance/new?member=${row.memberId}&date=${today}`}
                                className="button secondary"
                              >
                                代わりに登録
                              </Link>
                            )}
                            {row.state === 'not_submitted' && (
                              <DayDecisionButton
                                memberId={row.memberId}
                                workDate={today}
                                decision="excluded"
                                label="この日は対象外"
                                pendingLabel="設定しています…"
                              />
                            )}
                            {row.state === 'excluded' && (
                              <DayDecisionButton
                                memberId={row.memberId}
                                workDate={today}
                                decision="required"
                                label="この日は対象"
                                pendingLabel="設定しています…"
                              />
                            )}
                            </div>
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/*
              対象外の人はふだん見る必要がない（2026-12-03 利用者の要望「シフトがない人を一覧に出さないで」）。
              ただ、外したのが誤りだったときに「この日は対象」で戻せるよう、たたんで残す。
            */}
            {submission.excluded.length > 0 && (
              <details className="more">
                <summary>本日の対象外（{submission.excluded.length} 名）</summary>
                <div className="stack" style={{ marginTop: 16 }}>
                  <ul className="plain-list">
                    {submission.excluded.map((row) => (
                      <li key={row.memberId} className="row-actions">
                        <Link href={`/performance/members/${row.memberId}`}>{row.displayName}</Link>
                        {row.note !== null && row.note !== '' && <span className="muted">{row.note}</span>}
                        {canManage && (
                          <DayDecisionButton
                            memberId={row.memberId}
                            workDate={today}
                            decision="required"
                            label="この日は対象"
                            pendingLabel="設定しています…"
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="hint">
                    出勤予定が無い日・提出しない曜日・「この日は対象外」にした人です。出てもらった日は「この日は対象」で提出対象に戻せます。
                  </p>
                </div>
              </details>
            )}

            {yesterdaySubmission !== null && yesterdaySubmission.notSubmitted.length > 0 && (
              <details className="more">
                <summary>
                  昨日（{formatDate(yesterday)}）の未提出（{yesterdaySubmission.notSubmitted.length} 名）
                </summary>
                <div className="stack" style={{ marginTop: 16 }}>
                  {canManage ? (
                    <ul className="plain-list">
                      {yesterdaySubmission.notSubmitted.map((row) => (
                        <li key={row.memberId} className="row-actions">
                          <span>{row.displayName}</span>
                          <Link
                            href={`/performance/new?member=${row.memberId}&date=${yesterday}`}
                            className="button secondary"
                          >
                            代わりに登録
                          </Link>
                          <DayDecisionButton
                            memberId={row.memberId}
                            workDate={yesterday}
                            decision="excluded"
                            label="この日は対象外"
                            pendingLabel="設定しています…"
                          />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">
                      {yesterdaySubmission.notSubmitted.map((row) => row.displayName).join('、')}
                    </p>
                  )}
                  <p className="hint">
                    本人は 3 日以内なら自分で登録できます。それより前の分は「代わりに登録」から管理者が登録してください。
                    休みだった日は「この日は対象外」にすると未提出から外れます（実績の集計は変わりません）。
                  </p>
                </div>
              </details>
            )}
          </>
        )}
        <p className="muted">
          過去の日の提出・未提出・遅れは <Link href="/performance/submissions">提出履歴</Link> で月ごとに見られます。
        </p>
      </section>

      {/* 月ごとの集計を使わない会社では、ここから下（月の数字・推移・社員別）を出さない（ADR 0029） */}
      {monthlyView && (
      <>
      {/* ── 月の切り替えと表示モード ─────────────────────── */}
      <BusinessTabs
        businesses={scope.businesses}
        selectedId={business.id}
        hrefFor={(id) =>
          withBusiness(
            '/performance/summary',
            { month: formatYearMonth(selected), mode, sort: sort === DEFAULT_MEMBER_SORT ? undefined : sort },
            id,
          )
        }
        lead={{
          href: withBusiness('/performance/summary', { month: formatYearMonth(selected) }, OVERVIEW),
          label: context.settings.performance_overview_label,
          current: overview,
        }}
      />

      {!overview && availableModes(rule).length > 1 && (
        <nav className="button-row filter-row" aria-label="生産性の表示">
          {availableModes(rule).map((item) => (
            <Link
              key={item}
              href={`/performance/summary?month=${formatYearMonth(selected)}&mode=${item}${bParam}${sortQuery}`}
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
            href={`/performance/summary?month=${formatYearMonth(item)}&mode=${mode}${bParam}${sortQuery}`}
            className={
              formatYearMonth(item) === formatYearMonth(selected) ? 'button' : 'button secondary'
            }
            aria-current={formatYearMonth(item) === formatYearMonth(selected) ? 'page' : undefined}
          >
            {item.year}/{String(item.month).padStart(2, '0')}
          </Link>
        ))}
      </nav>

      {/* ── 事業ごとのまとめ（事業をまとめて見るタブ） ────────── */}
      {overview && (
        <section className="panel">
          <h2>
            {selected.year} 年 {selected.month} 月の事業ごとのまとめ
          </h2>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>事業</th>
                  <th className="amount">稼働人日</th>
                  <th className="amount">案件数</th>
                  <th className="amount">生産性</th>
                  <th className="amount">前月比</th>
                  <th>項目ごとの件数</th>
                </tr>
              </thead>
              <tbody>
                {businessStats.map(({ business: item, current, now, change: itemChange }) => {
                  const tone = monthOverMonthTone(itemChange)
                  return (
                    <tr key={item.id}>
                      <td>
                        <Link
                          href={withBusiness('/performance/summary', { month: formatYearMonth(selected) }, item.id)}
                        >
                          {item.name}
                        </Link>
                      </td>
                      <td className="amount">{current.workedDays}</td>
                      <td className="amount">{caseCount(current.counts, item.rule)}</td>
                      <td className="amount">{formatProductivity(now)}</td>
                      <td className="amount">
                        <span
                          className={tone === 'none' ? undefined : `badge tone-${tone === 'green' ? 'green' : 'red'}`}
                        >
                          {formatMonthOverMonth(itemChange)}
                        </span>
                      </td>
                      <td>
                        <span className="muted">
                          {item.itemSet.visible
                            .map((slot) => `${item.itemSet.labels[slot]} ${current.counts[slot]}`)
                            .join(' ／ ')}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="hint">
            稼働人日は、その事業の実績を登録した「人 × 日」です。同じ日に 2 つの事業で働いた人は両方に数えるため、
            事業をまたいで足した数は全体の稼働日数と一致しません。生産性・案件数は事業ごとの数え方で出しています。
            前月比は{describeComparison(selected, range)}。事業の名前を押すと、その事業の詳しい集計（社員別・推移）が開きます。
          </p>
        </section>
      )}

      {/* ── 全体サマリー（事業ごとのタブ。ここから下は選んだ事業の集計） ── */}
      {!overview && (
        <>
      <section className="panel">
        <h2>
          {selected.year} 年 {selected.month} 月のまとめ{scope.multiple ? `（${business.name}）` : ''}
        </h2>

        <div className="stat-grid">
          <div className="stat emphasise">
            <div className="stat-label">平均生産性（{productivityModeLabel(mode, rule, itemSet)}）</div>
            <div className="stat-value">
              {formatProductivity(productivity(totals.counts, totals.workedDays, mode, rule))}
            </div>
            <div className="stat-hint">全件数 ÷ 全稼働人日</div>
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
            <div className="stat-hint">{describeComparison(selected, range)}</div>
          </div>

          <div className="stat">
            <div className="stat-label">登録者数</div>
            <div className="stat-value">{activeCount}</div>
            <div className="stat-hint">この月に提出した人</div>
          </div>

          <div className="stat">
            <div className="stat-label">稼働日数合計</div>
            <div className="stat-value">{totals.workedDays}</div>
            <div className="stat-hint">人日</div>
          </div>

          <div className="stat">
            <div className="stat-label">案件数</div>
            <div className="stat-value">{caseCount(totals.counts, rule)}</div>
            <div className="stat-hint">{caseFormula(rule, itemSet)}</div>
          </div>

          {itemSet.visible.map((item) => (
            <div className="stat" key={item}>
              <div className="stat-label">{itemSet.labels[item]}</div>
              <div className="stat-value">{totals.counts[item]}</div>
            </div>
          ))}
        </div>

        <p className="hint">
          平均生産性は「全員の件数の合計 ÷ 全員の稼働人日の合計」です（加重平均）。
          一人ひとりの生産性を単純に平均した値ではないため、稼働日数の多い人の影響が大きくなります。
        </p>

        {change === null && (
          <p className="hint">
            前月の実績がないため前月比は出せません（運用を始めた月は比較対象がありません）。
          </p>
        )}
      </section>

      {/* ── 推移 ─────────────────────────────────────────── */}
      <section className="panel">
        <h2>生産性の推移（直近 6 か月）</h2>

        <LineChart
          series={[
            {
              name: '全体の平均',
              points: trend.map((item) => ({
                label: item.label,
                value:
                  item.rows.length === 0
                    ? null
                    : (() => {
                        const sum = sumTotals(item.rows)
                        return productivity(sum.counts, sum.workedDays, mode, rule)
                      })(),
              })),
            },
          ]}
          valueLabel={`生産性（${productivityModeLabel(mode, rule, itemSet)}）`}
          format={(value) => value.toFixed(1)}
        />

        <p className="hint">
          人ごとの推移は、下の「社員別」の表に小さな折れ線で並べています。
          人数ぶんの線をこのグラフに重ねると、誰の線か分からなくなるためです。
        </p>
      </section>

      {/* ── 社員別 ───────────────────────────────────────── */}
      <section className="panel" id="members">
        <h2>社員別（{monthly.length} 名）</h2>

        {monthly.length > 1 && (
          <nav className="button-row filter-row member-sort" aria-label="社員の並べ方">
            {MEMBER_SORTS.map((item) => (
              <Link
                key={item}
                href={`/performance/summary?month=${formatYearMonth(selected)}&mode=${mode}${bParam}${
                  item === DEFAULT_MEMBER_SORT ? '' : `&sort=${item}`
                }#members`}
                className={item === sort ? 'button' : 'button secondary'}
                aria-current={item === sort ? 'page' : undefined}
                scroll={false}
              >
                {MEMBER_SORT_LABELS[item]}
              </Link>
            ))}
          </nav>
        )}

        {monthly.length === 0 ? (
          <p className="muted">この月の実績はまだありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>氏名</th>
                  <th className="amount">稼働日数</th>
                  <th className="amount">提出日数</th>
                  <th className="amount">生産性</th>
                  <th className="amount">案件数</th>
                  {itemSet.visible.map((item) => (
                    <th key={item} className="amount">
                      {itemSet.labels[item]}
                    </th>
                  ))}
                  <th className="amount">交通費（月の累計）</th>
                  <th>推移（6 か月）</th>
                </tr>
              </thead>
              <tbody>
                {sortMembers(monthly, sort, (row) => ({
                  reading: memberReading(row.memberId),
                  productivity: productivity(row.counts, row.workedDays, mode, rule),
                  cases: caseCount(row.counts, rule),
                  workedDays: row.workedDays,
                })).map((row) => (
                    <tr key={row.memberId}>
                      <td>
                        <Link href={`/performance/members/${row.memberId}`}>
                          {memberName(row.memberId)}
                        </Link>
                      </td>
                      <td className="amount">{row.workedDays}</td>
                      <td className="amount">{row.submittedDays}</td>
                      <td className="amount">
                        {formatProductivity(productivity(row.counts, row.workedDays, mode, rule))}
                      </td>
                      <td className="amount">{caseCount(row.counts, rule)}</td>
                      {itemSet.visible.map((item) => (
                        <td key={item} className="amount">
                          {row.counts[item]}
                        </td>
                      ))}
                      <td className="amount">{YEN.format(transportOf(row.memberId))}</td>
                      <td>
                        <Sparkline
                          label={`${memberName(row.memberId)} の生産性の推移`}
                          points={trend.map((item) => {
                            const own = item.rows.filter(
                              (monthlyRow) => monthlyRow.memberId === row.memberId,
                            )
                            return {
                              label: item.label,
                              value:
                                own.length === 0
                                  ? null
                                  : (() => {
                                      const sum = sumTotals(own)
                                      return productivity(sum.counts, sum.workedDays, mode, rule)
                                    })(),
                            }
                          })}
                        />
                      </td>
                    </tr>
                  ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>合計</td>
                  <td className="amount">{totals.workedDays}</td>
                  <td className="amount">{totals.submittedDays}</td>
                  <td className="amount">
                    {formatProductivity(productivity(totals.counts, totals.workedDays, mode, rule))}
                  </td>
                  <td className="amount">{caseCount(totals.counts, rule)}</td>
                  {itemSet.visible.map((item) => (
                    <td key={item} className="amount">
                      {totals.counts[item]}
                    </td>
                  ))}
                  <td className="amount">{YEN.format(transportTotal)}</td>
                  {/* 合計のスパークラインは出さない（上のグラフが同じものを大きく出している） */}
                  <td />
                </tr>
              </tfoot>
            </table>
            <p className="hint">
              交通費は、その月に申請済み・承認済み・精算済みの合計です（下書き・差戻し・却下は数えません）。
              日ごとの交通費は、各自が 経費 →「交通費」で入れます。
            </p>
          </div>
        )}
      </section>

      {/* ── 店舗別（店舗の実績。052・ADR 0039） ─────────────── */}
      {storeView !== null && (
        <section className="panel" id="stores">
          <h2>
            {business.levels.level3}別（{storeView.rows.length}）
          </h2>
          <p className="muted">
            「店舗の実績」で入れた数字です（個人の実績の合計ではありません）。入れた日数は、その月に店舗の実績を入れた日の数です。
            うちブースは全体に含まれる数です（足し合わせていません）。
          </p>
          {storeView.rows.length === 0 ? (
            <p className="muted">{business.levels.level3}がまだありません。</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{business.levels.level3}</th>
                    <th className="amount">入れた日数</th>
                    <th className="amount">案件数</th>
                    {itemSet.visible.map((item) => (
                      <Fragment key={item}>
                        <th className="amount">{itemSet.labels[item]}</th>
                        {isBooth(item) && <th className="amount">うちブース</th>}
                      </Fragment>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {storeView.rows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        {row.name}
                        <span className="muted">（{row.carrierLabel}）</span>
                      </td>
                      <td className="amount">{row.total?.days ?? 0}</td>
                      <td className="amount">{row.total === null ? '—' : caseCount(row.total.counts, rule)}</td>
                      {itemSet.visible.map((item) => (
                        <Fragment key={item}>
                          <td className="amount">
                            {!row.items.includes(item) ? '' : row.total === null ? '—' : row.total.counts[item]}
                          </td>
                          {isBooth(item) && (
                            <td className="amount muted">
                              {!row.items.includes(item) ? '' : row.total === null ? '—' : row.total.booth[item]}
                            </td>
                          )}
                        </Fragment>
                      ))}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th>合計</th>
                    <td className="amount">{storeView.sum.days}</td>
                    <td className="amount">{caseCount(storeView.sum.counts, rule)}</td>
                    {itemSet.visible.map((item) => (
                      <Fragment key={item}>
                        <td className="amount">{storeView.sum.counts[item]}</td>
                        {isBooth(item) && <td className="amount muted">{storeView.sum.booth[item]}</td>}
                      </Fragment>
                    ))}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {can(context.access, 'performance.create') && (
            <p className="muted">
              <Link href="/performance/store-report">店舗の実績を入れる</Link>
            </p>
          )}
        </section>
      )}
        </>
      )}
      </>
      )}

      {!monthlyView && context.settings.performance_weekly_view && (
        <section className="panel">
          <h2>集計</h2>
          <p className="muted">
            この会社は週ごとに集計します（会社設定 →「実績」の「集計の区切り」）。件数と生産性は{' '}
            <Link href="/performance/weekly">週次</Link> で見られます。
          </p>
        </section>
      )}
    </main>
  )
}

const YEN = new Intl.NumberFormat('ja-JP')

