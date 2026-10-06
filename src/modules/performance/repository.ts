import 'server-only'

/**
 * 実績の読み書き。
 *
 * 【書き込みは DB 関数を使う】
 *   稼働日と明細は 1 回の操作で整合していなければならない。
 *   アプリから 2 回に分けて書くと、明細だけが残る・稼働日だけが残るといった
 *   中途半端な状態が作れてしまう。請求書（app.save_invoice）と同じ扱いにする。
 *
 * 【読み取りは RLS に任せる】
 *   member は自分の分だけ、viewer / admin / owner は全件が見える。
 *   クエリにも organization_id を明示するが、実際の遮断は RLS が行う。
 */

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import {
  normaliseWeekdays,
  type SubmissionException,
  type SubmissionTarget,
  type UnsetMember,
  type Weekday,
} from './domain/submission'
import type { CarrierItemUsage, PerformanceCounts } from './domain/performance'
import type { MonthlyTotals } from './domain/productivity'

// =============================================================================
// マスタ
// =============================================================================

const carrierRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  sort_order: z.number(),
  is_active: z.boolean(),
  uses_mnp: z.boolean(),
  uses_new: z.boolean(),
  uses_up: z.boolean(),
  uses_card: z.boolean(),
  uses_denki: z.boolean(),
  uses_hikari: z.boolean(),
})

export interface Carrier {
  id: string
  code: string
  name: string
  sortOrder: number
  isActive: boolean
  usage: CarrierItemUsage
}

const CARRIER_SELECT =
  'id, code, name, sort_order, is_active, uses_mnp, uses_new, uses_up, uses_card, uses_denki, uses_hikari'

function toCarrier(row: z.infer<typeof carrierRowSchema>): Carrier {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    sortOrder: row.sort_order,
    isActive: row.is_active,
    usage: {
      mnp: row.uses_mnp,
      new: row.uses_new,
      up: row.uses_up,
      card: row.uses_card,
      denki: row.uses_denki,
      hikari: row.uses_hikari,
    },
  }
}

/** キャリアの一覧。activeOnly にすると入力画面用に有効なものだけを返す。 */
export async function listCarriers(
  organizationId: string,
  options: { activeOnly?: boolean } = {},
): Promise<Carrier[]> {
  const supabase = await createClient()

  let query = supabase
    .from('performance_carriers')
    .select(CARRIER_SELECT)
    .eq('organization_id', organizationId)

  if (options.activeOnly === true) query = query.eq('is_active', true)

  const { data, error } = await query
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })

  if (error) throw new Error(`キャリアの取得に失敗しました: ${error.message}`)

  return z.array(carrierRowSchema).parse(data ?? []).map(toCarrier)
}

const siteRowSchema = z.object({
  id: z.string(),
  carrier_id: z.string(),
  name: z.string(),
  is_active: z.boolean(),
})

export interface Site {
  id: string
  carrierId: string
  name: string
  isActive: boolean
}

const SITE_SELECT = 'id, carrier_id, name, is_active'

/** 現場の一覧。論理削除したものは返さない。 */
export async function listSites(
  organizationId: string,
  options: { activeOnly?: boolean } = {},
): Promise<Site[]> {
  const supabase = await createClient()

  let query = supabase
    .from('performance_sites')
    .select(SITE_SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)

  if (options.activeOnly === true) query = query.eq('is_active', true)

  const { data, error } = await query
    .order('name', { ascending: true })
    .order('created_at', { ascending: true })

  if (error) throw new Error(`現場の取得に失敗しました: ${error.message}`)

  return z.array(siteRowSchema).parse(data ?? []).map((row) => ({
    id: row.id,
    carrierId: row.carrier_id,
    name: row.name,
    isActive: row.is_active,
  }))
}

const clientRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  last_used_at: z.string().nullable(),
})

export interface Client {
  id: string
  name: string
}

/**
 * クライアントの選択肢。既存の取引先マスタ（partners）をそのまま使う。
 *
 * 【独自マスタを作らない理由】
 *   将来「実績 → 請求 → 入金 → 未入金」を突き合わせるとき、
 *   請求先と実績のクライアントが別管理だと照合できない。
 *
 * 【最近使った順にする】
 *   毎日同じクライアントの現場に行く人のタップ数を減らす。
 *   請求書の取引先選択と同じ考え方（partners.last_used_at）。
 */
