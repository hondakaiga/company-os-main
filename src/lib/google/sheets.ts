/**
 * Google Sheets REST API の薄いアダプタ。
 *
 * 【一方向・上書き】
 *   Supabase → Sheets の方向にしか書かない（要件 8-3）。
 *   同期は「対象シートを消して全件書き直す」。
 *   差分更新は、Sheets 側で行を挿入されたときに壊れる。
 *
 *   スプレッドシート側でセルを消されても列を動かされても、
 *   次回の同期で正しい状態に戻る。正本データには一切影響しない。
 */

import 'server-only'

import { getAccessToken, SHEETS_SCOPE } from './credentials'

const ENDPOINT = 'https://sheets.googleapis.com/v4/spreadsheets'

export class GoogleSheetsError extends Error {}

async function authHeaders(): Promise<Record<string, string>> {
  return {
    authorization: `Bearer ${await getAccessToken([SHEETS_SCOPE])}`,
    'content-type': 'application/json',
  }
}

async function fail(response: Response, what: string): Promise<never> {
  const detail = await response.text().catch(() => '')
  throw new GoogleSheetsError(
    `${what}に失敗しました (${response.status})。`
      + (detail === '' ? '' : ` 詳細: ${detail.slice(0, 300)}`),
  )
}

/** A1 記法のシート名。名前に ' が含まれる場合に備えて必ずクォートする。 */
function sheetRange(sheetName: string): string {
  return `'${sheetName.replace(/'/g, "''")}'`
}

interface SpreadsheetMeta {
  title: string
  sheets: { title: string; sheetId: number }[]
}

async function getMeta(spreadsheetId: string): Promise<SpreadsheetMeta> {
  const search = new URLSearchParams({ fields: 'properties/title,sheets/properties' })
  const response = await fetch(
    `${ENDPOINT}/${encodeURIComponent(spreadsheetId)}?${search.toString()}`,
    { headers: await authHeaders() },
  )

  if (!response.ok) await fail(response, 'スプレッドシートの取得')

  const body = (await response.json()) as {
    properties?: { title?: string }
    sheets?: { properties?: { title?: string; sheetId?: number } }[]
  }

  return {
    title: body.properties?.title ?? '',
    sheets: (body.sheets ?? []).flatMap((sheet) => {
      const title = sheet.properties?.title
      const sheetId = sheet.properties?.sheetId
      return typeof title === 'string' && typeof sheetId === 'number'
        ? [{ title, sheetId }]
        : []
    }),
  }
}

/** 指定名のシートが無ければ作る。 */
async function ensureSheet(spreadsheetId: string, sheetName: string): Promise<void> {
  const meta = await getMeta(spreadsheetId)
  if (meta.sheets.some((sheet) => sheet.title === sheetName)) return

  const response = await fetch(
    `${ENDPOINT}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({
        requests: [{ addSheet: { properties: { title: sheetName } } }],
      }),
    },
  )

  if (!response.ok) await fail(response, 'シートの作成')
}

/**
 * シートの内容を values で完全に置き換える。
 *
 * @param values 1 行目をヘッダとした 2 次元配列。
 */
export async function replaceSheet(input: {
  spreadsheetId: string
  sheetName: string
  values: (string | number)[][]
}): Promise<{ rows: number }> {
  await ensureSheet(input.spreadsheetId, input.sheetName)

  const range = sheetRange(input.sheetName)

  // 1. 既存の内容を消す（列を動かされていても、ここで元に戻る）
  const cleared = await fetch(
    `${ENDPOINT}/${encodeURIComponent(input.spreadsheetId)}/values/${encodeURIComponent(range)}:clear`,
    { method: 'POST', headers: await authHeaders(), body: '{}' },
  )

  if (!cleared.ok) await fail(cleared, 'シートの消去')

  if (input.values.length === 0) return { rows: 0 }

  // 2. 全件を書き直す
  const search = new URLSearchParams({
    valueInputOption: 'RAW', // 数式として解釈させない。文字列は文字列のまま。
  })

  const written = await fetch(
    `${ENDPOINT}/${encodeURIComponent(input.spreadsheetId)}/values/${encodeURIComponent(`${range}!A1`)}?${search.toString()}`,
    {
      method: 'PUT',
      headers: await authHeaders(),
      body: JSON.stringify({ values: input.values }),
    },
  )

  if (!written.ok) await fail(written, 'シートへの書き込み')

  return { rows: input.values.length }
}

/** 設定画面の「接続を確認」で使う。 */
export async function checkSpreadsheetAccess(spreadsheetId: string): Promise<{
  ok: boolean
  title?: string
  message?: string
}> {
  try {
    const meta = await getMeta(spreadsheetId)
    return { ok: true, title: meta.title }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '不明なエラー'
    return {
      ok: false,
      message: message.includes('404')
        ? 'スプレッドシートが見つかりません。ID が正しいか、サービスアカウントに編集権限を共有したかを確認してください。'
        : message,
    }
  }
}

// -----------------------------------------------------------------------------
// シフト表の読み書き（051・ADR 0038）
//
//   上の書き出し（一方向・上書き）とは別の使い方。会社が管理しているシフト表を読み、
//   承認した希望休の 1 マスだけを書く。シートを消したり、ほかのマスを書き換えたりはしない。
// -----------------------------------------------------------------------------

/** スプレッドシートのシート名の一覧。 */
export async function listSheetTitles(spreadsheetId: string): Promise<{ title: string; sheets: string[] }> {
  const meta = await getMeta(spreadsheetId)
  return { title: meta.title, sheets: meta.sheets.map((sheet) => sheet.title) }
}

/**
 * シート全体の値を読む（画面に見えているとおりの文字。日付の見出しも「12/1」のように表示どおり）。
 * 行ごとに長さがそろっていない（末尾の空欄は返らない）。
 */
export async function readSheetValues(spreadsheetId: string, sheetName: string): Promise<unknown[][]> {
  const search = new URLSearchParams({ valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'ROWS' })
  const response = await fetch(
    `${ENDPOINT}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetRange(sheetName))}?${search.toString()}`,
    { headers: await authHeaders() },
  )
  if (!response.ok) await fail(response, 'シートの読み取り')
  const body = (await response.json()) as { values?: unknown[][] }
  return Array.isArray(body.values) ? body.values : []
}

/** 1 マスだけを書く（文字のまま。数式として解釈させない）。range は A1 記法（シート名付き）。 */
export async function writeCell(spreadsheetId: string, range: string, value: string): Promise<void> {
  const search = new URLSearchParams({ valueInputOption: 'RAW' })
  const response = await fetch(
    `${ENDPOINT}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?${search.toString()}`,
    {
      method: 'PUT',
      headers: await authHeaders(),
      body: JSON.stringify({ range, majorDimension: 'ROWS', values: [[value]] }),
    },
  )
  if (!response.ok) await fail(response, 'シートへの書き込み')
}
