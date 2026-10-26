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

import { divideAndRound, type RoundMode } from '@/modules/shared/domain/integer-math'

/**
 * 明細の種類（ADR 0021）。書式がまったく違う。
 *   salary   給与明細書（雇用・毎月）: 勤怠・支給・控除・合計
 *   bonus    賞与明細書（雇用）: 支給・控除・合計。会社設定 payroll_bonus_enabled でオンにした会社だけ
 *   contract 支払明細書（業務委託）: 税抜の報酬・消費税・立替経費・源泉徴収税・お支払額。登録番号を載せる
 */
export const PAYSLIP_KINDS = ['salary', 'bonus', 'contract'] as const
export type PayslipKind = (typeof PAYSLIP_KINDS)[number]

export function isPayslipKind(value: unknown): value is PayslipKind {
  return typeof value === 'string' && (PAYSLIP_KINDS as readonly string[]).includes(value)
}

/** 表題。PDF の見出しにもそのまま使う。 */
export const PAYSLIP_TITLES: Record<PayslipKind, string> = {
  salary: '給与明細書',
  bonus: '賞与明細書',
  contract: '支払明細書',
}

export const PAYSLIP_KIND_LABELS: Record<PayslipKind, string> = {
  salary: '給与（雇用・毎月）',
  bonus: '賞与（雇用）',
  contract: '業務委託',
}

/** 支給の欄の呼び方。 */
export const EARNING_LABELS: Record<PayslipKind, string> = {
  salary: '支給',
  bonus: '支給',
  contract: '報酬',
}

export const DEDUCTION_LABELS: Record<PayslipKind, string> = {
  salary: '控除',
  bonus: '控除',
  contract: '差引',
}

/** 差引支給額の呼び方。 */
export const NET_LABELS: Record<PayslipKind, string> = {
  salary: '差引支給額',
  bonus: '差引支給額',
  contract: 'お支払額',
}

/** 雇用（給与・賞与）の明細か */
export function isEmploymentKind(kind: PayslipKind): boolean {
  return kind !== 'contract'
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
  bonus: {
    earnings: ['賞与'],
    deductions: ['健康保険料', '厚生年金保険料', '雇用保険料', '所得税'],
  },
  contract: {
    earnings: ['業務委託報酬', '歩合報酬', '立替経費'],
    deductions: ['源泉徴収税'],
  },
}

/** 税の対象から外す行の名前の目安（入れたときに「対象外」の印を付ける）。 */
export function suggestTaxable(kind: PayslipKind, name: string): boolean {
  const trimmed = name.trim()
  if (kind === 'contract') return !/立替/.test(trimmed)
  // 年末調整の還付は所得税を返すもので、給与ではない（040）
  return !/通勤|立替|年末調整/.test(trimmed)
}

/** 行の「税の対象外」の印の呼び方 */
export const NON_TAXABLE_LABELS: Record<PayslipKind, string> = {
  salary: '非課税（所得税の対象外。通勤手当・立替精算など）',
  bonus: '非課税（所得税の対象外）',
  contract: '立替経費（消費税・源泉徴収の対象外）',
}

// ---------------------------------------------------------------------------
// 雇用形態（個人。036）
// ---------------------------------------------------------------------------

export const EMPLOYMENT_TYPES = ['employee', 'contractor'] as const
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number]

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  employee: '雇用（社員・パート・アルバイト・役員）',
  contractor: '業務委託（個人事業主など）',
}

/** その人に作れる明細の種類。未設定ならどれでも（画面で雇用形態の登録を促す） */
export function kindsFor(employmentType: EmploymentType | null, bonusEnabled: boolean): PayslipKind[] {
  const employment: PayslipKind[] = bonusEnabled ? ['salary', 'bonus'] : ['salary']
  if (employmentType === 'employee') return employment
  if (employmentType === 'contractor') return ['contract']
  return [...employment, 'contract']
}

/**
 * 明細の呼び名。番号を付けないので（037）、誰の・何月の・どの種類かで呼ぶ。
 * 例: 「2026年9月分 給与明細書（山田 太郎）」「2026年12月 賞与明細書（山田 太郎）」
 */
