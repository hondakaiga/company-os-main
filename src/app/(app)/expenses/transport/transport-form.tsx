'use client'

/**
 * 交通費の入力（1 か月ぶんをまとめて）。
 *
 * 【出勤した日を先に並べる】
 *   白紙に日付から入れていくと、入れ忘れた日に誰も気づけない。
 *   実績を登録した日を先に行として出しておけば、空いている行がそのまま
 *   「まだ入れていない日」になる。
 *
 * 【保存するまで何も起きない】
 *   行ごとに保存すると、途中で離れたときに半分だけ入った月ができる。
 *   最後に 1 回だけ送る。
 *
 * 【申請済みの行は触らせない】
 *   承認した金額が後から黙って変わると、承認そのものが意味を失う。
 *   読むだけにして、直したいときは経費の画面から差し戻してもらう。
 */

import { useActionState, useMemo, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveTransportAction } from '@/modules/expenses/actions'
import { EXPENSE_STATUS_LABELS, type ExpenseStatus } from '@/modules/expenses/domain/expense'
import { TRANSPORT_NOTE_MAX } from '@/modules/expenses/domain/transport'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

const YEN = new Intl.NumberFormat('ja-JP')

export interface TransportDay {
  /** 'YYYY-MM-DD' */
  date: string
  /** 1〜31 */
  day: number
  weekday: string
  /** 実績を登録した日か（＝出勤した日）。 */
  worked: boolean
  /** すでに登録済みの交通費。 */
  saved: {
    amount: number
    status: ExpenseStatus
    siteId: string | null
    destination: string | null
    route: string | null
    roundTrip: boolean
    /** 備考（いつもと違う日の事情。2026-11-03） */
    note: string | null
  } | null
}

export interface SiteOption {
  id: string
  label: string
}

function Submit({ label, intent, secondary = false }: { label: string; intent: string; secondary?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      name="intent"
      value={intent}
      className={secondary ? 'button secondary' : 'button'}
      disabled={pending}
    >
      {pending ? '保存しています…' : label}
    </button>
  )
}

function Messages({ state }: { state: ActionResult }) {
  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p
          className={state.status === 'error' ? 'notice error' : 'notice success'}
          role="status"
          style={{ whiteSpace: 'pre-wrap' }}
        >
          {state.message}
        </p>
      )}
      {state.fieldErrors !== undefined && Object.keys(state.fieldErrors).length > 0 && (
        <ul className="notice error">
          {Object.entries(state.fieldErrors).map(([field, message]) => (
            <li key={field}>{message}</li>
          ))}
        </ul>
      )}
    </>
  )
}

/** 書き換えてよいのは下書きと差戻しだけ。 */
function isEditable(status: ExpenseStatus | undefined): boolean {
  return status === undefined || status === 'draft' || status === 'returned'
}

