/**
 * 構築ツール: 新しい会社の Company OS を、質問に答えるだけで立ち上げる。
 *
 *   npm run setup:company
 *
 * 【自動で行うこと】（構築手順書 第 2 部）
 *   1. Supabase に東京リージョンのプロジェクトを作る
 *   2. データベースを作る（all-migrations.sql）→ 確認（verify-setup.sql）
 *   3. 会社を登録する（create-organization.sql）と、障害の通知先・使う機能を設定する
 *   4. Supabase のキーを取り出す（画面からのコピーをしない）
 *   5. Vercel にプロジェクトを作り、環境変数を入れて公開する（公開 URL がずれたら直して作り直す）
 *   6. Supabase にログインの戻り先を設定し、Google ログインの値を表示して、導入先が貼ったかを確かめる
 *   7. 予約送信を 5 分ごとに動かす。LINE を使うなら Webhook の URL を LINE に登録する
 *   8. 公開した画面を開いて、公開キーが届き秘密キーが漏れていないことを確かめる
 *   9. 記録（秘密の値は含まない）を .setup/<識別子>-記録.md に書き出し、残りの画面の作業を値と一緒に表示する
 *
 * 【秘密の値の扱い】
 *   トークン・キーは画面に表示せず（入力も伏せ字）、ファイルにも保存しない。
 *   Supabase から取り出したキーは、そのまま Vercel に渡す（人がコピーしないので伏せ字の事故が起きない）。
 *   途中から再開するための記録（.setup/<識別子>.json）には、秘密でない値だけを残す。
 *
 * 【途中で止まったとき】
 *   同じコマンドをもう一度実行し、同じ識別子を答えると、済んだ手順を飛ばして続きから進む。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

import {
  buildEnvVars,
  failedChecks,
  fillOrganizationSql,
  fillScheduledSendingSql,
  inspectBundle,
  isValidEmail,
  isValidSlug,
  pickProductionDomain,
  pickSupabaseKeys,
  randomSecret,
  toVercelEnv,
  upsertSettingSql,
  vercelProjectName,
  type ApiKey,
} from './lib'

// npm run から実行するので、作業フォルダがリポジトリの一番上になる
const ROOT = process.cwd()
const STATE_DIR = path.join(ROOT, '.setup')
// 宛先の上書きは、このツール自体の動作確認（偽のサーバーを相手にする）のときだけ使う
const SUPABASE_API = process.env.SETUP_SUPABASE_API ?? 'https://api.supabase.com/v1'
const VERCEL_API = process.env.SETUP_VERCEL_API ?? 'https://api.vercel.com'
const REGION = 'ap-northeast-1' // 東京。あとから変えられない
const LINE_API = process.env.SETUP_LINE_API ?? 'https://api.line.me'

// ────────────────────────────────────────────── 画面への表示

const color = (code: number) => (text: string) => `\u001b[${code}m${text}\u001b[0m`
const bold = color(1)
const green = color(32)
const yellow = color(33)
const red = color(31)

function step(title: string): void {
  console.log(`\n${bold(`■ ${title}`)}`)
}
function ok(text: string): void {
  console.log(`  ${green('✔')} ${text}`)
}
function info(text: string): void {
  console.log(`  ${text}`)
}
function warn(text: string): void {
  console.log(`  ${yellow('!')} ${text}`)
}

class SetupError extends Error {}

// ────────────────────────────────────────────── 質問

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true })
let muted = false
// 伏せ字の入力のあいだは、打った文字を画面に出さない
const rlAny = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream }
const originalWrite = rlAny._writeToOutput.bind(rl)
rlAny._writeToOutput = (s: string) => {
  if (muted && !s.includes('\n')) return
  originalWrite(s)
}

// 入力は 1 行ずつ順に受け取る（貼り付けで複数行がまとめて届いても、取りこぼさない）
const buffered: string[] = []
const waiting: Array<{ resolve: (line: string) => void; reject: (e: Error) => void }> = []
let inputClosed = false
rl.on('line', (line) => {
  const next = waiting.shift()
  if (next) next.resolve(line.trim())
  else buffered.push(line.trim())
})
rl.on('close', () => {
  inputClosed = true
  for (const w of waiting.splice(0)) w.reject(new SetupError('入力が途中で終わりました'))
})

function question(prompt: string): Promise<string> {
  process.stdout.write(prompt)
  const line = buffered.shift()
  if (line !== undefined) return Promise.resolve(line)
  if (inputClosed) return Promise.reject(new SetupError('入力が途中で終わりました'))
  return new Promise((resolve, reject) => waiting.push({ resolve, reject }))
}

async function ask(label: string, opts: { def?: string; validate?: (v: string) => string | null } = {}) {
  for (;;) {
    const suffix = opts.def !== undefined && opts.def !== '' ? `（Enter で「${opts.def}」）` : ''
    const answer = (await question(`  ${label}${suffix}: `)) || opts.def || ''
    const problem = opts.validate?.(answer) ?? (answer === '' ? '入力してください' : null)
    if (problem === null) return answer
    console.log(`    ${red(problem)}`)
  }
}

async function askSecret(label: string, opts: { optional?: boolean; prefix?: string } = {}) {
  for (;;) {
    const pendingAnswer = question(`  ${label}（打った文字は表示されません）: `)
    muted = true
    const answer = await pendingAnswer
    muted = false
    process.stdout.write('\n')
    if (answer === '' && opts.optional) return ''
    if (answer === '') {
      console.log(`    ${red('入力してください')}`)
      continue
    }
    if (answer.includes('•')) {
      console.log(`    ${red('伏せ字（•）が混ざっています。画面の目のマークで表示してからコピーしてください')}`)
      continue
    }
    if (opts.prefix !== undefined && !answer.startsWith(opts.prefix)) {
      console.log(`    ${red(`「${opts.prefix}」で始まる値のはずです。貼るものを確かめてください`)}`)
      continue
    }
    return answer
  }
}

async function yesNo(label: string, def: boolean): Promise<boolean> {
  const answer = await ask(`${label}（はい = y ／ いいえ = n）`, {
    def: def ? 'y' : 'n',
    validate: (v) => (/^[yn]$/i.test(v) ? null : 'y か n で答えてください'),
  })
  return answer.toLowerCase() === 'y'
}

async function choose<T>(label: string, items: readonly T[], show: (item: T) => string): Promise<T> {
  if (items.length === 0) throw new SetupError(`${label}の候補が 1 つもありません`)
  if (items.length === 1) {
    info(`${label}: ${show(items[0] as T)}`)
    return items[0] as T
  }
  items.forEach((item, i) => info(`  ${i + 1}. ${show(item)}`))
  const answer = await ask(`${label}の番号`, {
    validate: (v) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= items.length ? null : '番号で答えてください'),
  })
  return items[Number(answer) - 1] as T
}

// ────────────────────────────────────────────── 途中から再開するための記録（秘密でない値だけ）

interface State {
  slug: string
  companyName: string
  legalName: string | null
  ownerEmail: string
  alertEmail: string
  builderEmail: string
  features: { performance: boolean; payslip: boolean; line: boolean }
  supabaseOrg?: string
  supabaseRef?: string
  supabaseUrl?: string
  databaseBuilt?: boolean
  organizationCreated?: boolean
  settingsApplied?: boolean
  vercelTeamId?: string
  vercelProjectId?: string
  vercelProjectName?: string
  githubRepo?: string
  appUrl?: string
  deployed?: boolean
  authConfigured?: boolean
  googleConfigured?: boolean
  scheduledSending?: boolean
  verified?: boolean
  /** 入れたことのある任意のキー（値は残さず、入れたかどうかだけ） */
  entered?: { resend?: boolean; resendWebhook?: boolean; line?: boolean; lineLogin?: boolean; ai?: boolean }
  lineWebhookSet?: boolean
}

