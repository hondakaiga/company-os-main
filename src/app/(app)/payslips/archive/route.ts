/**
 * 送った明細の PDF をまとめて ZIP で返す（管理者だけ）。ADR 0018。
 *
 *   /payslips/archive?member=<メンバー>&year=2026  … その人のその年の分
 *   /payslips/archive?month=2026-09               … その月の全員分
 *
 * 給与をまとめて持ち出す操作なので、監査ログに残す。
 */

import { NextResponse } from 'next/server'

import { recordAudit } from '@/modules/audit/record'
import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { buildPayslipArchive, safeFileName } from '@/modules/payslips/archive'
import { listPayslips } from '@/modules/payslips/repository'
import { parseYearMonth } from '@/modules/shared/domain/month'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

function message(text: string, status: number): Response {
  return new NextResponse(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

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
  const memberId = url.searchParams.get('member')
  const year = url.searchParams.get('year')
  const month = parseYearMonth(url.searchParams.get('month') ?? undefined)

  let fileName: string
  let payslips
  if (memberId !== null && /^\d{4}$/.test(year ?? '')) {
    const members = await listMembers(context.organizationId)
    const member = members.find((item) => item.id === memberId)
    if (member === undefined) return message('メンバーが見つかりません。', 404)
    payslips = await listPayslips(context.organizationId, {
      memberId,
      year: Number(year),
      statuses: ['sent'],
      limit: 100,
    })
    fileName = `${year}年_${safeFileName(member.displayName ?? member.invitedEmail)}_給与明細.zip`
  } else if (month !== null) {
    payslips = await listPayslips(context.organizationId, {
      year: month.year,
      month: month.month,
      statuses: ['sent'],
      limit: 2000,
    })
    fileName = `${month.year}年${month.month}月分_給与明細.zip`
  } else {
    return message('どの人・年、またはどの月の分かを指定してください。', 400)
  }

  const archive = await buildPayslipArchive(context.organizationId, payslips)
  if (!archive.ok) return message(archive.message, archive.status)

  await recordAudit(context, {
    action: 'payslip.archive_downloaded',
    targetType: 'payslip',
    targetId: memberId ?? context.organizationId,
    after: {
      member_id: memberId,
      year: memberId !== null ? Number(year) : month?.year,
      month: month?.month ?? null,
      count: archive.count,
    },
  })

  return new NextResponse(new Uint8Array(archive.bytes), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'cache-control': 'private, no-store',
    },
  })
}
