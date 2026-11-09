/**
 * 年末調整の一覧（管理者だけ。2026-10-26・ADR 0026）。
 *
 *   上: 雇用の人ごとの年末調整の状態（未入力・入力中・確定・対象外）と過不足
 *   下: 業務委託の人ごとの 1 年の報酬と、支払調書
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { defaultYearEndYear, filingDeadlineOf } from '@/modules/payroll/domain/year-end'
import { CONTRACT_WITHHOLDING_LABELS } from '@/modules/payroll/domain/rates'
import { listPayrollProfiles } from '@/modules/payroll/repository'
import { loadCompanyYearEnd } from '@/modules/payroll/year-end'
import { listDeliveries, listSubmissions } from '@/modules/payroll/year-end-self-service'
import { todayInJst, yearMonthOfDate } from '@/modules/shared/domain/month'

import { PayslipTabs } from '../payslip-tabs'

export const metadata = { title: '年末調整' }

const YEN = new Intl.NumberFormat('ja-JP')

function yen(value: number): string {
  return `${YEN.format(value)} 円`
}

function dateText(value: string): string {
  const [year, month, day] = value.split('-')
  return `${Number(year)}年${Number(month)}月${Number(day)}日`
}

/** 支払調書の提出が要る目安（同じ人への 1 年の支払が 5 万円超。消費税を分けて書いていれば税抜で判定してよい） */
const REPORT_THRESHOLD = 50000

