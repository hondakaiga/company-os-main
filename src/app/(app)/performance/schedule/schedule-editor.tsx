'use client'

/**
 * 出勤予定と実績の月間カレンダー。
 *
 * 【押したときの動き】
 *   どの日も、押すたびに「出勤（予定）」が付く／外れる。今日までの日には実績の状態も出す。
 *
 * 【交通費はここでは入れない】（2026-11-03 利用者の指示
 *   「カレンダーからの交通費記入は排除して全て経費申請に回すようにしてください」）
 *   交通費は 経費 →「交通費」で入れる（日ごとの行に備考も書ける）。
 *   以前はここで過ぎた日を押すと交通費の欄が開いたが、入れる場所が 2 つあると
 *   どちらで入れたか分からなくなるため、経費の画面 1 か所にまとめた。
 *
 * 【チェックボックスで作る】
 *   各マスは本物のチェックボックスで、押した日だけが送信される。
 *   見た目はカレンダーだが、中身はただのフォームなので、
 *   キーボードでも読み上げでも操作できる。
 *
 * 【改ら（まとめて選ぶ）】
 *   31 日ぶんを 1 つずつ押すのは現実的ではない。
 *   「月〜金」「土日」「全部」「前月と同じ」をひと押しで入れられるようにする。
 *   入れたあとで個別に直せるので、合わない日があっても困らない。
 *
 * 【なぞって選ぶ】（2026-11-06 利用者の指示「シフト（カレンダー）が手打ちがめんどい」）
 *   変則シフトは曜日のボタンでは入らないため、指（マウス）でなぞった日をまとめて付ける／外す。
 *   - スマホ: 日付を少し長押し（0.25 秒）してから、指を離さずになぞる。
 *     すぐ動かしたときは、いつもどおり画面のスクロールになる（縦にスクロールする画面なので、
 *     触っただけで選び始めると、カレンダーの上でスクロールできなくなる）
 *   - パソコン: 押したまま別の日へ動かす
 *   - なぞり始めた日が外れていれば「付ける」、付いていれば「外す」（domain の paintDates）
 *   - 1 日だけ押すのは今までどおり（チェックボックスの切り替え）
 *   「1 週目の曜日をくり返す」も足した（1 週だけなぞって、毎週同じ形にする）。
 *
 * 【保存するまで変わらない】
 *   押しただけでは何も起きない。最後に 1 回保存する。
 *   押すたびに保存すると、途中で離れたときに中途半端な予定が残る。
 */

import { useActionState, useEffect, useMemo, useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveSubmissionScheduleAction } from '@/modules/performance/actions'
import {
  buildScheduleMonth,
  copyDaysToMonth,
  datesOfWeekdays,
  datesInMonth,
  firstFullWeek,
  paintDates,
  repeatWeekPattern,
} from '@/modules/performance/domain/schedule'
import { WEEKDAYS, WEEKDAY_LABELS } from '@/modules/performance/domain/submission'
import { IDLE } from '@/modules/shared/action-result'

function SaveButton({ count }: { count: number }) {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '保存しています…' : `この月の出勤予定を保存する（${count} 日）`}
    </button>
  )
}

/** スマホで、なぞり始めるまでの長押しの時間（ミリ秒）。短すぎるとスクロールと区別できない */
const LONG_PRESS_MS = 250
/** 長押しの前にこれ以上動いたらスクロールとみなす（px） */
const SCROLL_SLOP_PX = 10

interface Trace {
  pointerId: number
  pointerType: string
  anchor: string
  mode: 'add' | 'remove'
  active: boolean
  startX: number
  startY: number
  timer: ReturnType<typeof setTimeout> | null
  visited: Set<string>
}

/** 過ぎた日（今日を含む）の実績の状態。カレンダーのマスに出す。 */
export interface CalendarActual {
  label: string
  href: string
  state: 'worked' | 'not_worked' | 'not_submitted'
}

