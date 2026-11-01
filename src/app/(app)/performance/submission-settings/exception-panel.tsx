'use client'

/**
 * 提出対象を「日単位」で決める欄。
 *
 * 【なぜ曜日の設定と分けるか】
 *   曜日の設定は「この人は毎週 月〜金」という決め方で、固定シフトの人には足りる。
 *   足りないのはシフトが不定の人で、その人たちは休みの日がすべて「未提出」になり、
 *   提出状況の画面が赤いだけの画面になって誰も見なくなる。
 *   そこで「この人の この日」だけを直接決められる欄を分けて置く。
 *
 * 【事前と事後を同じ操作にする】
 *   これから休む日を先に外すのも、休みだった日をあとから外すのも同じ入口。
 *   日付に制限を付けていないのはそのためで、未来日も過去日も選べる。
 *
 * 【「対象外にする」と「取り消す」は別物】
 *   対象外にする … その日は提出しなくてよい（曜日の設定より強い）
 *   取り消す     … 個別の指定をやめて、曜日の設定どおりに戻す
 *   同じボタンにまとめると、戻したいのか外したいのかが区別できない。
 */

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { ChoiceGroup } from '@/components/choice-group'
import { saveSubmissionExceptionAction } from '@/modules/performance/actions'
import { IDLE } from '@/modules/shared/action-result'

export interface ExceptionMember {
  memberId: string
  displayName: string
}

export interface ExceptionRow {
  memberId: string
  displayName: string
  workDate: string
  isRequired: boolean
  note: string | null
}

const DECISIONS = [
  { value: 'excluded', label: 'この日は対象外にする' },
  { value: 'required', label: 'この日は対象にする' },
] as const

function SaveButton() {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '保存しています…' : '保存する'}
    </button>
  )
}

function ClearButton() {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? '取り消しています…' : '取り消す'}
    </button>
  )
}

export function ExceptionPanel({
  members,
  rows,
  today,
}: {
  members: readonly ExceptionMember[]
  rows: readonly ExceptionRow[]
  /** 日付欄の初期値（JST の今日）。 */
  today: string
}) {
  const [state, formAction] = useActionState(saveSubmissionExceptionAction, IDLE)
  const [decision, setDecision] = useState<string>('excluded')

  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <form data-action-status={state.status} action={formAction} className="stack">
        <div className="field">
          <label htmlFor="exception_member">
            メンバー<span className="required"> ※必須</span>
          </label>
          <select id="exception_member" name="member_id" required defaultValue="">
            <option value="">選択してください</option>
            {members.map((member) => (
              <option key={member.memberId} value={member.memberId}>
                {member.displayName}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="exception_date">
            日付<span className="required"> ※必須</span>
          </label>
          <input
            id="exception_date"
            name="work_date"
            type="date"
            defaultValue={today}
            required
            aria-describedby="exception_date-hint"
          />
          <p className="hint" id="exception_date-hint">
            これから休む日（事前）も、休みだった日（事後）も指定できます。
          </p>
        </div>

        <fieldset className="field">
          <legend>
            この日の扱い<span className="required"> ※必須</span>
          </legend>
          <ChoiceGroup
            name="decision"
            value={decision}
            onChange={setDecision}
            options={DECISIONS}
          />
          <p className="hint">
            曜日の設定より優先します。対象外にしても、登録済みの実績は消えません（集計にも残ります）。
          </p>
        </fieldset>

        <div className="field">
          <label htmlFor="exception_note">理由（任意）</label>
          <input
            id="exception_note"
            name="note"
            maxLength={200}
            placeholder="有給、研修、シフト休 など"
          />
          <p className="hint">
            あとから「なぜこの日だけ扱いが違うのか」を追えるようにするためのメモです。
          </p>
        </div>

        <div className="button-row">
          <SaveButton />
        </div>
      </form>

      <h3 style={{ fontSize: '1rem' }}>登録済みの個別設定（{rows.length} 件）</h3>

      {rows.length === 0 ? (
        <p className="muted">個別設定はまだありません。</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>日付</th>
                <th>氏名</th>
                <th>扱い</th>
                <th>理由</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.memberId}:${row.workDate}`}>
                  <td>{row.workDate}</td>
                  <td className="person">{row.displayName}</td>
                  <td>
                    <span className={row.isRequired ? 'badge tone-green' : 'badge'}>
                      {row.isRequired ? '対象' : '対象外'}
                    </span>
                  </td>
                  <td>{row.note ?? '—'}</td>
                  <td>
                    {/* 取り消すと曜日の設定に戻る。消す操作ではないので確認は挟まない */}
                    <form data-action-status={state.status} action={formAction} className="row-actions">
                      <input type="hidden" name="member_id" value={row.memberId} />
                      <input type="hidden" name="work_date" value={row.workDate} />
                      <input type="hidden" name="decision" value="clear" />
                      <ClearButton />
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