async function loadState(slug: string): Promise<State | null> {
  const file = path.join(STATE_DIR, `${slug}.json`)
  if (!existsSync(file)) return null
  return JSON.parse(await readFile(file, 'utf8')) as State
}

async function saveState(state: State): Promise<void> {
  await mkdir(STATE_DIR, { recursive: true })
  await writeFile(path.join(STATE_DIR, `${state.slug}.json`), JSON.stringify(state, null, 2))
}

// ────────────────────────────────────────────── 通信

async function http<T>(url: string, init: RequestInit & { token: string }, what: string): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${init.token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const text = await res.text()
  if (!res.ok) {
    // 応答にキーが含まれることはないが、念のため長い英数字は伏せて出す
    const safe = text.replace(/(sb_(secret|publishable)_|sbp_|eyJ)[A-Za-z0-9._-]+/g, '［伏せました］').slice(0, 600)
    throw new SetupError(`${what}に失敗しました（${res.status}）: ${safe}`)
  }
  return (text === '' ? {} : JSON.parse(text)) as T
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ── Supabase

function supa<T>(token: string, method: string, p: string, what: string, body?: unknown) {
  return http<T>(`${SUPABASE_API}${p}`, { method, token, body: body === undefined ? null : JSON.stringify(body) }, what)
}

async function runSql<T = Record<string, unknown>>(token: string, ref: string, query: string, what: string) {
  return supa<T[]>(token, 'POST', `/projects/${ref}/database/query`, what, { query })
}

// ── Vercel

function vercel<T>(token: string, teamId: string, method: string, p: string, what: string, body?: unknown) {
  const sep = p.includes('?') ? '&' : '?'
  return http<T>(
    `${VERCEL_API}${p}${sep}teamId=${encodeURIComponent(teamId)}`,
    { method, token, body: body === undefined ? null : JSON.stringify(body) },
    what,
  )
}

// ────────────────────────────────────────────── 本体

async function main(): Promise<void> {
  if (!existsSync(path.join(ROOT, 'supabase/deploy/all-migrations.sql'))) {
    throw new SetupError('company-os のフォルダの中で実行してください（npm run setup:company）')
  }
  console.log(bold('\nCompany OS 構築ツール'))
  info('構築手順書 第 2 部の作業を、質問に答えるだけで進めます。途中で止まっても、もう一度実行すれば続きから進みます。')
  info('事前準備（第 1 部）が済んでいることを確かめてから始めてください。')

  // ── 0. 会社の情報（導入先から受け取った「ご記入シート A」）
  step('会社の情報（導入先のご記入シート A を見ながら答えてください）')
  const slug = await ask('会社の識別子（英小文字・数字・ハイフン。あとから変えられません）', {
    validate: (v) => (isValidSlug(v) ? null : '英小文字・数字・ハイフンで 2〜63 文字にしてください'),
  })
  let state = await loadState(slug)
  if (state !== null) {
    ok(`前回の続きから進めます（${state.companyName}）`)
  } else {
    const companyName = await ask('会社名（画面や請求書に出る名前）')
    const legalRaw = await ask('登記上の正式名称（会社名と同じなら Enter）', { def: '-', validate: () => null })
    const ownerEmail = await ask('最初のオーナーのメールアドレス（Google でログインするアドレス）', {
      validate: (v) => (isValidEmail(v) ? null : 'メールアドレスの形にしてください'),
    })
    const alertEmail = await ask('システムの異常のお知らせを受け取るメールアドレス（導入先）', {
      def: ownerEmail,
      validate: (v) => (isValidEmail(v) ? null : 'メールアドレスの形にしてください'),
    })
    const builderEmail = await ask('試しに送るメールの届け先（あなたのメールアドレス）', {
      validate: (v) => (isValidEmail(v) ? null : 'メールアドレスの形にしてください'),
    })
    const performance = await yesNo('実績管理を使いますか', false)
    const payslip = await yesNo('給与明細を使いますか', false)
    const line = await yesNo('LINE 通知を使いますか', false)
    state = {
      slug,
      companyName,
      legalName: legalRaw === '-' ? null : legalRaw,
      ownerEmail,
      alertEmail,
      builderEmail,
      features: { performance, payslip, line },
    }
    await saveState(state)
  }

  // ── トークン（毎回聞く。保存しない）
  step('作業用のトークン（構築手順書 第 4 章で作ったもの）')
  const supabaseToken = await askSecret('Supabase のアクセストークン', { prefix: 'sbp_' })
  const vercelToken = await askSecret('Vercel のトークン')

  // ── 1. Supabase プロジェクト
  step('Supabase: プロジェクトを作る（東京）')
  if (state.supabaseRef === undefined) {
    const orgs = await supa<Array<{ slug?: string; id: string; name: string }>>(supabaseToken, 'GET', '/organizations', '組織の一覧の取得')
    const org = await choose('導入先の Supabase の組織', orgs, (o) => `${o.name}`)
    const orgSlug = org.slug ?? org.id
    const body = { name: vercelProjectName(slug), organization_slug: orgSlug, db_pass: randomSecret(24) }
    let created: { ref?: string; id?: string; region?: string }
    try {
      created = await supa(supabaseToken, 'POST', '/projects', 'プロジェクトの作成', {
        ...body,
        region_selection: { type: 'specific', code: REGION },
      })
    } catch {
      // 古い形式の指定しか受け付けない場合
      created = await supa(supabaseToken, 'POST', '/projects', 'プロジェクトの作成', { ...body, region: REGION })
    }
    const ref = created.ref ?? created.id
    if (ref === undefined) throw new SetupError('作成したプロジェクトの番号が分かりませんでした')
    state.supabaseOrg = orgSlug
    state.supabaseRef = ref
    state.supabaseUrl = `https://${ref}.supabase.co`
    await saveState(state)
    ok(`プロジェクトを作りました（${ref}）`)
  } else {
    ok(`作成済み（${state.supabaseRef}）`)
  }
  const ref = state.supabaseRef as string

  info('使えるようになるまで待っています（数分かかります）…')
  for (let i = 0; ; i++) {
    const p = await supa<{ status?: string; region?: string }>(supabaseToken, 'GET', `/projects/${ref}`, 'プロジェクトの状態の取得')
    if (p.region !== undefined && !p.region.includes(REGION)) {
      throw new SetupError(
        `プロジェクトが東京以外（${p.region}）に作られました。Supabase の画面でこのプロジェクトを削除し、.setup/${slug}.json を消してからやり直してください`,
      )
    }
    if (p.status === 'ACTIVE_HEALTHY') break
    if (i > 80) throw new SetupError('10 分以上待っても使える状態になりません。Supabase の画面で状態を確かめてください')
    await sleep(8000)
  }
  ok('使える状態になりました（東京）')

  // ── 2. データベース
  step('Supabase: データベースを作る')
  if (!state.databaseBuilt) {
    const [exists] = await runSql<{ built: boolean }>(
      supabaseToken,
      ref,
      "select to_regclass('public.organizations') is not null as built",
      '状態の確認',
    )
    if (exists?.built) {
      ok('すでに作成済みでした')
    } else {
      const sql = await readFile(path.join(ROOT, 'supabase/deploy/all-migrations.sql'), 'utf8')
      await runSql(supabaseToken, ref, sql, 'データベースの作成')
      ok('データベースを作りました')
    }
    const rows = await runSql(
      supabaseToken,
      ref,
      await readFile(path.join(ROOT, 'supabase/deploy/verify-setup.sql'), 'utf8'),
      '作成結果の確認',
    )
    const failed = failedChecks(rows)
    if (failed.length > 0) throw new SetupError(`確認で問題が見つかりました:\n    ${failed.join('\n    ')}`)
    ok(`確認しました（${rows.length} 項目すべて OK）`)
    state.databaseBuilt = true
    await saveState(state)
  } else {
    ok('作成済み')
  }

  // ── 3. 会社の登録と、構築で入れる設定
  step('Supabase: 会社を登録する')
  if (!state.organizationCreated) {
    const [found] = await runSql<{ n: number }>(
      supabaseToken,
      ref,
      `select count(*)::int as n from public.organizations where slug = '${slug}'`,
      '会社の確認',
    )
    if ((found?.n ?? 0) > 0) {
      ok('登録済みでした')
    } else {
      const sql = fillOrganizationSql(
        await readFile(path.join(ROOT, 'supabase/deploy/create-organization.sql'), 'utf8'),
        { slug, name: state.companyName, legalName: state.legalName, ownerEmail: state.ownerEmail },
      )
      await runSql(supabaseToken, ref, sql, '会社の登録')
      ok(`${state.companyName} を登録しました（オーナー: ${state.ownerEmail}）`)
    }
    state.organizationCreated = true
    await saveState(state)
  } else {
    ok('登録済み')
  }
  if (!state.settingsApplied) {
    const statements = [
      upsertSettingSql(slug, 'alert_recipients', [state.alertEmail]),
      upsertSettingSql(slug, 'performance_enabled', state.features.performance),
      upsertSettingSql(slug, 'payslip_enabled', state.features.payslip),
      upsertSettingSql(slug, 'line_enabled', state.features.line),
    ]
    await runSql(supabaseToken, ref, statements.join('\n'), '会社設定の保存')
    state.settingsApplied = true
    await saveState(state)
  }
  ok('障害の通知先と、使う機能を設定しました')

  // ── 4. キー
  step('Supabase: キーを取り出す')
  let apiKeys = await supa<ApiKey[]>(supabaseToken, 'GET', `/projects/${ref}/api-keys?reveal=true`, 'キーの取得')
  let keys = pickSupabaseKeys(apiKeys)
  if (keys === null || keys.kind === 'legacy') {
    // 新しい形式のキーが無ければ作る（作れなければ旧形式で進める）
    try {
      for (const type of ['publishable', 'secret']) {
        if (!apiKeys.some((k) => (k.api_key ?? '').startsWith(`sb_${type}_`))) {
          await supa(supabaseToken, 'POST', `/projects/${ref}/api-keys`, 'キーの作成', { type, name: 'default' })
        }
      }
      apiKeys = await supa<ApiKey[]>(supabaseToken, 'GET', `/projects/${ref}/api-keys?reveal=true`, 'キーの取得')
      keys = pickSupabaseKeys(apiKeys)
    } catch {
      warn('新しい形式のキーを作れなかったため、旧形式のキーで進めます（どちらでも動きます）')
    }
  }
  if (keys === null) throw new SetupError('キーを取り出せませんでした。トークンの権限を確かめてください')
  ok(keys.kind === 'new' ? '公開キーと秘密キーを取り出しました（画面には出しません）' : '旧形式のキーを取り出しました')

  // ── 5. Vercel
  step('Vercel: プロジェクトを作って公開する')
  const cronSecret = randomSecret()
  const encryptionKey = randomSecret()
  const optional = await askOptionalServices(state)

  if (state.vercelProjectId === undefined) {
    const teams = await http<{ teams: Array<{ id: string; slug: string; name: string }> }>(
      `${VERCEL_API}/v2/teams`,
      { method: 'GET', token: vercelToken },
      'チームの一覧の取得',
    )
    if (teams.teams.length === 0) {
      throw new SetupError('Vercel のチームが見つかりません。導入先が Pro のチームを作り、あなたを招待しているか確かめてください')
    }
    const team = await choose('導入先の Vercel のチーム', teams.teams, (t) => `${t.name}（${t.slug}）`)
    const repo = await ask('導入先の GitHub のリポジトリ（「組織名/リポジトリ名」。第 8 章で作ったもの）', {
      validate: (v) => (/^[\w.-]+\/[\w.-]+$/.test(v) ? null : '「組織名/リポジトリ名」の形にしてください'),
    })
    const name = vercelProjectName(slug)
    const predictedUrl = `https://${name}.vercel.app`
    const env = buildEnvVars({
      supabaseUrl: state.supabaseUrl as string,
      keys,
      appUrl: predictedUrl,
      cronSecret,
      encryptionKey,
      mailSafeAddress: state.builderEmail,
      ...optional,
    })
    const project = await vercel<{ id: string; name: string }>(vercelToken, team.id, 'POST', '/v11/projects', 'プロジェクトの作成', {
      name,
      framework: 'nextjs',
      gitRepository: { type: 'github', repo },
      environmentVariables: toVercelEnv(env),
    })
    state.vercelTeamId = team.id
    state.vercelProjectId = project.id
    state.vercelProjectName = project.name
    state.githubRepo = repo
    state.appUrl = predictedUrl
    await saveState(state)
    ok(`プロジェクトを作り、環境変数を ${env.length} 個入れました`)
  } else {
    // 再開した場合は、秘密の値を作り直して入れ直す（前回の値はどこにも残していないため）
    const env = buildEnvVars({
      supabaseUrl: state.supabaseUrl as string,
      keys,
      appUrl: state.appUrl as string,
      cronSecret,
      encryptionKey,
      mailSafeAddress: state.builderEmail,
      ...optional,
    }).filter((v) => !(v.key === 'ENCRYPTION_KEY' && state?.deployed))
    // 公開後に暗号化の鍵を変えると、保存済みのデータが読めなくなるので入れ直さない
    await vercel(vercelToken, state.vercelTeamId as string, 'POST', `/v10/projects/${state.vercelProjectId}/env?upsert=true`, '環境変数の更新', toVercelEnv(env))
    state.scheduledSending = false // CRON_SECRET を入れ直したので、予約送信の設定もやり直す
    ok('作成済みのプロジェクトに、環境変数を入れ直しました')
  }

  const entered = state.entered ?? {}
  if (optional.resendApiKey !== undefined) entered.resend = true
  if (optional.resendWebhookSecret !== undefined) entered.resendWebhook = true
  if (optional.lineChannelAccessToken !== undefined) entered.line = true
  if (optional.lineLoginChannelId !== undefined) entered.lineLogin = true
  if (optional.aiApiKey !== undefined) entered.ai = true
  state.entered = entered
  await saveState(state)

  const appUrl = await deploy(vercelToken, state)
  state.appUrl = appUrl
  state.deployed = true
  await saveState(state)
  ok(`公開しました: ${bold(appUrl)}`)

  // ── 6. ログインの戻り先・Google ログイン
  step('Supabase: ログインの設定')
  await supa(supabaseToken, 'PATCH', `/projects/${ref}/config/auth`, 'ログインの戻り先の設定', {
    site_url: appUrl,
    uri_allow_list: `${appUrl}/auth/callback`,
  })
  ok('ログインの戻り先を設定しました')

  if (!state.googleConfigured) {
    // Google のクライアント シークレットは導入先が Supabase の画面に直接貼る（構築する人が受け取らない）
    const host = new URL(appUrl).host
    info('導入先に Google Cloud の画面を共有してもらい、次の値で同意画面とクライアントを作ってもらいます（構築手順書 第 10 章）:')
    info(`  アプリのホームページ          : ${appUrl}/about`)
    info(`  プライバシーポリシー          : ${appUrl}/privacy`)
    info(`  承認済みドメイン              : ${host}`)
    info(`  承認済みのリダイレクト URI    : ${state.supabaseUrl}/auth/v1/callback`)
    info('できたクライアント ID とシークレットは、導入先に Supabase の')
    info(`  https://supabase.com/dashboard/project/${ref}/auth/providers → Google に貼って有効にしてもらいます。`)
    const done = await yesNo('Google の設定が済みましたか（後で行うなら n）', true)
    if (done) {
      const auth = await supa<{ external_google_enabled?: boolean }>(supabaseToken, 'GET', `/projects/${ref}/config/auth`, 'ログイン設定の確認')
      if (auth.external_google_enabled === true) {
        state.googleConfigured = true
        await saveState(state)
        ok('Google ログインが有効になっていることを確かめました')
      } else {
        warn('Supabase で Google が有効になっていません。導入先の画面で「Enable」と「Save」を確かめ、このツールをもう一度実行してください')
      }
    } else {
      warn('Google ログインはまだです。済んだら、このツールをもう一度実行すると確認から続けられます')
    }
  } else {
    ok('Google ログインは設定済み')
  }

  // ── 7. 予約送信
  step('Supabase: 予約送信を 5 分ごとに動かす')
  const sending = fillScheduledSendingSql(
    await readFile(path.join(ROOT, 'supabase/deploy/enable-scheduled-sending.sql'), 'utf8'),
    appUrl,
    cronSecret,
  )
  await runSql(supabaseToken, ref, sending, '予約送信の設定')
  state.scheduledSending = true
  await saveState(state)
  ok('設定しました')

  // ── 7-2. LINE の Webhook（LINE のトークンを入れたときだけ）
  let lineWebhook: 'done' | 'failed' | 'skipped' = 'skipped'
  if (optional.lineChannelAccessToken !== undefined) {
    step('LINE: お知らせの受け口（Webhook）を登録する')
    lineWebhook = await setLineWebhook(optional.lineChannelAccessToken, `${appUrl}/api/webhooks/line`)
    state.lineWebhookSet = lineWebhook === 'done'
    await saveState(state)
  }

  // ── 8. 確認
  step('確認')
  const secretValue = keys.kind === 'new' ? keys.secret : keys.serviceRole
  const rest = await fetch(`${state.supabaseUrl}/rest/v1/organizations?select=slug`, {
    headers: { apikey: secretValue, Authorization: `Bearer ${secretValue}` },
  })
  if (!rest.ok) throw new SetupError(`秘密キーでデータベースに入れませんでした（${rest.status}）`)
  ok('秘密キーでデータベースに入れることを確かめました')

  const loginHtml = await (await fetch(`${appUrl}/login`)).text()
  const scripts = [...loginHtml.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => new URL(m[1] as string, appUrl).toString())
  let js = ''
  for (const src of scripts) js += await (await fetch(src)).text()
  const bundle = inspectBundle(js)
  if (bundle.secretLeaked) {
    throw new SetupError('画面のプログラムに秘密キーが含まれています。Supabase で秘密キーを作り直し、開発元に連絡してください')
  }
  if (!bundle.hasPublicKey) throw new SetupError('画面のプログラムに公開キーが届いていません。Vercel の環境変数を確かめてください')
  ok('公開キーが届き、秘密キーが漏れていないことを確かめました')
  state.verified = true
  await saveState(state)

  // ── 9. 記録
  const recordFile = path.join(STATE_DIR, `${slug}-記録.md`)
  await writeFile(
    recordFile,
    [
      `# 構築の記録: ${state.companyName}`,
      '',
      '秘密の値（キー・トークン・パスワード）は含みません。',
      '',
      '| 項目 | 値 |',
      '|---|---|',
      `| 会社名 | ${state.companyName} |`,
      `| 識別子 | ${slug} |`,
      `| オーナー | ${state.ownerEmail} |`,
      `| 障害の通知先 | ${state.alertEmail} |`,
      `| 公開 URL | ${appUrl} |`,
      `| Supabase | ${state.supabaseUrl}（東京） |`,
      `| Vercel | ${state.vercelProjectName} |`,
      `| GitHub | ${state.githubRepo ?? ''} |`,
      `| 元本の VERSION | ${existsSync(path.join(ROOT, 'VERSION')) ? (await readFile(path.join(ROOT, 'VERSION'), 'utf8')).trim() : ''} |`,
      `| Google ログイン | ${state.googleConfigured ? '設定済み' : '未設定'} |`,
      `| 使う機能 | 実績管理: ${state.features.performance ? '使う' : '使わない'} ／ 給与明細: ${state.features.payslip ? '使う' : '使わない'} ／ LINE: ${state.features.line ? '使う' : '使わない'} |`,
      `| 構築日 | ${new Date().toLocaleDateString('ja-JP')} |`,
      '',
    ].join('\n'),
  )

  console.log(`\n${green(bold('構築ツールの作業が終わりました。'))}`)
  info(`公開 URL: ${bold(appUrl)}`)
  info(`記録: ${recordFile}`)
  printRemaining(state, appUrl)
  info('続きは構築手順書の 第 11 章（オーナーでのログインの確認）からです。')
  if (!state.googleConfigured) warn('Google ログインがまだです。第 10 章を済ませてから、このツールをもう一度実行してください')
}

/** 任意の機能のキーを聞く（使わないものは Enter で飛ばす）。 */
async function askOptionalServices(state: State) {
  const out: {
    resendApiKey?: string
    resendWebhookSecret?: string
    lineChannelSecret?: string
    lineChannelAccessToken?: string
    lineLoginChannelId?: string
    lineLoginChannelSecret?: string
    aiProvider?: 'openai' | 'anthropic'
    aiApiKey?: string
    aiModel?: string
  } = {}
  info('使う機能のキーを入れます。使わないもの・後で入れるものは Enter で飛ばせます。')
  if (state.appUrl === undefined) {
    info('公開 URL が決まってから作るもの（Resend の Webhook・LINE ログイン）は、1 回目は飛ばしてください。')
  } else {
    info(`公開 URL: ${state.appUrl}`)
  }
  const resend = await askSecret('メール送信（Resend）の API キー（re_ で始まる）', { optional: true, prefix: 're_' })
  if (resend !== '') out.resendApiKey = resend
  const whsec = await askSecret('Resend の Webhook の Signing Secret（whsec_ で始まる）', { optional: true, prefix: 'whsec_' })
  if (whsec !== '') out.resendWebhookSecret = whsec
  if (state.features.line) {
    const secret = await askSecret('LINE（Messaging API）のチャネルシークレット', { optional: true })
    const token = secret === '' ? '' : await askSecret('LINE（Messaging API）のチャネルアクセストークン（長期）')
    if (secret !== '' && token !== '') {
      out.lineChannelSecret = secret
      out.lineChannelAccessToken = token
    }
    const loginId = await ask('LINE ログインのチャネル ID（数字。使わない・後でなら Enter）', {
      def: '-',
      validate: (v) => (v === '-' || /^\d+$/.test(v) ? null : '数字だけを入れてください'),
    })
    if (loginId !== '-') {
      const loginSecret = await askSecret('LINE ログインのチャネルシークレット')
      out.lineLoginChannelId = loginId
      out.lineLoginChannelSecret = loginSecret
    }
  }
  const ai = await ask('領収書の AI 読み取り（openai ／ anthropic ／ 使わないなら Enter）', {
    def: '-',
    validate: (v) => (['-', 'openai', 'anthropic'].includes(v) ? null : 'openai か anthropic か Enter'),
  })
  if (ai === 'openai' || ai === 'anthropic') {
    out.aiProvider = ai
    out.aiApiKey = await askSecret(ai === 'openai' ? 'OpenAI の API キー' : 'Anthropic の API キー')
    out.aiModel = await ask('使うモデルの名前（画像を読めるもの。各社の最新の一覧で確かめる）')
  }
  return out
}

/** LINE の Webhook の URL を登録し、LINE からの試しの送信が届くか確かめる。 */
async function setLineWebhook(token: string, endpoint: string): Promise<'done' | 'failed'> {
  try {
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const put = await fetch(`${LINE_API}/v2/bot/channel/webhook/endpoint`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ endpoint }),
    })
    if (!put.ok) throw new Error(`登録で ${put.status}`)
    const test = await fetch(`${LINE_API}/v2/bot/channel/webhook/test`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ endpoint }),
    })
    const result = (await test.json().catch(() => ({}))) as { success?: boolean; reason?: string }
    if (!test.ok || result.success !== true) throw new Error(`試しの送信で ${result.reason ?? test.status}`)
    ok(`登録し、LINE から届くことを確かめました（${endpoint}）`)
    return 'done'
  } catch (error) {
    warn(`自動で登録できませんでした（${error instanceof Error ? error.message : String(error)}）。構築手順書 12-3 の手作業で登録してください`)
    return 'failed'
  }
}

