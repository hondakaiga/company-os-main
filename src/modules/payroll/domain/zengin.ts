/**
 * 全銀協規定の振込データ（固定長 120 バイト）を作る（純粋関数。2026-10-27・ADR 0027）。
 *
 * 【利用者の指示 2026-10-27】改善の提案「給与の振込データが無い（ネットバンキングに 1 件ずつ入れている）」→「実装してください」
 *
 * 【形式】ネットバンキングの「総合振込」「給与振込」のファイル取り込みで使う、全銀協規定の固定長形式。
 *   1 行 120 バイト。ヘッダー（1）→ データ（2）を件数分 → トレーラー（8）→ エンド（9）。改行は CR LF。
 *   文字は半角の数字・英大文字・カナと一部の記号だけ（Shift_JIS の 1 バイト文字）。漢字・小さいカナは使えない。
 *   給与振込（種別 11）と総合振込（種別 21）は、データの行の後ろの方だけが違う。
 *
 * 銀行によって細かな違い（改行の有無・使える記号）があるため、取り込めないときは銀行の仕様書と照らし合わせる。
 */

// ---------------------------------------------------------------------------
// 文字（半角カナ・英大文字・数字）
// ---------------------------------------------------------------------------

const FULL_TO_HALF: Record<string, string> = {
  ア: 'ｱ', イ: 'ｲ', ウ: 'ｳ', エ: 'ｴ', オ: 'ｵ', カ: 'ｶ', キ: 'ｷ', ク: 'ｸ', ケ: 'ｹ', コ: 'ｺ',
  サ: 'ｻ', シ: 'ｼ', ス: 'ｽ', セ: 'ｾ', ソ: 'ｿ', タ: 'ﾀ', チ: 'ﾁ', ツ: 'ﾂ', テ: 'ﾃ', ト: 'ﾄ',
  ナ: 'ﾅ', ニ: 'ﾆ', ヌ: 'ﾇ', ネ: 'ﾈ', ノ: 'ﾉ', ハ: 'ﾊ', ヒ: 'ﾋ', フ: 'ﾌ', ヘ: 'ﾍ', ホ: 'ﾎ',
  マ: 'ﾏ', ミ: 'ﾐ', ム: 'ﾑ', メ: 'ﾒ', モ: 'ﾓ', ヤ: 'ﾔ', ユ: 'ﾕ', ヨ: 'ﾖ',
  ラ: 'ﾗ', リ: 'ﾘ', ル: 'ﾙ', レ: 'ﾚ', ロ: 'ﾛ', ワ: 'ﾜ', ヲ: 'ｵ', ン: 'ﾝ',
  ガ: 'ｶﾞ', ギ: 'ｷﾞ', グ: 'ｸﾞ', ゲ: 'ｹﾞ', ゴ: 'ｺﾞ', ザ: 'ｻﾞ', ジ: 'ｼﾞ', ズ: 'ｽﾞ', ゼ: 'ｾﾞ', ゾ: 'ｿﾞ',
  ダ: 'ﾀﾞ', ヂ: 'ﾁﾞ', ヅ: 'ﾂﾞ', デ: 'ﾃﾞ', ド: 'ﾄﾞ', バ: 'ﾊﾞ', ビ: 'ﾋﾞ', ブ: 'ﾌﾞ', ベ: 'ﾍﾞ', ボ: 'ﾎﾞ',
  パ: 'ﾊﾟ', ピ: 'ﾋﾟ', プ: 'ﾌﾟ', ペ: 'ﾍﾟ', ポ: 'ﾎﾟ', ヴ: 'ｳﾞ',
  // 小さいカナは使えないので大きいカナにする（銀行の口座名義もそうなっている）
  ァ: 'ｱ', ィ: 'ｲ', ゥ: 'ｳ', ェ: 'ｴ', ォ: 'ｵ', ッ: 'ﾂ', ャ: 'ﾔ', ュ: 'ﾕ', ョ: 'ﾖ', ヮ: 'ﾜ', ヵ: 'ｶ', ヶ: 'ｹ',
  ー: '-', '・': '.', '（': '(', '）': ')', '－': '-', '‐': '-', '／': '/', '．': '.', '，': ',', '　': ' ',
}

