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
import { prepareWithholdingSlip } from '@/modules/payroll/withholding-delivery'
import { renderWithholdingSlipPdf } from '@/modules/payroll/withholding-slip-pdf'
import { safeFileName } from '@/modules/payslips/archive'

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
  if (!context.settings.payslip_enabled || !can(context.access, 'payroll.year_end')) {
    return message('この操作は管理者だけができます。', 403)
  }
  const { memberId } = await params
  const year = new URL(request.url).searchParams.get('year') ?? ''
  if (!/^\d{4}$/.test(year)) return message('年を指定してください。', 400)

  const prepared = await prepareWithholdingSlip(context.organizationId, memberId, Number(year))
  if (!prepared.ok) return message(prepared.message, prepared.status)
  const { model, name, adjusted } = prepared

  await recordAudit(context, {
    action: 'payroll.ledger_downloaded',
    targetType: 'organization_member',
    targetId: memberId,
    after: { kind: 'withholding_slip', year: Number(year), adjusted },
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
