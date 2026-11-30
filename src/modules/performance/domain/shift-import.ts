/**
 * シフト表の取り込み（049・ADR 0035）。純粋関数だけ。
 *
 * 【利用者の指示 2026-11-28〜30】
 *   スプレッドシートで管理しているシフトを、手動でよいのでカレンダー（出勤予定）に反映したい。
 *   会社によって表の形や項目名が違う。現場は入れない（出勤か休みかだけ）。空欄の日は休み。
 *
 * 【考え方】
 *   1 社の表に合わせて作ると、ほかの会社では読めない。そこで、表の読み方を 3 つに分けて、
 *   アプリが推測し、違うところだけ人が直す形にする。直した指定は会社ごとに覚える（preset）。
 *     ① 表の向き … 人が縦に並ぶ（1 行 = 1 人、日付が横）か、横に並ぶ（1 列 = 1 人、日付が縦）か
 *     ② 記号     … セルの中身ごとに「出勤」か「休み」か（○・9-18・早 は出勤、休・公 は休み など）
 *     ③ 名前     … 表の名前を、アプリの誰に当てるか（当てない名前は取り込まない）
 *   画面がこの関数で「人ごとの出勤日」に直し、それだけを DB（app.import_shift_schedules）に送る。
 *
 * 【会社固有の値は持たない】
 *   記号の推測に使う語（休・公・有…）は、日本の勤務表で広く使われる表記に限る。
 *   会社ごとの記号は preset（organization_settings.performance_shift_import_preset）で上書きする。
 */

/** 貼り付けた表（行 × 列の文字）。 */
export type Grid = string[][]

export type ShiftOrientation = 'people_rows' | 'people_cols'
export type ShiftMark = 'work' | 'off'

/** 会社ごとに覚える読み方の指定。 */
export interface ShiftImportPreset {
  orientation: ShiftOrientation | null
  /** セルの中身（正規化したもの）→ 出勤／休み */
  symbols: Record<string, ShiftMark>
  /** 表の名前（正規化したもの）→ メンバーの ID、または 'skip'（取り込まない） */
  names: Record<string, string>
}

export const EMPTY_PRESET: ShiftImportPreset = { orientation: null, symbols: {}, names: {} }

/** 名前の照合に使うメンバー。 */
export interface ShiftMember {
  id: string
  displayName: string | null
  displayNameKana: string | null
  employeeCode: string | null
}

/** 表の 1 本の線（向きに合わせた後の「行」）の中で、日付がどこにあるか。 */
export interface DayCell {
  /** 線の中の位置（0 始まり） */
  index: number
  day: number
}

export interface ShiftLayout {
  orientation: ShiftOrientation
  /** 日付が並んでいる線（向きに合わせた後の行番号。0 始まり） */
  headerIndex: number
  /** 名前が入っている位置（向きに合わせた後の列番号。0 始まり） */
  nameIndex: number
  days: DayCell[]
}

// -----------------------------------------------------------------------------
// 貼り付けの読み取り
// -----------------------------------------------------------------------------

/**
 * スプレッドシートからコピーした文字を表にする。
 *
 * Google スプレッドシート・Excel・Numbers からのコピーはタブ区切り。改行やタブを含むセルは
 * "…" で囲まれ、中の " は "" になる。タブが無ければカンマ区切り（CSV）として読む。
 * 末尾の空の行・空の列は落とし、すべての行を同じ長さにそろえる。
 */
export function parseClipboardTable(text: string): Grid {
  const source = text.replace(/\r\n?/g, '\n')
  const delimiter = source.includes('\t') ? '\t' : source.includes(',') ? ',' : '\t'

  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let atCellStart = true

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"' && atCellStart) {
      quoted = true
      atCellStart = false
      continue
    }
    if (ch === delimiter) {
      row.push(cell)
      cell = ''
      atCellStart = true
      continue
    }
    if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      atCellStart = true
      continue
    }
    cell += ch
    atCellStart = false
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }

  // 末尾の空の行を落とす
  while (rows.length > 0 && rows[rows.length - 1]!.every((value) => value.trim() === '')) rows.pop()
  // 末尾の空の列を落とす
  let width = 0
  for (const line of rows) {
    for (let c = line.length - 1; c >= 0; c--) {
      if (line[c]!.trim() !== '') {
        width = Math.max(width, c + 1)
        break
      }
    }
  }
  return rows.map((line) => Array.from({ length: width }, (_, c) => line[c] ?? ''))
}

