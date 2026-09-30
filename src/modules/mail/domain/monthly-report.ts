/**
 * 月次集計メールの本文を組み立てる（純粋関数）。
 *
 * 要件 5-7:
 *   集計対象は前月 1 日〜前月末日。
 *   「要確認」の警告は必須。放置されると消費税申告に影響するため。
 *
 * 【期間の計算はここに書かない】
 *   何月何日から何日までを集計するかは shared/domain/month.ts に置き、
 *   画面（/expenses/monthly）とメールの両方がそれを呼ぶ。
 *   閏年や月末日の計算を 2 か所に書くと、片方だけ直したときに
 *   「画面の合計とメールの合計が違う」という最悪の形で壊れる。
 */

import { monthRange } from '@/modules/shared/domain/month'

export interface MonthlyReportRow {
  label: string
  amount: number
  count: number
}

export interface MonthlyReportInput {
  organizationName: string
  /** 集計対象の年月（前月）。 */
  year: number
  month: number
  /** 立替者別（要振込）。個人立替のみ。 */
  byPayer: readonly MonthlyReportRow[]
  /** 支払方法別。 */
  byPaymentMethod: readonly MonthlyReportRow[]
  /** 勘定科目別。 */
  byCategory: readonly MonthlyReportRow[]
  /** 要確認の件数。 */
  review: {
    unknownCategory: number
    unknownTaxRate: number
    noReceipt: number
  }
  /** 画面へのリンク。 */
  appUrl: string | null
}

const YEN = new Intl.NumberFormat('ja-JP')

function formatRows(rows: readonly MonthlyReportRow[]): string[] {
  if (rows.length === 0) return ['  （該当なし）']

  const width = Math.max(...rows.map((row) => row.label.length))

  return rows.map(
    (row) =>
      `  ${row.label.padEnd(width, '　')}  ${YEN.format(row.amount).padStart(12)} 円  (${row.count} 件)`,
  )
}

function sum(rows: readonly MonthlyReportRow[]): { amount: number; count: number } {
  return rows.reduce(
    (acc, row) => ({ amount: acc.amount + row.amount, count: acc.count + row.count }),
    { amount: 0, count: 0 },
  )
}

export function buildSubject(input: MonthlyReportInput): string {
  return `【${input.organizationName}】${input.year}年${input.month}月の経費集計`
}

export function buildBody(input: MonthlyReportInput): string {
  const payerTotal = sum(input.byPayer)
  const categoryTotal = sum(input.byCategory)
  const period = monthRange({ year: input.year, month: input.month })

  const reviewTotal =
    input.review.unknownCategory + input.review.unknownTaxRate + input.review.noReceipt

  const lines: string[] = [
    `${input.organizationName} ${input.year}年${input.month}月の経費集計`,
    `集計対象: ${period.from} 〜 ${period.to}`,
    '',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    '■ 立替精算（要振込）',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    ...formatRows(input.byPayer),
    '',
    `  精算合計: ${YEN.format(payerTotal.amount)} 円 (${payerTotal.count} 件)`,
    '',
    '  ※ 個人立替のみ。法人カード・現金は記帳のみで振込は不要です。',
    '',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    '■ 支払方法別',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    ...formatRows(input.byPaymentMethod),
    '',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    '■ 勘定科目別',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    ...formatRows(input.byCategory),
    '',
    `  総合計: ${YEN.format(categoryTotal.amount)} 円 (${categoryTotal.count} 件)`,
    '',
  ]

  // 要確認は必須（要件 5-7）。0 件でも「0 件」と出すことで、
  // 確認したうえで問題なかったことが分かるようにする。
  lines.push(
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    '■ 要確認',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    `  ・勘定科目が「わからない」: ${input.review.unknownCategory} 件`,
    `  ・税率が「不明」: ${input.review.unknownTaxRate} 件`,
    `  ・領収書「なし」: ${input.review.noReceipt} 件`,
    '',
  )

  if (reviewTotal > 0) {
    lines.push(
      '  これらを放置すると消費税の申告に影響します。',
      '  管理画面で内容を確認し、必要に応じて修正してください。',
      '',
    )
  }

  if (input.appUrl !== null) {
    lines.push('━━━━━━━━━━━━━━━━━━━━━━━━━━━━', `管理画面: ${input.appUrl}`, '')
  }

  lines.push('このメールは Company OS から自動送信されています。')

  return lines.join('\n')
}