export function ScheduleEditor({
  memberId,
  memberName,
  year,
  month,
  today,
  initialDates,
  previousDates,
  note,
  actual,
}: {
  memberId: string
  memberName: string
  year: number
  month: number
  /** JST の今日（'YYYY-MM-DD'）。 */
  today: string
  /** 保存済みの出勤予定。 */
  initialDates: readonly string[]
  /** 前の月の出勤予定（「前月と同じ」用）。 */
  previousDates: readonly string[]
  note: string | null
  /** 過ぎた日の実績の状態（日付 → 状態）。渡したときだけマスに出す */
  actual?: Record<string, CalendarActual>
}) {
  const [state, formAction] = useActionState(saveSubmissionScheduleAction, IDLE)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initialDates))

  const calendar = useMemo(
    () => buildScheduleMonth({ year, month, today, selected }),
    [year, month, today, selected],
  )

  const toggle = (date: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(date)) next.delete(date)
      else next.add(date)
      return next
    })
  }

  const replaceWith = (dates: readonly string[]): void => setSelected(new Set(dates))

  // ── なぞって選ぶ ─────────────────────────────────────
  const tableRef = useRef<HTMLTableElement>(null)
  const selectedRef = useRef(selected)
  useEffect(() => {
    selectedRef.current = selected
  }, [selected])
  const traceRef = useRef<Trace | null>(null)
  // なぞり終えた直後のクリックで、最初の日が元に戻らないようにする
  const suppressClickUntil = useRef(0)
  const [tracing, setTracing] = useState(false)

  useEffect(() => {
    const table = tableRef.current
    if (table === null) return undefined

    const dateAt = (x: number, y: number): string | null => {
      const element = document.elementFromPoint(x, y)
      if (element === null || !table.contains(element)) return null
      return element.closest<HTMLElement>('[data-date]')?.dataset.date ?? null
    }

    const paint = (date: string | null): void => {
      const trace = traceRef.current
      if (trace === null || date === null || trace.visited.has(date)) return
      trace.visited.add(date)
      setSelected((current) => paintDates(current, [date], trace.mode))
    }

    const begin = (): void => {
      const trace = traceRef.current
      if (trace === null || trace.active) return
      trace.active = true
      trace.timer = null
      setTracing(true)
      paint(trace.anchor)
      // 対応している端末では、なぞり始めを短い振動で知らせる
      if (trace.pointerType !== 'mouse') navigator.vibrate?.(10)
    }

    const end = (): void => {
      const trace = traceRef.current
      if (trace === null) return
      if (trace.timer !== null) clearTimeout(trace.timer)
      if (trace.active) suppressClickUntil.current = performance.now() + 500
      traceRef.current = null
      setTracing(false)
    }

    const onPointerDown = (event: PointerEvent): void => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const date = (event.target as Element | null)?.closest<HTMLElement>('[data-date]')?.dataset.date
      if (date === undefined) return
      end()
      // 新しく触った = 前のなぞりのクリックはもう来ない。すぐ次の日を押したときに、そのタップを捨てないように戻す
      suppressClickUntil.current = 0
      const trace: Trace = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        anchor: date,
        mode: selectedRef.current.has(date) ? 'remove' : 'add',
        active: false,
        startX: event.clientX,
        startY: event.clientY,
        timer: null,
        visited: new Set(),
      }
      traceRef.current = trace
      if (event.pointerType !== 'mouse') trace.timer = setTimeout(begin, LONG_PRESS_MS)
    }

    const onPointerMove = (event: PointerEvent): void => {
      const trace = traceRef.current
      if (trace === null || event.pointerId !== trace.pointerId) return
      if (!trace.active) {
        if (trace.pointerType === 'mouse') {
          const date = dateAt(event.clientX, event.clientY)
          if (date !== null && date !== trace.anchor) {
            begin()
            paint(date)
          }
        } else if (Math.hypot(event.clientX - trace.startX, event.clientY - trace.startY) > SCROLL_SLOP_PX) {
          // 長押しの前に動いた = スクロールしたい。なぞるのはやめる
          end()
        }
        return
      }
      paint(dateAt(event.clientX, event.clientY))
    }

    // なぞっている間だけ、画面のスクロールを止める（passive: false でないと止められない）
    const onTouchMove = (event: TouchEvent): void => {
      if (traceRef.current?.active === true) event.preventDefault()
    }
    const onContextMenu = (event: Event): void => {
      if (traceRef.current !== null) event.preventDefault()
    }
    const onClickCapture = (event: MouseEvent): void => {
      if (performance.now() < suppressClickUntil.current) {
        event.preventDefault()
        event.stopPropagation()
        suppressClickUntil.current = 0
      }
    }

    table.addEventListener('pointerdown', onPointerDown)
    table.addEventListener('touchmove', onTouchMove, { passive: false })
    table.addEventListener('contextmenu', onContextMenu)
    table.addEventListener('click', onClickCapture, true)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return () => {
      end()
      table.removeEventListener('pointerdown', onPointerDown)
      table.removeEventListener('touchmove', onTouchMove)
      table.removeEventListener('contextmenu', onContextMenu)
      table.removeEventListener('click', onClickCapture, true)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
  }, [])

  const sampleWeek = useMemo(() => firstFullWeek(year, month), [year, month])
  const repeated = repeatWeekPattern(selected, sampleWeek, year, month)

  /**
   * マスに出す実績の状態（今日までの日だけ）。
   *
   * 【出勤予定の無い日には何も出さない】（2026-10-13 利用者の指示）
   *   出勤しない日は「何もない日」。休みの登録や未提出を書くと、カレンダーが文字で埋まって
   *   本当に見るべき日（出勤予定があるのに出していない日）が埋もれる。
   *   - 稼働あり … 予定の有無にかかわらず出す（働いた事実）
   *   - 休み     … 予定のある日だけ出す（予定どおり休んだのか、予定を外し忘れたのか分かるように）
   *   - 未提出   … 予定のある日で、実績が無いときだけ
   *   予定は画面上で付け外しできるので、保存前でもいまの選択に合わせて変わる。
   */
  const statusOf = (date: string): CalendarActual | undefined => {
    if (actual === undefined || date > today) return undefined
    const record = actual[date]
    if (record?.state === 'worked') return record
    if (!selected.has(date)) return undefined
    if (record !== undefined) return record
    return {
      label: '未提出',
      href: `/performance/new?date=${date}&member=${memberId}`,
      state: 'not_submitted',
    }
  }

  const addAll = (dates: readonly string[]): void =>
    setSelected((current) => new Set([...current, ...dates]))

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="member_id" value={memberId} />
      <input type="hidden" name="year" value={year} />
      <input type="hidden" name="month" value={month} />

      {state.status !== 'idle' && state.message !== undefined && (
        <p
          className={state.status === 'error' ? 'notice error' : 'notice success'}
          role="status"
          style={{ whiteSpace: 'pre-wrap' }}
        >
          {state.message}
        </p>
      )}

      <div className="button-row filter-row" aria-label="まとめて選ぶ">
        <button
          type="button"
          className="button secondary"
          onClick={() => addAll(datesOfWeekdays(year, month, ['mon', 'tue', 'wed', 'thu', 'fri']))}
        >
          月〜金を足す
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => addAll(datesOfWeekdays(year, month, ['sat', 'sun']))}
        >
          土日を足す
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => replaceWith(datesInMonth(year, month))}
        >
          全部にする
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => replaceWith(copyDaysToMonth(previousDates, year, month))}
          disabled={previousDates.length === 0}
        >
          前月と同じにする（{previousDates.length} 日）
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => replaceWith(repeated)}
          disabled={repeated.length === 0}
        >
          1 週目（{Number(sampleWeek[0]?.slice(8, 10))}〜{Number(sampleWeek[6]?.slice(8, 10))} 日）の曜日をくり返す
        </button>
        <button type="button" className="button secondary" onClick={() => replaceWith([])}>
          全部外す
        </button>
      </div>

      <p className="hint">
        日付は押すたびに付く／外れます。まとめて選ぶときは、日付を少し長押ししてから、指を離さずになぞってください
        （パソコンは押したまま動かす）。外れている日から始めると付き、付いている日から始めると外れます。
      </p>

      <div className="table-scroll">
        <table ref={tableRef} className={tracing ? 'calendar schedule is-tracing' : 'calendar schedule'}>
          <caption className="visually-hidden">
            {memberName}の{year}年{month}月の出勤予定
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
                {week.map((cell, cellIndex) =>
                  cell === null ? (
                    <td key={cellIndex} className="cal-cell is-empty" />
                  ) : (
                    <td
                      key={cell.date}
                      data-date={cell.date}
                      className={[
                        'cal-cell',
                        'sched-cell',
                        cell.selected ? 'is-on' : '',
                        cell.isToday ? 'is-today' : '',
                        cell.isPast ? 'is-past' : '',
                      ]
                        .filter((name) => name !== '')
                        .join(' ')}
                    >
                        <label className="sched-label">
                          <input
                            type="checkbox"
                            checked={cell.selected}
                            onChange={() => toggle(cell.date)}
                          />
                          <span className="cal-day">{cell.day}</span>
                          <span className="sched-mark">{cell.selected ? '出勤' : ''}</span>
                          <Status status={statusOf(cell.date)} />
                        </label>
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted">
        選んだ日が、そのままこの月の提出対象になります（{calendar.selectedCount} 日 /{' '}
        {calendar.dayCount} 日）。選んでいない日は休みとして扱い、未提出にはなりません。
      </p>

      {/* 予定は表に並ぶ見た目のチェックボックスとは別に、選んだ日をそのまま送る */}
      {[...selected].map((date) => (
        <input key={date} type="hidden" name="dates" value={date} />
      ))}

      <p className="hint">
        交通費は、経費 →「交通費」で日ごとに入れます（このカレンダーでは入れません）。
      </p>

      <div className="field">
        <label htmlFor="schedule_note">メモ（任意）</label>
        <input
          id="schedule_note"
          name="note"
          defaultValue={note ?? ''}
          placeholder="シフト表 10 月分より など"
        />
        <p className="hint">この月の予定すべてに同じメモが付きます。</p>
      </div>

      <SaveButton count={calendar.selectedCount} />
    </form>
  )
}

function Status({ status }: { status: CalendarActual | undefined }) {
  if (status === undefined) return null
  return <span className={`sched-actual state-${status.state}`}>{status.label}</span>
}
