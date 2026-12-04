/**
 * シフト表のスプレッドシートを読む・承認した希望休を書く（051・ADR 0038）。
 *
 * 読み方・書く場所の判断は domain/shift-sheet.ts（純粋関数）。ここは Google とのやり取りだけをまとめる。
 * スプレッドシートは会社が Rakumy のサービスアカウントに編集者として共有したもの。
 * 連携が使えなくても業務は続く（要件 8-4）ので、失敗は例外にせず結果の文で返す。
 */

import 'server-only'

import { hasGoogleCredentials } from '@/lib/google/credentials'
import { listSheetTitles, readSheetValues, writeCell } from '@/lib/google/sheets'

import type { Grid, ShiftImportPreset, ShiftMember } from './domain/shift-import'
import {
  cellA1,
  decideLeaveWrite,
  gridFromValues,
  locateFailureMessage,
  locateLeaveCell,
  pickSheetTitle,
  type ShiftSheetSource,
} from './domain/shift-sheet'

function messageOf(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : '不明なエラー'
  if (text.includes('(403)') || text.includes('(404)')) {
    return 'スプレッドシートを開けません。URL が正しいか、サービスアカウントに編集者として共有したかを確かめてください。'
  }
  return text.slice(0, 200)
}

export type SheetLoad =
  | { ok: true; grid: Grid; sheetTitle: string }
  | { ok: false; message: string }

/** その月のシートを選んで、表（行 × 列の文字）として読む。 */
export async function loadShiftSheet(source: ShiftSheetSource, year: number, month: number): Promise<SheetLoad> {
  if (!hasGoogleCredentials()) {
    return { ok: false, message: 'Google のサービスアカウントの鍵が設定されていません（管理者に連絡してください）。' }
  }
  try {
    const { sheets } = await listSheetTitles(source.spreadsheet_id)
    const title = pickSheetTitle(sheets, year, month, source.sheet_name)
    if (title === null) {
      return { ok: false, message: locateFailureMessage('sheet_not_found', { year, month }) }
    }
    const grid = gridFromValues(await readSheetValues(source.spreadsheet_id, title))
    return { ok: true, grid, sheetTitle: title }
  } catch (cause) {
    return { ok: false, message: messageOf(cause) }
  }
}

export interface LeaveSheetOutcome {
  status: 'written' | 'conflict' | 'failed'
  /** 画面と記録に出す文 */
  note: string
}

/**
 * 承認した希望休を、シフト表のその人・その日のマスに書く。
 *   空欄 → 希望休の記号を書く／休みの記号 → そのまま（書いたのと同じ扱い）／出勤の記号 → force のときだけ書く
 */
export async function writeLeaveToSheet(input: {
  source: ShiftSheetSource
  preset: ShiftImportPreset
  members: readonly ShiftMember[]
  memberId: string
  leaveDate: string
  force: boolean
}): Promise<LeaveSheetOutcome> {
  const year = Number(input.leaveDate.slice(0, 4))
  const month = Number(input.leaveDate.slice(5, 7))
  const day = Number(input.leaveDate.slice(8, 10))

  const loaded = await loadShiftSheet(input.source, year, month)
  if (!loaded.ok) return { status: 'failed', note: loaded.message }

  const found = locateLeaveCell({
    grid: loaded.grid,
    year,
    month,
    day,
    memberId: input.memberId,
    members: input.members,
    preset: input.preset,
  })
  if (!found.ok) return { status: 'failed', note: locateFailureMessage(found.reason, { year, month }) }

  const decision = decideLeaveWrite(found.value, input.preset.symbols, input.force)
  const where = `「${loaded.sheetTitle}」の ${cellA1(loaded.sheetTitle, found.row, found.col).split('!')[1]}`
  if (decision === 'already_off') {
    return { status: 'written', note: `${where} はもともと休み（${found.value}）でした。` }
  }
  if (decision === 'conflict') {
    return { status: 'conflict', note: `${where} に「${found.value}」（出勤）が入っているため、書き換えていません。` }
  }

  try {
    await writeCell(input.source.spreadsheet_id, cellA1(loaded.sheetTitle, found.row, found.col), input.source.leave_symbol)
  } catch (cause) {
    return { status: 'failed', note: messageOf(cause) }
  }
  const before = found.value.trim() === '' ? '' : `（もとは「${found.value}」）`
  return { status: 'written', note: `${where} に「${input.source.leave_symbol}」を書き込みました${before}。` }
}
