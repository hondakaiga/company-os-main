/**
 * LINE 通知の中身を決める層。
 *
 * 【ここには I/O を書かない】
 *   送るかどうか・何と書くか、だけを決める純粋関数で構成する。
 *   実際の送信は provider.ts、記録は repository.ts が行う。
 *
 * 【金額を書くかどうかを出来事ごとに決める】
 *   LINE の通知はロック画面に出る。隣の人に見える前提で考える。
 *     ・経費の承認依頼 … 金額を書く。金額が分からないと承認の判断ができない
 *     ・給与明細の発行 … 金額を書かない。個人の収入そのもので、
 *                        通知に出す必要がない（メールと同じ方針）
 *
 * 【宛先を人の名前で決めない】
 *   「誰に送るか」は出来事の種類から決まる（本人か、承認者か、管理者か）。
 *   会社ごとに違う宛先をここに書かない。
 */

/** 通知できる出来事。設定の on / off と DB の event_type に同じ値を使う。 */
export const LINE_EVENTS = [
  'expense_submitted',
  'expense_returned',
  'expense_approved',
  'settlement_done',
  'invoice_sent',
  'payslip_issued',
  'performance_daily_summary',
  'performance_reminder',
] as const

export type LineEvent = (typeof LINE_EVENTS)[number]

/** 誰に届くか。設定画面で説明するために使う。 */
export type LineAudience = 'self' | 'approver' | 'admin'

export interface LineEventSpec {
  label: string
  /** 設定画面に出す 1 行の説明。 */
  description: string
  audience: LineAudience
}

export const LINE_EVENT_SPECS: Record<LineEvent, LineEventSpec> = {
  expense_submitted: {
    label: '経費の申請',
    description: '経費が申請されたことを承認者に知らせます。',
    audience: 'approver',
  },
  expense_returned: {
    label: '経費の差し戻し',
    description: '経費が差し戻されたことを申請した本人に知らせます。',
    audience: 'self',
  },
  expense_approved: {
    label: '経費の承認',
    description: '経費が承認されたことを申請した本人に知らせます。',
    audience: 'self',
  },
  settlement_done: {
    label: '精算の完了',
    description: '立替分の精算が終わったことを本人に知らせます。',
    audience: 'self',
  },
  invoice_sent: {
    label: '請求書の送信',
    description: '請求書を送り終えたことを管理者に知らせます。',
    audience: 'admin',
  },
  payslip_issued: {
    label: '給与明細の発行',
    description: '給与明細・支払明細書が届いたことを本人に知らせます（金額は書きません）。',
    audience: 'self',
  },
  performance_daily_summary: {
    label: '実績の提出状況（1 日 1 回）',
    description:
      'その日の提出状況を、会社で決めた時刻（初めは 22 時）に 1 通だけまとめて管理者に知らせます（例: 対象 10 名／提出 8 名／未提出 2 名）。',
    audience: 'admin',
  },
  performance_reminder: {
    label: '実績の未提出（1 日 1 回）',
    description:
      'その日の実績がまだ出ていない本人に、会社で決めた時刻（初めは 22 時）に 1 通だけ催促します（提出済みの人には送りません）。',
    audience: 'self',
  },
}

export const LINE_AUDIENCE_LABELS: Record<LineAudience, string> = {
  self: '本人',
  approver: '承認者',
  admin: '管理者',
}

export function isLineEvent(value: unknown): value is LineEvent {
  return typeof value === 'string' && (LINE_EVENTS as readonly string[]).includes(value)
}

/** 設定に入っている知らない値を捨て、重複を取り除く。 */
export function normaliseNotifyEvents(values: readonly string[]): LineEvent[] {
  const seen = new Set<LineEvent>()
  for (const value of values) {
    if (isLineEvent(value)) seen.add(value)
  }
  return LINE_EVENTS.filter((event) => seen.has(event))
}

// ── 無料枠 ───────────────────────────────────────────────────────────────────

export type QuotaState = 'ok' | 'warning' | 'exhausted'

/** 残りがこの割合を切ったら画面に警告を出す。 */
export const QUOTA_WARNING_RATIO = 0.2

export interface QuotaCheck {
  used: number
  quota: number
  remaining: number
  state: QuotaState
}

