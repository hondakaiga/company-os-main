/**
 * 受領請求書のルール（純粋関数）。
 *
 * 【AI の結果は下書き】
 *   AI が読んだ値は「確認前の候補」。確認済・支払済にするのは必ず人（要件 6-8）。
 *   ここでは AI の揺れた出力を安全な形に直し、直せないものは捨てる。
 */

import { normaliseAmount, normaliseConfidence, normaliseDate } from '@/modules/ai/domain/extraction'

export const RECEIVED_INVOICE_STATUSES = ['unconfirmed', 'confirmed', 'paid'] as const
export type ReceivedInvoiceStatus = (typeof RECEIVED_INVOICE_STATUSES)[number]

export function isReceivedInvoiceStatus(value: unknown): value is ReceivedInvoiceStatus {
  return typeof value === 'string' && (RECEIVED_INVOICE_STATUSES as readonly string[]).includes(value)
}

export const RECEIVED_STATUS_LABELS: Record<ReceivedInvoiceStatus, string> = {
  unconfirmed: '未確認',
  confirmed: '確認済（未払い）',
  paid: '支払済',
}

export function receivedStatusTone(status: ReceivedInvoiceStatus): 'orange' | 'blue' | 'green' {
  switch (status) {
    case 'unconfirmed':
      return 'orange'
    case 'confirmed':
      return 'blue'
    case 'paid':
      return 'green'
  }
}

// ---------------------------------------------------------------------------
// 対象外（請求書ではないメール）
//
// メール転送では、受信アドレスに届いたメールがすべて 1 件として登録される。
// AI に請求書かどうかを判定させて自動で捨てる作りにはしていない
// （本物の請求書を捨てて支払いを落とす方が実害が大きい）。
// 人が理由を書いて一覧から外す。行は消さず、いつでも戻せる。
// ---------------------------------------------------------------------------

/** 対象外にする理由の最大文字数。 */
export const DISMISS_REASON_MAX = 200

/** 対象外にできるのは「未確認」で、まだ外していないものだけ。 */
export function canDismiss(status: ReceivedInvoiceStatus, dismissedAt: string | null): boolean {
  return status === 'unconfirmed' && dismissedAt === null
}

export type DismissReasonCheck = { ok: true; reason: string } | { ok: false; message: string }

/**
 * 対象外にする理由を確かめる。
 * 理由を必須にするのは、後から見た人が「なぜ請求書でないと判断したか」を
 * 確かめられるようにするため（DB のトリガでも空を拒否する）。
 */
export function checkDismissReason(input: string | null): DismissReasonCheck {
  const reason = (input ?? '').trim()
  if (reason === '') {
    return { ok: false, message: '対象外にする理由を入力してください（例: 広告メールのため）。' }
  }
  if (reason.length > DISMISS_REASON_MAX) {
    return { ok: false, message: `理由は ${DISMISS_REASON_MAX} 文字までにしてください。` }
  }
  return { ok: true, reason }
}

export const SOURCE_LABELS: Record<string, string> = {
  inbound_email: 'メール転送',
  upload: '画面から登録',
}

// ---------------------------------------------------------------------------
// 支払期日の警告
// ---------------------------------------------------------------------------

/** 期日の何日前から「もうすぐ」と表示するか。 */
export const DUE_SOON_DAYS = 7

export type DueState = 'overdue' | 'due_soon' | 'ok' | 'none'

/**
 * 支払期日の状態。支払済と期日なしは警告しない。
 * 日付は 'YYYY-MM-DD' の文字列で比べる（時差の影響を受けない）。
 */
export function dueState(status: ReceivedInvoiceStatus, dueDate: string | null, today: string): DueState {
  if (status === 'paid' || dueDate === null) return 'none'
  if (dueDate < today) return 'overdue'

  const limit = addDays(today, DUE_SOON_DAYS)
  return dueDate <= limit ? 'due_soon' : 'ok'
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const value = new Date(Date.UTC(y, m - 1, d + days))
  return value.toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// AI の読み取り結果
// ---------------------------------------------------------------------------

export interface RawInvoiceExtraction {
  issuer_name?: unknown
  registration_number?: unknown
  invoice_number?: unknown
  amount?: unknown
  issue_date?: unknown
  due_date?: unknown
  confidence?: unknown
}

export interface InvoiceExtraction {
  issuerName: string | null
  /** 'T' + 13 桁。形式が違えば null。 */
  registrationNumber: string | null
  invoiceNumber: string | null
  /** 税込の請求金額（円）。 */
  amount: number | null
  issueDate: string | null
  dueDate: string | null
  confidence: number
}

function shortText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.replace(/\s+/g, ' ').trim()
  if (text === '' || text.toLowerCase() === 'null') return null
  return text.slice(0, max)
}

/** 適格請求書発行事業者の登録番号（T + 13 桁）に直す。全角・ハイフン・空白を許す。 */
export function normaliseRegistrationNumber(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value
    .replace(/[０-９Ｔｔ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s\-‐－ー]/g, '')
    .toUpperCase()
  const digits = text.startsWith('T') ? text.slice(1) : text
  return /^\d{13}$/.test(digits) ? `T${digits}` : null
}

