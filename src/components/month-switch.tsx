import Link from 'next/link'

import {
  formatYearMonth,
  nextYearMonth,
  previousYearMonth,
  type YearMonth,
} from '@/modules/shared/domain/month'

/**
 * 「‹ 9月 ｜ 2026年10月 ｜ 11月 ›」の月の切り替え。
 *
 * 【なぜ一覧を月ごとにするか】（2026-10-13 利用者の指示「不要な表示は日付に関わらず出さない」）
 *   新しい順に件数を区切る一覧は、期間が経つと古い分が黙って見えなくなる。
 *   逆に件数を増やすと、使うほど画面が長くなる。
 *   1 か月ずつ全件を出し、前後の月へ移れるようにすれば、どちらも起きない。
 *
 * @param latest これより先の月へは進ませない（既定は今月。まだ来ていない月は空なので）
 */
export function MonthSwitch({
  selected,
  hrefFor,
  latest,
  label = 'month',
}: {
  selected: YearMonth
  /** 'YYYY-MM' を受け取り、その月を開くリンク先を返す */
  hrefFor: (yearMonth: string) => string
  latest: YearMonth
  /** 'year' にすると 1 年ずつ（「‹ 2025年 ｜ 2026年 ›」） */
  label?: 'month' | 'year'
}) {
  if (label === 'year') {
    const canGoNext = selected.year < latest.year
    return (
      <nav className="month-switch" aria-label="対象の年">
        <Link href={hrefFor(String(selected.year - 1))} prefetch={false}>
          ‹ {selected.year - 1}年
        </Link>
        <strong>{selected.year}年</strong>
        {canGoNext ? (
          <Link href={hrefFor(String(selected.year + 1))} prefetch={false}>
            {selected.year + 1}年 ›
          </Link>
        ) : (
          <span aria-hidden="true" />
        )}
      </nav>
    )
  }

  const previous = previousYearMonth(selected)
  const next = nextYearMonth(selected)
  const canGoNext = formatYearMonth(next) <= formatYearMonth(latest)

  return (
    <nav className="month-switch" aria-label="対象月">
      <Link href={hrefFor(formatYearMonth(previous))} prefetch={false}>
        ‹ {previous.month}月
      </Link>
      <strong>
        {selected.year}年{selected.month}月
      </strong>
      {canGoNext ? (
        <Link href={hrefFor(formatYearMonth(next))} prefetch={false}>
          {next.month}月 ›
        </Link>
      ) : (
        <span aria-hidden="true" />
      )}
    </nav>
  )
}
