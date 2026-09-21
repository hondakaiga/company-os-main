/**
 * ファイルのアップロード処理。
 *
 * 検査 → 要件判定 → 保存 → 記録 の流れをここにまとめる。
 * 経費モジュールも請求書モジュールもこの関数だけを呼ぶ。
 */

import 'server-only'

import { randomUUID } from 'node:crypto'

import { hasGoogleCredentials } from '@/lib/google/credentials'
import type { AuthContext } from '@/modules/auth/context'
import {
  checkDriveReadiness,
  describeReadiness,
} from '@/modules/integrations/domain/integration'
import { getIntegrationsForSystem } from '@/modules/integrations/repository'

import { createGoogleDriveProvider } from './google-drive'
import {
  checkScannerRequirements,
  describeViolation,
  type PaperSizeKey,
} from './domain/image-requirements'
import { createThumbnail, inspectFile } from './inspect'
import { DEFAULT_SIGNED_URL_TTL_SECONDS, type FileStorageProvider } from './provider'
import { getFile, insertFile, toLocation } from './repository'
import { createSupabaseStorageProvider } from './supabase-storage'

export interface UploadInput {
  context: AuthContext
  /**
   * ファイルのバイト列。
   *
   * File ではなくバイト列を受け取るのは、呼び出し側が同じバイト列を
   * AI 読取にも使えるようにするため。File を二度読むと無駄が生じる。
   */
  bytes: Uint8Array
  /** 元のファイル名。表示と拡張子の判定に使う。 */
  fileName: string
  /** 保存先のフォルダ階層（organization_id より下）。 */
  folders: string[]
  /** 書類サイズ。解像度の判定に使う。画像のときのみ意味を持つ。 */
  paperSize: PaperSizeKey
  /**
   * 電子帳簿保存法（スキャナ保存）の要件を適用するか。
   *
   * 紙の領収書を撮影したもの   → true（解像度・カラーを検査する）
   * メールで受領した PDF など  → false（電子取引データ保存の区分になる）
   */
  enforceScannerRequirements: boolean
}

export interface UploadedFile {
  fileId: string
  thumbnailFileId: string | null
  mimeType: string
  sizeBytes: number
  widthPx: number | null
  heightPx: number | null
  effectiveDpi: number | null
}

export type UploadResult =
  | { ok: true; file: UploadedFile }
  | { ok: false; message: string; violations?: string[] }

/**
 * 会社の設定に応じた保存先を返す。
 *
 * 【呼び出し側はどちらか意識しない】
 *   Drive 連携が ON で設定が揃っていれば Drive、それ以外は Supabase Storage。
 *   経費モジュールも請求書モジュールもこの判定を知らない。
 *
 * 【設定不備で業務を止めない】
 *   ON なのにフォルダ ID が無い、鍵が無い、といった場合は Supabase Storage に落とす。
 *   連携の設定ミスで領収書がアップロードできなくなるほうが実害が大きい（要件 8-4）。
 */
export async function resolveStorageProvider(
  organizationId: string,
  options: { system?: boolean } = {},
): Promise<FileStorageProvider> {
  const fallback = () => createSupabaseStorageProvider(options)

  let integrations: Awaited<ReturnType<typeof getIntegrationsForSystem>>

  try {
    integrations = await getIntegrationsForSystem(organizationId)
  } catch (cause) {
    console.error('[files] 連携設定を読めなかったため Supabase Storage を使います', cause)
    return fallback()
  }

  const drive = integrations.google_drive
  const readiness = checkDriveReadiness({
    isEnabled: drive.isEnabled,
    hasCredentials: hasGoogleCredentials(),
    config: drive.config,
  })

  if (!readiness.ready) {
    if (drive.isEnabled) {
      // ON にしたのに使えていない状態は、黙って続けると気づかれない。
      console.error(
        `[files] Google Drive 連携が有効ですが使えません: ${describeReadiness(readiness.reason)}`,
      )
    }
    return fallback()
  }

  // checkDriveReadiness が通っている時点で root_folder_id は非 null
  return createGoogleDriveProvider(drive.config.root_folder_id as string)
}

