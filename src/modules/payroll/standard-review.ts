/**
 * 1 人ぶんの標準報酬月額の見直し（定時決定・随時改定）を、明細から読んで判定する。2026-10-26。
 * 判定そのものは domain/standard-review.ts（純粋関数）。画面と「履歴に入れる」操作が同じものを使う。
 */

import 'server-only'

import { listSalaryRemuneration } from '@/modules/payslips/repository'
import { todayInJst, yearMonthOfDate } from '@/modules/shared/domain/month'

import type { PayrollProfile } from './domain/calculate'
import { regularYearOf, reviewStandard } from './domain/standard-review'

export async function loadStandardReview(organizationId: string, memberId: string, profile: PayrollProfile) {
  const today = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  // 前の年の 3 月から読む（定時決定の 4〜6 月と、その前後の随時改定を見るため。前月と比べるので 3 月から）
  const from = `${regularYearOf(today) - 1}-03-01`
  const slips = await listSalaryRemuneration(organizationId, memberId, from)
  return reviewStandard({
    slips,
    history: profile.standardHistory,
    standardMonthly: profile.standardMonthly,
    socialAcquiredOn: profile.socialAcquiredOn,
    socialLostOn: profile.socialLostOn,
    today,
  })
}

export type StandardReviewResult = Awaited<ReturnType<typeof loadStandardReview>>
