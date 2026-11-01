/**
 * 構築ツール（scripts/setup/new-company.ts）の、通信をしない部品。
 *
 * ここに置いたものは単体テストで確かめる（tests/unit/setup-lib.test.ts）。
 * 通信する部分は new-company.ts に置き、ここは文字列と値の組み立てだけにする。
 */

import { randomBytes } from 'node:crypto'

/** SQL の文字列リテラルにする（' を '' に）。 */
export function sqlLiteral(value: string | null): string {
  if (value === null) return 'null'
  return `'${value.replaceAll("'", "''")}'`
}

/** 会社の識別子として使えるか（create-organization.sql と同じ決まり）。 */
export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)
}

export function isValidEmail(email: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)
}

/** 推測されにくいランダムな文字列（URL に使っても崩れない文字だけ）。 */
export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

/**
 * supabase/deploy/create-organization.sql の「ここだけ書き換える」4 行を埋める。
 * 書き換え先が見つからなければ、ファイルの形が変わったということなので止める。
 */
export function fillOrganizationSql(
  sql: string,
  input: { slug: string; name: string; legalName: string | null; ownerEmail: string },
): string {
  const replacements: Array<[RegExp, string]> = [
    [/(v_slug\s+text\s*:=\s*)'[^']*'/, sqlLiteral(input.slug)],
    [/(v_name\s+text\s*:=\s*)'[^']*'/, sqlLiteral(input.name)],
    [/(v_legal_name\s+text\s*:=\s*)(?:null|'[^']*')/, sqlLiteral(input.legalName)],
    [/(v_owner_email\s+text\s*:=\s*)'[^']*'/, sqlLiteral(input.ownerEmail)],
  ]
  let out = sql
  for (const [pattern, literal] of replacements) {
    if (!pattern.test(out)) {
      throw new Error(`create-organization.sql の書き換え箇所が見つかりません: ${pattern}`)
    }
    // 置き換え後の文字列に $ が含まれても崩れないよう、関数で返す
    out = out.replace(pattern, (_m, head: string) => `${head}${literal}`)
  }
  return out
}

/** supabase/deploy/enable-scheduled-sending.sql の 2 行を埋める。 */
export function fillScheduledSendingSql(sql: string, appUrl: string, cronSecret: string): string {
  const urlPattern = /(app_url\s+text\s*:=\s*)'[^']*'/
  const secretPattern = /(cron_secret\s+text\s*:=\s*)'[^']*'/
  if (!urlPattern.test(sql) || !secretPattern.test(sql)) {
    throw new Error('enable-scheduled-sending.sql の書き換え箇所が見つかりません')
  }
  return sql
    .replace(urlPattern, (_m, head: string) => `${head}${sqlLiteral(appUrl)}`)
    .replace(secretPattern, (_m, head: string) => `${head}${sqlLiteral(cronSecret)}`)
}

/** 会社設定を 1 件入れる（あれば上書き）SQL。 */
export function upsertSettingSql(slug: string, key: string, value: unknown): string {
  return (
    'insert into public.organization_settings (organization_id, key, value) ' +
    `select id, ${sqlLiteral(key)}, ${sqlLiteral(JSON.stringify(value))}::jsonb ` +
    `from public.organizations where slug = ${sqlLiteral(slug)} ` +
    'on conflict (organization_id, key) do update set value = excluded.value, updated_at = now();'
  )
}

export interface ApiKey {
  name?: string | null
  type?: string | null
  api_key?: string | null
}

/**
 * Supabase のキーの一覧から、アプリに渡すキーを選ぶ。
 * 新しい形式（sb_publishable_ / sb_secret_）を優先し、無ければ旧形式（anon / service_role）を使う。
 */
export function pickSupabaseKeys(
  keys: readonly ApiKey[],
): { kind: 'new'; publishable: string; secret: string } | { kind: 'legacy'; anon: string; serviceRole: string } | null {
  const values = keys.map((k) => k.api_key ?? '').filter((v) => v !== '')
  const publishable = values.find((v) => v.startsWith('sb_publishable_'))
  const secret = values.find((v) => v.startsWith('sb_secret_'))
  if (publishable !== undefined && secret !== undefined) return { kind: 'new', publishable, secret }

  const anon = keys.find((k) => k.name === 'anon')?.api_key
  const serviceRole = keys.find((k) => k.name === 'service_role')?.api_key
  if (anon && serviceRole) return { kind: 'legacy', anon, serviceRole }
  return null
}

export type EnvKind = 'config' | 'secret'

export interface EnvVar {
  key: string
  value: string
  kind: EnvKind
}

export interface EnvInput {
  supabaseUrl: string
  keys: NonNullable<ReturnType<typeof pickSupabaseKeys>>
  /** 省略すると、アプリが Vercel の本番 URL を自分で読む（src/modules/shared/domain/app-url.ts） */
  appUrl?: string | undefined
  cronSecret: string
  encryptionKey: string
  mailSafeAddress: string
  resendApiKey?: string | undefined
  resendWebhookSecret?: string | undefined
  lineChannelSecret?: string | undefined
  lineChannelAccessToken?: string | undefined
  lineLoginChannelId?: string | undefined
  lineLoginChannelSecret?: string | undefined
  aiProvider?: 'openai' | 'anthropic' | undefined
  aiApiKey?: string | undefined
  aiModel?: string | undefined
}

