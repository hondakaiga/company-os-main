/**
 * 構築ツール: 新しい会社の Company OS を、質問に答えるだけで立ち上げる。
 *
 *   npm run setup:company
 *
 * 【進め方】（構築手順書 第 9 章）
 *   1. 質問をすべて最初に済ませる（会社の情報・トークン・導入先のアカウント・使う機能のキー）
 *   2. GitHub のリポジトリと Supabase のプロジェクトを作る
 *   3. 残りを進める
 *        データベースの作成と確認 → 会社の登録と設定 → キーの取り出し →
 *        Vercel のプロジェクト作成と公開 → ログインの戻り先 → 予約送信 →
 *        メール（Resend のドメイン・受け取りの Webhook）→
 *        LINE（Webhook・友だち追加の URL・LIFF・リッチメニュー）→ 公開した画面の検査
 *   4. LINE ログインのコールバックを確かめ、記録と、メールの DNS の設定値と、残りの作業を表示する
 *
 * 【ログインについて】
 *   ログインはメールアドレスに届くコード（と、使う会社は LINE）で行う（ADR 0016）。
 *   Google のログインは使わないため、Google Cloud の設定は無い（2026-10-22 利用者の決定）。
 *
 * 【秘密の値の扱い】
 *   トークン・キーは画面に表示せず（入力も伏せ字）、ファイルにも保存しない。
 *   Supabase のキー・Resend の署名の値は、取り出してそのまま Vercel に渡す（人がコピーしない）。
 *   途中から再開するための記録（.setup/<識別子>.json）には、秘密でない値だけを残す。
 *
 * 【途中で止まったとき】
 *   同じコマンドをもう一度実行し、同じ識別子を答えると、済んだ手順を飛ばして続きから進む。
 */

import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import {
  ask,
  askOptional,
  askSecret,
  bold,
  choose,
  closeInput,
  green,
  info,
  loadPresets,
  ok,
  reportFailure,
  SetupError,
  step,
  warn,
  yesNo,
} from './io'
import {
  buildEnvVars,
  failedChecks,
  fillOrganizationSql,
  fillScheduledSendingSql,
  formatDnsRecords,
  inspectBundle,
  isValidEmail,
  isValidSlug,
  LINE_ACCOUNT_NAME,
  lineFriendUrl,
  liffEndpointUrl,
  parseGithubRemote,
  pickSupabaseKeys,
  randomSecret,
  richMenuSpec,
  toVercelEnv,
  upsertSettingSql,
  vercelProjectName,
  type ApiKey,
  type DnsRecord,
} from './lib'
import {
  deployProduction,
  ghCreateFromTemplate,
  ghOrganizations,
  ghReady,
  ghRepoExists,
  gitOrigin,
  lineBotInfo,
  lineEnsureLiff,
  lineReplaceRichMenu,
  lineSetWebhook,
  loadState,
  productionDomain,
  resendCreateWebhook,
  resendEnsureDomain,
  ROOT,
  runSql,
  saveState,
  sleep,
  STATE_DIR,
  supa,
  vercel,
  vercelTeams,
  type State,
} from './services'
import { hasSigningKey, licenseInsertSql, signLicense, SIGNING_KEY_PATH } from '../license/sign'

const REGION = 'ap-northeast-1' // 東京。あとから変えられない

interface Optional {
  resendApiKey?: string
  mailFrom?: string
  inboundAddress?: string
  lineChannelSecret?: string
  lineChannelAccessToken?: string
  lineLoginChannelId?: string
  lineLoginChannelSecret?: string
  aiProvider?: 'openai' | 'anthropic'
  aiApiKey?: string
  aiModel?: string
}

interface Tokens {
  supabase: string
  vercel: string
}

const emailCheck = (v: string) => (isValidEmail(v) ? null : 'メールアドレスの形にしてください')

/** ご記入シート 1 の「役職の変更（有料オプション）」 */
const CUSTOM_ROLES_QUESTION = '役職を自由に作る（有料オプション）を使いますか（ご記入シートの「役職の変更」が「あり」のとき）'

