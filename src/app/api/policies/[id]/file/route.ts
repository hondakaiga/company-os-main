/**
 * 社内規定の PDF を開く（054・ADR 0044）。
 *
 * 【見られるかは RLS に任せる】
 *   ログイン中の利用者のクライアントで company_policies を読む。見られない規定・他社の規定は行が返らず 404 になる。
 *   見られると分かったときだけ、管理用のクライアントで短い時間だけ有効な URL を出して転送する。
 *   ?download=1 のときは保存（ダウンロード）にする。
 */

import { NextResponse } from 'next/server'

import { requireMember } from '@/modules/auth/context'
import { getCompanyPolicy } from '@/modules/policies/repository'
import { createPolicyViewUrl } from '@/modules/policies/storage'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const context = await requireMember()
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const policy = await getCompanyPolicy(context.organizationId, id)
  if (policy === null) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const download = new URL(request.url).searchParams.get('download') === '1'
  const url = await createPolicyViewUrl(policy.storagePath, download ? policy.fileName : undefined)
  const response = NextResponse.redirect(url)
  response.headers.set('cache-control', 'private, no-store')
  return response
}
