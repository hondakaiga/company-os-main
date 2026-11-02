import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { Form } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { formatJstDateTime } from '@/modules/invoices/domain/invoice'
import { can } from '@/modules/auth/domain/roles'
import { isUnsettled } from '@/modules/expenses/domain/expense'
import { listExpenses } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'
import { reverseSettlement } from '@/modules/settlements/actions'
import { listSettlements, listUnsettledByMember } from '@/modules/settlements/repository'

import { SettleForm } from './settle-form'

export const metadata = { title: '社員別の精算' }

const YEN = new Intl.NumberFormat('ja-JP')

export default async function MemberSettlementPage({
  params,
  searchParams,
}: {
  params: Promise<{ memberId: string }>
  /** settled: いま精算した記録の ID（精算の直後だけ付く）。count: そのときの件数 */
  searchParams: Promise<{ settled?: string; count?: string }>
}) {
  const { memberId } = await params
  const { settled, count } = await searchParams
  const context = await requireMember()
  if (!can(context.access, 'settlement.execute')) redirect('/settings/no-permission')

  const [members, expenses, history] = await Promise.all([
    listMembers(context.organizationId),
    // 精算できる状態のものだけを、件数の上限を十分に取って読む（2026-11-01）。
    // 以前は全状態の新しい 100 件だけを読んでいたため、毎日交通費を出す人では
    // 数か月前の未精算が一覧に出ず、精算できなかった
    listExpenses(context.organizationId, {
      payerMemberId: memberId,
      statuses: ['approved', 'awaiting_settlement'],
      limit: 5000,
    }),
    listSettlements(context.organizationId, { memberId }),
  ])

  // 精算の直後は、次に精算する人を案内する（一覧に戻って探さなくて済むように）
  const justSettled = settled === undefined ? undefined : history.find((item) => item.id === settled)
  const next =
    justSettled === undefined
      ? undefined
      : (await listUnsettledByMember(context.organizationId)).find((row) => row.memberId !== memberId)

  const member = members.find((item) => item.id === memberId)
  if (member === undefined) notFound()

  const payerName = member.displayName ?? member.invitedEmail

  // 精算できるのは「個人立替 かつ 承認済み」のもの（要件 5-3）
  const settleable = expenses
    .filter((expense) => isUnsettled(expense.status, expense.paymentMethod))
    .map((expense) => ({
      id: expense.id,
      amount: expense.amount,
      usedOn: expense.usedOn,
      description: expense.description,
    }))

  const total = settleable.reduce((sum, expense) => sum + expense.amount, 0)

  return (
    <main>
      <div className="page-head">
        <h1>{payerName} の精算</h1>
        <span className="figure-inline">{YEN.format(total)} 円</span>
      </div>

      <p>
        <Link href="/settlements">← 精算一覧に戻る</Link>
      </p>

      {justSettled !== undefined && (
        <div className="notice success" role="status">
          <p style={{ margin: 0 }}>
            {payerName} の経費{count !== undefined && /^\d+$/.test(count) ? ` ${count} 件` : ''}（
            {YEN.format(justSettled.amount)} 円）を精算済みにしました。実際の振込は別途行ってください。
          </p>
          <p style={{ margin: '8px 0 0' }}>
            {next === undefined ? (
              <Link href="/settlements">精算一覧へ（未精算の人はもういません）</Link>
            ) : (
              <Link href={`/settlements/${next.memberId}`}>
                次の人の精算へ（{members.find((item) => item.id === next.memberId)?.displayName ?? '次の社員'}・
                {YEN.format(next.unsettledAmount)} 円）
              </Link>
            )}
          </p>
        </div>
      )}

      <section className="panel">
        <h2>未精算の経費（{settleable.length} 件）</h2>

        {settleable.length === 0 ? (
          <p className="muted">精算できる経費はありません。</p>
        ) : (
          <SettleForm memberId={memberId} payerName={payerName} expenses={settleable} />
        )}
      </section>

      <section className="panel">
        <h2>この社員の精算履歴</h2>

        {history.length === 0 ? (
          <p className="muted">まだ精算がありません。</p>
        ) : (
          history.map((settlement) => (
            <div key={settlement.id} className="history-row">
              <div>
                <strong>{YEN.format(settlement.amount)} 円</strong>
                {settlement.reversalOfSettlementId !== null && (
                  <span className="badge">取消（逆仕訳）</span>
                )}
                <div className="muted">
                  {formatJstDateTime(settlement.settledAt)}
                  {settlement.method !== null && ` / ${settlement.method}`}
                  {settlement.note !== null && ` / ${settlement.note}`}
                </div>
              </div>

              {settlement.reversalOfSettlementId === null &&
                !history.some((other) => other.reversalOfSettlementId === settlement.id) && (
                  <Form action={reverseSettlement} submitLabel="この精算を取り消す">
                    <input type="hidden" name="settlement_id" value={settlement.id} />
                    <input
                      name="note"
                      type="text"
                      placeholder="取消の理由（必須）"
                      aria-label="取消の理由"
                    />
                  </Form>
                )}
            </div>
          ))
        )}

        <p className="muted">
          取り消すと、対象の経費は未精算に戻り、正しい内容で精算し直せます。
          元の精算記録は書き換えられず、履歴として残ります。
        </p>
      </section>
    </main>
  )
}