async function main(): Promise<void> {
  if (!existsSync(path.join(ROOT, 'supabase/deploy/all-migrations.sql'))) {
    throw new SetupError('company-os のフォルダの中で実行してください（npm run setup:company）')
  }
  console.log(bold('\nRakumy 構築ツール'))
  info('質問はすべて最初にまとめて聞きます。答え終わったら、あとは待つだけです。')
  info('途中で止まっても、もう一度実行すれば続きから進みます。')
  const answersAt = process.argv.indexOf('--answers')
  if (answersAt !== -1) {
    const file = process.argv[answersAt + 1]
    if (file === undefined) throw new SetupError('--answers のあとに答えのファイルを書いてください')
    const n = loadPresets(path.resolve(file))
    ok(`答えのファイルを読みました（${n} 件）。書いてある質問は飛ばし、秘密の値だけを聞きます`)
  }

  // ── 1. 会社の情報
  step('会社の情報（導入先のご記入シート 1 を見ながら答えてください）')
  const slug = await ask('会社の識別子（ご記入シートの「会社の略称」。英小文字・数字・ハイフン。あとから変えられません）', {
    validate: (v) => (isValidSlug(v) ? null : '英小文字・数字・ハイフンで 2〜63 文字にしてください'),
  })
  let state = await loadState(slug)
  if (state !== null) {
    ok(`前回の続きから進めます（${state.companyName}）`)
    const f = state.features
    const on = (v: boolean | undefined) => (v === true ? '使う' : '使わない')
    info(`使う機能: 実績管理 ${on(f.performance)} ／ 給与明細 ${on(f.payslip)} ／ メール送信 ${on(f.mail)} ／ LINE 通知 ${on(f.line)}`)
    // メール送信は必須（請求書・給与明細はメールで届ける前提のため）。以前「使わない」で作った会社も使う形に直す
    if (f.mail !== true) {
      warn('メール送信は必須になりました。今回の実行で Resend の API キーを入れて、メール送信を使う形にします（構築手順書 2-2）')
      state.features = { ...f, mail: true }
      await saveState(state)
    }
    // 導入のときは使わなかった機能（LINE など）を、あとから足せるようにする
    if (await yesNo('使う機能を変えますか', false)) {
      state.features = {
        performance: await yesNo('実績管理を使いますか', f.performance),
        payslip: await yesNo('給与明細を使いますか', f.payslip),
        mail: true,
        line: await yesNo('LINE 通知を使いますか', f.line),
      }
      state.customRoles = await yesNo(CUSTOM_ROLES_QUESTION, state.customRoles === true)
      await saveState(state)
    }
  } else {
    const companyName = await ask('会社名（画面や請求書に出る名前）')
    const legalName = await askOptional('登記上の正式名称（会社名と同じなら）')
    const ownerEmail = await ask('オーナーのメールアドレス（ログインに使うアドレス）', { validate: emailCheck })
    const alertEmail = await ask('システムの異常のお知らせを受け取るメールアドレス', { def: ownerEmail, validate: emailCheck })
    const builderEmail = await ask('試しに送るメールの届け先（あなたのメールアドレス）', { validate: emailCheck })
    const performance = await yesNo('実績管理を使いますか', false)
    const payslip = await yesNo('給与明細を使いますか', false)
    // メール送信（Resend）は必須。請求書・給与明細はメールで届ける前提のため、聞かずに「使う」にする
    const mail = true
    const line = await yesNo('LINE 通知を使いますか', false)
    const customRoles = await yesNo(CUSTOM_ROLES_QUESTION, false)
    state = {
      slug,
      companyName,
      legalName,
      ownerEmail,
      alertEmail,
      builderEmail,
      features: { performance, payslip, line, mail },
      customRoles,
    }
    await saveState(state)
  }

  // ── 2. トークン（毎回聞く。保存しない）
  step('作業用のトークン（構築手順書 第 4 章で作ったもの）')
  const tokens: Tokens = {
    supabase: await askSecret('Supabase のアクセストークン', { prefix: 'sbp_' }),
    vercel: await askSecret('Vercel のトークン'),
  }

  // ── 3. 導入先のアカウントを選ぶ
  step('導入先のアカウントを選ぶ')
  if (state.supabaseRef === undefined && state.supabaseOrg === undefined) {
    const orgs = await supa<Array<{ slug?: string; id: string; name: string }>>(tokens.supabase, 'GET', '/organizations', '組織の一覧の取得')
    const org = await choose('導入先の Supabase の組織', orgs, (o) => o.name)
    state.supabaseOrg = org.slug ?? org.id
    // 導入先がプロジェクトを先に作っている場合（無料のプランでのリハーサルなど）は、それを使う
    const projects = await supa<Array<{ id?: string; ref?: string; name: string; region?: string; organization_id?: string; organization_slug?: string }>>(
      tokens.supabase,
      'GET',
      '/projects',
      'プロジェクトの一覧の取得',
    )
    const inOrg = projects.filter((p) => [org.id, org.slug].includes(p.organization_id ?? p.organization_slug))
    if (inOrg.length > 0) {
      const NEW: (typeof inOrg)[number] = { name: '（新しく作る）', id: '', region: '' }
      const picked = await choose('使うプロジェクト', [...inOrg, NEW], (p) =>
        p === NEW ? p.name : `${p.name}（${p.region ?? ''}）`,
      )
      if (picked !== NEW) {
        const pickedRef = picked.ref ?? picked.id ?? ''
        if (!(picked.region ?? '').includes(REGION)) {
          throw new SetupError('そのプロジェクトは東京ではありません。東京（Northeast Asia (Tokyo)）で作り直してもらってください')
        }
        state.supabaseRef = pickedRef
        state.supabaseUrl = `https://${pickedRef}.supabase.co`
      }
    }
  }
  if (state.vercelProjectId === undefined && state.vercelTeamId === undefined) {
    const teams = await vercelTeams(tokens.vercel)
    if (teams.length === 0) {
      const personal = await yesNo('Vercel のチームが見つかりません。トークンのアカウント（個人）に作りますか（リハーサルのときだけ y）', false)
      if (!personal) {
        throw new SetupError('導入先がチームを作り、あなたを招待し、トークンの Scope をそのチームにしているか確かめてください（構築手順書 4-2）')
      }
      state.vercelTeamId = ''
    } else {
      const team = await choose('導入先の Vercel のチーム', teams, (t) => `${t.name}（${t.slug}）`)
      state.vercelTeamId = team.id
    }
  }
  if (state.githubRepo === undefined) state.githubRepo = await prepareRepository(slug)
  await saveState(state)

  // ── 4. 使う機能のキー
  step('使う機能のキー')
  const optional = await askOptionalServices(state)

  // ── 5. Supabase のプロジェクト
  step('Supabase: プロジェクトを作る（東京）')
  if (state.supabaseRef === undefined) {
    const body = { name: vercelProjectName(slug), organization_slug: state.supabaseOrg, db_pass: randomSecret(24) }
    let created: { ref?: string; id?: string }
    try {
      created = await supa(tokens.supabase, 'POST', '/projects', 'プロジェクトの作成', {
        ...body,
        region_selection: { type: 'specific', code: REGION },
      })
    } catch {
      // 古い形式の指定しか受け付けない場合
      created = await supa(tokens.supabase, 'POST', '/projects', 'プロジェクトの作成', { ...body, region: REGION })
    }
    const ref = created.ref ?? created.id
    if (ref === undefined) throw new SetupError('作成したプロジェクトの番号が分かりませんでした')
    state.supabaseRef = ref
    state.supabaseUrl = `https://${ref}.supabase.co`
    await saveState(state)
    ok(`プロジェクトを作りました（${ref}）`)
  } else {
    ok(`作成済み（${state.supabaseRef}）`)
  }

  // ── 6. 残りを進める（データベース・公開・メール・LINE）
  const { appUrl, dnsRecords } = await buildEverything(state, tokens, optional)

  // ── 7. LINE ログインを使えるようにする（コールバック URL は LINE の画面でしか登録できない）
  if (state.lineLiffId !== undefined && state.lineLoginEnabled !== true) {
    step('LINE ログイン: コールバック URL の登録')
    info('LINE Developers の LINE ログインのチャネルで、次の 2 つを行ってください（構築手順書 12-3）:')
    info(`  ・「LINE ログイン設定」→ コールバック URL: ${appUrl}/auth/line/callback`)
    info('  ・チャネル名の横の「開発中」を「公開」にする')
    if (await yesNo('済みましたか（後で行うなら n）', true)) {
      await runSql(tokens.supabase, state.supabaseRef as string, upsertSettingSql(slug, 'line_login_enabled', true), 'LINE ログインの有効化')
      state.lineLoginEnabled = true
      await saveState(state)
      ok('LINE でログインできるようにしました')
    }
  }

  // ── 8. 記録と、残りの作業
  if (dnsRecords.length > 0) {
    step('メールの送信元ドメイン: 導入先に登録してもらう DNS の設定')
    info(`ドメイン ${state.mailDomain} の管理画面に、次のレコードを登録してもらいます（秘密の値ではありません）:`)
    for (const row of formatDnsRecords(state.mailDomain as string, dnsRecords)) info(`  ${row}`)
    info('登録から 1 時間以上たち、Resend で「Verified」になったら、npm run setup:mail-live を実行すると、認証を確かめて本番の送信に切り替えます')
    info('ログインはこのメールに届くコードで行うため、切り替えが済むまで、オーナーを含めて誰もログインできません（構築手順書 第 10 章）')
  }
  const recordFile = await writeRecord(state, appUrl)
  printRemaining(state, appUrl)

  console.log(`\n${green(bold('構築ツールの作業が終わりました。'))}`)
  info(`公開 URL: ${bold(appUrl)}`)
  info(`記録: ${recordFile}`)
  info('続きは構築手順書の 第 10 章（メールの DNS の登録と切り替え）からです。完了のお知らせは、切り替えの後（第 11 章）です。')
  info('メールの切り替えが済んだら、構築から 1 週間ほどで Vercel・Resend・LINE の権限を外します（構築手順書 13-4）。')
}

