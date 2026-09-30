/**
 * 経費の月次集計（純粋関数）。
 *
 * 【何のためにあるか】
 *   月が締まったあとに「先月いくら使ったのか」「誰にいくら振り込むのか」を
 *   1 画面で出すため。これが無いと、経理は一覧を目で追って電卓を叩くことになる。
 *
 * 【メールと画面で同じ数字を出す】
 *   月次集計メール（modules/mail）と画面（/expenses/monthly）は、
 *   どちらもこの関数を通す。集計の仕方を 2 か所に書くと、
 *   「メールの合計と画面の合計が違う」という最悪の壊れ方をする。
 *
 * 【下書きと削除済みは数えない】
 *   その判定は SQL 側（リポジトリ）で行う。ここへ来る行は
 *   すでに「集計に入れるべき経費」だけに絞られている前提。
 *   ここで再度フィルタすると、絞り込みの責任が 2 か所に分かれて曖昧になる。
 */

import {
  isSettleable,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  TAX_RATE_LABELS,
  TAX_RATE_TYPES,
  type PaymentMethod,
  type TaxRateType,
} from './expense'

/** 集計に必要な 1 件分の情報。ID は集計に使わないので受け取らない。 */
export interface SummaryExpense {
  /** 税込金額（円・整数）。 */
  amount: number
  paymentMethod: PaymentMethod
  taxRateType: TaxRateType
  hasReceipt: boolean
  /** 勘定科目の表示名。 */
  categoryName: string
  /** その科目が「わからない」科目か。 */
  categoryIsUnknown: boolean
  /** 立替者の表示名。メンバー名、または「その他」で入力された名前。 */
  payerName: string
}

/** 集計の 1 行。 */
export interface SummaryGroup {
  label: string
  amount: number
  count: number
}

export interface MonthlySummary {
  /** 全件の合計。 */
  total: SummaryGroup
  /** 個人立替のみの合計（＝実際に振り込む額）。 */
  settlement: SummaryGroup
  /** 支払方法別。該当 0 件の方法も 0 円として並べる。 */
  byPaymentMethod: SummaryGroup[]
  /** 税率別。該当 0 件の税率も 0 円として並べる。 */
  byTaxRate: SummaryGroup[]
  /** 勘定科目別。金額の大きい順。 */
  byCategory: SummaryGroup[]
  /** 立替者別（個人立替のみ）。金額の大きい順。 */
  byPayer: SummaryGroup[]
  /** 要確認の件数（要件 5-7）。 */
  review: {
    unknownCategory: number
    unknownTaxRate: number
    noReceipt: number
  }
}

const EMPTY_GROUP = (label: string): SummaryGroup => ({ label, amount: 0, count: 0 })

/**
 * キーごとに金額と件数を足し上げる。
 *
 * 【Map を使う理由】
 *   勘定科目名や立替者名がそのままキーになる。素のオブジェクトを使うと
 *   '__proto__' や 'constructor' という名前の科目を作られたときに壊れる。
 */
function tally(
  rows: readonly SummaryExpense[],
  keyOf: (row: SummaryExpense) => string,
): Map<string, SummaryGroup> {
  const result = new Map<string, SummaryGroup>()

  for (const row of rows) {
    const key = keyOf(row)
    const current = result.get(key) ?? EMPTY_GROUP(key)
    result.set(key, {
      label: key,
      amount: current.amount + row.amount,
      count: current.count + 1,
    })
  }

  return result
}

/**
 * 金額の大きい順。同額なら名前順。
 *
 * 【同額の並びを決めておく】
 *   決めないと、同じ月を 2 回開いたときに行の順番が入れ替わって見え、
 *   「数字が変わったのでは」と疑わせる。
 */
function byAmountDesc(groups: Iterable<SummaryGroup>): SummaryGroup[] {
  return [...groups].sort((a, b) =>
    b.amount !== a.amount ? b.amount - a.amount : a.label.localeCompare(b.label, 'ja'),
  )
}

