import Link from 'next/link'

/**
 * 給与明細の画面の上の切り替え（管理者だけ）。2026-10-24 利用者の指示で、
 * メニューのタブを「給与明細」1 つにまとめ、月ごと・人ごとはこの切り替えで移る。
 */
export function PayslipTabs({ current }: { current: 'month' | 'people' }) {
  return (
    <nav className="page-tabs" aria-label="給与明細の見方の切り替え">
      <Link href="/payslips" aria-current={current === 'month' ? 'page' : undefined} prefetch={false}>
        月ごと
      </Link>
      <Link href="/payslips/people" aria-current={current === 'people' ? 'page' : undefined} prefetch={false}>
        人ごと
      </Link>
    </nav>
  )
}
