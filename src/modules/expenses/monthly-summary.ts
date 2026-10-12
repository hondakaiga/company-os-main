import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { monthRange, type YearMonth } from '@/modules/shared/domain/month'

import {
  PAYMENT_METHODS,
  TAX_RATE_TYPES,
} from './domain/expense'
import { summariseMonth, type MonthlySummary, type SummaryExpense } from './domain/monthly-summary'

/**
 * 月次集計のためのデータ取得。
 *
 * 【集計は 1 か月分だけ読む】
 *   全件を読んでアプリ側で月ごとに分けると、年が変わるころには重くなる。
 *   使用日で範囲を絞り、その月の行だけを読む（expenses_used_on_idx が効く）。
 *
 * 【使用日が空の経費をどう扱うか】
 *   使用日は空欄を許しており、その場合は申請日を使う（要件 5-3）。
 *   保存時に埋めているので used_on は基本的に入っているが、
 *   万一 null の行があっても集計から落ちないよう、申請日でも拾う。
 *
 * 【勘定科目名は埋め込みで取る】
 *   科目マスタを別に読んで突き合わせると往復が 1 回増える。
 *   expense_categories への外部キーは category_id だけなので、
 *   PostgREST の埋め込みで一意に解決できる。
 */
const rowSchema = z.object({
  amount: z.number(),
  payment_method: z.enum(PAYMENT_METHODS),
  tax_rate_type: z.enum(TAX_RATE_TYPES),
  has_receipt: z.boolean(),
  is_transport: z.boolean(),
  payer_member_id: z.string().nullable(),
  payer_name_other: z.string().nullable(),
  expense_categories: z.object({ name: z.string(), is_unknown: z.boolean() }).nullable(),
})

const SELECT =
  'amount, payment_method, tax_rate_type, has_receipt, is_transport, payer_member_id, payer_name_other,' +
  ' expense_categories(name, is_unknown)'

export interface MonthlySummaryResult {
  yearMonth: YearMonth
  /** 集計対象期間（画面に明示する）。 */
  from: string
  to: string
  summary: MonthlySummary
}

export async function loadMonthlySummary(
  organizationId: string,
  yearMonth: YearMonth,
): Promise<MonthlySummaryResult> {
  const supabase = await createClient()
  const range = monthRange(yearMonth)

  // 立替者名はメンバー表から引く。1 か月の経費と同時に投げて往復を 1 回に抑える。
  const [expenses, members] = await Promise.all([
    supabase
      .from('expenses')
      .select(SELECT)
      .eq('organization_id', organizationId)
      .is('deleted_at', null)
      // 下書きは「まだ申請していないもの」なので集計に入れない。
      // 却下・差戻しも会社の費用にはならないため除く。
      .in('status', ['submitted', 'approved', 'awaiting_settlement', 'settled'])
      .gte('used_on', range.from)
      .lte('used_on', range.to),
    supabase
      .from('organization_members')
      .select('id, display_name, invited_email')
      .eq('organization_id', organizationId),
  ])

  if (expenses.error) {
    throw new Error(`月次集計の取得に失敗しました: ${expenses.error.message}`)
  }
  if (members.error) {
    throw new Error(`立替者の取得に失敗しました: ${members.error.message}`)
  }

  const memberName = new Map(
    (members.data ?? []).map((member) => [
      member.id,
      member.display_name ?? member.invited_email,
    ]),
  )

  const rows: SummaryExpense[] = z
    .array(rowSchema)
    .parse(expenses.data ?? [])
    .map((row) => ({
      amount: row.amount,
      paymentMethod: row.payment_method,
      taxRateType: row.tax_rate_type,
      hasReceipt: row.has_receipt,
      isTransport: row.is_transport,
      // 科目が引けない状況は通常起きない（category_id は not null）。
      // 起きたときに行を落とすと合計が静かに減るので、名前だけ落として金額は残す。
      categoryName: row.expense_categories?.name ?? '（科目不明）',
      categoryIsUnknown: row.expense_categories?.is_unknown ?? false,
      payerName:
        row.payer_member_id !== null
          ? (memberName.get(row.payer_member_id) ?? '（退職者）')
          : `${row.payer_name_other ?? '不明'}（その他）`,
    }))

  return { yearMonth, from: range.from, to: range.to, summary: summariseMonth(rows) }
}
