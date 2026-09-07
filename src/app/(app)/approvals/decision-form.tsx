'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { decideExpense } from '@/modules/approvals/actions'
import { IDLE } from '@/modules/shared/action-result'

/**
 * 承認・差戻し・却下のフォーム。
 *
 * 【確認ダイアログを出す操作】
 *   却下は再申請できないため、実行前に確認する。
 *   承認と差戻しは取り返しがつく（差戻し後に再申請できる）ので出さない。
 *   出しすぎると読まれなくなる。
 */
export function DecisionForm({
  expenseId,
  payerName,
  amount,
  compact = false,
}: {
  expenseId: string
  payerName: string
  amount: number
  compact?: boolean
}) {
  const [state, formAction] = useActionState(decideExpense, IDLE)
  const [comment, setComment] = useState('')

  const yen = new Intl.NumberFormat('ja-JP').format(amount)

  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="expense_id" value={expenseId} />

      {state.status !== 'idle' && state.message !== undefined && (
        <p
          className={state.status === 'error' ? 'notice error' : 'notice success'}
          role="status"
        >
          {state.message}
        </p>
      )}

      <div className="field">
        <label htmlFor={`comment-${expenseId}`}>
          コメント
          {!compact && <span className="hint">（差戻しの場合は必須）</span>}
        </label>
        <textarea
          id={`comment-${expenseId}`}
          name="comment"
          rows={compact ? 2 : 3}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          placeholder="差し戻す場合は、何を直せばよいかを書いてください。"
        />
      </div>

      <DecisionButtons
        payerName={payerName}
        yen={yen}
        commentEmpty={comment.trim() === ''}
      />
    </form>
  )
}

function DecisionButtons({
  payerName,
  yen,
  commentEmpty,
}: {
  payerName: string
  yen: string
  commentEmpty: boolean
}) {
  const { pending } = useFormStatus()

  return (
    <div className="button-row">
      <button type="submit" name="decision" value="approved" className="button" disabled={pending}>
        {pending ? '処理しています…' : '承認する'}
      </button>

      <button
        type="submit"
        name="decision"
        value="returned"
        className="button secondary"
        disabled={pending || commentEmpty}
        title={commentEmpty ? 'コメントを入力すると差し戻せます' : undefined}
      >
        差し戻す
      </button>

      <button
        type="submit"
        name="decision"
        value="rejected"
        className="button danger"
        disabled={pending}
        onClick={(event) => {
          // 却下は再申請できない。取り返しがつかない操作なので確認する。
          const ok = window.confirm(
            `${payerName} の経費 ${yen} 円を却下します。\n` +
              '却下した経費は再申請できません。よろしいですか？',
          )
          if (!ok) event.preventDefault()
        }}
      >
        却下する
      </button>
    </div>
  )
}