export async function listClients(organizationId: string): Promise<Client[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('partners')
    .select('id, name, last_used_at')
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .order('last_used_at', { ascending: false, nullsFirst: false })
    .order('name', { ascending: true })

  if (error) throw new Error(`クライアントの取得に失敗しました: ${error.message}`)

  return z.array(clientRowSchema).parse(data ?? []).map((row) => ({ id: row.id, name: row.name }))
}

// =============================================================================
// 稼働日と明細
// =============================================================================

const entryRowSchema = z.object({
  id: z.string(),
  carrier_id: z.string(),
  site_id: z.string(),
  client_id: z.string(),
  mnp_count: z.number(),
  new_count: z.number(),
  up_count: z.number(),
  card_count: z.number(),
  denki_count: z.number(),
  hikari_count: z.number(),
})

const dayRowSchema = z.object({
  id: z.string(),
  member_id: z.string(),
  work_date: z.string(),
  worked: z.boolean(),
  note: z.string().nullable(),
  created_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  performance_entries: z.array(entryRowSchema).default([]),
})

export interface PerformanceEntry {
  id: string
  carrierId: string
  siteId: string
  clientId: string
  counts: PerformanceCounts
}

export interface PerformanceDay {
  id: string
  memberId: string
  workDate: string
  worked: boolean
  note: string | null
  /** 本人以外が入れた場合に誰が入れたかを示す。 */
  createdBy: string | null
  createdAt: string
  updatedAt: string
  entries: PerformanceEntry[]
}

const DAY_SELECT = `
  id, member_id, work_date, worked, note, created_by, created_at, updated_at,
  performance_entries (
    id, carrier_id, site_id, client_id,
    mnp_count, new_count, up_count, card_count, denki_count, hikari_count
  )
`

function toDay(row: z.infer<typeof dayRowSchema>): PerformanceDay {
  return {
    id: row.id,
    memberId: row.member_id,
    workDate: row.work_date,
    worked: row.worked,
    note: row.note,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    entries: row.performance_entries.map((entry) => ({
      id: entry.id,
      carrierId: entry.carrier_id,
      siteId: entry.site_id,
      clientId: entry.client_id,
      counts: {
        mnp: entry.mnp_count,
        new: entry.new_count,
        up: entry.up_count,
        card: entry.card_count,
        denki: entry.denki_count,
        hikari: entry.hikari_count,
      },
    })),
  }
}

export interface ListDaysFilter {
  memberId?: string
  /** 'YYYY-MM-DD' 以降（含む）。 */
  from?: string
  /** 'YYYY-MM-DD' 以前（含む）。 */
  to?: string
  limit?: number
}

/** 稼働日と明細の一覧。新しい日が先。 */
export async function listDays(
  organizationId: string,
  filter: ListDaysFilter = {},
): Promise<PerformanceDay[]> {
  const supabase = await createClient()

  let query = supabase
    .from('performance_days')
    .select(DAY_SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)

  if (filter.memberId !== undefined) query = query.eq('member_id', filter.memberId)
  if (filter.from !== undefined) query = query.gte('work_date', filter.from)
  if (filter.to !== undefined) query = query.lte('work_date', filter.to)

  const { data, error } = await query
    .order('work_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(filter.limit ?? 200)

  if (error) throw new Error(`実績の取得に失敗しました: ${error.message}`)

  return z.array(dayRowSchema).parse(data ?? []).map(toDay)
}

/** 1 件の稼働日。見えない行（他人の分など）は null。 */
export async function getDay(
  organizationId: string,
  dayId: string,
): Promise<PerformanceDay | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_days')
    .select(DAY_SELECT)
    .eq('organization_id', organizationId)
    .eq('id', dayId)
    .is('deleted_at', null)
    .maybeSingle()

  if (error) throw new Error(`実績の取得に失敗しました: ${error.message}`)
  if (data === null) return null

  return toDay(dayRowSchema.parse(data))
}

