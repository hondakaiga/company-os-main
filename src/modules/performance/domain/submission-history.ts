/**
 * 提出履歴（過去の提出の見える化。2026-11-07 利用者の指示「過去の提出実績も見える化できますか」）。
 *
 * 1 か月ぶんを、社員ごと・日ごとに「稼働ありで提出／稼働なしで提出／未提出／対象外」に分け、
 * 提出率・未提出の日数・遅れて提出した日数を数える。
 *
 * 【日ごとの判定は本日の提出状況と同じ】
 *   submissionStatus（提出設定・出勤予定・日ごとの対象／対象外）をそのまま 1 日ずつ使う。
 *   画面によって「未提出」の数が違う、ということが起きないようにするため。
 *
 * 【提出設定は今の設定で判定する】
 *   設定は履歴を持たないため、月の途中で曜日を変えた人は、変える前の日も今の曜日で判定される。
 *   日ごとの対象／対象外・出勤予定は日付つきなので、その日のものが効く。
 *
 * 【対象外の日に出した実績も見せる】
 *   シフト制で予定の無い日に出勤した、など。マスは「提出」で出すが、提出率には数えない
 *   （提出率は「出すべき日に出したか」を見る数字なので）。
 *
 * 【遅れて提出】
 *   提出した時刻（日本時間）の日付が、実績の日付より後のもの。当日中（24 時まで）なら遅れではない。
 *
 * 純粋関数。日付は 'YYYY-MM-DD'（日本時間）。
 */

import { jstDateOf } from '@/modules/shared/domain/date-time'
import {
  submissionStatus,
  weekdayOf,
  type SubmissionState,
  type SubmissionTarget,
} from './submission'

/** マスの状態。pending = 今日でまだ出していない（未提出にはまだ数えない）、future = これからの日 */
export type HistoryState = SubmissionState | 'pending' | 'future'

export interface HistoryRecord {
  /** performance_days.id（マスから実績の画面へ進むため） */
  id: string
  memberId: string
  workDate: string
  worked: boolean
  /** 提出した時刻（created_at） */
  submittedAt: string
}

export interface HistoryException {
  memberId: string
  workDate: string
  isRequired: boolean
  note: string | null
}

export interface HistoryCell {
  date: string
  state: HistoryState
  /** 出すべき日だったか（対象外の日に出したものは false） */
  isTarget: boolean
  late: boolean
  submittedAt: string | null
  dayId: string | null
}

export interface MemberHistory {
  memberId: string
  displayName: string
  cells: HistoryCell[]
  /** 出すべき日（今日でまだ出していない日・これからの日は数えない） */
  targetDays: number
  /** 出すべき日のうち出した日 */
  submittedDays: number
  notSubmittedDays: number
  /** 遅れて出した日（対象外の日も含む） */
  lateDays: number
  /** 提出率（%）。出すべき日が 0 日なら null */
  rate: number | null
}

export function buildSubmissionHistory(input: {
  targets: readonly SubmissionTarget[]
  /** 月の全日（古い順） */
  dates: readonly string[]
  today: string
  records: readonly HistoryRecord[]
  exceptions: readonly HistoryException[]
}): MemberHistory[] {
  const recordOf = new Map(input.records.map((row) => [`${row.memberId}|${row.workDate}`, row]))
  const recordsByDate = new Map<string, HistoryRecord[]>()
  for (const row of input.records) {
    const list = recordsByDate.get(row.workDate) ?? []
    list.push(row)
    recordsByDate.set(row.workDate, list)
  }
  const exceptionsByDate = new Map<string, HistoryException[]>()
  for (const row of input.exceptions) {
    const list = exceptionsByDate.get(row.workDate) ?? []
    list.push(row)
    exceptionsByDate.set(row.workDate, list)
  }

  // 日ごとの状態（社員 → 状態）
  const baseState = new Map<string, Map<string, SubmissionState>>()
  for (const date of input.dates) {
    const weekday = weekdayOf(date)
    if (weekday === null || date > input.today) continue
    const status = submissionStatus(
      input.targets,
      (recordsByDate.get(date) ?? []).map((row) => ({ memberId: row.memberId, worked: row.worked })),
      [],
      weekday,
      exceptionsByDate.get(date) ?? [],
    )
    baseState.set(date, new Map(status.rows.map((row) => [row.memberId, row.state])))
  }

  return input.targets.map((target) => {
    let targetDays = 0
    let submittedDays = 0
    let notSubmittedDays = 0
    let lateDays = 0

    const cells: HistoryCell[] = input.dates.map((date) => {
      if (date > input.today) {
        return { date, state: 'future', isTarget: false, late: false, submittedAt: null, dayId: null }
      }
      const base = baseState.get(date)?.get(target.memberId) ?? 'excluded'
      const record = recordOf.get(`${target.memberId}|${date}`)
      const isTarget = base !== 'excluded'

      if (record !== undefined) {
        const submittedOn = jstDateOf(record.submittedAt)
        const late = submittedOn !== null && submittedOn > date
        if (late) lateDays += 1
        if (isTarget) {
          targetDays += 1
          submittedDays += 1
        }
        return {
          date,
          state: record.worked ? 'submitted_worked' : 'submitted_not_worked',
          isTarget,
          late,
          submittedAt: record.submittedAt,
          dayId: record.id,
        }
      }

      if (base === 'not_submitted') {
        // 今日はまだ出せる。未提出には数えない
        if (date === input.today) {
          return { date, state: 'pending', isTarget: true, late: false, submittedAt: null, dayId: null }
        }
        targetDays += 1
        notSubmittedDays += 1
      }
      return { date, state: base, isTarget, late: false, submittedAt: null, dayId: null }
    })

    return {
      memberId: target.memberId,
      displayName: target.displayName,
      cells,
      targetDays,
      submittedDays,
      notSubmittedDays,
      lateDays,
      // 切り捨て（1 日でも未提出があれば 100% と出さない）
      rate: targetDays === 0 ? null : Math.floor((submittedDays / targetDays) * 100),
    }
  })
}