export function payslipLabel(payslip: { kind: PayslipKind; year: number; month: number; recipientName?: string }): string {
  const period = payslip.kind === 'bonus' ? `${payslip.year}年${payslip.month}月` : `${payslip.year}年${payslip.month}月分`
  const who = payslip.recipientName === undefined ? '' : `（${payslip.recipientName}）`
  return `${period} ${PAYSLIP_TITLES[payslip.kind]}${who}`
}

/** 個人・種類ごとの前回の明細を引くキー（賞与は賞与の前回、給与は給与の前回から作る） */
export function memberKindKey(memberId: string, kind: PayslipKind): string {
  return `${memberId}:${kind}`
}

// ---------------------------------------------------------------------------
// 勤怠（給与明細書だけ。036）
// ---------------------------------------------------------------------------

export const ATTENDANCE_FIELDS = [
  { key: 'work_days', label: '出勤日数', unit: '日' },
  { key: 'absence_days', label: '欠勤日数', unit: '日' },
  { key: 'paid_leave_days', label: '有給休暇', unit: '日' },
  { key: 'work_hours', label: '労働時間', unit: '時間' },
  { key: 'overtime_hours', label: '残業時間', unit: '時間' },
  { key: 'late_night_hours', label: '深夜労働', unit: '時間' },
  { key: 'holiday_hours', label: '休日労働', unit: '時間' },
] as const
export type AttendanceKey = (typeof ATTENDANCE_FIELDS)[number]['key']
export type Attendance = Partial<Record<AttendanceKey, number>>

const ATTENDANCE_KEYS: readonly string[] = ATTENDANCE_FIELDS.map((field) => field.key)

/** DB の値を読む（知らない項目・数でない値は捨てる） */
export function readAttendance(value: unknown): Attendance {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Attendance = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (ATTENDANCE_KEYS.includes(key) && typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      result[key as AttendanceKey] = raw
    }
  }
  return result
}

/**
 * 画面の入力（文字）から勤怠を作る。空欄は載せない。
 * 0〜999.9、小数は 2 桁まで（DB と同じ）。
 */
export function parseAttendanceInput(
  values: Partial<Record<AttendanceKey, string>>,
): { ok: true; value: Attendance } | { ok: false; message: string } {
  const result: Attendance = {}
  for (const field of ATTENDANCE_FIELDS) {
    const raw = (values[field.key] ?? '').trim().replace(/[０-９．]/g, (c) =>
      c === '．' ? '.' : String.fromCharCode(c.charCodeAt(0) - 0xfee0),
    )
    if (raw === '') continue
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(raw) || Number(raw) > 999.9) {
      return { ok: false, message: `勤怠の「${field.label}」は 0〜999.9 の数で入れてください（小数は 2 桁まで）。` }
    }
    result[field.key] = Number(raw)
  }
  return { ok: true, value: result }
}

