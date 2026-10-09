'use server'

/**
 * LINE ログインの準備を、画面のボタンで済ませるための操作。ADR 0014。
 *
 * 人が LINE Developers の画面で行う作業を減らすため、API でできることはここで行う。
 *   - LIFF アプリを作り、その ID を会社設定に保存する
 *   - チャネルの ID とシークレットが正しいか、LIFF が LINE 側に実在するかを確かめる
 *
 * どれもオーナーだけが実行できる（会社設定を書き換えるため）。
 * シークレットは環境変数から読むだけで、画面にも記録にも出さない。
 */

import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { upsertSettings } from '@/modules/organizations/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'

import { createLiffApp, listLiffApps, resolveLineLoginConfig } from './login-provider'

const LINE_PAGE_PATH = '/settings/line'

/**
 * いま開いているサイトの URL（https://xxx.vercel.app）。
 *
 * LIFF の行き先とコールバック URL は「このアプリの URL」で決まる。
 * 会社ごとに違う値だが、設定に持たせずリクエストから取る
 * （ドメインを変えたときに設定の直し忘れが起きないため）。
 */
async function requestOrigin(): Promise<string> {
  const requestHeaders = await headers()
  const host = requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? 'localhost:3000'
  const proto = requestHeaders.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  return `${proto}://${host}`
}

/** LIFF の行き先（Endpoint URL）。組織ごとに 1 つ。 */
function liffEndpointUrl(origin: string, organizationId: string): string {
  return `${origin}/liff/${organizationId}`
}

/**
 * LIFF アプリを作り、ID を会社設定に保存する。
 *
 * 前に途中まで進めていて、同じ行き先の LIFF アプリが LINE 側に既にあるなら、
 * 新しく作らずにそれを使う（LIFF アプリの数には上限があるため、重複させない）。
 */
export async function createLiffAppAction(_previous: ActionResult, _formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const config = resolveLineLoginConfig()
  if (config === null) {
    return failure(
      'LINE ログインのチャネルがまだ設定されていません。Vercel の環境変数 LINE_LOGIN_CHANNEL_ID と ' +
        'LINE_LOGIN_CHANNEL_SECRET を登録して再デプロイしてから、もう一度押してください。',
    )
  }

  if (context.settings.line_liff_id !== '') {
    return failure(
      `LIFF アプリはすでに設定されています（${context.settings.line_liff_id}）。` +
        '作り直す場合は、会社設定の「LIFF ID」を空にして保存してから押してください。',
    )
  }

  const endpointUrl = liffEndpointUrl(await requestOrigin(), context.organizationId)

  const existing = await listLiffApps(config)
  if (!existing.ok) return failure(describeLineError(existing.error, existing.status))

  const reusable = existing.value.find((app) => app.view.url === endpointUrl)
  let liffId: string
  if (reusable !== undefined) {
    liffId = reusable.liffId
  } else {
    const created = await createLiffApp(config, {
      endpointUrl,
      // LIFF の名前に「LINE」は使えない（LINE の規則）
      description: liffDescription(context.organizationName),
    })
    if (!created.ok) return failure(describeLineError(created.error, created.status))
    liffId = created.value
  }

  await upsertSettings(context.organizationId, context.userId, { line_liff_id: liffId })
  await recordAudit(context, {
    action: 'line.liff_created',
    targetType: 'organization',
    targetId: context.organizationId,
    after: { liffId, endpointUrl, reused: reusable !== undefined },
  })

  revalidatePath(LINE_PAGE_PATH)
  revalidatePath('/settings')
  return success(
    reusable !== undefined
      ? `LINE 側にあった LIFF アプリ（${liffId}）を設定しました。`
      : `LIFF アプリを作りました（${liffId}）。下に出ている URL をリッチメニューに設定してください。`,
  )
}

/**
 * いまの設定で LINE につながるかを確かめる。設定は何も変えない。
 *
 * 1. チャネル ID とシークレットで鍵を出せるか（貼り間違いはここで分かる）
 * 2. 保存してある LIFF ID が LINE 側に実在し、行き先がこのアプリになっているか
 */
export async function checkLineLoginAction(_previous: ActionResult, _formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const config = resolveLineLoginConfig()
  if (config === null) {
    return failure('環境変数 LINE_LOGIN_CHANNEL_ID / LINE_LOGIN_CHANNEL_SECRET が読めません。登録と再デプロイを確かめてください。')
  }

  const apps = await listLiffApps(config)
  if (!apps.ok) return failure(describeLineError(apps.error, apps.status))

  const lines = ['チャネル ID とシークレットで LINE に接続できました。']

  const liffId = context.settings.line_liff_id
  if (liffId === '') {
    lines.push('LIFF アプリはまだありません。「LIFF アプリを作る」を押してください。')
    return success(lines.join('\n'))
  }

  const app = apps.value.find((item) => item.liffId === liffId)
  if (app === undefined) {
    return failure(
      `会社設定の LIFF ID（${liffId}）が、このチャネルに見つかりません。` +
        '別のチャネルの ID を貼った可能性があります。会社設定の「LIFF ID」を空にして保存し、' +
        '「LIFF アプリを作る」を押し直してください。',
    )
  }

  const expected = liffEndpointUrl(await requestOrigin(), context.organizationId)
  if (app.view.url !== expected) {
    return failure(
      `LIFF アプリの行き先が、このアプリと違います（LINE 側: ${app.view.url} ／ 正しくは: ${expected}）。` +
        'LINE Developers の LIFF タブで「エンドポイント URL」を直してください。',
    )
  }
  if (!(app.scope ?? []).includes('openid')) {
    return failure('LIFF アプリの scope に openid が入っていません。LINE Developers の LIFF タブで「openid」にチェックを入れてください。')
  }

  lines.push(`LIFF アプリ（${liffId}）が正しく設定されています。`)
  if (!context.settings.line_login_enabled) {
    lines.push('会社設定の「LINE でログインできるようにする」がまだオフです。')
  }
  return success(lines.join('\n'))
}

/** LIFF アプリの名前。会社名を使い、空なら製品名にする（LINE の規則で「LINE」は使えない）。 */
function liffDescription(label: string): string {
  const trimmed = label.trim()
  return (trimmed.length > 0 ? trimmed : 'Company OS').slice(0, 60)
}

function describeLineError(error: string, status: number | null): string {
  if (status === 400 || status === 401) {
    return (
      `LINE に断られました（${error}）。` +
      'チャネル ID とシークレットが「LINE ログイン」のチャネルのものか、貼り間違いが無いかを確かめてください。'
    )
  }
  return `LINE とのやり取りに失敗しました（${error}）。しばらくしてからもう一度お試しください。`
}
