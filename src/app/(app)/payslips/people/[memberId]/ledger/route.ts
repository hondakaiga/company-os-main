/**
 * 1 人・1 年ぶんの賃金台帳・源泉徴収簿をダウンロードする（管理者だけ。2026-10-26）。
 *
 *   /payslips/people/<メンバー>/ledger?year=2026&type=wage&format=pdf
 *     type   wage（賃金台帳）| withholding（源泉徴収簿）
 *     format pdf | csv
 *
 * 載せるのは送信済みの給与明細書・賞与明細書（訂正版を送った元の明細は除く）。
 * 給与をまとめて持ち出す操作なので、監査ログに残す。
 */

import { NextResponse } from 'next/server'

import { recordAudit } from '@/modules/audit/record'
import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { GENDER_LABELS, WITHHOLDING_COLUMN_LABELS } from '@/modules/payroll/domain/calculate'
import {
  buildWageLedger,
  buildWithholdingLedger,
  ledgerTableRows,
  ledgerWarnings,
  withholdingLedgerTable,
} from '@/modules/payroll/domain/ledger'
import { renderLedgerPdf } from '@/modules/payroll/ledger-pdf'
import { getPayrollProfile } from '@/modules/payroll/repository'
import { safeFileName } from '@/modules/payslips/archive'
import { loadOrganizationProfile } from '@/modules/payslips/profile'
import { listLedgerSlips } from '@/modules/payslips/repository'
import { csvRow, toCsvFile } from '@/modules/shared/domain/csv'
import { todayInJst } from '@/modules/shared/domain/month'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

function message(text: string, status: number): Response {
  return new NextResponse(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function plainDate(value: string | null): string {
  if (value === null) return '未登録'
  const [year, month, day] = value.split('-')
  return `${Number(year)}年${Number(month)}月${Number(day)}日`
}

export async function GET(request: Request, { params }: { params: Promise<{ memberId: string }> }): Promise<Response> {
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

  const { memberId } = await params
  const url = new URL(request.url)
  const year = url.searchParams.get('year') ?? ''
  const type = url.searchParams.get('type')
  const format = url.searchParams.get('format')
  if (!/^\d{4}$/.test(year) || (type !== 'wage' && type !== 'withholding') || (format !== 'pdf' && format !== 'csv')) {
    return message('年・帳簿の種類・形式を指定してください。', 400)
  }

  const members = await listMembers(context.organizationId)
  const member = members.find((item) => item.id === memberId)
  if (member === undefined) return message('メンバーが見つかりません。', 404)

  const [slips, profile, organization] = await Promise.all([
    listLedgerSlips(context.organizationId, Number(year), memberId),
    getPayrollProfile(context.organizationId, memberId),
    loadOrganizationProfile(context.organizationId),
  ])
  if (slips.length === 0) return message(`${year}年に支払った、送信済みの給与明細書・賞与明細書がありません。`, 404)

  const name = member.displayName ?? member.invitedEmail
  const title = type === 'wage' ? '賃金台帳' : '源泉徴収簿'
  const table = type === 'wage' ? buildWageLedger(slips) : withholdingLedgerTable(buildWithholdingLedger(slips))
  const withTotal = type === 'wage'
  const facts: Array<readonly [string, string]> =
    type === 'wage'
      ? [
          ['対象', `${year}年に支払った給与・賞与`],
          ['氏名', name],
          ['社員番号', member.employeeCode ?? '—'],
          ['性別', profile.gender === null ? '未登録' : GENDER_LABELS[profile.gender]],
          ['入社日', plainDate(profile.hiredOn)],
          ...(profile.retiredOn !== null ? [['退職日', plainDate(profile.retiredOn)] as const] : []),
        ]
      : [
          ['対象', `${year}年分`],
          ['氏名', name],
          ['フリガナ', profile.nameKana ?? '未登録'],
          ['住所', profile.address ?? '未登録'],
          ['生年月日', plainDate(profile.birthDate)],
          ['税額表の欄（いまの設定）', WITHHOLDING_COLUMN_LABELS[profile.withholdingColumn].replace(/（.*$/, '')],
          ['扶養親族等の数（いまの設定）', `${profile.dependents} 人`],
        ]
  const notes = [
    '送信済みの給与明細書・賞与明細書から作りました（作りかけ・破棄した明細と、訂正版を送った元の明細は入れていません）。',
    ...(type === 'withholding'
      ? [
          '総支給金額は所得税の対象の支給（非課税の通勤手当などを除く）、社会保険料等は健康保険・介護保険・子ども・子育て支援金・厚生年金・雇用保険の行の合計です。',
          '年末調整による過不足税額は、「年末調整徴収」（控除）と「年末調整還付」（支給）の行から出しています。',
        ]
      : []),
    ...ledgerWarnings(slips),
  ]
  const fileName = `${year}年_${safeFileName(name)}_${title}.${format}`

  await recordAudit(context, {
    action: 'payroll.ledger_downloaded',
    targetType: 'organization_member',
    targetId: memberId,
    after: { kind: type, year: Number(year), format, count: slips.length },
  })

  const headers = {
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'cache-control': 'private, no-store',
  }
  if (format === 'csv') {
    const lines = [
      csvRow([title]),
      ...facts.map(([label, value]) => csvRow([label, value])),
      '',
      ...ledgerTableRows(table, withTotal).map((row) => csvRow(row)),
      '',
      ...notes.map((note) => csvRow([`※ ${note}`])),
    ]
    return new NextResponse(toCsvFile(lines), { headers: { ...headers, 'content-type': 'text/csv; charset=utf-8' } })
  }

  const pdf = await renderLedgerPdf({
    title: `${title}（${year}年）`,
    facts,
    issuer: [organization.legalName ?? organization.name, `作成日 ${todayInJst().replaceAll('-', '/')}`],
    table,
    withTotal,
    ...(type === 'withholding' ? { labelWidth: 110 } : {}),
    notes,
  })
  return new NextResponse(new Uint8Array(pdf), { headers: { ...headers, 'content-type': 'application/pdf' } })
}
