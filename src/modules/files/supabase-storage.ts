/**
 * Supabase Storage への保存。
 *
 * Google Drive 連携が OFF の会社（既定）はこちらを使う。
 * バケットは非公開で、閲覧は署名付き URL 経由のみ（要件 10-6）。
 */

import 'server-only'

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
 * 保存パスを組み立てる。
 *
 * 先頭を organization_id にすることで、Storage のポリシーでも
 * 組織による分離ができる（パスの第 1 セグメントで判定する）。
 */
export function buildStoragePath(input: PutFileInput): string {
  const segments = [input.organizationId, ...input.folders, input.fileName]
    .map((segment) => segment.replace(/^\/+|\/+$/g, ''))
    .filter((segment) => segment !== '')

  return segments.join('/')
}

export function createSupabaseStorageProvider(): FileStorageProvider {
  return {
    name: 'supabase',

    async put(input: PutFileInput): Promise<StoredFileLocation> {
      const supabase = await createClient()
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

      const supabase = await createClient()
      const { data, error } = await supabase.storage
        .from(location.bucket)
        .createSignedUrl(location.path, ttlSeconds)

      if (error) throw new Error(`閲覧 URL の発行に失敗しました: ${error.message}`)

      return data.signedUrl
    },
  }
}
