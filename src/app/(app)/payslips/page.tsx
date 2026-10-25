/**
 * 給与明細 / 支払明細書の一覧。
 *
 * 【見える範囲】
 *   管理者は全員分、本人は自分の分だけ（RLS がそう絞る）。
 *   給与は個人の収入そのものなので、閲覧専用の人に全員分は見せない。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import {
  PAYSLIP_STATUS_LABELS,
  PAYSLIP_TITLES,
  formatPayDate,
  payslipStatusTone,
  type PayslipStatus,
} from '@/modules/payslips/domain/payslip'
import { listPayslips, type Payslip } from '@/modules/payslips/repository'
import {
  parseYearMonth,
  todayInJst,
  yearMonthOfDate,
  type YearMonth,
} from '@/modules/shared/domain/month'

import { PayslipTabs } from './payslip-tabs'
import { numberOrDraft } from '@/modules/shared/domain/document-number'
import { PayrollRulesStatus } from '@/components/payroll-rules-status'

export const metadata = { title: '給与明細 | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

/** 送信が済んでいない明細（月に関わらず上に出す） */
const UNSENT: readonly PayslipStatus[] = ['draft', 'pending_approval', 'approved', 'sending']

/**
 * 【月ごと・年ごとに出す】（2026-10-13 利用者の指示「不要な表示は日付に関わらず出さない」）
 *   新しい順に 200 件で区切っていたため、年が経つと古い分が黙って見えなくなっていた。
 *   - 管理者: 対象月ごとに全員分。初めは、明細がある最新の対象月を開く
 *   - 本人  : 1 年ずつ（1 か月 1 枚なので、月ごとでは 1 行しか出ない）
 *   送信が済んでいない明細は、月に関わらず上に出す（対応が要るため）。
 */
export default async function PayslipsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; year?: string; deleted?: string }>
}) {
  const { month, year, deleted } = await searchParams
  const context = await requireMember()

  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')

  const canManage = can(context.role, 'payslip.manage')
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }

  // 管理者が初めて開いたときは、明細がある最新の対象月
  const latestRow =
    canManage && parseYearMonth(month) === null
      ? ((await listPayslips(context.organizationId, { limit: 1 }))[0] ?? null)
      : null
  const selected: YearMonth =
    parseYearMonth(month) ??
    (latestRow !== null ? { year: latestRow.year, month: latestRow.month } : thisMonth)
  const selectedYear = /^\d{4}$/.test(year ?? '') ? Number(year) : thisMonth.year

  const [payslips, unsent, members] = await Promise.all([
    canManage
      ? listPayslips(context.organizationId, {
          year: selected.year,
          month: selected.month,
          limit: 2000,
        })
      : listPayslips(context.organizationId, { year: selectedYear, limit: 100 }),
    canManage
      ? listPayslips(context.organizationId, { statuses: UNSENT, limit: 500 })
      : Promise.resolve([]),
    canManage ? listMembers(context.organizationId) : Promise.resolve([]),
  ])

  // 上の「まだ送っていない明細」に出した分は、月の一覧で重ねて出さない
  const unsentIds = new Set(unsent.map((row) => row.id))
  const rows = payslips.filter((row) => !unsentIds.has(row.id))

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

      {canManage && <PayrollRulesStatus compact />}

      {deleted === '1' && (
        <p className="notice success" role="status">
          作りかけの明細を削除しました（番号は使っていないので、欠番にはなりません）。
        </p>
      )}

      {canManage && <PayslipTabs current="month" />}

      <p className="muted">
        {canManage
          ? '雇用の方には給与明細書（賞与を使う会社は賞与明細書も）、業務委託の方には支払明細書を発行します。保存しただけでは送信されません。内容を確かめてから「本人に送る」を押してください。'
          : 'あなた宛に発行された明細です。PDF を開いて内容を確かめられます。'}
      </p>

      {unsent.length > 0 && (
        <section className="panel">
          <h2>まだ送っていない明細（{unsent.length} 件）</h2>
          <p className="muted">下書き・送信待ちの明細です。対象月に関わらずここに出ます。</p>
          <PayslipTable rows={unsent} canManage={canManage} nameOf={nameOf} />
        </section>
      )}

      {canManage ? (
        <MonthSwitch
          selected={selected}
          latest={thisMonth}
          hrefFor={(yearMonth) => `/payslips?month=${yearMonth}`}
        />
      ) : (
        <MonthSwitch
          label="year"
          selected={{ year: selectedYear, month: 1 }}
          latest={thisMonth}
          hrefFor={(value) => `/payslips?year=${value}`}
        />
      )}

      <section className="panel">
        <h2>
          {canManage
            ? `${selected.year}年${selected.month}月分の明細`
            : `${selectedYear}年の明細`}
          （{rows.length} 件）
        </h2>

        {rows.length === 0 ? (
          <p className="muted">
            {canManage ? 'この月の明細はありません。' : 'この年の明細はありません。'}
          </p>
        ) : (
          <PayslipTable rows={rows} canManage={canManage} nameOf={nameOf} />
        )}

        {canManage && rows.some((row) => row.status === 'sent') && (
          <p>
            <a
              href={`/payslips/archive?month=${selected.year}-${String(selected.month).padStart(2, '0')}`}
            >
              この月に送った PDF を全員分まとめてダウンロード（ZIP）
            </a>
          </p>
        )}
      </section>
    </main>
  )
}

function PayslipTable({
  rows,
  canManage,
  nameOf,
}: {
  rows: readonly Payslip[]
  canManage: boolean
  nameOf: (memberId: string) => string
}) {
  return (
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
          {rows.map((row) => (
            <tr key={row.id} className={row.status === 'discarded' ? 'inactive' : undefined}>
              <td>
                <Link href={`/payslips/${row.id}`}>{numberOrDraft(row.slipNumber)}</Link>
              </td>
              <td>
                {row.year}年{row.month}月
              </td>
              {canManage && (
                <td className="person">{nameOf(row.memberId) || row.recipient.name}</td>
              )}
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
  )
}
