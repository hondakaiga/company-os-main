import 'server-only'

import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

import type { StoredFileLocation } from './provider'

export interface FileRecordInput {
  organizationId: string
  /** アップロードした利用者。Webhook など利用者のいない処理では null。 */
  uploadedBy: string | null
  location: StoredFileLocation
  fileName: string
  mimeType: string
  sizeBytes: number
  sha256: string
  /** 画像の場合のみ。電子帳簿保存法（スキャナ保存）の「大きさ情報」として保存する。 */
  image: {
    widthPx: number
    heightPx: number
    colorDepth: number
    isColor: boolean
    dpiEstimated: number
  } | null
  capturedAt: Date | null
}

const fileRowSchema = z.object({
  id: z.string(),
  provider: z.string(),
  bucket: z.string().nullable(),
  path: z.string().nullable(),
  google_drive_file_id: z.string().nullable(),
  filename: z.string(),
  mime_type: z.string(),
  size_bytes: z.number(),
  width_px: z.number().nullable(),
  height_px: z.number().nullable(),
  dpi_estimated: z.number().nullable(),
  is_color: z.boolean().nullable(),
})

export type FileRecord = z.infer<typeof fileRowSchema>

const SELECT =
  'id, provider, bucket, path, google_drive_file_id, filename, mime_type, size_bytes, width_px, height_px, dpi_estimated, is_color'

/**
 * @param options.system true のとき秘密キーのクライアントで書く（Webhook・Cron 専用）。
 *   organization_id は input から必ず明示的に入る。
 */
export async function insertFile(
  input: FileRecordInput,
  options: { system?: boolean } = {},
): Promise<string> {
  const supabase = options.system === true ? createAdminClient() : await createClient()

  const { data, error } = await supabase
    .from('files')
    .insert({
      organization_id: input.organizationId,
      provider: input.location.provider,
      bucket: input.location.bucket,
      path: input.location.path,
      google_drive_file_id: input.location.googleDriveFileId,
      filename: input.fileName,
      mime_type: input.mimeType,
      size_bytes: input.sizeBytes,
      sha256: input.sha256,
      width_px: input.image?.widthPx ?? null,
      height_px: input.image?.heightPx ?? null,
      color_depth: input.image?.colorDepth ?? null,
      is_color: input.image?.isColor ?? null,
      dpi_estimated: input.image?.dpiEstimated ?? null,
      captured_at: input.capturedAt?.toISOString() ?? null,
      uploaded_by: input.uploadedBy,
    })
    .select('id')
    .single()

  if (error) throw new Error(`ファイル情報の登録に失敗しました: ${error.message}`)

  return z.object({ id: z.string() }).parse(data).id
}

export async function getFile(
  organizationId: string,
  fileId: string,
  options: { system?: boolean } = {},
): Promise<FileRecord | null> {
  const supabase = options.system === true ? createAdminClient() : await createClient()

  const { data, error } = await supabase
    .from('files')
    .select(SELECT)
    .eq('id', fileId)
    .eq('organization_id', organizationId)
    .maybeSingle()

  if (error) throw new Error(`ファイル情報の取得に失敗しました: ${error.message}`)
  if (data === null) return null

  return fileRowSchema.parse(data)
}

export function toLocation(record: FileRecord): StoredFileLocation {
  return {
    provider: record.provider === 'google_drive' ? 'google_drive' : 'supabase',
    bucket: record.bucket,
    path: record.path,
    googleDriveFileId: record.google_drive_file_id,
  }
}
