/**
 * 実績の提出状況のお知らせ（Supabase の pg_cron から毎時、Vercel Cron から 22 時台に呼ばれる）。
 *
 * 【毎時は Supabase から呼ぶ（2026-10-25）】
 *   会社ごとに選んだ時刻（既定 22 時）に送るため、Supabase の pg_cron が毎時 5 分にここを呼ぶ
 *   （supabase/deploy/enable-scheduled-sending.sql・enable-hourly-notices.sql）。
 *   Vercel の 22 時台の実行は予備として残す。重なっても、同じ日に 2 回は送らない（reminder.ts が送信記録を見る）。
 *
 * 以下は Vercel 側の事情（予備の実行が 1 日 1 回である理由）。
 *
 * 【1 日 1 回（UTC 13 時台 = JST 22 時台）走らせる】
 *   送る時刻は会社ごとに選べる（performance_daily_notice_hour、0〜23・JST）。
 *   本来は毎時走らせて、その時刻に当たった会社にだけ送る作り。
 *   ただし Vercel の無料プラン（Hobby）は Cron を 1 日 1 回しか許さず、
 *   毎時の式（"0 * * * *"）を書くとデプロイそのものが失敗する（2026-10-09 に実際に起きた）。
 *   そのため vercel.json は "0 13 * * *"（JST 22 時。設定の既定値と同じ）にしている。
 *   Hobby では実際の起動が 13:00〜13:59 UTC のどこかになるが、JST に直せばどれも 22 時台。
 *
 *   Hobby のままだと 22 時以外を選んだ会社には送られない（設定画面に注意書きを出している）。
 *   Pro に上げた場合は、vercel.json を "0 * * * *" に戻せば会社ごとの時刻で送れる
 *   （scripts/check-vercel-json.ts の ALLOW_SUBDAILY_CRON も合わせて変える）。
 *
 * 【送るもの】
 *   ① 管理者・指名された人へ … その日の提出状況を 1 通
 *      （対象 10 名 ／ 提出 8 名 ／ 未提出 2 名（名前））
 *   ② 未提出の本人へ … 催促を 1 通ずつ
 *   どちらを送るかは会社設定の「通知する出来事」で選ぶ。
 *
 * 【時刻は UTC ではなく JST で判定する】
 *   Cron は UTC で動く。"0 13 * * *" は UTC 13 時 = JST 22 時。
 *   どの時に当たるかは、このコードが JST に直してから決める。
 *   vercel.json は JSON なのでコメントを書けない。説明はここに置く。
 *
 * 【認証】
 *   CRON_SECRET による共有シークレット。これがないと誰でも起動できる。
 *
 * 【手動で試せるようにする】
 *   ?date=2026-10-09&hour=22 を付けると、その日・その時刻として動かせる。
 *   運用開始の確認と、取りこぼしの再送に使う。その日にもう送っていると送らないので、
 *   どうしても送り直すときだけ &force=1 を付ける。
 */

import { NextResponse, type NextRequest } from 'next/server'

import {
  currentHourInJst,
  sendPerformanceDailyNotices,
  todayInJst,
} from '@/modules/performance/reminder'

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

  const dateParam = request.nextUrl.searchParams.get('date')
  const hourParam = request.nextUrl.searchParams.get('hour')

  const workDate =
    dateParam !== null && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : todayInJst()
  const hour =
    hourParam !== null && /^([01]?\d|2[0-3])$/.test(hourParam)
      ? Number(hourParam)
      : currentHourInJst()

  try {
    const force = request.nextUrl.searchParams.get('force') === '1'
    const outcomes = await sendPerformanceDailyNotices(workDate, hour, { force })

    return NextResponse.json({
      workDate,
      hour,
      sent: outcomes.reduce((total, outcome) => total + outcome.sent, 0),
      notSubmitted: outcomes.reduce((total, outcome) => total + outcome.notSubmitted, 0),
      outcomes,
    })
  } catch (cause) {
    console.error('[cron] 実績の提出状況のお知らせに失敗しました', cause)
    return NextResponse.json(
      { error: cause instanceof Error ? cause.message : 'unknown error' },
      { status: 500 },
    )
  }
}