export function formatAttendanceValue(value: number, unit: string): string {
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} ${unit}`
}

// ---------------------------------------------------------------------------
// 業務委託の消費税（036）
// ---------------------------------------------------------------------------

export const CONSUMPTION_TAX_RATES = [10, 8] as const
export type ConsumptionTaxRate = (typeof CONSUMPTION_TAX_RATES)[number]

/** 税抜の報酬の合計 × 税率を、請求書と同じ端数処理で 1 回だけ計算する（DB と同じ式） */
export function consumptionTaxOf(taxableTotal: number, rate: ConsumptionTaxRate | null, mode: RoundMode): number {
  if (rate === null || taxableTotal <= 0) return 0
  return divideAndRound(taxableTotal * rate, 100, mode)
}

/** 適格請求書発行事業者の登録番号（T＋13 桁）。全角・空白・ハイフンは整える。空なら null */
export function parseRegistrationNumber(input: string): { ok: true; value: string | null } | { ok: false } {
  const normalised = input
    .replace(/[０-９Ｔｔ]/g, (c) => (/[Ｔｔ]/.test(c) ? 'T' : String.fromCharCode(c.charCodeAt(0) - 0xfee0)))
    .replace(/[\s\-－ー]/g, '')
    .replace(/^t/, 'T')
  if (normalised === '') return { ok: true, value: null }
  return /^T\d{13}$/.test(normalised) ? { ok: true, value: normalised } : { ok: false }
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

// ---------------------------------------------------------------------------
// 訂正版（038・ADR 0022）
//
//   送った給与明細書・賞与明細書は、写した「訂正版」を直して送り直す。
//   送ったもの自体は書き換えない（本人の手元の PDF と会社の記録をずらさない）。
//   支払明細書（業務委託）は仕入明細書を兼ねるので、これまでどおり破棄して作り直す。
// ---------------------------------------------------------------------------

/** 訂正版を作れる種類（雇用の明細だけ） */
export const CORRECTABLE_KINDS: readonly PayslipKind[] = ['salary', 'bonus']

export interface CorrectionState {
  kind: PayslipKind
  status: PayslipStatus
  /** 訂正版を作ったとき、その訂正版 */
  supersededBy: string | null
  /** 訂正版を送った日時（入っていれば「訂正前」） */
  supersededAt: string | null
  /** 訂正版のとき、元の明細 */
  correctsPayslipId: string | null
}

/** 「直して送り直す」を出すか。送信済みで、まだ訂正版が無い給与・賞与の明細だけ */
export function canCorrectPayslip(payslip: CorrectionState): boolean {
  return (
    CORRECTABLE_KINDS.includes(payslip.kind) && payslip.status === 'sent' && payslip.supersededBy === null
  )
}

/**
 * 一覧・詳細に出す状態。
 *   訂正前   … 訂正版を送ったあとの元の明細（本人にも見える）
 *   訂正中   … 訂正版を作って、まだ送っていない元の明細（管理者だけ。本人には「送信済み」のまま）
 *   訂正版   … 状態のあとに「（訂正版）」を付ける
 */
export function payslipBadge(
  payslip: CorrectionState,
  viewer: { canManage: boolean },
): { label: string; tone: ReturnType<typeof payslipStatusTone> } {
  if (payslip.status === 'sent' && payslip.supersededAt !== null) {
    return { label: '訂正前（訂正版あり）', tone: 'gray' }
  }
  if (payslip.status === 'sent' && payslip.supersededBy !== null && viewer.canManage) {
    return { label: '送信済み・訂正中', tone: 'orange' }
  }
  const base = PAYSLIP_STATUS_LABELS[payslip.status]
  return {
    label: payslip.correctsPayslipId !== null && payslip.status !== 'discarded' ? `${base}（訂正版）` : base,
    tone: payslipStatusTone(payslip.status),
  }
}

/** 'YYYY-MM-DDTHH:mm…'（UTC）→ 日本時間の 'YYYY/MM/DD' */
export function formatSentDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 10).replaceAll('-', '/')
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${jst.getUTCFullYear()}/${pad(jst.getUTCMonth() + 1)}/${pad(jst.getUTCDate())}`
}

/** 訂正版の PDF・メールに載せる一文 */
export function correctionNotice(originalSentAt: string): string {
  return `${formatSentDate(originalSentAt)} にお送りした明細に誤りがあったため、訂正したものです。先にお送りした明細に代えて、こちらをお使いください。`
}

export const PAYSLIP_SECTIONS = ['earning', 'deduction'] as const
export type PayslipSection = (typeof PAYSLIP_SECTIONS)[number]

export interface PayslipItemInput {
  section: PayslipSection
  name: string
  amount: number
  /** 税の対象か（036）。省略は対象。控除の行では使わない */
  taxable?: boolean
}

export interface PayslipTotals {
  /** 支給の合計（業務委託は消費税を含む） */
  gross: number
  deduction: number
  net: number
  /** 税の対象の支給の合計（給与・賞与: 所得税の対象、業務委託: 税抜の報酬） */
  taxable: number
  /** 業務委託の消費税 */
  consumptionTax: number
}

