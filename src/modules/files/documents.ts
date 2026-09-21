/**
 * システムが作る書類（請求書 PDF）と、メールで受け取った書類の保存・読み出し。
 *
 * 【uploadFile との違い】
 *   uploadFile は「人が撮影・選択したファイル」を検査してから保存する。
 *   こちらは、システムが生成した PDF や、Webhook で受け取った添付ファイルを
 *   決まったフォルダ・ファイル名で保存する。スキャナ保存の要件は適用しない
 *   （電子的に作成・受領した書類であるため）。
 */

import 'server-only'

import { createHash } from 'node:crypto'

import { createGoogleDriveProvider } from './google-drive'
import { getFile, insertFile, toLocation } from './repository'
import { createSupabaseStorageProvider } from './supabase-storage'
import { resolveStorageProvider } from './upload'

export interface StoreDocumentInput {
  organizationId: string
  /** 保存した利用者。Webhook・Cron では null。 */
  uploadedBy: string | null
  folders: string[]
  /**
   * 使うファイル名の候補。先頭から順に試し、同名のファイルがあれば次を使う。
   * 要件 6-7「同名衝突時は請求書番号を付与して回避する」をここで実現する。
   */
  fileNames: string[]
  mimeType: string
  bytes: Uint8Array
  /** 利用者のセッションが無い処理（Webhook・Cron）か。 */
  system?: boolean
}

export async function storeDocument(input: StoreDocumentInput): Promise<string> {
  const options = { system: input.system === true }
  const provider = await resolveStorageProvider(input.organizationId, options)

  let lastError: unknown = null

  for (const fileName of input.fileNames) {
    try {
      const location = await provider.put({
        organizationId: input.organizationId,
        folders: input.folders,
        fileName,
        mimeType: input.mimeType,
        body: Buffer.from(input.bytes),
      })

      return await insertFile(
        {
          organizationId: input.organizationId,
          uploadedBy: input.uploadedBy,
          location,
          fileName,
          mimeType: input.mimeType,
          sizeBytes: input.bytes.byteLength,
          sha256: createHash('sha256').update(input.bytes).digest('hex'),
          image: null,
          capturedAt: null,
        },
        options,
      )
    } catch (cause) {
      // 同名のファイルがある（上書きは許していない）→ 次の候補で保存する
      lastError = cause
    }
  }

  throw lastError instanceof Error ? lastError : new Error('書類を保存できませんでした')
}

export async function readDocument(
  organizationId: string,
  fileId: string,
  options: { system?: boolean } = {},
): Promise<{ bytes: Uint8Array; fileName: string; mimeType: string } | null> {
  const record = await getFile(organizationId, fileId, options)
  if (record === null) return null

  const location = toLocation(record)

  // 連携の ON/OFF を後から切り替えても、保存した時点の保存先から読む。
  // 読み出しにはフォルダの指定が要らないため、ルートフォルダは渡さない。
  const reader =
    location.provider === 'google_drive'
      ? createGoogleDriveProvider('')
      : createSupabaseStorageProvider(options)

  const bytes = await reader.read(location)
  return { bytes, fileName: record.filename, mimeType: record.mime_type }
}
