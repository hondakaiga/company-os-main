/**
 * 1 人の年末調整（管理者だけ。2026-10-26・ADR 0026）。
 *
 *   1. その年の給与・賞与の明細から集めた額（作りかけ・送信待ちを含む。12 月の給与と一緒に精算するため）
 *   2. 申告内容（申告書の数字を写す）→ 保存すると下に計算の結果
 *   3. 確定 → 過不足を 12 月の給与明細書に入れる → 源泉徴収票
 */

import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { WITHHOLDING_COLUMN_LABELS } from '@/modules/payroll/domain/calculate'
import { EMPTY_DECLARATION, defaultYearEndYear, yearEndLineOf } from '@/modules/payroll/domain/year-end'
import { loadMemberYearEnd } from '@/modules/payroll/year-end'
import { todayInJst, yearMonthOfDate } from '@/modules/shared/domain/month'

import { PayslipTabs } from '../../payslip-tabs'

import { DeclarationForm } from './declaration-form'
import { YearEndResultTable } from './result-table'
import { ApplyButton, FinalizeButton, ReopenButton } from './year-end-buttons'

export const metadata = { title: '年末調整' }

const YEN = new Intl.NumberFormat('ja-JP')

function yen(value: number): string {
  return `${YEN.format(value)} 円`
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
  if (!can(context.role, 'payslip.manage')) redirect('/settings/no-permission')

  const members = await listMembers(context.organizationId)
  const member = members.find((item) => item.id === memberId)
  if (member === undefined) notFound()

  const selectedYear = /^\d{4}$/.test(year ?? '') ? Number(year) : defaultYearEndYear(yearMonthOfDate(todayInJst()))
  const thisYear = yearMonthOfDate(todayInJst())?.year ?? selectedYear
  const loaded = await loadMemberYearEnd(context.organizationId, memberId, selectedYear)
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

      <PayslipTabs current="year_end" />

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

      <section className="panel">
        <h2>申告内容</h2>
        <DeclarationForm
          key={record?.updatedAt ?? 'new'}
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
          <a className="button" href={`/payslips/year-end/${memberId}/withholding-slip?year=${selectedYear}`}>
            {selectedYear}年分の源泉徴収票（PDF）
          </a>
        </p>
        <p className="hint">
          市区町村へ出す給与支払報告書（個人別明細書）は、同じ数字を eLTAX か市区町村の様式に写し、マイナンバーを足して出します。
          令和8年分からは、給与支払報告書を出せば税務署へ源泉徴収票を出したことになります。
        </p>
      </section>
    </main>
  )
}