/**
 * Vercel に入れる環境変数の一覧。
 *
 * 【種類の決め方】（構築手順書 付録の手作業の表と同じ）
 *   NEXT_PUBLIC_ で始まるものと、秘密でない設定値は config（あとで画面で中身を確かめられる）。
 *   キー・トークンは secret（保存後は誰も中身を見られない）。
 */
export function buildEnvVars(input: EnvInput): EnvVar[] {
  const vars: EnvVar[] = [
    { key: 'NEXT_PUBLIC_SUPABASE_URL', value: input.supabaseUrl, kind: 'config' },
    { key: 'CRON_SECRET', value: input.cronSecret, kind: 'secret' },
    { key: 'ENCRYPTION_KEY', value: input.encryptionKey, kind: 'secret' },
    { key: 'MAIL_SAFE_MODE', value: 'true', kind: 'config' },
    { key: 'MAIL_SAFE_ADDRESS', value: input.mailSafeAddress, kind: 'config' },
  ]
  if (input.appUrl) vars.push({ key: 'NEXT_PUBLIC_APP_URL', value: input.appUrl, kind: 'config' })
  if (input.keys.kind === 'new') {
    vars.push({ key: 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', value: input.keys.publishable, kind: 'config' })
    vars.push({ key: 'SUPABASE_SECRET_KEY', value: input.keys.secret, kind: 'secret' })
  } else {
    vars.push({ key: 'NEXT_PUBLIC_SUPABASE_ANON_KEY', value: input.keys.anon, kind: 'config' })
    vars.push({ key: 'SUPABASE_SERVICE_ROLE_KEY', value: input.keys.serviceRole, kind: 'secret' })
  }
  if (input.resendApiKey) vars.push({ key: 'RESEND_API_KEY', value: input.resendApiKey, kind: 'secret' })
  if (input.resendWebhookSecret) {
    vars.push({ key: 'RESEND_WEBHOOK_SECRET', value: input.resendWebhookSecret, kind: 'secret' })
  }
  if (input.lineChannelSecret) {
    vars.push({ key: 'LINE_CHANNEL_SECRET', value: input.lineChannelSecret, kind: 'secret' })
  }
  if (input.lineChannelAccessToken) {
    vars.push({ key: 'LINE_CHANNEL_ACCESS_TOKEN', value: input.lineChannelAccessToken, kind: 'secret' })
  }
  if (input.lineLoginChannelId && input.lineLoginChannelSecret) {
    vars.push({ key: 'LINE_LOGIN_CHANNEL_ID', value: input.lineLoginChannelId, kind: 'config' })
    vars.push({ key: 'LINE_LOGIN_CHANNEL_SECRET', value: input.lineLoginChannelSecret, kind: 'secret' })
  }
  if (input.aiProvider && input.aiApiKey && input.aiModel) {
    vars.push({ key: 'AI_PROVIDER', value: input.aiProvider, kind: 'config' })
    vars.push({ key: 'AI_MODEL', value: input.aiModel, kind: 'config' })
    vars.push({
      key: input.aiProvider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY',
      value: input.aiApiKey,
      kind: 'secret',
    })
  }
  return vars
}

/** Vercel の API に渡す形にする。secret は sensitive（本番とプレビューだけに置ける）。 */
export function toVercelEnv(vars: readonly EnvVar[]) {
  return vars.map((v) =>
    v.kind === 'secret'
      ? { key: v.key, value: v.value, type: 'sensitive', target: ['production', 'preview'] }
      : { key: v.key, value: v.value, type: 'encrypted', target: ['production', 'preview', 'development'] },
  )
}

/** Vercel のプロジェクト名（小文字・数字・ハイフン、100 文字まで）。 */
export function vercelProjectName(slug: string): string {
  return `${slug}-company-os`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 100)
}

/** 割り当てられたドメインの中から、公開 URL に使う *.vercel.app を選ぶ（いちばん短いもの）。 */
export function pickProductionDomain(domains: readonly string[]): string | null {
  const candidates = domains.filter((d) => d.endsWith('.vercel.app')).sort((a, b) => a.length - b.length)
  return candidates[0] ?? null
}

/** verify-setup.sql の結果がすべて OK か。OK でない行の説明を返す。 */
export function failedChecks(rows: ReadonlyArray<Record<string, unknown>>): string[] {
  // 「参考」の行は数を見せるだけで、良し悪しの判定ではない（例: 登録済みの会社の数）
  return rows
    .filter((row) => {
      const verdict = String(row['判定'] ?? '')
      return verdict !== 'OK' && !verdict.startsWith('参考')
    })
    .map((row) => `${String(row['確認する項目'] ?? '?')}: ${String(row['結果'] ?? '')}（${String(row['判定'] ?? '')}）`)
}

/** ログイン画面の JavaScript に、公開キーが入り、秘密キーが入っていないか。 */
export function inspectBundle(js: string): { hasPublicKey: boolean; secretLeaked: boolean } {
  return {
    hasPublicKey: /sb_publishable_/.test(js) || /eyJhbGciOi/.test(js),
    secretLeaked: /sb_secret_[A-Za-z0-9_-]{10,}/.test(js),
  }
}

/** git の接続先（origin）から「持ち主/リポジトリ名」を取り出す。GitHub でなければ null。 */
export function parseGithubRemote(url: string): string | null {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())
  return m ? `${m[1]}/${m[2]}` : null
}

