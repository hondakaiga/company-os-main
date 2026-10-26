/**
 * 業務委託の方の「報酬、料金、契約金及び賞金の支払調書」の PDF（管理者だけ。2026-10-26・ADR 0026）。
 *   /payslips/year-end/contract/<メンバー>?year=2026
 *
 * その年に支払日がある、送信済みの支払明細書から作る。支払金額は税抜（消費税を分けて書いているため）、
 * 消費税の額は摘要に書く（国税庁 質疑応答「消費税等の額が明確に区分されている場合」）。
 * 個人番号・法人番号は持たないので、提出のときに書き足してもらう。
 */

import { NextResponse } from 'next/server'

import { recordAudit } from '@/modules/audit/record'
import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { CONTRACT_TAX_NAME } from '@/modules/payroll/domain/totals'
import { buildPaymentReportModel } from '@/modules/payroll/domain/withholding-slip'
import { getPayrollProfile } from '@/modules/payroll/repository'
import { renderPaymentReportPdf } from '@/modules/payroll/withholding-slip-pdf'
import { safeFileName } from '@/modules/payslips/archive'
import { loadOrganizationProfile } from '@/modules/payslips/profile'
import { listSentSlips } from '@/modules/payslips/repository'

export const dynamic = 'force-dynamic'

function message(text: string, status: number): Response {
  return new NextResponse(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export async function GET(request: Request, { params }: { params: Promise<{ memberId: string }> }): Promise<Response> {
  let context
  try {
    context = await requireMember()
  } catch (cause) {
    if (cause instanceof AuthorizationError) return message('ログインが必要です。', 401)
    throw cause
  }
  if (!context.settings.payslip_enabled || !can(context.role, 'payslip.manage')) {
    return message('この操作は管理者だけができます。', 403)
  }
  const { memberId } = await params
  const year = new URL(request.url).searchParams.get('year') ?? ''
  if (!/^\d{4}$/.test(year)) return message('年を指定してください。', 400)

  const members = await listMembers(context.organizationId)
  const member = members.find((item) => item.id === memberId)
  if (member === undefined) return message('メンバーが見つかりません。', 404)

  const [slips, profile, organization] = await Promise.all([
    listSentSlips(context.organizationId, {
      from: `${year}-01-01`,
      to: `${Number(year) + 1}-01-01`,
      memberId,
      kinds: ['contract'],
    }),
    getPayrollProfile(context.organizationId, memberId),
    loadOrganizationProfile(context.organizationId),
  ])
  if (slips.length === 0) return message(`${year}年に支払った、送信済みの支払明細書がありません。`, 404)

  // 区分は報酬の行の名前（立替経費は除く）
  const categories = [...new Set(slips.flatMap((slip) => slip.items.filter((item) => item.section === 'earning' && item.taxable).map((item) => item.name.trim())))]
  const name = member.displayName ?? member.invitedEmail
  const settings = organization.settings
  const model = buildPaymentReportModel({
    year: Number(year),
    recipient: {
      name,
      kana: profile.nameKana,
      address: profile.address,
      tradeName: profile.tradeName,
      registrationNumber: profile.registrationNumber,
    },
    payer: {
      name: organization.legalName ?? organization.name,
      address: [settings.postal_code !== null ? `〒${settings.postal_code}` : null, settings.address].filter((value) => value !== null).join(' ') || null,
      tel: settings.tel,
    },
    category: categories.slice(0, 3).join('・'),
    paid: slips.reduce((acc, slip) => acc + slip.taxableTotal, 0),
    consumptionTax: slips.reduce((acc, slip) => acc + slip.consumptionTax, 0),
    tax: slips.reduce(
      (acc, slip) =>
        acc + slip.items.filter((item) => item.section === 'deduction' && item.name.trim() === CONTRACT_TAX_NAME).reduce((sum, item) => sum + item.amount, 0),
      0,
    ),
    count: slips.length,
  })

  await recordAudit(context, {
    action: 'payroll.ledger_downloaded',
    targetType: 'organization_member',
    targetId: memberId,
    after: { kind: 'payment_report', year: Number(year) },
  })

  const pdf = await renderPaymentReportPdf(model)
  const fileName = `${year}年分_支払調書_${safeFileName(name)}.pdf`
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'cache-control': 'private, no-store',
    },
  })
}
