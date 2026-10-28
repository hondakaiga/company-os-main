/**
 * 本人の年末調整の申告（2026-10-27・041・ADR 0027）。
 *
 * 会社設定で「年末調整の申告を社員の画面から受け付ける」がオンのときだけ使える。
 * 扶養している家族・保険料などを入れて会社に出す。会社が取り込むまでは直して出し直せる。
 * 源泉徴収票を画面で受け取るかどうか（電子交付への同意）もここで選ぶ。
 * スマホで入れることを考え、説明は短く、入れる欄だけを上から順に並べる。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { EMPTY_DECLARATION, defaultYearEndYear, filingDeadlineOf } from '@/modules/payroll/domain/year-end'
import { getSubmission } from '@/modules/payroll/year-end-self-service'
import { listPayslips } from '@/modules/payslips/repository'
import { todayInJst, yearMonthOfDate } from '@/modules/shared/domain/month'

import { DeclarationForm } from '../year-end/[memberId]/declaration-form'

import { ConsentForm } from './consent-form'

export const metadata = { title: '年末調整の申告' }

function dateText(value: string | null): string {
  if (value === null) return ''
  return new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' }).format(new Date(value))
}

export default async function MyYearEndPage() {
  const context = await requireMember()
  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')

  const year = defaultYearEndYear(yearMonthOfDate(todayInJst()))
  if (!context.settings.payroll_year_end_self_service) {
    return (
      <main>
        <h1>年末調整の申告</h1>
        <p className="notice">この会社では、年末調整の申告を紙の申告書で受け付けています。会社の担当者に出してください。</p>
        <p>
          <Link href="/payslips">← 給与明細へ</Link>
        </p>
      </main>
    )
  }

  const [submission, slips] = await Promise.all([
    getSubmission(context.organizationId, context.memberId, year),
    listPayslips(context.organizationId, { memberId: context.memberId, year, limit: 100 }),
  ])
  const contractOnly = slips.length > 0 && slips.every((slip) => slip.kind === 'contract')
  const status = submission?.status ?? null
  const locked = status === 'accepted'

  return (
    <main className="self-year-end">
      <p className="back-link">
        <Link href="/payslips">← 給与明細</Link>
      </p>
      <h1>{year}年分 年末調整の申告</h1>

      <div className={`status-callout${locked ? ' is-done' : status === 'submitted' ? ' is-sent' : ''}`} role="status">
        <strong>
          {status === null
            ? 'まだ出していません'
            : status === 'draft'
              ? '下書き（まだ会社に出していません）'
              : status === 'submitted'
                ? `${dateText(submission!.submittedAt)} に会社に出しました`
                : '会社が受け取りました'}
        </strong>
        <span>
          {status === 'accepted'
            ? '直したいところがあれば、会社の担当者に伝えてください。'
            : status === 'submitted'
              ? '会社が取り込むまでは、直して出し直せます。'
              : '扶養している家族・保険料などを入れて「会社に出す」を押してください。保険料の控除証明書などの書類は、会社に渡してください。'}
        </span>
      </div>

      {contractOnly ? (
        <p className="notice">業務委託の方は、年末調整の対象ではありません（確定申告をします）。</p>
      ) : (
        <section className="panel">
          <h2>申告の内容</h2>
          <p className="hint">
            当てはまるところだけ入れてください。分からない欄は空のままで大丈夫です。税額は会社が計算し、12 月の給与で精算します。
          </p>
          {submission?.broken === true && (
            <p className="notice error">前に保存した内容を読めませんでした。お手数ですが入れ直してください。</p>
          )}
          <DeclarationForm
            mode="self"
            memberId={context.memberId}
            year={year}
            initial={submission?.declaration ?? EMPTY_DECLARATION}
            finalized={locked}
            retiredInYear={false}
            submitted={status === 'submitted'}
          />
        </section>
      )}

      <section className="panel">
        <h2>源泉徴収票</h2>
        <ConsentForm
          year={year}
          consented={submission?.electronicConsentAt != null}
          deadline={filingDeadlineOf(year).replace(/^(\d{4})-(\d{2})-(\d{2})$/, (_, y: string, m: string, d: string) => `${y}年${Number(m)}月${Number(d)}日`)}
        />
      </section>
    </main>
  )
}