/** 画面にその場で出す合計。保存される値は DB が計算する（同じ式）。 */
export function previewTotals(
  items: readonly PayslipItemInput[],
  tax: { rate: ConsumptionTaxRate | null; mode: RoundMode } = { rate: null, mode: 'round' },
): PayslipTotals {
  let earnings = 0
  let taxable = 0
  let deduction = 0

  for (const item of items) {
    if (!Number.isSafeInteger(item.amount) || item.amount < 0) continue
    if (item.section === 'earning') {
      earnings += item.amount
      if (item.taxable !== false) taxable += item.amount
    } else {
      deduction += item.amount
    }
  }

  const consumptionTax = consumptionTaxOf(taxable, tax.rate, tax.mode)
  const gross = earnings + consumptionTax
  return { gross, deduction, net: gross - deduction, taxable, consumptionTax }
}

export interface PayslipIssue {
  lineNo: number
  message: string
}

/** 1 枚ぶんの行を検査する。DB と同じ規則を画面にも置く。 */
export function checkPayslipItems(
  items: readonly PayslipItemInput[],
  tax: { rate: ConsumptionTaxRate | null; mode: RoundMode } = { rate: null, mode: 'round' },
): {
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

    kept.push(
      item.section === 'earning'
        ? { section: item.section, name, amount: item.amount, taxable: item.taxable !== false }
        : { section: item.section, name, amount: item.amount },
    )
  })

  if (kept.length === 0) {
    issues.push({ lineNo: 0, message: '明細を 1 行以上入れてください。' })
  }

  const totals = previewTotals(kept, tax)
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
  not_editable: 'この明細はもう直せません。送信済みの給与明細書・賞与明細書は「直して送り直す」から訂正版を作ってください（支払明細書は破棄して作り直します）。',
  not_sendable: 'この明細は送信できる状態ではありません。画面を再読み込みしてください。',
  not_sending: 'この明細は送信中ではありません。画面を再読み込みしてください。',
  not_discardable: 'この明細は破棄できません（送信中・破棄済み）。',
  pdf_required: 'PDF を作成できなかったため送信を中止しました。',
  invalid_recipient: '送信先のメールアドレスの形式が正しくありません。',
  recipient_required: '送信先のメールアドレスを入力してください。',
  too_many_recipients: '送信先は 5 件までです。',
  bonus_disabled: '賞与は会社設定で使うことにしていません（会社設定 →「給与」のタブで「賞与の明細を使う」をオン）。',
  invalid_attendance: '勤怠の欄を確かめてください（0〜999.9 の数。給与明細書だけに入れられます）。',
  invalid_tax_rate: '消費税率を選び直してください（業務委託の明細だけ。10% か 8%）。',
  // 訂正版（038）
  not_correctable_kind: '支払明細書（業務委託）は訂正版を作れません。破棄して作り直してください。',
  not_correctable: '送信済みの明細だけ訂正版を作れます。送る前の明細は「直す」からそのまま直せます。',
  already_corrected: 'この明細にはすでに訂正版があります。訂正版の方を直してください。',
  has_correction: 'この明細には訂正版があるため破棄できません。訂正をやめるときは、訂正版の方を削除してください。',
  correction_locked: '訂正版は、元の明細と同じ人・同じ月・同じ種類のままにしてください。',
  // 1 人 1 月 1 枚の制約に当たったとき（賞与は給与とは別に 1 枚）
  duplicate_month: 'その人のその月の明細（賞与は賞与の明細）はすでにあります。既存の明細を直すか、破棄してください。',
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
  /** 訂正版を送るとき、元の明細を送った日時（038） */
  correctionOf?: { originalSentAt: string } | null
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

  let text = fillTemplate(bodyTemplate, values)
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
  let subject = fillTemplate(input.subjectTemplate, values).trim()

  // 訂正版は、件名の頭と本文の最初の段落のあとに訂正であることを書く（文面の設定に関わらず）
  const correction = input.correctionOf ?? null
  if (correction !== null) {
    subject = `【訂正】${subject}`
    const note = `【訂正】${correctionNotice(correction.originalSentAt)}`
    const cut = text.indexOf('\n\n')
    text = cut === -1 ? `${note}\n\n${text}` : `${text.slice(0, cut)}\n\n${note}${text.slice(cut)}`
  }

  return { subject, text }
}
