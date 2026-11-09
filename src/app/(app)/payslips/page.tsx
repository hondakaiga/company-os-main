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
import { resolveMailConfig } from '@/modules/mail/resend'
import { listMembers } from '@/modules/members/repository'
import { defaultYearEndYear } from '@/modules/payroll/domain/year-end'
import { listPayrollProfiles } from '@/modules/payroll/repository'
import { readSource } from '@/modules/payroll/domain/zengin'
import { loadTransferGroups } from '@/modules/payroll/transfer'
import { getSubmission, listDeliveries } from '@/modules/payroll/year-end-self-service'
import { buildWorkspaceRows, canBulkCreate, canBulkSend, shiftPayDate } from '@/modules/payslips/domain/bulk'
import {
  PAYSLIP_TITLES,
  formatPayDate,
  payslipBadge,
  type PayslipStatus,
} from '@/modules/payslips/domain/payslip'
import { loadOrganizationProfile } from '@/modules/payslips/profile'
import { listPayslips, listPreviousSummaries, type Payslip } from '@/modules/payslips/repository'
import {
  parseYearMonth,
  todayInJst,
  yearMonthOfDate,
  type YearMonth,
} from '@/modules/shared/domain/month'

import { MonthWorkspace, type MonthRow } from './month-workspace'
import { PayslipTabs } from './payslip-tabs'
import { PayrollRulesStatus } from '@/components/payroll-rules-status'

export const metadata = { title: '給与明細' }

