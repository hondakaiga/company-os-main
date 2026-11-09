/**
 * 実績の CSV ダウンロード。
 *
 * 【なぜ CSV が必要か】
 *   画面で見るだけでなく、会議資料や給与の参考に渡す。
 *   画面の数字を手で打ち直す運用になると、そこで必ず写し間違いが起きる。
 *
 * 【画面と同じ関数で作る】
 *   明細の並べ方と「稼働なし」の扱いは modules/performance/csv.ts を通す。
 *   CSV 用に別の整形を書くと、画面の内訳と CSV の内訳が食い違う。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { toPerformanceCsv, type CsvDayOnlyRow, type CsvEntryRow } from '@/modules/performance/csv'
import { listCarriers, listClients, listDays, listSites } from '@/modules/performance/repository'
import { loadPerformanceScope } from '@/modules/performance/scope'
import { formatYearMonth, monthRange, parseYearMonth } from '@/modules/shared/domain/month'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<Response> {
  const context = await requireMember()

  if (!context.settings.performance_enabled) {
    return NextResponse.json({ error: '実績管理は無効です' }, { status: 404 })
  }

  const selected = parseYearMonth(request.nextUrl.searchParams.get('month'))
  if (selected === null) {
    return NextResponse.json({ error: 'month が不正です（例: 2026-10）' }, { status: 400 })
  }

  const scope = request.nextUrl.searchParams.get('scope') === 'all' ? 'all' : 'mine'

  // 画面で隠しているだけの見せかけの制限にしないため、ここでも確認する
  // 全員分の CSV は、実績の全員分を見る ＋ 月次集計・CSV を出す（report.export。047）
  if (scope === 'all' && (!can(context.access, 'performance.view_all') || !can(context.access, 'report.export'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const range = monthRange(selected)

  const performanceScope = await loadPerformanceScope(
    context.organizationId,
    context.settings,
    request.nextUrl.searchParams.get('b'),
  )
  const { business } = performanceScope

  const [days, members, carriers, sites, clients] = await Promise.all([
    listDays(context.organizationId, {
      from: range.from,
      to: range.to,
      limit: 2000,
      ...(scope === 'mine' ? { memberId: context.memberId } : {}),
    }),
    listMembers(context.organizationId),
    listCarriers(context.organizationId),
    listSites(context.organizationId),
    listClients(context.organizationId),
  ])

  const memberName = (memberId: string): string => {
    const member = members.find((item) => item.id === memberId)
    return member?.displayName ?? member?.invitedEmail ?? '（不明）'
  }
  const carrierName = (id: string): string =>
    carriers.find((carrier) => carrier.id === id)?.label ?? '（不明）'
  const siteName = (id: string): string => sites.find((site) => site.id === id)?.name ?? '（不明）'
  // クライアントを記録しない会社の明細は空欄（列は残す。会社によって CSV の形が変わらないように）
  const clientName = (id: string): string =>
    id === '' ? '' : (clients.find((client) => client.id === id)?.name ?? '（不明）')

  // 日付の昇順に並べる（listDays は新しい順に返す）
  const sorted = [...days].sort((a, b) => a.workDate.localeCompare(b.workDate))

  const rows: Array<CsvEntryRow | CsvDayOnlyRow> = []

  // 事業が複数あるときは、その事業の明細だけ（項目の列が事業ごとに違うため。032）
  const inBusiness = new Set(
    carriers.filter((carrier) => carrier.businessId === business.id).map((carrier) => carrier.id),
  )

  for (const day of sorted) {
    const name = memberName(day.memberId)
    const entries = performanceScope.multiple
      ? day.entries.filter((entry) => inBusiness.has(entry.carrierId))
      : day.entries
    // ほかの事業でだけ稼働した日は、この事業の CSV に出さない
    if (performanceScope.multiple && day.entries.length > 0 && entries.length === 0) continue

    if (entries.length === 0) {
      rows.push({
        workDate: day.workDate,
        memberName: name,
        worked: day.worked,
        note: day.note,
      })
      continue
    }

    for (const entry of entries) {
      rows.push({
        workDate: day.workDate,
        memberName: name,
        worked: day.worked,
        carrierName: carrierName(entry.carrierId),
        siteName: siteName(entry.siteId),
        clientName: clientName(entry.clientId),
        counts: entry.counts,
        note: day.note,
      })
    }
  }

  const yearMonth = formatYearMonth(selected)
  const suffix = scope === 'all' ? 'all' : 'mine'
  const { levels } = business

  return new NextResponse(toPerformanceCsv(
      rows,
      business.itemSet,
      {
        parent: levels.level2 === null ? levels.level1 : `${levels.level1}（${levels.level2}）`,
        leaf: levels.level3,
      },
    ), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="performance-${yearMonth}-${suffix}.csv"`,
      // 氏名とクライアント名が入るため、共有キャッシュに残さない
      'cache-control': 'private, no-store',
    },
  })
}
