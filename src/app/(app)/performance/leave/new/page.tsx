import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { formatLeaveDate, leaveDeadlineOf, LEAVE_STATUS_LABELS } from '@/modules/performance/domain/leave'
import { listMyLeaveRequests } from '@/modules/performance/leave-repository'
import { todayInJst } from '@/modules/shared/domain/month'

import { LeaveRequestForm } from './leave-request-form'

export const metadata = { title: '希望休の申請' }

/**
 * 希望休の申請（本人）。実績 →「自分の実績」から開く（2026-11-16 利用者の指示「希望休の申請が日報欄からできるように」）。
 * 休みたい日をカレンダーで選んで、まとめて出す。下に自分の申請と結果を並べる。
 */
export default async function NewLeaveRequestPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const context = await requireMember()
  if (!context.settings.performance_enabled || !context.settings.performance_leave_request_enabled) {
    redirect('/performance')
  }
  if (!can(context.access, 'performance.create')) redirect('/settings/no-permission')

  const today = todayInJst()
  const { month: monthParam } = await searchParams
  const thisMonth = today.slice(0, 7)
  const month = monthParam !== undefined && /^\d{4}-\d{2}$/.test(monthParam) && monthParam >= thisMonth ? monthParam : thisMonth

  const mine = await listMyLeaveRequests(context.organizationId, context.memberId)
  const taken = mine
    .filter((request) => request.status !== 'rejected')
    .map((request) => ({ date: request.leaveDate, status: request.status }))
  const deadlineDay = context.settings.performance_leave_request_deadline_day
  const deadline = leaveDeadlineOf(`${month}-01`, deadlineDay)

  return (
    <main>
      <div className="page-head">
        <h1>希望休の申請</h1>
        <Link href="/performance">自分の実績に戻る</Link>
      </div>

      <section className="panel">
        <h2>休みたい日を選ぶ</h2>
        <p className="muted">
          休みたい日を押して選び、まとめて申請します（理由は任意）。承認されると、その日は出勤予定から外れます。
          {deadline !== null &&
            ` この月の希望休の締め切りは ${formatLeaveDate(deadline)} です（締め切りを過ぎたら管理職に相談してください）。`}
        </p>
        <LeaveRequestForm month={month} today={today} deadlineDay={deadlineDay} taken={taken} />
      </section>

      <section className="panel">
        <h2>自分の希望休</h2>
        {mine.length === 0 ? (
          <p className="muted">まだ申請していません。</p>
        ) : (
          <div className="table-scroll">
            <table className="compact">
              <thead>
                <tr>
                  <th scope="col">日付</th>
                  <th scope="col">結果</th>
                  <th scope="col">理由・コメント</th>
                </tr>
              </thead>
              <tbody>
                {mine.map((request) => (
                  <tr key={request.id}>
                    <td>{formatLeaveDate(request.leaveDate)}</td>
                    <td>{LEAVE_STATUS_LABELS[request.status]}</td>
                    <td>
                      {request.status === 'rejected'
                        ? `却下の理由: ${request.decisionNote ?? '—'}`
                        : (request.decisionNote ?? request.reason ?? '—')}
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
