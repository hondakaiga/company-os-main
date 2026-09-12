/**
 * 月次集計メールの送信（Vercel Cron から毎日呼ばれる）。
 *
 * 【毎日走らせる理由】
 *   送信日は会社ごとに設定できる（要件 5-7）。
 *   Cron 側で日付を固定すると、会社ごとに違う日に送れない。
 *   毎日走らせて、その日が送信日に当たる組織だけに送る。
 *
 * 【実行時刻】
 *   vercel.json の cron は UTC で動く。"0 0 * * *" は JST の 9:00。
 *   vercel.json は JSON なのでコメントを書けない。説明はここに置く。
 *   （実際に vercel.json へ "comment" 項目を足してデプロイが失敗したことがある）
 *
 * 【認証】
 *   CRON_SECRET による共有シークレット。これがないと誰でも送信を起動できる。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { sendMonthlyReports } from '@/modules/mail/monthly-report'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export async function GET(request: NextRequest) {
  const secret = process.env['CRON_SECRET']

  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET が未設定です' }, { status: 500 })
  }

  const authorization = request.headers.get('authorization')
  if (authorization !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  // 日付を指定して手動実行できるようにする（動作確認・再送用）
  const override = request.nextUrl.searchParams.get('date')
  const today = override !== null && /^\d{4}-\d{2}-\d{2}$/.test(override) ? override : todayInJst()

  try {
    const outcomes = await sendMonthlyReports(today)

    return NextResponse.json({
      date: today,
      sent: outcomes.filter((o) => o.status === 'sent').length,
      failed: outcomes.filter((o) => o.status === 'failed').length,
      skipped: outcomes.filter((o) => o.status === 'skipped').length,
      outcomes,
    })
  } catch (cause) {
    console.error('[cron] 月次集計メールの送信に失敗しました', cause)
    return NextResponse.json(
      { error: cause instanceof Error ? cause.message : 'unknown error' },
      { status: 500 },
    )
  }
}
