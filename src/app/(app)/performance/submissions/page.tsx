/**
 * 提出履歴（2026-11-07 利用者の指示「過去の提出実績も見える化できますか」）。
 *
 * 1 か月ぶんの提出を、社員ごとの小さなカレンダーで見る。
 *   - 色: 稼働ありで提出（緑）・稼働なしで提出（灰）・未提出（橙）・対象外（無色）
 *   - 点: 遅れて提出（日本時間で翌日以降に出した）
 *   - 数字: 提出率（出すべき日のうち出した割合）・未提出の日数・遅れの日数
 *
 * 【スマホは縦にスクロールするだけ】
 *   社員 × 日付の大きな表にすると横にスクロールが要る（31 列）。
 *   社員ごとに 7 列のカレンダーにして、縦に並べる。パソコンでは横に 2〜3 枚並ぶ。
 *
 * 【判定は本日の提出状況と同じ】（domain の buildSubmissionHistory → submissionStatus）
 *
 * 見られるのは全員分の実績を見られる人（performance.view_all）。
 * マスを押すと、出した日はその日の実績へ、未提出の日は（代理入力できる人なら）その日の登録へ進む。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { datesInMonth, weekdayIndex } from '@/modules/performance/domain/schedule'
import { toSubmissionTargets } from '@/modules/performance/domain/submission'
import {
  buildSubmissionHistory,
  type HistoryCell,
  type MemberHistory,
} from '@/modules/performance/domain/submission-history'
import {
  listDayHistory,
  listSubmissionExceptionRange,
  listSubmissionSettings,
} from '@/modules/performance/repository'
import { formatJstShortMinute } from '@/modules/shared/domain/date-time'
import {
  formatYearMonth,
  monthRange,
  parseYearMonth,
  todayInJst,
  yearMonthOfDate,
  type YearMonth,
} from '@/modules/shared/domain/month'

export const metadata = { title: '提出履歴' }

const WEEKDAY_HEAD = ['月', '火', '水', '木', '金', '土', '日']

type HistorySort = 'missing' | 'kana'
const SORT_LABELS: Record<HistorySort, string> = {
  missing: '未提出の多い順',
  kana: 'あいうえお順',
}
const COLLATOR = new Intl.Collator('ja', { sensitivity: 'base', numeric: true })

const STATE_TEXT: Record<HistoryCell['state'], string> = {
  submitted_worked: '稼働ありで提出',
  submitted_not_worked: '稼働なしで提出',
  not_submitted: '未提出',
  excluded: '対象外',
  pending: '今日（まだ）',
  future: '',
}

/** 2026-11-03 → 11/3 */
function shortDate(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
}

/** マスを押したときの説明（長押し・マウスを乗せると出る） */
function describe(cell: HistoryCell): string {
  const parts = [shortDate(cell.date), STATE_TEXT[cell.state]]
  if (cell.submittedAt !== null) parts.push(`${formatJstShortMinute(cell.submittedAt)} 提出`)
  if (cell.late) parts.push('（遅れ）')
  if (cell.submittedAt !== null && !cell.isTarget) parts.push('（対象外の日）')
  return parts.filter((part) => part !== '').join(' ')
}

function MiniCalendar({
  history,
  canManage,
  today,
}: {
  history: MemberHistory
  canManage: boolean
  today: string
}) {
  const first = history.cells[0]
  const blanks = first === undefined ? 0 : weekdayIndex(first.date)

  return (
    <div className="history-cal" role="grid" aria-label={`${history.displayName}さんの提出`}>
      {WEEKDAY_HEAD.map((label) => (
        <span key={label} className="history-head" aria-hidden="true">
          {label}
        </span>
      ))}
      {Array.from({ length: blanks }, (_, index) => (
        <span key={`blank-${index}`} className="history-cell is-blank" aria-hidden="true" />
      ))}
      {history.cells.map((cell) => {
        const className = [
          'history-cell',
          `is-${cell.state.replaceAll('_', '-')}`,
          cell.late ? 'is-late' : '',
          cell.date === today ? 'is-today' : '',
          cell.submittedAt !== null && !cell.isTarget ? 'is-extra' : '',
        ]
          .filter((name) => name !== '')
          .join(' ')
        const day = Number(cell.date.slice(8, 10))
        const label = describe(cell)

        if (cell.dayId !== null) {
          return (
            <Link key={cell.date} href={`/performance/${cell.dayId}`} className={className} title={label} aria-label={label} prefetch={false}>
              {day}
            </Link>
          )
        }
        if (cell.state === 'not_submitted' && canManage) {
          return (
            <Link
              key={cell.date}
              href={`/performance/new?member=${history.memberId}&date=${cell.date}`}
              className={className}
              title={`${label}（押すと代わりに登録）`}
              aria-label={`${label}。押すと代わりに登録`}
              prefetch={false}
            >
              {day}
            </Link>
          )
        }
        return (
          <span key={cell.date} className={className} title={label === '' ? undefined : label} aria-label={label === '' ? undefined : label}>
            {day}
          </span>
        )
      })}
    </div>
  )
}

