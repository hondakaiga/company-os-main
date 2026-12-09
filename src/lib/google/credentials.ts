/**
 * Google サービスアカウントの鍵の読み込みとアクセストークンの取得。
 *
 * 【SDK を使わない】
 *   googleapis は巨大で、更新も顧客の保守対象になる。
 *   必要なのは「JWT を署名して交換する」だけなので、node:crypto と fetch で足りる。
 *
 * 【鍵は環境変数から読む】
 *   Company OS は顧客ごとに Vercel / Supabase を別建てする。
 *   1 デプロイ = 1 社なので、環境変数がそのまま会社ごとの鍵になる。
 *   integrations.secret_ref は、将来 1 デプロイに複数社を載せる場合のために
 *   予約してある（Supabase Vault の参照名）。
 *
 * 【サーバー専用】
 *   秘密鍵を扱うため、クライアントから読める場所に置かない。
 */

import 'server-only'

import { createSign } from 'node:crypto'

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'

/** 鍵の有効期限のうち、この秒数だけ手前で取り直す。時計のずれと通信時間の余裕。 */
const EXPIRY_MARGIN_SECONDS = 60

export interface ServiceAccountKey {
  clientEmail: string
  privateKey: string
}

/**
 * サービスアカウントの鍵を読む。
 *
 * 未設定・壊れている場合は null を返し、例外にしない。
 * 連携が使えないだけで業務は続くため（要件 8-4）。
 */
export function readServiceAccountKey(): ServiceAccountKey | null {
  const raw = process.env['GOOGLE_SERVICE_ACCOUNT_JSON']
  if (raw === undefined || raw.trim() === '') return null

  try {
    // Vercel の環境変数に貼るとき、改行をそのまま入れられない場合がある。
    // base64 で入れられていたら復号する。
    const text = raw.trim().startsWith('{')
      ? raw
      : Buffer.from(raw, 'base64').toString('utf8')

    const parsed: unknown = JSON.parse(text)

    if (typeof parsed !== 'object' || parsed === null) return null

    const record = parsed as Record<string, unknown>
    const clientEmail = record['client_email']
    const privateKey = record['private_key']

    if (typeof clientEmail !== 'string' || typeof privateKey !== 'string') return null

    return {
      clientEmail,
      // 環境変数に 1 行で入れられた場合、改行が \n という 2 文字になっている。
      privateKey: privateKey.replace(/\\n/g, '\n'),
    }
  } catch {
    return null
  }
}

/** 会社に共有してもらうサービスアカウントのメールアドレス。鍵が無ければ null。 */
export function serviceAccountEmail(): string | null {
  return readServiceAccountKey()?.clientEmail ?? null
}

export function hasGoogleCredentials(): boolean {
  return readServiceAccountKey() !== null
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** サービスアカウントの鍵で署名した JWT を作る。 */
function signAssertion(key: ServiceAccountKey, scopes: readonly string[], now: number): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64url(
    JSON.stringify({
      iss: key.clientEmail,
      scope: scopes.join(' '),
      aud: TOKEN_ENDPOINT,
      iat: now,
      exp: now + 3600,
    }),
  )

  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${claims}`)
  signer.end()

  return `${header}.${claims}.${base64url(signer.sign(key.privateKey))}`
}

interface CachedToken {
  accessToken: string
  expiresAt: number
}

/**
 * スコープごとのトークンキャッシュ。
 *
 * Google のトークンは 1 時間有効。毎回取り直すと呼び出しが 2 倍になるうえ、
 * 発行のレート制限にも近づく。
 */
const tokenCache = new Map<string, CachedToken>()

export class GoogleAuthError extends Error {}

/**
 * アクセストークンを取得する。
 *
 * @param scopes 必要な OAuth スコープ。Drive なら drive.file、Sheets なら spreadsheets。
 */
export async function getAccessToken(scopes: readonly string[]): Promise<string> {
  const key = readServiceAccountKey()
  if (key === null) {
    throw new GoogleAuthError('Google サービスアカウントの鍵が設定されていません')
  }

  const cacheKey = `${key.clientEmail}|${[...scopes].sort().join(' ')}`
  const now = Math.floor(Date.now() / 1000)

  const cached = tokenCache.get(cacheKey)
  if (cached !== undefined && cached.expiresAt - EXPIRY_MARGIN_SECONDS > now) {
    return cached.accessToken
  }

  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signAssertion(key, scopes, now),
    }),
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new GoogleAuthError(
      `Google の認証に失敗しました (${response.status})。`
        + ' サービスアカウントの鍵と、共有ドライブへの権限付与を確認してください。'
        + (detail === '' ? '' : ` 詳細: ${detail.slice(0, 300)}`),
    )
  }

  const body: unknown = await response.json()
  const record = body as Record<string, unknown>
  const accessToken = record['access_token']
  const expiresIn = record['expires_in']

  if (typeof accessToken !== 'string') {
    throw new GoogleAuthError('Google の認証応答を解釈できませんでした')
  }

  tokenCache.set(cacheKey, {
    accessToken,
    expiresAt: now + (typeof expiresIn === 'number' ? expiresIn : 3600),
  })

  return accessToken
}

/** テストと運用時のリセット用。鍵を差し替えたときに古いトークンを残さない。 */
export function clearTokenCache(): void {
  tokenCache.clear()
}

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive'
export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets'