// ────────────────────────────────────────────── 質問

/** 導入先の GitHub にリポジトリを用意する（gh があれば自動で作る）。「組織名/リポジトリ名」を返す。 */
async function prepareRepository(slug: string): Promise<string> {
  if (!(await ghReady())) {
    warn('GitHub の操作ツール（gh）が使えないため、リポジトリは画面で作ってください（構築手順書 第 8 章）')
    return ask('導入先の GitHub のリポジトリ（「組織名/リポジトリ名」）', {
      validate: (v) => (/^[\w.-]+\/[\w.-]+$/.test(v) ? null : '「組織名/リポジトリ名」の形にしてください'),
    })
  }
  const template = parseGithubRemote(await gitOrigin())
  if (template === null) throw new SetupError('このフォルダの接続先（origin）が GitHub ではありません。元本のフォルダで実行してください')
  const orgs = await ghOrganizations()
  const org = await choose('導入先の GitHub の組織', orgs, (o) => o)
  const name = await ask('リポジトリの名前', { def: 'company-os', validate: (v) => (/^[\w.-]+$/.test(v) ? null : '英数字・ハイフンで') })
  const repo = `${org}/${name}`
  if (await ghRepoExists(repo)) {
    ok(`${repo} はすでにあるので、それを使います`)
  } else {
    await ghCreateFromTemplate(repo, template)
    ok(`${repo} を元本（${template}）から作りました（非公開）`)
  }
  void slug
  return repo
}

