import Link from 'next/link'

import { MonthSwitch } from '@/components/month-switch'
import type { BusinessLevels } from '@/modules/performance/domain/business'
import type { ItemSettings } from '@/modules/performance/domain/performance'
import { type WeeklyGroupBy, type WeeklyRow } from '@/modules/performance/domain/weekly'
import type { YearMonth } from '@/modules/shared/domain/month'

function groupLabel(group: WeeklyGroupBy, levels: BusinessLevels): string {
  if (group === 'carrier') return levels.level1
  if (group === 'company') return levels.level2 ?? levels.level1
  return levels.level3
}

/** 初日から最終日までの日数（両端を含む） */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}

function shortDate(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
}

/** 週次の実績の画面（表示だけ。データは page.tsx が読む）。 */
export function WeeklyView({
  rows,
  skippedSites,
  group,
  selected,
  thisMonth,
  monthKey,
  itemSet,
  levels,
  businessId,
  businessTabs,
  canEditWeeks,
}: {
  rows: readonly WeeklyRow[]
  skippedSites: readonly string[]
  group: WeeklyGroupBy
  selected: YearMonth
  thisMonth: YearMonth
  monthKey: string
  itemSet: ItemSettings
  levels: BusinessLevels
  /** 事業が複数あるときだけ（URL に ?b= を付ける） */
  businessId: string | null
  businessTabs: React.ReactNode
  /** 週の区切りを直せる人（実績のマスタを触れる人）か */
  canEditWeeks: boolean
}) {
  const href = (target: string, groupBy: WeeklyGroupBy): string =>
    `/performance/weekly?month=${target}&by=${groupBy}${businessId === null ? '' : `&b=${businessId}`}`
  const items = itemSet.visible
  // 2 段目を使わない事業では「〇〇ごと」は 2 つ
  const groups: WeeklyGroupBy[] = levels.level2 === null ? ['carrier', 'site'] : ['carrier', 'company', 'site']

  return (
    <main>
      <div className="page-head">
        <h1>週次の実績</h1>
        {canEditWeeks && (
          <Link href={`/performance/weekly/periods?month=${monthKey}`} className="button secondary">
            週の区切りを直す
          </Link>
        )}
      </div>
      <p className="muted">
        週ごとの件数です。週の区切りは、{levels.level3}ごとの「週のはじまり」の曜日が基本で、祝日などで違う週は
        「週の区切りを直す」で{levels.level3}ごとに開始日・終了日を直せます（過去の週も直せます）。週は、始まった日の月に入ります。
      </p>

      {businessTabs}

      <nav className="button-row filter-row" aria-label="集計の単位">
        {groups.map((item) => (
          <Link
            key={item}
            href={href(monthKey, item)}
            className={item === group ? 'button' : 'button secondary'}
            aria-current={item === group ? 'page' : undefined}
          >
            {groupLabel(item, levels)}ごと
          </Link>
        ))}
      </nav>

      <MonthSwitch selected={selected} latest={thisMonth} hrefFor={(target) => href(target, group)} />

      {skippedSites.length > 0 && (
        <p className="notice" role="status">
          週のはじまりが未設定の{levels.level3}は集計に入っていません: {skippedSites.join('、')}。
          <Link href="/settings/performance">実績のマスタ</Link>で曜日を入れてください。
        </p>
      )}

      <section className="panel">
        <h2>
          {groupLabel(group, levels)}ごと・{selected.year}年{selected.month}月
        </h2>
        {rows.length === 0 ? (
          <p className="muted">この月に始まる週の実績はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{groupLabel(group, levels)}</th>
                  <th>週</th>
                  {items.map((item) => (
                    <th key={item} className="amount">
                      {itemSet.labels[item]}
                    </th>
                  ))}
                  <th className="amount">合計</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.group}-${row.weekFrom}-${row.weekTo}`}>
                    <td>{row.group}</td>
                    <td className="nowrap">
                      {shortDate(row.weekFrom)}〜{shortDate(row.weekTo)}
                      {daysBetween(row.weekFrom, row.weekTo) !== 7 && (
                        <span className="muted">（{daysBetween(row.weekFrom, row.weekTo)} 日）</span>
                      )}
                    </td>
                    {items.map((item) => (
                      <td key={item} className="amount">
                        {row.counts[item]}
                      </td>
                    ))}
                    <td className="amount">
                      <strong>{row.total}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  )
}
