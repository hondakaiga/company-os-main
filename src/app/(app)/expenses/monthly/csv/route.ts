/**
 * 月次集計の CSV ダウンロード。
 *
 * 【なぜ CSV が必要か】
 *   集計は画面で読むだけでなく、税理士や会計ソフトへ渡す。
 *   画面の数字を手で打ち直す運用になると、そこで必ず写し間違いが起きる。
 *
 * 【画面と同じ関数で作る】
 *   集計は modules/expenses/monthly-summary を通す。
 *   CSV 用に別の集計を書くと、画面の合計と CSV の合計が食い違う。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { toCsv } from '@/modules/expenses/domain/monthly-summary'
import { loadMonthlySummary } from '@/modules/expenses/monthly-summary'
import { formatYearMonth, parseYearMonth } from '@/modules/shared/domain/month'

export async function GET(request: NextRequest): Promise<Response> {
  const context = await requireMember()

  // 画面と同じ制限。ここを忘れると、画面で隠しているだけの見せかけの制限になる。
  // 経費の全員分を見る ＋ 月次集計・CSV を出す（report.export。047）
  if (!can(context.access, 'expense.view_all') || !can(context.access, 'report.export')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const selected = parseYearMonth(request.nextUrl.searchParams.get('month'))
  if (selected === null) {
    return NextResponse.json({ error: 'month が不正です（例: 2026-08）' }, { status: 400 })
  }

  const { summary } = await loadMonthlySummary(context.organizationId, selected)
  const yearMonth = formatYearMonth(selected)

  return new NextResponse(toCsv(summary, yearMonth), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="expenses-${yearMonth}.csv"`,
      // 金額と立替者名が入るため、共有キャッシュに残さない。
      'cache-control': 'private, no-store',
    },
  })
}
