/**
 * 実績の「社員別」の表の並べ方（2026-11-03 利用者の指示
 * 「実績一覧で全体を個別表示しているが生産性の高順とあいうえお順など切り替えれるようにする」）。
 *
 * 並べ方は 4 つ。既定は今までどおり生産性の高い順。
 *   - productivity: 生産性の高い順（生産性が出ない人は最後）
 *   - kana:         あいうえお順（よみがな。無ければ表示名で並べる）
 *   - cases:        案件数の多い順
 *   - worked:       稼働日数の多い順
 * 同じ値の人は、あいうえお順で並べる（表示のたびに順番が入れ替わらないように）。
 *
 * 純粋関数。数字（生産性・案件数）は呼ぶ側が計算して渡す（数え方は事業ごとに違うため）。
 */

export const MEMBER_SORTS = ['productivity', 'kana', 'cases', 'worked'] as const
export type MemberSort = (typeof MEMBER_SORTS)[number]

export const DEFAULT_MEMBER_SORT: MemberSort = 'productivity'

export const MEMBER_SORT_LABELS: Record<MemberSort, string> = {
  productivity: '生産性の高い順',
  kana: 'あいうえお順',
  cases: '案件数の多い順',
  worked: '稼働日数の多い順',
}

/** URL の ?sort= を読む。知らない値・無いときは既定（生産性の高い順）。 */
export function parseMemberSort(value: string | undefined | null): MemberSort {
  return (MEMBER_SORTS as readonly string[]).includes(value ?? '')
    ? (value as MemberSort)
    : DEFAULT_MEMBER_SORT
}

export interface MemberSortKey {
  /** よみがな。無ければ表示名（それも無ければメールアドレス）を渡す */
  reading: string
  productivity: number | null
  cases: number
  workedDays: number
}

// ひらがな・カタカナ・漢字を日本語の辞書順で比べる（カタカナとひらがなは同じ扱い）
const COLLATOR = new Intl.Collator('ja', { sensitivity: 'base', numeric: true })

/** reading の前後の空白は無視する。空の人は最後に回す。 */
function compareReading(a: string, b: string): number {
  const left = a.trim()
  const right = b.trim()
  if (left === '' && right === '') return 0
  if (left === '') return 1
  if (right === '') return -1
  return COLLATOR.compare(left, right)
}

/** 並べ替えた新しい配列を返す（元の配列は変えない）。 */
export function sortMembers<T>(rows: readonly T[], sort: MemberSort, keyOf: (row: T) => MemberSortKey): T[] {
  const keyed = rows.map((row) => ({ row, key: keyOf(row) }))
  const byNumber = (pick: (key: MemberSortKey) => number | null) => (
    a: { key: MemberSortKey },
    b: { key: MemberSortKey },
  ): number => {
    const left = pick(a.key)
    const right = pick(b.key)
    if (left === right) return compareReading(a.key.reading, b.key.reading)
    if (left === null) return 1
    if (right === null) return -1
    return right - left
  }
  const compare =
    sort === 'kana'
      ? (a: { key: MemberSortKey }, b: { key: MemberSortKey }) => compareReading(a.key.reading, b.key.reading)
      : sort === 'cases'
        ? byNumber((key) => key.cases)
        : sort === 'worked'
          ? byNumber((key) => key.workedDays)
          : byNumber((key) => key.productivity)
  return keyed.sort(compare).map((item) => item.row)
}
