'use client'

/**
 * 出勤予定・実績・交通費の月間カレンダー。
 *
 * 【押したときの動き（2026-10-12、利用者の要望）】
 *   - まだ来ていない日: 押すたびに「出勤（予定）」が付く／外れる
 *   - 今日までの日（交通費を入れる会社）: 押すとその日の欄が開く。
 *     実績の状態、出勤予定、交通費の金額と区間をそこで見て直す
 *   - 交通費を入れない会社: これまでどおり押すたびに予定が付く／外れる
 *
 * 【交通費は過ぎた日だけ】
 *   使っていない交通費を先に申請させない。保存した時点で申請される。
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
 * 【保存するまで変わらない】
 *   押しただけでは何も起きない。最後に 1 回保存する。
 *   押すたびに保存すると、途中で離れたときに中途半端な予定が残る。
 */

import { useActionState, useMemo, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveSubmissionScheduleAction } from '@/modules/performance/actions'
import {
  buildScheduleMonth,
  copyDaysToMonth,
  datesOfWeekdays,
  datesInMonth,
} from '@/modules/performance/domain/schedule'
import { WEEKDAYS, WEEKDAY_LABELS } from '@/modules/performance/domain/submission'
import { IDLE } from '@/modules/shared/action-result'

function SaveButton({ count, withTransport }: { count: number; withTransport: boolean }) {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button" disabled={pending}>
      {pending
        ? '保存しています…'
        : withTransport
          ? `出勤予定（${count} 日）と交通費を保存する`
          : `この月の出勤予定を保存する（${count} 日）`}
    </button>
  )
}

/** 過ぎた日（今日を含む）の実績の状態。カレンダーのマスに出す。 */
export interface CalendarActual {
  label: string
  href: string
  state: 'worked' | 'not_worked' | 'not_submitted'
}

/** 過ぎた日（今日を含む）の交通費。 */
export interface CalendarTransport {
  /** 日付 → その日の交通費。無い日は空欄で入力できる */
  cells: Record<
    string,
    { amount: string; route: string; statusLabel: string | null; locked: boolean }
  >
  /** 新しく入れる日の区間の初期値（前回の区間）。毎日ほぼ同じため */
  defaultRoute: string
  /** 新しく入れる日の金額の初期値（前回の金額）。空なら空欄 */
  defaultAmount: string
}

const YEN = new Intl.NumberFormat('ja-JP')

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
  transport,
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
  /** 過ぎた日の交通費（会社設定で有効なときだけ渡す）。入れた日は保存した時点で申請される */
  transport?: CalendarTransport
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

  // ── 今日までの日の欄（交通費を入れる会社だけ） ────────────────
  const [active, setActive] = useState<string | null>(null)
  const [edits, setEdits] = useState<Record<string, { amount: string; route: string }>>({})

  const savedOf = (date: string) => transport?.cells[date]
  const valueOf = (date: string): { amount: string; route: string } => {
    const edited = edits[date]
    if (edited !== undefined) return edited
    const saved = savedOf(date)
    return saved === undefined ? { amount: '', route: '' } : { amount: saved.amount, route: saved.route }
  }
  const edit = (date: string, patch: Partial<{ amount: string; route: string }>): void =>
    setEdits((current) => ({ ...current, [date]: { ...valueOf(date), ...patch } }))

  // 開いた日がまだ交通費の無い日なら、区間だけ前回のものを入れておく（金額は押したときだけ入る）
  const open = (date: string): void => {
    setActive(date)
    if (edits[date] === undefined && savedOf(date) === undefined && transport !== undefined) {
      setEdits((current) => ({ ...current, [date]: { amount: '', route: transport.defaultRoute } }))
    }
  }
  const opensPanel = (date: string): boolean => transport !== undefined && date <= today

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
        <button type="button" className="button secondary" onClick={() => replaceWith([])}>
          全部外す
        </button>
      </div>

      <div className="table-scroll">
        <table className={transport === undefined ? 'calendar schedule' : 'calendar schedule with-transport'}>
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
                      {opensPanel(cell.date) ? (
                        <button
                          type="button"
                          className={active === cell.date ? 'sched-open is-active' : 'sched-open'}
                          onClick={() => open(cell.date)}
                          aria-label={`${month}月${cell.day}日を開く`}
                        >
                          <span className="cal-day">{cell.day}</span>
                          <span className="sched-mark">{cell.selected ? '出勤' : ''}</span>
                          <Status status={statusOf(cell.date)} />
                          {valueOf(cell.date).amount !== '' && (
                            <span className="sched-yen">¥{valueOf(cell.date).amount}</span>
                          )}
                        </button>
                      ) : (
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
                      )}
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

      {/* 今日までの日の交通費（触った日だけ送る。空欄・変わっていない日はサーバーでも捨てる） */}
      {Object.entries(edits).map(([date, value]) =>
        savedOf(date)?.locked === true ? null : (
          <span key={date} hidden>
            <input type="hidden" name="transport_dates" value={date} />
            <input type="hidden" name={`transport.${date}`} value={value.amount} />
            <input type="hidden" name={`transport_initial.${date}`} value={savedOf(date)?.amount ?? ''} />
            <input type="hidden" name={`transport_route.${date}`} value={value.route} />
            <input type="hidden" name={`transport_route_initial.${date}`} value={savedOf(date)?.route ?? ''} />
          </span>
        ),
      )}

      {active !== null && transport !== undefined && (
        <DayPanel
          date={active}
          planned={selected.has(active)}
          onTogglePlan={() => toggle(active)}
          actual={actual?.[active]}
          saved={savedOf(active)}
          value={valueOf(active)}
          defaultAmount={transport.defaultAmount}
          onChange={(patch) => edit(active, patch)}
          onClose={() => setActive(null)}
          registerHref={`/performance/new?date=${active}&member=${memberId}`}
        />
      )}

      {transport !== undefined && (
        <p className="hint">
          今日までの日は、日付を押すとその日の実績・交通費・区間が開きます。入れた交通費は、下の保存ボタンを押した時点で申請されます。
          まだ来ていない日は、押すたびに「出勤」（予定）が付く／外れます。
        </p>
      )}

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

      <SaveButton count={calendar.selectedCount} withTransport={transport !== undefined} />
    </form>
  )
}

