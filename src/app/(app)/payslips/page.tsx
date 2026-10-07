/**
 * 給与明細 / 支払明細書の一覧。
 *
 * 【見える範囲】
 *   管理者は全員分、本人は自分の分だけ（RLS がそう絞る）。
 *   給与は個人の収入そのものなので、閲覧専用の人に全員分は見せない。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import {
  PAYSLIP_STATUS_LABELS,
  PAYSLIP_TITLES,
  formatPayDate,
  payslipStatusTone,
} from '@/modules/payslips/domain/payslip'
import { listPayslips } from '@/modules/payslips/repository'

export const metadata = { title: '給与明細 | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

export default async function PayslipsPage() {
  const context = await requireMember()

  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')

  const canManage = can(context.role, 'payslip.manage')
  const [payslips, members] = await Promise.all([
    listPayslips(context.organizationId),
    canManage ? listMembers(context.organizationId) : Promise.resolve([]),
  ])

  const nameOf = (memberId: string): string => {
    const member = members.find((item) => item.id === memberId)
    return member?.displayName ?? member?.invitedEmail ?? ''
  }

  return (
    <main>
      <div className="page-head">
        <h1>給与明細</h1>
        {canManage && (
          <Link href="/payslips/new" className="button">
            明細を作る
          </Link>
        )}
      </div>

      <p className="muted">
        {canManage
          ? '雇用の方には給与明細、業務委託の方には支払明細書を発行します。保存しただけでは送信されません。内容を確かめてから「本人に送る」を押してください。'
          : 'あなた宛に発行された明細です。PDF を開いて内容を確かめられます。'}
      </p>

      <section className="panel">
        <h2>明細（{payslips.length} 件）</h2>

        {payslips.length === 0 ? (
          <p className="muted">まだ明細がありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>番号</th>
                  <th>対象月</th>
                  {canManage && <th>相手</th>}
                  <th>種類</th>
                  <th className="amount">差引支給額</th>
                  <th>支払日</th>
                  <th>状態</th>
                </tr>
              </thead>
              <tbody>
                {payslips.map((row) => (
                  <tr key={row.id} className={row.status === 'discarded' ? 'inactive' : undefined}>
                    <td>
                      <Link href={`/payslips/${row.id}`}>{row.slipNumber}</Link>
                    </td>
                    <td>
                      {row.year}年{row.month}月
                    </td>
                    {canManage && <td>{nameOf(row.memberId) || row.recipient.name}</td>}
                    <td>{PAYSLIP_TITLES[row.kind]}</td>
                    <td className="amount">{YEN.format(row.netTotal)} 円</td>
                    <td>{formatPayDate(row.payDate)}</td>
                    <td>
                      <span className={`badge tone-${payslipStatusTone(row.status)}`}>
                        {PAYSLIP_STATUS_LABELS[row.status]}
                      </span>
                      {row.sendError !== null && row.status === 'approved' && (
                        <div className="warning">送信に失敗しています</div>
                      )}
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