/** その日に登録がある人（提出状況の突合に使う）。 */
export async function listDayRecords(
  organizationId: string,
  workDate: string,
): Promise<Array<{ memberId: string; worked: boolean }>> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_days')
    .select('member_id, worked')
    .eq('organization_id', organizationId)
    .eq('work_date', workDate)
    .is('deleted_at', null)

  if (error) throw new Error(`提出状況の取得に失敗しました: ${error.message}`)

  return z
    .array(z.object({ member_id: z.string(), worked: z.boolean() }))
    .parse(data ?? [])
    .map((row) => ({ memberId: row.member_id, worked: row.worked }))
}

/** 同じ人・同じ日の既存の記録（二重登録の案内に使う）。 */
export async function findDayByMemberAndDate(
  organizationId: string,
  memberId: string,
  workDate: string,
): Promise<{ id: string } | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_days')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .eq('work_date', workDate)
    .is('deleted_at', null)
    .maybeSingle()

  if (error) throw new Error(`実績の確認に失敗しました: ${error.message}`)
  if (data === null) return null

  return z.object({ id: z.string() }).parse(data)
}

// =============================================================================
// 月次集計（ビュー）
// =============================================================================

const monthlyRowSchema = z.object({
  member_id: z.string().nullable(),
  year: z.number().nullable(),
  month: z.number().nullable(),
  worked_days: z.number().nullable(),
  submitted_days: z.number().nullable(),
  mnp_total: z.number().nullable(),
  new_total: z.number().nullable(),
  up_total: z.number().nullable(),
  card_total: z.number().nullable(),
  denki_total: z.number().nullable(),
  hikari_total: z.number().nullable(),
  entry_count: z.number().nullable(),
})

export interface MonthlyByMember extends MonthlyTotals {
  memberId: string
}

/** キャリア × 現場 × クライアントの月次集計の 1 行。 */
export interface MonthlyBreakdown {
  year: number
  month: number
  carrierId: string
  siteId: string
  clientId: string
  counts: PerformanceCounts
  entryCount: number
  /**
   * その組み合わせで稼働した「人 × 日」の数。
   *
   * キャリアをまたいで足すと重複する（1 日に 2 キャリアで稼働した人が 2 回数えられる）。
   * 合計の分母には使わないこと。
   */
  memberDays: number
}

const breakdownRowSchema = z.object({
  year: z.number().nullable(),
  month: z.number().nullable(),
  carrier_id: z.string().nullable(),
  site_id: z.string().nullable(),
  client_id: z.string().nullable(),
  mnp_total: z.number().nullable(),
  new_total: z.number().nullable(),
  up_total: z.number().nullable(),
  card_total: z.number().nullable(),
  denki_total: z.number().nullable(),
  hikari_total: z.number().nullable(),
  entry_count: z.number().nullable(),
  member_days: z.number().nullable(),
})

/**
 * キャリア・クライアント・現場ごとの月次集計。
 *
 * 【1 本のビューを足し上げて使う】
 *   粒度が「月 × キャリア × 現場 × クライアント」なので、
 *   キャリア別・クライアント別・現場別のどれもこの結果から作れる。
 *   画面ごとに問い合わせを分けると、同じ数字の定義が散らばる。
 *
 * @param months 取りたい年月（複数指定で推移が作れる）
 */
export async function listMonthlyBreakdown(
  organizationId: string,
  months: ReadonlyArray<{ year: number; month: number }>,
): Promise<MonthlyBreakdown[]> {
  if (months.length === 0) return []

  const supabase = await createClient()

  // 年をまたぐ指定もありうるため、(year, month) の組をそのまま or 条件にする
  const filter = months
    .map((item) => `and(year.eq.${item.year},month.eq.${item.month})`)
    .join(',')

  const { data, error } = await supabase
    .from('v_performance_monthly_breakdown')
    .select(
      'year, month, carrier_id, site_id, client_id, mnp_total, new_total, up_total, card_total, denki_total, hikari_total, entry_count, member_days',
    )
    .eq('organization_id', organizationId)
    .or(filter)

  if (error) throw new Error(`キャリア別集計の取得に失敗しました: ${error.message}`)

  return z
    .array(breakdownRowSchema)
    .parse(data ?? [])
    .flatMap((row) => {
      // ビューの列はすべて null になりうる型で生成されるため、ここで落とす
      if (row.carrier_id === null || row.site_id === null || row.client_id === null) return []
      if (row.year === null || row.month === null) return []

      return [
        {
          year: row.year,
          month: row.month,
          carrierId: row.carrier_id,
          siteId: row.site_id,
          clientId: row.client_id,
          counts: {
            mnp: row.mnp_total ?? 0,
            new: row.new_total ?? 0,
            up: row.up_total ?? 0,
            card: row.card_total ?? 0,
            denki: row.denki_total ?? 0,
            hikari: row.hikari_total ?? 0,
          },
          entryCount: row.entry_count ?? 0,
          memberDays: row.member_days ?? 0,
        },
      ]
    })
}

