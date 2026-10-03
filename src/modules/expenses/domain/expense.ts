/**
 * 経費のドメインロジック（純粋関数）。
 *
 * 【このモジュールの中心価値】
 *   approved（承認済み）と settled（返金済み）を分離し、
 *   「承認済みだが未返金の立替」を把握できるようにする（要件 5-1）。
 *
 * 【入力者を止めない】
 *   税率「不明」・勘定科目「わからない」・領収書「なし」は、
 *   エラーではなく警告として扱う。判断に迷う人を止めると、
 *   経費が申請されないまま消えるか、適当な値が入って集計が壊れる。
 *   止める代わりに、管理画面と月次集計で「要確認」として可視化する（要件 5-7）。
 */

export const EXPENSE_STATUSES = [
  'draft',
  'submitted',
  'approved',
  'awaiting_settlement',
  'settled',
  'returned',
  'rejected',
] as const

export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number]

export const PAYMENT_METHODS = ['personal_advance', 'corporate_card', 'petty_cash'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export const TAX_RATE_TYPES = ['rate_10', 'rate_8', 'exempt', 'unknown'] as const
export type TaxRateType = (typeof TAX_RATE_TYPES)[number]

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === 'string' && (PAYMENT_METHODS as readonly string[]).includes(value)
}

export function isTaxRateType(value: unknown): value is TaxRateType {
  return typeof value === 'string' && (TAX_RATE_TYPES as readonly string[]).includes(value)
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  personal_advance: '個人立替',
  corporate_card: '法人カード',
  petty_cash: '現金（小口）',
}

export const TAX_RATE_LABELS: Record<TaxRateType, string> = {
  rate_10: '10%',
  rate_8: '8%（軽減税率）',
  exempt: '対象外',
  unknown: '不明',
}

export const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  draft: '下書き',
  submitted: '承認待ち',
  approved: '承認済み（返金待ち）',
  awaiting_settlement: '精算処理中',
  settled: '精算済み',
  returned: '差戻し',
  rejected: '却下',
}

// ---------------------------------------------------------------------------
// ステータス遷移
// ---------------------------------------------------------------------------

/**
 * 許可される遷移。ここに無い遷移は起こしてはならない。
 *
 * approved から settled へ直接遷移しないのは、
 * 精算処理（精算レコードの作成）を必ず経由させるため。
 */
const ALLOWED_TRANSITIONS: Record<ExpenseStatus, readonly ExpenseStatus[]> = {
  draft: ['submitted'],
  submitted: ['approved', 'returned', 'rejected'],
  approved: ['awaiting_settlement', 'settled', 'returned'],
  awaiting_settlement: ['settled'],
  // 精算済みは終端。取消は逆仕訳レコードで表現する（要件 5-5）
  settled: [],
  returned: ['submitted'],
  rejected: [],
}

export function canTransition(from: ExpenseStatus, to: ExpenseStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to)
}

/** 申請者が編集してよいか。 */
export function isEditableByPayer(status: ExpenseStatus): boolean {
  return status === 'draft' || status === 'returned'
}

/** 「承認済みだが未返金」か。本モジュールの中心指標。 */
export function isUnsettled(status: ExpenseStatus, paymentMethod: PaymentMethod): boolean {
  return (
    paymentMethod === 'personal_advance' &&
    (status === 'approved' || status === 'awaiting_settlement')
  )
}

/** 精算の対象になりうるか。個人立替のみ（要件 5-3）。 */
export function isSettleable(paymentMethod: PaymentMethod): boolean {
  return paymentMethod === 'personal_advance'
}

// ---------------------------------------------------------------------------
// 入力の検証
// ---------------------------------------------------------------------------

export interface ExpenseInput {
  /** 組織メンバーの id。「その他」の場合は null。 */
  payerMemberId: string | null
  /** 「その他」で自由入力された立替者名。メンバー選択の場合は null。 */
  payerNameOther: string | null
  /** 使用日。空欄なら申請日を使う。 */
  usedOn: string | null
  categoryId: string | null
  /** 税込金額（円・整数）。 */
  amount: number | null
  taxRateType: TaxRateType | null
  paymentMethod: PaymentMethod | null
  description: string
  partnerId: string | null
  partnerNameRaw: string | null
  hasReceipt: boolean
  note: string | null
  /** 添付した領収書ファイルの id。 */
  receiptFileIds: readonly string[]
}

export interface FieldError {
  field: keyof ExpenseInput | 'general'
  message: string
}

export interface ExpenseWarning {
  code: 'tax_rate_unknown' | 'category_unknown' | 'no_receipt' | 'no_receipt_file'
  message: string
}

export interface ValidationContext {
  /** 選択された分類が「わからない」か。 */
  categoryIsUnknown: boolean
  /**
   * 分類を必須にするか。
   *
   * 会社設定で「勘定科目として扱う」を on にしている会社だけ必須にする。
   * off の会社では「用途」という任意の項目で、未選択なら「わからない」に寄せる。
   * 経理担当者がいない会社に、正式な科目の選択を強いないため。
   */
  categoryRequired?: boolean
}

