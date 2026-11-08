/**
 * 精算のドメインロジック（純粋関数）。
 *
 * 【判定そのものは DB 関数が行う】
 *   権限・対象の妥当性・同時実行は app.execute_settlement() の中で
 *   原子的に判定する。ここは表示と説明のための計算に絞る。
 */

export const SETTLEMENT_REASONS = [
  'no_expenses',
  'member_not_found',
  'not_a_member',
  'insufficient_role',
  'expense_not_found',
  'cross_organization',
  'different_payer',
  'not_settleable',
  'not_approved',
  'zero_amount',
  'not_found',
  'is_reversal',
  'already_reversed',
] as const

export type SettlementReason = (typeof SETTLEMENT_REASONS)[number]

export function isSettlementReason(value: unknown): value is SettlementReason {
  return typeof value === 'string' && (SETTLEMENT_REASONS as readonly string[]).includes(value)
}

export function describeSettlementReason(reason: SettlementReason): string {
  switch (reason) {
    case 'no_expenses':
      return '精算する経費を 1 件以上選んでください。'
    case 'member_not_found':
      return '対象の社員が見つかりません。'
    case 'not_a_member':
      return 'この組織のメンバーとして登録されていません。'
    case 'insufficient_role':
      return '精算を実行できるのは、オーナー（または役職で精算を任された人）です。'
    case 'expense_not_found':
      return '選んだ経費の中に、見つからないものがあります。画面を更新してください。'
    case 'cross_organization':
      return '他の組織の経費が含まれています。'
    case 'different_payer':
      return '別の社員の経費が含まれています。精算は社員ごとに行います。'
    case 'not_settleable':
      return (
        '個人立替でない経費が含まれています。' +
        '法人カード・現金は会社が直接支払っているため、本人への返金は発生しません。'
      )
    case 'not_approved':
      return (
        '承認済みでない経費が含まれています。' +
        'すでに精算済みか、他の管理者が先に処理した可能性があります。画面を更新してください。'
      )
    case 'zero_amount':
      return '精算額が 0 円です。'
    case 'not_found':
      return '対象の精算が見つかりません。'
    case 'is_reversal':
      return '取消レコードは取り消せません。'
    case 'already_reversed':
      return 'この精算はすでに取り消されています。'
  }
}

export interface SettleableExpense {
  id: string
  amount: number
  usedOn: string | null
  description: string
}

/** 選択された経費の合計。画面の確認表示に使う。 */
export function sumSelected(
  expenses: readonly SettleableExpense[],
  selectedIds: ReadonlySet<string>,
): { amount: number; count: number } {
  let amount = 0
  let count = 0

  for (const expense of expenses) {
    if (selectedIds.has(expense.id)) {
      amount += expense.amount
      count += 1
    }
  }

  return { amount, count }
}

/** 精算の実行前に画面へ出す確認文。何が起きるかを具体的に書く。 */
export function describeSettlementConfirmation(
  payerName: string,
  amount: number,
  count: number,
): string {
  const yen = new Intl.NumberFormat('ja-JP').format(amount)

  return (
    `${payerName} の経費 ${count} 件（合計 ${yen} 円）を精算済みにします。\n` +
    '実際の振込は別途行ってください。この操作では振込は実行されません。\n' +
    '精算の記録は取り消せますが、書き換えはできません。'
  )
}
