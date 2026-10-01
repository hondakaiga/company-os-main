/**
 * 振込先口座の形を整える・確かめる（純粋関数）。
 *
 * 【ここに DB もネットワークも入れない】
 *   口座番号の書き方（全角・ハイフン混じり）の直し方と、
 *   入力の誤りの文言だけをここに集め、単体テストで確かめる。
 *
 * 【会社固有の値は持たない】
 *   銀行名・支店名・名義は、すべて利用者が入力して DB に入る。
 *   このファイルに具体的な金融機関名を書いてはいけない（CLAUDE.md 2-1）。
 */

export const ACCOUNT_TYPES = [
  { value: 'ordinary', label: '普通' },
  { value: 'checking', label: '当座' },
] as const

export type AccountType = (typeof ACCOUNT_TYPES)[number]['value']

export function isAccountType(value: unknown): value is AccountType {
  return ACCOUNT_TYPES.some((type) => type.value === value)
}

/** 'ordinary' → '普通'。未設定や未知の値は null（PDF では種別の欄を出さない）。 */
export function accountTypeLabel(value: string | null): string | null {
  return ACCOUNT_TYPES.find((type) => type.value === value)?.label ?? null
}

/**
 * 口座番号を半角数字だけにする。
 *
 * 【なぜ直すのか】
 *   通帳の表記をそのまま写すと「1234-567」「１２３４５６７」になりがちで、
 *   そのまま印字すると振込の入力で弾かれる。
 *   入力を禁じるのではなく、こちらで直す（docs/ui-rules.md）。
 */
export function normaliseAccountNumber(input: string): string {
  return input
    .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[^0-9]/g, '')
}

/** 名義は半角カナ・記号が混ざることが多い。前後の空白だけを落とし、中身は触らない。 */
export function normaliseAccountHolder(input: string): string {
  return input.trim()
}

export interface BankAccountInput {
  /** 画面で見分けるための名前。例「メイン口座」「売上入金用」 */
  label: string
  bankName: string
  bankBranch: string
  accountType: string
  accountNumber: string
  accountHolder: string
}

export interface BankAccountValues {
  label: string
  bankName: string
  bankBranch: string
  accountType: AccountType
  accountNumber: string
  accountHolder: string
}

export type BankAccountCheck =
  | { ok: true; values: BankAccountValues }
  | { ok: false; fieldErrors: Record<string, string> }

/**
 * 入力を検査して、保存できる形に整える。
 * 誤りは 1 つ目で止めず、すべて列挙して返す（docs/ui-rules.md 6 章）。
 */
export function checkBankAccount(input: BankAccountInput): BankAccountCheck {
  const fieldErrors: Record<string, string> = {}

  const label = input.label.trim()
  if (label === '') fieldErrors['label'] = '口座の名前を入力してください（例: メイン口座）。'

  const bankName = input.bankName.trim()
  if (bankName === '') fieldErrors['bank_name'] = '銀行名を入力してください。'

  const bankBranch = input.bankBranch.trim()
  if (bankBranch === '') fieldErrors['bank_branch'] = '支店名を入力してください。'

  if (!isAccountType(input.accountType)) {
    fieldErrors['account_type'] = '口座種別を選んでください（普通・当座）。'
  }

  const accountNumber = normaliseAccountNumber(input.accountNumber)
  if (accountNumber === '') {
    fieldErrors['account_number'] = '口座番号を入力してください。'
  } else if (accountNumber.length > 10) {
    fieldErrors['account_number'] = '口座番号は 10 桁までです。入力を確認してください。'
  }

  const accountHolder = normaliseAccountHolder(input.accountHolder)
  if (accountHolder === '') fieldErrors['account_holder'] = '口座名義を入力してください。'

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors }

  return {
    ok: true,
    values: {
      label,
      bankName,
      bankBranch,
      accountType: input.accountType as AccountType,
      accountNumber,
      accountHolder,
    },
  }
}

export interface BankAccountSnapshot {
  label: string
  bankName: string
  bankBranch: string
  accountType: string
  accountNumber: string
  accountHolder: string
}

/** 一覧や選択肢に出す 1 行の表記。「銀行名 支店名 普通 1234567」 */
export function describeBankAccount(account: {
  bankName: string
  bankBranch: string
  accountType: string
  accountNumber: string
}): string {
  return [
    account.bankName,
    account.bankBranch,
    accountTypeLabel(account.accountType),
    account.accountNumber,
  ]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join(' ')
}
