'use client'

/**
 * 提出設定の編集（行ごとに独立したフォーム）。
 *
 * 行ごとにフォームを分けているのは、1 人分の保存が他の人に影響しないようにするため
 * （既存の「経費の分類」「メンバー」の画面と同じ作り）。
 */

import Link from 'next/link'
import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import {
  enableSubmissionForUnsetAction,
  saveSubmissionSettingAction,
} from '@/modules/performance/actions'
import type { MemberRole } from '@/modules/auth/domain/roles'
import {
  WEEKDAYS,
  WEEKDAY_LABELS,
  describeWeekdays,
  type Weekday,
} from '@/modules/performance/domain/submission'
import { IDLE } from '@/modules/shared/action-result'

export interface SettingRow {
  memberId: string
  displayName: string
  role: MemberRole
  setting: {
    isRequired: boolean
    weekdays: Weekday[]
    /** true = 出勤予定（シフト制）で決める。曜日は見ない（023）。 */
    usesSchedule: boolean
    note: string | null
  } | null
  /** その月に入っている出勤予定の日数（シフト制の人の入力状況）。 */
  scheduledDays: number
}

function SaveButton() {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? '保存中…' : '保存'}
    </button>
  )
}

function BulkButton({ label }: { label: string }) {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '設定しています…' : label}
    </button>
  )
}

/**
 * 提出設定が無いメンバーの案内。
 *
 * 新しく入った人の実績が抜けたまま誰も気づかない状態を避けるため、
 * 未設定が 1 名でもいる間は常に表示する。
 */
export function UnsetNotice({
  unset,
}: {
  unset: ReadonlyArray<{ memberId: string; displayName: string }>
}) {
  const [state, formAction] = useActionState(enableSubmissionForUnsetAction, IDLE)

  if (unset.length === 0) {
    return (
      <>
        {state.status !== 'idle' && state.message !== undefined && (
          <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
            {state.message}
          </p>
        )}
      </>
    )
  }

  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <div className="notice">
        <p>
          提出設定が未設定のメンバーが <strong>{unset.length} 名</strong> います。
          未設定の人は提出対象になりません（提出状況に未提出として出ません）。
          対象かどうかを決めてください。
        </p>
        <p className="muted">{unset.map((member) => member.displayName).join('、')}</p>

        <form data-action-status={state.status} action={formAction}>
          {unset.map((member) => (
            <input key={member.memberId} type="hidden" name="member_ids" value={member.memberId} />
          ))}
          <BulkButton label={`未設定の ${unset.length} 名を提出対象にする（毎日）`} />
        </form>
      </div>
    </>
  )
}

export function SettingRows({ rows }: { rows: readonly SettingRow[] }) {
  const [state, formAction] = useActionState(saveSubmissionSettingAction, IDLE)

  if (rows.length === 0) {
    return <p className="muted">有効なメンバーがいません。</p>
  }

  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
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

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>氏名</th>
              <th>ロール</th>
              <th>状態</th>
              <th>いまの決め方</th>
              <th>変更</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const setting = row.setting
              const stateLabel =
                setting === null ? '未設定' : setting.isRequired ? '対象' : '対象外'

              return (
                <tr key={row.memberId} className={setting?.isRequired === true ? undefined : 'inactive'}>
                  <td>{row.displayName}</td>
                  <td>
                    <span className="muted">{row.role}</span>
                  </td>
                  <td>
                    <span className={setting === null ? 'badge tone-orange' : 'badge'}>
                      {stateLabel}
                    </span>
                  </td>
                  <td>
                    {setting === null || !setting.isRequired ? (
                      <span className="muted">—</span>
                    ) : setting.usesSchedule ? (
                      <>
                        出勤予定
                        <div className={row.scheduledDays === 0 ? 'warning' : 'hint'}>
                          {row.scheduledDays === 0
                            ? '今月の予定が未入力'
                            : `今月 ${row.scheduledDays} 日`}
                        </div>
                      </>
                    ) : (
                      describeWeekdays(setting.weekdays)
                    )}
                    {setting?.note !== null && setting?.note !== undefined && (
                      <div className="hint">{setting.note}</div>
                    )}
                    {setting?.isRequired === true && (
                      <div>
                        <Link href={`/performance/schedule?member=${row.memberId}`}>
                          予定を入れる
                        </Link>
                      </div>
                    )}
                  </td>
                  <td>
                    <form data-action-status={state.status} action={formAction} className="row-actions">
                      <input type="hidden" name="member_id" value={row.memberId} />

                      {/* choice-line: スマホのカードでは、提出対象・決め方・曜日をそれぞれ 1 行にする（PC は 1 列に並ぶまま） */}
                      <span className="choice-line">
                        <label className="choice">
                          <input
                            type="checkbox"
                            name="is_required"
                            value="on"
                            // 未設定の人を保存するときは「対象にする」が既定
                            defaultChecked={setting?.isRequired ?? true}
                          />
                          <span>提出対象</span>
                        </label>
                      </span>

                      {/* 決め方。シフトが週ごとに変わる人は曜日では決められない（023） */}
                      <span className="choice-line">
                        <label className="choice">
                          <input
                            type="radio"
                            name="decided_by"
                            value="weekday"
                            defaultChecked={setting?.usesSchedule !== true}
                          />
                          <span>曜日で決める</span>
                        </label>
                        <label className="choice">
                          <input
                            type="radio"
                            name="decided_by"
                            value="schedule"
                            defaultChecked={setting?.usesSchedule === true}
                          />
                          <span>出勤予定で決める</span>
                        </label>
                      </span>

                      <span className="choice-line">
                        {WEEKDAYS.map((day) => (
                          <label key={day} className="choice">
                            <input
                              type="checkbox"
                              name={`weekday_${day}`}
                              value="on"
                              defaultChecked={setting === null ? true : setting.weekdays.includes(day)}
                            />
                            <span>{WEEKDAY_LABELS[day]}</span>
                          </label>
                        ))}
                      </span>

                      <input
                        name="note"
                        defaultValue={setting?.note ?? ''}
                        placeholder="メモ（○○現場のみ稼働 など）"
                        aria-label={`${row.displayName} のメモ`}
                        style={{ width: 200 }}
                      />

                      <SaveButton />
                    </form>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="muted">
        「提出対象」を外した人は、提出状況の画面で「対象外」と表示され、未提出には数えません。
        外した理由をメモに残しておくと、後から判断の根拠が分かります（変更は監査ログにも残ります）。
      </p>

      <p className="muted">
        <strong>出勤予定で決める</strong>を選ぶと、曜日は見ません。
        「出勤予定」の画面でカレンダーから出勤日を選んだ日だけが提出対象になります。
        シフトが週ごとに変わる人はこちらを使ってください。予定は本人も入れられます。
      </p>
    </>
  )
}
