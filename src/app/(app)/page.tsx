import Link from 'next/link'

import { requireMember } from '@/modules/auth/context'
import { can, canViewAll } from '@/modules/auth/domain/roles'
import { getDashboard } from '@/modules/expenses/dashboard'
import { getUnsettledTotal } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'
import { listUnsettledByMember } from '@/modules/settlements/repository'

export const metadata = { title: 'ホーム | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * ダッシュボード（要件 5-6）。
 *
 * 【approved と settled の分離が中心】
 *   「承認待ち」と「返金待ち」を別々に出す。
 *   合算して 1 つの数字にすると、本モジュールの中心価値が失われる。
 */
export default async function HomePage() {
  const context = await requireMember()

  // 本人の未精算額は全員に見せる（要件 5-6）
  const own = await getUnsettledTotal(context.organizationId, context.memberId)

  const showAll = canViewAll(context.role)

  return (
    <main>
      <h1>ホーム</h1>

      <section className="panel">
        <h2>あなたの未精算額</h2>
        <p className="figure">{YEN.format(own.amount)} 円</p>
        <p className="muted">
          承認済みだが、まだ会社から返金されていない立替の合計です（{own.count} 件）。
        </p>
        <p>
          <Link href="/expenses">自分の経費を見る</Link>
        </p>
      </section>

      {showAll && <OrganizationSummary organizationId={context.organizationId} role={context.role} />}

      <section className="panel">
        <h2>よく使う操作</h2>
        <ul>
          <li>
            <Link href="/expenses/new">経費を申請する</Link>
          </li>
          {can(context.role, 'expense.approve') && (
            <li>
              <Link href="/approvals">承認待ちを確認する</Link>
            </li>
          )}
          {can(context.role, 'settlement.execute') && (
            <li>
              <Link href="/settlements">精算する</Link>
            </li>
          )}
        </ul>
      </section>
    </main>
  )
}

async function OrganizationSummary({
  organizationId,
  role,
}: {
  organizationId: string
  role: Parameters<typeof can>[0]
}) {
  const [dashboard, byMember, members] = await Promise.all([
    getDashboard(organizationId),
    listUnsettledByMember(organizationId),
    listMembers(organizationId),
  ])

  const memberName = new Map(
    members.map((member) => [member.id, member.displayName ?? member.invitedEmail]),
  )

  const reviewTotal =
    dashboard.reviewTaxRateCount + dashboard.reviewNoReceiptCount + dashboard.reviewCategoryCount

  return (
    <>
      <section className="panel">
        <h2>組織全体</h2>

        <div className="stat-grid">
          <Stat label="今月の個人立替" value={dashboard.personalAdvanceThisMonth} />
          <Stat label="承認待ち" value={dashboard.awaitingApprovalTotal} />
          <Stat
            label="返金待ち"
            value={dashboard.awaitingPaymentTotal}
            hint="承認済みだが未返金"
            emphasise
          />
          <Stat label="未精算の合計" value={dashboard.unsettledTotal} hint="承認待ち + 返金待ち" />
          <Stat label="精算済み" value={dashboard.settledTotal} />
        </div>
      </section>

      {reviewTotal > 0 && (
        <section className="panel">
          <h2>要確認</h2>
          <p className="muted">
            放置すると消費税の申告に影響します。月次集計メールにも表示されます。
          </p>
          <ul>
            {dashboard.reviewCategoryCount > 0 && (
              <li>勘定科目が「わからない」: {dashboard.reviewCategoryCount} 件</li>
            )}
            {dashboard.reviewTaxRateCount > 0 && (
              <li>税率が「不明」: {dashboard.reviewTaxRateCount} 件</li>
            )}
            {dashboard.reviewNoReceiptCount > 0 && (
              <li>領収書「なし」: {dashboard.reviewNoReceiptCount} 件</li>
            )}
          </ul>
        </section>
      )}

      <section className="panel">
        <h2>社員別の未精算額</h2>

        {byMember.length === 0 ? (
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
                </tr>
              </thead>
              <tbody>
                {byMember.map((row) => (
                  <tr key={row.memberId}>
                    <td>
                      {can(role, 'settlement.execute') ? (
                        <Link href={`/settlements/${row.memberId}`}>
                          {memberName.get(row.memberId) ?? '—'}
                        </Link>
                      ) : (
                        (memberName.get(row.memberId) ?? '—')
                      )}
                    </td>
                    <td className="amount">
                      <strong>{YEN.format(row.unsettledAmount)}</strong>
                    </td>
                    <td className="amount">{row.expenseCount}</td>
                    <td>{row.oldestUsedOn ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  )
}

function Stat({
  label,
  value,
  hint,
  emphasise = false,
}: {
  label: string
  value: number
  hint?: string
  emphasise?: boolean
}) {
  return (
    <div className={emphasise ? 'stat emphasise' : 'stat'}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{YEN.format(value)}</div>
      {hint !== undefined && <div className="stat-hint">{hint}</div>}
    </div>
  )
}