/** 任意の機能のキーを聞く（使わないもの・入れ直さないものは Enter で飛ばす）。 */
async function askOptionalServices(state: State): Promise<Optional> {
  const out: Optional = {}
  const entered = state.entered ?? {}

  if (state.features.mail === true) {
    info('— メール（Resend）')
    const key = await askSecret('Resend の API キー（re_ で始まる。Full access で作る）', { optional: true, prefix: 're_' })
    if (key === '' && entered.resend !== true) {
      warn('メール送信は必須です。キーを入れないまま進めると、請求書・給与明細を送れません。Resend の招待が届いたら、もう一度この構築ツールを実行してキーを入れてください')
    }
    if (key !== '') {
      out.resendApiKey = key
      if (state.mailDomain === undefined) {
        state.mailDomain = await ask('送信元に使うドメイン（会社のドメインのサブドメイン。例: mail.＜会社のドメイン＞）', {
          validate: (v) => (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v) ? null : 'ドメインの形にしてください'),
        })
      }
      out.mailFrom = await ask('差出人のアドレス', {
        def: `invoice@${state.mailDomain}`,
        validate: emailCheck,
      })
      const inbound = await askOptional('届いた請求書の転送先（Resend の「Receiving」の …@xxxx.resend.app のアドレス）', emailCheck)
      if (inbound !== null) out.inboundAddress = inbound
    }
  }

  if (state.features.line) {
    info('— LINE（先に構築手順書 12-2 の 1〜4 でチャネルを用意しておくと、Webhook・友だち追加の URL・リッチメニューまで自動で設定します）')
    const secret = await askSecret('LINE（Messaging API）のチャネルシークレット', { optional: true })
    if (secret !== '') {
      out.lineChannelSecret = secret
      out.lineChannelAccessToken = await askSecret('LINE（Messaging API）のチャネルアクセストークン（長期）')
    }
    const loginId = await askOptional('LINE ログインのチャネル ID（数字。LINE でのログインを使う場合）', (v) =>
      /^\d+$/.test(v) ? null : '数字だけを入れてください',
    )
    if (loginId !== null) {
      out.lineLoginChannelId = loginId
      out.lineLoginChannelSecret = await askSecret('LINE ログインのチャネルシークレット')
      if (out.lineChannelAccessToken === undefined && entered.line === true) {
        warn('リッチメニューを LINE の中で開く形に作り直すには、Messaging API のトークンも入れてください（今回はリッチメニューを作り直しません）')
      }
    }
  }

  info('— 領収書の AI 読み取り')
  const ai = await ask('使うもの（openai ／ anthropic ／ 使わない・入れ直さないなら Enter）', {
    def: '-',
    validate: (v) => (['-', 'openai', 'anthropic'].includes(v) ? null : 'openai か anthropic か Enter'),
  })
  if (ai === 'openai' || ai === 'anthropic') {
    out.aiProvider = ai
    out.aiApiKey = await askSecret(ai === 'openai' ? 'OpenAI の API キー' : 'Anthropic の API キー')
    out.aiModel = await ask('使うモデルの名前（画像を読めるもの。各社の最新の一覧で確かめる）')
  }

  if (out.resendApiKey !== undefined) entered.resend = true
  if (out.lineChannelAccessToken !== undefined) entered.line = true
  if (out.lineLoginChannelId !== undefined) entered.lineLogin = true
  if (out.aiApiKey !== undefined) entered.ai = true
  state.entered = entered
  await saveState(state)
  return out
}

// ────────────────────────────────────────────── 裏で進める作業（質問はしない）

