import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { formatJstDateTime } from '@/modules/invoices/domain/invoice'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { listSettlements, listUnsettledByMember } from '@/modules/settlements/repository'
import {
  monthTimestampRange,
  parseYearMonth,
  todayInJst,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'

export const metadata = { title: '精算' }

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * 精算。上に未精算（対応が要るもの。月に関わらず全部）、下に精算の履歴（月ごと）。
 *
 * 履歴は新しい順に 30 件で区切っていたため、古い分が黙って見えなくなっていた
 * （2026-10-13 利用者の指示「不要な表示は日付に関わらず出さない」）。精算した月ごとに全件を出す。
 */
export default async function SettlementsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>
}) {
  const { month } = await searchParams
  const context = await requireMember()
  if (!can(context.access, 'settlement.execute')) redirect('/settings/no-permission')

  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const bounds = monthTimestampRange(selected)

  const [unsettled, members, history] = await Promise.all([
    listUnsettledByMember(context.organizationId),
    listMembers(context.organizationId),
    listSettlements(context.organizationId, {
      settledFrom: bounds.from,
      settledBefore: bounds.before,
      limit: 2000,
    }),
  ])

  const memberName = new Map(
    members.map((member) => [member.id, member.displayName ?? member.invitedEmail]),
  )

  const total = unsettled.reduce((sum, row) => sum + row.unsettledAmount, 0)

  return (
    <main>
      <h1>精算</h1>

      <section className="panel">
        <h2>未精算の総額</h2>
        <p className="figure">{YEN.format(total)} 円</p>
        <p className="muted">
          承認済みだが、まだ会社から本人へ返金されていない立替の合計です（{unsettled.length} 名）。
        </p>
      </section>

      <section className="panel">
        <h2>社員別の未精算額</h2>

        {unsettled.length === 0 ? (
          <p className="muted">未精算の立替はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>社員</th>
                  <th className="amount">未精算額</th>
                  <th className="amount">件数</th>
                  <th>最も古い使用日</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {unsettled.map((row) => (
                  <tr key={row.memberId}>
                    <td className="person">{memberName.get(row.memberId) ?? '—'}</td>
                    <td className="amount">
                      <strong>{YEN.format(row.unsettledAmount)}</strong>
                    </td>
                    <td className="amount">{row.expenseCount}</td>
                    <td>{row.oldestUsedOn ?? '—'}</td>
                    <td>
                      <Link href={`/settlements/${row.memberId}`}>精算する</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <MonthSwitch
        selected={selected}
        latest={thisMonth}
        hrefFor={(yearMonth) => `/settlements?month=${yearMonth}`}
      />

      <section className="panel">
        <h2>
          精算履歴（{selected.year}年{selected.month}月・{history.length} 件）
        </h2>

        {history.length === 0 ? (
          <p className="muted">この月の精算はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>日時</th>
                  <th>社員</th>
                  <th className="amount">金額</th>
                  <th>方法</th>
                  <th>備考</th>
                </tr>
              </thead>
              <tbody>
                {history.map((settlement) => (
                  <tr key={settlement.id}>
                    <td>{formatJstDateTime(settlement.settledAt)}</td>
                    <td className="person">{memberName.get(settlement.memberId) ?? '—'}</td>
                    <td className="amount">
                      {YEN.format(settlement.amount)}
                      {settlement.reversalOfSettlementId !== null && (
                        <div className="warning">取消（逆仕訳）</div>
                      )}
                    </td>
                    <td>{settlement.method ?? '—'}</td>
                    <td>{settlement.note ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="muted">
          精算の記録は書き換えられません。取消は「元を指す負の金額のレコード」として追加されます。
        </p>
      </section>
    </main>
  )
}
