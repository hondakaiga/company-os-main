/**
 * 請求書 PDF を表示する。
 *
 *   承認済み以降（予約・送信中・送信済み・再送待ち）: 保存済みの PDF をそのまま返す。
 *     → 取引先に届く（届いた）ものと同じ PDF を見せる。
 *   承認前: その場で作ったプレビューを返す（保存はしない）。
 *
 * 【権限】
 *   ログイン中のメンバーのみ。請求書の取得は RLS 越しに行うため、
 *   他社の請求書 ID を指定しても見つからない（404）。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { AuthorizationError, requireMember } from '@/modules/auth/context'
import { readDocument } from '@/modules/files/documents'
import { invoiceFileName } from '@/modules/files/domain/file-naming'
import { loadOrganizationProfile, renderPdfFor } from '@/modules/invoices/profile'
import { getInvoice } from '@/modules/invoices/repository'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const FROZEN = new Set(['approved', 'scheduled', 'sending', 'sent'])

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params

  let organizationId: string
  try {
    const context = await requireMember()
    // 会社設定で請求書を止めているときは出さない（2026-11-12）
    if (!context.settings.invoice_enabled) return NextResponse.json({ error: 'not found' }, { status: 404 })
    organizationId = context.organizationId
  } catch (cause) {
    if (cause instanceof AuthorizationError) {
      return NextResponse.json({ error: 'ログインが必要です' }, { status: 401 })
    }
    throw cause
  }

  const loaded = await getInvoice(organizationId, id)
  if (loaded === null) return NextResponse.json({ error: 'not found' }, { status: 404 })

  const { invoice, items } = loaded
  let bytes: Uint8Array

  if (FROZEN.has(invoice.status) && invoice.pdfFileId !== null) {
    const stored = await readDocument(organizationId, invoice.pdfFileId)
    if (stored === null) return NextResponse.json({ error: 'PDF が見つかりません' }, { status: 404 })
    bytes = stored.bytes
  } else {
    const profile = await loadOrganizationProfile(organizationId)
    bytes = (await renderPdfFor(invoice, items, profile)).bytes
  }

  const fileName = encodeURIComponent(invoiceFileName(invoice.issueDate, invoice.subject))

  return new NextResponse(Buffer.from(bytes), {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename*=UTF-8''${fileName}`,
      // 請求書は個人情報・取引情報を含む。共有キャッシュに残さない。
      'cache-control': 'private, no-store',
    },
  })
}
