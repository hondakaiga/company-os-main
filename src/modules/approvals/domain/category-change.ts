/**
 * 承認する人が、承認待ちの経費の勘定科目（用途）を直せるか（純粋関数）。
 *
 * 【なぜ承認する人が直すのか】（2026-12-03 利用者の要望）
 *   申請する人は勘定科目が分からないことが多く、「わからない」で申請される。
 *   これまでは立て替えた本人しか直せず、承認する側は差し戻すしかなかった。
 *   勘定科目は経理の判断なので、承認する人がその場で「旅費交通費」などに直せるようにする。
 *
 * 【直せるのは承認待ちだけ】
 *   承認済み・精算済みは帳簿に載った後の数字なので、ここでは触らない
 *   （精算済みは DB のトリガでも止めている）。下書き・差戻しは本人が直す段階。
 *
 * 【交通費は直さない】
 *   交通費は会社設定で決めた分類に自動で入る。1 件だけ変えると月の集計と合わなくなる。
 *
 * 【自分の経費】
 *   自分の経費を承認できない会社では、勘定科目も直せない（承認と同じ線）。
 */

import type { ExpenseStatus } from '@/modules/expenses/domain/expense'

export type CategoryChangeBlock = 'no_permission' | 'not_pending' | 'transport' | 'self'

export interface CategoryChangeInput {
  /** 経費を承認できる人か（expense.approve） */
  canApprove: boolean
  status: ExpenseStatus
  isTransport: boolean
  /** 立て替えた本人か */
  isSelf: boolean
  /** 会社設定: 自分の経費を承認してよいか */
  allowSelfApproval: boolean
}

/** 直せないときはその理由、直せるときは null を返す。 */
export function categoryChangeBlock(input: CategoryChangeInput): CategoryChangeBlock | null {
  if (!input.canApprove) return 'no_permission'
  if (input.status !== 'submitted') return 'not_pending'
  if (input.isTransport) return 'transport'
  if (input.isSelf && !input.allowSelfApproval) return 'self'
  return null
}

export function canChangeCategory(input: CategoryChangeInput): boolean {
  return categoryChangeBlock(input) === null
}

/** 利用者に返す文言。次に何をすればよいかが分かるようにする。 */
export function describeCategoryChangeBlock(block: CategoryChangeBlock): string {
  switch (block) {
    case 'no_permission':
      return '勘定科目を直せるのは、経費を承認できる人だけです。'
    case 'not_pending':
      return 'この経費はもう承認待ちではないため、勘定科目を直せません。画面を開き直して状態を確かめてください。'
    case 'transport':
      return '交通費の勘定科目は会社設定で決まっているため、ここでは直せません。'
    case 'self':
      return '自分が立て替えた経費の勘定科目は直せません。他の承認者に依頼してください。'
  }
}
