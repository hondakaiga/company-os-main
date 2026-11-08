/**
 * 承認判断の型と、拒否理由の説明（純粋関数）。
 *
 * 【判定そのものは DB 関数が行う】
 *   権限・状態・自己承認・同時実行の判定は app.decide_expense() の中で
 *   原子的に行う。アプリ側で先に判定しても、DB に届くまでに状態が変わりうる。
 *
 *   このファイルの役割は、DB が返した理由を利用者に伝わる日本語にすること。
 */

export const APPROVAL_ACTIONS = ['approved', 'returned', 'rejected'] as const
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number]

export function isApprovalAction(value: unknown): value is ApprovalAction {
  return typeof value === 'string' && (APPROVAL_ACTIONS as readonly string[]).includes(value)
}

export const APPROVAL_ACTION_LABELS: Record<ApprovalAction, string> = {
  approved: '承認',
  returned: '差戻し',
  rejected: '却下',
}

/** DB 関数が返す拒否理由。 */
export const DECISION_REASONS = [
  'not_found',
  'not_a_member',
  'insufficient_role',
  'not_pending',
  'self_approval',
  'comment_required',
] as const

export type DecisionReason = (typeof DECISION_REASONS)[number]

export function isDecisionReason(value: unknown): value is DecisionReason {
  return typeof value === 'string' && (DECISION_REASONS as readonly string[]).includes(value)
}

/**
 * 拒否理由を、利用者が次に何をすればよいか分かる日本語にする。
 *
 * @param currentStatus not_pending の場合の現在のステータス表示名
 */
export function describeDecisionReason(
  reason: DecisionReason,
  currentStatus?: string,
): string {
  switch (reason) {
    case 'not_found':
      return '対象の経費が見つかりません。削除されたか、URL が正しくない可能性があります。'
    case 'not_a_member':
      return 'この組織のメンバーとして登録されていません。'
    case 'insufficient_role':
      return '経費を承認できるのは、オーナー（または役職で承認を任された人）です。'
    case 'not_pending':
      return currentStatus === undefined
        ? 'この経費はすでに処理済みです。画面を更新して最新の状態を確認してください。'
        : `この経費はすでに「${currentStatus}」になっています。` +
          '他の管理者が先に処理した可能性があります。画面を更新してください。'
    case 'self_approval':
      return (
        '自分が立て替えた経費は承認できません。他の管理者に承認を依頼してください。' +
        '（オーナーが 1 人しかいない組織では、会社設定で自己承認を許可できます）'
      )
    case 'comment_required':
      return '差戻しにはコメントが必要です。何を直せばよいかを書いてください。'
  }
}

/** 成功時のメッセージ。 */
export function describeDecisionSuccess(
  action: ApprovalAction,
  amount: number,
  payerName: string,
): string {
  const yen = new Intl.NumberFormat('ja-JP').format(amount)

  switch (action) {
    case 'approved':
      return (
        `${payerName} の経費 ${yen} 円を承認しました。` +
        'まだ返金されていません。精算処理を行うと「精算済み」になります。'
      )
    case 'returned':
      return `${payerName} の経費 ${yen} 円を差し戻しました。申請者が修正して再申請できます。`
    case 'rejected':
      return `${payerName} の経費 ${yen} 円を却下しました。この経費は再申請できません。`
  }
}