/** 決まった順序で並べる（該当が無い区分も 0 円で残す）。 */
function inFixedOrder<K extends string>(
  keys: readonly K[],
  labels: Record<K, string>,
  tallied: Map<string, SummaryGroup>,
): SummaryGroup[] {
  return keys.map((key) => tallied.get(key) ?? EMPTY_GROUP(key)).map((group) => ({
    ...group,
    label: labels[group.label as K] ?? group.label,
  }))
}

function sum(rows: readonly SummaryExpense[], label: string): SummaryGroup {
  return {
    label,
    amount: rows.reduce((acc, row) => acc + row.amount, 0),
    count: rows.length,
  }
}

export function summariseMonth(rows: readonly SummaryExpense[]): MonthlySummary {
  const settleable = rows.filter((row) => isSettleable(row.paymentMethod))

  return {
    total: sum(rows, '合計'),
    settlement: sum(settleable, '個人立替の合計'),
    byPaymentMethod: inFixedOrder(
      PAYMENT_METHODS,
      PAYMENT_METHOD_LABELS,
      tally(rows, (row) => row.paymentMethod),
    ),
    byTaxRate: inFixedOrder(
      TAX_RATE_TYPES,
      TAX_RATE_LABELS,
      tally(rows, (row) => row.taxRateType),
    ),
    byCategory: byAmountDesc(tally(rows, (row) => row.categoryName).values()),
    // 立替者別は「誰にいくら振り込むか」を見るための表なので、個人立替に限る。
    // 法人カードを混ぜると、振り込む必要のない額が振込額として読まれる。
    byPayer: byAmountDesc(tally(settleable, (row) => row.payerName).values()),
    review: {
      unknownCategory: rows.filter((row) => row.categoryIsUnknown).length,
      unknownTaxRate: rows.filter((row) => row.taxRateType === 'unknown').length,
      noReceipt: rows.filter((row) => !row.hasReceipt).length,
    },
  }
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/**
 * CSV の 1 セルを安全にする。
 *
 * 【先頭の =, +, -, @ を守る】
 *   Excel はこれらで始まるセルを数式として解釈する。
 *   取引先名や科目名に紛れ込むと、開いた瞬間に意図しない計算が走る。
 *   引用符で囲むだけでは防げないため、先頭にアポストロフィを付けて文字列に固定する。
 */
function cell(value: string | number): string {
  const text = String(value)
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text

  return `"${guarded.replace(/"/g, '""')}"`
}

/**
 * 集計を CSV にする。税理士や会計ソフトへ渡すため。
 *
 * 【BOM を付ける】
 *   付けないと Excel が UTF-8 と判断せず、日本語が化ける。
 *   CSV を「開いたら文字化けする機能」にしないための 3 バイト。
 */
export function toCsv(summary: MonthlySummary, yearMonth: string): string {
  const lines: string[] = [['区分', '項目', '金額', '件数'].map(cell).join(',')]

  const section = (name: string, groups: readonly SummaryGroup[]): void => {
    for (const group of groups) {
      lines.push([name, group.label, group.amount, group.count].map(cell).join(','))
    }
  }

  section('対象月', [{ label: yearMonth, amount: summary.total.amount, count: summary.total.count }])
  section('支払方法別', summary.byPaymentMethod)
  section('税率別', summary.byTaxRate)
  section('勘定科目別', summary.byCategory)
  section('立替者別（要振込）', summary.byPayer)
  section('要確認', [
    { label: '勘定科目が「わからない」', amount: 0, count: summary.review.unknownCategory },
    { label: '税率が「不明」', amount: 0, count: summary.review.unknownTaxRate },
    { label: '領収書「なし」', amount: 0, count: summary.review.noReceipt },
  ])

  return `﻿${lines.join('\r\n')}\r\n`
}
