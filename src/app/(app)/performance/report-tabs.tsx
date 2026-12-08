import Link from 'next/link'

/**
 * 実績の登録の「個人の実績」「店舗の実績」の切り替え（052・ADR 0039）。
 * 店舗の実績を使う会社だけに出す（呼ぶ側で判断する）。日付は切り替えても引き継ぐ。
 */
export function ReportTabs({ current, date }: { current: 'member' | 'store'; date: string }) {
  const query = `?date=${encodeURIComponent(date)}`
  return (
    <nav className="page-tabs" aria-label="実績の登録の切り替え">
      <Link href={`/performance/new${query}`} aria-current={current === 'member' ? 'page' : undefined} prefetch={false}>
        個人の実績
      </Link>
      <Link
        href={`/performance/store-report${query}`}
        aria-current={current === 'store' ? 'page' : undefined}
        prefetch={false}
      >
        店舗の実績
      </Link>
    </nav>
  )
}