/** LINE 公式アカウントの ID（@ から始まる）から、友だち追加の URL を作る。 */
/**
 * LINE 公式アカウントの名前（全社共通。2026-11-01 利用者の指示「公式LINEの名前は全て今後も含めてRakumy 実績管理で」）。
 * 名前は API では変えられないので、構築ツールは違っていたら知らせるだけ（変えるのは公式アカウントマネージャーの画面）。
 */
export const LINE_ACCOUNT_NAME = 'Rakumy 実績管理'

export function lineFriendUrl(basicId: string): string {
  return `https://line.me/R/ti/p/${encodeURIComponent(basicId)}`
}

/** LIFF の行き先（組織ごとに 1 つ。src/modules/line/login-setup.ts と同じ形）。 */
export function liffEndpointUrl(appUrl: string, organizationId: string): string {
  return `${appUrl}/liff/${organizationId}`
}

/**
 * リッチメニューのボタンの行き先。
 * LIFF があれば LINE の中でログイン済みで開き、無ければ Safari / Chrome で開く
 * （LINE の中のブラウザでは Google にログインできないため）。
 */
export function lineMenuLink(path: string, appUrl: string, liffId: string | null): string {
  return liffId ? `https://liff.line.me/${liffId}${path}` : `${appUrl}${path}?openExternalBrowser=1`
}

/**
 * リッチメニューの定義と、使う画像（assets/line/ の中のファイル名）。
 *
 * 【ボタンは 2 つ】（2026-10-23 利用者の指示）
 *   実績を使う会社: 「経費を申請」「実績を登録」。交通費は実績の登録画面（明細の下）で一緒に入れるため、
 *     交通費だけのボタンは置かない（同じ入力の入口を 2 つにしない）。
 *   実績を使わない会社: 「経費を申請」「交通費」。
 */
export function richMenuSpec(input: { appUrl: string; liffId: string | null; performance: boolean }) {
  const width = 2500
  const height = 843
  const buttons = [
    { label: '経費を申請', path: '/expenses/new' },
    input.performance
      ? { label: '実績を登録', path: '/performance/new' }
      : { label: '交通費', path: '/expenses/transport' },
  ]
  const each = Math.floor(width / buttons.length)
  return {
    image: input.performance ? 'richmenu-2-performance.png' : 'richmenu-2.png',
    body: {
      size: { width, height },
      selected: true,
      name: 'Rakumy',
      chatBarText: 'メニュー',
      areas: buttons.map((b, i) => ({
        bounds: { x: i * each, y: 0, width: i === buttons.length - 1 ? width - i * each : each, height },
        action: { type: 'uri', label: b.label, uri: lineMenuLink(b.path, input.appUrl, input.liffId) },
      })),
    },
  }
}

export interface DnsRecord {
  record?: string
  name: string
  type: string
  value: string
  priority?: number | null
}

/** Resend が返した DNS レコードを、導入先に渡せる表の行にする。 */
export function formatDnsRecords(domain: string, records: readonly DnsRecord[]): string[] {
  return withDmarc(records).map((r) => {
    const host = r.name === '' || r.name === '@' ? domain : r.name
    const priority = r.priority === undefined || r.priority === null ? '' : `（優先度 ${r.priority}）`
    return `${r.type.padEnd(5)} ${host}  →  ${r.value}${priority}`
  })
}

/**
 * Resend が返すレコードに、送信元のサブドメイン用の DMARC（_dmarc.<サブドメイン>、p=none）を足す。
 *
 * 【なぜ足すか】DMARC が無いと Gmail などで迷惑メールに入りやすい（試験の構築で、最初の請求書が迷惑メールに入った。
 *   Resend の Insights も「Include valid DMARC record」を指摘した）。
 * 【なぜサブドメインに置くか】会社のドメイン（_dmarc.<会社のドメイン>）に置くと、導入先が普段使っているメールにも
 *   方針がかかる。送信元のサブドメインに置けば、このシステムのメールだけに効く。p=none は監視だけで、届く・届かないは変えない。
 */
export function withDmarc(records: readonly DnsRecord[]): DnsRecord[] {
  if (records.some((r) => r.name.startsWith('_dmarc'))) return [...records]
  const dkim = records.find((r) => r.name.startsWith('resend._domainkey'))
  if (dkim === undefined) return [...records]
  const sub = dkim.name.slice('resend._domainkey'.length) // 例: ".mail"（会社のドメインそのものなら ""）
  return [...records, { type: 'TXT', name: `_dmarc${sub}`, value: 'v=DMARC1; p=none;' }]
}
