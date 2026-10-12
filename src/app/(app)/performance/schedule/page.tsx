/**
 * 出勤予定。
 *
 * 【なぜこの画面が要るか】
 *   全員が固定曜日ではなく、数日続けて出勤して 1〜2 日休む並びが
 *   週ごとに変わる、という運用である（先方への確認 2026-10-07）。
 *   曜日では提出対象を決められないため、1 か月ぶんの出勤日を
 *   カレンダーでまとめて入れる。
 *
 * 【本人も入れられる】
 *   シフトを一番よく知っているのは本人である。
 *   管理者だけが入力できると、人数が増えたぶん管理者の作業が増え、
 *   やがて入力されなくなる。入力されなければ提出状況は意味を失う。
 *   他人の分を編集できるのは管理者だけ（DB 側でも同じ判定をする）。
 *
 * 【来月も入れられる】
 *   予定は前もって入れるもの。先月・今月・来月の 3 つを出す。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can, canViewAll } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { EXPENSE_STATUS_LABELS } from '@/modules/expenses/domain/expense'
import { getTransportForPerformance, listTransportExpenses } from '@/modules/expenses/repository'
import {
  listDays,
  listSubmissionExceptionRange,
  listSubmissionSettings,
} from '@/modules/performance/repository'
import {
  formatYearMonth,
  monthRange,
  nextYearMonth,
  parseYearMonth,
  previousYearMonth,
  yearMonthOfDate,
  type YearMonth,
} from '@/modules/shared/domain/month'

import { ScheduleEditor, type CalendarActual, type CalendarTransport } from './schedule-editor'

export const metadata = { title: 'カレンダー | Company OS' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function SchedulePage({
  searchParams,
}: {
  searchParams: Promise<{ member?: string; ym?: string }>
}) {
  const { member, ym } = await searchParams
  const context = await requireMember()

  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'performance.create')) redirect('/settings/no-permission')

  const today = todayInJst()
  const thisMonth = yearMonthOfDate(today) ?? { year: 2026, month: 1 }
  const target: YearMonth = parseYearMonth(ym) ?? thisMonth

  // 先月・今月・来月。予定は前もって入れるものなので来月を必ず出す
  const months: YearMonth[] = [previousYearMonth(thisMonth), thisMonth, nextYearMonth(thisMonth)]

  const canManage = can(context.role, 'performance.manage')
  const members = await listMembers(context.organizationId)
  const activeMembers = members.filter((item) => item.isActive)

  // 他人の予定を触れるのは管理者だけ。管理者以外は自分に固定する
  const targetMemberId = canManage && member !== undefined && member !== '' ? member : context.memberId
  const targetMember = activeMembers.find((item) => item.id === targetMemberId)

  if (targetMember === undefined) {
    return (
      <main>
        <h1>出勤予定</h1>
        <p className="notice error">対象のメンバーが見つかりません。</p>
        <p>
          <Link href="/performance/schedule">自分の出勤予定に戻る</Link>
        </p>
      </main>
    )
  }

  const targetName = targetMember.displayName ?? targetMember.invitedEmail

  // 対象の月と、その前の月（「前月と同じ」の下書きに使う）をまとめて読む
  const previousMonth = previousYearMonth(target)
  const range = {
    from: monthRange(previousMonth).from,
    to: monthRange(target).to,
  }

  // 交通費もカレンダーで入れる（会社設定で有効、かつ交通費を申請できるロールのとき）
  const withTransport =
    context.settings.performance_transport_input && can(context.role, 'expense.create')
  const targetRangeForData = monthRange(target)

  const [exceptions, settings, days, transportRows, latestTransport] = await Promise.all([
    listSubmissionExceptionRange(context.organizationId, range),
    listSubmissionSettings(context.organizationId),
    // 過ぎた日の実績の状態をマスに出すため
    listDays(context.organizationId, {
      memberId: targetMemberId,
      from: targetRangeForData.from,
      to: targetRangeForData.to,
    }),
    withTransport
      ? listTransportExpenses(context.organizationId, targetMemberId, targetRangeForData)
      : Promise.resolve([]),
    // 新しく入れる日の初期値（前回の金額・区間）。毎日ほぼ同じため
    withTransport
      ? getTransportForPerformance(context.organizationId, targetMemberId, today)
      : Promise.resolve({ today: null, previous: null }),
  ])

  const mine = exceptions.filter((item) => item.memberId === targetMemberId)
  const targetRange = monthRange(target)
  const previousRange = monthRange(previousMonth)

  const initialDates = mine
    .filter(
      (item) =>
        item.isRequired && item.workDate >= targetRange.from && item.workDate <= targetRange.to,
    )
    .map((item) => item.workDate)

  const previousDates = mine
    .filter(
      (item) =>
        item.isRequired && item.workDate >= previousRange.from && item.workDate <= previousRange.to,
    )
    .map((item) => item.workDate)

  const note = mine.find((item) => item.isRequired && item.note !== null)?.note ?? null

  // 過ぎた日（今日を含む）の実績の状態。出した日は詳細へ、予定があって出していない日は登録へ
  const memberQuery = targetMemberId === context.memberId ? '' : `&member=${targetMemberId}`
  const actual: Record<string, CalendarActual> = {}
  for (const day of days) {
    if (day.workDate > today) continue
    actual[day.workDate] = day.worked
      ? { label: '稼働あり', href: `/performance/${day.id}`, state: 'worked' }
      : { label: '休み', href: `/performance/${day.id}`, state: 'not_worked' }
  }
  for (const date of initialDates) {
    if (date > today || actual[date] !== undefined) continue
    actual[date] = {
      label: '未提出',
      href: `/performance/new?date=${date}${memberQuery}`,
      state: 'not_submitted',
    }
  }

  // 過ぎた日の交通費（1 日 1 行）。申請済み以降は書き換えさせない
  const transport: CalendarTransport | undefined = withTransport
    ? {
        cells: Object.fromEntries(
          transportRows.map((row) => [
            row.usedOn,
            {
              amount: String(row.amount),
              route: row.route ?? '',
              statusLabel: EXPENSE_STATUS_LABELS[row.status],
              locked: row.status !== 'draft' && row.status !== 'returned',
            },
          ]),
        ),
        defaultRoute: (latestTransport.today ?? latestTransport.previous)?.route ?? '',
        defaultAmount: (() => {
          const latest = latestTransport.today ?? latestTransport.previous
          return latest === null ? '' : String(latest.amount)
        })(),
      }
    : undefined
  const setting = settings.find((item) => item.memberId === targetMemberId) ?? null

  return (
    <main>
      <div className="page-head">
        <h1>カレンダー</h1>
        {canViewAll(context.role) && (
          <Link href="/performance/summary" className="button secondary">
            提出状況を見る
          </Link>
        )}
      </div>

      <p className="muted">
        出勤する日（予定）を押して、最後に 1 回保存します。選んだ日だけが実績の提出対象になり、
        選ばなかった日は休みとして扱われます（未提出になりません）。あとから何度でも直せます。
        過ぎた日のマスには、実績の状態（稼働あり・休み・未提出）が出ます。押すとその日の実績へ移ります。
        {withTransport && ' 今日までの日のマスには交通費を入れられます。保存した時点で申請されます。'}
      </p>

      {setting === null ? (
        <p className="notice" role="status">
          {targetName}さんの提出設定がまだありません。
          {canManage ? (
            <>
              {' '}
              <Link href="/performance/submission-settings">提出設定</Link>
              で対象にしてから予定を入れてください。
            </>
          ) : (
            ' 管理者に提出設定を依頼してください。'
          )}
        </p>
      ) : !setting.isRequired ? (
        <p className="notice" role="status">
          {targetName}さんは提出対象から外れています。予定を入れても提出状況には出ません。
        </p>
      ) : !setting.usesSchedule ? (
        <p className="notice" role="status">
          {targetName}さんは「曜日で決める」設定です。ここで入れた予定は曜日の設定より優先されます。
          シフト制なら
          {canManage ? (
            <>
              {' '}
              <Link href="/performance/submission-settings">提出設定</Link>
              で「出勤予定で決める」に切り替えてください。
            </>
          ) : (
            '、管理者に「出勤予定で決める」への切り替えを依頼してください。'
          )}
        </p>
      ) : null}

      {canManage && activeMembers.length > 1 && (
        <section className="panel">
          <h2>誰の予定か</h2>
          <nav className="button-row filter-row" aria-label="メンバーの切り替え">
            {activeMembers.map((item) => (
              <Link
                key={item.id}
                href={`/performance/schedule?member=${item.id}&ym=${formatYearMonth(target)}`}
                className={item.id === targetMemberId ? 'button' : 'button secondary'}
                aria-current={item.id === targetMemberId ? 'page' : undefined}
              >
                {item.displayName ?? item.invitedEmail}
              </Link>
            ))}
          </nav>
        </section>
      )}

      <section className="panel">
        <h2>
          {targetName}さん・{target.year}年{target.month}月
        </h2>

        <nav className="button-row filter-row" aria-label="月の切り替え">
          {months.map((item) => (
            <Link
              key={formatYearMonth(item)}
              href={`/performance/schedule?member=${targetMemberId}&ym=${formatYearMonth(item)}`}
              className={
                formatYearMonth(item) === formatYearMonth(target) ? 'button' : 'button secondary'
              }
              aria-current={formatYearMonth(item) === formatYearMonth(target) ? 'page' : undefined}
            >
              {item.year}年{item.month}月
            </Link>
          ))}
        </nav>

        <ScheduleEditor
          key={`${targetMemberId}-${formatYearMonth(target)}`}
          memberId={targetMemberId}
          memberName={targetName}
          year={target.year}
          month={target.month}
          today={today}
          initialDates={initialDates}
          previousDates={previousDates}
          note={note}
          actual={actual}
          transport={transport}
        />
      </section>

      <p className="muted">
        保存すると、この月の提出対象はここで選んだ日だけになります。
        前に入れていた予定は置き換わります（実績そのものは変わりません）。
      </p>
    </main>
  )
}
