/**
 * 1 人の年末調整（管理者だけ。2026-10-26・ADR 0026）。
 *
 *   1. その年の給与・賞与の明細から集めた額（作りかけ・送信待ちを含む。12 月の給与と一緒に精算するため）
 *   2. 申告内容（申告書の数字を写す）→ 保存すると下に計算の結果
 *   3. 確定 → 過不足を 12 月の給与明細書に入れる → 源泉徴収票
 */

import Link from 'next/link'
import { Fragment } from 'react'
import { notFound, redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { WITHHOLDING_COLUMN_LABELS } from '@/modules/payroll/domain/calculate'
import { EMPTY_DECLARATION, defaultYearEndYear, yearEndLineOf } from '@/modules/payroll/domain/year-end'
import { loadMemberYearEnd } from '@/modules/payroll/year-end'
import { getSubmission, listDeliveries, type YearEndSubmission } from '@/modules/payroll/year-end-self-service'
import { todayInJst, yearMonthOfDate } from '@/modules/shared/domain/month'

import { PayslipTabs } from '../../payslip-tabs'

import { DeclarationForm } from './declaration-form'
import { YearEndResultTable } from './result-table'
import {
  ApplyButton,
  DeliverSlipButton,
  FinalizeButton,
  ImportSubmissionButton,
  ReopenButton,
  ReturnSubmissionButton,
} from './year-end-buttons'

export const metadata = { title: '年末調整' }

const YEN = new Intl.NumberFormat('ja-JP')

function yen(value: number): string {
  return `${YEN.format(value)} 円`
}

function dateTime(value: string | null): string {
  if (value === null) return ''
  return new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' }).format(new Date(value))
}

/** 本人の申告の要点（取り込む前に、紙の書類と見比べるため） */
function submissionSummary(submission: YearEndSubmission): Array<[string, string]> {
  const d = submission.declaration
  const insurance = d.lifeNew + d.lifeOld + d.careMedical + d.pensionNew + d.pensionOld
  const rows: Array<[string, string]> = [
    ['配偶者', d.spouse === null ? 'なし' : `${d.spouse.name}（所得の見積 ${yen(d.spouse.income)}）`],
    ['扶養親族など', d.relatives.length === 0 ? 'なし' : d.relatives.map((relative) => `${relative.name}（${relative.relation}）`).join('、')],
    ['前の勤務先', d.previousJobs.length === 0 ? 'なし' : d.previousJobs.map((job) => job.payer).join('、')],
    ['生命保険料など（払った額の合計）', yen(insurance)],
    ['地震保険料', yen(d.earthquake)],
    ['本人が払った社会保険料', yen(d.socialDeclared)],
    ['小規模企業共済等掛金', yen(d.smallBusiness)],
    ['住宅借入金等特別控除額', yen(d.housingLoan)],
  ]
  if (d.otherIncome > 0) rows.splice(0, 0, ['給与以外の所得の見積額', yen(d.otherIncome)])
  return rows
}

export default async function YearEndMemberPage({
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
  if (!can(context.access, 'payroll.year_end')) redirect('/settings/no-permission')

  const members = await listMembers(context.organizationId)
  const member = members.find((item) => item.id === memberId)
  if (member === undefined) notFound()

  const selectedYear = /^\d{4}$/.test(year ?? '') ? Number(year) : defaultYearEndYear(yearMonthOfDate(todayInJst()))
  const thisYear = yearMonthOfDate(todayInJst())?.year ?? selectedYear
  const [loaded, submission, deliveries] = await Promise.all([
    loadMemberYearEnd(context.organizationId, memberId, selectedYear),
    getSubmission(context.organizationId, memberId, selectedYear),
    listDeliveries(context.organizationId, { memberId, year: selectedYear }),
  ])
  const delivery = deliveries[0] ?? null
  const selfService = context.settings.payroll_year_end_self_service
  const { profile, record, payroll, outcome, stale } = loaded
  const name = member.displayName ?? member.invitedEmail
  const finalized = record?.status === 'finalized'
  const shown = finalized && record.result !== null ? record.result : outcome.ok ? outcome.result : null
  const retiredInYear = profile.retiredOn !== null && profile.retiredOn.startsWith(String(selectedYear))
  const line = shown === null ? null : yearEndLineOf(shown.difference)
  const applyMonth = record?.declaration.applyMonth ?? 12

  return (
    <main>
      <div className="page-head">
        <h1>{name} さんの年末調整</h1>
        <div className="button-row">
          <Link href={`/payslips/year-end?year=${selectedYear}`} className="button secondary">
            年末調整の一覧へ
          </Link>
          <Link href={`/payslips/people/${memberId}`} className="button secondary">
            給与の設定
          </Link>
        </div>
      </div>

      <PayslipTabs current="year_end" access={context.access} />

      <MonthSwitch
        label="year"
        selected={{ year: selectedYear, month: 1 }}
        latest={{ year: thisYear, month: 1 }}
        hrefFor={(value) => `/payslips/year-end/${memberId}?year=${value}`}
      />

      <section className="panel">
        <h2>{selectedYear}年に払った給与・賞与</h2>
        <dl className="kv">
          <dt>所得税の欄（給与の設定）</dt>
          <dd>{WITHHOLDING_COLUMN_LABELS[profile.withholdingColumn]}</dd>
          <dt>給与・賞与の総額（所得税の対象）</dt>
          <dd>{yen(payroll.paid)}</dd>
          <dt>給与から引いた社会保険料等</dt>
          <dd>{yen(payroll.socialPayroll)}</dd>
          <dt>徴収した所得税</dt>
          <dd>{yen(payroll.withheld)}</dd>
          <dt>数えた明細</dt>
          <dd>
            {payroll.count} 枚{payroll.unsent > 0 ? `（うち まだ送っていない ${payroll.unsent} 枚）` : ''}
          </dd>
        </dl>
        <p className="hint">
          支払日が {selectedYear}年の給与明細書・賞与明細書を、作りかけ・送信待ちも含めて数えています（12 月の給与と一緒に精算するため）。
          12 月の給与明細書を先に作って保存してから、ここで確定してください。
        </p>
        {payroll.count === 0 && <p className="notice">この年に支払日がある給与・賞与の明細がありません。</p>}
      </section>

      {!outcome.ok && outcome.reason === 'not_target' && (
        <section className="panel">
          <h2>年末調整の対象ではありません</h2>
          <p>{outcome.message}</p>
          <p className="hint">源泉徴収票は、年末調整をしないまま（支払金額と徴収した税額だけ）作れます。</p>
        </section>
      )}
      {!outcome.ok && outcome.reason === 'no_table' && <p className="notice error">{outcome.message}</p>}

      {record?.broken === true && (
        <p className="notice error">保存してある申告内容が読めませんでした。入れ直して保存してください。</p>
      )}

      {(selfService || (submission !== null && submission.status !== 'draft')) && (
        <section className="panel">
          <h2>本人からの申告</h2>
          {submission === null || submission.status === 'draft' ? (
            <p className="muted">
              {submission === null
                ? 'まだ出ていません。本人の「給与明細 → 年末調整の申告」から出せます。紙の申告書で受け取ったときは、下の申告内容に写してください。'
                : '本人が入力中です（まだ会社に出していません）。'}
            </p>
          ) : (
            <>
              <p>
                <span className={`badge ${submission.status === 'accepted' ? 'tone-green' : 'tone-orange'}`}>
                  {submission.status === 'accepted' ? '取り込み済み' : '取り込み待ち'}
                </span>{' '}
                {dateTime(submission.submittedAt)} に本人が出しました
                {submission.status === 'accepted' && `。${dateTime(submission.acceptedAt)} に取り込みました`}。
              </p>
              {submission.broken ? (
                <p className="notice error">本人の申告を読めませんでした。差し戻して、入れ直してもらってください。</p>
              ) : (
                <dl className="kv">
                  {submissionSummary(submission).map(([label, value]) => (
                    <Fragment key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </Fragment>
                  ))}
                </dl>
              )}
              <p className="hint">
                控除証明書・前の勤務先の源泉徴収票などの書類は、本人から受け取って見比べてください（画面の申告だけでは証明になりません）。
              </p>
              <div className="stack">
                {submission.status === 'submitted' && !submission.broken && !finalized && (
                  <ImportSubmissionButton memberId={memberId} year={selectedYear} replaces={record !== null} />
                )}
                {submission.status === 'submitted' && finalized && (
                  <p className="hint">確定済みのため取り込めません。取り込むときは、下の「確定を取り消す」を押してからにしてください。</p>
                )}
                {memberId !== context.memberId && <ReturnSubmissionButton memberId={memberId} year={selectedYear} />}
              </div>
            </>
          )}
          <p className="hint" style={{ marginTop: 14 }}>
            源泉徴収票の電子交付への同意:{' '}
            {submission?.electronicConsentAt != null ? `あり（${dateTime(submission.electronicConsentAt)}）` : 'なし（紙で渡します）'}
          </p>
        </section>
      )}

      <section className="panel">
        <h2>申告内容{selfService ? '（会社で使う内容）' : ''}</h2>
        <DeclarationForm
          memberId={memberId}
          year={selectedYear}
          initial={record?.declaration ?? EMPTY_DECLARATION}
          finalized={finalized}
          retiredInYear={retiredInYear}
        />
      </section>

      {shown !== null && (
        <section className="panel">
          <h2>
            計算の結果{finalized ? `（確定済み・${record.finalizedAt?.slice(0, 10).replaceAll('-', '/') ?? ''}）` : record === null ? '（申告書なしで計算）' : '（入力中）'}
          </h2>
          {stale && (
            <p className="notice error">
              確定した後に、給与・賞与の明細（総額・所得税・社会保険料）が変わっています。確定を取り消して、確定し直してください。
            </p>
          )}
          <YearEndResultTable result={shown} />
          {shown.warnings.map((text) => (
            <p key={text} className="notice">
              {text}
            </p>
          ))}
          {shown.notes.length > 0 && (
            <ul className="hint">
              {shown.notes.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          )}

          <div className="stack">
            {!finalized && record !== null && (
              <FinalizeButton
                memberId={memberId}
                year={selectedYear}
                summary={`年税額 ${yen(shown.annualTax)}、${shown.difference < 0 ? `還付 ${yen(-shown.difference)}` : shown.difference > 0 ? `徴収 ${yen(shown.difference)}` : '過不足なし'}で確定します。`}
              />
            )}
            {!finalized && record === null && (
              <p className="hint">申告書が無い人も、上の「申告内容を保存して計算する」を一度押すと確定できます。</p>
            )}
            {finalized && (
              <>
                <ApplyButton
                  memberId={memberId}
                  year={selectedYear}
                  month={applyMonth}
                  line={line === null ? '過不足が無いことを（年末調整の行を外して）' : `「${line.name}」${yen(line.amount)}`}
                />
                <ReopenButton memberId={memberId} year={selectedYear} />
              </>
            )}
          </div>
        </section>
      )}

      <section className="panel">
        <h2>源泉徴収票</h2>
        <p className="muted">
          {finalized
            ? '確定した年末調整の結果で作ります。'
            : outcome.ok
              ? 'まだ確定していないため、年末調整をしていない形（支払金額と徴収した税額だけ）で作ります。確定してから作り直してください。'
              : '年末調整の対象でないため、支払金額と徴収した税額だけで作ります。'}
          本人に渡す「受給者交付用」です。マイナンバーの欄はありません。
        </p>
        <p>
          <a className="button secondary" href={`/payslips/year-end/${memberId}/withholding-slip?year=${selectedYear}`}>
            {selectedYear}年分の源泉徴収票（PDF）
          </a>
        </p>
        {submission?.electronicConsentAt != null ? (
          <div className={`status-callout${delivery !== null ? ' is-done' : ' is-sent'}`}>
            <strong>
              {delivery === null
                ? '本人は電子での受け取りに同意済み'
                : `${dateTime(delivery.publishedAt)} に本人の画面に交付しました${delivery.adjusted ? '' : '（年末調整をしていない形）'}`}
            </strong>
            <span>
              {delivery === null
                ? '本人の画面に交付すると、紙で渡す必要はありません。'
                : '内容を直したときは、作り直して出し直してください（本人の画面は新しい方に差し替わり、前の分は記録として残ります）。'}
            </span>
            <div style={{ marginTop: 10 }}>
              <DeliverSlipButton memberId={memberId} year={selectedYear} redeliver={delivery !== null} />
            </div>
          </div>
        ) : (
          delivery !== null && (
            <div className="status-callout">
              <strong>{dateTime(delivery.publishedAt)} に本人の画面に交付しました</strong>
              <span>その後、本人が電子での受け取りをやめています。紙でも渡してください。</span>
            </div>
          )
        )}
        <p className="hint">
          市区町村へ出す給与支払報告書（個人別明細書）は、同じ数字を eLTAX か市区町村の様式に写し、マイナンバーを足して出します。
          令和8年分からは、給与支払報告書を出せば税務署へ源泉徴収票を出したことになります。
        </p>
      </section>
    </main>
  )
}
