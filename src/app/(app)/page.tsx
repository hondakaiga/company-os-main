import Link from 'next/link'
import { Suspense } from 'react'

import { SkeletonPanel } from '@/components/skeleton'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { getDashboard } from '@/modules/expenses/dashboard'
import { getUnsettledTotal, listExpenses } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'
import { listUnsettledByMember } from '@/modules/settlements/repository'

export const metadata = { title: 'ホーム' }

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
  const showAll = can(context.access, 'expense.view_all')

  /**
   * 【金額の集計は待たずに画面を出す】
   *   以前は未精算額の集計を待ってから画面を組み立てていたため、
   *   「あなたの未精算額」と「組織全体」の問い合わせが順番に走り、
   *   待ち時間が足し算になっていた。
   *   Suspense で包むと、枠（見出し・リンク・操作一覧）が先に出て、
   *   2 つの集計は同時に走り、終わった方から埋まる。
   */
  return (
    <main>
      <h1>ホーム</h1>

      <Suspense fallback={<SkeletonPanel lines={3} />}>
        <OwnUnsettled organizationId={context.organizationId} memberId={context.memberId} />
      </Suspense>

      {showAll && (
        <Suspense fallback={<SkeletonPanel lines={5} />}>
          <OrganizationSummary organizationId={context.organizationId} role={context.access} />
        </Suspense>
      )}

      <section className="panel">
        <h2>よく使う操作</h2>
        <ul>
          {context.settings.performance_enabled && can(context.access, 'performance.create') && (
            <li>
              <Link href="/performance">実績を登録する</Link>
            </li>
          )}
          <li>
            <Link href="/expenses/new">経費を申請する</Link>
          </li>
          {can(context.access, 'expense.create') && (
            <li>
              <Link href="/expenses/transport">交通費を入れる</Link>
            </li>
          )}
          {can(context.access, 'expense.approve') && (
            <li>
              <Link href="/approvals">承認待ちを確認する</Link>
            </li>
          )}
          {can(context.access, 'settlement.execute') && (
            <li>
              <Link href="/settlements">精算する</Link>
            </li>
          )}
        </ul>
      </section>
    </main>
  )
}

/** 本人の未精算額（全員に見せる：要件 5-6）。 */
async function OwnUnsettled({ organizationId, memberId }: { organizationId: string; memberId: string }) {
  // 直して出すもの（差し戻された経費・下書き）も一緒に出す。以前は経費の画面を開くまで気づけなかった（2026-11-01）
  const [own, todo] = await Promise.all([
    getUnsettledTotal(organizationId, memberId),
    listExpenses(organizationId, { payerMemberId: memberId, statuses: ['draft', 'returned'], limit: 100 }),
  ])
  const returned = todo.filter((expense) => expense.status === 'returned').length

  return (
    <section className="panel">
      {todo.length > 0 && (
        <p className="notice" role="status">
          {returned > 0 ? `差し戻された経費が ${returned} 件あります。` : ''}
          {todo.length - returned > 0 ? `下書きの経費が ${todo.length - returned} 件あります。` : ''}
          直して申請してください。 <Link href="/expenses">経費の画面へ</Link>
        </p>
      )}
      <h2>あなたの未精算額</h2>
      <p className="figure">{YEN.format(own.amount)} 円</p>
      <p className="muted">
        承認済みだが、まだ会社から返金されていない立替の合計です（{own.count} 件）。
      </p>
      <p>
        <Link href="/expenses">自分の経費を見る</Link>
      </p>
    </section>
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

        {/* 4 つを 1 行に（スマホは 2 列 × 2 段）。精算済みの累計は毎日見る数字ではないので出さない */}
        <div className="stat-grid is-four">
          <Stat label="今月の個人立替" value={dashboard.personalAdvanceThisMonth} />
          <Stat
            label="承認待ち"
            value={dashboard.awaitingApprovalTotal}
            {...(can(role, 'expense.approve') ? { href: '/approvals' } : {})}
          />
          <Stat
            label="返金待ち"
            value={dashboard.awaitingPaymentTotal}
            hint="承認済みだが未返金"
            emphasise
            {...(can(role, 'settlement.execute') ? { href: '/settlements' } : {})}
          />
          <Stat label="未精算の合計" value={dashboard.unsettledTotal} hint="承認待ち + 返金待ち" />
        </div>
        {can(role, 'report.export') && (
          <p className="hint" style={{ marginTop: 12 }}>
            月ごとの立替者別・会社全体の金額は{' '}
            <Link href="/expenses/monthly" prefetch={false}>
              経費 → 月次集計
            </Link>{' '}
            で見られます。
          </p>
        )}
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

/** 数字の枠。href を渡すと、押してその画面へ移れる（承認待ち → 承認の画面など）（2026-11-01） */
function Stat({
  label,
  value,
  hint,
  emphasise = false,
  href,
}: {
  label: string
  value: number
  hint?: string
  emphasise?: boolean
  href?: string
}) {
  const body = (
    <>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{YEN.format(value)}</div>
      {hint !== undefined && <div className="stat-hint">{hint}</div>}
    </>
  )
  const className = emphasise ? 'stat emphasise' : 'stat'
  return href === undefined ? (
    <div className={className}>{body}</div>
  ) : (
    <Link href={href} className={`${className} stat-link`}>
      {body}
    </Link>
  )
}
