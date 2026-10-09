/**
 * 実績の未提出リマインド（Cron から毎朝呼ばれる）。
 *
 * 【なぜ前日を見るか】
 *   当日の朝に「今日の実績を出してください」と言っても、まだ働いていない。
 *   前日ぶんが未提出の人にだけ、翌朝に 1 通送る。
 *
 * 【1 人 1 日 1 通まで】
 *   未提出が 3 日たまっていても 3 通は送らない。見るのは前日だけにする。
 *   無料枠は月 200 通しかなく、催促で埋めると本当に必要な通知が落ちる。
 *
 * 【判定はドメイン層と同じものを使う】
 *   画面に出る「未提出」と、通知が飛ぶ「未提出」がずれてはならない。
 *   submissionStatus() を画面と共通で使う。
 *
 * 秘密キーで読む（利用者のセッションが無いため）。
 * organization_id の絞り込みは必ず自分で書くこと。
 */

import 'server-only'

import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/admin'
import { notifyLine } from '@/modules/line/notify'
import {
  parseOrganizationSettings,
  type OrganizationSettingRow,
} from '@/modules/organizations/settings'

import {
  normaliseWeekdays,
  submissionStatus,
  toSubmissionTargets,
  weekdayOf,
  type DayRecord,
  type SubmissionException,
  type SubmissionSetting,
} from './domain/submission'

export interface ReminderOutcome {
  organizationId: string
  organizationName: string
  status: 'sent' | 'skipped'
  /** 未提出だった人数。 */
  notSubmitted: number
  /** 実際に送れた通数（未連携の人には届かないため、人数と一致しないことがある）。 */
  sent: number
  reason?: string
}

const memberRowSchema = z.object({
  id: z.string(),
  display_name: z.string().nullable(),
  invited_email: z.string(),
})

const settingRowSchema = z.object({
  member_id: z.string(),
  is_required: z.boolean(),
  weekdays: z.array(z.string()),
  uses_schedule: z.boolean(),
  note: z.string().nullable(),
})

const dayRowSchema = z.object({ member_id: z.string(), worked: z.boolean() })

const exceptionRowSchema = z.object({
  member_id: z.string(),
  is_required: z.boolean(),
  note: z.string().nullable(),
})

/** 前日（JST）。Cron は UTC で動くので、必ず JST に直してから日付を出す。 */
export function previousDayInJst(now: Date = new Date()): string {
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(yesterday)
}

export async function sendPerformanceReminders(workDate: string): Promise<ReminderOutcome[]> {
  const supabase = createAdminClient()

  const { data: organizations, error } = await supabase
    .from('organizations')
    .select('id, name')
    .eq('is_active', true)

  if (error) throw new Error(`組織の取得に失敗しました: ${error.message}`)

  const outcomes: ReminderOutcome[] = []

  for (const organization of organizations ?? []) {
    const parsed = z.object({ id: z.string(), name: z.string() }).parse(organization)
    outcomes.push(await remindOrganization(parsed.id, parsed.name, workDate))
  }

  return outcomes
}

async function remindOrganization(
  organizationId: string,
  organizationName: string,
  workDate: string,
): Promise<ReminderOutcome> {
  const base = { organizationId, organizationName, notSubmitted: 0, sent: 0 }
  const supabase = createAdminClient()

  const { data: settingRows, error: settingError } = await supabase
    .from('organization_settings')
    .select('key, value')
    .eq('organization_id', organizationId)

  if (settingError) throw new Error(`会社設定の取得に失敗しました: ${settingError.message}`)
  const { settings } = parseOrganizationSettings((settingRows ?? []) as OrganizationSettingRow[])

  // 送らない理由は記録に残す。「来ない」と言われたときに、どれに当たるかを示せる
  if (!settings.performance_enabled) {
    return { ...base, status: 'skipped', reason: '実績管理が無効' }
  }
  if (!settings.line_enabled) {
    return { ...base, status: 'skipped', reason: 'LINE 通知が無効' }
  }
  if (!settings.line_notify_events.includes('performance_reminder')) {
    return { ...base, status: 'skipped', reason: '未提出のリマインドが選ばれていない' }
  }

  const weekday = weekdayOf(workDate)
  if (weekday === null) return { ...base, status: 'skipped', reason: '日付が不正' }

  const [members, submissionSettings, days, exceptions] = await Promise.all([
    loadMembers(organizationId),
    loadSubmissionSettings(organizationId),
    loadDays(organizationId, workDate),
    loadExceptions(organizationId, workDate),
  ])

  const { targets, unset } = toSubmissionTargets(members, submissionSettings)
  const summary = submissionStatus(targets, days, unset, weekday, exceptions)

  if (summary.notSubmitted.length === 0) {
    return { ...base, status: 'skipped', reason: '未提出なし' }
  }

  let sent = 0
  for (const row of summary.notSubmitted) {
    sent += await notifyLine({
      organizationId,
      event: 'performance_reminder',
      memberId: row.memberId,
      context: { count: 1, period: workDate, path: '/performance' },
    })
  }

  return {
    ...base,
    status: 'sent',
    notSubmitted: summary.notSubmitted.length,
    sent,
  }
}

async function loadMembers(
  organizationId: string,
): Promise<{ id: string; displayName: string | null; invitedEmail: string }[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('organization_members')
    .select('id, display_name, invited_email')
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .eq('is_active', true)

  if (error) throw new Error(`メンバーの取得に失敗しました: ${error.message}`)

  return (data ?? []).map((row) => {
    const parsed = memberRowSchema.parse(row)
    return {
      id: parsed.id,
      displayName: parsed.display_name,
      invitedEmail: parsed.invited_email,
    }
  })
}

async function loadSubmissionSettings(organizationId: string): Promise<SubmissionSetting[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('performance_submission_settings')
    .select('member_id, is_required, weekdays, uses_schedule, note')
    .eq('organization_id', organizationId)

  if (error) throw new Error(`提出設定の取得に失敗しました: ${error.message}`)

  return (data ?? []).map((row) => {
    const parsed = settingRowSchema.parse(row)
    return {
      memberId: parsed.member_id,
      isRequired: parsed.is_required,
      weekdays: normaliseWeekdays(parsed.weekdays),
      usesSchedule: parsed.uses_schedule,
      note: parsed.note,
    }
  })
}

async function loadDays(organizationId: string, workDate: string): Promise<DayRecord[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('performance_days')
    .select('member_id, worked')
    .eq('organization_id', organizationId)
    .eq('work_date', workDate)
    .is('deleted_at', null)

  if (error) throw new Error(`稼働日の取得に失敗しました: ${error.message}`)

  return (data ?? []).map((row) => {
    const parsed = dayRowSchema.parse(row)
    return { memberId: parsed.member_id, worked: parsed.worked }
  })
}

async function loadExceptions(
  organizationId: string,
  workDate: string,
): Promise<SubmissionException[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('performance_submission_exceptions')
    .select('member_id, is_required, note')
    .eq('organization_id', organizationId)
    .eq('work_date', workDate)
    .is('deleted_at', null)

  if (error) throw new Error(`提出の例外の取得に失敗しました: ${error.message}`)

  return (data ?? []).map((row) => {
    const parsed = exceptionRowSchema.parse(row)
    return {
      memberId: parsed.member_id,
      isRequired: parsed.is_required,
      note: parsed.note,
    }
  })
}
