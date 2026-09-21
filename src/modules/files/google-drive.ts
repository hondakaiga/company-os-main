/**
 * Google Drive への保存。
 *
 * 【フォルダ構造に依存しない】
 *   保存後に持つのは google_drive_file_id だけ（要件 8-2）。
 *   Drive 側で人がフォルダを移動しても名前を変えても、ID で追跡できる。
 *   逆に「フォルダのパスで探す」実装にすると、移動された瞬間に見失う。
 *
 * 【閲覧は署名付き URL ではない】
 *   Drive に署名付き URL の仕組みは無い。
 *   代わりにアプリ内の Route Handler が RLS 越しに権限を確認してから中身を流す。
 */

import 'server-only'

import { downloadFile, ensureFolderPath, uploadFile as uploadToDrive } from '@/lib/google/drive'

import type {
  FileStorageProvider,
  PutFileInput,
  StoredFileLocation,
  ViewUrlInput,
} from './provider'

export function createGoogleDriveProvider(rootFolderId: string): FileStorageProvider {
  return {
    name: 'google_drive',

    async put(input: PutFileInput): Promise<StoredFileLocation> {
      // organization_id はフォルダ名に使わない。
      // 1 デプロイ = 1 社であり、顧客が Drive を直接見るときに UUID は意味を持たない。
      const parentId = await ensureFolderPath(rootFolderId, input.folders)

      const uploaded = await uploadToDrive({
        parentId,
        name: input.fileName,
        mimeType: input.mimeType,
        body: Buffer.from(input.body),
      })

      return {
        provider: 'google_drive',
        bucket: null,
        path: null,
        googleDriveFileId: uploaded.id,
      }
    },

    async getViewUrl({ fileId }: ViewUrlInput): Promise<string> {
      // ttlSeconds は使わない。
      // この URL 自体は秘密ではなく、アクセスの可否は Route Handler が
      // その時点のログイン状態と RLS で判定する。
      return `/api/files/${encodeURIComponent(fileId)}/content`
    },

    async read(location: StoredFileLocation): Promise<Uint8Array> {
      if (location.googleDriveFileId === null) {
        throw new Error('Google Drive のファイル ID がありません')
      }
      const { body } = await downloadFile(location.googleDriveFileId)
      return new Uint8Array(body)
    },
  }
}
