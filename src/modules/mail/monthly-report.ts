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
import { parseOrganizationSettings, type OrganizationSettingRow } from '@/modules/organizations/settings'

import {
  buildBody,
  buildSubject,
  previousMonth,
  reportPeriod,
  type MonthlyReportRow,
} from './domain/monthly-report'
import { recordEmail } from './repository'
import { createResendProvider, resolveMailConfig } from './resend'

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  personal_advance: '個人立替',
  corporate_card: '法人カード',
  petty_cash: '現金（小口）',
}

/**
 * 集計対象の経費。
 *
 * 【DB から読んだ値も検証する】
 *   他のリポジトリと同じく、Supabase の推論に頼らず Zod で確定させる。
 *   列を消したり型を変えたりしたときに、集計結果が静かに壊れるのを防ぐ。
 */
const expenseRowSchema = z.object({
  amount: z.number(),
  payment_method: z.string(),
  tax_rate_type: z.string(),
  has_receipt: z.boolean(),
  payer_member_id: z.string().nullable(),
  payer_name_other: z.string().nullable(),
  category_id: z.string(),
})

type ExpenseRow = z.infer<typeof expenseRowSchema>

const EXPENSE_SELECT =
  'amount, payment_method, tax_rate_type, has_receipt, payer_member_id, payer_name_other, category_id'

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

  const target = previousMonth(year, month)
  const period = reportPeriod(target.year, target.month)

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
  target: { year: number; month: number },
  period: { from: string; to: string },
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
    .neq('status', 'draft')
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

  const byPayer = aggregate(
    expenses.filter((e) => e.payment_method === 'personal_advance'),
    (e) =>
      e.payer_member_id !== null
        ? (memberName.get(e.payer_member_id) ?? '不明')
        : `${e.payer_name_other ?? '不明'}（その他）`,
  )

  const byPaymentMethod = aggregate(
    expenses,
    (e) => PAYMENT_METHOD_LABELS[e.payment_method] ?? e.payment_method,
  )

  const byCategory = aggregate(
    expenses,
    (e) => categoryById.get(e.category_id)?.name ?? '不明',
  )

  const review = {
    unknownCategory: expenses.filter(
      (e) => categoryById.get(e.category_id)?.is_unknown === true,
    ).length,
    unknownTaxRate: expenses.filter((e) => e.tax_rate_type === 'unknown').length,
    noReceipt: expenses.filter((e) => !e.has_receipt).length,
  }

  const input = {
    organizationName,
    year: target.year,
    month: target.month,
    byPayer,
    byPaymentMethod,
    byCategory,
    review,
    appUrl: process.env['NEXT_PUBLIC_APP_URL'] ?? null,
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

function aggregate<T extends { amount: number }>(
  items: readonly T[],
  keyOf: (item: T) => string,
): MonthlyReportRow[] {
  const grouped = new Map<string, { amount: number; count: number }>()

  for (const item of items) {
    const key = keyOf(item)
    const current = grouped.get(key) ?? { amount: 0, count: 0 }
    grouped.set(key, { amount: current.amount + item.amount, count: current.count + 1 })
  }

  return [...grouped.entries()]
    .map(([label, value]) => ({ label, amount: value.amount, count: value.count }))
    .sort((a, b) => b.amount - a.amount)
}
