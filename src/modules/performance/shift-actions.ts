'use server'

/**
 * シフト表の取り込み（049・ADR 0035）。
 *
 * 表の読み取り（向き・記号・名前の当て方）は画面（ブラウザ）が domain/shift-import.ts で行い、
 * ここに届くのは「人ごとの出勤日」と、覚えておく読み方の指定だけ。
 * 判定（取り込める人か・会社のメンバーか・日付がその月か）は DB の app.import_shift_schedules が行う。
 * 1 人でも不正なら DB は何も書かない。
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'

import { importShiftSchedules, saveShiftImportPreset } from './repository'

const REASONS: Record<string, string> = {
  not_a_member: 'この会社のメンバーではありません。',
  insufficient_role: 'シフト表を取り込む権限がありません。',
  invalid_month: '対象の月が正しくありません。画面を開き直してください。',
  entries_invalid: '取り込む人がいません。名前の当て方を確かめてください。',
  too_many_entries: '一度に取り込めるのは 1000 人までです。',
  duplicate_member: '同じメンバーに 2 つの行が当たっています。どちらかを「取り込まない」にしてください。',
  member_not_found: '取り込めないメンバーが含まれています（停止中・削除済みなど）。画面を開き直してください。',
  date_invalid: '日付を読み取れませんでした。表を貼り直してください。',
  date_out_of_month: '対象の月の外の日付が含まれています。表を貼り直してください。',
}

const payloadSchema = z.object({
  year: z.number().int().min(2000).max(2999),
  month: z.number().int().min(1).max(12),
  entries: z
    .array(
      z.object({
        memberId: z.string().uuid(),
        dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(31),
      }),
    )
    .min(1)
    .max(1000),
  preset: z.object({
    orientation: z.enum(['people_rows', 'people_cols']).nullable(),
    symbols: z.record(z.string().max(60), z.enum(['work', 'off'])),
    names: z.record(z.string().max(80), z.string().max(64)),
  }),
})

export async function importShiftAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.performance_enabled) return failure('実績管理は使えない設定です（会社設定）。')
  requireCapability(context, 'performance.shift')

  const raw = formData.get('payload')
  let json: unknown
  try {
    json = typeof raw === 'string' ? JSON.parse(raw) : null
  } catch {
    json = null
  }
  const parsed = payloadSchema.safeParse(json)
  if (!parsed.success) return failure('取り込む内容を読み取れませんでした。表を貼り直してください。')
  const { year, month, entries, preset } = parsed.data

  const result = await importShiftSchedules({ organizationId: context.organizationId, year, month, entries })
  if (!result.ok) {
    return failure(REASONS[result.reason ?? ''] ?? 'シフト表の取り込みに失敗しました。時間をおいてもう一度お試しください。')
  }

  const members = typeof result['members'] === 'number' ? result['members'] : entries.length
  const days = typeof result['required_days'] === 'number' ? result['required_days'] : 0
  const kept = typeof result['leave_kept'] === 'number' ? result['leave_kept'] : 0

  await recordAudit(context, {
    action: 'performance_schedule.imported',
    targetType: 'organization',
    targetId: context.organizationId,
    after: { year, month, members, required_days: days, leave_kept: kept, member_ids: entries.map((entry) => entry.memberId) },
  })

  // 読み方の指定は、取り込めたあとで覚える（失敗しても取り込みは済んでいるので、知らせるだけ）
  let presetNote = ''
  try {
    const saved = await saveShiftImportPreset({ organizationId: context.organizationId, preset })
    if (!saved.ok) presetNote = '（表の読み方は覚えられませんでした。次回もう一度指定してください）'
  } catch {
    presetNote = '（表の読み方は覚えられませんでした。次回もう一度指定してください）'
  }

  revalidatePath('/performance/schedule')
  revalidatePath('/performance/schedule/import')
  revalidatePath('/performance/summary')
  revalidatePath('/performance/submission-settings')
  revalidatePath('/performance')

  const keptNote = kept > 0 ? `（表では出勤でも、承認した希望休の ${kept} 日は休みのままにしました）` : ''
  return success(`${year}年${month}月の出勤予定を ${members} 人分（出勤 ${days} 日）取り込みました。${keptNote}${presetNote}`)
}