async function buildEverything(
  state: State,
  tokens: Tokens,
  optional: Optional,
): Promise<{ appUrl: string; dnsRecords: DnsRecord[] }> {
  const ref = state.supabaseRef as string
  const teamId = state.vercelTeamId ?? ''
  const save = () => saveState(state)

  step('Supabase: 使える状態になるのを待つ')
  for (let i = 0; ; i++) {
    const p = await supa<{ status?: string; region?: string }>(tokens.supabase, 'GET', `/projects/${ref}`, 'プロジェクトの状態の取得')
    if (p.region !== undefined && !p.region.includes(REGION)) {
      throw new SetupError(
        `プロジェクトが東京以外（${p.region}）に作られました。Supabase の画面でこのプロジェクトを削除し、.setup/${state.slug}.json を消してからやり直してください`,
      )
    }
    if (p.status === 'ACTIVE_HEALTHY') break
    if (i > 80) throw new SetupError('10 分以上待っても使える状態になりません。Supabase の画面で状態を確かめてください')
    await sleep(8000)
  }
  ok('使える状態になりました（東京）')

  step('Supabase: データベースを作る')
  if (state.databaseBuilt !== true) {
    const [exists] = await runSql<{ built: boolean }>(
      tokens.supabase,
      ref,
      "select to_regclass('public.organizations') is not null as built",
      '状態の確認',
    )
    if (exists?.built) ok('すでに作成済みでした')
    else {
      await runSql(tokens.supabase, ref, await readFile(path.join(ROOT, 'supabase/deploy/all-migrations.sql'), 'utf8'), 'データベースの作成')
      ok('データベースを作りました')
    }
    const rows = await runSql(tokens.supabase, ref, await readFile(path.join(ROOT, 'supabase/deploy/verify-setup.sql'), 'utf8'), '作成結果の確認')
    const failed = failedChecks(rows)
    if (failed.length > 0) throw new SetupError(`確認で問題が見つかりました:\n    ${failed.join('\n    ')}`)
    ok(`確認しました（${rows.length} 項目すべて OK）`)
    state.databaseBuilt = true
    await save()
  } else ok('作成済み')

  step('Supabase: 会社を登録して設定を入れる')
  const [found] = await runSql<{ id: string }>(tokens.supabase, ref, `select id from public.organizations where slug = '${state.slug}'`, '会社の確認')
  if (found === undefined) {
    const sql = fillOrganizationSql(await readFile(path.join(ROOT, 'supabase/deploy/create-organization.sql'), 'utf8'), {
      slug: state.slug,
      name: state.companyName,
      legalName: state.legalName,
      ownerEmail: state.ownerEmail,
    })
    await runSql(tokens.supabase, ref, sql, '会社の登録')
    ok(`${state.companyName} を登録しました（オーナー: ${state.ownerEmail}）`)
  } else ok('登録済み')
  const [org] = await runSql<{ id: string }>(tokens.supabase, ref, `select id from public.organizations where slug = '${state.slug}'`, '会社の確認')
  if (org === undefined) throw new SetupError('登録した会社が見つかりません')
  state.organizationId = org.id
  const settings: Array<[string, unknown]> = [
    ['alert_recipients', [state.alertEmail]],
    ['performance_enabled', state.features.performance],
    ['payslip_enabled', state.features.payslip],
    ['line_enabled', state.features.line],
  ]
  if (optional.mailFrom !== undefined) {
    settings.push(['mail_from_address', optional.mailFrom])
    // 差出人の表示名が空だとアドレスだけが出て、迷惑メールと見られやすく、受け取った人も誰からか分かりにくい
    settings.push(['mail_from_name', state.companyName])
  }
  if (optional.inboundAddress !== undefined) settings.push(['inbound_address', optional.inboundAddress])
  await runSql(tokens.supabase, ref, settings.map(([k, v]) => upsertSettingSql(state.slug, k, v)).join('\n'), '会社設定の保存')
  state.organizationCreated = true
  state.settingsApplied = true
  await save()
  ok('障害の通知先・使う機能・メールの差出人を設定しました')

  // 有料オプション「役職を自由に作る」（ご記入シートの「役職の変更」があり。ADR 0030）
  if (state.customRoles === true) {
    step('有料オプション: 役職を自由に作る（鍵を入れる）')
    const [licensed] = await runSql<{ n: number }>(
      tokens.supabase,
      ref,
      `select count(*)::int as n from public.organization_licenses where organization_id = '${org.id}' and revoked_at is null and 'custom_roles' = any (features)`,
      '鍵の確認',
    )
    if ((licensed?.n ?? 0) > 0) ok('鍵は入っています')
    else if (!hasSigningKey()) {
      warn(`署名用の秘密の鍵がこの Mac にありません（${SIGNING_KEY_PATH}）。鍵を入れずに進めます。あとで構築手順書 13-7 の手順で入れてください`)
    } else {
      const note = `${state.companyName} 役職`
      const key = signLicense(org.id, ['custom_roles'], note)
      await runSql(tokens.supabase, ref, licenseInsertSql(org.id, key, ['custom_roles'], note), '鍵の登録')
      state.customRolesLicensedAt = new Date().toISOString()
      await save()
      ok('鍵を入れました。オーナーの画面の 設定 →「役職」で、役職を作れます')
    }
  }

  step('Supabase: キーを取り出す')
  let apiKeys = await supa<ApiKey[]>(tokens.supabase, 'GET', `/projects/${ref}/api-keys?reveal=true`, 'キーの取得')
  let keys = pickSupabaseKeys(apiKeys)
  if (keys === null || keys.kind === 'legacy') {
    try {
      for (const type of ['publishable', 'secret']) {
        if (!apiKeys.some((k) => (k.api_key ?? '').startsWith(`sb_${type}_`))) {
          await supa(tokens.supabase, 'POST', `/projects/${ref}/api-keys`, 'キーの作成', { type, name: 'default' })
        }
      }
      apiKeys = await supa<ApiKey[]>(tokens.supabase, 'GET', `/projects/${ref}/api-keys?reveal=true`, 'キーの取得')
      keys = pickSupabaseKeys(apiKeys)
    } catch {
      warn('新しい形式のキーを作れなかったため、旧形式のキーで進めます（どちらでも動きます）')
    }
  }
  if (keys === null) throw new SetupError('キーを取り出せませんでした。トークンの権限を確かめてください')
  ok('公開キーと秘密キーを取り出しました（画面には出しません）')

  // メール: 送信元のドメインは公開 URL と関係ないので先に作る
  let dnsRecords: DnsRecord[] = []
  if (optional.resendApiKey !== undefined && state.mailDomain !== undefined) {
    step('Resend: 送信元のドメインを作る')
    const domain = await resendEnsureDomain(optional.resendApiKey, state.mailDomain)
    state.resendDomainId = domain.id
    await save()
    dnsRecords = domain.records ?? []
    ok(`${domain.name} を用意しました（状態: ${domain.status ?? '不明'}）`)
  }

  step('Vercel: プロジェクトを作って公開する')
  const cronSecret = randomSecret()
  const envInput = {
    supabaseUrl: state.supabaseUrl as string,
    keys,
    cronSecret,
    encryptionKey: randomSecret(),
    mailSafeAddress: state.builderEmail,
    ...optional,
  }
  if (state.vercelProjectId === undefined) {
    const env = buildEnvVars(envInput)
    const project = await createVercelProject(tokens.vercel, teamId, vercelProjectName(state.slug), state.githubRepo as string, toVercelEnv(env))
    state.vercelProjectId = project.id
    state.vercelProjectName = project.name
    await save()
    ok(`プロジェクトを作り、環境変数を ${env.length} 個入れました`)
  } else {
    // 公開後に暗号化の鍵を変えると、保存済みのデータが読めなくなるので入れ直さない
    const env = buildEnvVars(envInput).filter((v) => !(v.key === 'ENCRYPTION_KEY' && state.deployed === true))
    await vercel(tokens.vercel, teamId, 'POST', `/v10/projects/${state.vercelProjectId}/env?upsert=true`, '環境変数の更新', toVercelEnv(env))
    ok('環境変数を入れ直しました')
  }
  const projectId = state.vercelProjectId

  // 受け取りの Webhook は公開 URL が要る。公開前に分かれば、作り直しを 1 回減らせる
  let webhookPending = optional.resendApiKey !== undefined && state.resendWebhookId === undefined
  const knownDomain = await productionDomain(tokens.vercel, teamId, projectId).catch(() => null)
  if (webhookPending && knownDomain !== null) {
    await addResendWebhook(state, tokens, optional.resendApiKey as string, `https://${knownDomain}`)
    webhookPending = false
  }

  let appUrl = await deployProduction(tokens.vercel, teamId, projectId)
  state.appUrl = appUrl
  state.deployed = true
  await save()
  ok(`公開しました: ${bold(appUrl)}`)
  if (webhookPending) {
    await addResendWebhook(state, tokens, optional.resendApiKey as string, appUrl)
    info('受け取りの署名の値を入れたので、もう一度作ります')
    appUrl = await deployProduction(tokens.vercel, teamId, projectId)
    ok('作り直しました')
  }

  step('Supabase: ログインの戻り先を設定する')
  await supa(tokens.supabase, 'PATCH', `/projects/${ref}/config/auth`, 'ログインの戻り先の設定', {
    site_url: appUrl,
    uri_allow_list: `${appUrl}/auth/callback`,
    // ログインのコードの桁数。プロジェクトによって既定が 8 桁のことがあるため、
    // 画面・メール・説明書の「6 桁」と合わせて固定する
    mailer_otp_length: 6,
  })
  ok('設定しました')

  step('Supabase: 予約送信を 5 分ごとに動かす')
  const sending = fillScheduledSendingSql(
    await readFile(path.join(ROOT, 'supabase/deploy/enable-scheduled-sending.sql'), 'utf8'),
    appUrl,
    cronSecret,
  )
  await runSql(tokens.supabase, ref, sending, '予約送信の設定')
  state.scheduledSending = true
  await save()
  ok('設定しました')

  if (state.features.line) await setUpLine(state, tokens, optional, appUrl)

  step('公開した画面を確かめる')
  const secretValue = keys.kind === 'new' ? keys.secret : keys.serviceRole
  // 新しい形式のキー（sb_secret_）は JWT ではないので apikey の見出しだけで送る（Authorization に入れると弾かれる）
  const rest = await fetch(`${state.supabaseUrl}/rest/v1/organizations?select=slug`, {
    headers: keys.kind === 'new' ? { apikey: secretValue } : { apikey: secretValue, Authorization: `Bearer ${secretValue}` },
  })
  if (!rest.ok) throw new SetupError(`秘密キーでデータベースに入れませんでした（${rest.status}）`)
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
  await save()

  return { appUrl, dnsRecords }
}

