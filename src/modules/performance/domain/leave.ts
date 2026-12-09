/**
 * 希望休（2026-11-16 利用者の指示。050・ADR 0037）。純粋関数だけ。
 *
 * 【流れ】
 *   本人が 実績 →「自分の実績」から休みたい日をまとめて申請する（理由は任意）
 *   → 「希望休に対応する」を付けた役職の人（とオーナー）が 1 日ずつ承認・却下する
 *   → 承認した日は、本人の提出対象（出勤予定）から外れる（DB の app.decide_leave_request）
 *
 * 【締め切り】
 *   会社設定 performance_leave_request_deadline_day = N のとき、その月の希望休は「前月の N 日まで」。
 *   DB の app.submit_leave_request も同じ判定をする（画面はわかりやすく出すため、ここでも計算する）。
 */

export type LeaveStatus = 'pending' | 'approved' | 'rejected'

export const LEAVE_STATUS_LABELS: Readonly<Record<LeaveStatus, string>> = {
  pending: '未対応',
  approved: '承認',
  rejected: '却下',
}

/** 1 回に申請できる日数の上限（DB と同じ） */
export const MAX_LEAVE_DATES_PER_REQUEST = 62

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * その日の希望休の締め切り日（'YYYY-MM-DD'）。締め切りが無ければ null。
 * 例: 締め切り 20、日付 2026-12-05 → 2026-11-20。日付 2027-01-03 → 2026-12-20。
 */
export function leaveDeadlineOf(date: string, deadlineDay: number | null): string | null {
  if (deadlineDay === null || !Number.isInteger(deadlineDay) || deadlineDay < 1 || deadlineDay > 28) return null
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const prevYear = month === 1 ? year - 1 : year
  const prevMonth = month === 1 ? 12 : month - 1
  return `${prevYear}-${pad(prevMonth)}-${pad(deadlineDay)}`
}

export type LeaveDateBlock = 'past' | 'past_deadline' | 'too_far' | null

/**
 * その日を、今日（JST）申請できるか。できなければ理由。
 * 今日より前・締め切りを過ぎた月・1 年より先は出せない（DB と同じ）。
 */
export function leaveDateBlock(date: string, today: string, deadlineDay: number | null): LeaveDateBlock {
  if (date < today) return 'past'
  const limit = new Date(`${today}T00:00:00Z`)
  limit.setUTCDate(limit.getUTCDate() + 366)
  if (date > limit.toISOString().slice(0, 10)) return 'too_far'
  const deadline = leaveDeadlineOf(date, deadlineDay)
  if (deadline !== null && today > deadline) return 'past_deadline'
  return null
}

/** DB の関数が返した理由を、画面の文に直す */
export function leaveReasonMessage(reason: string, detail?: { date?: string; deadline?: string }): string {
  switch (reason) {
    case 'leave_disabled':
      return '希望休の申請は使えない設定です（会社設定）。'
    case 'not_a_member':
    case 'insufficient_role':
      return 'この操作を行う権限がありません。'
    case 'no_dates':
      return '休みたい日を 1 日以上選んでください。'
    case 'too_many_dates':
      return `1 回に申請できるのは ${MAX_LEAVE_DATES_PER_REQUEST} 日までです。`
    case 'date_out_of_range':
      return `${detail?.date ?? 'その日'} は申請できません（今日より前か、1 年より先です）。`
    case 'past_deadline':
      return `${detail?.date ?? 'その日'} の希望休は締め切り（${detail?.deadline ?? ''}）を過ぎています。管理職に相談してください。`
    case 'request_not_found':
      return '申請が見つかりません。'
    case 'self_decision':
      return '自分の希望休は自分で承認・却下できません。ほかの担当者かオーナーに頼んでください。'
    case 'already_decided':
      return 'この申請はすでに対応済みです。画面を開き直してください。'
    case 'note_required':
      return '却下するときは理由を入れてください。'
    default:
      return '希望休の処理に失敗しました。時間をおいてもう一度お試しください。'
  }
}

const WEEKDAY_SHORT = ['月', '火', '水', '木', '金', '土', '日'] as const

/** 'YYYY-MM-DD' → '12/5（金）' */
export function formatLeaveDate(date: string): string {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const day = Number(date.slice(8, 10))
  // 月曜を 0 にする（0 = 日曜の getUTCDay を回す）
  const index = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7
  return `${month}/${day}（${WEEKDAY_SHORT[index]}）`
}