/**
 * 今月あと何通送れるか。
 *
 * quota が 0 の会社は「上限なし」ではなく「送らない」と解釈する。
 * 0 を上限なしにすると、設定を消しただけで無制限に送れてしまう。
 */
export function checkQuota(used: number, quota: number): QuotaCheck {
  const safeUsed = Number.isFinite(used) && used > 0 ? Math.floor(used) : 0
  const safeQuota = Number.isFinite(quota) && quota > 0 ? Math.floor(quota) : 0
  const remaining = Math.max(0, safeQuota - safeUsed)

  let state: QuotaState = 'ok'
  if (remaining === 0) state = 'exhausted'
  else if (remaining <= Math.ceil(safeQuota * QUOTA_WARNING_RATIO)) state = 'warning'

  return { used: safeUsed, quota: safeQuota, remaining, state }
}

// ── 送るかどうか ─────────────────────────────────────────────────────────────

export type SkipReason =
  | 'line_disabled'
  | 'event_not_selected'
  | 'not_linked'
  | 'blocked'
  | 'quota_exhausted'

export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  line_disabled: 'LINE 通知が無効になっています',
  event_not_selected: 'この出来事は通知の対象に選ばれていません',
  not_linked: '本人の LINE が連携されていません',
  blocked: '公式アカウントがブロックされています',
  quota_exhausted: '今月の送信上限に達しました',
}

export interface SendDecision {
  send: boolean
  reason: SkipReason | null
}

export interface SendConditions {
  enabled: boolean
  notifyEvents: readonly string[]
  /** 送り先の紐付け状態。未連携なら null。 */
  accountStatus: 'pending' | 'linked' | 'unlinked' | 'blocked' | null
  quota: QuotaCheck
}

/**
 * 1 通ぶんの送信可否を決める。
 *
 * 判定の順番に意味がある。「無効だから送らない」と「上限で送れない」は
 * 運用上まったく別の話なので、理由を取り違えないよう上から順に見る。
 */
export function decideSend(event: LineEvent, conditions: SendConditions): SendDecision {
  if (!conditions.enabled) return { send: false, reason: 'line_disabled' }
  if (!normaliseNotifyEvents(conditions.notifyEvents).includes(event)) {
    return { send: false, reason: 'event_not_selected' }
  }
  if (conditions.accountStatus === 'blocked') return { send: false, reason: 'blocked' }
  if (conditions.accountStatus !== 'linked') return { send: false, reason: 'not_linked' }
  if (conditions.quota.state === 'exhausted') return { send: false, reason: 'quota_exhausted' }
  return { send: true, reason: null }
}

// ── 文面 ─────────────────────────────────────────────────────────────────────

/** LINE のテキストメッセージの上限。超えると送信そのものが失敗する。 */
export const MAX_MESSAGE_LENGTH = 4_000

export interface MessageContext {
  /** 会社名。どの会社からの通知かが分かるように必ず入れる。 */
  companyName: string
  /** アプリの公開 URL（末尾のスラッシュなし）。 */
  appUrl: string
  /** 出来事ごとの差し込み。金額は円単位の整数。 */
  recipientName?: string | undefined
  actorName?: string | undefined
  amount?: number | undefined
  count?: number | undefined
  /** 提出状況のまとめに使う。 */
  total?: number | undefined
  submitted?: number | undefined
  names?: readonly string[] | undefined
  title?: string | undefined
  period?: string | undefined
  path?: string | undefined
}

const YEN = new Intl.NumberFormat('ja-JP')

function link(context: MessageContext, path: string): string {
  const base = context.appUrl.replace(/\/+$/, '')
  return base === '' ? '' : `\n${base}${path}`
}

/**
 * 通知の本文を作る。
 *
 * 1 通に詰め込みすぎない。「何が起きたか」と「どこを見ればよいか」だけを書き、
 * 判断に必要な情報はアプリ側で見てもらう。
 */