/** ファイル名を安全にする。保存パスに使うため。 */
function safeFileName(original: string, extension: string): string {
  const base = original
    .replace(/\.[^.]+$/, '')
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 60)

  // 同名衝突を避けるため、必ず一意な接頭辞を付ける
  const unique = randomUUID().slice(0, 8)

  return base === '' ? `${unique}.${extension}` : `${unique}_${base}.${extension}`
}

function extensionFor(mimeType: string): string {
  switch (mimeType) {
    case 'application/pdf':
      return 'pdf'
    case 'image/jpeg':
      return 'jpg'
    case 'image/png':
      return 'png'
    case 'image/webp':
      return 'webp'
    case 'image/tiff':
      return 'tif'
    default:
      return 'bin'
  }
}

export async function uploadFile(input: UploadInput): Promise<UploadResult> {
  const bytes = input.bytes

  // 1. 実体を検査する（拡張子や申告 MIME は信用しない）
  const inspected = await inspectFile(bytes)
  if (!inspected.ok) return { ok: false, message: inspected.message }

  const { file } = inspected

  // 2. 電子帳簿保存法の要件を判定する
  let effectiveDpi: number | null = null

  if (file.kind === 'image' && file.image !== null) {
    const check = checkScannerRequirements({ image: file.image, paperSize: input.paperSize })
    effectiveDpi = check.effectiveDpi

    if (input.enforceScannerRequirements && !check.ok) {
      return {
        ok: false,
        message: 'この画像は電子帳簿保存法の保存要件を満たしていません。撮り直してください。',
        violations: check.violations.map((violation) => describeViolation(violation, input.paperSize)),
      }
    }
  }

  const provider = await resolveStorageProvider(input.context.organizationId)
  const extension = extensionFor(file.mimeType)

  // 3. 原本をそのまま保存する（縮小・再圧縮しない）
  const location = await provider.put({
    organizationId: input.context.organizationId,
    folders: input.folders,
    fileName: safeFileName(input.fileName, extension),
    mimeType: file.mimeType,
    body: Buffer.from(bytes),
  })

  const fileId = await insertFile({
    organizationId: input.context.organizationId,
    uploadedBy: input.context.userId,
    location,
    fileName: input.fileName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
    image:
      file.image === null
        ? null
        : {
            widthPx: file.image.widthPx,
            heightPx: file.image.heightPx,
            colorDepth: file.image.bitsPerChannel * Math.min(file.image.channels, 3),
            isColor: file.image.channels >= 3 && file.image.hasChroma !== false,
            dpiEstimated: effectiveDpi ?? 0,
          },
    capturedAt: file.capturedAt,
  })

  // 4. 一覧表示用のサムネイルを別ファイルとして作る
  let thumbnailFileId: string | null = null

  if (file.kind === 'image') {
    try {
      const thumbnail = await createThumbnail(bytes)
      const thumbnailLocation = await provider.put({
        organizationId: input.context.organizationId,
        folders: [...input.folders, 'thumbnails'],
        fileName: safeFileName(input.fileName, 'jpg'),
        mimeType: 'image/jpeg',
        body: thumbnail,
      })

      thumbnailFileId = await insertFile({
        organizationId: input.context.organizationId,
        uploadedBy: input.context.userId,
        location: thumbnailLocation,
        fileName: `thumb_${input.fileName}`,
        mimeType: 'image/jpeg',
        sizeBytes: thumbnail.byteLength,
        sha256: '',
        image: null,
        capturedAt: null,
      })
    } catch (cause) {
      // サムネイルは表示の都合であって、原本の保存には影響しない。
      // 失敗しても業務を止めない。
      console.error('[files] サムネイルの生成に失敗しました', cause)
    }
  }

  return {
    ok: true,
    file: {
      fileId,
      thumbnailFileId,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      widthPx: file.image?.widthPx ?? null,
      heightPx: file.image?.heightPx ?? null,
      effectiveDpi,
    },
  }
}

/** 保存済みファイルの閲覧 URL を発行する。 */
export async function getViewUrl(
  organizationId: string,
  fileId: string,
  ttlSeconds = DEFAULT_SIGNED_URL_TTL_SECONDS,
): Promise<string | null> {
  const record = await getFile(organizationId, fileId)
  if (record === null) return null

  const provider = await resolveStorageProvider(organizationId)
  return provider.getViewUrl({ fileId, location: toLocation(record), ttlSeconds })
}
