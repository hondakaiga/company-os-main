/**
 * 請求書の状態・操作可否・メール文面（純粋関数）。
 *
 * 【最終的な判定は DB 関数が行う】
 *   ここにある可否判定は、画面にボタンを出すかどうかを決めるためのもの。
 *   実際の権限・状態の検査は app.save_invoice / begin_invoice_send /
 *   discard_invoice が行う（015_invoice_issuance.sql）。
 *   両者がずれた場合は DB が正しく、画面には DB の理由がそのまま表示される。
 *
 * 【会社固有情報を持たない】
 *   会社名・差出人・テンプレートはすべて引数で受け取る。
 */

import { can, type Access, type MemberRole } from '@/modules/auth/domain/roles'

export const INVOICE_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'scheduled',
  'sending',
  'sent',
  'discarded',
] as const

export type InvoiceStatus = (typeof INVOICE_STATUSES)[number]

export function isInvoiceStatus(value: unknown): value is InvoiceStatus {
  return typeof value === 'string' && (INVOICE_STATUSES as readonly string[]).includes(value)
}

/** 画面に出す状態名。色だけに頼らずテキストで示す（docs/ui-rules.md 4 章）。 */
export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: '下書き',
  pending_approval: '送信待ち（承認前）',
  approved: '承認済み・未送信',
  scheduled: '予約済み',
  sending: '送信中',
  sent: '送信済み',
  discarded: '破棄',
}

/** 状態の色分け（docs/ui-rules.md 4 章）。 */
export function invoiceStatusTone(status: InvoiceStatus): 'gray' | 'blue' | 'green' | 'orange' | 'red' {
  switch (status) {
    case 'draft':
    case 'discarded':
      return 'gray'
    case 'pending_approval':
    case 'scheduled':
    case 'sending':
      return 'blue'
    case 'sent':
      return 'green'
    case 'approved':
      // 承認されたのに送れていない状態。人の対応が要る。
      return 'orange'
  }
}

/** 内容を修正できるか。承認後の修正は承認者だけ（承認を取り消すことになるため）。 */
export function canEditInvoice(status: InvoiceStatus, access: MemberRole | Access): boolean {
  if (status === 'pending_approval') return can(access, 'invoice.create')
  if (status === 'approved' || status === 'scheduled') return can(access, 'invoice.send')
  return false
}

/** 送信・予約承認ができるか。 */
export function canSendInvoice(status: InvoiceStatus, access: MemberRole | Access): boolean {
  return can(access, 'invoice.send') && (status === 'pending_approval' || status === 'approved')
}

/** 破棄できるか。承認前の請求書は作成者本人も破棄できる。 */
export function canDiscardInvoice(
  status: InvoiceStatus,
  access: MemberRole | Access,
  isCreator: boolean,
): boolean {
  if (status === 'sent' || status === 'sending' || status === 'discarded') return false
  if (can(access, 'invoice.send')) return true
  return status === 'pending_approval' && isCreator
}

// ---------------------------------------------------------------------------
// DB 関数が返す理由 → 利用者向けの日本語
// ---------------------------------------------------------------------------

const REASON_MESSAGES: Record<string, string> = {
  partner_not_found: '取引先が見つかりません。一覧から選び直してください。',
  partner_name_required: '新規取引先の会社名を入力してください。',
  invalid_honorific: '敬称は「御中」か「様」を選んでください。',
  invalid_payment_term: '支払サイトを選び直してください。',
  send_at_required: '「日時を指定して予約」を選んだ場合は、予約日時を入力してください。',
  not_a_member: 'この会社のメンバーではないため操作できません。',
  insufficient_role: 'この操作を行う権限がありません。承認者（管理者）に依頼してください。',
  subject_required: '件名を入力してください。',
  date_required: '請求日と支払期日を入力してください。',
  items_required: '明細を 1 行以上入力してください。',
  too_many_items: '明細は 200 行までです。請求書を分けてください。',
  invalid_item: '明細の内容を確認してください。',
  invalid_prefix:
    '請求書番号の接頭辞が不正です。会社設定 → 請求書で、英数字・ハイフン・アンダースコアのみにしてください。',
  invoice_not_found: '請求書が見つかりません。',
  not_editable: 'この請求書は修正できません。送信済みの請求書は「訂正して再発行」してください。',
  not_sendable: 'この請求書は送信できる状態ではありません。画面を再読み込みしてください。',
  invalid_recipient: '送信先のメールアドレスの形式が正しくありません。',
  recipient_required: '送信先のメールアドレスを入力してください。',
  too_many_recipients: '送信先は 10 件までです。',
  pdf_required: 'PDF を作成できなかったため送信を中止しました。',
  schedule_in_past: '予約時刻は、今より後の時刻を指定してください。',
  invalid_mode: '送信方法が不正です。',
  not_discardable: 'この請求書は破棄できません（送信済み・送信中・破棄済み）。',
  not_sending: 'この請求書は送信中ではありません。画面を再読み込みしてください。',
  bank_account_not_found:
    '選んだ振込先が見つかりません。別の口座を選ぶか、「振込先」の画面で登録し直してください。',
  still_sending: '送信を始めてから 10 分たっていません。しばらく待ってから確認してください。',

  // 入金の記録（022）
  invoice_not_sent: 'まだ送信していない請求書には入金を記録できません。',
  paid_on_required: '入金日を入力してください。',
  paid_on_in_future: '入金日に未来の日付は入れられません。通帳に入った日を入力してください。',
  amount_must_be_positive: '入金額は 1 円以上の数字で入力してください。',
  amount_exceeds_outstanding: '入金額が残額を超えています。金額を確認してください。',
  payment_not_found: 'その入金の記録が見つかりません。画面を再読み込みしてください。',
  payment_already_voided: 'その入金はすでに取り消し済みです。',
  void_reason_required: '取り消す理由を入力してください。',
}

