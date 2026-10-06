/**
 * 月間カレンダー（サーバーで描画する）。
 *
 * 【色だけで意味を伝えない】
 *   各マスに状態の文字（稼働／休み／未提出／対象外）を必ず出す。
 *   色が見えない環境でも、印刷しても、同じことが読める。
 *
 * 【押せるのは実績がある日だけ】
 *   未提出の日を押しても行き先が無い。登録は本人の画面から行う運用なので、
 *   ここでは「記録がある日は詳細へ飛べる」だけにする。
 */

import Link from 'next/link'

import {
  CALENDAR_STATE_LABELS,
  type CalendarCell,
  type CalendarState,
  type MonthCalendar,
} from '@/modules/performance/domain/calendar'
import { WEEKDAYS, WEEKDAY_LABELS } from '@/modules/performance/domain/submission'

const LEGEND: CalendarState[] = ['worked', 'not_worked', 'not_submitted', 'excluded']

function Cell({ cell }: { cell: CalendarCell }) {
  const label = CALENDAR_STATE_LABELS[cell.state]

  const body = (
    <>
      <span className="cal-day">{cell.day}</span>
      {label !== '' && <span className="cal-state">{label}</span>}
      {cell.state === 'worked' &&
        (cell.entryCount === 0 ? (
          // 稼働したが明細が無い日。0 を大きく出すと入力漏れに見えるため文字で書く
          <span className="cal-note">成果なし</span>
        ) : (
          <span className="cal-count">
            {cell.caseCount}
            <span className="cal-unit"> 件</span>
          </span>
        ))}
    </>
  )

  const className = `cal-cell state-${cell.state}${cell.isToday ? ' is-today' : ''}`

  if (cell.dayId !== null) {
    return (
      <td className={className}>
        <Link href={`/performance/${cell.dayId}`} className="cal-link">
          {body}
        </Link>
      </td>
    )
  }

  return <td className={className}>{body}</td>
}

export function MonthCalendarTable({
  calendar,
  caption,
}: {
  calendar: MonthCalendar
  caption: string
}) {
  return (
    <div className="stack">
      <div className="table-scroll">
        <table className="calendar">
          <caption className="visually-hidden">{caption}</caption>
          <thead>
            <tr>
              {WEEKDAYS.map((weekday) => (
                <th key={weekday} scope="col">
                  {WEEKDAY_LABELS[weekday]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {calendar.weeks.map((week, index) => (
              <tr key={index}>
                {week.map((cell, cellIndex) =>
                  cell === null ? (
                    <td key={cellIndex} className="cal-cell is-empty" />
                  ) : (
                    <Cell key={cell.date} cell={cell} />
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted cal-legend">
        {LEGEND.map((state) => (
          <span key={state} className={`cal-key state-${state}`}>
            {CALENDAR_STATE_LABELS[state]} {calendar.counts[state]} 日
          </span>
        ))}
      </p>

      <p className="hint">
        「未提出」は提出対象の日に記録が無いことを指します。休みだった日は、提出設定の
        「日を指定した個別設定」で対象外にすると未提出から外れます（実績の集計は変わりません）。
      </p>
    </div>
  )
}
