'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { executeSettlement } from '@/modules/settlements/actions'
import {
  describeSettlementConfirmation,
  sumSelected,
  type SettleableExpense,
} from '@/modules/settlements/domain/settlement'
import { IDLE } from '@/modules/shared/action-result'

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * 社員単位の一括精算フォーム（要件 5-5）。
 *
 * 【実行前に必ず確認する】
 *   精算は取り返しがつく（取消できる）が、経理の記録としては残り続ける。
 *   合計金額と件数を確認ダイアログで示してから実行する。
 */
export function SettleForm({
  memberId,
  payerName,
  expenses,
}: {
  memberId: string
  payerName: string
  expenses: readonly SettleableExpense[]
}) {
  const [state, formAction] = useActionState(executeSettlement, IDLE)
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(expenses.map((expense) => expense.id)),
  )

  const { amount, count } = sumSelected(expenses, selected)

  function toggle(id: string): void {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="member_id" value={memberId} />

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>対象</th>
              <th>使用日</th>
              <th>内容</th>
              <th className="amount">金額</th>
            </tr>
          </thead>
          <tbody>
            {expenses.map((expense) => (
              <tr key={expense.id}>
                <td>
                  <input
                    type="checkbox"
                    name="expense_id"
                    value={expense.id}
                    checked={selected.has(expense.id)}
                    onChange={() => toggle(expense.id)}
                    aria-label={`${expense.description} を精算対象にする`}
                  />
                </td>
                <td>{expense.usedOn ?? '—'}</td>
                <td>{expense.description}</td>
                <td className="amount">{YEN.format(expense.amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>
                <strong>選択中の合計（{count} 件）</strong>
              </td>
              <td className="amount">
                <strong>{YEN.format(amount)} 円</strong>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="field">
        <label htmlFor="method">精算方法</label>
        <select id="method" name="method" defaultValue="bank_transfer">
          <option value="bank_transfer">銀行振込</option>
          <option value="cash">現金手渡し</option>
          <option value="payroll">給与と合算</option>
        </select>
      </div>

      <div className="field">
        <label htmlFor="note">備考</label>
        <input id="note" name="note" type="text" placeholder="8月分" />
      </div>

      <p className="notice">
        この操作は<strong>記録上の精算</strong>です。実際の振込は別途行ってください。
      </p>

      <SettleButton payerName={payerName} amount={amount} count={count} />
    </form>
  )
}

function SettleButton({
  payerName,
  amount,
  count,
}: {
  payerName: string
  amount: number
  count: number
}) {
  const { pending } = useFormStatus()

  return (
    <button
      type="submit"
      className="button"
      disabled={pending || count === 0}
      onClick={(event) => {
        const ok = window.confirm(describeSettlementConfirmation(payerName, amount, count))
        if (!ok) event.preventDefault()
      }}
    >
      {pending
        ? '処理しています…'
        : `${YEN.format(amount)} 円を精算済みにする`}
    </button>
  )
}