/** 行と列を入れ替える。 */
export function transpose(grid: Grid): Grid {
  const width = grid.reduce((max, line) => Math.max(max, line.length), 0)
  return Array.from({ length: width }, (_, c) => grid.map((line) => line[c] ?? ''))
}

/** 向きに合わせた表（人が縦に並ぶ形にそろえる）。 */
export function orient(grid: Grid, orientation: ShiftOrientation): Grid {
  return orientation === 'people_rows' ? grid : transpose(grid)
}

/** セルの中身をそろえる（全角英数→半角、前後の空白を除き、間の空白を 1 つに）。 */
export function normalizeCell(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

// -----------------------------------------------------------------------------
// 日付の見出し
// -----------------------------------------------------------------------------

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

const WEEKDAY_SUFFIX = String.raw`(?:\s*[(（]?\s*[月火水木金土日祝](?:曜日?)?\s*[)）]?)?`

/**
 * 見出しのセルが、取り込む月の何日かを読む。読めない・ほかの月なら null。
 *
 * 読める例: 1 / 01 / 1日 / 1(月) / 1（月） / 12/1 / 12月1日 / 12/1(月) / 2026/12/1 / 2026-12-01 / 2026年12月1日
 */
export function dayOfHeader(cell: string, year: number, month: number): number | null {
  const value = normalizeCell(cell)
  if (value === '') return null
  const last = daysInMonth(year, month)
  const valid = (d: number) => (Number.isInteger(d) && d >= 1 && d <= last ? d : null)

  const full = new RegExp(String.raw`^(\d{4})\s*[/\-.年]\s*(\d{1,2})\s*[/\-.月]\s*(\d{1,2})\s*日?${WEEKDAY_SUFFIX}$`).exec(value)
  if (full !== null) {
    if (Number(full[1]) !== year || Number(full[2]) !== month) return null
    return valid(Number(full[3]))
  }
  const monthDay = new RegExp(String.raw`^(\d{1,2})\s*[/\-月]\s*(\d{1,2})\s*日?${WEEKDAY_SUFFIX}$`).exec(value)
  if (monthDay !== null) {
    if (Number(monthDay[1]) !== month) return null
    return valid(Number(monthDay[2]))
  }
  const dayOnly = new RegExp(String.raw`^(\d{1,2})\s*日?${WEEKDAY_SUFFIX}$`).exec(value)
  if (dayOnly !== null) return valid(Number(dayOnly[1]))
  return null
}

/**
 * 1 本の線から日付の位置を拾う。
 *   - 同じ日が 2 度出たら最初だけ（月末のあとに翌月の 1・2… が続く表）
 *   - 1 日より前に日付があれば捨てる（前月の 26〜31 から始まる表。日だけの表記では月が分からないため）
 */
export function daysInLine(line: readonly string[], year: number, month: number): DayCell[] {
  let seen = new Set<number>()
  let found: DayCell[] = []
  line.forEach((cell, index) => {
    const day = dayOfHeader(cell, year, month)
    if (day === null) return
    if (day === 1 && found.length > 0 && !seen.has(1)) {
      seen = new Set<number>()
      found = []
    }
    if (seen.has(day)) return
    seen.add(day)
    found.push({ index, day })
  })
  return found
}

// -----------------------------------------------------------------------------
// 名前の照合
// -----------------------------------------------------------------------------

/** カタカナをひらがなに。 */
function toHiragana(value: string): string {
  return value.replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
}

/** 名前をそろえる（空白を除き、敬称を落とし、カナはひらがなに）。照合と preset の鍵に使う。 */
export function normalizeName(value: string): string {
  return toHiragana(
    normalizeCell(value)
      .replace(/\s+/g, '')
      .replace(/(さん|様|さま|くん|君|ちゃん|氏)$/u, ''),
  )
}

/**
 * 表の名前を、アプリのメンバーに当てる。当たらなければ null。
 *   1. 覚えている指定（preset）
 *   2. 表示名・よみがな・社員番号がそのまま同じ人
 *   3. 苗字だけ・名前の頭だけで書かれていて、当てはまる人が 1 人だけ
 */
export function matchMember(
  sheetName: string,
  members: readonly ShiftMember[],
  remembered: Readonly<Record<string, string>> = {},
): string | null {
  const key = normalizeName(sheetName)
  if (key === '') return null
  const fromPreset = remembered[key]
  if (fromPreset !== undefined && (fromPreset === 'skip' || members.some((member) => member.id === fromPreset))) {
    return fromPreset
  }

  const names = members.map((member) => ({
    id: member.id,
    keys: [member.displayName, member.displayNameKana, member.employeeCode]
      .filter((value): value is string => value !== null && value.trim() !== '')
      .map(normalizeName),
  }))

  const exact = names.filter((member) => member.keys.includes(key))
  if (exact.length === 1) return exact[0]!.id
  if (exact.length > 1) return null

  // 苗字だけ・頭だけ（2 文字以上のときだけ。1 文字だと別人に当たりやすい）
  if ([...key].length < 2) return null
  const partial = names.filter((member) =>
    member.keys.some((name) => name.startsWith(key) || (key.startsWith(name) && [...name].length >= 2)),
  )
  return partial.length === 1 ? partial[0]!.id : null
}

// -----------------------------------------------------------------------------
// 記号
// -----------------------------------------------------------------------------

/** 休みとみなす表記（日本の勤務表で広く使うもの）。会社ごとの違いは preset で上書きする。 */
const OFF_PATTERN = /休|公|有給|有休|欠|振|代|特休|希|off|×|✕|✖|^x$|^[-‐−–—―ー－/／・]$/iu

/** セルの中身から、出勤か休みかを推測する。空欄は休み（利用者の回答 2026-11-30）。 */
export function guessMark(value: string): ShiftMark {
  const normalized = normalizeCell(value)
  if (normalized === '') return 'off'
  return OFF_PATTERN.test(normalized) ? 'off' : 'work'
}

/** 曜日だけが並んだ線か（日付の下の「月 火 水…」の行）。 */
function isWeekdayLine(cells: readonly string[]): boolean {
  const filled = cells.map(normalizeCell).filter((value) => value !== '')
  return filled.length > 0 && filled.every((value) => /^[(（]?[月火水木金土日祝](曜日?)?[)）]?$/u.test(value))
}

// -----------------------------------------------------------------------------
// 表の形の推測
// -----------------------------------------------------------------------------

interface Candidate {
  layout: ShiftLayout
  score: number
}

function bestInOrientation(
  grid: Grid,
  orientation: ShiftOrientation,
  year: number,
  month: number,
  members: readonly ShiftMember[],
  remembered: Readonly<Record<string, string>>,
): Candidate | null {
  const lines = orient(grid, orientation)
  let header: { index: number; days: DayCell[] } | null = null
  lines.forEach((line, index) => {
    const days = daysInLine(line, year, month)
    if (header === null || days.length > header.days.length) header = { index, days }
  })
  const found = header as { index: number; days: DayCell[] } | null
  if (found === null || found.days.length < Math.min(5, daysInMonth(year, month))) return null

  const dayPositions = new Set(found.days.map((cell) => cell.index))
  const width = lines.reduce((max, line) => Math.max(max, line.length), 0)
  let bestName = -1
  let bestMatches = -1
  let bestFilled = -1
  for (let c = 0; c < width; c++) {
    if (dayPositions.has(c)) continue
    let matches = 0
    let filled = 0
    for (let r = found.index + 1; r < lines.length; r++) {
      const value = lines[r]![c] ?? ''
      if (normalizeCell(value) === '' || /^\d+$/.test(normalizeCell(value))) continue
      filled++
      if (matchMember(value, members, remembered) !== null) matches++
    }
    if (matches > bestMatches || (matches === bestMatches && filled > bestFilled)) {
      bestName = c
      bestMatches = matches
      bestFilled = filled
    }
  }
  if (bestName < 0) return null

  return {
    layout: { orientation, headerIndex: found.index, nameIndex: bestName, days: found.days },
    // 日付の数を主に、名前が当たった数で決着を付ける
    score: found.days.length * 1000 + Math.max(bestMatches, 0),
  }
}

/**
 * 表の形を推測する。日付が 5 つ以上並んだ線が見つからなければ null（読めない表）。
 * 覚えている向き（preset）があれば、それで読めるかぎり優先する。
 */
export function detectLayout(
  grid: Grid,
  year: number,
  month: number,
  members: readonly ShiftMember[],
  preset: ShiftImportPreset = EMPTY_PRESET,
): ShiftLayout | null {
  const rows = bestInOrientation(grid, 'people_rows', year, month, members, preset.names)
  const cols = bestInOrientation(grid, 'people_cols', year, month, members, preset.names)
  if (preset.orientation === 'people_rows' && rows !== null) return rows.layout
  if (preset.orientation === 'people_cols' && cols !== null) return cols.layout
  if (rows === null) return cols?.layout ?? null
  if (cols === null) return rows.layout
  return cols.score > rows.score ? cols.layout : rows.layout
}

/** 向き・見出しの線・名前の位置を人が直したときに、日付の位置を読み直す。 */
export function layoutFor(
  grid: Grid,
  orientation: ShiftOrientation,
  headerIndex: number,
  nameIndex: number,
  year: number,
  month: number,
): ShiftLayout {
  const lines = orient(grid, orientation)
  const days = daysInLine(lines[headerIndex] ?? [], year, month).filter((cell) => cell.index !== nameIndex)
  return { orientation, headerIndex, nameIndex, days }
}

// -----------------------------------------------------------------------------
// 取り込む内容の組み立て
// -----------------------------------------------------------------------------

/** 表の 1 人分。 */
export interface ShiftRow {
  /** 向きに合わせた後の行番号 */
  line: number
  sheetName: string
  /** 正規化した名前（preset の鍵） */
  nameKey: string
  /** 日 → セルの中身（正規化済み） */
  cells: Map<number, string>
}

/** 表から人の行を拾う（見出しより下、名前が空でない、曜日だけの行は除く）。 */
export function shiftRows(grid: Grid, layout: ShiftLayout): ShiftRow[] {
  const lines = orient(grid, layout.orientation)
  const rows: ShiftRow[] = []
  for (let r = layout.headerIndex + 1; r < lines.length; r++) {
    const line = lines[r]!
    const sheetName = normalizeCell(line[layout.nameIndex] ?? '')
    if (sheetName === '') continue
    const dayCells = layout.days.map((cell) => line[cell.index] ?? '')
    if (isWeekdayLine(dayCells)) continue
    const cells = new Map<number, string>()
    layout.days.forEach((cell, i) => cells.set(cell.day, normalizeCell(dayCells[i]!)))
    rows.push({ line: r, sheetName, nameKey: normalizeName(sheetName), cells })
  }
  return rows
}

/** 記号の一覧（取り込む人の行だけから。空欄も含む）。多い順。 */
export function collectSymbols(rows: readonly ShiftRow[]): Array<{ value: string; count: number }> {
  const counts = new Map<string, number>()
  for (const row of rows) {
    for (const value of row.cells.values()) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'ja'))
}