/** Vercel のプロジェクトを作る。リポジトリを作った直後は Vercel から見えないことがあるので、少し待って繰り返す。 */
async function createVercelProject(token: string, teamId: string, name: string, repo: string, env: unknown) {
  for (let i = 0; ; i++) {
    try {
      return await vercel<{ id: string; name: string }>(token, teamId, 'POST', '/v11/projects', 'プロジェクトの作成', {
        name,
        framework: 'nextjs',
        gitRepository: { type: 'github', repo },
        environmentVariables: env,
      })
    } catch (error) {
      const notVisible = error instanceof SetupError && /repo|repository|github/i.test(error.message)
      if (notVisible && i >= 5) {
        throw new SetupError(
          `Vercel から GitHub のリポジトリ ${repo} が見えません。導入先の GitHub の組織で、Vercel の連携が「選んだリポジトリだけ」になっています。` +
            '組織の Settings →「GitHub Apps」→ Vercel の「Configure」→「Repository access」で、このリポジトリを追加して Save してください' +
            '（あなたは Owner なので、自分で変えられます。構築手順書 15 章）',
        )
      }
      if (!notVisible) throw error
      info(`Vercel からリポジトリがまだ見えないので、10 秒待ってやり直します（${i + 1}/5）: ${error.message.slice(0, 160)}`)
      await sleep(10000)
    }
  }
}

