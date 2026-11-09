import Link from 'next/link'

import { can, type Access, type Capability } from '@/modules/auth/domain/roles'

/**
 * 給与明細の見方の切り替え（管理者だけ）。
 *   月ごと / 個人 / 集計・納付（給与仕訳・源泉所得税・住民税。2026-10-26）/ 年末調整（2026-10-26）
 */
const TABS: readonly { key: 'month' | 'people' | 'totals' | 'year_end'; href: string; label: string; capability: Capability }[] = [
  { key: 'month', href: '/payslips', label: '月ごと', capability: 'payslip.view_all' },
  { key: 'people', href: '/payslips/people', label: '個人', capability: 'payroll.profile' },
  { key: 'totals', href: '/payslips/totals', label: '集計・納付', capability: 'payslip.view_all' },
  { key: 'year_end', href: '/payslips/year-end', label: '年末調整', capability: 'payroll.year_end' },
]

/** 役職で分けた給与の権限（047）に合わせて、使えるタブだけ出す */
export function PayslipTabs({ current, access }: { current: (typeof TABS)[number]['key']; access: Access }) {
  return (
    <nav className="page-tabs" aria-label="給与明細の見方の切り替え">
      {TABS.filter((tab) => can(access, tab.capability)).map((tab) => (
        <Link key={tab.key} href={tab.href} aria-current={current === tab.key ? 'page' : undefined} prefetch={false}>
          {tab.label}
        </Link>
      ))}
    </nav>
  )
}
