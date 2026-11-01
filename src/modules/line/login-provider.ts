/**
 * LINE ログイン（LINE Login チャネル）と LIFF の API を呼ぶ部分。ADR 0014。
 *
 * 【SDK を使わず fetch で呼ぶ】
 *   provider.ts（通知）と同じ理由。使うのは次の 5 つだけ。
 *     - 認可画面の URL を組み立てる        https://access.line.me/oauth2/v2.1/authorize
 *     - 認可コードを ID トークンに換える   POST https://api.line.me/oauth2/v2.1/token
 *     - ID トークンを LINE に確かめさせる  POST https://api.line.me/oauth2/v2.1/verify
 *     - チャネルの鍵（15 分だけ有効）を出す POST https://api.line.me/oauth2/v3/token
 *     - LIFF アプリを作る・一覧を取る       https://api.line.me/liff/v1/apps
 *
 * 【ここでは業務判断をしない】
 *   誰をログインさせるかは domain/login.ts が決める。
 *   このファイルは「LINE が本物だと言ったユーザー ID」を返すところまで。
 *
 * 【通知用のチャネルとは別物】
 *   通知は Messaging API チャネル（LINE_CHANNEL_*）、ログインは LINE Login チャネル
 *   （LINE_LOGIN_CHANNEL_*）。LIFF は Messaging API チャネルには作れないため、分かれている。
 *   2 つのチャネルを同じプロバイダーに作ると、LINE のユーザー ID が一致する。
 */

import 'server-only'

import { z } from 'zod'

import type { VerifiedIdTokenClaims } from './domain/login'

const AUTHORIZE_ENDPOINT = 'https://access.line.me/oauth2/v2.1/authorize'
const TOKEN_ENDPOINT = 'https://api.line.me/oauth2/v2.1/token'
const VERIFY_ENDPOINT = 'https://api.line.me/oauth2/v2.1/verify'
const STATELESS_TOKEN_ENDPOINT = 'https://api.line.me/oauth2/v3/token'
const LIFF_APPS_ENDPOINT = 'https://api.line.me/liff/v1/apps'
const TIMEOUT_MS = 15_000

export interface LineLoginConfig {
  channelId: string
  channelSecret: string
}

function clean(value: string | undefined): string | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * 環境変数から LINE ログインのチャネルを読む。
 * 揃っていなければ null。呼び出し側は「準備中」として扱う。
 */
export function resolveLineLoginConfig(): LineLoginConfig | null {
  const channelId = clean(process.env['LINE_LOGIN_CHANNEL_ID'])
  const channelSecret = clean(process.env['LINE_LOGIN_CHANNEL_SECRET'])
  if (channelId === null || channelSecret === null) return null
  return { channelId, channelSecret }
}

/** 設定状況だけを返す（値そのものは返さない）。準備状況の画面で使う。 */
export function lineLoginEnvStatus(): { channelId: boolean; channelSecret: boolean } {
  return {
    channelId: clean(process.env['LINE_LOGIN_CHANNEL_ID']) !== null,
    channelSecret: clean(process.env['LINE_LOGIN_CHANNEL_SECRET']) !== null,
  }
}

export type LineCallResult<T> = { ok: true; value: T } | { ok: false; error: string; status: number | null }

async function call(url: string, init: RequestInit): Promise<{ ok: true; body: unknown } | { ok: false; error: string; status: number | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' })
    const text = await response.text().catch(() => '')
    let body: unknown = null
    try {
      body = text === '' ? null : JSON.parse(text)
    } catch {
      body = text
    }
    if (!response.ok) {
      const detail =
        typeof body === 'object' && body !== null
          ? String((body as Record<string, unknown>)['error_description'] ?? (body as Record<string, unknown>)['message'] ?? text)
          : text
      return { ok: false, error: `HTTP ${response.status}${detail === '' ? '' : `: ${detail.slice(0, 300)}`}`, status: response.status }
    }
    return { ok: true, body }
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    return { ok: false, error: `LINE に接続できませんでした: ${reason}`, status: null }
  } finally {
    clearTimeout(timer)
  }
}

function form(values: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values).toString(),
  }
}

/**
 * LINE の認可画面の URL。
 *
 * - scope は openid と profile だけ。メールアドレスは取らない
 *   （本人の特定は連携済みのユーザー ID で行うため、LINE への申請が要らない）。
 * - bot_prompt=normal で、同意画面に公式アカウントの友だち追加の選択肢を出す
 *   （チャネルに公式アカウントをリンクしている場合だけ効く）。
 * - PKCE（code_challenge）を付け、認可コードを横取りされても使えないようにする。
 */