export default async function YearEndListPage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const { year } = await searchParams
  const context = await requireMember()
  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')
  if (!can(context.access, 'payroll.year_end')) redirect('/settings/no-permission')

  const today = yearMonthOfDate(todayInJst())
  const selectedYear = /^\d{4}$/.test(year ?? '') ? Number(year) : defaultYearEndYear(today)
  const selfService = context.settings.payroll_year_end_self_service
  const [members, company, profiles, submissions, deliveries] = await Promise.all([
    listMembers(context.organizationId),
    loadCompanyYearEnd(context.organizationId, selectedYear),
    listPayrollProfiles(context.organizationId),
    listSubmissions(context.organizationId, selectedYear),
    listDeliveries(context.organizationId, { year: selectedYear }),
  ])
  const deliveredTo = new Set(deliveries.map((delivery) => delivery.memberId))
  const waiting = [...submissions.values()].filter((submission) => submission.status === 'submitted').length
  const nameOf = new Map(members.map((member) => [member.id, member.displayName ?? member.invitedEmail]))

  const rows = [...company.members.values()].sort((a, b) =>
    (nameOf.get(a.memberId) ?? '').localeCompare(nameOf.get(b.memberId) ?? '', 'ja'),
  )
  const done = rows.filter((row) => row.record?.status === 'finalized').length
  const targets = rows.filter((row) => row.outcome.ok).length

  // 業務委託: 人ごとの 1 年の報酬
  const contractors = new Map<string, { paid: number; tax: number; consumptionTax: number; count: number }>()
  for (const slip of company.contractSlips) {
    const current = contractors.get(slip.memberId) ?? { paid: 0, tax: 0, consumptionTax: 0, count: 0 }
    current.paid += slip.taxableTotal
    current.consumptionTax += slip.consumptionTax
    current.count += 1
    current.tax += slip.items
      .filter((item) => item.section === 'deduction' && item.category === 'income_tax')
      .reduce((acc, item) => acc + item.amount, 0)
    contractors.set(slip.memberId, current)
  }
  const deadline = filingDeadlineOf(selectedYear)

  return (
    <main>
      <div className="page-head">
        <h1>給与明細</h1>
        <Link href="/payslips/new" className="button">
          明細を作る
        </Link>
      </div>

      <PayslipTabs current="year_end" access={context.access} />

      <MonthSwitch
        label="year"
        selected={{ year: selectedYear, month: 1 }}
        latest={{ year: today?.year ?? selectedYear, month: 1 }}
        hrefFor={(value) => `/payslips/year-end?year=${value}`}
      />

      <section className="panel">
        <h2>{selectedYear}年分の年末調整</h2>
        <p className="muted">
          12 月の給与明細書を作って保存した後に、1 人ずつ申告書の数字を入れて確定し、過不足を 12 月の給与明細書に入れます。
          源泉徴収票を本人に渡し、給与支払報告書を市区町村に出す期限は <strong>{dateText(deadline)}</strong> です。
          年末調整で預かった・返した所得税は、翌年 1 月 10 日（納期の特例は 1 月 20 日）までに納めます（土日祝日なら翌営業日）。
        </p>
        <p>
          確定 {done} 人 ／ 対象 {targets} 人
          {waiting > 0 && (
            <>
              {' '}
              ／ <strong>本人の申告の取り込み待ち {waiting} 人</strong>
            </>
          )}
        </p>
        {rows.length === 0 ? (
          <p className="muted">この年に給与・賞与を払った雇用の人はいません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>氏名</th>
                  <th className="amount">総額</th>
                  <th>状態</th>
                  {(selfService || submissions.size > 0) && <th>本人の申告</th>}
                  <th className="amount">過不足</th>
                  <th>源泉徴収票</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const finalized = row.record?.status === 'finalized' ? row.record.result : null
                  const shown = finalized ?? (row.outcome.ok ? row.outcome.result : null)
                  const status = !row.outcome.ok
                    ? '対象外'
                    : finalized !== null
                      ? row.stale
                        ? '確定済み（明細が変わった）'
                        : '確定済み'
                      : row.record !== null
                        ? '入力中'
                        : '未入力'
                  return (
                    <tr key={row.memberId}>
                      <td>
                        <Link href={`/payslips/year-end/${row.memberId}?year=${selectedYear}`}>{nameOf.get(row.memberId) ?? '（不明）'}</Link>
                      </td>
                      <td className="amount">{yen(row.payroll.paid)}</td>
                      <td>
                        <span className={`badge ${status === '確定済み' ? 'tone-green' : status === '対象外' ? '' : 'tone-orange'}`}>
                          {status}
                        </span>
                      </td>
                      {(selfService || submissions.size > 0) && (
                        <td>
                          {(() => {
                            const submission = submissions.get(row.memberId)
                            if (submission === undefined || submission.status === 'draft') return <span className="faint">{submission === undefined ? '—' : '入力中'}</span>
                            return submission.status === 'submitted' ? (
                              <span className="badge tone-orange">取り込み待ち</span>
                            ) : (
                              <span className="badge tone-green">取り込み済み</span>
                            )
                          })()}
                        </td>
                      )}
                      <td className="amount">
                        {shown === null
                          ? '—'
                          : shown.difference < 0
                            ? `還付 ${yen(-shown.difference)}`
                            : shown.difference > 0
                              ? `徴収 ${yen(shown.difference)}`
                              : 'なし'}
                      </td>
                      <td>
                        {deliveredTo.has(row.memberId) ? (
                          <span className="badge tone-green">画面に交付済み</span>
                        ) : submissions.get(row.memberId)?.electronicConsentAt != null ? (
                          <span className="faint">電子交付の同意あり</span>
                        ) : (
                          <span className="faint">紙で渡す</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">
          「未入力」の過不足は、申告書が無い（扶養などが無い）として出した見込みです。乙欄・丙欄・非居住者・年の途中で退職した人・
          給与が 2,000 万円を超える人は、年末調整をしません（源泉徴収票は作ります）。
        </p>
      </section>

      <section className="panel">
        <h2>業務委託の支払調書</h2>
        <p className="muted">
          業務委託の方へ {selectedYear}年に支払った報酬（送信済みの支払明細書）です。源泉徴収の対象の報酬（原稿料・デザイン料・講演料・
          士業の報酬など）で、同じ人への 1 年の支払が 5 万円を超える（外交員などは 50 万円を超える）と、支払調書を税務署に出します。
          期限は <strong>{dateText(deadline)}</strong> です。
        </p>
        {contractors.size === 0 ? (
          <p className="muted">この年に支払った業務委託の報酬はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>支払先</th>
                  <th>源泉徴収（いまの設定）</th>
                  <th className="amount">報酬（税抜）</th>
                  <th className="amount">源泉徴収税額</th>
                  <th>支払調書</th>
                </tr>
              </thead>
              <tbody>
                {[...contractors.entries()].map(([memberId, total]) => {
                  const profile = profiles.get(memberId)
                  const needed = total.tax > 0 && total.paid > REPORT_THRESHOLD
                  return (
                    <tr key={memberId}>
                      <td>{nameOf.get(memberId) ?? '（不明）'}</td>
                      <td>{CONTRACT_WITHHOLDING_LABELS[profile?.contractWithholding ?? 'none']}</td>
                      <td className="amount">{yen(total.paid)}</td>
                      <td className="amount">{yen(total.tax)}</td>
                      <td>
                        <a href={`/payslips/year-end/contract/${memberId}?year=${selectedYear}`}>PDF</a>
                        {needed ? '（提出が要る見込み）' : total.tax === 0 ? '（源泉徴収なし）' : '（5 万円以下）'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">
          支払金額は、消費税を分けて書いているため税抜で載せ、消費税の額を摘要に書きます。源泉徴収をしていない報酬（販売の業務委託など）は、
          多くの場合この支払調書の対象ではありません。迷ったら税理士に確認してください。マイナンバー・法人番号の欄は、提出するときに書き足します。
        </p>
      </section>
    </main>
  )
}
