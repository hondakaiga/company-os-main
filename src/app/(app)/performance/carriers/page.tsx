import Link from 'next/link'
import { redirect } from 'next/navigation'

import { BusinessTabs } from '@/components/business-tabs'
import { LineChart } from '@/components/line-chart'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import {
  groupBy,
  sortByTotal,
  sumCounts,
  type BreakdownRow,
} from '@/modules/performance/domain/breakdown'
import {
  comparisonRange,
  describeComparison,
  formatMonthOverMonth,
  monthOverMonth,
  monthOverMonthTone,
} from '@/modules/performance/domain/month-over-month'
import { breakdownTitle } from '@/modules/performance/domain/business'
import { usedItems, type PerformanceCounts, type PerformanceItem } from '@/modules/performance/domain/performance'
import { caseCount as countCases, caseFormula } from '@/modules/performance/domain/productivity'
import { loadPerformanceScope, withBusiness } from '@/modules/performance/scope'
import {
  listCarriers,
  listClients,
  listMonthlyBreakdown,
  listSites,
} from '@/modules/performance/repository'
import {
  formatYearMonth,
  parseYearMonth,
  previousYearMonth,
  recentYearMonths,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'

export const metadata = { title: '内訳の実績' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/**
 * キャリア別の実績。
 *
 * 【なぜキャリアを軸にした画面が要るか】
 *   社員別の画面は「誰が頑張ったか」を見る。キャリア別は「どの商材が動いたか」を見る。
 *   クライアントとの交渉も、現場の配置も、キャリア単位で決まる。
 *
 * 【生産性（割り算）を出さない】
 *   稼働人日は「人 × 日」で数えるため、1 日に 2 キャリアで稼働した人を
 *   キャリアごとに 1 人日と数えると、合計が実際の稼働日数を超える。
 *   キャリア別に意味のある分母が決まっていないので、件数だけを出す。
 *   移植元の数字と突き合わせて分母が確定したら足す。
 *
 * 【扱う項目はキャリアの設定から決める】
 *   「KDDI と SoftBank だけクレカ・でんき・光がある」と書かないこと。
 *   会社によってキャリアの構成も扱う商材も違う。設定（uses_*）だけを見る。
 */
export default async function CarrierPerformancePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; carrier?: string; b?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  // 会社設定の「集計の区切り」で使わないことにした集計（ADR 0029）
  if (!context.settings.performance_monthly_view) redirect('/performance/summary')
  if (!can(context.access, 'performance.view_all')) redirect('/settings/no-permission')

  const { month, carrier: carrierParam, b } = await searchParams
  const scope = await loadPerformanceScope(context.organizationId, context.settings, b)
  const { business } = scope
  const { itemSet, rule, levels } = business
  const caseCount = (counts: PerformanceCounts): number => countCases(counts, rule)
  const title = `${breakdownTitle(levels)}の実績`

  const today = todayInJst()
  const thisMonth = yearMonthOfDate(today) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const previous = previousYearMonth(selected)
  const comparison = comparisonRange(selected, today)

  const months = recentYearMonths(thisMonth, 6)

  // クライアント（発注元）を記録する会社か（会社設定）。記録しない会社ではクライアント別の表を出さない
  const useClients = context.settings.performance_client_enabled

  const [carriers, sites, clients, breakdown] = await Promise.all([
    listCarriers(context.organizationId, { businessId: business.id === '' ? undefined : business.id }),
    listSites(context.organizationId),
    useClients ? listClients(context.organizationId) : Promise.resolve([]),
    // 推移と当月・前月を 1 回でまとめて取る。
    // 月ごとに問い合わせを分けると、6 か月ぶんで往復が 6 倍になる。
    listMonthlyBreakdown(context.organizationId, [...months, previous]),
  ])

  const activeCarriers = carriers.filter((item) => item.isActive)
  const tabs = activeCarriers.length > 0 ? activeCarriers : carriers

  // 指定が無い、または知らない ID のときは先頭のキャリアに倒す
  const current = tabs.find((item) => item.id === carrierParam) ?? tabs[0]

  const carrierName = (id: string): string =>
    carriers.find((item) => item.id === id)?.label ?? '（不明）'
  const siteName = (id: string): string => sites.find((item) => item.id === id)?.name ?? '（不明）'
  const clientName = (id: string): string =>
    id === ''
      ? '（クライアントなし）'
      : (clients.find((item) => item.id === id)?.name ?? '（不明）')

  const href = (target: { year: number; month: number }, carrierId: string): string =>
    `/performance/carriers?month=${formatYearMonth(target)}&carrier=${carrierId}${scope.multiple ? `&b=${business.id}` : ''}`
  const tabsNav = (
    <BusinessTabs
      businesses={scope.businesses}
      selectedId={business.id}
      hrefFor={(id) => withBusiness('/performance/carriers', { month: formatYearMonth(selected) }, id)}
    />
  )

  if (current === undefined) {
    return (
      <main>
        <h1>{title}</h1>
        {tabsNav}
        <p className="notice" role="status">
          {levels.level1}がまだ登録されていません。 <Link href="/settings/performance">実績のマスタ</Link>{' '}
          で登録してください。
        </p>
      </main>
    )
  }

  const rows: BreakdownRow[] = breakdown.map((item) => ({
    year: item.year,
    month: item.month,
    carrierId: item.carrierId,
    siteId: item.siteId,
    clientId: item.clientId,
    counts: item.counts,
    entryCount: item.entryCount,
  }))

  const ofCarrier = rows.filter((row) => row.carrierId === current.id)
  const inMonth = (
    target: { year: number; month: number },
    source: readonly BreakdownRow[] = ofCarrier,
  ): BreakdownRow[] =>
    source.filter((row) => row.year === target.year && row.month === target.month)

  const currentRows = inMonth(selected)
  const previousRows = inMonth(previous)

  const totals = sumCounts(currentRows)
  const previousTotals = sumCounts(previousRows)

  const items: PerformanceItem[] = usedItems(current.usage).filter((item) => itemSet.visible.includes(item))

  // 前月比は「案件数（MNP + 新規 + UP）」で見る。
  // 月の途中は同じ日数どうしで比べる（1 日と 30 日を比べない）。
  const change = monthOverMonth(
    currentRows.length === 0 ? null : caseCount(totals),
    previousRows.length === 0 ? null : caseCount(previousTotals),
  )

  const byClient = sortByTotal(
    groupBy(currentRows, (row) => row.clientId),
    caseCount,
    clientName,
  )
  const bySite = sortByTotal(
    groupBy(currentRows, (row) => row.siteId),
    caseCount,
    siteName,
  )

  const history = months.map((item) => {
    const monthRows = inMonth(item)
    return {
      yearMonth: item,
      label: `${item.month}月`,
      counts: sumCounts(monthRows),
      hasData: monthRows.length > 0,
    }
  })

  return (
    <main>
      <div className="page-head">
        <h1>{title}</h1>
        <Link href="/performance/summary" className="button secondary">
          全体へ戻る
        </Link>
      </div>

      {tabsNav}

      <nav className="button-row filter-row" aria-label={`${levels.level1}の切り替え`}>
        {tabs.map((item) => (
          <Link
            key={item.id}
            href={href(selected, item.id)}
            className={item.id === current.id ? 'button' : 'button secondary'}
            aria-current={item.id === current.id ? 'page' : undefined}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      <nav className="button-row filter-row" aria-label="月の切り替え">
        {months.map((item) => (
          <Link
            key={formatYearMonth(item)}
            href={href(item, current.id)}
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
          {current.label} ／ {selected.year} 年 {selected.month} 月
        </h2>

        <div className="stat-grid">
          <div className="stat emphasise">
            <div className="stat-label">案件数</div>
            <div className="stat-value">{caseCount(totals)}</div>
            <div className="stat-hint">{caseFormula(rule, itemSet)}</div>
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

          {/* 扱う項目はキャリアの設定から決める（会社ごとに違うため） */}
          {items.map((item) => (
            <div className="stat" key={item}>
              <div className="stat-label">{itemSet.labels[item]}</div>
              <div className="stat-value">{totals[item]}</div>
            </div>
          ))}

          <div className="stat">
            <div className="stat-label">明細</div>
            <div className="stat-value">
              {currentRows.reduce((sum, row) => sum + row.entryCount, 0)}
            </div>
            <div className="stat-hint">件</div>
          </div>
        </div>

        <p className="muted">
          この画面は件数だけを出します。生産性（件数 ÷ 稼働人日）は、 1
          日に複数の{levels.level1}で稼働した人を{levels.level1}ごとに数えると
          人日の合計が実際の稼働日数を超えるため、分母が決まるまで出しません。 全体の生産性は{' '}
          <Link href="/performance/summary">実績の全体</Link> で見られます。
        </p>
      </section>

      {/* ── 推移 ─────────────────────────────────────────── */}
      <section className="panel">
        <h2>件数の推移（直近 6 か月）</h2>

        <LineChart
          series={[
            {
              name: `${current.label} の案件数`,
              // 左が古い月・右が新しい月（history は新しい順。表はそのまま。2026-10-28）
              points: [...history].reverse().map((item) => ({
                label: item.label,
                value: item.hasData ? caseCount(item.counts) : null,
              })),
            },
          ]}
          valueLabel={`案件数（${caseFormula(rule, itemSet)}）`}
        />

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>年月</th>
                <th className="amount">案件数</th>
                {items.map((item) => (
                  <th key={item} className="amount">
                    {itemSet.labels[item]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history.map((item) => {
                const isSelected = formatYearMonth(item.yearMonth) === formatYearMonth(selected)
                return (
                  <tr
                    key={formatYearMonth(item.yearMonth)}
                    className={isSelected ? undefined : 'inactive'}
                  >
                    <td>
                      <Link href={href(item.yearMonth, current.id)}>
                        {item.yearMonth.year}/{String(item.yearMonth.month).padStart(2, '0')}
                      </Link>
                    </td>
                    <td className="amount">{caseCount(item.counts)}</td>
                    {items.map((key) => (
                      <td key={key} className="amount">
                        {item.counts[key]}
                      </td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── クライアント別（記録する会社だけ。会社設定） ───────────────────────────────── */}
      {useClients && (
        <section className="panel">
          <h2>クライアント別（{byClient.length} 社）</h2>

          {byClient.length === 0 ? (
            <p className="muted">この月の実績はまだありません。</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>クライアント</th>
                    <th className="amount">案件数</th>
                    {items.map((item) => (
                      <th key={item} className="amount">
                        {itemSet.labels[item]}
                      </th>
                    ))}
                    <th className="amount">明細</th>
                  </tr>
                </thead>
                <tbody>
                  {byClient.map((row) => (
                    <tr key={row.key}>
                      <td>{clientName(row.key)}</td>
                      <td className="amount">{caseCount(row.counts)}</td>
                      {items.map((item) => (
                        <td key={item} className="amount">
                          {row.counts[item]}
                        </td>
                      ))}
                      <td className="amount">{row.entryCount}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>合計</td>
                    <td className="amount">{caseCount(totals)}</td>
                    {items.map((item) => (
                      <td key={item} className="amount">
                        {totals[item]}
                      </td>
                    ))}
                    <td className="amount">
                      {currentRows.reduce((sum, row) => sum + row.entryCount, 0)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ── 現場別 ───────────────────────────────────────── */}
      <section className="panel">
        <h2>{levels.level3}別（{bySite.length} 件）</h2>

        {bySite.length === 0 ? (
          <p className="muted">この月の実績はまだありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{levels.level3}</th>
                  <th className="amount">案件数</th>
                  {items.map((item) => (
                    <th key={item} className="amount">
                      {itemSet.labels[item]}
                    </th>
                  ))}
                  <th className="amount">明細</th>
                </tr>
              </thead>
              <tbody>
                {bySite.map((row) => (
                  <tr key={row.key}>
                    <td>{siteName(row.key)}</td>
                    <td className="amount">{caseCount(row.counts)}</td>
                    {items.map((item) => (
                      <td key={item} className="amount">
                        {row.counts[item]}
                      </td>
                    ))}
                    <td className="amount">{row.entryCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="hint">
          同じ名前の{levels.level3}でも{levels.level1}が違えば別として数えます（
          {carrierName(current.id)} の{levels.level3}だけが並びます）。
        </p>
      </section>
    </main>
  )
}
