/**
 * 実績の提出状況のお知らせ（Cron から毎時呼ばれ、会社ごとの時刻に送る）。
 *
 * 【夜に 1 回だけまとめる】
 *   登録のたびに管理者へ送ると「人数 × 出勤日数」ぶん通数が増え、
 *   無料枠 200 通をすぐ使い切る。その日の締めの時刻に 1 通だけ、
 *   「対象 10 名 ／ 提出 8 名 ／ 未提出 2 名（名前）」の形で送る。
 *   同じ時刻に、未提出の本人にだけ催促を送る。
 *
 * 【時刻は会社ごとに決める】
 *   夜まで現場にいる会社もあれば、夕方で区切る会社もある。
 *   performance_daily_notice_hour（0〜23・JST）で選ぶ。
 *   Cron は毎時走り、その時刻に当たった会社にだけ送る。
 *
 * 【1 人 1 日 1 通まで】
 *   未提出が 3 日たまっていても 3 通は送らない。見るのは当日だけにする。
 *   催促で枠を埋めると、本当に必要な通知が落ちる。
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
import { countSentEventsForSystem } from '@/modules/line/system-repository'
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
import { jstDayRangeIso } from './domain/notice-day'

export interface ReminderOutcome {
  organizationId: string
  organizationName: string
  status: 'sent' | 'skipped'
  /** 提出対象の人数。 */
  target: number
  /** 提出済みの人数。 */
  submitted: number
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

/** 今日（JST）。Cron は UTC で動くので、必ず JST に直してから日付を出す。 */
export function todayInJst(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(now)
}

/** いまの時（JST、0〜23）。会社ごとの送信時刻と突き合わせる。 */
export function currentHourInJst(now: Date = new Date()): number {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Tokyo',
      hour: '2-digit',
      hour12: false,
    }).format(now),
  )
}

/**
 * その時刻に当たった会社へ、提出状況とリマインドを送る。
 *
 * @param workDate 対象日（JST の日付）
 * @param hour     いまの時（JST）。この時刻を設定している会社だけが対象
 */
export async function sendPerformanceDailyNotices(
  workDate: string,
  hour: number,
  options: { force?: boolean } = {},
): Promise<ReminderOutcome[]> {
  const supabase = createAdminClient()

  const { data: organizations, error } = await supabase
    .from('organizations')
    .select('id, name')
    .eq('is_active', true)

  if (error) throw new Error(`組織の取得に失敗しました: ${error.message}`)

  const outcomes: ReminderOutcome[] = []

  for (const organization of organizations ?? []) {
    const parsed = z.object({ id: z.string(), name: z.string() }).parse(organization)
    outcomes.push(await remindOrganization(parsed.id, parsed.name, workDate, hour, options.force === true))
  }

  return outcomes
}

async function remindOrganization(
  organizationId: string,
  organizationName: string,
  workDate: string,
  hour: number,
  force: boolean,
): Promise<ReminderOutcome> {
  const base = {
    organizationId,
    organizationName,
    target: 0,
    submitted: 0,
    notSubmitted: 0,
    sent: 0,
  }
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
  if (settings.performance_daily_notice_hour !== hour) {
    return { ...base, status: 'skipped', reason: 'この会社の送信時刻ではない' }
  }

  const wantsSummary = settings.line_notify_events.includes('performance_daily_summary')
  const wantsReminder = settings.line_notify_events.includes('performance_reminder')
  if (!wantsSummary && !wantsReminder) {
    return { ...base, status: 'skipped', reason: '実績の通知が選ばれていない' }
  }

  // 1 日 1 回だけ。毎時の呼び出し（Supabase の pg_cron）と 22 時台の呼び出し（Vercel）が重なっても 2 回送らない。
  // 取りこぼしを手で送り直すときは ?force=1 で飛ばせる
  const day = jstDayRangeIso(workDate)
  if (!force && day !== null) {
    const already = await countSentEventsForSystem(
      organizationId,
      ['performance_daily_summary', 'performance_reminder'],
      day,
    )
    if (already > 0) return { ...base, status: 'skipped', reason: 'この日のお知らせは送信済み' }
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

  // その日の提出対象が 1 人もいない（全員休みの日など）なら、何も送らない。
  // 「対象 0 名」の通知が毎晩届いても、読む理由がない。
  if (summary.targetCount === 0) {
    return { ...base, status: 'skipped', reason: 'その日の提出対象が 0 名' }
  }

  const submittedCount = summary.submittedWorked.length + summary.submittedNotWorked.length
  const counts = {
    target: summary.targetCount,
    submitted: submittedCount,
    notSubmitted: summary.notSubmitted.length,
  }

  let sent = 0

  // ① 管理者へ 1 通（全員そろっていても「そろっている」ことを伝える）
  if (wantsSummary) {
    sent += await notifyLine({
      organizationId,
      event: 'performance_daily_summary',
      context: {
        period: workDate,
        total: counts.target,
        submitted: counts.submitted,
        count: counts.notSubmitted,
        names: summary.notSubmitted.map((row) => row.displayName),
        path: '/performance/summary',
      },
    })
  }

  // ② 未提出の本人へ 1 通ずつ
  if (wantsReminder) {
    for (const row of summary.notSubmitted) {
      sent += await notifyLine({
        organizationId,
        event: 'performance_reminder',
        memberId: row.memberId,
        // 押したらその日の登録の画面が開くようにする（一覧を経由しない）（2026-11-01）
        context: { period: workDate, path: `/performance/new?date=${workDate}` },
      })
    }
  }

  return { ...base, ...counts, status: 'sent', sent }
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
