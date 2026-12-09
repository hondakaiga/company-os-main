/**
 * シフト表とスプレッドシートの連携（051・ADR 0038）。純粋関数だけ。
 *
 * 【利用者の指示 2026-12-04】
 *   各社がスプレッドシートで管理しているシフト表を、Rakumy から直接読み取りたい。
 *   希望休を承認したら、そのシフト表にも休みを入れたい（案 A: Rakumy の画面だけで完結させる）。
 *
 * 【読み方は貼り付けの取り込み（049）と同じ】
 *   スプレッドシートから読んだ値は、貼り付けた表と同じ「行 × 列の文字」にそろえ、
 *   shift-import.ts の推測・覚えた指定（preset）をそのまま使う。読み方が 2 通りに分かれないようにするため。
 *
 * 【会社固有の値は持たない】
 *   シート名の決まり・希望休の記号は会社設定（performance_shift_sheet）で受け取る。
 */

import {
  detectLayout,
  markOf,
  matchMember,
  normalizeCell,
  shiftRows,
  type Grid,
  type ShiftImportPreset,
  type ShiftLayout,
  type ShiftMember,
} from './shift-import'

/** 会社ごとのシフト表のスプレッドシート（organization_settings.performance_shift_sheet）。 */
export interface ShiftSheetSource {
  spreadsheet_id: string
  /** シート名。{year}・{month}・{mm} を月に置き換える。null なら月の名前が付いたシートを探す */
  sheet_name: string | null
  /** 承認した希望休を書き込むときの記号 */
  leave_symbol: string
}

/** 1 つのシート名・記号の長さの上限（入力欄と DB の確かめにそろえる） */
export const MAX_SHEET_NAME = 100
export const MAX_LEAVE_SYMBOL = 10

/** Sheets API の values（行ごとに長さがばらばら・数値が混ざる）を、貼り付けと同じ表にそろえる。 */
export function gridFromValues(values: readonly (readonly unknown[])[]): Grid {
  const rows = values.map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))))
  while (rows.length > 0 && rows[rows.length - 1]!.every((value) => value.trim() === '')) rows.pop()
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0)
  return rows.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? ''))
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** シート名の決まりを、その月の名前にする（例: "{month}月" → "12月"、"{year}{mm}" → "202612"）。 */
export function sheetNameFor(pattern: string, year: number, month: number): string {
  return pattern
    .replaceAll('{year}', String(year))
    .replaceAll('{mm}', pad2(month))
    .replaceAll('{month}', String(month))
}

/**
 * その月に読むシートを選ぶ。選べなければ null。
 *   1. シート名の決まりがあれば、その名前のシート（全角半角・空白の違いは見ない）
 *   2. 決まりが無ければ、年と月が入った名前のシート → 月だけが入った名前のシート（どちらも 1 枚に決まるときだけ）
 *   3. シートが 1 枚しかなければ、それ（月ごとに書き換えて使う表）
 */
export function pickSheetTitle(
  titles: readonly string[],
  year: number,
  month: number,
  pattern: string | null,
): string | null {
  const normalize = (value: string) => normalizeCell(value).replace(/\s+/g, '')
  if (pattern !== null && pattern.trim() !== '') {
    const wanted = normalize(sheetNameFor(pattern, year, month))
    return titles.find((title) => normalize(title) === wanted) ?? null
  }

  const mm = pad2(month)
  const withYear = new RegExp(
    String.raw`(^|\D)${year}\s*(年|[/\-._])?\s*(${mm}|${month})(月|$|\D)`,
  )
  const yearMatches = titles.filter((title) => withYear.test(normalize(title)))
  if (yearMatches.length === 1) return yearMatches[0]!
  if (yearMatches.length > 1) return null

  const monthOnly = new RegExp(String.raw`(^|[^\d])(${month}|${mm})月`)
  const monthMatches = titles.filter((title) => monthOnly.test(normalize(title)) && !/\d{4}/.test(normalize(title)))
  if (monthMatches.length === 1) return monthMatches[0]!
  if (monthMatches.length > 1) return null

  return titles.length === 1 ? titles[0]! : null
}

