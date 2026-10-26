/**
 * 1 人ぶんの給与のページ（管理者だけ）。031・ADR 0018。
 *
 *   上: 送った明細の PDF（年ごと）と、まとめてダウンロード（ZIP）
 *   中: 標準報酬月額の見直し（定時決定・随時改定の候補。給与の自動計算をオンにした会社で、社会保険に入っている人だけ）
 *   下: 給与計算の設定（社会保険・扶養・住民税など）
 */

import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import type { OrganizationSettings } from '@/modules/organizations/settings'
import { PREFECTURE_LABELS } from '@/modules/payroll/domain/rates'
import { getPayrollProfile, payrollCompanyOf } from '@/modules/payroll/repository'
import { loadStandardReview } from '@/modules/payroll/standard-review'
import { isArchivable } from '@/modules/payslips/archive'
import { PAYSLIP_TITLES, formatPayDate } from '@/modules/payslips/domain/payslip'
import { listPayslips } from '@/modules/payslips/repository'
import { todayInJst, yearMonthOfDate } from '@/modules/shared/domain/month'

import { PayslipTabs } from '../../payslip-tabs'

import { PayrollProfileForm } from './profile-form'
import { StandardReviewSection } from './standard-review'

export const metadata = { title: '給与明細（個人）' }

const YEN = new Intl.NumberFormat('ja-JP')

export default async function PayslipPersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ memberId: string }>
  searchParams: Promise<{ year?: string }>
}) {
  const { memberId } = await params
  const { year } = await searchParams
  const context = await requireMember()
  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'payslip.manage')) redirect('/settings/no-permission')

  const members = await listMembers(context.organizationId)
  const member = members.find((item) => item.id === memberId)
  if (member === undefined) notFound()

  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selectedYear = /^\d{4}$/.test(year ?? '') ? Number(year) : thisMonth.year

  const [payslips, profile] = await Promise.all([
    listPayslips(context.organizationId, { memberId, year: selectedYear, limit: 100 }),
    getPayrollProfile(context.organizationId, memberId),
  ])
  const sent = payslips.filter(isArchivable).sort((a, b) => a.month - b.month)
  const name = member.displayName ?? member.invitedEmail
  const showReview =
    context.settings.payroll_auto_calc_enabled && profile.socialInsurance && profile.employmentType !== 'contractor'
  const review = showReview ? await loadStandardReview(context.organizationId, memberId, profile) : null

  return (
    <main>
      <div className="page-head">
        <h1>{name} さんの給与</h1>
        <div className="button-row">
          <Link href={`/payslips/new?member=${memberId}`} className="button">
            この人の明細を作る
          </Link>
          {context.settings.payroll_bonus_enabled && profile.employmentType !== 'contractor' && (
            <Link href={`/payslips/new?member=${memberId}&kind=bonus`} className="button secondary">
              賞与の明細を作る
            </Link>
          )}
          <Link href={`/payslips/people?year=${selectedYear}`} className="button secondary">
            個人の一覧へ
          </Link>
        </div>
      </div>

      <PayslipTabs current="people" />

      <MonthSwitch
        label="year"
        selected={{ year: selectedYear, month: 1 }}
        latest={thisMonth}
        hrefFor={(value) => `/payslips/people/${memberId}?year=${value}`}
      />

      <section className="panel">
        <h2>
          {selectedYear}年に送った明細（{sent.length} 枚）
        </h2>
        {sent.length === 0 ? (
          <p className="muted">この年に送った明細はありません。</p>
        ) : (
          <>
            <p>
              <a
                className="button"
                href={`/payslips/archive?member=${memberId}&year=${selectedYear}`}
              >
                {selectedYear}年の PDF をまとめてダウンロード（ZIP）
              </a>
            </p>
            <p className="hint">
              本人に届いたものと同じ PDF です。税理士に渡すときはこの ZIP をそのまま送れます。
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>対象月</th>
                    <th>種類</th>
                    <th className="amount">差引支給額</th>
                    <th>支払日</th>
                    <th>PDF</th>
                  </tr>
                </thead>
                <tbody>
                  {sent.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link href={`/payslips/${row.id}`}>{row.month}月</Link>
                      </td>
                      <td>
                        {PAYSLIP_TITLES[row.kind]}
                        {row.correctsPayslipId !== null ? '（訂正版）' : ''}
                      </td>
                      <td className="amount">{YEN.format(row.netTotal)} 円</td>
                      <td>{formatPayDate(row.payDate)}</td>
                      <td>
                        <a href={`/payslips/${row.id}/pdf`} target="_blank" rel="noreferrer">
                          開く
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {payslips.length > sent.length && (
          <p className="muted">
            まだ送っていない明細・破棄した明細・訂正前の明細は、ここには出しません（「給与明細」の一覧で確かめられます）。
          </p>
        )}
      </section>

      {review !== null && <StandardReviewSection memberId={memberId} review={review} />}

      <section className="panel">
        <h2>{context.settings.payroll_auto_calc_enabled ? '給与計算の設定' : '雇用か業務委託か'}</h2>
        {context.settings.payroll_auto_calc_enabled ? (
          <p className="muted">
            明細を作る画面の「総額から計算」で「控除を計算して入れる」を押すと、ここの設定で健康保険・厚生年金・雇用保険・
            所得税・住民税を計算して控除の欄に入れます。
          </p>
        ) : (
          <p className="muted">明細の種類（給与明細書・支払明細書）を決めるために使います。</p>
        )}
        <PayrollProfileForm
          memberId={memberId}
          profile={profile}
          companyHealth={companyHealthOf(context.settings)}
          currentFiscalYear={currentResidentFiscalYear()}
          autoCalcEnabled={context.settings.payroll_auto_calc_enabled}
        />
      </section>
    </main>
  )
}

/** 個人の設定で「会社の設定と同じ」と出すための、会社の健康保険の説明。 */
function companyHealthOf(settings: OrganizationSettings): { label: string; union: boolean } {
  const company = payrollCompanyOf(settings)
  if (company.healthRatePercent !== null) return { label: '健康保険組合', union: true }
  if (company.prefecture !== null) return { label: PREFECTURE_LABELS[company.prefecture], union: false }
  return { label: '未設定', union: false }
}

/** いまの住民税の年度（6 月始まり。日本時間） */
function currentResidentFiscalYear(): number {
  const today = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  return today.month >= 6 ? today.year : today.year - 1
}