/** まとめて送るとき、1 回の呼び出しで PDF の生成とメール送信を行うため、既定より長く取る */
export const maxDuration = 60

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

  const canManage = can(context.access, 'payslip.manage')
  // 全員分を見るだけの役職（payslip.view_all。047）は、作業台ではなく、その月の全員分の一覧を見る
  const canSeeAll = can(context.access, 'payslip.view_all')
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }

  // 管理者が初めて開いたときは、明細がある最新の対象月。
  // ただし、その月をすべて送り終えていれば次の月（今月まで）を開く（2026-11-01）。
  // 以前は 9 月分を送り終えた後に開くと 9 月が出て、10 月分を作るたびに月を切り替える必要があった
  const [latestRow, unsent] = await Promise.all([
    canSeeAll && parseYearMonth(month) === null
      ? listPayslips(context.organizationId, { limit: 1 }).then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    canSeeAll
      ? listPayslips(context.organizationId, { statuses: UNSENT, limit: 500 })
      : Promise.resolve([]),
  ])
  const latestMonth: YearMonth | null = latestRow === null ? null : { year: latestRow.year, month: latestRow.month }
  const latestDone =
    latestMonth !== null &&
    !unsent.some((row) => row.year === latestMonth.year && row.month === latestMonth.month)
  const afterLatest: YearMonth | null =
    latestMonth === null
      ? null
      : latestMonth.month === 12
        ? { year: latestMonth.year + 1, month: 1 }
        : { year: latestMonth.year, month: latestMonth.month + 1 }
  const notBeyondThisMonth = (value: YearMonth): boolean =>
    value.year * 12 + value.month <= thisMonth.year * 12 + thisMonth.month
  const selected: YearMonth =
    parseYearMonth(month) ??
    (latestDone && afterLatest !== null && notBeyondThisMonth(afterLatest) ? afterLatest : latestMonth) ??
    thisMonth
  const selectedYear = /^\d{4}$/.test(year ?? '') ? Number(year) : thisMonth.year

  const [payslips, members, profiles, previous, orgProfile] = await Promise.all([
    canSeeAll
      ? listPayslips(context.organizationId, {
          year: selected.year,
          month: selected.month,
          limit: 2000,
        })
      : listPayslips(context.organizationId, { year: selectedYear, limit: 100 }),
    canSeeAll ? listMembers(context.organizationId) : Promise.resolve([]),
    canManage ? listPayrollProfiles(context.organizationId) : Promise.resolve(new Map()),
    canManage ? listPreviousSummaries(context.organizationId, selected) : Promise.resolve(new Map()),
    canManage ? loadOrganizationProfile(context.organizationId) : Promise.resolve(null),
  ])

  // 本人: 年末調整の申告（会社が受け付けているとき）と、交付された源泉徴収票
  const yearEndYear = defaultYearEndYear(thisMonth)
  const [ownSubmission, ownDeliveries] = canSeeAll
    ? [null, []]
    : await Promise.all([
        context.settings.payroll_year_end_self_service
          ? getSubmission(context.organizationId, context.memberId, yearEndYear)
          : Promise.resolve(null),
        listDeliveries(context.organizationId, { memberId: context.memberId }),
      ])
  const employeeSlipsThisYear = !canSeeAll && payslips.some((slip) => slip.kind !== 'contract')
  const showYearEnd =
    !canSeeAll && context.settings.payroll_year_end_self_service && (ownSubmission !== null || employeeSlipsThisYear)

  // 本人: 1 年分。管理者: その月の作業台（下）と、ほかの月のまだ送っていない明細
  const rows = payslips
  const otherUnsent = unsent.filter((row) => !(row.year === selected.year && row.month === selected.month))
  const mailReady =
    orgProfile !== null &&
    resolveMailConfig(orgProfile.settings.mail_from_address, orgProfile.settings.mail_from_name) !== null

  // 給与の設定が無く、明細を作ったことも無い在籍の人は、作業台に出さない（給与を払わないメンバーもいるため）
  const payrollMembers = members.filter((member) => {
    const profile = profiles.get(member.id)
    return (
      profile?.employmentType != null ||
      previous.has(`${member.id}:salary`) ||
      previous.has(`${member.id}:contract`) ||
      payslips.some((slip) => slip.memberId === member.id)
    )
  })
  // 振込データ（全銀形式）: この月の明細の支払日ごと
  const transferSource = canManage ? readSource(context.settings.payroll_transfer_source) : null
  const payDates = [
    ...new Set(
      payslips
        .filter((slip) => slip.payDate !== null && slip.status !== 'discarded')
        .map((slip) => slip.payDate!),
    ),
  ]
  const transferGroups = canManage ? await loadTransferGroups(context.organizationId, payDates) : []

  const hiddenCount = members.filter((member) => member.isActive).length - payrollMembers.filter((member) => member.isActive).length
  const workspaceRows: MonthRow[] = canManage
    ? buildWorkspaceRows({
        members: payrollMembers.map((member) => ({
          id: member.id,
          name: member.displayName ?? member.invitedEmail,
          employeeCode: member.employeeCode,
          active: member.isActive,
          employmentType: profiles.get(member.id)?.employmentType ?? null,
        })),
        slips: payslips.map((slip) => ({
          id: slip.id,
          memberId: slip.memberId,
          kind: slip.kind,
          status: slip.status,
          netTotal: slip.netTotal,
          payDate: slip.payDate,
          recipients: slip.recipients,
          sendError: slip.sendError,
          supersededBy: slip.supersededBy,
          supersededAt: slip.supersededAt,
          correctsPayslipId: slip.correctsPayslipId,
        })),
        previous: new Map(
          [...previous].map(([key, item]) => [
            key,
            { label: item.label, netTotal: item.netTotal, nextPayDate: shiftPayDate(item.payDate, item, selected) },
          ]),
        ),
      }).map((row) => {
        const slip = row.slip === null ? null : payslips.find((item) => item.id === row.slip!.id) ?? null
        const badge = slip === null ? { label: '未作成', tone: 'gray' } : payslipBadge(slip, { canManage })
        return {
          key: row.key,
          memberId: row.memberId,
          name: row.name,
          kind: row.kind,
          kindLabel: PAYSLIP_TITLES[row.kind],
          state: row.state,
          href:
            slip === null
              ? `/payslips/new?member=${row.memberId}${row.kind === 'salary' ? '' : `&kind=${row.kind}`}&month=${selected.year}-${String(selected.month).padStart(2, '0')}`
              : `/payslips/${slip.id}`,
          slipId: slip?.id ?? null,
          netTotal: slip?.netTotal ?? null,
          payDateText: slip === null || slip.payDate === null ? null : formatPayDate(slip.payDate),
          badge,
          sendError: slip !== null && slip.sendError !== null && slip.status === 'approved',
          recipients: slip?.recipients ?? [],
          previous:
            row.previous === null
              ? null
              : { label: row.previous.label, netTotal: row.previous.netTotal, nextPayDate: row.previous.nextPayDate ?? null },
          creatable: canBulkCreate(row),
          sendable: canBulkSend(row.slip),
        }
      })
    : []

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
          作りかけの明細を削除しました（本人には送っていません）。
        </p>
      )}

      {canSeeAll && <PayslipTabs current="month" access={context.access} />}

      <p className="muted">
        {canSeeAll
          ? '雇用の方には給与明細書（賞与を使う会社は賞与明細書も）、業務委託の方には支払明細書を発行します。保存しただけでは送信されません。内容を確かめてから「本人に送る」を押してください。'
          : 'あなた宛に発行された明細です。PDF を開いて内容を確かめられます。'}
      </p>

      {otherUnsent.length > 0 && (
        <section className="panel">
          <h2>ほかの月のまだ送っていない明細（{otherUnsent.length} 件）</h2>
          <p className="muted">下の月とは別の月の、送信待ちの明細です。</p>
          <PayslipTable rows={otherUnsent} canManage={canSeeAll} nameOf={nameOf} />
        </section>
      )}

      {canSeeAll ? (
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

      {canSeeAll && !canManage && (
        <section className="panel">
          <h2>
            {selected.year}年{selected.month}月の明細（全員分・{payslips.length} 件）
          </h2>
          {payslips.length === 0 ? (
            <p className="muted">この月の明細はありません。</p>
          ) : (
            <PayslipTable rows={payslips} canManage nameOf={nameOf} />
          )}
          {payslips.some((row) => row.status === 'sent') && (
            <p>
              <a href={`/payslips/archive?month=${selected.year}-${String(selected.month).padStart(2, '0')}`}>
                この月に送った PDF を全員分まとめてダウンロード（ZIP）
              </a>
            </p>
          )}
          <p className="hint">明細を作る・送るのは、給与明細を作る権限のある人です。</p>
        </section>
      )}

      {canSeeAll && !canManage ? null : canManage ? (
        <>
          <MonthWorkspace
            key={`${selected.year}-${selected.month}`}
            year={selected.year}
            month={selected.month}
            rows={workspaceRows}
            mailReady={mailReady}
          />
          {hiddenCount > 0 && (
            <p className="hint">
              給与の設定（雇用か業務委託か）が無く、明細を作ったことも無い {hiddenCount} 人は出していません。
              「個人」のタブで設定するか、「明細を作る」から作ると出ます。
            </p>
          )}
          {transferGroups.length > 0 && (
            <section className="panel">
              <h2>振込データ（全銀形式）</h2>
              {transferSource === null ? (
                <p className="muted">
                  会社設定 →「給与」の「給与の振込元」（委託者コード・会社の口座）を入れると、ネットバンキングに取り込む振込データを作れます。
                </p>
              ) : (
                <>
                  <div className="table-scroll">
                    <table className="transfer-table">
                      <thead>
                        <tr>
                          <th>支払日</th>
                          <th className="amount">件数</th>
                          <th className="amount">振込の合計</th>
                          <th>確かめること</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {transferGroups.map((group) => (
                          <tr key={group.payDate}>
                            <td>{formatPayDate(group.payDate)}</td>
                            <td className="amount">{group.slips.length} 件</td>
                            <td className="amount">{YEN.format(group.total)} 円</td>
                            <td>
                              {group.missing.length > 0 ? (
                                <span className="warning">
                                  振込先が未登録:{' '}
                                  {group.missing.map((item, index) => (
                                    <span key={item.memberId}>
                                      {index > 0 && '、'}
                                      <Link href={`/payslips/people/${item.memberId}#payee`}>{item.name}</Link>
                                    </span>
                                  ))}
                                </span>
                              ) : group.unsent > 0 ? (
                                <span className="faint">送信前の明細 {group.unsent} 件を含みます</span>
                              ) : (
                                <span className="faint">—</span>
                              )}
                            </td>
                            <td className="transfer-action">
                              {group.missing.length === 0 ? (
                                <a className="button secondary" href={`/payslips/transfer?date=${group.payDate}`}>
                                  ダウンロード
                                </a>
                              ) : (
                                <span className="faint">作れません</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="hint">
                    支払日が同じ明細（ほかの月の分・賞与・業務委託を含む）の差引支給額を、1 つのファイルにします。
                    {transferSource.transferType === 'salary' ? '給与振込' : '総合振込'}の形式（全銀協規定・Shift_JIS）です。
                    ネットバンキングのファイル取り込みで読み込み、件数と合計がここと同じか確かめてから承認してください。
                    取り込んだ後に明細を直したときは、作り直してください。
                  </p>
                </>
              )}
            </section>
          )}
          {payslips.some((row) => row.status === 'sent') && (
            <p>
              <a href={`/payslips/archive?month=${selected.year}-${String(selected.month).padStart(2, '0')}`}>
                この月に送った PDF を全員分まとめてダウンロード（ZIP）
              </a>
            </p>
          )}
        </>
      ) : (
        <>
        {showYearEnd && (
          <Link href="/payslips/my-year-end" className="task-card">
            <span className="task-card-label">{yearEndYear}年分 年末調整の申告</span>
            <span className="task-card-status">
              {ownSubmission === null || ownSubmission.status === 'draft'
                ? ownSubmission === null
                  ? 'まだ出していません'
                  : '下書き・まだ出していません'
                : ownSubmission.status === 'submitted'
                  ? '会社に出しました'
                  : '会社が受け取りました'}
            </span>
            <span className="task-card-arrow" aria-hidden="true">
              →
            </span>
          </Link>
        )}
        {ownDeliveries.length > 0 && (
          <section className="panel">
            <h2>源泉徴収票</h2>
            <ul className="doc-list">
              {ownDeliveries.map((delivery) => (
                <li key={delivery.id}>
                  <a href={`/payslips/withholding-slips/${delivery.id}`} target="_blank" rel="noreferrer">
                    {delivery.year}年分 源泉徴収票
                  </a>
                  <span className="muted">PDF</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="panel">
          <h2>
            {selectedYear}年の明細（{rows.length} 件）
          </h2>
          {rows.length === 0 ? (
            <p className="muted">この年の明細はありません。</p>
          ) : (
            <PayslipTable rows={rows} canManage={false} nameOf={nameOf} />
          )}
        </section>
        </>
      )}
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
            <th>対象月</th>
            {canManage && <th>相手</th>}
            <th>種類</th>
            <th className="amount">差引支給額</th>
            <th>支払日</th>
            <th>状態</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const badge = payslipBadge(row, { canManage })
            return (
              <tr
                key={row.id}
                className={row.status === 'discarded' || row.supersededAt !== null ? 'inactive' : undefined}
              >
                <td>
                  <Link href={`/payslips/${row.id}`}>
                    {row.year}年{row.month}月
                  </Link>
                </td>
                {canManage && (
                  <td className="person">{nameOf(row.memberId) || row.recipient.name}</td>
                )}
                <td>{PAYSLIP_TITLES[row.kind]}</td>
                <td className="amount">{YEN.format(row.netTotal)} 円</td>
                <td>{formatPayDate(row.payDate)}</td>
                <td>
                  <span className={`badge tone-${badge.tone}`}>{badge.label}</span>
                  {row.sendError !== null && row.status === 'approved' && (
                    <div className="warning">送信に失敗しています</div>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
