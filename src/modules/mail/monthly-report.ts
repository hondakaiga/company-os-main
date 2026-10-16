/**
 * 月次集計メールの送信。
 *
 * Vercel Cron から毎日呼ばれ、その日が会社設定の送信日に当たる組織にだけ送る。
 * 組織ごとに送信日が違うため、Cron 側で日付を判定するのではなく、
 * 毎日走らせて対象を選ぶ形にしている。
 */

import 'server-only'

import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/admin'
import {
  PAYMENT_METHODS,
  TAX_RATE_TYPES,
} from '@/modules/expenses/domain/expense'
import {
  summariseMonth,
  type SummaryExpense,
} from '@/modules/expenses/domain/monthly-summary'
import { parseOrganizationSettings, type OrganizationSettingRow } from '@/modules/organizations/settings'
import {
  monthRange,
  previousYearMonth,
  type DateRange,
  type YearMonth,
} from '@/modules/shared/domain/month'

import { buildBody, buildSubject } from './domain/monthly-report'
import { recordEmail } from './repository'
import { createResendProvider, resolveMailConfig } from './resend'
import { resolveAppUrl } from '@/modules/shared/domain/app-url'

/**
 * 集計対象の経費。
 *
 * 【DB から読んだ値も検証する】
 *   他のリポジトリと同じく、Supabase の推論に頼らず Zod で確定させる。
 *   列を消したり型を変えたりしたときに、集計結果が静かに壊れるのを防ぐ。
 */
const expenseRowSchema = z.object({
  amount: z.number(),
  payment_method: z.enum(PAYMENT_METHODS),
  tax_rate_type: z.enum(TAX_RATE_TYPES),
  has_receipt: z.boolean(),
  is_transport: z.boolean(),
  payer_member_id: z.string().nullable(),
  payer_name_other: z.string().nullable(),
  category_id: z.string(),
})

type ExpenseRow = z.infer<typeof expenseRowSchema>

/**
 * 集計に入れる状態。
 *
 * 下書きはまだ申請されていない。差戻し・却下は会社の費用にならない。
 * これを「下書き以外すべて」にすると、却下した経費まで合計に入り、
 * 税理士へ渡す数字が実際より大きくなる。
 * 画面の月次集計（modules/expenses/monthly-summary）と同じ条件にしている。
 */
const COUNTED_STATUSES = ['submitted', 'approved', 'awaiting_settlement', 'settled'] as const

const EXPENSE_SELECT =
  'amount, payment_method, tax_rate_type, has_receipt, is_transport, payer_member_id, payer_name_other, category_id'

export interface MonthlyReportOutcome {
  organizationId: string
  organizationName: string
  status: 'sent' | 'failed' | 'skipped'
  reason?: string
  recipients?: number
}

/**
 * 指定日に送信すべき組織すべてへ月次集計を送る。
 *
 * @param today JST の今日（'YYYY-MM-DD'）
 */
export async function sendMonthlyReports(today: string): Promise<MonthlyReportOutcome[]> {
  const supabase = createAdminClient()
  const outcomes: MonthlyReportOutcome[] = []

  const [year, month, day] = today.split('-').map(Number)
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`日付の形式が不正です: ${today}`)
  }

  const target = previousYearMonth({ year, month })
  const period = monthRange(target)

  const { data: organizations, error } = await supabase
    .from('organizations')
    .select('id, name')
    .eq('is_active', true)

  if (error) throw new Error(`組織の取得に失敗しました: ${error.message}`)

  for (const organization of organizations ?? []) {
    const outcome = await sendForOrganization(
      organization.id,
      organization.name,
      day,
      target,
      period,
    )
    outcomes.push(outcome)
  }

  return outcomes
}

