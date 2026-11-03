/**
 * 交通費のまとめて承認（純粋関数）。
 *
 * 【なぜ交通費だけか】
 *   交通費は出勤日ごとに毎日 1 件ずつ申請される（実績の登録と同時に申請するため）。
 *   1 件ずつ承認ボタンを押すと「人数 × 出勤日数」回の操作になる。
 *   金額が小さく内容が定型なので、一覧で確かめてまとめて承認できるようにする。
 *   ほかの経費は領収書と科目を 1 件ずつ見るべきなので、まとめて承認の対象にしない。
 *
 * 【対象を決めるのはサーバー】
 *   画面から送られてくるのは「画面に出ていた交通費の ID」だけ。
 *   サーバーで承認待ちの交通費を読み直し、その中に含まれる ID だけを承認する。
 *   - 画面を開いた後に届いた申請は、見ていないので承認しない
 *   - 交通費以外の ID を混ぜられても承認しない
 *   - 自己承認が許されていなければ、自分の交通費は外す（DB 関数でも弾かれる）
 */

export interface BulkCandidate {
  id: string
  amount: number
  payerMemberId: string | null
  isTransport: boolean
  status: string
}

/** 一度に承認できる件数の上限。1 件ずつ DB 関数を呼ぶため、処理時間に上限を設ける。 */
export const MAX_BULK_APPROVALS = 200

/**
 * まとめて承認してよい交通費を選ぶ。
 *
 * @param pending 承認待ちとして読み直した経費
 * @param requestedIds 画面に出ていた ID（null なら画面に出す候補を求める）
 * @param actorMemberId 承認する人のメンバー ID
 * @param allowSelfApproval 会社設定の自己承認の可否
 */
export function pickBulkTransportApprovals<T extends BulkCandidate>(
  pending: readonly T[],
  requestedIds: readonly string[] | null,
  actorMemberId: string,
  allowSelfApproval: boolean,
): T[] {
  const requested = requestedIds === null ? null : new Set(requestedIds)
  return pending
    .filter((expense) => expense.isTransport && expense.status === 'submitted')
    .filter((expense) => allowSelfApproval || expense.payerMemberId !== actorMemberId)
    .filter((expense) => requested === null || requested.has(expense.id))
    .slice(0, MAX_BULK_APPROVALS)
}

export interface BulkPayerTotal {
  payerMemberId: string | null
  count: number
  amount: number
}

/**
 * 立替者ごとの件数と合計。画面の内訳と、LINE の通知（1 人 1 通にまとめる）に使う。
 * 並びは合計の多い順（同じなら件数の多い順）。
 */
export function summarizeByPayer(expenses: readonly BulkCandidate[]): BulkPayerTotal[] {
  const totals = new Map<string | null, BulkPayerTotal>()
  for (const expense of expenses) {
    const current = totals.get(expense.payerMemberId) ?? {
      payerMemberId: expense.payerMemberId,
      count: 0,
      amount: 0,
    }
    current.count += 1
    current.amount += expense.amount
    totals.set(expense.payerMemberId, current)
  }
  return [...totals.values()].sort((a, b) => b.amount - a.amount || b.count - a.count)
}

/** まとめて承認の結果を、利用者に伝わる一文にする。 */
export function describeBulkResult(result: {
  approved: number
  approvedAmount: number
  failed: number
}): string {
  const yen = new Intl.NumberFormat('ja-JP').format(result.approvedAmount)
  if (result.approved === 0 && result.failed === 0) {
    return '承認できる交通費はありませんでした。画面を更新して確認してください。'
  }
  const head =
    result.approved === 0 ? '交通費は承認できませんでした。' : `交通費 ${result.approved} 件（合計 ${yen} 円）を承認しました。`
  const tail =
    result.failed === 0
      ? ''
      : ` ${result.failed} 件は承認できませんでした（他の管理者が先に処理したなど）。画面を更新して残りを確認してください。`
  return head + tail
}