async function addResendWebhook(state: State, tokens: Tokens, resendKey: string, appUrl: string): Promise<void> {
  step('Resend: 届いた請求書の受け口（Webhook）を作る')
  const hook = await resendCreateWebhook(resendKey, `${appUrl}/api/webhooks/resend`)
  await vercel(tokens.vercel, state.vercelTeamId ?? '', 'POST', `/v10/projects/${state.vercelProjectId}/env?upsert=true`, '環境変数の更新', [
    { key: 'RESEND_WEBHOOK_SECRET', value: hook.secret, type: 'sensitive', target: ['production', 'preview'] },
  ])
  state.resendWebhookId = hook.id
  state.entered = { ...state.entered, resendWebhook: true }
  await saveState(state)
  ok('作り、署名の値をアプリに入れました（画面には出しません）')
}

async function setUpLine(state: State, tokens: Tokens, optional: Optional, appUrl: string): Promise<void> {
  const ref = state.supabaseRef as string
  const token = optional.lineChannelAccessToken

  if (token !== undefined) {
    step('LINE: お知らせの受け口（Webhook）と友だち追加の URL')
    try {
      await lineSetWebhook(token, `${appUrl}/api/webhooks/line`)
      state.lineWebhookSet = true
      ok('Webhook を登録し、LINE から届くことを確かめました')
    } catch (error) {
      state.lineWebhookSet = false
      warn(`Webhook を自動で登録できませんでした（${error instanceof Error ? error.message : String(error)}）。構築手順書 12-2 の手作業で登録してください`)
    }
    const bot = await lineBotInfo(token)
    if (bot.displayName !== LINE_ACCOUNT_NAME) {
      warn(
        `公式アカウントの名前が「${bot.displayName ?? '（読み取れません）'}」です。全社共通で「${LINE_ACCOUNT_NAME}」にそろえます。` +
          'LINE 公式アカウントマネージャーの「設定」→「アカウント設定」→ アカウント名の「編集」で直してください（構築手順書 12-2。変えると 7 日間は変え直せません）',
      )
    } else {
      ok(`公式アカウントの名前は「${LINE_ACCOUNT_NAME}」です`)
    }
    const friendUrl = lineFriendUrl(bot.basicId)
    await runSql(tokens.supabase, ref, upsertSettingSql(state.slug, 'line_add_friend_url', friendUrl), '友だち追加の URL の保存')
    state.lineFriendUrl = friendUrl
    await saveState(state)
    ok(`友だち追加の URL をアプリに設定しました（${friendUrl}）`)
  }

  if (optional.lineLoginChannelId !== undefined && optional.lineLoginChannelSecret !== undefined) {
    step('LINE: LINE の中で開くための登録（LIFF）')
    const liffId = await lineEnsureLiff(
      optional.lineLoginChannelId,
      optional.lineLoginChannelSecret,
      liffEndpointUrl(appUrl, state.organizationId as string),
      state.companyName,
    )
    await runSql(tokens.supabase, ref, upsertSettingSql(state.slug, 'line_liff_id', liffId), 'LIFF ID の保存')
    state.lineLiffId = liffId
    await saveState(state)
    ok(`作りました（${liffId}）`)
  }

  if (token !== undefined) {
    step('LINE: リッチメニュー（トーク画面の下のボタン）を作る')
    const spec = richMenuSpec({ appUrl, liffId: state.lineLiffId ?? null, performance: state.features.performance })
    state.lineRichMenuId = await lineReplaceRichMenu(token, spec.body, spec.image, state.lineRichMenuId)
    await saveState(state)
    ok(state.lineLiffId ? '作りました（LINE の中でそのまま開きます）' : '作りました（Safari / Chrome で開きます。LINE ログインを入れると LINE の中で開く形に作り直します）')
  }
}