/** ツールでは済ませられない、各サービスの画面での作業を、貼る値と一緒に表示する。 */
function printRemaining(state: State, appUrl: string): void {
  const e = state.entered ?? {}
  const items: string[] = []
  if (e.resend === true) {
    items.push('Resend の送信元ドメインの認証と、本番の送信への切り替え（構築手順書 12-1）')
    if (e.resendWebhook !== true) {
      items.push(`Resend の Webhook（12-2）: Endpoint URL = ${appUrl}/api/webhooks/resend → 出た Signing Secret を、このツールをもう一度実行して入れる`)
    }
  }
  if (state.features.line) {
    if (e.line !== true) items.push('LINE（Messaging API）のチャネルシークレットとトークンを、このツールをもう一度実行して入れる（12-3）')
    else if (state.lineWebhookSet !== true) items.push(`LINE の Webhook URL を手で登録する（12-3）: ${appUrl}/api/webhooks/line`)
    items.push('LINE の友だち追加の URL を、アプリの「設定 → 会社情報」の LINE 欄に貼る（12-3）')
    if (e.lineLogin !== true) {
      items.push(`LINE ログイン（使う場合。12-4）: コールバック URL = ${appUrl}/auth/line/callback → チャネル ID とシークレットを、このツールをもう一度実行して入れる`)
    } else {
      items.push(`LINE ログイン（12-4）: ${appUrl}/settings/line/setup で「LIFF アプリを作る」→「接続を確認する」`)
    }
  }
  if (items.length === 0) return
  step('このあと画面で行う作業')
  for (const item of items) info(`・${item}`)
}

