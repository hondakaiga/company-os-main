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
 *   対象外          … 提出設定が「対象外」、その曜日が対象でない、
 *                     またはその日を管理者が対象から外した
 *   加えて「未設定」… 提出設定そのものが無いメンバー
 *
 * 【曜日で決まらない人がいる】
 *   出勤曜日が固定の人は曜日の設定で足りるが、シフトが不定の人は足りない。
 *   そこで「人 × 日」の例外を上書きとして受け取る（SubmissionException）。
 *   例外は提出設定のあるメンバーにだけ効く。設定そのものが無い人は
 *   「未設定」のままで、先に提出設定を決めてもらう。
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
  /**
   * true = 出勤予定（シフト制）で決める。曜日は見ない。
   *
   * 【なぜ曜日と別に持つか】
   *   「曜日が 1 つも無い」で表そうとすると、
   *   設定し忘れて空になった人と、シフト制の人の区別がつかない。
   *   どちらの決め方を選んだのかを、そのまま持つ。
   */
  usesSchedule: boolean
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

/**
 * 日単位の例外（管理者が「この人のこの日」を直接決めたもの）。
 *
 * 【曜日の設定より強い】
 *   シフトが不定の人は曜日では決められない。
 *   その日ごとに管理者が判断できるようにするための上書きで、
 *   事前（これから休む日）にも事後（休みだった日）にも使う。
 *
 * 【実績そのものは変えない】
 *   対象外にしても登録済みの実績は消えないし、集計からも外れない。
 *   変わるのは提出状況の見え方だけである。
 */
export interface SubmissionException {
  memberId: string
  /** true = この日は対象にする、false = この日は対象から外す。 */
  isRequired: boolean
  note: string | null
}

/** 提出設定の 1 件（メンバーに紐づく前の形）。 */
export interface SubmissionSetting {
  memberId: string
  isRequired: boolean
  weekdays: Weekday[]
  usesSchedule: boolean
  note: string | null
}

/**
 * メンバーと提出設定を突き合わせ、対象者と未設定者に分ける。
 *
 * 【問い合わせと分けておく】
 *   同じ画面でメンバーと設定をそれぞれ別の目的にも使うため、
 *   「読む」と「突き合わせる」を分けておくと、
 *   1 回の問い合わせの結果を使い回せる（往復が増えない）。
 */
export function toSubmissionTargets(
  members: ReadonlyArray<{ id: string; displayName: string | null; invitedEmail: string }>,
  settings: readonly SubmissionSetting[],
): { targets: SubmissionTarget[]; unset: UnsetMember[] } {
  const byMember = new Map(settings.map((setting) => [setting.memberId, setting]))

  const targets: SubmissionTarget[] = []
  const unset: UnsetMember[] = []

  for (const member of members) {
    const displayName = member.displayName ?? member.invitedEmail
    const setting = byMember.get(member.id)

    if (setting === undefined) {
      unset.push({ memberId: member.id, displayName })
      continue
    }

    targets.push({
      memberId: member.id,
      displayName,
      isRequired: setting.isRequired,
      weekdays: setting.weekdays,
      usesSchedule: setting.usesSchedule,
      note: setting.note,
    })
  }

  return { targets, unset }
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
 * @param targets    提出設定のある有効なメンバー
 * @param days       対象日の稼働日の記録
 * @param unset      提出設定が無い有効なメンバー
 * @param weekday    対象日の曜日（呼び出し側が weekdayOf で求めて渡す）
 * @param exceptions 対象日について管理者が直接決めた分（省略可）
 *
 * 【判定の優先順位】
 *   ① その日の予定・例外（直接決めたもの）
 *   ② 提出設定の is_required（そもそも対象かどうか）
 *   ③ 出勤予定で決める人（usesSchedule）は、予定が無ければ対象外
 *   ④ 曜日
 *   ① は ②〜④ を飛び越える。「対象外の人だが、この日は出てもらった」
 *   という後からの修正をできるようにするためである。
 */
export function submissionStatus(
  targets: readonly SubmissionTarget[],
  days: readonly DayRecord[],
  unset: readonly UnsetMember[],
  weekday: Weekday,
  exceptions: readonly SubmissionException[] = [],
): SubmissionSummary {
  const byMember = new Map(days.map((day) => [day.memberId, day]))
  const exceptionByMember = new Map(
    exceptions.map((exception) => [exception.memberId, exception]),
  )

  const rows: SubmissionRow[] = targets.map((target) => {
    const exception = exceptionByMember.get(target.memberId)
    const base = {
      memberId: target.memberId,
      displayName: target.displayName,
      // 例外のメモがあれば、そちらを出す（なぜその日だけ扱いが違うのかが分かる）
      note: exception?.note ?? target.note,
    }

    // 対象外 ⓪ この日は管理者が対象から外した（曜日の設定より強い）
    if (exception !== undefined && !exception.isRequired) {
      return { ...base, state: 'excluded' as const }
    }

    // 以下の判定は、例外で「この日は対象」と決められていればすべて飛ばす
    if (exception === undefined) {
      // 対象外 ① 設定で対象から外されている
      if (!target.isRequired) {
        return { ...base, state: 'excluded' as const }
      }

      // 対象外 ② 出勤予定で決める人で、この日の予定が入っていない
      //   予定が無い日を未提出にすると、運用を始めた月が真っ赤になって
      //   誰も見なくなる。予定が無い日は休みとみなす。
      if (target.usesSchedule) {
        return { ...base, state: 'excluded' as const }
      }

      // 対象外 ③ その曜日は提出しない人（平日のみ など）
      if (!target.weekdays.includes(weekday)) {
        return { ...base, state: 'excluded' as const }
      }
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
