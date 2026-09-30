/**
 * 予約送信（要件 6-1「予約済 → 指定時刻に自動送信」）。
 *
 * 【誰が呼ぶか】
 *   1. Supabase の pg_cron（5 分ごと）… supabase/deploy/enable-scheduled-sending.sql で設定する。
 *      Vercel の無料プランでは Cron が 1 日 1 回に限られるため、分単位の実行は Supabase 側で行う。
 *   2. Vercel Cron（1 日 1 回）… 上の設定を忘れていても、予約が永久に送られないことは防ぐ。
 *      vercel.json の schedule は UTC。"0 1 * * *" は JST の 10:00 台。
 *      （vercel.json は JSON なのでコメントを書けない。説明はここに置く）
 *
 * 【二重送信しない】
 *   対象の取得は DB の claim_due_invoices が「予約済み → 送信中」の条件付き更新で行う。
 *   pg_cron と Vercel Cron が同時に動いても、同じ請求書を 2 回取ることはない。
 *
 * 【認証】
 *   CRON_SECRET による共有シークレット。これがないと誰でも送信を起動できる。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { deliverInvoice } from '@/modules/invoices/send/delivery'
import { notifyFailure } from '@/modules/mail/alert'
import { claimDueInvoices } from '@/modules/invoices/send/system-repository'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** 1 回の実行で送る上限。60 秒以内に収めるため。残りは次の実行で送る。 */
const MAX_PER_RUN = 10

async function handle(request: NextRequest) {
  const secret = process.env['CRON_SECRET']
  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET が未設定です' }, { status: 500 })
  }

  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  const claimed = await claimDueInvoices(MAX_PER_RUN)
  const outcomes: Array<{ invoiceId: string; ok: boolean; message?: string }> = []

  for (const target of claimed) {
    try {
      const outcome = await deliverInvoice(target.organizationId, target.invoiceId, { system: true })
      outcomes.push(
        outcome.ok
          ? { invoiceId: target.invoiceId, ok: true }
          : { invoiceId: target.invoiceId, ok: false, message: outcome.message },
      )
    } catch (cause) {
      // 1 件の失敗で残りを止めない。失敗した請求書は画面に「送信中」のまま残るので、
      // ログに出して気づけるようにする。
      console.error('[cron] 予約送信に失敗しました', target.invoiceId, cause)
      outcomes.push({
        invoiceId: target.invoiceId,
        ok: false,
        message: cause instanceof Error ? cause.message : 'unknown error',
      })
    }
  }

  // 失敗を運用者へ知らせる。人が見ていない時間に動くため、
  // ログに出すだけでは「送ったつもりで送られていない」状態に気づけない。
  const failures = outcomes.filter((o) => !o.ok)
  if (failures.length > 0) {
    const byOrganization = new Map<string, typeof failures>()
    for (const failure of failures) {
      const target = claimed.find((c) => c.invoiceId === failure.invoiceId)
      if (!target) continue
      const list = byOrganization.get(target.organizationId) ?? []
      list.push(failure)
      byOrganization.set(target.organizationId, list)
    }

    for (const [organizationId, list] of byOrganization) {
      await notifyFailure({
        organizationId,
        title: `予約送信に失敗しました（${list.length} 件）`,
        detail:
          '次の請求書が送信できませんでした。画面では「送信中」のまま残っています。\n' +
          '請求書の画面を開き、原因を直してから再送してください。\n\n' +
          list.map((f) => `・${f.invoiceId}\n　${f.message ?? '原因不明'}`).join('\n'),
      })
    }
  }

  return NextResponse.json({
    claimed: claimed.length,
    sent: outcomes.filter((o) => o.ok).length,
    failed: failures.length,
    outcomes,
  })
}

// Vercel Cron は GET、pg_net（Supabase）は POST で呼ぶ
export const GET = handle
export const POST = handle
