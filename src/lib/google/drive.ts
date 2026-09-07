/**
 * Google Drive REST API の薄いアダプタ。
 *
 * 【共有ドライブ前提】
 *   すべての呼び出しに supportsAllDrives=true を付ける。
 *   付け忘れると共有ドライブのファイルが「存在しない」と返ってくる。
 *
 * 【業務判断をしない】
 *   保存先の決め方（区分フォルダ・取引先名）は domain/file-naming.ts の担当。
 *   ここは「作る・探す・上げる・落とす」だけを行う。
 */

import 'server-only'

import { DRIVE_SCOPE, getAccessToken } from './credentials'

const FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD_ENDPOINT = 'https://www.googleapis.com/upload/drive/v3/files'

const FOLDER_MIME = 'application/vnd.google-apps.folder'

export class GoogleDriveError extends Error {}

async function authHeaders(): Promise<Record<string, string>> {
  return { authorization: `Bearer ${await getAccessToken([DRIVE_SCOPE])}` }
}

async function fail(response: Response, what: string): Promise<never> {
  const detail = await response.text().catch(() => '')
  throw new GoogleDriveError(
    `${what}に失敗しました (${response.status})。`
      + (detail === '' ? '' : ` 詳細: ${detail.slice(0, 300)}`),
  )
}

/** Drive の検索クエリで使う文字列をエスケープする。 */
function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

/**
 * 親フォルダの下に指定名のフォルダを探し、無ければ作る。
 *
 * 毎回検索するのは、Drive 側で人がフォルダを消したり作り直したりするため。
 * ID を覚えておくと、消された後に永久に失敗し続ける。
 */
export async function ensureFolder(parentId: string, name: string): Promise<string> {
  const headers = await authHeaders()

  const search = new URLSearchParams({
    q:
      `name = ${quote(name)} and mimeType = ${quote(FOLDER_MIME)}`
      + ` and ${quote(parentId)} in parents and trashed = false`,
    fields: 'files(id, name)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    corpora: 'allDrives',
    pageSize: '1',
  })

  const found = await fetch(`${FILES_ENDPOINT}?${search.toString()}`, { headers })
  if (!found.ok) await fail(found, 'フォルダの検索')

  const body = (await found.json()) as { files?: { id?: string }[] }
  const existing = body.files?.[0]?.id
  if (typeof existing === 'string') return existing

  const created = await fetch(
    `${FILES_ENDPOINT}?${new URLSearchParams({ fields: 'id', supportsAllDrives: 'true' }).toString()}`,
    {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    },
  )

  if (!created.ok) await fail(created, 'フォルダの作成')

  const createdBody = (await created.json()) as { id?: string }
  if (typeof createdBody.id !== 'string') {
    throw new GoogleDriveError('フォルダ作成の応答を解釈できませんでした')
  }

  return createdBody.id
}

/** フォルダ階層を順に辿って（無ければ作って）最終フォルダの ID を返す。 */
export async function ensureFolderPath(
  rootId: string,
  folders: readonly string[],
): Promise<string> {
  let current = rootId
  for (const folder of folders) {
    if (folder.trim() === '') continue
    current = await ensureFolder(current, folder)
  }
  return current
}

export interface UploadedDriveFile {
  id: string
  name: string
}

/**
 * ファイルを 1 回のリクエストで上げる（multipart）。
 *
 * 領収書と請求書 PDF が対象で、数 MB を超えない。
 * 大きいファイルを扱うようになったら resumable に切り替える。
 */
export async function uploadFile(input: {
  parentId: string
  name: string
  mimeType: string
  body: Buffer
}): Promise<UploadedDriveFile> {
  const headers = await authHeaders()
  const boundary = `co-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`

  const metadata = JSON.stringify({ name: input.name, parents: [input.parentId] })

  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
      'utf8',
    ),
    Buffer.from(`--${boundary}\r\ncontent-type: ${input.mimeType}\r\n\r\n`, 'utf8'),
    input.body,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ])

  const search = new URLSearchParams({
    uploadType: 'multipart',
    fields: 'id, name',
    supportsAllDrives: 'true',
  })

  const response = await fetch(`${UPLOAD_ENDPOINT}?${search.toString()}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': `multipart/related; boundary=${boundary}` },
    body: new Uint8Array(payload),
  })

  if (!response.ok) await fail(response, 'ファイルのアップロード')

  const body = (await response.json()) as { id?: string; name?: string }
  if (typeof body.id !== 'string') {
    throw new GoogleDriveError('アップロードの応答を解釈できませんでした')
  }

  return { id: body.id, name: body.name ?? input.name }
}

/**
 * ファイルの中身を取得する。
 *
 * Drive には署名付き URL の仕組みがない。
 * 代わりにアプリ側の Route Handler が権限を確認してから中身を流す。
 */
export async function downloadFile(fileId: string): Promise<{
  body: ArrayBuffer
  mimeType: string | null
}> {
  const headers = await authHeaders()

  const search = new URLSearchParams({ alt: 'media', supportsAllDrives: 'true' })
  const response = await fetch(
    `${FILES_ENDPOINT}/${encodeURIComponent(fileId)}?${search.toString()}`,
    { headers },
  )

  if (!response.ok) await fail(response, 'ファイルの取得')

  return {
    body: await response.arrayBuffer(),
    mimeType: response.headers.get('content-type'),
  }
}

/** 保存先フォルダに書き込めるかを確かめる。設定画面の「接続を確認」で使う。 */
export async function checkFolderAccess(folderId: string): Promise<{
  ok: boolean
  name?: string
  message?: string
}> {
  try {
    const headers = await authHeaders()
    const search = new URLSearchParams({
      fields: 'id, name, mimeType, capabilities/canAddChildren',
      supportsAllDrives: 'true',
    })

    const response = await fetch(
      `${FILES_ENDPOINT}/${encodeURIComponent(folderId)}?${search.toString()}`,
      { headers },
    )

    if (!response.ok) {
      return {
        ok: false,
        message:
          response.status === 404
            ? 'フォルダが見つかりません。ID が正しいか、共有ドライブにサービスアカウントを編集者として追加したかを確認してください。'
            : `フォルダを確認できませんでした (${response.status})。`,
      }
    }

    const body = (await response.json()) as {
      name?: string
      mimeType?: string
      capabilities?: { canAddChildren?: boolean }
    }

    if (body.mimeType !== FOLDER_MIME) {
      return { ok: false, message: '指定された ID はフォルダではありません。' }
    }

    if (body.capabilities?.canAddChildren !== true) {
      return {
        ok: false,
        message:
          'このフォルダに書き込む権限がありません。'
          + ' 共有ドライブでサービスアカウントを「編集者」以上にしてください。',
      }
    }

    return { ok: true, ...(body.name !== undefined ? { name: body.name } : {}) }
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : '不明なエラー' }
  }
}