const MONTHLY_SELECT =
  'member_id, year, month, worked_days, submitted_days, mnp_total, new_total, up_total, card_total, denki_total, hikari_total, entry_count'

/**
 * 社員別の月次集計。
 *
 * 【ビューは整数しか返さない】
 *   生産性（割り算）は domain/productivity.ts が計算する。
 *   ここで割ると丸めが画面と CSV で食い違う。
 */
export async function listMonthlyByMember(
  organizationId: string,
  target: { year: number; month: number },
  options: { memberId?: string } = {},
): Promise<MonthlyByMember[]> {
  const supabase = await createClient()

  let query = supabase
    .from('v_performance_monthly_by_member')
    .select(MONTHLY_SELECT)
    .eq('organization_id', organizationId)
    .eq('year', target.year)
    .eq('month', target.month)

  if (options.memberId !== undefined) query = query.eq('member_id', options.memberId)

  const { data, error } = await query

  if (error) throw new Error(`月次集計の取得に失敗しました: ${error.message}`)

  return z
    .array(monthlyRowSchema)
    .parse(data ?? [])
    .flatMap((row) => {
      // ビューの列はすべて null になりうる型で生成されるため、ここで落とす
      if (row.member_id === null) return []
      return [
        {
          memberId: row.member_id,
          workedDays: row.worked_days ?? 0,
          submittedDays: row.submitted_days ?? 0,
          entryCount: row.entry_count ?? 0,
          counts: {
            mnp: row.mnp_total ?? 0,
            new: row.new_total ?? 0,
            up: row.up_total ?? 0,
            card: row.card_total ?? 0,
            denki: row.denki_total ?? 0,
            hikari: row.hikari_total ?? 0,
          },
        },
      ]
    })
}

/**
 * 期間を日付で区切った集計。
 *
 * 月途中の前月比では「前月の同じ日数まで」を比べる必要があり、
 * 月単位のビューでは足りないため、稼働日と明細から直接集計する。
 */
export async function sumRange(
  organizationId: string,
  range: { from: string; to: string },
  options: { memberId?: string } = {},
): Promise<MonthlyTotals> {
  const days = await listDays(organizationId, {
    from: range.from,
    to: range.to,
    limit: 2000,
    ...(options.memberId !== undefined ? { memberId: options.memberId } : {}),
  })

  let workedDays = 0
  let submittedDays = 0
  let entryCount = 0
  const counts: PerformanceCounts = { mnp: 0, new: 0, up: 0, card: 0, denki: 0, hikari: 0 }

  for (const day of days) {
    submittedDays += 1
    if (day.worked) workedDays += 1
    for (const entry of day.entries) {
      entryCount += 1
      counts.mnp += entry.counts.mnp
      counts.new += entry.counts.new
      counts.up += entry.counts.up
      counts.card += entry.counts.card
      counts.denki += entry.counts.denki
      counts.hikari += entry.counts.hikari
    }
  }

  return { workedDays, submittedDays, counts, entryCount }
}

// =============================================================================
// 提出設定
// =============================================================================

const settingRowSchema = z.object({
  member_id: z.string(),
  is_required: z.boolean(),
  weekdays: z.array(z.string()),
  note: z.string().nullable(),
})

export interface SubmissionSetting {
  memberId: string
  isRequired: boolean
  weekdays: Weekday[]
  note: string | null
}

export async function listSubmissionSettings(
  organizationId: string,
): Promise<SubmissionSetting[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_submission_settings')
    .select('member_id, is_required, weekdays, note')
    .eq('organization_id', organizationId)

  if (error) throw new Error(`提出設定の取得に失敗しました: ${error.message}`)

  return z.array(settingRowSchema).parse(data ?? []).map((row) => ({
    memberId: row.member_id,
    isRequired: row.is_required,
    weekdays: normaliseWeekdays(row.weekdays),
    note: row.note,
  }))
}