export function buildAuthorizeUrl(
  config: LineLoginConfig,
  input: {
    redirectUri: string
    state: string
    nonce: string
    codeChallenge: string
    /**
     * aggressive … 同意のあと、公式アカウントの友だち追加の画面を続けて出す（連携のとき）。
     * 通知を受け取るには友だち追加が要るため、連携と友だち追加を 1 回で済ませる（2026-11-01）。
     */
    botPrompt?: 'normal' | 'aggressive'
  },
): string {
  const url = new URL(AUTHORIZE_ENDPOINT)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', config.channelId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('state', input.state)
  url.searchParams.set('scope', 'openid profile')
  url.searchParams.set('nonce', input.nonce)
  url.searchParams.set('bot_prompt', input.botPrompt ?? 'normal')
  url.searchParams.set('code_challenge', input.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url.toString()
}

const tokenResponseSchema = z.object({ id_token: z.string().min(1) })

/** 認可コードを ID トークンに換える。 */
export async function exchangeCode(
  config: LineLoginConfig,
  input: { code: string; redirectUri: string; codeVerifier: string },
): Promise<LineCallResult<string>> {
  const result = await call(
    TOKEN_ENDPOINT,
    form({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: config.channelId,
      client_secret: config.channelSecret,
      code_verifier: input.codeVerifier,
    }),
  )
  if (!result.ok) return result
  const parsed = tokenResponseSchema.safeParse(result.body)
  if (!parsed.success) return { ok: false, error: 'ID トークンが返されませんでした（scope に openid が無い可能性）', status: null }
  return { ok: true, value: parsed.data.id_token }
}

const verifyResponseSchema = z.object({
  iss: z.string(),
  sub: z.string(),
  aud: z.string(),
  exp: z.number(),
  nonce: z.string().optional(),
  name: z.string().optional(),
})

/**
 * ID トークンを LINE に確かめさせる。
 *
 * 署名・発行者・期限・宛先（client_id）・nonce の検証は LINE 側が行う。
 * 戻り値はさらに domain/login.ts の checkIdTokenClaims で確かめること。
 */
export async function verifyIdToken(
  config: LineLoginConfig,
  input: { idToken: string; nonce: string | null },
): Promise<LineCallResult<VerifiedIdTokenClaims>> {
  const values: Record<string, string> = { id_token: input.idToken, client_id: config.channelId }
  if (input.nonce !== null) values['nonce'] = input.nonce
  const result = await call(VERIFY_ENDPOINT, form(values))
  if (!result.ok) return result
  const parsed = verifyResponseSchema.safeParse(result.body)
  if (!parsed.success) return { ok: false, error: '検証の応答を読み取れませんでした', status: null }
  return { ok: true, value: parsed.data }
}

const statelessTokenSchema = z.object({ access_token: z.string().min(1) })

/**
 * LINE ログインチャネルの鍵（ステートレス・15 分）を出す。
 *
 * LIFF アプリの作成に使う。15 分で自動的に無効になり、発行数の上限も無いため、
 * 保存も取り消しもしない（使い捨て）。
 */
export async function issueStatelessToken(config: LineLoginConfig): Promise<LineCallResult<string>> {
  const result = await call(
    STATELESS_TOKEN_ENDPOINT,
    form({
      grant_type: 'client_credentials',
      client_id: config.channelId,
      client_secret: config.channelSecret,
    }),
  )
  if (!result.ok) return result
  const parsed = statelessTokenSchema.safeParse(result.body)
  if (!parsed.success) return { ok: false, error: '鍵の応答を読み取れませんでした', status: null }
  return { ok: true, value: parsed.data.access_token }
}

const liffAppSchema = z.object({
  liffId: z.string(),
  view: z.object({ type: z.string(), url: z.string() }).passthrough(),
  description: z.string().optional(),
  scope: z.array(z.string()).optional(),
})
export type LiffApp = z.infer<typeof liffAppSchema>

/** このチャネルにある LIFF アプリの一覧。 */
export async function listLiffApps(config: LineLoginConfig): Promise<LineCallResult<LiffApp[]>> {
  const token = await issueStatelessToken(config)
  if (!token.ok) return token
  const result = await call(LIFF_APPS_ENDPOINT, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token.value}` },
  })
  // LIFF アプリが 1 つも無いとき、LINE は 404 を返す
  if (!result.ok && result.status === 404) return { ok: true, value: [] }
  if (!result.ok) return result
  const parsed = z.object({ apps: z.array(liffAppSchema) }).safeParse(result.body)
  if (!parsed.success) return { ok: false, error: 'LIFF の一覧を読み取れませんでした', status: null }
  return { ok: true, value: parsed.data.apps }
}

/**
 * LIFF アプリを作る。
 *
 * - view.type は full（画面いっぱい）。経費の申請フォームを縦に使うため
 * - scope に openid を入れる。ID トークンでログインするのに必須
 * - permanentLinkPattern=concat で、LIFF URL の後ろのパスをそのまま画面の行き先に使う
 *   （`https://liff.line.me/<ID>/expenses/new` → `<endpoint>/expenses/new`）
 * - botPrompt=normal で、まだ友だちでない人に友だち追加の選択肢を出す
 */
export async function createLiffApp(
  config: LineLoginConfig,
  input: { endpointUrl: string; description: string },
): Promise<LineCallResult<string>> {
  const token = await issueStatelessToken(config)
  if (!token.ok) return token
  const result = await call(LIFF_APPS_ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token.value}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      view: { type: 'full', url: input.endpointUrl },
      description: input.description,
      features: { qrCode: false },
      permanentLinkPattern: 'concat',
      scope: ['openid', 'profile'],
      botPrompt: 'normal',
    }),
  })
  if (!result.ok) return result
  const parsed = z.object({ liffId: z.string().min(1) }).safeParse(result.body)
  if (!parsed.success) return { ok: false, error: 'LIFF ID が返されませんでした', status: null }
  return { ok: true, value: parsed.data.liffId }
}