export function normaliseInvoiceExtraction(raw: RawInvoiceExtraction): InvoiceExtraction {
  const issueDate = normaliseDate(raw.issue_date)
  let dueDate = normaliseDate(raw.due_date)

  // 期日が請求日より前なら、どちらかを誤読している。期日を捨てて人に入れてもらう
  if (issueDate !== null && dueDate !== null && dueDate < issueDate) dueDate = null

  return {
    issuerName: shortText(raw.issuer_name, 200),
    registrationNumber: normaliseRegistrationNumber(raw.registration_number),
    invoiceNumber: shortText(raw.invoice_number, 100),
    amount: normaliseAmount(raw.amount),
    issueDate,
    dueDate,
    confidence: normaliseConfidence(raw.confidence),
  }
}

// ---------------------------------------------------------------------------
// 取引先の推定
// ---------------------------------------------------------------------------

export interface PartnerCandidate {
  id: string
  name: string
  invoiceRegistrationNumber: string | null
}

const CORPORATE_WORDS = /(株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|（株）|\(株\)|㈱|（有）|\(有\)|㈲)/g

/** 会社名の比較用。法人格・空白・記号を除き、全角英数を半角にする。 */
export function normaliseCompanyName(name: string): string {
  return name
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(CORPORATE_WORDS, '')
    .replace(/[\s・．.,，、\-‐－]/g, '')
    .toLowerCase()
}

/**
 * AI が読んだ発行元から、取引先マスタの候補を 1 件選ぶ。
 *
 *   1. 登録番号が一致 → 確実
 *   2. 法人格を除いた名前が一致 → 候補
 *   迷う場合（名前が一致する取引先が複数）は選ばない。人が選ぶ。
 */
export function guessPartner(
  extraction: Pick<InvoiceExtraction, 'issuerName' | 'registrationNumber'>,
  partners: readonly PartnerCandidate[],
): string | null {
  if (extraction.registrationNumber !== null) {
    const byNumber = partners.filter((p) => p.invoiceRegistrationNumber === extraction.registrationNumber)
    if (byNumber.length === 1) return byNumber[0]!.id
  }

  if (extraction.issuerName === null) return null
  const target = normaliseCompanyName(extraction.issuerName)
  if (target === '') return null

  const byName = partners.filter((p) => normaliseCompanyName(p.name) === target)
  return byName.length === 1 ? byName[0]!.id : null
}

// ---------------------------------------------------------------------------
// メール転送（Inbound）
// ---------------------------------------------------------------------------

/** "山田 <a@example.com>" や "A@Example.com" からアドレスだけを小文字で取り出す。 */
export function extractAddress(value: string): string | null {
  const bracket = /<([^<>\s]+@[^<>\s]+)>/.exec(value)
  const address = (bracket ? bracket[1]! : value).trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+$/.test(address) ? address : null
}

export interface InboundRoute {
  organizationId: string
  inboundAddress: string
}

/**
 * 受信したメールの宛先から、どの会社宛てかを決める。
 *
 * 1 つの Company OS に 1 社という運用が基本だが、同じ環境に複数社がいても
 * 宛先アドレスで振り分けられるようにしておく。一致しなければ null（取り込まない）。
 */
export function routeInboundEmail(recipients: readonly string[], routes: readonly InboundRoute[]): string | null {
  const addresses = new Set(recipients.map(extractAddress).filter((a): a is string => a !== null))

  const matched = routes.filter((route) => addresses.has(route.inboundAddress.trim().toLowerCase()))
  const ids = new Set(matched.map((route) => route.organizationId))

  return ids.size === 1 ? [...ids][0]! : null
}

/** 取り込む添付ファイルの種類。 */
const ACCEPTED_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

/** 1 ファイルの上限。これより大きい添付は請求書ではないとみなして取り込まない。 */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

/**
 * 添付ファイルの種類を判定する。MIME が汎用（application/octet-stream）でも、
 * 拡張子が .pdf なら PDF として扱う（メールソフトによってはそう付く）。
 */
export function acceptedAttachmentType(contentType: string | null, filename: string | null): string | null {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase()
  if (type in ACCEPTED_TYPES) return type === 'image/jpg' ? 'image/jpeg' : type

  const extension = (filename ?? '').toLowerCase().split('.').pop()
  if (extension === 'pdf') return 'application/pdf'
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg'
  if (extension === 'png') return 'image/png'
  return null
}

/** 保存用のファイル名。パスに使えない文字を除く。 */
export function safeAttachmentName(filename: string | null, mimeType: string): string {
  const extension = ACCEPTED_TYPES[mimeType] ?? 'bin'
  const base = (filename ?? '')
    .replace(/\.[^.]+$/, '')
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 60)
  return `${base === '' ? 'received' : base}.${extension}`
}
