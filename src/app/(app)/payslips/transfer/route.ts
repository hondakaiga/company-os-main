/**
 * 給与の振込データ（全銀形式・固定長 120 バイト・Shift_JIS）のダウンロード（管理者だけ。041・ADR 0027）。
 *   /payslips/transfer?date=2026-11-25
 *
 * その日が支払日の明細の差引支給額を、本人の振込先へ振り込むデータ。ネットバンキングで取り込む。
 * 振込先が未登録の人がいれば作らない（一部の人だけ振り込まれないことを防ぐ）。
 * 給与の額と口座をまとめて持ち出す操作なので、監査ログに残す。
 */

import { NextResponse } from 'next/server'

import { recordAudit } from '@/modules/audit/record'
import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { buildZenginFile, readSource } from '@/modules/payroll/domain/zengin'
import { loadTransferGroups } from '@/modules/payroll/transfer'

export const dynamic = 'force-dynamic'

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
  if (!context.settings.payslip_enabled || !can(context.access, 'payslip.manage')) {
    return message('この操作は管理者だけができます。', 403)
  }
  const date = new URL(request.url).searchParams.get('date') ?? ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return message('支払日を指定してください。', 400)

  const source = readSource(context.settings.payroll_transfer_source)
  if (source === null) return message('振込元が未設定です。会社設定 →「給与」の「給与の振込元」を入れてください。', 400)

  const [group] = await loadTransferGroups(context.organizationId, [date])
  if (group === undefined || group.slips.length === 0) return message('この日が支払日の明細はありません。', 404)
  if (group.missing.length > 0) {
    return message(`振込先が未登録の人がいます: ${group.missing.map((item) => item.name).join('、')}。給与明細 →「個人」で振込先を入れてください。`, 400)
  }

  const file = buildZenginFile({
    source,
    date,
    records: group.slips.map((row) => ({ payee: row.payee!, amount: row.slip.netTotal })),
  })

  await recordAudit(context, {
    action: 'payroll.transfer_file_downloaded',
    targetType: 'organization',
    targetId: context.organizationId,
    after: { payDate: date, count: file.count, total: file.total, unsent: group.unsent },
  })

  const fileName = `振込データ_${date.replaceAll('-', '')}.txt`
  return new NextResponse(new Uint8Array(file.bytes), {
    headers: {
      'content-type': 'text/plain; charset=Shift_JIS',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'cache-control': 'private, no-store',
    },
  })
}
