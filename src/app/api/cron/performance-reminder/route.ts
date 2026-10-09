/**
 * 実績の未提出リマインド（Vercel Cron から毎朝呼ばれる）。
 *
 * 【見るのは前日だけ】
 *   当日の朝に「今日の実績を」と言っても、まだ働いていない。
 *   未提出が何日たまっていても、送るのは前日ぶんの 1 通だけにする。
 *   無料枠は月 200 通しかなく、催促で埋めると本当に必要な通知が落ちる。
 *
 * 【実行時刻】
 *   vercel.json の cron は UTC で動く。"0 0 * * *" は JST の 9:00。
 *   vercel.json は JSON なのでコメントを書けない。説明はここに置く。
 *
 * 【認証】
 *   CRON_SECRET による共有シークレット。これがないと誰でも催促を起動できる。
 *
 * 【手動で試せるようにする】
 *   ?date=2026-10-09 を付けると、その日を対象にして動かせる。
 *   運用開始の確認と、取りこぼしの再送に使う。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { previousDayInJst, sendPerformanceReminders } from '@/modules/performance/reminder'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  const secret = process.env['CRON_SECRET']

  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET が未設定です' }, { status: 500 })
  }

  const authorization = request.headers.get('authorization')
  if (authorization !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  const override = request.nextUrl.searchParams.get('date')
  const workDate =
    override !== null && /^\d{4}-\d{2}-\d{2}$/.test(override) ? override : previousDayInJst()

  try {
    const outcomes = await sendPerformanceReminders(workDate)

    return NextResponse.json({
      workDate,
      sent: outcomes.reduce((total, outcome) => total + outcome.sent, 0),
      notSubmitted: outcomes.reduce((total, outcome) => total + outcome.notSubmitted, 0),
      outcomes,
    })
  } catch (cause) {
    console.error('[cron] 実績の未提出リマインドに失敗しました', cause)
    return NextResponse.json(
      { error: cause instanceof Error ? cause.message : 'unknown error' },
      { status: 500 },
    )
  }
}
