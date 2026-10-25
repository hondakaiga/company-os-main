/**
 * 明細の PDF。
 *
 * 【送ったあとは保存したものを返す】
 *   送信済みの明細は、保存してある PDF をそのまま返す。
 *   作り直すと、本人が受け取ったものと画面で見えるものがずれる。
 *   送信前は毎回その場で作る（下見）。
 */

import { NextResponse } from 'next/server'

import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { readDocument } from '@/modules/files/documents'
import { PAYSLIP_TITLES } from '@/modules/payslips/domain/payslip'
import { loadCorrectionOf, loadOrganizationProfile, renderPdfForPayslip } from '@/modules/payslips/profile'
import { getPayslip } from '@/modules/payslips/repository'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const FROZEN = new Set(['sending', 'sent'])

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params

  let context
  try {
    context = await requireMember()
  } catch (cause) {
    if (cause instanceof AuthorizationError) {
      return NextResponse.json({ error: 'ログインが必要です' }, { status: 401 })
    }
    throw cause
  }

  // 本人と管理者だけが読める。絞り込みは RLS が行う
  const loaded = await getPayslip(context.organizationId, id)
  if (loaded === null) return NextResponse.json({ error: '見つかりません' }, { status: 404 })

  const { payslip, items } = loaded

  let bytes: Uint8Array
  if (FROZEN.has(payslip.status) && payslip.pdfFileId !== null) {
    const stored = await readDocument(context.organizationId, payslip.pdfFileId)
    if (stored === null) return NextResponse.json({ error: 'PDF が見つかりません' }, { status: 404 })
    bytes = stored.bytes
  } else {
    const profile = await loadOrganizationProfile(context.organizationId)
    const rendered = await renderPdfForPayslip(
      payslip,
      items,
      profile,
      await loadCorrectionOf(context.organizationId, payslip),
    )
    bytes = rendered.bytes
  }

  const fileName = `${payslip.year}-${String(payslip.month).padStart(2, '0')}_${PAYSLIP_TITLES[payslip.kind]}${payslip.correctsPayslipId !== null ? '（訂正）' : ''}.pdf`

  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'cache-control': 'private, no-store',
    },
  })
}
