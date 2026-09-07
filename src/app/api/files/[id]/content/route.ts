/**
 * 保存済みファイルの中身を返す。
 *
 * 【なぜ必要か】
 *   Google Drive には署名付き URL の仕組みが無い。
 *   Drive のファイルを直接見せるには共有設定を緩めるしかなく、それは避けたい。
 *   代わりにここで権限を確認してから中身を流す。
 *
 * 【権限確認は RLS に任せる】
 *   ログイン中の利用者のクライアントで files を読む。
 *   他組織のファイル ID を渡しても、行が返らないため 404 になる。
 *   ここで自前に組織 ID を比較する実装にすると、書き忘れが漏洩になる。
 */

import { NextResponse } from 'next/server'

import { downloadFile } from '@/lib/google/drive'
import { requireMember } from '@/modules/auth/context'
import { getFile, toLocation } from '@/modules/files/repository'
import { DEFAULT_SIGNED_URL_TTL_SECONDS } from '@/modules/files/provider'
import { createSupabaseStorageProvider } from '@/modules/files/supabase-storage'

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const context = await requireMember()
  const { id } = await params

  const record = await getFile(context.organizationId, id)
  if (record === null) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }

  const location = toLocation(record)

  // Supabase Storage のものは署名付き URL に転送する。
  // 中身をこのサーバー経由で流す必要がない。
  if (location.provider === 'supabase') {
    const url = await createSupabaseStorageProvider().getViewUrl({
      fileId: id,
      location,
      ttlSeconds: DEFAULT_SIGNED_URL_TTL_SECONDS,
    })
    return NextResponse.redirect(url)
  }

  if (location.googleDriveFileId === null) {
    return NextResponse.json({ error: 'location_missing' }, { status: 500 })
  }

  const downloaded = await downloadFile(location.googleDriveFileId)

  return new NextResponse(downloaded.body, {
    headers: {
      'content-type': downloaded.mimeType ?? record.mime_type,
      // ファイル名に個人情報が入りうるため、そのまま添付名にはしない。
      'content-disposition': 'inline',
      // 個人情報を含むため、共有キャッシュに残さない。
      'cache-control': 'private, no-store',
    },
  })
}