/**
 * 本番に公開する。公開 URL が予想（<プロジェクト名>.vercel.app）と違ったら、
 * NEXT_PUBLIC_APP_URL を直してもう一度公開する（画面に焼き込まれる値なので、作り直しが要る）。
 */
async function deploy(token: string, state: State): Promise<string> {
  const teamId = state.vercelTeamId as string
  const projectId = state.vercelProjectId as string

  const project = await vercel<{ name: string; link?: { repoId?: number | string; productionBranch?: string } }>(
    token,
    teamId,
    'GET',
    `/v9/projects/${projectId}`,
    'プロジェクトの取得',
  )
  if (project.link?.repoId === undefined) {
    throw new SetupError(
      'Vercel と GitHub のリポジトリがつながっていません。導入先の GitHub の組織に Vercel のアプリが入っているか、リポジトリへのアクセスが許可されているかを確かめてください（導入前のご準備のお願い 第 3 章の Vercel の③）',
    )
  }

  const run = async (): Promise<void> => {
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
        gitSource: { type: 'github', repoId: String(project.link?.repoId), ref: project.link?.productionBranch ?? 'main' },
      },
    )
    info('作っています（3〜5 分かかります）…')
    for (let i = 0; ; i++) {
      const d = await vercel<{ readyState?: string; errorMessage?: string }>(token, teamId, 'GET', `/v13/deployments/${created.id}`, '公開の状態の取得')
      if (d.readyState === 'READY') return
      if (d.readyState === 'ERROR' || d.readyState === 'CANCELED') {
        throw new SetupError(`公開に失敗しました: ${d.errorMessage ?? d.readyState}。Vercel の画面の Deployments でログを確かめてください`)
      }
      if (i > 120) throw new SetupError('15 分以上たっても終わりません。Vercel の画面で状態を確かめてください')
      await sleep(7000)
    }
  }

  await run()
  const domains = await vercel<{ domains: Array<{ name: string }> }>(token, teamId, 'GET', `/v9/projects/${projectId}/domains`, 'ドメインの取得')
  const domain = pickProductionDomain(domains.domains.map((d) => d.name))
  if (domain === null) throw new SetupError('公開 URL が分かりませんでした。Vercel の画面で確かめてください')
  const actual = `https://${domain}`
  if (actual !== state.appUrl) {
    info(`公開 URL が ${actual} になったので、設定を直してもう一度作ります…`)
    await vercel(token, teamId, 'POST', `/v10/projects/${projectId}/env?upsert=true`, '環境変数の更新', [
      { key: 'NEXT_PUBLIC_APP_URL', value: actual, type: 'encrypted', target: ['production', 'preview', 'development'] },
    ])
    state.appUrl = actual
    await saveState(state)
    await run()
  }
  return actual
}

main()
  .catch((error: unknown) => {
    console.log(`\n${red(bold('止まりました'))}`)
    const message =
      error instanceof SetupError
        ? error.message
        : error instanceof TypeError && error.message === 'fetch failed'
          ? `通信できませんでした（${String((error as { cause?: unknown }).cause ?? '')}）。インターネットにつながっているか確かめてください`
          : String(error)
    console.log(`  ${message}`)
    console.log('  原因を直してから、もう一度 npm run setup:company を実行すると、続きから進みます。')
    process.exitCode = 1
  })
  .finally(() => rl.close())
