/**
 * 構築ツールが話しかける外部のサービス（Supabase・Vercel・GitHub・LINE・Resend）。
 *
 * どれも、構築する人のトークン（または導入先のキー）を引数で受け取り、ファイルには残さない。
 * 失敗したときは SetupError に「何をしようとして、何と言われたか」を入れて投げる。
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { info, SetupError } from './io'
import { pickProductionDomain, type DnsRecord } from './lib'

// npm run から実行するので、作業フォルダがリポジトリの一番上になる
export const ROOT = process.cwd()
export const STATE_DIR = path.join(ROOT, '.setup')
// 宛先の上書きは、このツール自体の動作確認（偽のサーバーを相手にする）のときだけ使う
const SUPABASE_API = process.env.SETUP_SUPABASE_API ?? 'https://api.supabase.com/v1'
const VERCEL_API = process.env.SETUP_VERCEL_API ?? 'https://api.vercel.com'
const LINE_API = process.env.SETUP_LINE_API ?? 'https://api.line.me'
const LINE_DATA_API = process.env.SETUP_LINE_DATA_API ?? 'https://api-data.line.me'
const RESEND_API = process.env.SETUP_RESEND_API ?? 'https://api.resend.com'

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ────────────────────────────────────────────── 途中から再開するための記録（秘密でない値だけ）

export interface State {
  slug: string
  companyName: string
  legalName: string | null
  ownerEmail: string
  alertEmail: string
  builderEmail: string
  features: { performance: boolean; payslip: boolean; line: boolean; mail?: boolean }
  /** 使っていない（2026-11-09 に役職は鍵の無い標準の機能になった。046・ADR 0032）。以前の状態ファイルを読めるように残す */
  customRoles?: boolean
  /** 使っていない（同上） */
  customRolesLicensedAt?: string
  supabaseOrg?: string
  supabaseRef?: string
  supabaseUrl?: string
  organizationId?: string
  databaseBuilt?: boolean
  organizationCreated?: boolean
  settingsApplied?: boolean
  vercelTeamId?: string
  vercelProjectId?: string
  vercelProjectName?: string
  githubRepo?: string
  appUrl?: string
  deployed?: boolean
  /** 以前の Google ログインの設定の記録。いまは使わない（古い記録ファイルを読めるように残す） */
  googleConfigured?: boolean
  scheduledSending?: boolean
  verified?: boolean
  /** 入れたことのある任意のキー（値は残さず、入れたかどうかだけ） */
  entered?: { resend?: boolean; resendWebhook?: boolean; line?: boolean; lineLogin?: boolean; ai?: boolean }
  lineWebhookSet?: boolean
  lineFriendUrl?: string
  lineLiffId?: string
  lineRichMenuId?: string
  lineLoginEnabled?: boolean
  mailDomain?: string
  resendDomainId?: string
  resendWebhookId?: string
  mailLive?: boolean
}

export async function loadState(slug: string): Promise<State | null> {
  const file = path.join(STATE_DIR, `${slug}.json`)
  if (!existsSync(file)) return null
  return JSON.parse(await readFile(file, 'utf8')) as State
}

export async function saveState(state: State): Promise<void> {
  await mkdir(STATE_DIR, { recursive: true })
  await writeFile(path.join(STATE_DIR, `${state.slug}.json`), JSON.stringify(state, null, 2))
}

// ────────────────────────────────────────────── 通信

function masked(text: string): string {
  // 応答にキーが含まれることはないが、念のため秘密の値の形のものは伏せて出す
  return text.replace(/(sb_(secret|publishable)_|sbp_|re_|whsec_|eyJ)[A-Za-z0-9._-]+/g, '［伏せました］').slice(0, 600)
}