const HALF_SMALL: Record<string, string> = { ｧ: 'ｱ', ｨ: 'ｲ', ｩ: 'ｳ', ｪ: 'ｴ', ｫ: 'ｵ', ｯ: 'ﾂ', ｬ: 'ﾔ', ｭ: 'ﾕ', ｮ: 'ﾖ', ｦ: 'ｵ', ｰ: '-' }

/** 使える文字（半角）: 数字・英大文字・カナ（ｱ〜ﾝ・濁点・半濁点）・空白と ( ) - . / , */
const ALLOWED = /^[0-9A-Zｱ-ﾟ ()\-./,]*$/

/**
 * 入れた文字を、振込データで使える半角の文字にする（ひらがな・全角カナ・全角英数・小文字に対応）。
 * 漢字など変えられない文字が残れば ok: false。
 */
export function toZenginText(input: string): { ok: true; value: string } | { ok: false; invalid: string } {
  let out = ''
  for (const raw of input.trim()) {
    let char = raw
    // ひらがな → カタカナ
    const code = char.charCodeAt(0)
    if (code >= 0x3041 && code <= 0x3096) char = String.fromCharCode(code + 0x60)
    // 全角英数 → 半角
    if (/[０-９Ａ-Ｚａ-ｚ]/.test(char)) char = String.fromCharCode(char.charCodeAt(0) - 0xfee0)
    char = FULL_TO_HALF[char] ?? HALF_SMALL[char] ?? char
    out += char.toUpperCase()
  }
  out = out.replace(/ {2,}/g, ' ')
  if (!ALLOWED.test(out)) {
    const invalid = [...out].filter((char) => !ALLOWED.test(char))
    return { ok: false, invalid: [...new Set(invalid)].join('') }
  }
  return { ok: true, value: out }
}

/** 半角の文字列をバイト（Shift_JIS の 1 バイト文字）にする。半角カナは 0xA1〜0xDF */
function toBytes(text: string): number[] {
  return [...text].map((char) => {
    const code = char.charCodeAt(0)
    if (code >= 0xff61 && code <= 0xff9f) return code - 0xff61 + 0xa1
    if (code < 0x80) return code
    throw new Error(`振込データに使えない文字です: ${char}`)
  })
}

/** 左詰め・空白埋め（長ければ切る） */
function text(value: string, length: number): string {
  const chars = [...value].slice(0, length).join('')
  return chars + ' '.repeat(length - [...chars].length)
}

/** 右詰め・0 埋め */
function number(value: number | string, length: number): string {
  const digits = String(value)
  if (!/^\d+$/.test(digits) || digits.length > length) throw new Error(`桁が合いません: ${digits}`)
  return digits.padStart(length, '0')
}

// ---------------------------------------------------------------------------
// 口座
// ---------------------------------------------------------------------------

export const ACCOUNT_TYPES = ['ordinary', 'checking', 'savings'] as const
export type AccountType = (typeof ACCOUNT_TYPES)[number]
export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = { ordinary: '普通', checking: '当座', savings: '貯蓄' }
const ACCOUNT_TYPE_CODES: Record<AccountType, string> = { ordinary: '1', checking: '2', savings: '4' }

/** 振込先（社員・業務委託の方の口座）。member_payroll_profiles.payee_account */
export interface PayeeAccount {
  bankCode: string
  bankName: string
  branchCode: string
  branchName: string
  accountType: AccountType
  accountNumber: string
  holderKana: string
}

/** 振込元（会社の口座と、銀行から割り当てられた委託者コード）。会社設定 payroll_transfer_source */
export interface TransferSource {
  requesterCode: string
  requesterName: string
  bankCode: string
  bankName: string
  branchCode: string
  branchName: string
  accountType: 'ordinary' | 'checking'
  accountNumber: string
  /** salary: 給与振込（種別 11。銀行との契約が要る）／ general: 総合振込（種別 21） */
  transferType: 'salary' | 'general'
}

