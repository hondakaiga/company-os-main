/**
 * 給与明細の「個人」の一覧（管理者だけ）。031・ADR 0018。
 *
 * 1 人ずつ、給与の設定で足りないもの（計算・振込に要るもの／書類に載せるもの。2026-10-27）と、
 * その年に送った明細の枚数を並べる。
 * 人を開くと、設定の編集と、送った PDF の一覧・ZIP のダウンロードができる。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { profileGaps } from '@/modules/payroll/domain/gaps'
import { readSource } from '@/modules/payroll/domain/zengin'
import { listPayeeAccounts, listPayrollProfiles } from '@/modules/payroll/repository'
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
  if (!can(context.access, 'payroll.profile')) redirect('/settings/no-permission')

  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selectedYear = /^\d{4}$/.test(year ?? '') ? Number(year) : thisMonth.year

  const transferEnabled = readSource(context.settings.payroll_transfer_source) !== null
  const [members, profiles, sent, payees] = await Promise.all([
    listMembers(context.organizationId),
    listPayrollProfiles(context.organizationId),
    listPayslips(context.organizationId, { year: selectedYear, statuses: ['sent'], limit: 5000 }),
    listPayeeAccounts(context.organizationId),
  ])
  const gapsOf = (memberId: string) =>
    profileGaps(profiles.get(memberId) ?? null, { hasPayee: payees.has(memberId), transferEnabled })

  const sentCount = new Map<string, number>()
  for (const row of sent) sentCount.set(row.memberId, (sentCount.get(row.memberId) ?? 0) + 1)

  // 停止中の人も、その年に明細があれば出す（税理士に渡すときに要る）
  const rows = members
    .filter((member) => member.isActive || (sentCount.get(member.id) ?? 0) > 0)
    .sort((a, b) => Number(b.isActive) - Number(a.isActive))
  const needing = rows.filter((member) => member.isActive && gapsOf(member.id).some((gap) => gap.level === 'needed')).length

  return (
    <main>
      <div className="page-head">
        <h1>給与明細</h1>
        <Link href="/payslips/new" className="button">
          明細を作る
        </Link>
      </div>

      <PayslipTabs current="people" access={context.access} />

      <p className="muted">
        人を選ぶと、給与計算の設定（社会保険・扶養・住民税など）と、送った明細の PDF を見られます。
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
        {needing > 0 && (
          <p className="notice">
            {needing} 人に、計算・振込に要る設定が足りません。名前を押して、赤い札の項目を入れてください。
          </p>
        )}
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>名前</th>
                <th>足りない設定</th>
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
                    <td className="gap-cell">
                      {(() => {
                        const gaps = gapsOf(member.id)
                        if (gaps.length === 0) return <span className="badge tone-green">そろっています</span>
                        return gaps.map((gap) => (
                          <span key={gap.label} className={`badge ${gap.level === 'needed' ? 'tone-red' : ''}`}>
                            {gap.label}
                          </span>
                        ))
                      })()}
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
        <p className="hint">
          赤い札は、控除の計算・振込データに要る設定です。灰色の札は、源泉徴収票・給与支払報告書・住民税の納付一覧に載せる欄です（年末までに入れてください）。
        </p>
      </section>
    </main>
  )
}
