'use server'

/**
 * 店舗の実績（店舗の日報）を入れる・上書きする（052・ADR 0039）。
 * まだ入っていない日は、実績を登録できる人なら誰でも。入力済みの日の上書きと過去の日は
 * 「店舗の実績を直す」の人だけ（053・ADR 0041）。上書きした前の数字は DB が監査ログに残す。
 */

import { revalidatePath } from 'next/cache'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { text } from '@/modules/shared/form-data'

import { PERFORMANCE_ITEMS } from './domain/performance'
import { BOOTH_ITEMS, STORE_NOTE_MAX, parseStoreCounts } from './domain/store-report'
import { saveSiteReport } from './repository'

const REASONS: Record<string, string> = {
  site_not_found: '店舗が見つかりません。画面を開き直してください。',
  disabled: '店舗の実績は使わない設定です（会社設定 →「実績」）。',
  insufficient_role: '店舗の実績を入れる権限がありません。',
  already_entered: 'この日のこの店舗は、すでに入力されています。直すときは「店舗の実績を直す」権限のある人に頼んでください。',
  booth_over_total: 'うちブースは全体以下で入れてください。',
  date_required: '日付を選んでください。',
  future_date: '未来の日の実績は入れられません。',
  window_closed: 'この日の店舗の実績は、もう入れられません（直近の日だけ入れられます。過去の日は「店舗の実績を直す」権限のある人に頼んでください）。',
  counts_invalid: '件数を読み取れませんでした。数字で入れてください。',
  count_out_of_range: '件数は 0〜99999 で入れてください。',
  item_not_used: 'この店舗では使わない項目に件数が入っています。',
  note_too_long: `メモは ${STORE_NOTE_MAX} 文字までにしてください。`,
}

export async function saveSiteReportAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.performance_enabled || !context.settings.performance_store_reports_enabled) {
    return failure(REASONS['disabled']!)
  }
  if (!can(context.access, 'performance.create') && !can(context.access, 'performance.store_edit')) {
    return failure(REASONS['insufficient_role']!)
  }

  const siteId = text(formData, 'site_id')
  const workDate = text(formData, 'work_date')
  if (siteId === null) return failure('店舗を選んでください。')
  if (workDate === null || !/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return failure(REASONS['date_required']!)

  const parsed = parseStoreCounts(
    Object.fromEntries([
      ...PERFORMANCE_ITEMS.map((item) => [item, text(formData, `count_${item}`)]),
      ...BOOTH_ITEMS.map((item) => [`${item}_booth`, text(formData, `count_${item}_booth`)]),
    ]),
    PERFORMANCE_ITEMS,
  )
  if (!parsed.ok) return failure(parsed.message, { [`count_${parsed.item}`]: parsed.message })

  const note = text(formData, 'note')
  if (note !== null && note.length > STORE_NOTE_MAX) {
    return failure(REASONS['note_too_long']!, { note: `${STORE_NOTE_MAX} 文字まで` })
  }

  const result = await saveSiteReport({ siteId, workDate, counts: parsed.counts, booth: parsed.booth, note })
  if (!result.ok) return failure(REASONS[result.reason ?? ''] ?? '店舗の実績を保存できませんでした。')

  revalidatePath('/performance/store-report')
  revalidatePath('/performance/summary')
  revalidatePath('/performance/stores')
  return success(
    result['overwritten'] === true
      ? '店舗の実績を上書きしました（前の数字は記録に残っています）。'
      : '店舗の実績を保存しました。',
  )
}
