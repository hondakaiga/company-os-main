'use server'

/**
 * シフト表とスプレッドシートの連携（051・ADR 0038）。
 *
 *   - 会社ごとのシフト表のスプレッドシートを登録する・やめる（「シフトを取り込む」の人）
 *   - 取り込みの画面で、スプレッドシートから直接読む（貼り付けの代わり。そのあとの確認と取り込みは 051 と同じ）
 *   - 承認した希望休を、スプレッドシートのその人・その日のマスに書く（「希望休に対応する」の人）
 */

import { revalidatePath } from 'next/cache'

import { checkSpreadsheetAccess } from '@/lib/google/sheets'
import { hasGoogleCredentials } from '@/lib/google/credentials'
import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { extractSpreadsheetId } from '@/modules/integrations/domain/integration'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { text } from '@/modules/shared/form-data'

import type { Grid } from './domain/shift-import'
import { MAX_LEAVE_SYMBOL, MAX_SHEET_NAME } from './domain/shift-sheet'
import { syncLeaveToSheet } from './leave-sheet-sync'
import { saveShiftSheetSource } from './repository'
import { loadShiftSheet } from './shift-sheet'

// -----------------------------------------------------------------------------
// スプレッドシートの登録
// -----------------------------------------------------------------------------

export async function saveShiftSheetSourceAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.performance_enabled) return failure('実績管理は使えない設定です（会社設定）。')
  requireCapability(context, 'performance.shift')

  if (text(formData, 'intent') === 'disconnect') {
    const result = await saveShiftSheetSource({ organizationId: context.organizationId, source: null })
    if (!result.ok) return failure('連携をやめられませんでした。権限を確かめてください。')
    await recordAudit(context, {
      action: 'performance_shift_sheet.updated',
      targetType: 'organization',
      targetId: context.organizationId,
      after: { spreadsheet_id: null },
    })
    revalidatePath('/performance/schedule/import')
    return success('スプレッドシートとの連携をやめました。スプレッドシートの共有は、必要なら会社側で外してください。')
  }

  const spreadsheetId = extractSpreadsheetId(text(formData, 'sheet_url') ?? '')
  if (spreadsheetId === null) {
    return failure('スプレッドシートの URL を読み取れませんでした。', { sheet_url: 'URL をそのまま貼ってください' })
  }
  const sheetName = text(formData, 'sheet_name')
  if (sheetName !== null && sheetName.length > MAX_SHEET_NAME) {
    return failure(`シート名は ${MAX_SHEET_NAME} 文字までにしてください。`, { sheet_name: `${MAX_SHEET_NAME} 文字まで` })
  }
  const leaveSymbol = text(formData, 'leave_symbol') ?? '休'
  if (leaveSymbol.length > MAX_LEAVE_SYMBOL) {
    return failure(`希望休の記号は ${MAX_LEAVE_SYMBOL} 文字までにしてください。`, { leave_symbol: `${MAX_LEAVE_SYMBOL} 文字まで` })
  }
  if (!hasGoogleCredentials()) {
    return failure('Google のサービスアカウントの鍵が設定されていないため、スプレッドシートを開けません（導入担当者に連絡してください）。')
  }

  // 保存する前に、開けるか（共有されているか）を確かめる
  const access = await checkSpreadsheetAccess(spreadsheetId)
  if (!access.ok) return failure(access.message ?? 'スプレッドシートを開けませんでした。')

  const source = { spreadsheet_id: spreadsheetId, sheet_name: sheetName, leave_symbol: leaveSymbol }
  const result = await saveShiftSheetSource({ organizationId: context.organizationId, source })
  if (!result.ok) return failure('スプレッドシートを保存できませんでした。権限を確かめてください。')

  await recordAudit(context, {
    action: 'performance_shift_sheet.updated',
    targetType: 'organization',
    targetId: context.organizationId,
    after: source,
  })
  revalidatePath('/performance/schedule/import')
  revalidatePath('/performance/leave')
  return success(`「${access.title ?? 'スプレッドシート'}」とつなぎました。`)
}

// -----------------------------------------------------------------------------
// スプレッドシートから読む（取り込みの画面のボタン）
// -----------------------------------------------------------------------------

export type SheetLoadResult =
  | { ok: true; grid: Grid; sheetTitle: string }
  | { ok: false; message: string }

export async function loadShiftSheetAction(year: number, month: number): Promise<SheetLoadResult> {
  const context = await requireMember()
  if (!context.settings.performance_enabled) return { ok: false, message: '実績管理は使えない設定です（会社設定）。' }
  requireCapability(context, 'performance.shift')
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < 2000 || year > 2999) {
    return { ok: false, message: '対象の月が正しくありません。画面を開き直してください。' }
  }
  const source = context.settings.performance_shift_sheet
  if (source === null) return { ok: false, message: 'シフト表のスプレッドシートが登録されていません。' }

  return loadShiftSheet(source, year, month)
}

// -----------------------------------------------------------------------------
// 承認した希望休をスプレッドシートに書く
// -----------------------------------------------------------------------------

export async function writeLeaveToSheetAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'performance.leave')
  if (context.settings.performance_shift_sheet === null) {
    return failure('シフト表のスプレッドシートが登録されていません（実績 → カレンダー →「シフト表の取り込み」で登録します）。')
  }

  const requestId = text(formData, 'request_id')
  if (requestId === null) return failure('対象の希望休が指定されていません。')
  const force = text(formData, 'force') === '1'

  const outcome = await syncLeaveToSheet(context, requestId, force)
  revalidatePath('/performance/leave')
  if (outcome === null) return failure('承認済みの希望休が見つかりません。画面を開き直してください。')
  return outcome.status === 'written' ? success(outcome.note) : failure(outcome.note)
}
