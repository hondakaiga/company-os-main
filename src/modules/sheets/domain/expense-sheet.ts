/**
 * スプレッドシートに書き出す表の組み立て（純粋関数）。
 *
 * 【なぜ純粋関数にするか】
 *   列の並び・見出し・値の整形は「間違えても気づきにくい」種類の処理。
 *   DB もネットワークも触らない形にしておけば、単体テストで固定できる。
 *
 * 【会社固有の値を持たない】
 *   勘定科目名も取引先名も、呼び出し側が解決してから渡す。
 *   ここで「旅費交通費なら…」のような分岐を書いてはならない。
 */

/** 書き出し 1 行分の入力。名前はすべて解決済みで渡す。 */
export interface ExpenseSheetRow {
  usedOn: string | null
  payerName: string
  paymentMethodLabel: string
  categoryName: string
  partnerName: string | null
  amount: number
  taxRateLabel: string
  hasReceipt: boolean
  statusLabel: string
  description: string
  note: string | null
  submittedAt: string | null
  approvedAt: string | null
}

export const EXPENSE_SHEET_HEADER = [
  '使用日',
  '立替者・支払者',
  '支払方法',
  '勘定科目',
  '取引先',
  '金額',
  '税率',
  '領収書',
  'ステータス',
  '摘要',
  '備考',
  '申請日時',
  '承認日時',
] as const

/**
 * タイムスタンプを日本時間の 'YYYY-MM-DD HH:mm' にする。
 *
 * スプレッドシートを見るのは経理担当者なので、UTC の ISO 文字列は読めない。
 */
export function formatTimestamp(iso: string | null): string {
  if (iso === null) return ''

  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''

  const parts = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)

  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ''

  // 'ja-JP' は 24 時を返すことがある（0 時の表現）。00 に直す。
  const hour = get('hour') === '24' ? '00' : get('hour')

  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}`
}

/**
 * 先頭が = + - @ の文字列を無害化する。
 *
 * RAW で書き込むため数式にはならないが、
 * 人がシートを CSV で書き出して別のソフトで開いたときに数式として解釈されうる。
 * 取引先名や摘要は利用者が入力した文字列なので、そのまま信用しない。
 */
export function neutralizeFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

export function buildExpenseSheetValues(
  rows: readonly ExpenseSheetRow[],
): (string | number)[][] {
  const body = rows.map((row) => [
    row.usedOn ?? '',
    neutralizeFormula(row.payerName),
    row.paymentMethodLabel,
    neutralizeFormula(row.categoryName),
    neutralizeFormula(row.partnerName ?? ''),
    // 金額は数値として書く。文字列にするとシート上で集計できない。
    row.amount,
    row.taxRateLabel,
    row.hasReceipt ? 'あり' : 'なし',
    row.statusLabel,
    neutralizeFormula(row.description),
    neutralizeFormula(row.note ?? ''),
    formatTimestamp(row.submittedAt),
    formatTimestamp(row.approvedAt),
  ])

  return [[...EXPENSE_SHEET_HEADER], ...body]
}
