import Link from 'next/link'

import { MonthSwitch } from '@/components/month-switch'
import {
  PERFORMANCE_ITEM_LABELS,
  PERFORMANCE_ITEMS,
} from '@/modules/performance/domain/performance'
import {
  WEEKLY_GROUP_LABELS,
  type WeeklyGroupBy,
  type WeeklyRow,
} from '@/modules/performance/domain/weekly'
import type { YearMonth } from '@/modules/shared/domain/month'

const GROUPS: readonly WeeklyGroupBy[] = ['carrier', 'company', 'site']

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
}: {
  rows: readonly WeeklyRow[]
  skippedSites: readonly string[]
  group: WeeklyGroupBy
  selected: YearMonth
  thisMonth: YearMonth
  monthKey: string
}) {
  const href = (target: string, groupBy: WeeklyGroupBy): string =>
    `/performance/weekly?month=${target}&by=${groupBy}`
  const items = PERFORMANCE_ITEMS

  return (
    <main>
      <h1>週次の実績</h1>
      <p className="muted">
        週ごとの件数です。週の区切りは、現場ごとに実績のマスタで決めた「週のはじまり」の曜日です。
        週は、始まった日の月に入ります。
      </p>

      <nav className="button-row filter-row" aria-label="集計の単位">
        {GROUPS.map((item) => (
          <Link
            key={item}
            href={href(monthKey, item)}
            className={item === group ? 'button' : 'button secondary'}
            aria-current={item === group ? 'page' : undefined}
          >
            {WEEKLY_GROUP_LABELS[item]}
          </Link>
        ))}
      </nav>

      <MonthSwitch selected={selected} latest={thisMonth} hrefFor={(target) => href(target, group)} />

      {skippedSites.length > 0 && (
        <p className="notice" role="status">
          週のはじまりが未設定の現場は集計に入っていません: {skippedSites.join('、')}。
          <Link href="/settings/performance">実績のマスタ</Link>で曜日を入れてください。
        </p>
      )}

      <section className="panel">
        <h2>
          {WEEKLY_GROUP_LABELS[group]}・{selected.year}年{selected.month}月
        </h2>
        {rows.length === 0 ? (
          <p className="muted">この月に始まる週の実績はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{group === 'carrier' ? 'キャリア' : group === 'company' ? '会社名' : '現場'}</th>
                  <th>週</th>
                  {items.map((item) => (
                    <th key={item} className="amount">
                      {PERFORMANCE_ITEM_LABELS[item]}
                    </th>
                  ))}
                  <th className="amount">合計</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.group}-${row.weekFrom}`}>
                    <td>{row.group}</td>
                    <td>
                      {shortDate(row.weekFrom)}〜{shortDate(row.weekTo)}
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
