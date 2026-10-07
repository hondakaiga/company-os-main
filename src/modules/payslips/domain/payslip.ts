/**
 * 給与明細 / 支払明細書のドメイン（純粋関数）。
 *
 * 【雇用と業務委託を 1 つの形で扱う】
 *   どちらも「支給の行」と「控除の行」を並べ、差引支給額を出す形は同じ。
 *   業務委託の源泉徴収税は控除の行、雇用の社会保険料も控除の行である。
 *   違うのは表題と言葉づかいだけなので、kind で切り替える。
 *
 * 【合計はここで計算しない】
 *   最終的な合計は DB（app.save_payslip）が行から計算する。
 *   ここの計算は画面にその場で出すためのもので、保存される値ではない。
 *   同じ式を 2 か所に書くことになるが、
 *   「人が合計を入力できる経路を作らない」ほうを優先する。
 *
 * 【控除も正の数で持つ】
 *   マイナスの入力を許すと、支給の行にマイナスを入れて控除のつもりになる、
 *   というすれ違いが起きる。差し引きは合計の計算で行う。
 */

export const PAYSLIP_KINDS = ['salary', 'contract'] as const
export type PayslipKind = (typeof PAYSLIP_KINDS)[number]

export function isPayslipKind(value: unknown): value is PayslipKind {
  return typeof value === 'string' && (PAYSLIP_KINDS as readonly string[]).includes(value)
}

/** 表題。PDF の見出しにもそのまま使う。 */
export const PAYSLIP_TITLES: Record<PayslipKind, string> = {
  salary: '給与明細',
  contract: '支払明細書',
}

export const PAYSLIP_KIND_LABELS: Record<PayslipKind, string> = {
  salary: '雇用（給与明細）',
  contract: '業務委託（支払明細書）',
}

/** 支給の欄の呼び方。雇用と業務委託で言葉が変わる。 */
export const EARNING_LABELS: Record<PayslipKind, string> = {
  salary: '支給',
  contract: '報酬',
}

export const DEDUCTION_LABELS: Record<PayslipKind, string> = {
  salary: '控除',
  contract: '差引',
}

/** 差引支給額の呼び方。 */
export const NET_LABELS: Record<PayslipKind, string> = {
  salary: '差引支給額',
  contract: 'お支払額',
}

/**
 * よく使う行の候補。空の明細から打ち始めるときの手がかりにする。
 *
 * 【会社固有の値ではない】
 *   どの会社でも使う一般的な名前だけを置く。
 *   金額は入れない。会社ごとの金額や項目は、画面で足して使う。
 */
export const SUGGESTED_ITEMS: Record<PayslipKind, { earnings: string[]; deductions: string[] }> = {
  salary: {
    earnings: ['基本給', '歩合給', '時間外手当', '通勤手当', '立替精算'],
    deductions: ['健康保険料', '厚生年金保険料', '雇用保険料', '所得税', '住民税'],
  },
  contract: {
    earnings: ['業務委託報酬', '歩合報酬', '立替精算'],
    deductions: ['源泉徴収税'],
  },
}

export const PAYSLIP_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'sending',
  'sent',
  'discarded',
] as const
export type PayslipStatus = (typeof PAYSLIP_STATUSES)[number]

export function isPayslipStatus(value: unknown): value is PayslipStatus {
  return typeof value === 'string' && (PAYSLIP_STATUSES as readonly string[]).includes(value)
}

export const PAYSLIP_STATUS_LABELS: Record<PayslipStatus, string> = {
  draft: '下書き',
  pending_approval: '送信待ち（未送信）',
  approved: '承認済み・未送信',
  sending: '送信中',
  sent: '送信済み',
  discarded: '破棄',
}

export function payslipStatusTone(
  status: PayslipStatus,
): 'gray' | 'blue' | 'green' | 'orange' | 'red' {
  switch (status) {
    case 'draft':
      return 'gray'
    case 'pending_approval':
      return 'orange'
    case 'approved':
      return 'blue'
    case 'sending':
      return 'blue'
    case 'sent':
      return 'green'
    case 'discarded':
      return 'red'
  }
}

/** 送信前の明細だけ直せる。送ったものは破棄して作り直す。 */
export function canEditPayslip(status: PayslipStatus): boolean {
  return status === 'draft' || status === 'pending_approval'
}

export function canSendPayslip(status: PayslipStatus): boolean {
  return status === 'pending_approval' || status === 'approved'
}

export function canDiscardPayslip(status: PayslipStatus): boolean {
  return status !== 'sending' && status !== 'discarded'
}

export const PAYSLIP_SECTIONS = ['earning', 'deduction'] as const
export type PayslipSection = (typeof PAYSLIP_SECTIONS)[number]

export interface PayslipItemInput {
  section: PayslipSection
  name: string
  amount: number
}

export interface PayslipTotals {
  gross: number
  deduction: number
  net: number
}

/** 画面にその場で出す合計。保存される値は DB が計算する。 */
export function previewTotals(items: readonly PayslipItemInput[]): PayslipTotals {
  let gross = 0
  let deduction = 0

  for (const item of items) {
    if (!Number.isSafeInteger(item.amount) || item.amount < 0) continue
    if (item.section === 'earning') gross += item.amount
    else deduction += item.amount
  }

  return { gross, deduction, net: gross - deduction }
}

export interface PayslipIssue {
  lineNo: number
  message: string
}