function Status({ status }: { status: CalendarActual | undefined }) {
  if (status === undefined) return null
  return <span className={`sched-actual state-${status.state}`}>{status.label}</span>
}

/** 今日までの日を押したときに開く欄。実績の状態・出勤予定・交通費（金額と区間）。 */
function DayPanel({
  date,
  planned,
  onTogglePlan,
  actual,
  saved,
  value,
  defaultAmount,
  onChange,
  onClose,
  registerHref,
}: {
  /** その日の実績の登録画面 */
  registerHref: string
  date: string
  planned: boolean
  onTogglePlan: () => void
  actual: CalendarActual | undefined
  saved: { amount: string; route: string; statusLabel: string | null; locked: boolean } | undefined
  value: { amount: string; route: string }
  defaultAmount: string
  onChange: (patch: Partial<{ amount: string; route: string }>) => void
  onClose: () => void
}) {
  const label = `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`

  return (
    <section className="panel day-panel" aria-label={`${label}の内容`}>
      <div className="page-head">
        <h3 style={{ margin: 0 }}>{label}</h3>
        <button type="button" className="button secondary" onClick={onClose}>
          閉じる
        </button>
      </div>

      <dl className="kv">
        <dt>実績</dt>
        <dd>
          {actual === undefined ? (
            <span className="muted">登録なし</span>
          ) : (
            <a href={actual.href}>{actual.label}（開く）</a>
          )}
        </dd>
      </dl>

      <label className="choice">
        <input type="checkbox" checked={planned} onChange={onTogglePlan} /> この日は出勤（予定）
      </label>

      {saved === undefined && actual?.state !== 'worked' ? (
        <p className="notice">
          交通費は、その日の実績（稼働あり）を登録すると入れられます。
          {actual?.state !== 'not_worked' && (
            <>
              {' '}
              <a href={actual?.href ?? registerHref}>この日の実績を登録する</a>
            </>
          )}
        </p>
      ) : saved?.locked === true ? (
        <p className="muted">
          交通費は <strong>{YEN.format(Number(saved.amount))} 円</strong>（{saved.statusLabel}）
          {saved.route !== '' && `・${saved.route}`}
          です。申請済みのため、ここでは変えられません。
        </p>
      ) : (
        <>
          <div className="field">
            <label htmlFor="day_transport_amount">交通費（円・往復の合計）</label>
            <input
              id="day_transport_amount"
              inputMode="numeric"
              value={value.amount}
              onChange={(event) => onChange({ amount: event.target.value })}
              placeholder="例: 640"
            />
            {defaultAmount !== '' && value.amount === '' && (
              <button
                type="button"
                className="button secondary"
                style={{ marginTop: 8 }}
                onClick={() => onChange({ amount: defaultAmount })}
              >
                前回と同じ {YEN.format(Number(defaultAmount))} 円を入れる
              </button>
            )}
          </div>
          <div className="field">
            <label htmlFor="day_transport_route">
              区間<span className="required"> ※必須</span>
            </label>
            <input
              id="day_transport_route"
              value={value.route}
              onChange={(event) => onChange({ route: event.target.value })}
              placeholder="例: 新宿〜町田"
            />
            <p className="hint">
              下の保存ボタンを押すと、この日の交通費として申請されます。かからなかった日は金額を空欄のままにしてください。
            </p>
          </div>
        </>
      )}
    </section>
  )
}
