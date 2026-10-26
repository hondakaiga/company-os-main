/**
 * 源泉徴収票（受給者交付用）の PDF（管理者だけ。2026-10-26・ADR 0026）。
 *   /payslips/year-end/<メンバー>/withholding-slip?year=2026
 *
 * 確定した年末調整があればその結果で、無ければこの会社が払った額と徴収した税額だけで作る。
 * 個人の収入の書類なので、監査ログに残す。
 */

import { NextResponse } from 'next/server'

import { recordAudit } from '@/modules/audit/record'
import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { buildWithholdingSlipModel } from '@/modules/payroll/domain/withholding-slip'
import { renderWithholdingSlipPdf } from '@/modules/payroll/withholding-slip-pdf'
import { loadMemberYearEnd } from '@/modules/payroll/year-end'
import { safeFileName } from '@/modules/payslips/archive'
import { loadOrganizationProfile } from '@/modules/payslips/profile'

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

  const [loaded, organization] = await Promise.all([
    loadMemberYearEnd(context.organizationId, memberId, Number(year)),
    loadOrganizationProfile(context.organizationId),
  ])
  if (loaded.payroll.count === 0) return message(`${year}年に支払日がある給与・賞与の明細がありません。`, 404)

  const { profile, record, payroll, slips } = loaded
  const finalized = record?.status === 'finalized' && record.result !== null ? record : null
  const name = member.displayName ?? member.invitedEmail
  const settings = organization.settings
  const model = buildWithholdingSlipModel({
    year: Number(year),
    recipient: { name, kana: profile.nameKana, address: profile.address, birthDate: profile.birthDate, employeeCode: member.employeeCode },
    payer: {
      name: organization.legalName ?? organization.name,
      address: [settings.postal_code !== null ? `〒${settings.postal_code}` : null, settings.address].filter((value) => value !== null).join(' ') || null,
      tel: settings.tel,
    },
    payroll: {
      paid: payroll.paid,
      withheld: payroll.withheld,
      socialPayroll: payroll.socialPayroll,
      hasBonus: slips.some((slip) => slip.kind === 'bonus'),
    },
    adjusted: finalized === null ? null : { result: finalized.result!, declaration: finalized.declaration },
    column: profile.withholdingColumn,
    hiredOn: profile.hiredOn,
    retiredOn: profile.retiredOn,
  })

  await recordAudit(context, {
    action: 'payroll.ledger_downloaded',
    targetType: 'organization_member',
    targetId: memberId,
    after: { kind: 'withholding_slip', year: Number(year), adjusted: finalized !== null },
  })

  const pdf = await renderWithholdingSlipPdf(model)
  const fileName = `${year}年分_源泉徴収票_${safeFileName(name)}.pdf`
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'cache-control': 'private, no-store',
    },
  })
}
