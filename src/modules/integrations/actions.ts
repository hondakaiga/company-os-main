'use server'

/**
 * 外部連携の設定変更（Server Action）。
 *
 * 【owner のみ】
 *   integrations は保存先そのものを変える設定なので、
 *   RLS でも owner 限定にしてある（migration 003）。ここでも先に弾く。
 */

import { revalidatePath } from 'next/cache'

import { checkFolderAccess } from '@/lib/google/drive'
import { checkSpreadsheetAccess } from '@/lib/google/sheets'
import { hasGoogleCredentials } from '@/lib/google/credentials'
import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { checkbox, text } from '@/modules/shared/form-data'
import { syncExpensesToSheet } from '@/modules/sheets/export'

import { extractDriveFolderId, extractSpreadsheetId } from './domain/integration'
import { getIntegrations, saveIntegration } from './repository'

const PATH = '/settings/integrations'

export async function updateGoogleDrive(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const isEnabled = checkbox(formData, 'is_enabled')
  const rawFolder = text(formData, 'root_folder_id')

  const folderId = rawFolder === null ? null : extractDriveFolderId(rawFolder)

  if (rawFolder !== null && folderId === null) {
    return failure('フォルダ ID を読み取れませんでした。', {
      root_folder_id: 'フォルダの URL、または ID をそのまま貼り付けてください。',
    })
  }

  if (isEnabled && folderId === null) {
    return failure('ON にするには保存先フォルダの指定が必要です。', {
      root_folder_id: '共有ドライブのフォルダ URL を貼り付けてください。',
    })
  }

  if (isEnabled && !hasGoogleCredentials()) {
    return failure(
      'サービスアカウントの鍵（GOOGLE_SERVICE_ACCOUNT_JSON）が設定されていないため ON にできません。'
        + ' Vercel の環境変数に設定してから、もう一度お試しください。',
    )
  }

  // ON にするときは実際に書き込めるかを確かめる。
  // 「保存したつもりで領収書が Drive に入っていない」状態を作らないため。
  if (isEnabled && folderId !== null) {
    const access = await checkFolderAccess(folderId)
    if (!access.ok) {
      return failure(access.message ?? 'フォルダを確認できませんでした。')
    }
  }

  await saveIntegration({
    organizationId: context.organizationId,
    provider: 'google_drive',
    isEnabled,
    config: { root_folder_id: folderId },
    updatedBy: context.userId,
  })

  await recordAudit(context, {
    action: 'integration.updated',
    targetType: 'integration',
    targetId: 'google_drive',
    after: { isEnabled, rootFolderId: folderId },
  })

  revalidatePath(PATH)

  return success(
    isEnabled
      ? '新しく保存するファイルは Google Drive に入ります。すでに保存済みのファイルは移動しません。'
      : 'Google Drive 連携を OFF にしました。新しいファイルは Supabase Storage に保存されます。'
        + ' Drive に保存済みのファイルはそのまま閲覧できます。',
  )
}

export async function updateGoogleSheets(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const isEnabled = checkbox(formData, 'is_enabled')
  const rawSheet = text(formData, 'spreadsheet_id')
  const sheetName = text(formData, 'sheet_name') ?? '経費'

  const spreadsheetId = rawSheet === null ? null : extractSpreadsheetId(rawSheet)

  if (rawSheet !== null && spreadsheetId === null) {
    return failure('スプレッドシートの ID を読み取れませんでした。', {
      spreadsheet_id: 'スプレッドシートの URL をそのまま貼り付けてください。',
    })
  }

  if (isEnabled && spreadsheetId === null) {
    return failure('ON にするには書き出し先の指定が必要です。', {
      spreadsheet_id: 'スプレッドシートの URL を貼り付けてください。',
    })
  }

  if (isEnabled && !hasGoogleCredentials()) {
    return failure(
      'サービスアカウントの鍵（GOOGLE_SERVICE_ACCOUNT_JSON）が設定されていないため ON にできません。',
    )
  }

  if (isEnabled && spreadsheetId !== null) {
    const access = await checkSpreadsheetAccess(spreadsheetId)
    if (!access.ok) {
      return failure(access.message ?? 'スプレッドシートを確認できませんでした。')
    }
  }

  await saveIntegration({
    organizationId: context.organizationId,
    provider: 'google_sheets',
    isEnabled,
    config: { spreadsheet_id: spreadsheetId, sheet_name: sheetName },
    updatedBy: context.userId,
  })

  await recordAudit(context, {
    action: 'integration.updated',
    targetType: 'integration',
    targetId: 'google_sheets',
    after: { isEnabled, spreadsheetId, sheetName },
  })

  revalidatePath(PATH)

  return success(
    isEnabled
      ? `設定を保存しました。「${sheetName}」シートに書き出せます。`
      : 'スプレッドシート連携を OFF にしました。書き出しは行われません。',
  )
}

/**
 * 手動で書き出す。
 *
 * 自動同期にしていないのは、書き込みが上書きだから。
 * 経理担当者がシートを見ている最中に勝手に消えると混乱する。
 */
export async function syncSheetNow(
  _previous: ActionResult,
  _formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const result = await syncExpensesToSheet(context.organizationId)

  if (result.status === 'skipped') return failure(result.message)
  if (result.status === 'failed') return failure(`書き出しに失敗しました: ${result.message}`)

  await recordAudit(context, {
    action: 'integration.synced',
    targetType: 'integration',
    targetId: 'google_sheets',
    after: { rows: result.rows },
  })

  revalidatePath(PATH)

  return success(
    `${result.rows} 件を書き出しました。`
      + ' スプレッドシート側の編集はこの書き出しで上書きされています。',
  )
}

/** 設定を変えずに、いまの設定で本当に届くかを確かめる。 */
export async function testConnections(
  _previous: ActionResult,
  _formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  if (!hasGoogleCredentials()) {
    return failure('サービスアカウントの鍵（GOOGLE_SERVICE_ACCOUNT_JSON）が設定されていません。')
  }

  const integrations = await getIntegrations(context.organizationId)
  const lines: string[] = []

  const folderId = integrations.google_drive.config.root_folder_id
  if (integrations.google_drive.isEnabled && folderId !== null) {
    const access = await checkFolderAccess(folderId)
    lines.push(
      access.ok
        ? `Drive: OK（フォルダ「${access.name ?? folderId}」に書き込めます）`
        : `Drive: NG（${access.message ?? '不明'}）`,
    )
  } else {
    lines.push('Drive: OFF')
  }

  const spreadsheetId = integrations.google_sheets.config.spreadsheet_id
  if (integrations.google_sheets.isEnabled && spreadsheetId !== null) {
    const access = await checkSpreadsheetAccess(spreadsheetId)
    lines.push(
      access.ok
        ? `スプレッドシート: OK（「${access.title ?? spreadsheetId}」）`
        : `スプレッドシート: NG（${access.message ?? '不明'}）`,
    )
  } else {
    lines.push('スプレッドシート: OFF')
  }

  const failed = lines.some((line) => line.includes('NG'))

  return failed ? failure(lines.join(' / ')) : success(lines.join(' / '))
}
