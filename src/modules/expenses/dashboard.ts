import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

/**
 * 管理画面の指標（要件 5-6）。
 *
 * 集計は DB のビュー（v_expense_dashboard）が行う。
 * アプリ側で全件を取得して合計すると、件数が増えたときに破綻する。
 */
const dashboardRowSchema = z.object({
  personal_advance_this_month: z.number().nullable(),
  unsettled_total: z.number().nullable(),
  awaiting_approval_total: z.number().nullable(),
  awaiting_payment_total: z.number().nullable(),
  settled_total: z.number().nullable(),
  review_tax_rate_count: z.number().nullable(),
  review_no_receipt_count: z.number().nullable(),
})

export interface ExpenseDashboard {
  /** 今月の個人立替総額 */
  personalAdvanceThisMonth: number
  /** 未精算総額（承認待ち + 返金待ち） */
  unsettledTotal: number
  /** 承認待ち総額 */
  awaitingApprovalTotal: number
  /** 返金待ち総額（承認済みだが未返金） */
  awaitingPaymentTotal: number
  /** 精算済み総額 */
  settledTotal: number
  /** 要確認: 税率が「不明」 */
  reviewTaxRateCount: number
  /** 要確認: 領収書「なし」 */
  reviewNoReceiptCount: number
  /** 要確認: 勘定科目が「わからない」 */
  reviewCategoryCount: number
}

const EMPTY: ExpenseDashboard = {
  personalAdvanceThisMonth: 0,
  unsettledTotal: 0,
  awaitingApprovalTotal: 0,
  awaitingPaymentTotal: 0,
  settledTotal: 0,
  reviewTaxRateCount: 0,
  reviewNoReceiptCount: 0,
  reviewCategoryCount: 0,
}

export async function getDashboard(organizationId: string): Promise<ExpenseDashboard> {
  const supabase = await createClient()

  const [summary, unknownCategory] = await Promise.all([
    supabase
      .from('v_expense_dashboard')
      .select(
        'personal_advance_this_month, unsettled_total, awaiting_approval_total,' +
          ' awaiting_payment_total, settled_total, review_tax_rate_count, review_no_receipt_count',
      )
      .eq('organization_id', organizationId)
      .maybeSingle(),
    // 勘定科目「わからない」の件数はビューに含まれないため個別に数える
    supabase
      .from('v_expense_settlement_status')
      .select('expense_id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .eq('needs_review_category', true),
  ])

  if (summary.error) throw new Error(`指標の取得に失敗しました: ${summary.error.message}`)
  if (unknownCategory.error) {
    throw new Error(`要確認件数の取得に失敗しました: ${unknownCategory.error.message}`)
  }

  if (summary.data === null) {
    return { ...EMPTY, reviewCategoryCount: unknownCategory.count ?? 0 }
  }

  const row = dashboardRowSchema.parse(summary.data)

  return {
    personalAdvanceThisMonth: row.personal_advance_this_month ?? 0,
    unsettledTotal: row.unsettled_total ?? 0,
    awaitingApprovalTotal: row.awaiting_approval_total ?? 0,
    awaitingPaymentTotal: row.awaiting_payment_total ?? 0,
    settledTotal: row.settled_total ?? 0,
    reviewTaxRateCount: row.review_tax_rate_count ?? 0,
    reviewNoReceiptCount: row.review_no_receipt_count ?? 0,
    reviewCategoryCount: unknownCategory.count ?? 0,
  }
}