/** 記号を出勤／休みに決める（人の指定 → 推測）。空欄はいつも休み。 */
export function markOf(value: string, symbols: Readonly<Record<string, ShiftMark>>): ShiftMark {
  if (value === '') return 'off'
  return symbols[value] ?? guessMark(value)
}

export function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export interface ShiftPlanEntry {
  memberId: string
  sheetName: string
  dates: string[]
}

export interface ShiftPlan {
  entries: ShiftPlanEntry[]
  /** 同じメンバーに 2 行以上が当たっている（どちらかを「取り込まない」にするまで取り込めない） */
  duplicates: Array<{ memberId: string; sheetNames: string[] }>
  /** 表の日付が足りない（見出しにない日は休みになる） */
  missingDays: number[]
}

/**
 * 人ごとの出勤日を組み立てる。
 * names は「表の名前（正規化）→ メンバーの ID か 'skip'」。当たらない名前（null）は取り込まない。
 */
export function buildShiftPlan(
  rows: readonly ShiftRow[],
  names: ReadonlyMap<string, string | null>,
  symbols: Readonly<Record<string, ShiftMark>>,
  year: number,
  month: number,
  headerDays: readonly DayCell[],
): ShiftPlan {
  const byMember = new Map<string, ShiftPlanEntry[]>()
  for (const row of rows) {
    const memberId = names.get(row.nameKey) ?? null
    if (memberId === null || memberId === 'skip') continue
    const dates = [...row.cells.entries()]
      .filter(([, value]) => markOf(value, symbols) === 'work')
      .map(([day]) => day)
      .sort((a, b) => a - b)
      .map((day) => isoDate(year, month, day))
    const list = byMember.get(memberId) ?? []
    list.push({ memberId, sheetName: row.sheetName, dates })
    byMember.set(memberId, list)
  }

  const entries: ShiftPlanEntry[] = []
  const duplicates: ShiftPlan['duplicates'] = []
  for (const [memberId, list] of byMember) {
    if (list.length > 1) duplicates.push({ memberId, sheetNames: list.map((item) => item.sheetName) })
    else entries.push(list[0]!)
  }

  const present = new Set(headerDays.map((cell) => cell.day))
  const missingDays: number[] = []
  for (let d = 1; d <= daysInMonth(year, month); d++) if (!present.has(d)) missingDays.push(d)

  return { entries, duplicates, missingDays }
}