export type ExpenseValidation =
  | { ok: true; warnings: ExpenseWarning[] }
  | { ok: false; errors: FieldError[]; warnings: ExpenseWarning[] }

/** 金額の上限。桁の打ち間違いを検出するための現実的な上限。 */
export const MAX_EXPENSE_AMOUNT = 100_000_000

export function validateExpense(
  input: ExpenseInput,
  context: ValidationContext,
): ExpenseValidation {
  const errors: FieldError[] = []

  // ── 立替者 ────────────────────────────────────────────────
  const hasMember = input.payerMemberId !== null
  const hasOther = input.payerNameOther !== null && input.payerNameOther.trim() !== ''

  if (!hasMember && !hasOther) {
    errors.push({ field: 'payerMemberId', message: '立替者を選択してください。' })
  }

  if (hasMember && hasOther) {
    errors.push({
      field: 'payerMemberId',
      message: '立替者はメンバーから選ぶか「その他」で入力するか、どちらか一方にしてください。',
    })
  }

  // 「その他」の立替者は精算できない（振込先を特定できないため）
  if (hasOther && input.paymentMethod === 'personal_advance') {
    errors.push({
      field: 'paymentMethod',
      message:
        '「その他」の立替者は個人立替にできません。振込先を特定できないため精算できないためです。' +
        ' 立替者をメンバーから選ぶか、支払方法を法人カード・現金に変更してください。',
    })
  }

  // ── 分類（勘定科目 / 用途）────────────────────────────────
  if (context.categoryRequired === true && input.categoryId === null) {
    errors.push({ field: 'categoryId', message: '勘定科目を選択してください。' })
  }

  // ── 金額 ──────────────────────────────────────────────────
  if (input.amount === null) {
    errors.push({ field: 'amount', message: '金額を入力してください。' })
  } else if (!Number.isInteger(input.amount)) {
    errors.push({ field: 'amount', message: '金額は 1 円単位の整数で入力してください。' })
  } else if (input.amount <= 0) {
    errors.push({ field: 'amount', message: '金額は 1 円以上で入力してください。' })
  } else if (input.amount > MAX_EXPENSE_AMOUNT) {
    errors.push({
      field: 'amount',
      message: `金額が大きすぎます（上限 ${MAX_EXPENSE_AMOUNT.toLocaleString()} 円）。桁を確認してください。`,
    })
  }

  // ── 税率・支払方法 ────────────────────────────────────────
  if (input.taxRateType === null) {
    errors.push({ field: 'taxRateType', message: '税率を選択してください。判断に迷う場合は「不明」を選べます。' })
  }

  if (input.paymentMethod === null) {
    errors.push({ field: 'paymentMethod', message: '支払方法を選択してください。' })
  }

  // ── 内容 ──────────────────────────────────────────────────
  if (input.description.trim() === '') {
    errors.push({ field: 'description', message: '内容を入力してください。' })
  }

  // ── 使用日 ────────────────────────────────────────────────
  if (input.usedOn !== null && !/^\d{4}-\d{2}-\d{2}$/.test(input.usedOn)) {
    errors.push({ field: 'usedOn', message: '使用日の形式が正しくありません。' })
  }

  const warnings = collectWarnings(input, context)

  return errors.length > 0 ? { ok: false, errors, warnings } : { ok: true, warnings }
}

/**
 * 「要確認」の警告を集める。
 *
 * これらは申請を止めない。放置されると消費税申告に影響するため、
 * 管理画面と月次集計で可視化する（要件 5-7）。
 */
export function collectWarnings(
  input: ExpenseInput,
  context: ValidationContext,
): ExpenseWarning[] {
  const warnings: ExpenseWarning[] = []

  if (input.taxRateType === 'unknown') {
    warnings.push({
      code: 'tax_rate_unknown',
      message: '税率が「不明」です。経理担当者が後から確認します。',
    })
  }

  // 勘定科目として扱っている会社でだけ警告する。
  // 「用途」は任意の項目なので、未選択を要確認にすると全件が要確認になってしまう。
  if (context.categoryIsUnknown && context.categoryRequired === true) {
    warnings.push({
      code: 'category_unknown',
      message: '勘定科目が「わからない」です。経理担当者が後から確認します。',
    })
  }

  if (!input.hasReceipt) {
    warnings.push({
      code: 'no_receipt',
      message: '領収書「なし」で申請されます。消費税の仕入税額控除に影響する場合があります。',
    })
  } else if (input.receiptFileIds.length === 0) {
    warnings.push({
      code: 'no_receipt_file',
      message: '領収書「あり」ですがファイルが添付されていません。後から添付してください。',
    })
  }

  return warnings
}

/** 使用日が空欄なら申請日を使う（要件 5-3）。 */
export function resolveUsedOn(usedOn: string | null, submittedOn: string): string {
  return usedOn ?? submittedOn
}