// ────────────────────────────────────────────── 表示

/** ツールでは済ませられない、各サービスの画面での作業を、貼る値と一緒に表示する。 */
function printRemaining(state: State, appUrl: string): void {
  const e = state.entered ?? {}
  const items: string[] = []
  if (state.features.mail === true) {
    if (e.resend !== true) items.push('Resend の API キーを、このツールをもう一度実行して入れる（第 10 章）')
    else if (state.mailLive !== true) items.push('DNS の登録が済んで 1 時間以上たったら npm run setup:mail-live（第 10 章）')
  }
  if (state.features.line) {
    if (e.line !== true) items.push('LINE（Messaging API）のシークレットとトークンを、このツールをもう一度実行して入れる（12-2）')
    else if (state.lineWebhookSet !== true) items.push(`LINE の Webhook URL を手で登録する（12-2）: ${appUrl}/api/webhooks/line`)
    items.push('LINE 公式アカウントマネージャーの「応答設定」で、応答メッセージ: オフ・Webhook: オン（12-2）')
    if (state.lineLiffId !== undefined && state.lineLoginEnabled !== true) {
      items.push(`LINE ログインのコールバック URL を登録して「公開」にし、このツールをもう一度実行する（12-3）: ${appUrl}/auth/line/callback`)
    }
  }
  if (items.length === 0) return
  step('このあと画面で行う作業')
  for (const item of items) info(`・${item}`)
}

async function writeRecord(state: State, appUrl: string): Promise<string> {
  const recordFile = path.join(STATE_DIR, `${state.slug}-記録.md`)
  const version = existsSync(path.join(ROOT, 'VERSION')) ? (await readFile(path.join(ROOT, 'VERSION'), 'utf8')).trim() : ''
  const yes = (v: boolean | undefined) => (v === true ? '使う' : '使わない')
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
      `| 識別子 | ${state.slug} |`,
      `| オーナー | ${state.ownerEmail} |`,
      `| 障害の通知先 | ${state.alertEmail} |`,
      `| 公開 URL | ${appUrl} |`,
      `| Supabase | ${state.supabaseUrl}（東京） |`,
      `| Vercel | ${state.vercelProjectName} |`,
      `| GitHub | ${state.githubRepo ?? ''} |`,
      `| 元本の VERSION | ${version} |`,
      `| 使う機能 | 実績管理: ${yes(state.features.performance)} ／ 給与明細: ${yes(state.features.payslip)} ／ メール: ${yes(state.features.mail)} ／ LINE: ${yes(state.features.line)} |`,
      `| 有料オプション | 役職を自由に作る: ${yes(state.customRoles)}${state.customRolesLicensedAt ? `（鍵 ${new Date(state.customRolesLicensedAt).toLocaleDateString('ja-JP')}）` : ''} |`,
      `| メールの送信元 | ${state.mailDomain ?? ''}${state.mailLive === true ? '（本番の送信）' : ''} |`,
      `| LINE 友だち追加 | ${state.lineFriendUrl ?? ''} |`,
      `| LIFF ID | ${state.lineLiffId ?? ''} |`,
      `| 構築日 | ${new Date().toLocaleDateString('ja-JP')} |`,
      '',
    ].join('\n'),
  )
  return recordFile
}

main()
  .catch((error: unknown) => {
    reportFailure(error, 'npm run setup:company')
    process.exitCode = 1
  })
  .finally(() => closeInput())
