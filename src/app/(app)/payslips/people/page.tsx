/**
 * 給与明細の「個人」の一覧（管理者だけ）。031・ADR 0018。
 *
 * 1 人ずつ、給与計算の設定が済んでいるかと、その年に送った明細の枚数を並べる。
 * 人を開くと、設定の編集と、送った PDF の一覧・ZIP のダウンロードができる。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { listPayrollProfiles } from '@/modules/payroll/repository'
import { listPayslips } from '@/modules/payslips/repository'
import { todayInJst, yearMonthOfDate } from '@/modules/shared/domain/month'

import { PayslipTabs } from '../payslip-tabs'

export const metadata = { title: '給与明細（個人）' }

export default async function PayslipPeoplePage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>
}) {
  const { year } = await searchParams
  const context = await requireMember()
  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'payslip.manage')) redirect('/settings/no-permission')

  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selectedYear = /^\d{4}$/.test(year ?? '') ? Number(year) : thisMonth.year

  const [members, profiles, sent] = await Promise.all([
    listMembers(context.organizationId),
    listPayrollProfiles(context.organizationId),
    listPayslips(context.organizationId, { year: selectedYear, statuses: ['sent'], limit: 5000 }),
  ])

  const sentCount = new Map<string, number>()
  for (const row of sent) sentCount.set(row.memberId, (sentCount.get(row.memberId) ?? 0) + 1)

  // 停止中の人も、その年に明細があれば出す（税理士に渡すときに要る）
  const rows = members
    .filter((member) => member.isActive || (sentCount.get(member.id) ?? 0) > 0)
    .sort((a, b) => Number(b.isActive) - Number(a.isActive))

  return (
    <main>
      <div className="page-head">
        <h1>給与明細</h1>
        <Link href="/payslips/new" className="button">
          明細を作る
        </Link>
      </div>

      <PayslipTabs current="people" />

      <p className="muted">
        {context.settings.payroll_auto_calc_enabled
          ? '人を選ぶと、給与計算の設定（社会保険・扶養・住民税など）と、送った明細の PDF を見られます。'
          : '人を選ぶと、雇用か業務委託かの設定と、送った明細の PDF を見られます。'}
        税理士に渡すときは、個人・年ごとに PDF をまとめて ZIP でダウンロードできます。
      </p>

      <MonthSwitch
        label="year"
        selected={{ year: selectedYear, month: 1 }}
        latest={thisMonth}
        hrefFor={(value) => `/payslips/people?year=${value}`}
      />

      <section className="panel">
        <h2>{selectedYear}年（{rows.length} 人）</h2>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>名前</th>
                <th>{context.settings.payroll_auto_calc_enabled ? '給与計算の設定' : '雇用か業務委託か'}</th>
                <th className="amount">送った明細</th>
                <th>PDF</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((member) => {
                const count = sentCount.get(member.id) ?? 0
                const name = member.displayName ?? member.invitedEmail
                return (
                  <tr key={member.id} className={member.isActive ? undefined : 'inactive'}>
                    <td className="person">
                      <Link href={`/payslips/people/${member.id}?year=${selectedYear}`}>{name}</Link>
                      {!member.isActive && <span className="muted">（停止中）</span>}
                    </td>
                    <td>
                      {profiles.has(member.id) ? (
                        <span className="badge tone-green">設定済み</span>
                      ) : (
                        <span className="badge tone-gray">未設定</span>
                      )}
                    </td>
                    <td className="amount">{count} 枚</td>
                    <td>
                      {count > 0 ? (
                        <a href={`/payslips/archive?member=${member.id}&year=${selectedYear}`}>
                          ZIP でダウンロード
                        </a>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  )
}
