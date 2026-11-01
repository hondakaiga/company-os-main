'use client'

import Link from 'next/link'
import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { ConfirmSubmit } from '@/components/confirm-submit'

import { decideExpense } from '@/modules/approvals/actions'
import { IDLE } from '@/modules/shared/action-result'

/**
 * 承認・差戻し・却下のフォーム。
 *
 * 【コメント欄は差し戻すときだけ出す】
 *   承認のほとんどはコメントが要らない。常に大きな入力欄を出すと、
 *   1 件ごとのカードが縦に長くなり、一覧が読みにくくなる。
 *   「差し戻す」を押したときだけ入力欄を開き、そこで理由を書いて送る。
 *
 * 【確認ダイアログを出す操作】
 *   却下は再申請できないため、実行前に画面内で確認する。
 *   承認と差戻しは取り返しがつく（差戻し後に再申請できる）ので出さない。
 *
 * 【並び】
 *   左に「詳細と領収書」（任意で渡す）、右に判断のボタン。いちばん右が承認（主の操作）。
 */
export function DecisionForm({
  expenseId,
  payerName,
  amount,
  detailHref,
}: {
  expenseId: string
  payerName: string
  amount: number
  /** 渡すと、左端に「詳細と領収書を見る」を出す */
  detailHref?: string
  /** 互換のため残す（見た目はどちらも同じ） */
  compact?: boolean
}) {
  const [state, formAction] = useActionState(decideExpense, IDLE)
  const [returning, setReturning] = useState(false)
  const [comment, setComment] = useState('')

  const yen = new Intl.NumberFormat('ja-JP').format(amount)

  return (
    <form data-action-status={state.status} action={formAction} className="decision">
      <input type="hidden" name="expense_id" value={expenseId} />

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      {returning ? (
        <div className="decision-return">
          <label htmlFor={`comment-${expenseId}`}>差し戻す理由</label>
          <textarea
            id={`comment-${expenseId}`}
            name="comment"
            rows={3}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="何を直せばよいかを書いてください。申請した人に届きます。"
            autoFocus
          />
          <div className="decision-bar">
            <span />
            <div className="decision-buttons">
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setReturning(false)
                  setComment('')
                }}
              >
                やめる
              </button>
              <ReturnButton disabled={comment.trim() === ''} />
            </div>
          </div>
        </div>
      ) : (
        <div className="decision-bar">
          {detailHref !== undefined ? (
            <Link className="decision-detail" href={detailHref}>
              詳細と領収書を見る
            </Link>
          ) : (
            <span />
          )}
          <div className="decision-buttons">
            {/* 却下は再申請できない。取り返しがつかない操作なので画面内で確認する。 */}
            <ConfirmSubmit
              label="却下"
              confirmLabel="却下する"
              pendingLabel="処理しています…"
              confirmation={`${payerName} の経費 ${yen} 円を却下します。\n却下した経費は再申請できません。`}
              name="decision"
              value="rejected"
              danger
            />
            <button type="button" className="button secondary" onClick={() => setReturning(true)}>
              差し戻す
            </button>
            <ApproveButton />
          </div>
        </div>
      )}
    </form>
  )
}

function ApproveButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      name="decision"
      value="approved"
      className="button decision-approve"
      disabled={pending}
    >
      {pending ? '処理しています…' : '承認する'}
    </button>
  )
}

function ReturnButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      name="decision"
      value="returned"
      className="button"
      disabled={pending || disabled}
      title={disabled ? '理由を入力すると差し戻せます' : undefined}
    >
      {pending ? '処理しています…' : '差し戻しを送る'}
    </button>
  )
}
