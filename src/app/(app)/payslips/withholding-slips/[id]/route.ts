/**
 * 交付された源泉徴収票の PDF（本人と管理者。041・ADR 0027）。
 *   /payslips/withholding-slips/<交付 ID>
 *
 * 交付したときに保存した PDF をそのまま返す（作り直すと、本人に渡したものとずれる）。
 * 読めるかどうかは RLS（本人と admin 以上）が決める。
 */

import { NextResponse } from 'next/server'

import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { readDocument } from '@/modules/files/documents'
import { getDelivery } from '@/modules/payroll/year-end-self-service'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params
  let context
  try {
    context = await requireMember()
  } catch (cause) {
    if (cause instanceof AuthorizationError) return NextResponse.json({ error: 'ログインが必要です' }, { status: 401 })
    throw cause
  }
  if (!UUID.test(id)) return NextResponse.json({ error: '見つかりません' }, { status: 404 })

  const delivery = await getDelivery(context.organizationId, id)
  if (delivery === null) return NextResponse.json({ error: '見つかりません' }, { status: 404 })

  const stored = await readDocument(context.organizationId, delivery.fileId)
  if (stored === null) return NextResponse.json({ error: 'PDF が見つかりません' }, { status: 404 })

  const fileName = `${delivery.year}年分_源泉徴収票.pdf`
  return new NextResponse(new Uint8Array(stored.bytes), {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'cache-control': 'private, no-store',
    },
  })
}