export function renderLineMessage(event: LineEvent, context: MessageContext): string {
  const company = context.companyName
  const amount = context.amount === undefined ? null : `${YEN.format(context.amount)}円`

  let body: string

  switch (event) {
    case 'expense_submitted':
      body =
        `【${company}】経費の承認依頼が届きました。\n` +
        `申請者: ${context.actorName ?? '—'}\n` +
        (amount === null ? '' : `金額: ${amount}\n`) +
        '内容を確認して承認または差し戻しをお願いします。' +
        link(context, context.path ?? '/expenses/approvals')
      break

    case 'expense_returned':
      body =
        `【${company}】申請した経費が差し戻されました。\n` +
        (amount === null ? '' : `金額: ${amount}\n`) +
        '内容を直して出し直してください。' +
        link(context, context.path ?? '/expenses')
      break

    case 'expense_approved':
      body =
        `【${company}】申請した経費が承認されました。` +
        (amount === null ? '' : `\n金額: ${amount}`) +
        link(context, context.path ?? '/expenses')
      break

    case 'settlement_done':
      body =
        `【${company}】立替分の精算が完了しました。` +
        (amount === null ? '' : `\n精算額: ${amount}`) +
        link(context, context.path ?? '/expenses')
      break

    case 'invoice_sent':
      body =
        `【${company}】請求書を送信しました。\n` +
        `請求書: ${context.title ?? '—'}` +
        (amount === null ? '' : `\n金額: ${amount}`) +
        link(context, context.path ?? '/invoices')
      break

    case 'payslip_issued':
      // 金額は書かない。通知に出す必要がなく、ロック画面に出ると困る
      body =
        `【${company}】${context.title ?? '給与明細'}が発行されました。` +
        (context.period === undefined ? '' : `\n対象: ${context.period}`) +
        '\nアプリまたはメールでご確認ください。' +
        link(context, context.path ?? '/payslips')
      break

    case 'performance_daily_summary': {
      const total = context.total ?? 0
      const submitted = context.submitted ?? 0
      const missing = context.count ?? 0
      body =
        `【${company}】${context.period ?? '本日'}の実績の提出状況です。\n` +
        `対象 ${total} 名 ／ 提出 ${submitted} 名 ／ 未提出 ${missing} 名` +
        // 誰が出していないかまで書く。人数だけでは、結局だれかが一覧を見に行くことになる
        (missing > 0 && context.names !== undefined && context.names.length > 0
          ? `\n未提出: ${context.names.join('、')}`
          : '') +
        (missing === 0 ? '\n全員ぶんそろっています。' : '') +
        link(context, context.path ?? '/performance/summary')
      break
    }

    case 'performance_reminder':
      body =
        `【${company}】${context.period ?? '本日'}の実績がまだ出ていません。` +
        '\n本日中に入れてください。' +
        link(context, context.path ?? '/performance')
      break
  }

  return body.length > MAX_MESSAGE_LENGTH ? `${body.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : body
}

// ── 連携コード ───────────────────────────────────────────────────────────────

/** 連携コードの桁数。 */
export const LINK_CODE_LENGTH = 6

/**
 * トークに送られてきた文章から連携コードを取り出す。
 *
 * 「123456」だけでなく「連携コード 123456 です」「123-456」も通す。
 * 迷わせないことが目的なので、受け取り方は広くする。
 * 6 桁の数字が 2 つ以上あるときは、取り違えを避けて null を返す。
 */
export function extractLinkCode(text: string): string | null {
  if (typeof text !== 'string') return null

  const digitsOnly = text.replace(/[^0-9]/g, '')
  // 全体が 6 桁ちょうど（「123-456」「コード: 123456」など）
  if (digitsOnly.length === LINK_CODE_LENGTH) return digitsOnly

  const matches = text.match(/(?<![0-9])[0-9]{6}(?![0-9])/g)
  if (matches === null || matches.length !== 1) return null
  return matches[0] ?? null
}

/** 連携できたときに本人へ返す文。 */
export function renderLinkSuccess(companyName: string, memberName: string): string {
  return (
    `【${companyName}】LINE の連携が完了しました。\n` +
    `${memberName} さんとして通知をお送りします。\n` +
    '解除したいときは、アプリの「LINE 連携」から行えます。'
  )
}

/** 連携できなかったときに本人へ返す文。何をすればよいかまで書く。 */
export function renderLinkFailure(reason: string): string {
  switch (reason) {
    case 'code_expired':
      return '連携コードの有効期限（10 分）が切れています。アプリでもう一度コードを出してから送ってください。'
    case 'code_not_found':
      return 'その連携コードは見つかりませんでした。アプリの「LINE 連携」に出ている 6 桁の数字をそのまま送ってください。'
    default:
      return '連携できませんでした。アプリの「LINE 連携」からコードを出し直してください。'
  }
}