/** 0 始まりの列番号を A・B…・AA の列名にする。 */
export function columnLetter(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const r = (n - 1) % 26
    out = String.fromCharCode(65 + r) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/** シートの 1 マスの A1 記法（シート名は必ずクォートする）。row・col は 0 始まり。 */
export function cellA1(sheetName: string, row: number, col: number): string {
  return `'${sheetName.replace(/'/g, "''")}'!${columnLetter(col)}${row + 1}`
}

export type LocateFailure = 'layout_not_found' | 'member_not_found' | 'member_ambiguous' | 'day_not_found'

export type LocateResult =
  | { ok: true; row: number; col: number; value: string; sheetName: string; layout: ShiftLayout }
  | { ok: false; reason: LocateFailure }

/**
 * シフト表の中で、その人のその日のマスを探す。row・col は元の表（シート）の位置（0 始まり）。
 *   名前の当て方は取り込みと同じ（覚えた指定 → 表示名・よみがな・社員番号 → 苗字だけで 1 人）。
 */
export function locateLeaveCell(input: {
  grid: Grid
  year: number
  month: number
  day: number
  memberId: string
  members: readonly ShiftMember[]
  preset: ShiftImportPreset
}): LocateResult {
  const layout = detectLayout(input.grid, input.year, input.month, input.members, input.preset)
  if (layout === null) return { ok: false, reason: 'layout_not_found' }

  const rows = shiftRows(input.grid, layout).filter(
    (row) => matchMember(row.sheetName, input.members, input.preset.names) === input.memberId,
  )
  if (rows.length === 0) return { ok: false, reason: 'member_not_found' }
  if (rows.length > 1) return { ok: false, reason: 'member_ambiguous' }

  const dayCell = layout.days.find((cell) => cell.day === input.day)
  if (dayCell === undefined) return { ok: false, reason: 'day_not_found' }

  const row = rows[0]!
  // 向きに合わせた表の (行, 位置) を、元の表の (行, 列) に戻す
  const position =
    layout.orientation === 'people_rows'
      ? { row: row.line, col: dayCell.index }
      : { row: dayCell.index, col: row.line }
  const value = input.grid[position.row]?.[position.col] ?? ''
  return { ok: true, ...position, value, sheetName: row.sheetName, layout }
}

export type LeaveWriteDecision = 'write' | 'already_off' | 'conflict'

/**
 * その日のマスに希望休を書くか。
 *   空欄・休みの記号 → すでに休み（希望休の記号と違っても書き換えない）。ただし空欄は記号を入れる
 *   出勤の記号 → 上書きしない（force のときだけ書く）
 * 記号の出勤／休みは取り込みと同じ決め方（覚えた指定 → 推測）。
 */
export function decideLeaveWrite(
  currentValue: string,
  symbols: Readonly<Record<string, 'work' | 'off'>>,
  force: boolean,
): LeaveWriteDecision {
  const value = normalizeCell(currentValue)
  if (value === '') return 'write'
  if (markOf(value, symbols) === 'off') return 'already_off'
  return force ? 'write' : 'conflict'
}

/** 失敗の理由を、画面と記録に出す文に直す。 */
export function locateFailureMessage(reason: LocateFailure | 'sheet_not_found', detail: { year: number; month: number }): string {
  switch (reason) {
    case 'sheet_not_found':
      return `${detail.year}年${detail.month}月のシートが見つかりません（シート名の決まりを確かめてください）。`
    case 'layout_not_found':
      return `シートに ${detail.year}年${detail.month}月の日付の見出しが見つかりません。`
    case 'member_not_found':
      return 'シートにこの人の名前が見つかりません（一度シフト表を取り込み、名前の当て方を覚えさせてください）。'
    case 'member_ambiguous':
      return 'シートにこの人に当たる行が 2 つ以上あります。'
    case 'day_not_found':
      return 'シートにこの日の列（または行）がありません。'
  }
}
