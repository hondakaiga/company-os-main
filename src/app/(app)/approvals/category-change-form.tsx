'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { changeExpenseCategory } from '@/modules/approvals/actions'
import { IDLE } from '@/modules/shared/action-result'

/**
 * 承認待ちの経費の勘定科目（用途）を、承認する人がその場で直すフォーム（2026-12-03）。
 *
 * 【ふだんは科目名と「変える」だけ】
 *   ほとんどの経費は直す必要がない。常に選択欄を出すと、承認のカードが縦に長くなる。
 *   「変える」を押したときだけ選択欄を開く（差し戻しの理由欄と同じ考え方）。
 *
 * 【直したら閉じる】
 *   保存できたら選択欄を閉じ、結果の文言だけを残す。科目名は画面の再読み込みで新しくなる。
 */
export function CategoryChangeForm({
  expenseId,
  currentCategoryId,
  currentName,
  categories,
  label,
}: {
  expenseId: string
  currentCategoryId: string
  currentName: string
  /** 選べる勘定科目（有効なものだけ。並び順は勘定科目の画面のとおり） */
  categories: Array<{ id: string; name: string }>
  /**
   * 渡すと、承認のカードの項目（dt と dd を包む div）として出す。開いている間は 1 行ぶん広げる。
   * 渡さないときはフォームだけを出す（経費の詳細の dd の中に置く）。
   */
  label?: string
}) {
  const [state, formAction] = useActionState(changeExpenseCategory, IDLE)
  // 「変える」を押したときの結果を覚えておく。新しい結果が成功で返ってきたら閉じる
  // （エラーのときは開いたままにして、選び直せるようにする）
  const [openedAt, setOpenedAt] = useState<typeof state | null>(null)
  const editing = openedAt !== null && (openedAt === state || state.status === 'error')
  const setEditing = (open: boolean) => setOpenedAt(open ? state : null)

  const form = (
    <form data-action-status={state.status} action={formAction} className="category-change">
      <input type="hidden" name="expense_id" value={expenseId} />

      {editing ? (
        <div className="category-change-edit">
          <select
            name="category_id"
            defaultValue={currentCategoryId}
            aria-label="勘定科目"
            autoFocus
          >
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
          <div className="category-change-buttons">
            <button type="button" className="button secondary" onClick={() => setEditing(false)}>
              やめる
            </button>
            <SaveButton />
          </div>
        </div>
      ) : (
        <span className="category-change-view">
          <span>{currentName}</span>
          <button type="button" className="text-button" onClick={() => setEditing(true)}>
            変える
          </button>
        </span>
      )}

      {state.status !== 'idle' && state.message !== undefined && (
        <span className={state.status === 'error' ? 'category-change-error' : 'muted'} role="status">
          {state.message}
        </span>
      )}
    </form>
  )

  if (label === undefined) return form

  return (
    <div className={editing ? 'approval-wide' : undefined}>
      <dt>{label}</dt>
      <dd>{form}</dd>
    </div>
  )
}

function SaveButton() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '保存しています…' : '保存'}
    </button>
  )
}
