/**
 * 提出状況の判定（純粋関数）。
 *
 * 【なぜビューにしないか】
 *   「提出対象者 × その日」の突合は SQL では cross join になり読みにくい。
 *   対象者一覧とその日の稼働日を別々に取り、ここで突き合わせる。
 *   こうすると全パターンを単体テストで固定できる。
 *
 * 【4 つに分類する】
 *   未提出          … 提出対象だが、その日の記録が無い
 *   稼働ありで提出  … 記録があり worked = true
 *   稼働なしで提出  … 記録があり worked = false（正式な提出として扱う）
 *   対象外          … 提出設定が「対象外」、またはその曜日が対象でない
 *   加えて「未設定」… 提出設定そのものが無いメンバー
 *
 * 【「未設定」を別枠で出す理由】
 *   設定が無いメンバーを提出対象にすると、経理担当や閲覧専用の人まで
 *   未提出として並び、画面が使えなくなる。
 *   逆に黙って対象外にすると、新しく入った人の実績が抜けたまま誰も気づかない。
 *   そこで対象外として扱いつつ、画面に「未設定 N 名」を常に出して
 *   管理者に判断を促す。
 *
 * 【現在時刻をここで取らない】
 *   対象日と曜日は呼び出し側が引数で渡す（ドメイン層は Date.now を使わない）。
 */

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type Weekday = (typeof WEEKDAYS)[number]

export const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: '月',
  tue: '火',
  wed: '水',
  thu: '木',
  fri: '金',
  sat: '土',
  sun: '日',
}

export const ALL_WEEKDAYS: readonly Weekday[] = WEEKDAYS
export const BUSINESS_WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']

export function isWeekday(value: unknown): value is Weekday {
  return typeof value === 'string' && (WEEKDAYS as readonly string[]).includes(value)
}

/** 不正な値を落とし、曜日順に並べ、重複を除く。 */
export function normaliseWeekdays(values: readonly unknown[]): Weekday[] {
  const set = new Set(values.filter(isWeekday))
  return WEEKDAYS.filter((day) => set.has(day))
}

/** 曜日の並びを「月・火・水」のように表示する。全曜日なら「毎日」。 */
export function describeWeekdays(days: readonly Weekday[]): string {
  const normalised = normaliseWeekdays(days)
  if (normalised.length === 0) return 'なし'
  if (normalised.length === 7) return '毎日'
  return normalised.map((day) => WEEKDAY_LABELS[day]).join('・')
}

/**
 * 'YYYY-MM-DD' の曜日を求める。
 *
 * 日付だけを UTC として解釈する。タイムゾーンの影響を受けないよう、
 * Date の getUTCDay() を使う（ローカルタイムで解釈すると日付がずれる）。
 */
export function weekdayOf(date: string): Weekday | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  // getUTCDay(): 0 = 日曜
  const index = parsed.getUTCDay()
  const order: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  return order[index] ?? null
}

/** 提出設定のあるメンバー。 */
export interface SubmissionTarget {
  memberId: string
  displayName: string
  isRequired: boolean
  weekdays: readonly Weekday[]
  note: string | null
}

/** 提出設定が無いメンバー。 */
export interface UnsetMember {
  memberId: string
  displayName: string
}

/** その日の稼働日の記録。 */
export interface DayRecord {
  memberId: string
  worked: boolean
}

export type SubmissionState =
  | 'not_submitted'
  | 'submitted_worked'
  | 'submitted_not_worked'
  | 'excluded'

export const SUBMISSION_STATE_LABELS: Record<SubmissionState, string> = {
  not_submitted: '未提出',
  submitted_worked: '稼働ありで提出',
  submitted_not_worked: '稼働なしで提出',
  excluded: '対象外',
}

export function submissionStateTone(state: SubmissionState): 'orange' | 'green' | 'none' {
  switch (state) {
    case 'not_submitted':
      return 'orange'
    case 'submitted_worked':
      return 'green'
    case 'submitted_not_worked':
    case 'excluded':
      return 'none'
  }
}

export interface SubmissionRow {
  memberId: string
  displayName: string
  state: SubmissionState
  note: string | null
}

export interface SubmissionSummary {
  rows: SubmissionRow[]
  /** 提出対象の人数（対象外を除く）。 */
  targetCount: number
  notSubmitted: SubmissionRow[]
  submittedWorked: SubmissionRow[]
  submittedNotWorked: SubmissionRow[]
  excluded: SubmissionRow[]
  /** 提出設定が無いメンバー。対象には数えないが画面に出す。 */
  unset: UnsetMember[]
}

/**
 * その日の提出状況をまとめる。
 *
 * @param targets 提出設定のある有効なメンバー
 * @param days    対象日の稼働日の記録
 * @param unset   提出設定が無い有効なメンバー
 * @param weekday 対象日の曜日（呼び出し側が weekdayOf で求めて渡す）
 */
export function submissionStatus(
  targets: readonly SubmissionTarget[],
  days: readonly DayRecord[],
  unset: readonly UnsetMember[],
  weekday: Weekday,
): SubmissionSummary {
  const byMember = new Map(days.map((day) => [day.memberId, day]))

  const rows: SubmissionRow[] = targets.map((target) => {
    const base = { memberId: target.memberId, displayName: target.displayName, note: target.note }

    // 対象外 ① 設定で対象から外されている
    if (!target.isRequired) {
      return { ...base, state: 'excluded' as const }
    }

    // 対象外 ② その曜日は提出しない人（平日のみ など）
    if (!target.weekdays.includes(weekday)) {
      return { ...base, state: 'excluded' as const }
    }

    const record = byMember.get(target.memberId)
    if (record === undefined) {
      return { ...base, state: 'not_submitted' as const }
    }

    return {
      ...base,
      state: record.worked ? ('submitted_worked' as const) : ('submitted_not_worked' as const),
    }
  })

  const pick = (state: SubmissionState): SubmissionRow[] => rows.filter((row) => row.state === state)

  const notSubmitted = pick('not_submitted')
  const submittedWorked = pick('submitted_worked')
  const submittedNotWorked = pick('submitted_not_worked')
  const excluded = pick('excluded')

  return {
    rows,
    targetCount: notSubmitted.length + submittedWorked.length + submittedNotWorked.length,
    notSubmitted,
    submittedWorked,
    submittedNotWorked,
    excluded,
    unset: [...unset],
  }
}
