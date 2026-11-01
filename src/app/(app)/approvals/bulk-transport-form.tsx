'use client'

import { useActionState } from 'react'

import { ConfirmSubmit } from '@/components/confirm-submit'

import { approveTransportBulk } from '@/modules/approvals/actions'
import { IDLE } from '@/modules/shared/action-result'

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * 承認待ちの交通費をまとめて承認するフォーム。
 *
 * 送るのは画面に出ている交通費の ID だけ。画面を開いた後に届いた申請は承認されない。
 * 件数が多い操作なので、押す前に件数と合計を画面内で確認する。
 */
export function BulkTransportForm({
  expenseIds,
  total,
  payers,
}: {
  expenseIds: string[]
  total: number
  payers: Array<{ name: string; count: number; amount: number }>
}) {
  const [state, formAction] = useActionState(approveTransportBulk, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      {expenseIds.map((id) => (
        <input key={id} type="hidden" name="expense_id" value={id} />
      ))}

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>立替者</th>
            <th className="amount">件数</th>
            <th className="amount">合計</th>
          </tr>
        </thead>
        <tbody>
          {payers.map((payer, index) => (
            <tr key={`${payer.name}-${index}`}>
              <td>{payer.name}</td>
              <td className="amount">{payer.count} 件</td>
              <td className="amount">{YEN.format(payer.amount)} 円</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      <div className="button-row">
        <ConfirmSubmit
          label={`交通費 ${expenseIds.length} 件をまとめて承認する`}
          confirmLabel="承認する"
          pendingLabel="承認しています…"
          confirmation={`交通費 ${expenseIds.length} 件（合計 ${YEN.format(total)} 円）を承認します。\n気になるものがあれば、先に下の一覧から 1 件ずつ差し戻してください。`}
        />
      </div>
    </form>
  )
}
