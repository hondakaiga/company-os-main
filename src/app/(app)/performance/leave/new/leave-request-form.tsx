'use client'

import Link from 'next/link'
import { useActionState, useMemo, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { leaveDateBlock, type LeaveStatus } from '@/modules/performance/domain/leave'
import { submitLeaveRequestAction } from '@/modules/performance/leave-actions'
import { buildScheduleMonth } from '@/modules/performance/domain/schedule'
import { WEEKDAYS, WEEKDAY_LABELS } from '@/modules/performance/domain/submission'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

/**
 * 希望休の日を選ぶカレンダー。押すたびに付く／外れる。押しただけでは出さず、最後に 1 回申請する。
 * 出せない日（今日より前・締め切りを過ぎた月）と、申請済みの日（未対応・承認）は押せない。
 */
export function LeaveRequestForm({
  month,
  today,
  deadlineDay,
  taken,
}: {
  /** 'YYYY-MM' */
  month: string
  today: string
  deadlineDay: number | null
  taken: Array<{ date: string; status: LeaveStatus }>
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  // 申請できたら選んだ日を外す（申請済みの日は「申請中」として出し直される）
  const [state, formAction] = useActionState(async (previous: ActionResult, formData: FormData) => {
    const result = await submitLeaveRequestAction(previous, formData)
    if (result.status === 'success') setSelected(new Set())
    return result
  }, IDLE)

  const year = Number(month.slice(0, 4))
  const monthNumber = Number(month.slice(5, 7))
  const calendar = useMemo(
    () => buildScheduleMonth({ year, month: monthNumber, today, selected }),
    [year, monthNumber, today, selected],
  )
  const takenByDate = useMemo(() => new Map(taken.map((item) => [item.date, item.status])), [taken])

  const shift = (delta: number): string => {
    const date = new Date(Date.UTC(year, monthNumber - 1 + delta, 1))
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
  }
  const canGoBack = shift(-1) >= today.slice(0, 7)

  const toggle = (date: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(date)) next.delete(date)
      else next.add(date)
      return next
    })
  }

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <nav className="month-switch" aria-label="月の切り替え">
        {canGoBack ? (
          <Link href={`/performance/leave/new?month=${shift(-1)}`} prefetch={false}>
            ‹ {Number(shift(-1).slice(5, 7))}月
          </Link>
        ) : (
          <span />
        )}
        <strong>
          {year}年{monthNumber}月
        </strong>
        <Link href={`/performance/leave/new?month=${shift(1)}`} prefetch={false}>
          {Number(shift(1).slice(5, 7))}月 ›
        </Link>
      </nav>

      <div className="table-scroll">
        <table className="calendar schedule">
          <caption className="visually-hidden">
            {year}年{monthNumber}月の希望休
          </caption>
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
                {week.map((cell, cellIndex) => {
                  if (cell === null) return <td key={cellIndex} className="cal-cell is-empty" />
                  const status = takenByDate.get(cell.date)
                  const blocked = leaveDateBlock(cell.date, today, deadlineDay)
                  const disabled = status !== undefined || blocked !== null
                  const mark =
                    status === 'approved'
                      ? '承認'
                      : status === 'pending'
                        ? '申請中'
                        : cell.selected
                          ? '休み'
                          : blocked === 'past_deadline'
                            ? '締切'
                            : ''
                  return (
                    <td
                      key={cell.date}
                      className={[
                        'cal-cell',
                        'sched-cell',
                        cell.selected || status !== undefined ? 'is-on' : '',
                        cell.isToday ? 'is-today' : '',
                        disabled ? 'is-past' : '',
                      ]
                        .filter((name) => name !== '')
                        .join(' ')}
                    >
                      <label className="sched-label">
                        <input
                          type="checkbox"
                          checked={cell.selected}
                          disabled={disabled}
                          onChange={() => toggle(cell.date)}
                        />
                        <span className="cal-day">{cell.day}</span>
                        <span className="sched-mark">{mark}</span>
                      </label>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {[...selected].map((date) => (
        <input key={date} type="hidden" name="dates" value={date} />
      ))}

      <div className="field">
        <label htmlFor="leave_reason">理由（任意）</label>
        <input id="leave_reason" name="reason" maxLength={200} placeholder="例: 通院のため" />
      </div>

      <SubmitButton count={selected.size} />
    </form>
  )
}

function SubmitButton({ count }: { count: number }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending || count === 0}>
      {pending ? '申請しています…' : count === 0 ? '休みたい日を選んでください' : `${count} 日の希望休を申請する`}
    </button>
  )
}