async function sendForOrganization(
  organizationId: string,
  organizationName: string,
  today: number,
  target: YearMonth,
  period: DateRange,
): Promise<MonthlyReportOutcome> {
  const supabase = createAdminClient()

  const { data: settingRows } = await supabase
    .from('organization_settings')
    .select('key, value')
    .eq('organization_id', organizationId)

  const { settings } = parseOrganizationSettings((settingRows ?? []) as OrganizationSettingRow[])

  // 今日が送信日でなければ何もしない
  if (settings.monthly_report_day !== today) {
    return { organizationId, organizationName, status: 'skipped', reason: 'not_scheduled_today' }
  }

  if (settings.monthly_report_recipients.length === 0) {
    return { organizationId, organizationName, status: 'skipped', reason: 'no_recipients' }
  }

  const config = resolveMailConfig(settings.mail_from_address, settings.mail_from_name)
  if (config === null) {
    return { organizationId, organizationName, status: 'skipped', reason: 'mail_not_configured' }
  }

  // ── 集計 ────────────────────────────────────────────────
  const { data: rows, error } = await supabase
    .from('expenses')
    .select(EXPENSE_SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .in('status', COUNTED_STATUSES)
    .gte('used_on', period.from)
    .lte('used_on', period.to)

  if (error) {
    return { organizationId, organizationName, status: 'failed', reason: error.message }
  }

  const expenses: ExpenseRow[] = z.array(expenseRowSchema).parse(rows ?? [])

  const [{ data: members }, { data: categories }] = await Promise.all([
    supabase.from('organization_members').select('id, display_name, invited_email').eq('organization_id', organizationId),
    supabase.from('expense_categories').select('id, name, is_unknown').eq('organization_id', organizationId),
  ])

  const memberName = new Map(
    (members ?? []).map((m) => [m.id, m.display_name ?? m.invited_email]),
  )
  const categoryById = new Map((categories ?? []).map((c) => [c.id, c]))

  // 【集計そのものは画面と同じ関数に任せる】
  //   ここで独自に足し上げると、メールの数字と画面（/expenses/monthly）の数字が
  //   食い違い、どちらが正しいのか誰にも分からなくなる。
  const summary = summariseMonth(
    expenses.map(
      (row): SummaryExpense => ({
        amount: row.amount,
        paymentMethod: row.payment_method,
        taxRateType: row.tax_rate_type,
        hasReceipt: row.has_receipt,
        isTransport: row.is_transport,
        categoryName: categoryById.get(row.category_id)?.name ?? '（科目不明）',
        categoryIsUnknown: categoryById.get(row.category_id)?.is_unknown ?? false,
        payerName:
          row.payer_member_id !== null
            ? (memberName.get(row.payer_member_id) ?? '（退職者）')
            : `${row.payer_name_other ?? '不明'}（その他）`,
      }),
    ),
  )

  const input = {
    organizationName,
    year: target.year,
    month: target.month,
    byPayer: summary.byPayer,
    byPaymentMethod: summary.byPaymentMethod,
    byCategory: summary.byCategory,
    review: summary.review,
    appUrl: resolveAppUrl(process.env),
  }

  const subject = buildSubject(input)
  const text = buildBody(input)

  const provider = createResendProvider(config)
  const result = await provider.send({
    to: settings.monthly_report_recipients,
    bcc: settings.mail_bcc,
    subject,
    text,
    // 同じ月の集計を二重に送らない
    idempotencyKey: `monthly-report-${organizationId}-${target.year}-${target.month}`,
  })

  await recordEmail({
    organizationId,
    providerMessageId: result.providerMessageId,
    to: settings.monthly_report_recipients,
    bcc: settings.mail_bcc,
    subject,
    body: text,
    relatedType: 'monthly_report',
    relatedId: null,
    ok: result.ok,
    error: result.error,
  })

  return result.ok
    ? {
        organizationId,
        organizationName,
        status: 'sent',
        recipients: settings.monthly_report_recipients.length,
      }
    : {
        organizationId,
        organizationName,
        status: 'failed',
        ...(result.error !== null ? { reason: result.error } : {}),
      }
}