/**
 * 提出対象と、設定が無いメンバーを分けて返す。
 *
 * 【設定が無い人を別枠にする理由】
 *   設定が無い人を提出対象にすると、経理担当や閲覧専用の人まで
 *   毎日「未提出」として並ぶ。逆に黙って対象外にすると、
 *   新しく入った人の実績が抜けたまま誰も気づかない。
 *   対象外として扱いつつ画面に出して、管理者に判断を促す。
 */
export async function listSubmissionTargets(
  organizationId: string,
  members: ReadonlyArray<{ id: string; displayName: string | null; invitedEmail: string }>,
): Promise<{ targets: SubmissionTarget[]; unset: UnsetMember[] }> {
  const settings = await listSubmissionSettings(organizationId)
  const byMember = new Map(settings.map((setting) => [setting.memberId, setting]))

  const targets: SubmissionTarget[] = []
  const unset: UnsetMember[] = []

  for (const member of members) {
    const displayName = member.displayName ?? member.invitedEmail
    const setting = byMember.get(member.id)

    if (setting === undefined) {
      unset.push({ memberId: member.id, displayName })
      continue
    }

    targets.push({
      memberId: member.id,
      displayName,
      isRequired: setting.isRequired,
      weekdays: setting.weekdays,
      note: setting.note,
    })
  }

  return { targets, unset }
}

const exceptionRowSchema = z.object({
  member_id: z.string(),
  work_date: z.string(),
  is_required: z.boolean(),
  note: z.string().nullable(),
})

/** その日の例外（管理者が「この人のこの日」を直接決めた分）。 */
export async function listSubmissionExceptions(
  organizationId: string,
  workDate: string,
): Promise<SubmissionException[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_submission_exceptions')
    .select('member_id, work_date, is_required, note')
    .eq('organization_id', organizationId)
    .eq('work_date', workDate)
    .is('deleted_at', null)

  if (error) throw new Error(`提出の例外の取得に失敗しました: ${error.message}`)

  return z.array(exceptionRowSchema).parse(data ?? []).map((row) => ({
    memberId: row.member_id,
    isRequired: row.is_required,
    note: row.note,
  }))
}

export interface DatedSubmissionException extends SubmissionException {
  workDate: string
}

/**
 * 期間内の例外を日付つきで返す（提出設定の画面の一覧に使う）。
 * 新しい日付が上に来る。
 */
export async function listSubmissionExceptionRange(
  organizationId: string,
  range: { from: string; to: string },
): Promise<DatedSubmissionException[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_submission_exceptions')
    .select('member_id, work_date, is_required, note')
    .eq('organization_id', organizationId)
    .gte('work_date', range.from)
    .lte('work_date', range.to)
    .is('deleted_at', null)
    .order('work_date', { ascending: false })

  if (error) throw new Error(`提出の例外の取得に失敗しました: ${error.message}`)

  return z.array(exceptionRowSchema).parse(data ?? []).map((row) => ({
    memberId: row.member_id,
    workDate: row.work_date,
    isRequired: row.is_required,
    note: row.note,
  }))
}

// =============================================================================
// 書き込み（DB 関数経由）
// =============================================================================

const rpcResultSchema = z.object({ ok: z.boolean(), reason: z.string().optional() }).passthrough()

export type PerformanceRpcResult = z.infer<typeof rpcResultSchema>

export interface SaveDayInput {
  dayId: string | null
  memberId: string
  workDate: string
  worked: boolean
  note: string | null
  entries: Array<Record<string, string | number>>
}

export async function savePerformanceDay(input: SaveDayInput): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('save_performance_day', {
    target_day_id: input.dayId,
    target_member_id: input.memberId,
    target_work_date: input.workDate,
    target_worked: input.worked,
    target_note: input.note,
    target_entries: input.entries,
  })

  if (error) throw new Error(`実績の保存に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('実績の保存の結果を解釈できませんでした')
  return parsed.data
}

export async function deletePerformanceDay(dayId: string): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('delete_performance_day', { target_day_id: dayId })
  if (error) throw new Error(`実績の削除に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('実績の削除の結果を解釈できませんでした')
  return parsed.data
}