export default async function SubmissionHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; sort?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.access, 'performance.view_all')) redirect('/settings/no-permission')

  const { month, sort: sortParam } = await searchParams
  const sort: HistorySort = sortParam === 'kana' ? 'kana' : 'missing'
  const sortQuery = sort === 'missing' ? '' : `&sort=${sort}`

  const today = todayInJst()
  const thisMonth: YearMonth = yearMonthOfDate(today) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const range = monthRange(selected)

  const [members, settings, records, exceptions] = await Promise.all([
    listMembers(context.organizationId),
    listSubmissionSettings(context.organizationId),
    listDayHistory(context.organizationId, range),
    listSubmissionExceptionRange(context.organizationId, range),
  ])

  // 今いるメンバーだけ（止めた人は出さない。止める前の月を見たいときは CSV で）
  const activeMembers = members.filter((member) => member.isActive)
  const { targets, unset } = toSubmissionTargets(activeMembers, settings)

  // 提出設定がまだの人も、出した実績はマスに出す（出すべき日は無いので提出率には数えない）。
  // 設定を忘れている人が実際には毎日出している、ということが見て分かるようにするため
  const histories = buildSubmissionHistory({
    targets: [
      ...targets,
      ...unset.map((member) => ({
        memberId: member.memberId,
        displayName: member.displayName,
        isRequired: false,
        weekdays: [],
        usesSchedule: false,
        note: null,
      })),
    ],
    dates: datesInMonth(selected.year, selected.month),
    today,
    records,
    exceptions,
  })

  const unsetIds = new Set(unset.map((member) => member.memberId))
  const readingOf = (memberId: string): string => {
    const member = members.find((item) => item.id === memberId)
    return member?.displayNameKana ?? member?.displayName ?? member?.invitedEmail ?? ''
  }
  const sorted = [...histories].sort((a, b) => {
    if (sort === 'missing' && a.notSubmittedDays !== b.notSubmittedDays) {
      return b.notSubmittedDays - a.notSubmittedDays
    }
    return COLLATOR.compare(readingOf(a.memberId), readingOf(b.memberId))
  })

  // 出すべき日が 1 日も無い人（その月はずっと対象外）は、カードを出さずに名前だけ並べる
  const shown = sorted.filter((history) => history.targetDays > 0 || history.cells.some((cell) => cell.dayId !== null || cell.state === 'pending'))
  const quiet = sorted.filter((history) => !shown.includes(history))

  const targetTotal = histories.reduce((sum, row) => sum + row.targetDays, 0)
  const submittedTotal = histories.reduce((sum, row) => sum + row.submittedDays, 0)
  const missingTotal = histories.reduce((sum, row) => sum + row.notSubmittedDays, 0)
  const lateTotal = histories.reduce((sum, row) => sum + row.lateDays, 0)
  const missingPeople = histories.filter((row) => row.notSubmittedDays > 0).length
  // 出すべき日のある人（提出設定がまだで、出した日だけ並べている人は数えない）
  const targetPeople = histories.filter(
    (row) => row.targetDays > 0 || row.cells.some((cell) => cell.state === 'pending'),
  ).length
  const rate = targetTotal === 0 ? null : Math.floor((submittedTotal / targetTotal) * 100)

  // 未提出のマスから「代わりに登録」へ進めるのは performance.proxy、提出設定へのリンクは performance.submission（047）
  const canManage = can(context.access, 'performance.proxy')
  const canSetSubmission = can(context.access, 'performance.submission')

  return (
    <main>
      <div className="page-head">
        <h1>提出履歴</h1>
        <Link href="/performance/summary" className="button secondary">
          本日の提出状況
        </Link>
      </div>

      <MonthSwitch
        selected={selected}
        latest={thisMonth}
        hrefFor={(yearMonth) => `/performance/submissions?month=${yearMonth}${sortQuery}`}
      />
      <p className="muted month-note">
        出すべき日（提出設定・出勤予定・対象／対象外の指定で決まる日）に、実績を出したかを日ごとに並べます。今日の分は、まだ未提出に数えません。
      </p>

      <section className="panel summary-strip" aria-label="この月の提出">
        <div>
          <span className="summary-label">提出率</span>
          <span className="summary-value">
            {rate === null ? '—' : rate}
            {rate !== null && <small>%</small>}
          </span>
          <span className="summary-sub">
            {submittedTotal} / {targetTotal} 日
          </span>
        </div>
        <div className={missingTotal > 0 ? 'is-attention' : undefined}>
          <span className="summary-label">未提出</span>
          <span className="summary-value">
            {missingTotal}
            <small>日</small>
          </span>
          <span className="summary-sub">{missingPeople} 名</span>
        </div>
        <div>
          <span className="summary-label">遅れて提出</span>
          <span className="summary-value">
            {lateTotal}
            <small>日</small>
          </span>
          <span className="summary-sub">翌日以降に出した</span>
        </div>
        <div>
          <span className="summary-label">対象の人</span>
          <span className="summary-value">
            {targetPeople}
            <small>名</small>
          </span>
          <span className="summary-sub">{unset.length > 0 ? `未設定 ${unset.length} 名` : '提出設定のある人'}</span>
        </div>
      </section>

      <section className="panel">
        <div className="section-head history-head-row">
          <h2>社員ごと</h2>
          <nav className="button-row filter-row member-sort" aria-label="並べ方">
            {(Object.keys(SORT_LABELS) as HistorySort[]).map((item) => (
              <Link
                key={item}
                href={`/performance/submissions?month=${formatYearMonth(selected)}${item === 'missing' ? '' : `&sort=${item}`}`}
                className={item === sort ? 'button' : 'button secondary'}
                aria-current={item === sort ? 'page' : undefined}
                scroll={false}
              >
                {SORT_LABELS[item]}
              </Link>
            ))}
          </nav>
        </div>

        <ul className="history-legend" aria-label="色の見方">
          <li>
            <span className="history-swatch is-submitted-worked" />
            稼働ありで提出
          </li>
          <li>
            <span className="history-swatch is-submitted-not-worked" />
            稼働なしで提出
          </li>
          <li>
            <span className="history-swatch is-not-submitted" />
            未提出
          </li>
          <li>
            <span className="history-swatch is-late" />
            遅れて提出（翌日以降）
          </li>
          <li>
            <span className="history-swatch is-excluded" />
            対象外
          </li>
          <li>
            <span className="history-swatch is-submitted-worked is-extra" />
            点線: 対象外の日に提出
          </li>
        </ul>

        {shown.length === 0 ? (
          <p className="muted">この月に出すべき日のある人はいません。</p>
        ) : (
          <div className="history-grid">
            {shown.map((history) => (
              <article key={history.memberId} className={history.notSubmittedDays > 0 ? 'history-card has-missing' : 'history-card'}>
                <header className="history-card-head">
                  <Link href={`/performance/members/${history.memberId}?month=${formatYearMonth(selected)}`} className="history-name" prefetch={false}>
                    {history.displayName}
                  </Link>
                  <span className="history-rate">
                    {history.rate === null ? '—' : `${history.rate}%`}
                  </span>
                </header>
                {unsetIds.has(history.memberId) ? (
                  <p className="history-counts">
                    <span>提出設定がまだ</span>
                    <span>出した日 {history.cells.filter((cell) => cell.dayId !== null).length} 日</span>
                    <span>遅れ {history.lateDays} 日</span>
                  </p>
                ) : (
                  <p className="history-counts">
                    <span className={history.notSubmittedDays > 0 ? 'is-missing' : undefined}>
                      未提出 {history.notSubmittedDays} 日
                    </span>
                    <span>遅れ {history.lateDays} 日</span>
                    <span>
                      提出 {history.submittedDays} / {history.targetDays} 日
                    </span>
                  </p>
                )}
                <MiniCalendar history={history} canManage={canManage} today={today} />
              </article>
            ))}
          </div>
        )}

        {quiet.length > 0 && (
          <p className="muted history-quiet">
            この月に出すべき日が無い人: {quiet.map((history) => history.displayName).join('、')}
          </p>
        )}
        {unset.length > 0 && (
          <p className="hint">
            提出設定がまだの人（{unset.map((member) => member.displayName).join('、')}）は、出した日だけマスに出し、提出率・未提出には数えていません。
            {canSetSubmission && (
              <>
                {' '}
                <Link href="/performance/submission-settings">提出設定へ</Link>
              </>
            )}
          </p>
        )}
        <p className="muted">
          マスを押すと、出した日はその日の実績へ{canManage ? '、未提出の日は代わりに登録する画面へ' : ''}進みます。提出設定は今の設定で判定するため、月の途中で曜日を変えた人は、変える前の日も今の曜日で数えます。
        </p>
      </section>
    </main>
  )
}
