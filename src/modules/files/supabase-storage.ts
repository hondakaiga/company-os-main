/**
 * Supabase Storage への保存。
 *
 * Google Drive 連携が OFF の会社（既定）はこちらを使う。
 * バケットは非公開で、閲覧は署名付き URL 経由のみ（要件 10-6）。
 */

import 'server-only'

import { createHash } from 'node:crypto'

import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

import type {
  FileStorageProvider,
  PutFileInput,
  StoredFileLocation,
  ViewUrlInput,
} from './provider'

/** 領収書・請求書 PDF を入れる非公開バケット。migration 011 で作成する。 */
export const DOCUMENTS_BUCKET = 'documents'

/**
 * Supabase Storage のキーに使える文字。
 * これ以外（日本語・全角カッコなど）が入ると "Invalid key" で保存に失敗する。
 * 実際にはもう少し広い文字が通るが、記号ごとの可否に依存すると
 * また同じ失敗を繰り返すため、確実に通る範囲だけに絞っている。
 */
const SUPABASE_SAFE_CHAR = /[^A-Za-z0-9._-]/g

/**
 * パスの 1 セグメントを Supabase Storage が受け付ける形に直す。
 *
 * 【なぜ必要か】
 *   保存先は「区分／取引先名／請求日_件名.pdf」で、日本語が普通に入る。
 *   Google Drive はそのまま扱えるが、Supabase Storage は ASCII の一部しか
 *   受け付けず、日本語名の請求書を保存しようとすると必ず失敗する。
 *
 * 【名前がぶつからないようにする】
 *   使えない文字を "_" にするだけだと、「A社」と「B社」が同じキーになってしまう。
 *   元の文字列のハッシュを短く付けて、別の名前が同じキーにならないようにする。
 *   同じ名前なら同じキーになるので、「同名なら次の候補を使う」仕組みは今までどおり働く。
 *
 * 【人が見る名前は変わらない】
 *   利用者に見えるファイル名は files.filename に日本語のまま保存され、
 *   ダウンロード時もそちらを使う。ここで直すのは保管庫の中の住所だけ。
 */
export function toStorageSegment(segment: string): string {
  const safe = segment.replace(SUPABASE_SAFE_CHAR, '_')
  if (safe === segment) return segment

  const hash = createHash('sha256').update(segment).digest('hex').slice(0, 8)
  const trimmed = safe.replace(/_+/g, '_').replace(/^_|_$/g, '')
  const extension = /\.[A-Za-z0-9]+$/.exec(trimmed)?.[0] ?? ''
  const base = extension === '' ? trimmed : trimmed.slice(0, -extension.length)

  return `${base === '' ? 'file' : base}_${hash}${extension}`
}

/**
 * 保存パスを組み立てる。
 *
 * 先頭を organization_id にすることで、Storage のポリシーでも
 * 組織による分離ができる（パスの第 1 セグメントで判定する）。
 */
export function buildStoragePath(input: PutFileInput): string {
  const segments = [input.organizationId, ...input.folders, input.fileName]
    .map((segment) => segment.replace(/^\/+|\/+$/g, ''))
    .filter((segment) => segment !== '')
    .map(toStorageSegment)

  return segments.join('/')
}

/**
 * @param options.system true のとき秘密キーのクライアントで操作する。
 *   利用者のセッションが無い処理（受領メールの Webhook・予約送信の Cron）専用。
 *   RLS が効かないため、保存パスの先頭が organization_id であることを
 *   buildStoragePath が保証している点に依存する。
 */
export function createSupabaseStorageProvider(options: { system?: boolean } = {}): FileStorageProvider {
  const client = async () => (options.system === true ? createAdminClient() : await createClient())

  return {
    name: 'supabase',

    async put(input: PutFileInput): Promise<StoredFileLocation> {
      const supabase = await client()
      const path = buildStoragePath(input)

      const { error } = await supabase.storage.from(DOCUMENTS_BUCKET).upload(path, input.body, {
        contentType: input.mimeType,
        // 同じパスへの上書きを許さない。原本を差し替えられないようにする。
        upsert: false,
      })

      if (error) throw new Error(`ファイルの保存に失敗しました: ${error.message}`)

      return {
        provider: 'supabase',
        bucket: DOCUMENTS_BUCKET,
        path,
        googleDriveFileId: null,
      }
    },

    async getViewUrl({ location, ttlSeconds }: ViewUrlInput): Promise<string> {
      if (location.bucket === null || location.path === null) {
        throw new Error('Supabase Storage の所在情報が不足しています')
      }

      const supabase = await client()
      const { data, error } = await supabase.storage
        .from(location.bucket)
        .createSignedUrl(location.path, ttlSeconds)

      if (error) throw new Error(`閲覧 URL の発行に失敗しました: ${error.message}`)

      return data.signedUrl
    },

    async read(location: StoredFileLocation): Promise<Uint8Array> {
      if (location.bucket === null || location.path === null) {
        throw new Error('Supabase Storage の所在情報が不足しています')
      }

      const supabase = await client()
      const { data, error } = await supabase.storage.from(location.bucket).download(location.path)
      if (error) throw new Error(`ファイルの取得に失敗しました: ${error.message}`)

      return new Uint8Array(await data.arrayBuffer())
    },
  }
}
