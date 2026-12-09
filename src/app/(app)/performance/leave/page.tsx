import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { formatLeaveDate, LEAVE_STATUS_LABELS } from '@/modules/performance/domain/leave'
import { countPendingLeaveRequests, listLeaveRequests } from '@/modules/performance/leave-repository'
import { formatJstShortMinute } from '@/modules/shared/domain/date-time'

import { LeaveDecisionForm } from './leave-decision-form'
import { LeaveSheetForm } from './leave-sheet-form'

export const metadata = { title: '希望休' }

const SHEET_STATUS_LABELS: Record<'written' | 'conflict' | 'failed' | 'none', string> = {
  written: '休みにしました',
  conflict: '出勤の記号があるため書き換えていません',
  failed: '書き込めませんでした',
  none: 'まだ書き込んでいません',
}

/**
 * 希望休の一覧（2026-11-16 利用者の指示「その申請をカレンダー欄の横に対応済みと未対応でわけ、
 * 役職ごとで対応できるようにしたい」。050・ADR 0037）。
 *
 * 見られるのは「希望休に対応する」を付けた役職の人とオーナー。
 * 未対応は日付の早い順（急ぐものが上）、対応済みは対応した新しい順。
 */
export default async function LeaveRequestsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const context = await requireMember()
  if (!context.settings.performance_enabled || !context.settings.performance_leave_request_enabled) {
    redirect('/performance')
  }
  if (!can(context.access, 'performance.leave')) redirect('/settings/no-permission')

  const { tab: tabParam } = await searchParams
  const tab: 'pending' | 'decided' = tabParam === 'decided' ? 'decided' : 'pending'

  const [requests, members, pendingCount] = await Promise.all([
    listLeaveRequests(context.organizationId, tab),
    listMembers(context.organizationId),
    countPendingLeaveRequests(context.organizationId),
  ])
  // シフト表のスプレッドシートと連携しているか（051・ADR 0038）
  const sheetLinked = context.settings.performance_shift_sheet !== null
  const nameOfMember = new Map(members.map((member) => [member.id, member.displayName ?? member.invitedEmail]))
  const nameOfUser = new Map(
    members
      .filter((member) => member.userId !== null)
      .map((member) => [member.userId as string, member.displayName ?? member.invitedEmail]),
  )

  return (
    <main>
      <h1>希望休</h1>
      <p className="muted">
        社員が「自分の実績」から出した希望休です。1 日ずつ承認・却下します。承認した日は、その人の出勤予定（提出対象）から外れます。
        却下するときは理由を書きます（本人の画面に出ます）。
        {sheetLinked && ' シフト表のスプレッドシートと連携しているため、承認するとその日のマスにも休みが書き込まれます。'}
      </p>

      <nav className="page-tabs" aria-label="希望休の切り替え">
        <Link href="/performance/leave" aria-current={tab === 'pending' ? 'page' : undefined} prefetch={false}>
          未対応（{pendingCount} 件）
        </Link>
        <Link href="/performance/leave?tab=decided" aria-current={tab === 'decided' ? 'page' : undefined} prefetch={false}>
          対応済み
        </Link>
      </nav>

      {requests.length === 0 ? (
        <section className="panel">
          <p className="muted">{tab === 'pending' ? '未対応の希望休はありません。' : '対応済みの希望休はまだありません。'}</p>
        </section>
      ) : (
        requests.map((request) => {
          const isSelf = request.memberId === context.memberId
          return (
            <article className="approval" key={request.id}>
              <header className="approval-head">
                <div className="approval-who">
                  <span className="approval-payer">
                    {nameOfMember.get(request.memberId) ?? '（不明なメンバー）'}
                    {isSelf && <span className="badge">自分</span>}
                  </span>
                  <span className="approval-title">{formatLeaveDate(request.leaveDate)}</span>
                </div>
                {tab === 'decided' && (
                  <span className={request.status === 'approved' ? 'badge' : 'badge muted'}>
                    {LEAVE_STATUS_LABELS[request.status]}
                  </span>
                )}
              </header>
              <dl className="approval-facts">
                <div>
                  <dt>理由</dt>
                  <dd>{request.reason ?? '—'}</dd>
                </div>
                <div>
                  <dt>申請</dt>
                  <dd>{formatJstShortMinute(request.createdAt)}</dd>
                </div>
                {tab === 'decided' && (
                  <>
                    <div>
                      <dt>対応</dt>
                      <dd>
                        {formatJstShortMinute(request.decidedAt)}（
                        {request.decidedBy !== null ? (nameOfUser.get(request.decidedBy) ?? '—') : '—'}）
                      </dd>
                    </div>
                    {sheetLinked && request.status === 'approved' && (
                      <div>
                        <dt>シフト表</dt>
                        <dd>
                          {SHEET_STATUS_LABELS[request.sheetStatus ?? 'none']}
                          {request.sheetNote !== null && `（${request.sheetNote}）`}
                        </dd>
                      </div>
                    )}
                    {request.decisionNote !== null && (
                      <div>
                        <dt>{request.status === 'rejected' ? '却下の理由' : 'ひとこと'}</dt>
                        <dd>{request.decisionNote}</dd>
                      </div>
                    )}
                  </>
                )}
              </dl>
              {tab === 'decided' && sheetLinked && request.status === 'approved' && request.sheetStatus !== 'written' && (
                <LeaveSheetForm requestId={request.id} conflict={request.sheetStatus === 'conflict'} />
              )}
              {tab === 'pending' &&
                (isSelf && context.role !== 'owner' ? (
                  <p className="notice">自分の希望休は自分で承認・却下できません。ほかの担当者かオーナーが対応します。</p>
                ) : (
                  <LeaveDecisionForm requestId={request.id} />
                ))}
            </article>
          )
        })
      )}
    </main>
  )
}
