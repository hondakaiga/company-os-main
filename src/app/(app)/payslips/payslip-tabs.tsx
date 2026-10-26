import Link from 'next/link'

/**
 * 給与明細の見方の切り替え（管理者だけ）。
 *   月ごと / 個人 / 集計・納付（給与仕訳・源泉所得税・住民税。2026-10-26）/ 年末調整（2026-10-26）
 */
const TABS = [
  { key: 'month', href: '/payslips', label: '月ごと' },
  { key: 'people', href: '/payslips/people', label: '個人' },
  { key: 'totals', href: '/payslips/totals', label: '集計・納付' },
  { key: 'year_end', href: '/payslips/year-end', label: '年末調整' },
] as const

export function PayslipTabs({ current }: { current: (typeof TABS)[number]['key'] }) {
  return (
    <nav className="page-tabs" aria-label="給与明細の見方の切り替え">
      {TABS.map((tab) => (
        <Link key={tab.key} href={tab.href} aria-current={current === tab.key ? 'page' : undefined} prefetch={false}>
          {tab.label}
        </Link>
      ))}
    </nav>
  )
}
