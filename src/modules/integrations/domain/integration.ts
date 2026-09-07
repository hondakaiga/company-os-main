/**
 * 外部連携の設定（純粋関数）。
 *
 * 【全部 OFF でも動くこと】
 *   要件 8-4 の中心。連携は「あると便利なもの」であって、
 *   業務が成立するための前提ではない。
 *   したがってこの層は「有効かどうか」と「設定が揃っているか」を判定するだけで、
 *   ネットワークにも DB にも触れない。
 *
 * 【会社固有の値を持たない】
 *   フォルダ ID もシート ID も、この層は文字列としてしか扱わない。
 *   実際の値は integrations.config（会社ごと）にある。
 */

import { z } from 'zod'

/** Phase 1 で扱う連携。将来 'slack' などを足せる。 */
export const INTEGRATION_PROVIDERS = ['google_drive', 'google_sheets'] as const

export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number]

export const INTEGRATION_LABELS: Record<IntegrationProvider, string> = {
  google_drive: 'Google Drive（ファイル保管）',
  google_sheets: 'Google スプレッドシート（一覧の書き出し）',
}

export const INTEGRATION_DESCRIPTIONS: Record<IntegrationProvider, string> = {
  google_drive:
    'OFF の場合、領収書と請求書は Supabase Storage に保存されます。'
    + ' ON にすると共有ドライブに保存されます。どちらでも機能は同じです。',
  google_sheets:
    'OFF の場合、書き出しを行いません。'
    + ' ON にすると経費の一覧をスプレッドシートへ上書きします。'
    + ' 書き込みは一方向で、スプレッドシート側の編集がシステムに戻ることはありません。',
}

export function isIntegrationProvider(value: unknown): value is IntegrationProvider {
  return typeof value === 'string' && (INTEGRATION_PROVIDERS as readonly string[]).includes(value)
}

// -----------------------------------------------------------------------------
// 設定の形
// -----------------------------------------------------------------------------

/**
 * Drive の設定。
 *
 * root_folder_id は「共有ドライブ内のフォルダ ID」。
 * 共有ドライブ自体の ID を入れてもよい（Drive API では同じ扱いになる）。
 */
export const googleDriveConfigSchema = z.object({
  root_folder_id: z.string().trim().min(1).nullable().default(null),
})

export const googleSheetsConfigSchema = z.object({
  spreadsheet_id: z.string().trim().min(1).nullable().default(null),
  /** 書き出し先のシート名。既定はスプレッドシートの 1 枚目を想定した名前。 */
  sheet_name: z.string().trim().min(1).default('経費'),
})

export type GoogleDriveConfig = z.infer<typeof googleDriveConfigSchema>
export type GoogleSheetsConfig = z.infer<typeof googleSheetsConfigSchema>

const CONFIG_SCHEMAS = {
  google_drive: googleDriveConfigSchema,
  google_sheets: googleSheetsConfigSchema,
} as const

/**
 * 保存されている config を検証して既定値で埋める。
 *
 * 壊れた値が入っていても例外にしない。連携が壊れているだけで
 * 画面全体が落ちるのは、この機能の位置づけに合わない。
 */
export function parseIntegrationConfig<P extends IntegrationProvider>(
  provider: P,
  raw: unknown,
): z.infer<(typeof CONFIG_SCHEMAS)[P]> {
  const schema = CONFIG_SCHEMAS[provider]
  const parsed = schema.safeParse(raw ?? {})

  return (
    parsed.success ? parsed.data : schema.parse({})
  ) as z.infer<(typeof CONFIG_SCHEMAS)[P]>
}

// -----------------------------------------------------------------------------
// 「使える状態か」の判定
// -----------------------------------------------------------------------------

export type ReadinessReason =
  | 'disabled'
  | 'missing_credentials'
  | 'missing_root_folder'
  | 'missing_spreadsheet'

export type Readiness = { ready: true } | { ready: false; reason: ReadinessReason }

const READINESS_MESSAGES: Record<ReadinessReason, string> = {
  disabled: '連携は OFF になっています。',
  missing_credentials:
    'サービスアカウントの鍵（GOOGLE_SERVICE_ACCOUNT_JSON）が設定されていません。'
    + ' Vercel の環境変数に設定してください。',
  missing_root_folder:
    '保存先フォルダの ID が未設定です。共有ドライブのフォルダ ID を入力してください。',
  missing_spreadsheet:
    '書き出し先のスプレッドシート ID が未設定です。URL の /d/ と /edit の間の文字列です。',
}

export function describeReadiness(reason: ReadinessReason): string {
  return READINESS_MESSAGES[reason]
}

export function checkDriveReadiness(input: {
  isEnabled: boolean
  hasCredentials: boolean
  config: GoogleDriveConfig
}): Readiness {
  if (!input.isEnabled) return { ready: false, reason: 'disabled' }
  if (!input.hasCredentials) return { ready: false, reason: 'missing_credentials' }
  if (input.config.root_folder_id === null) {
    return { ready: false, reason: 'missing_root_folder' }
  }
  return { ready: true }
}

export function checkSheetsReadiness(input: {
  isEnabled: boolean
  hasCredentials: boolean
  config: GoogleSheetsConfig
}): Readiness {
  if (!input.isEnabled) return { ready: false, reason: 'disabled' }
  if (!input.hasCredentials) return { ready: false, reason: 'missing_credentials' }
  if (input.config.spreadsheet_id === null) {
    return { ready: false, reason: 'missing_spreadsheet' }
  }
  return { ready: true }
}

// -----------------------------------------------------------------------------
// 入力の正規化
// -----------------------------------------------------------------------------

/**
 * スプレッドシートの URL を貼られても ID を取り出せるようにする。
 *
 * 利用者は「ID」より URL のほうが手元にある。
 * 入力欄で ID を要求して弾くより、URL を受け取って ID を抜くほうが実務に合う。
 */
export function extractSpreadsheetId(input: string): string | null {
  const value = input.trim()
  if (value === '') return null

  const fromUrl = /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/.exec(value)
  if (fromUrl?.[1] !== undefined) return fromUrl[1]

  // 素の ID とみなす。Google の ID は英数字とハイフン・アンダースコアのみ。
  return /^[a-zA-Z0-9_-]{10,}$/.test(value) ? value : null
}

/** Drive のフォルダ URL からフォルダ ID を取り出す。 */
export function extractDriveFolderId(input: string): string | null {
  const value = input.trim()
  if (value === '') return null

  const fromUrl = /\/(?:folders|drive\/folders)\/([a-zA-Z0-9_-]+)/.exec(value)
  if (fromUrl?.[1] !== undefined) return fromUrl[1]

  return /^[a-zA-Z0-9_-]{10,}$/.test(value) ? value : null
}