export function TransportForm({
  memberId,
  days,
  sites,
}: {
  memberId: string
  days: readonly TransportDay[]
  sites: readonly SiteOption[]
}) {
  const [state, formAction] = useActionState(saveTransportAction, IDLE)

  // 合計はその場で出す。保存してから金額を知る形にすると、桁の間違いに気づけない
  const [amounts, setAmounts] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {}
    for (const day of days) {
      if (day.saved !== null && day.saved.amount > 0) initial[day.date] = String(day.saved.amount)
    }
    return initial
  })

  const total = useMemo(
    () =>
      Object.values(amounts).reduce((sum, value) => {
        const parsed = Number(value.replace(/[^0-9]/g, ''))
        return sum + (Number.isFinite(parsed) ? parsed : 0)
      }, 0),
    [amounts],
  )

  const editableDays = days.filter((day) => isEditable(day.saved?.status))

  // 行き先・区間・往復も手元で持つ（2026-11-01）。
  // 以前は「同じ金額を出勤日すべてに入れる」が金額しか写さず、必須の区間を 20 日ぶん打つ必要があった
  const fromSaved = <T,>(pick: (saved: NonNullable<TransportDay['saved']>) => T | null): Record<string, T> => {
    const initial: Record<string, T> = {}
    for (const day of days) {
      const value = day.saved === null ? null : pick(day.saved)
      if (value !== null) initial[day.date] = value
    }
    return initial
  }
  const [routes, setRoutes] = useState<Record<string, string>>(() => fromSaved((saved) => saved.route))
  const [siteIds, setSiteIds] = useState<Record<string, string>>(() => fromSaved((saved) => saved.siteId))
  const [destinations, setDestinations] = useState<Record<string, string>>(() => fromSaved((saved) => saved.destination))
  const [roundTrips, setRoundTrips] = useState<Record<string, boolean>>(() => fromSaved((saved) => saved.roundTrip))
  // 備考は日ごとの事情なので、「出勤日すべてに入れる」では写さない
  const [notes, setNotes] = useState<Record<string, string>>(() => fromSaved((saved) => saved.note))

  /**
   * 同じ金額・行き先・区間・往復を、まだ入れていない出勤日すべてに入れる。
   * 手本は、金額を入れた最初の日（無ければ、この月で最後に登録した日）。
   */
  const fillWorkedDays = (): void => {
    const sample =
      days.find((day) => (amounts[day.date] ?? '') !== '') ??
      [...days].reverse().find((day) => day.saved !== null && day.saved.amount > 0)
    if (sample === undefined) return
    const amount = amounts[sample.date] ?? String(sample.saved?.amount ?? '')
    if (amount === '') return
    const targets = editableDays.filter((day) => day.worked && (amounts[day.date] ?? '') === '').map((day) => day.date)
    const copy = <T,>(current: Record<string, T>, value: T | undefined): Record<string, T> => {
      if (value === undefined) return current
      const next = { ...current }
      for (const date of targets) next[date] = value
      return next
    }
    setAmounts((current) => copy(current, amount))
    setRoutes((current) => copy(current, routes[sample.date]))
    setSiteIds((current) => copy(current, siteIds[sample.date]))
    setDestinations((current) => copy(current, destinations[sample.date]))
    setRoundTrips((current) => copy(current, roundTrips[sample.date] ?? true))
  }

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="member_id" value={memberId} />
      <Messages state={state} />

      <div className="button-row filter-row">
        <button type="button" className="button secondary" onClick={fillWorkedDays}>
          同じ金額・区間を出勤日すべてに入れる
        </button>
        <button type="button" className="button secondary" onClick={() => setAmounts({})}>
          金額を全部消す
        </button>
      </div>

      <div className="table-scroll">
        <table>
          <thead>
            {/* 金額を日付のすぐ隣に置く。狭い画面で横に送らずに打てるようにするため。
                出勤したかどうかは行の薄さで示し、列は使わない */}
            <tr>
              <th>日付</th>
              <th className="amount">金額（円）</th>
              <th>行き先</th>
              <th>
                区間<span className="required"> ※必須</span>
              </th>
              <th>往復</th>
              <th>備考</th>
              <th>状態</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => {
              const saved = day.saved
              const editable = isEditable(saved?.status)

              return (
                <tr key={day.date} className={day.worked ? undefined : 'inactive'}>
                  <td>
                    <input type="hidden" name="row_date" value={day.date} />
                    {day.day}（{day.weekday}）
                    {!day.worked && <div className="hint">出勤なし</div>}
                  </td>

                  <td className="amount">
                    {editable ? (
                      <input
                        name={`amount_${day.date}`}
                        type="text"
                        inputMode="numeric"
                        value={amounts[day.date] ?? ''}
                        onChange={(event) =>
                          setAmounts((current) => ({
                            ...current,
                            [day.date]: event.target.value.replace(/[^0-9]/g, '').slice(0, 6),
                          }))
                        }
                        aria-label={`${day.day} 日の金額`}
                        style={{ width: '6em', textAlign: 'right' }}
                      />
                    ) : (
                      `${YEN.format(saved?.amount ?? 0)} 円`
                    )}
                  </td>

                  <td>
                    {editable ? (
                      sites.length > 0 ? (
                        <select
                          name={`site_${day.date}`}
                          value={siteIds[day.date] ?? ''}
                          onChange={(event) => setSiteIds((current) => ({ ...current, [day.date]: event.target.value }))}
                          aria-label={`${day.day} 日の行き先`}
                        >
                          <option value="">（選ばない）</option>
                          {sites.map((site) => (
                            <option key={site.id} value={site.id}>
                              {site.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          name={`destination_${day.date}`}
                          value={destinations[day.date] ?? ''}
                          onChange={(event) =>
                            setDestinations((current) => ({ ...current, [day.date]: event.target.value }))
                          }
                          placeholder="行き先"
                          aria-label={`${day.day} 日の行き先`}
                        />
                      )
                    ) : (
                      (saved?.destination ?? '—')
                    )}
                  </td>

                  <td>
                    {editable ? (
                      <input
                        name={`route_${day.date}`}
                        value={routes[day.date] ?? ''}
                        onChange={(event) => setRoutes((current) => ({ ...current, [day.date]: event.target.value }))}
                        placeholder="新宿〜町田"
                        aria-label={`${day.day} 日の区間`}
                      />
                    ) : (
                      (saved?.route ?? '—')
                    )}
                  </td>

                  <td>
                    {editable ? (
                      <label className="choice">
                        <input
                          type="checkbox"
                          name={`round_trip_${day.date}`}
                          checked={roundTrips[day.date] ?? true}
                          onChange={(event) =>
                            setRoundTrips((current) => ({ ...current, [day.date]: event.target.checked }))
                          }
                        />
                        <span>往復</span>
                      </label>
                    ) : saved?.roundTrip === true ? (
                      '往復'
                    ) : (
                      '片道'
                    )}
                  </td>

                  <td>
                    {editable ? (
                      <input
                        name={`note_${day.date}`}
                        value={notes[day.date] ?? ''}
                        onChange={(event) => setNotes((current) => ({ ...current, [day.date]: event.target.value }))}
                        placeholder="例: 終電を逃しタクシー"
                        maxLength={TRANSPORT_NOTE_MAX}
                        aria-label={`${day.day} 日の備考`}
                      />
                    ) : (
                      (saved?.note ?? '—')
                    )}
                  </td>

                  <td>
                    {saved === null ? (
                      <span className="muted">—</span>
                    ) : (
                      <span className="badge">{EXPENSE_STATUS_LABELS[saved.status]}</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr>
              <td>この月の合計</td>
              <td className="amount">
                <strong>{YEN.format(total)} 円</strong>
              </td>
              <td colSpan={5} />
            </tr>
          </tfoot>
        </table>
      </div>

      <p className="muted">
        金額を空にした日は登録されません。すでに入れた日を空にすると、下書きのものは取り消されます。
        申請済み・承認済みの日はここからは変えられません（経費の画面から差し戻してください）。
      </p>

      <div className="button-row">
        <Submit label="申請する" intent="submit" />
        <Submit label="下書きとして保存" intent="draft" secondary />
      </div>
    </form>
  )
}