/** 1 枚ぶんの行を検査する。DB と同じ規則を画面にも置く。 */
export function checkPayslipItems(items: readonly PayslipItemInput[]): {
  items: PayslipItemInput[]
  issues: PayslipIssue[]
} {
  const issues: PayslipIssue[] = []
  const kept: PayslipItemInput[] = []

  items.forEach((item, index) => {
    const lineNo = index + 1
    const name = item.name.trim()

    // 名前も金額も空の行は、使わなかった行として落とす
    if (name === '' && (item.amount === 0 || Number.isNaN(item.amount))) return

    if (name === '') {
      issues.push({ lineNo, message: '項目名を入れてください。' })
      return
    }
    if (!Number.isSafeInteger(item.amount) || item.amount < 0) {
      issues.push({ lineNo, message: '金額は 0 以上の整数で入れてください。' })
      return
    }

    kept.push({ section: item.section, name, amount: item.amount })
  })

  if (kept.length === 0) {
    issues.push({ lineNo: 0, message: '明細を 1 行以上入れてください。' })
  }

  const totals = previewTotals(kept)
  if (totals.deduction > totals.gross) {
    issues.push({
      lineNo: 0,
      message: `控除の合計（${totals.deduction.toLocaleString('ja-JP')} 円）が支給の合計（${totals.gross.toLocaleString('ja-JP')} 円）を超えています。`,
    })
  }

  return { items: kept, issues }
}

const REASON_MESSAGES: Record<string, string> = {
  member_not_found: '対象のメンバーが見つかりません。',
  not_a_member: 'この会社のメンバーではないため操作できません。',
  insufficient_role: 'この操作を行う権限がありません（管理者のみ）。',
  invalid_kind: '支払の種類を選び直してください。',
  invalid_month: '対象の年月が正しくありません。',
  items_required: '明細を 1 行以上入れてください。',
  too_many_items: '明細は 100 行までです。',
  invalid_item: '明細の内容を確かめてください（項目名と金額）。',
  deduction_exceeds_gross: '控除の合計が支給の合計を超えています。',
  payslip_not_found: '明細が見つかりません。',
  not_editable: 'この明細はもう直せません。送信済みの明細は破棄して作り直してください。',
  not_sendable: 'この明細は送信できる状態ではありません。画面を再読み込みしてください。',
  not_sending: 'この明細は送信中ではありません。画面を再読み込みしてください。',
  not_discardable: 'この明細は破棄できません（送信中・破棄済み）。',
  pdf_required: 'PDF を作成できなかったため送信を中止しました。',
  invalid_recipient: '送信先のメールアドレスの形式が正しくありません。',
  recipient_required: '送信先のメールアドレスを入力してください。',
  too_many_recipients: '送信先は 5 件までです。',
  // 1 人 1 月 1 枚の制約に当たったとき
  duplicate_month: 'その人のその月の明細はすでにあります。既存の明細を直すか、破棄してください。',
}

export function describePayslipReason(reason: string, extra?: { lineNo?: number }): string {
  if (reason === 'invalid_item' && extra?.lineNo !== undefined) {
    return `${extra.lineNo} 行目の明細を確かめてください（項目名と金額）。`
  }
  return (
    REASON_MESSAGES[reason] ??
    '処理を完了できませんでした。画面を再読み込みしてやり直してください。'
  )
}

/** 'YYYY-MM-DD' → 'YYYY/MM/DD'。空欄は「—」。 */
export function formatPayDate(value: string | null): string {
  if (value === null || value === '') return '—'
  return value.replaceAll('-', '/')
}

// ---------------------------------------------------------------------------
// 本人へ送るメールの文面
//
// 【金額を本文に書かない】
//   メールは誤送信と転送が起きる。金額は PDF の中だけにとどめ、
//   本文には「何月分の明細か」までしか書かない。
//   差し込み項目にも金額は用意しない。
// ---------------------------------------------------------------------------

const DEFAULT_PAYSLIP_MAIL_BODY = [
  '{{recipient_name}} 様',
  '',
  'いつもありがとうございます。',
  '{{company_name}}です。',
  '',
  '{{year}}年{{month}}月分の{{title}}を添付にてお送りします。',
  'ご確認のほどよろしくお願いいたします。',
  '',
  '内容にお心当たりのない点がありましたら、本メールへご返信ください。',
  '',
  '─────────────────────',
  '{{from_name}}',
  '{{contact_email}}',
  '─────────────────────',
].join('\n')

export interface PayslipMailInput {
  subjectTemplate: string
  bodyTemplate: string
  kind: PayslipKind
  year: number
  month: number
  recipientName: string
  companyName: string
  fromName: string | null
  contactEmail: string | null
}

/** テンプレートで使える差し込み項目。金額は意図的に含めない。 */
export const PAYSLIP_MAIL_PLACEHOLDERS = [
  'title',
  'year',
  'month',
  'recipient_name',
  'company_name',
  'from_name',
  'contact_email',
] as const

function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, key: string) =>
    key in values ? values[key]! : match,
  )
}

export function renderPayslipMail(input: PayslipMailInput): { subject: string; text: string } {
  const values: Record<string, string> = {
    title: PAYSLIP_TITLES[input.kind],
    year: String(input.year),
    month: String(input.month),
    recipient_name: input.recipientName,
    company_name: input.companyName,
    from_name: input.fromName ?? input.companyName,
    contact_email: input.contactEmail ?? '',
  }

  const bodyTemplate =
    input.bodyTemplate.trim() === '' ? DEFAULT_PAYSLIP_MAIL_BODY : input.bodyTemplate

  const text = fillTemplate(bodyTemplate, values)
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()

  return { subject: fillTemplate(input.subjectTemplate, values).trim(), text }
}