export type AccountIssue = { field: string; message: string }

/** 口座の入力を整え、確かめる（銀行名・支店名・名義は半角カナにする） */
export function normalizePayee(input: Record<keyof PayeeAccount, string>): { ok: true; value: PayeeAccount } | { ok: false; issues: AccountIssue[] } {
  const issues: AccountIssue[] = []
  const digits = (value: string): string => value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[\s-－]/g, '')
  const bankCode = digits(input.bankCode)
  const branchCode = digits(input.branchCode)
  const accountNumber = digits(input.accountNumber)
  if (!/^\d{4}$/.test(bankCode)) issues.push({ field: 'bankCode', message: '銀行コードは 4 桁の数字です（例: 0001）。' })
  if (!/^\d{3}$/.test(branchCode)) issues.push({ field: 'branchCode', message: '支店コードは 3 桁の数字です（例: 001）。' })
  if (!/^\d{1,7}$/.test(accountNumber)) issues.push({ field: 'accountNumber', message: '口座番号は 7 桁までの数字です。' })
  if (!(ACCOUNT_TYPES as readonly string[]).includes(input.accountType)) issues.push({ field: 'accountType', message: '預金の種類を選んでください。' })
  const kana = (field: keyof PayeeAccount, label: string, max: number): string => {
    const converted = toZenginText(input[field])
    if (!converted.ok) {
      issues.push({ field, message: `${label}に使えない文字があります（${converted.invalid}）。カタカナで入れてください。` })
      return ''
    }
    if (converted.value === '') issues.push({ field, message: `${label}を入れてください。` })
    if ([...converted.value].length > max) issues.push({ field, message: `${label}は半角 ${max} 文字までです（濁点も 1 文字）。` })
    return converted.value
  }
  const bankName = kana('bankName', '銀行名（カナ）', 15)
  const branchName = kana('branchName', '支店名（カナ）', 15)
  const holderKana = kana('holderKana', '口座名義（カナ）', 30)
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    value: {
      bankCode,
      bankName,
      branchCode,
      branchName,
      accountType: input.accountType as AccountType,
      accountNumber: accountNumber.padStart(7, '0'),
      holderKana,
    },
  }
}

/** 保存してある振込先を読む（形が崩れていれば null） */
export function readPayee(value: unknown): PayeeAccount | null {
  if (value === null || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const s = (key: string): string => (typeof v[key] === 'string' ? (v[key] as string) : '')
  const normalized = normalizePayee({
    bankCode: s('bankCode'),
    bankName: s('bankName'),
    branchCode: s('branchCode'),
    branchName: s('branchName'),
    accountType: s('accountType') as AccountType,
    accountNumber: s('accountNumber'),
    holderKana: s('holderKana'),
  })
  return normalized.ok ? normalized.value : null
}

export function normalizeSource(input: Record<keyof TransferSource, string>): { ok: true; value: TransferSource } | { ok: false; issues: AccountIssue[] } {
  const payee = normalizePayee({
    bankCode: input.bankCode,
    bankName: input.bankName,
    branchCode: input.branchCode,
    branchName: input.branchName,
    accountType: input.accountType as AccountType,
    accountNumber: input.accountNumber,
    holderKana: input.requesterName,
  })
  const issues = payee.ok ? [] : payee.issues.map((issue) => (issue.field === 'holderKana' ? { field: 'requesterName', message: issue.message.replace('口座名義（カナ）', '依頼人名（カナ）') } : issue))
  const requesterCode = input.requesterCode.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\s/g, '')
  if (!/^\d{10}$/.test(requesterCode)) issues.push({ field: 'requesterCode', message: '委託者コード（依頼人コード）は 10 桁の数字です（銀行から届いた番号）。' })
  if (input.accountType !== 'ordinary' && input.accountType !== 'checking') issues.push({ field: 'accountType', message: '振込元の預金の種類は普通か当座です。' })
  if (input.transferType !== 'salary' && input.transferType !== 'general') issues.push({ field: 'transferType', message: '振込の種類を選んでください。' })
  if (payee.ok && [...payee.value.holderKana].length > 40) issues.push({ field: 'requesterName', message: '依頼人名は半角 40 文字までです。' })
  if (!payee.ok || issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    value: {
      requesterCode,
      requesterName: payee.value.holderKana,
      bankCode: payee.value.bankCode,
      bankName: payee.value.bankName,
      branchCode: payee.value.branchCode,
      branchName: payee.value.branchName,
      accountType: input.accountType as 'ordinary' | 'checking',
      accountNumber: payee.value.accountNumber,
      transferType: input.transferType as 'salary' | 'general',
    },
  }
}

