/**
 * 「集計・納付」の CSV（管理者だけ。2026-10-26）。画面と同じ loadPayrollTotals から作る。
 *
 *   /payslips/totals/csv?month=2026-10&type=journal     給与仕訳（会計ソフトに取り込む）
 *   /payslips/totals/csv?month=2026-10&type=withholding 源泉所得税の集計
 *   /payslips/totals/csv?month=2026-10&type=resident    住民税の納付一覧
 *
 * 給与の額をまとめて持ち出す操作なので、監査ログに残す。
 */

import { NextResponse } from 'next/server'

import { recordAudit } from '@/modules/audit/record'
import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { journalCsvRows } from '@/modules/payroll/domain/totals'
import { loadPayrollTotals } from '@/modules/payroll/totals'
import { csvRow, toCsvFile } from '@/modules/shared/domain/csv'
import { formatYearMonth, parseYearMonth } from '@/modules/shared/domain/month'

export const dynamic = 'force-dynamic'

function message(text: string, status: number): Response {
  return new NextResponse(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

const TYPES = { journal: '給与仕訳', withholding: '源泉所得税', resident: '住民税納付一覧' } as const

export async function GET(request: Request): Promise<Response> {
  let context
  try {
    context = await requireMember()
  } catch (cause) {
    if (cause instanceof AuthorizationError) return message('ログインが必要です。', 401)
    throw cause
  }
  if (!context.settings.payslip_enabled || !can(context.access, 'payslip.view_all')) {
    return message('この操作は管理者だけができます。', 403)
  }

  const url = new URL(request.url)
  const month = parseYearMonth(url.searchParams.get('month') ?? undefined)
  const type = url.searchParams.get('type')
  if (month === null || (type !== 'journal' && type !== 'withholding' && type !== 'resident')) {
    return message('月と種類を指定してください。', 400)
  }

  const totals = await loadPayrollTotals(context.organizationId, context.settings, month)
  const lines: string[] = []
  if (type === 'journal') {
    if (totals.journal.length === 0) return message('この月に支払った、送信済みの明細はありません。', 404)
    lines.push(...journalCsvRows(totals.journal).map((row) => csvRow(row)))
  } else if (type === 'withholding') {
    const { summary, period, due, contract, contractDue } = totals.withholding
    const range = `${formatYearMonth(period.from)}〜${formatYearMonth(period.to)}`
    lines.push(csvRow(['区分', '支払の期間', '人員', '支給額', '税額', '納付期限']))
    lines.push(csvRow(['俸給・給料等', range, summary.salary.people, summary.salary.paid, summary.salary.tax, due]))
    lines.push(csvRow(['賞与', range, summary.bonus.people, summary.bonus.paid, summary.bonus.tax, due]))
    lines.push(csvRow(['年末調整による不足税額', range, '', '', summary.yearEndCollect, due]))
    lines.push(csvRow(['年末調整による超過税額', range, '', '', summary.yearEndRefund, due]))
    lines.push(csvRow(['納める額（給与・賞与）', range, '', '', summary.employmentDue, due]))
    lines.push(
      csvRow(['業務委託の報酬', formatYearMonth(month), contract.people, contract.paid, contract.tax, contractDue]),
    )
  } else {
    const { cities, period, due } = totals.resident
    const range = `${formatYearMonth(period.from)}〜${formatYearMonth(period.to)}`
    lines.push(csvRow(['市区町村', '氏名', '額', '支払の期間', '納付期限']))
    for (const city of cities) {
      for (const person of city.people) {
        lines.push(csvRow([city.city ?? '未登録', person.name, person.amount, range, due]))
      }
      lines.push(csvRow([`${city.city ?? '未登録'} 計`, '', city.total, range, due]))
    }
    if (cities.length === 0) return message('この期間に住民税を引いた明細はありません。', 404)
  }

  await recordAudit(context, {
    action: 'payroll.ledger_downloaded',
    targetType: 'organization',
    targetId: context.organizationId,
    after: { kind: type, month: formatYearMonth(month) },
  })

  const fileName = `${formatYearMonth(month)}_${TYPES[type]}.csv`
  return new NextResponse(toCsvFile(lines), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'cache-control': 'private, no-store',
    },
  })
}