export function describeInvoiceReason(
  reason: string,
  extra?: { lineNo?: number; address?: string; remaining?: number },
): string {
  const base = REASON_MESSAGES[reason] ?? '処理を完了できませんでした。画面を再読み込みしてやり直してください。'
  if (reason === 'invalid_item' && extra?.lineNo !== undefined) {
    return `${extra.lineNo} 行目の明細を確認してください（品目名・数量・単価・税率）。`
  }
  if (reason === 'invalid_recipient' && extra?.address !== undefined) {
    return `送信先「${extra.address}」の形式が正しくありません。`
  }
  // 残額を添える。「超えています」だけでは、いくらにすればよいか分からない
  if (reason === 'amount_exceeds_outstanding' && extra?.remaining !== undefined) {
    return `入金額が残額を超えています。この請求書の残額は ${new Intl.NumberFormat('ja-JP').format(extra.remaining)} 円です。`
  }
  return base
}

// ---------------------------------------------------------------------------
// メール文面（要件 7-3）
// ---------------------------------------------------------------------------

/**
 * 既定の本文。要件 7-3 の GAS 版を継承する。
 *
 * 【本文に金額・請求書番号・支払期限を書かない】
 *   コンプライアンス上の判断（要件 7-3）。詳細は添付 PDF にある。
 *   会社がテンプレートを上書きする場合も、この方針は画面で注意書きする。
 */
export const DEFAULT_INVOICE_MAIL_BODY = [
  '{{partner_name}}',
  'ご担当者様',
  '',
  'いつもお世話になっております。',
  '{{company_name}}でございます。',
  '',
  '請求書を添付にてお送りいたします。',
  '内容をご確認のうえ、ご査収のほどよろしくお願いいたします。',
  '',
  'ご不明な点がございましたら、本メールへご返信ください。',
  '今後ともよろしくお願い申し上げます。',
  '',
  '─────────────────────',
  '{{from_name}}',
  '{{contact_email}}',
  '─────────────────────',
].join('\n')

export interface InvoiceMailInput {
  subjectTemplate: string
  bodyTemplate: string
  /** 請求書の件名（請求概要）。 */
  subject: string
  companyName: string
  partnerName: string
  fromName: string | null
  contactEmail: string | null
}

/** テンプレートで使える差し込み項目。金額・番号・期限は意図的に含めない。 */
export const MAIL_PLACEHOLDERS = ['subject', 'company_name', 'partner_name', 'from_name', 'contact_email'] as const

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, key: string) =>
    key in values ? values[key]! : match,
  )
}

export function renderInvoiceMail(input: InvoiceMailInput): { subject: string; text: string } {
  const values: Record<string, string> = {
    subject: input.subject,
    company_name: input.companyName,
    partner_name: input.partnerName,
    from_name: input.fromName ?? input.companyName,
    contact_email: input.contactEmail ?? '',
  }

  const bodyTemplate = input.bodyTemplate.trim() === '' ? DEFAULT_INVOICE_MAIL_BODY : input.bodyTemplate

  const text = fill(bodyTemplate, values)
    // 未設定の項目で空行だけが残らないようにする
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()

  return { subject: fill(input.subjectTemplate, values).trim(), text }
}

// ---------------------------------------------------------------------------
// 予約時刻（JST）
// ---------------------------------------------------------------------------

/**
 * 画面の「日付」「時刻」（JST）を ISO 8601 の日時に変換する。
 * 形式が違う場合は null。
 */
export function jstToIso(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null
  const iso = `${date}T${time}:00+09:00`
  return Number.isNaN(Date.parse(iso)) ? null : new Date(iso).toISOString()
}

/** ISO 8601 の日時を JST の 'YYYY/MM/DD HH:mm' で表示する。 */
export function formatJstDateTime(iso: string | null): string {
  if (iso === null) return '—'
  const parts = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso))

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}/${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`
}

/** 'YYYY-MM-DD' を 'YYYY/MM/DD' で表示する。 */
export function formatDate(value: string | null): string {
  return value === null ? '—' : value.replaceAll('-', '/')
}

/** 「送信中」のまま、この時間を過ぎたら止まったとみなして確認できるようにする（015 の 13 と揃える）。 */
export const STUCK_SENDING_MINUTES = 10

export function isStuckSending(status: InvoiceStatus, lastSendAttemptAt: string | null, now: Date): boolean {
  if (status !== 'sending') return false
  if (lastSendAttemptAt === null) return true
  return now.getTime() - new Date(lastSendAttemptAt).getTime() >= STUCK_SENDING_MINUTES * 60_000
}

/** ISO 8601 の日時を、JST の入力欄用の { date: 'YYYY-MM-DD', time: 'HH:mm' } に分ける。 */
export function isoToJstParts(iso: string | null): { date: string; time: string } | null {
  if (iso === null || Number.isNaN(Date.parse(iso))) return null
  const shifted = new Date(Date.parse(iso) + 9 * 3_600_000).toISOString()
  return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) }
}

/** 入力欄 datetime-local の値（'YYYY-MM-DDTHH:mm'、日本時間として扱う）を ISO 8601 にする。 */
export function jstLocalToIso(value: string | null): string | null {
  if (value === null) return null
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value.trim())
  return match ? jstToIso(match[1]!, match[2]!) : null
}