export async function http<T>(
  url: string,
  init: { method: string; token: string; body?: unknown; raw?: BodyInit; contentType?: string },
  what: string,
): Promise<T> {
  // 応答が返らないまま止まって見えることがないよう、2 分で打ち切る（SQL の実行やキーの作成でも 2 分あれば足りる）
  let res: Response
  try {
    res = await fetch(url, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${init.token}`,
        'Content-Type': init.contentType ?? 'application/json',
      },
      body: init.raw ?? (init.body === undefined ? null : JSON.stringify(init.body)),
      signal: AbortSignal.timeout(120_000),
    })
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new SetupError(`${what}の応答が 2 分以上ありませんでした。もう一度実行すると、続きから進みます`)
    }
    throw error
  }
  const text = await res.text()
  if (!res.ok) throw new SetupError(`${what}に失敗しました（${res.status}）: ${masked(text)}`)
  return (text === '' ? {} : JSON.parse(text)) as T
}

// ── Supabase

export function supa<T>(token: string, method: string, p: string, what: string, body?: unknown) {
  return http<T>(`${SUPABASE_API}${p}`, { method, token, body }, what)
}

export function runSql<T = Record<string, unknown>>(token: string, ref: string, query: string, what: string) {
  return supa<T[]>(token, 'POST', `/projects/${ref}/database/query`, what, { query, read_only: false })
}

// ── Vercel（teamId が空なら個人のアカウント）

export function vercel<T>(token: string, teamId: string, method: string, p: string, what: string, body?: unknown) {
  const sep = p.includes('?') ? '&' : '?'
  const scope = teamId === '' ? '' : `${sep}teamId=${encodeURIComponent(teamId)}`
  return http<T>(`${VERCEL_API}${p}${scope}`, { method, token, body }, what)
}

export async function vercelTeams(token: string) {
  const res = await http<{ teams: Array<{ id: string; slug: string; name: string }> }>(
    `${VERCEL_API}/v2/teams`,
    { method: 'GET', token },
    'チームの一覧の取得',
  )
  return res.teams
}

/** 本番に公開し、終わるまで待つ。公開 URL（https://…vercel.app）を返す。 */
export async function deployProduction(token: string, teamId: string, projectId: string): Promise<string> {
  // 環境変数を書き換えた直後に作り始めると、反映が間に合わないおそれがあるため、念のため少し待ってから作る。
  await sleep(20000)
  const project = await vercel<{ name: string; link?: { repoId?: number | string; productionBranch?: string } }>(
    token,
    teamId,
    'GET',
    `/v9/projects/${projectId}`,
    'プロジェクトの取得',
  )
  if (project.link?.repoId === undefined) {
    throw new SetupError(
      'Vercel と GitHub のリポジトリがつながっていません。導入先が Vercel と GitHub をつなぐときに' +
        '「All repositories」を許可しているかを確かめてください（導入前のご準備のお願い 第 3 章）',
    )
  }
  const created = await vercel<{ id: string }>(
    token,
    teamId,
    'POST',
    '/v13/deployments?forceNew=1&skipAutoDetectionConfirmation=1',
    '公開の開始',
    {
      name: project.name,
      project: projectId,
      target: 'production',
      gitSource: { type: 'github', repoId: String(project.link.repoId), ref: project.link.productionBranch ?? 'main' },
    },
  )
  info('アプリを作っています（3〜5 分）…')
  for (let i = 0; ; i++) {
    const d = await vercel<{ readyState?: string; errorMessage?: string }>(
      token,
      teamId,
      'GET',
      `/v13/deployments/${created.id}`,
      '公開の状態の取得',
    )
    if (d.readyState === 'READY') break
    if (d.readyState === 'ERROR' || d.readyState === 'CANCELED') {
      throw new SetupError(`公開に失敗しました: ${d.errorMessage ?? d.readyState}。Vercel の画面の Deployments でログを確かめてください`)
    }
    if (i > 120) throw new SetupError('15 分以上たっても終わりません。Vercel の画面で状態を確かめてください')
    await sleep(7000)
  }
  const domain = await productionDomain(token, teamId, projectId)
  if (domain === null) throw new SetupError('公開 URL が分かりませんでした。Vercel の画面で確かめてください')
  return `https://${domain}`
}

export async function productionDomain(token: string, teamId: string, projectId: string): Promise<string | null> {
  const domains = await vercel<{ domains?: Array<{ name: string }> }>(
    token,
    teamId,
    'GET',
    `/v9/projects/${projectId}/domains`,
    'ドメインの取得',
  )
  return pickProductionDomain((domains.domains ?? []).map((d) => d.name))
}

// ── GitHub（構築する人の gh のログインを使う。トークンは扱わない）

const exec = promisify(execFile)

async function gh(args: string[]): Promise<string> {
  const { stdout } = await exec('gh', args, { cwd: ROOT })
  return stdout.trim()
}

/** gh が入っていて、ログイン済みか。 */
export async function ghReady(): Promise<boolean> {
  try {
    await exec('gh', ['auth', 'status'], { cwd: ROOT })
    return true
  } catch {
    return false
  }
}

export async function ghOrganizations(): Promise<string[]> {
  const out = await gh(['api', 'user/orgs', '--jq', '.[].login'])
  return out === '' ? [] : out.split('\n')
}

export async function ghRepoExists(repo: string): Promise<boolean> {
  try {
    await gh(['repo', 'view', repo, '--json', 'name'])
    return true
  } catch {
    return false
  }
}

/** 元本（テンプレート）から非公開のリポジトリを作る。 */
export async function ghCreateFromTemplate(repo: string, template: string): Promise<void> {
  try {
    await gh(['repo', 'create', repo, '--private', '--template', template])
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n').slice(-3).join(' ') : String(error)
    throw new SetupError(
      `GitHub のリポジトリを作れませんでした（${detail}）。導入先の組織に招待されているか、` +
        '組織の設定でメンバーがリポジトリを作れるかを確かめてください',
    )
  }
}

export async function gitOrigin(): Promise<string> {
  const { stdout } = await exec('git', ['remote', 'get-url', 'origin'], { cwd: ROOT })
  return stdout.trim()
}

// ── LINE（Messaging API のトークン、または LINE ログインのチャネル）

export function lineBot<T>(token: string, method: string, p: string, what: string, body?: unknown) {
  return http<T>(`${LINE_API}${p}`, { method, token, body }, what)
}

/** Webhook の URL を登録し、LINE からの試しの送信が届くか確かめる。 */
export async function lineSetWebhook(token: string, endpoint: string): Promise<void> {
  await lineBot(token, 'PUT', '/v2/bot/channel/webhook/endpoint', 'Webhook の登録', { endpoint })
  const test = await lineBot<{ success?: boolean; reason?: string }>(
    token,
    'POST',
    '/v2/bot/channel/webhook/test',
    'Webhook の試しの送信',
    { endpoint },
  )
  if (test.success !== true) throw new SetupError(`LINE からの試しの送信が届きませんでした（${test.reason ?? '理由不明'}）`)
}

/** 公式アカウントの ID（@…）と、トーク一覧に出る名前 */
export async function lineBotInfo(token: string): Promise<{ basicId: string; displayName: string | null }> {
  const bot = await lineBot<{ basicId?: string; displayName?: string }>(token, 'GET', '/v2/bot/info', '公式アカウントの情報の取得')
  if (!bot.basicId) throw new SetupError('公式アカウントの ID を読み取れませんでした')
  return { basicId: bot.basicId, displayName: bot.displayName ?? null }
}

/** リッチメニューを作って画像を付け、全員の既定にする。前に作ったものがあれば消す。 */
export async function lineReplaceRichMenu(
  token: string,
  body: unknown,
  imageFile: string,
  previousId: string | undefined,
): Promise<string> {
  const created = await lineBot<{ richMenuId: string }>(token, 'POST', '/v2/bot/richmenu', 'リッチメニューの作成', body)
  const image = await readFile(path.join(ROOT, 'assets/line', imageFile))
  await http(
    `${LINE_DATA_API}/v2/bot/richmenu/${created.richMenuId}/content`,
    { method: 'POST', token, raw: new Uint8Array(image), contentType: 'image/png' },
    'リッチメニューの画像の登録',
  )
  await lineBot(token, 'POST', `/v2/bot/user/all/richmenu/${created.richMenuId}`, 'リッチメニューの設定')
  if (previousId !== undefined && previousId !== created.richMenuId) {
    await lineBot(token, 'DELETE', `/v2/bot/richmenu/${previousId}`, '古いリッチメニューの削除').catch(() => undefined)
  }
  return created.richMenuId
}

/** LINE ログインのチャネルで、LIFF アプリを作る（同じ行き先のものがあればそれを使う）。 */
export async function lineEnsureLiff(
  channelId: string,
  channelSecret: string,
  endpointUrl: string,
  description: string,
): Promise<string> {
  const res = await fetch(`${LINE_API}/oauth2/v3/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: channelId, client_secret: channelSecret }),
  })
  if (!res.ok) {
    throw new SetupError(`LINE ログインのチャネルの ID かシークレットが違うようです（${res.status}）。LINE ログインのチャネルの値か確かめてください`)
  }
  const { access_token: token } = (await res.json()) as { access_token: string }
  const list = await fetch(`${LINE_API}/liff/v1/apps`, { headers: { Authorization: `Bearer ${token}` } })
  if (list.ok) {
    const apps = ((await list.json()) as { apps?: Array<{ liffId: string; view: { url: string } }> }).apps ?? []
    const same = apps.find((a) => a.view.url === endpointUrl)
    if (same) return same.liffId
  } else if (list.status !== 404) {
    throw new SetupError(`LIFF の一覧を読めませんでした（${list.status}）`)
  }
  const created = await http<{ liffId: string }>(
    `${LINE_API}/liff/v1/apps`,
    {
      method: 'POST',
      token,
      // 内容は src/modules/line/login-provider.ts の createLiffApp と同じ
      body: {
        view: { type: 'full', url: endpointUrl },
        description: description.slice(0, 60),
        features: { qrCode: false },
        permanentLinkPattern: 'concat',
        scope: ['openid', 'profile'],
        botPrompt: 'normal',
      },
    },
    'LIFF アプリの作成',
  )
  return created.liffId
}

// ── Resend

export function resend<T>(key: string, method: string, p: string, what: string, body?: unknown) {
  return http<T>(`${RESEND_API}${p}`, { method, token: key, body }, what)
}

export interface ResendDomain {
  id: string
  name: string
  status?: string
  records?: DnsRecord[]
}

/** 送信元のドメインを作る（すでにあればそれを返す）。東京で送る。 */
export async function resendEnsureDomain(key: string, name: string): Promise<ResendDomain> {
  const list = await resend<{ data?: ResendDomain[] }>(key, 'GET', '/domains', 'ドメインの一覧の取得')
  const found = (list.data ?? []).find((d) => d.name === name)
  if (found) return resend<ResendDomain>(key, 'GET', `/domains/${found.id}`, 'ドメインの取得')
  return resend<ResendDomain>(key, 'POST', '/domains', 'ドメインの作成', { name, region: 'ap-northeast-1' })
}

/** 配信結果の Webhook を作り、署名の秘密の値を返す（画面には出さない）。受信の取り込み（email.received）は外した（ADR 0034） */
export async function resendCreateWebhook(key: string, endpoint: string): Promise<{ id: string; secret: string }> {
  const created = await resend<{ id: string; signing_secret?: string }>(key, 'POST', '/webhooks', 'Webhook の作成', {
    endpoint,
    events: ['email.delivered', 'email.bounced', 'email.complained'],
  })
  if (!created.signing_secret) throw new SetupError('Webhook の署名の値が返されませんでした')
  return { id: created.id, secret: created.signing_secret }
}