export async function setSubmissionSetting(input: {
  memberId: string
  isRequired: boolean
  weekdays: readonly Weekday[]
  note: string | null
}): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('set_submission_setting', {
    target_member_id: input.memberId,
    target_is_required: input.isRequired,
    target_weekdays: [...input.weekdays],
    target_note: input.note,
  })

  if (error) throw new Error(`提出設定の保存に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('提出設定の保存の結果を解釈できませんでした')
  return parsed.data
}

/**
 * 提出対象を日単位で上書きする。
 * clear = true なら例外を取り消し、曜日の設定に戻す。
 */
export async function setSubmissionException(input: {
  memberId: string
  workDate: string
  isRequired: boolean
  note: string | null
  clear?: boolean
}): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('set_submission_exception', {
    target_member_id: input.memberId,
    target_work_date: input.workDate,
    target_is_required: input.isRequired,
    target_note: input.note,
    target_clear: input.clear ?? false,
  })

  if (error) throw new Error(`提出の例外の保存に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('提出の例外の保存の結果を解釈できませんでした')
  return parsed.data
}

// =============================================================================
// マスタの書き込み（通常のテーブル操作。RLS が admin 以上に限る）
// =============================================================================

export async function insertCarrier(
  organizationId: string,
  actorUserId: string,
  values: {
    code: string
    name: string
    sortOrder: number
    usage: CarrierItemUsage
  },
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_carriers')
    .insert({
      organization_id: organizationId,
      code: values.code,
      name: values.name,
      sort_order: values.sortOrder,
      uses_mnp: values.usage.mnp,
      uses_new: values.usage.new,
      uses_up: values.usage.up,
      uses_card: values.usage.card,
      uses_denki: values.usage.denki,
      uses_hikari: values.usage.hikari,
      created_by: actorUserId,
      updated_by: actorUserId,
    })
    .select('id')
    .single()

  if (error) throw new Error(`キャリアの追加に失敗しました: ${error.message}`)

  return z.object({ id: z.string() }).parse(data).id
}

export async function updateCarrier(
  organizationId: string,
  carrierId: string,
  actorUserId: string,
  values: {
    name: string
    sortOrder: number
    isActive: boolean
    usage: CarrierItemUsage
  },
): Promise<void> {
  const supabase = await createClient()

  // code は変更しない（CSV の列や過去の集計と突き合わせる識別子のため）
  const { error } = await supabase
    .from('performance_carriers')
    .update({
      name: values.name,
      sort_order: values.sortOrder,
      is_active: values.isActive,
      uses_mnp: values.usage.mnp,
      uses_new: values.usage.new,
      uses_up: values.usage.up,
      uses_card: values.usage.card,
      uses_denki: values.usage.denki,
      uses_hikari: values.usage.hikari,
      updated_by: actorUserId,
    })
    .eq('id', carrierId)
    .eq('organization_id', organizationId)

  if (error) throw new Error(`キャリアの更新に失敗しました: ${error.message}`)
}

export async function insertSite(
  organizationId: string,
  actorUserId: string,
  values: { carrierId: string; name: string },
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_sites')
    .insert({
      organization_id: organizationId,
      carrier_id: values.carrierId,
      name: values.name,
      created_by: actorUserId,
      updated_by: actorUserId,
    })
    .select('id')
    .single()

  if (error) throw new Error(`現場の追加に失敗しました: ${error.message}`)

  return z.object({ id: z.string() }).parse(data).id
}

export async function updateSite(
  organizationId: string,
  siteId: string,
  actorUserId: string,
  values: { name: string; isActive: boolean },
): Promise<void> {
  const supabase = await createClient()

  // carrier_id は変更しない。
  // 変えると過去の実績の明細（複合外部キーで現場とキャリアが紐付いている）と
  // 矛盾するため、別のキャリアの現場は新しく作る。
  const { error } = await supabase
    .from('performance_sites')
    .update({
      name: values.name,
      is_active: values.isActive,
      updated_by: actorUserId,
    })
    .eq('id', siteId)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)

  if (error) throw new Error(`現場の更新に失敗しました: ${error.message}`)
}