export function readSource(value: unknown): TransferSource | null {
  if (value === null || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const s = (key: string): string => (typeof v[key] === 'string' ? (v[key] as string) : '')
  const normalized = normalizeSource({
    requesterCode: s('requesterCode'),
    requesterName: s('requesterName'),
    bankCode: s('bankCode'),
    bankName: s('bankName'),
    branchCode: s('branchCode'),
    branchName: s('branchName'),
    accountType: s('accountType'),
    accountNumber: s('accountNumber'),
    transferType: s('transferType'),
  })
  return normalized.ok ? normalized.value : null
}

// ---------------------------------------------------------------------------
// ファイル
// ---------------------------------------------------------------------------

export interface TransferRecord {
  payee: PayeeAccount
  amount: number
}

/** 振込データ（全銀協規定・固定長 120 バイト × 行。CR LF 区切り） */
export function buildZenginFile(input: {
  source: TransferSource
  /** 振込日（取組日）'YYYY-MM-DD' */
  date: string
  records: readonly TransferRecord[]
}): { bytes: Uint8Array; lines: string[]; count: number; total: number } {
  const { source } = input
  const [, mm, dd] = input.date.split('-')
  const lines: string[] = []
  lines.push(
    '1' +
      (source.transferType === 'salary' ? '11' : '21') +
      '0' +
      number(source.requesterCode, 10) +
      text(source.requesterName, 40) +
      number(`${mm}${dd}`, 4) +
      number(source.bankCode, 4) +
      text(source.bankName, 15) +
      number(source.branchCode, 3) +
      text(source.branchName, 15) +
      ACCOUNT_TYPE_CODES[source.accountType] +
      number(source.accountNumber, 7) +
      text('', 17),
  )
  let total = 0
  for (const record of input.records) {
    if (!Number.isSafeInteger(record.amount) || record.amount <= 0) throw new Error('振込金額は 1 円以上の整数です')
    total += record.amount
    const { payee } = record
    const head =
      '2' +
      number(payee.bankCode, 4) +
      text(payee.bankName, 15) +
      number(payee.branchCode, 3) +
      text(payee.branchName, 15) +
      text('', 4) +
      ACCOUNT_TYPE_CODES[payee.accountType] +
      number(payee.accountNumber, 7) +
      text(payee.holderKana, 30) +
      number(record.amount, 10) +
      '0'
    // 給与振込: 社員番号 10・所属コード 10・ダミー 9 ／ 総合振込: 顧客コード 1・2（各 10）・振込指定区分（7 = テレ振込）・識別表示・ダミー 7
    lines.push(source.transferType === 'salary' ? head + text('', 10) + text('', 10) + text('', 9) : head + text('', 20) + '7' + ' ' + text('', 7))
  }
  if (total > 999_999_999_999) throw new Error('合計金額が大きすぎます')
  lines.push('8' + number(input.records.length, 6) + number(total, 12) + text('', 101))
  lines.push('9' + text('', 119))

  for (const line of lines) {
    if (toBytes(line).length !== 120) throw new Error('振込データの 1 行が 120 バイトになりません')
  }
  const bytes = Uint8Array.from(lines.flatMap((line) => [...toBytes(line), 0x0d, 0x0a]))
  return { bytes, lines, count: input.records.length, total }
}
