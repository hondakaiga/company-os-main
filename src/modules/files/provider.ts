/**
 * ファイル保存先の抽象化。
 *
 * 【なぜ抽象化するか】
 *   会社ごとに保存先が変わる（Google Drive / Supabase Storage）。
 *   呼び出し側がどちらか意識すると、会社固有の分岐がコードに入り込む。
 *
 *   integrations.google_drive.is_enabled が false の会社では Supabase Storage、
 *   true の会社では Drive に保存されるが、経費モジュールも請求書モジュールも
 *   その違いを知らない。
 *
 * 【delete を定義しない】
 *   電子帳簿保存法の保存義務（7 年）があるため、削除の口を作らない。
 *   間違えて消せる仕組みは、いずれ間違えて消される。
 */

import type { Database } from '@/lib/supabase/database.types'

export type StorageProviderName = Database['app']['Enums']['storage_provider']

/** 保存するファイルの内容とメタ情報。 */
export interface PutFileInput {
  organizationId: string
  /** 保存先のフォルダ階層（例: ['receipts', '2026', '08']）。 */
  folders: string[]
  fileName: string
  mimeType: string
  body: Buffer | Uint8Array
}

/** 保存されたファイルの所在。files テーブルの行に対応する。 */
export interface StoredFileLocation {
  provider: StorageProviderName
  /** Supabase Storage のバケット名。Drive の場合は null。 */
  bucket: string | null
  /** Supabase Storage 内のパス。Drive の場合は null。 */
  path: string | null
  /** Drive のファイル ID。Supabase Storage の場合は null。 */
  googleDriveFileId: string | null
}

/** 閲覧 URL を発行するための入力。 */
export interface ViewUrlInput {
  /** files テーブルの ID。Drive のように署名付き URL を持たない保存先で使う。 */
  fileId: string
  location: StoredFileLocation
  ttlSeconds: number
}

export interface FileStorageProvider {
  readonly name: StorageProviderName

  /** ファイルを保存し、所在を返す。 */
  put(input: PutFileInput): Promise<StoredFileLocation>

  /**
   * 期限付きの閲覧 URL を発行する。
   *
   * 領収書には氏名などの個人情報が含まれるため、恒久的な URL を作らない。
   * URL をそのまま共有できない状態にしておく。
   *
   * Drive には署名付き URL の仕組みが無いため、
   * アプリ内の Route Handler（権限確認あり）の URL を返す。
   * どちらの場合も「URL を知っているだけでは見られない」点は変わらない。
   */
  getViewUrl(input: ViewUrlInput): Promise<string>

  /**
   * 保存済みファイルの中身を読む。
   * 請求書 PDF をメールに添付する・受領請求書を AI に読ませるときに使う。
   */
  read(location: StoredFileLocation): Promise<Uint8Array>

  // delete は定義しない（上のコメント参照）
}

/** 署名付き URL の既定の有効期限。共有されないよう短めにする。 */
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 600
