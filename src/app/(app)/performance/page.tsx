import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { formatDate } from '@/modules/invoices/domain/invoice'
import { BusinessTabs } from '@/components/business-tabs'
import { PERFORMANCE_ITEMS, ZERO_COUNTS } from '@/modules/performance/domain/performance'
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
import { describeWeekdays } from '@/modules/performance/domain/submission'
import {
  listCarriers,
  listClients,
  listDays,
  listMonthlyByMember,
  listSites,
  listSubmissionSettings,
} from '@/modules/performance/repository'
import { loadPerformanceScope, withBusiness } from '@/modules/performance/scope'
import { formatYearMonth, monthRange, parseYearMonth, recentYearMonths, yearMonthOfDate } from '@/modules/shared/domain/month'

export const metadata = { title: '自分の実績 | Company OS' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/**
 * 自分の実績の一覧。
 *
 * 【スタッフが毎日最初に開く画面】
 *   「今日の実績を登録」が最初に目に入る位置にある。
 *   自分の今月の数字と、提出していない日が分かる。
 */
export default async function PerformancePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; mode?: string; deleted?: string; b?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')

  const { month, mode: modeParam, deleted, b } = await searchParams
  const today = todayInJst()
  const scope = await loadPerformanceScope(context.organizationId, context.settings, b)
  const { business } = scope
  const { itemSet, rule } = business
  const mode = modeFor(parseProductivityMode(modeParam), rule)
  // 今月を既定にする。URL のクエリは誰でも書き換えられるので、
  // 解釈できない値は今月に倒す（空の集計を「実績 0 件」と読ませない）。
  const thisMonth = yearMonthOfDate(today) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const range = monthRange(selected)

  const canCreate = can(context.role, 'performance.create')

  const [days, monthly, carriers, sites, clients, settings] = await Promise.all([
    listDays(context.organizationId, {
      memberId: context.memberId,
      from: range.from,
      to: range.to,
      limit: 100,
    }),
    listMonthlyByMember(context.organizationId, selected, {
      memberId: context.memberId,
      businessId: scope.filterBusinessId,
    }),
    listCarriers(context.organizationId),
    listSites(context.organizationId),
    listClients(context.organizationId),
    listSubmissionSettings(context.organizationId),
  ])

  const totals = sumTotals(monthly)
  const bParam = scope.multiple ? `&b=${business.id}` : ''
  // 事業が複数あるときは、その事業の明細がある日だけを並べる
  const carrierIds = new Set(carriers.filter((carrier) => carrier.businessId === business.id).map((carrier) => carrier.id))
  const visibleDays = scope.multiple
    ? days
        .map((day) => ({ ...day, entries: day.entries.filter((entry) => carrierIds.has(entry.carrierId)) }))
        .filter((day) => day.entries.length > 0 || !day.worked)
    : days
  const mySetting = settings.find((setting) => setting.memberId === context.memberId)

  const carrierName = (id: string): string =>
    carriers.find((carrier) => carrier.id === id)?.label ?? '（不明）'
  const siteName = (id: string): string => sites.find((site) => site.id === id)?.name ?? '（不明）'
  const clientName = (id: string): string =>
    clients.find((client) => client.id === id)?.name ?? '（不明）'

  const alreadySubmittedToday = days.some((day) => day.workDate === today)

  return (
    <main>
      <div className="page-head">
        <h1>自分の実績</h1>
        {canCreate && (
          <Link href="/performance/new" className="button">
            {alreadySubmittedToday ? '別の日の実績を登録' : '今日の実績を登録'}
          </Link>
        )}
      </div>

      {/* 詳細画面での削除はここへ戻ってくる（削除した画面はもう開けないため） */}
      {deleted === '1' && (
        <p className="notice success" role="status">
          実績を削除しました。同じ日をもう一度登録できます。
        </p>
      )}

      {canCreate && !alreadySubmittedToday && (
        <p className="notice" role="status">
          本日（{formatDate(today)}）の実績はまだ提出していません。
          休みの日も「稼働なし」で提出してください。
        </p>
      )}

      {/* ── 提出義務 ─────────────────────────────────────── */}
      {mySetting === undefined ? (
        <p className="muted">
          提出設定が未設定です。提出が必要かどうかは管理者が決めます。
        </p>
      ) : mySetting.isRequired && mySetting.usesSchedule ? (
        // シフト制の人は曜日を見ない。曜日の設定を出すと「なし」などと出て混乱する
        <p className="muted">
          あなたの提出対象: <strong>出勤予定で選んだ日</strong>
          {mySetting.note !== null && `（${mySetting.note}）`}。{' '}
          <Link href="/performance/schedule">出勤予定を見る・入れる</Link>
        </p>
      ) : mySetting.isRequired ? (
        <p className="muted">
          あなたの提出対象: <strong>{describeWeekdays(mySetting.weekdays)}</strong>
          {mySetting.note !== null && `（${mySetting.note}）`}
        </p>
      ) : (
        <p className="muted">
          あなたは実績の提出対象ではありません
          {mySetting.note !== null && `（${mySetting.note}）`}。
        </p>
      )}

      <BusinessTabs
        businesses={scope.businesses}
        selectedId={business.id}
        hrefFor={(id) => withBusiness('/performance', { month: formatYearMonth(selected), mode }, id)}
      />

      {/* ── 今月の自分 ───────────────────────────────────── */}
      <section className="panel">
        <h2>
          {selected.year} 年 {selected.month} 月の自分{scope.multiple ? `（${business.name}）` : ''}
        </h2>

        {availableModes(rule).length > 1 && (
          <nav className="button-row filter-row" aria-label="生産性の表示">
            {availableModes(rule).map((item) => (
              <Link
                key={item}
                href={`/performance?month=${formatYearMonth(selected)}&mode=${item}${bParam}`}
                className={item === mode ? 'button' : 'button secondary'}
                aria-current={item === mode ? 'page' : undefined}
              >
                {productivityModeLabel(item, rule, itemSet)}
              </Link>
            ))}
          </nav>
        )}

        <div className="stat-grid">
          <div className="stat emphasise">
            <div className="stat-label">生産性（{productivityModeLabel(mode, rule, itemSet)}）</div>
            <div className="stat-value">
              {formatProductivity(productivity(totals.counts, totals.workedDays, mode, rule))}
            </div>
            <div className="stat-hint">{productivityFormula(rule, itemSet, mode)}</div>
          </div>

          <div className="stat">
            <div className="stat-label">稼働日数</div>
            <div className="stat-value">{totals.workedDays}</div>
            <div className="stat-hint">提出 {totals.submittedDays} 日</div>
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
      </section>

      {/* ── 月の切り替え ─────────────────────────────────── */}
      <nav className="button-row filter-row" aria-label="月の切り替え">
        {recentYearMonths(thisMonth, 6).map((item) => (
          <Link
            key={formatYearMonth(item)}
            href={`/performance?month=${formatYearMonth(item)}&mode=${mode}${bParam}`}
            className={formatYearMonth(item) === formatYearMonth(selected) ? 'button' : 'button secondary'}
            aria-current={formatYearMonth(item) === formatYearMonth(selected) ? 'page' : undefined}
          >
            {item.year}/{String(item.month).padStart(2, '0')}
          </Link>
        ))}
      </nav>

      {/* ── 日ごとの一覧 ─────────────────────────────────── */}
      <section className="panel">
        <h2>日ごとの実績（{visibleDays.length} 日分）</h2>

        {visibleDays.length === 0 ? (
          <p className="muted">この月の実績はまだありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>使用日</th>
                  <th>稼働</th>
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
                {visibleDays.map((day) => {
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

        <p className="muted">
          同じ日に複数の{business.levels.level3}で稼働した場合も、稼働日数は 1 日です。内訳の列に{business.levels.level3}ごとの記録が残ります。
        </p>
      </section>

      <p>
        <Link
          href={`/performance/csv?month=${formatYearMonth(selected)}&scope=mine${bParam}`}
          className="button secondary"
        >
          この月の実績を CSV で取得
        </Link>
      </p>
    </main>
  )
}
