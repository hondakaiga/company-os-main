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
  toSubmissionTargets,
  type SubmissionException,
  type SubmissionTarget,
  type UnsetMember,
  type Weekday,
} from './domain/submission'
import { toBusiness, type PerformanceBusiness } from './domain/business'
import { ZERO_COUNTS, type CarrierItemUsage, type PerformanceCounts } from './domain/performance'
import type { MonthlyTotals } from './domain/productivity'
import type { BoothCounts } from './domain/store-report'

// =============================================================================
// 事業（032）
// =============================================================================

const businessRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  level1_label: z.string(),
  level2_label: z.string().nullable(),
  level3_label: z.string(),
  item_labels: z.unknown(),
  items_visible: z.array(z.string()),
  productivity_items: z.array(z.string()),
  focus_item: z.string().nullable(),
  case_items: z.array(z.string()),
  sort_order: z.number(),
})

const BUSINESS_SELECT =
  'id, name, level1_label, level2_label, level3_label, item_labels, items_visible, productivity_items, focus_item, case_items, sort_order'

/** 事業の一覧（削除したものは返さない。並び順・作った順）。 */
export async function listBusinesses(organizationId: string): Promise<PerformanceBusiness[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('performance_businesses')
    .select(BUSINESS_SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) throw new Error(`事業の取得に失敗しました: ${error.message}`)
  return z.array(businessRowSchema).parse(data ?? []).map(toBusiness)
}

export interface BusinessValues {
  name: string
  level1Label: string
  level2Label: string | null
  level3Label: string
  itemLabels: Record<string, string>
  itemsVisible: string[]
  productivityItems: string[]
  focusItem: string | null
  caseItems: string[]
  sortOrder: number
}

function businessColumns(values: BusinessValues) {
  return {
    name: values.name,
    level1_label: values.level1Label,
    level2_label: values.level2Label,
    level3_label: values.level3Label,
    item_labels: values.itemLabels,
    items_visible: values.itemsVisible,
    productivity_items: values.productivityItems,
    focus_item: values.focusItem,
    case_items: values.caseItems,
    sort_order: values.sortOrder,
  }
}

export async function insertBusiness(
  organizationId: string,
  actorUserId: string,
  values: BusinessValues,
): Promise<string> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('performance_businesses')
    .insert({
      organization_id: organizationId,
      ...businessColumns(values),
      created_by: actorUserId,
      updated_by: actorUserId,
    })
    .select('id')
    .single()
  if (error) throw new Error(`事業の追加に失敗しました: ${error.message}`)
  return z.object({ id: z.string() }).parse(data).id
}

export async function updateBusiness(
  organizationId: string,
  businessId: string,
  actorUserId: string,
  values: BusinessValues,
): Promise<void> {
  const supabase = await createClient()
  const { error } = await supabase
    .from('performance_businesses')
    .update({ ...businessColumns(values), updated_by: actorUserId })
    .eq('id', businessId)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
  if (error) throw new Error(`事業の更新に失敗しました: ${error.message}`)
}

// =============================================================================
// マスタ
// =============================================================================

const carrierRowSchema = z.object({
  id: z.string(),
  business_id: z.string(),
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
  uses_extra1: z.boolean(),
  uses_extra2: z.boolean(),
  uses_extra3: z.boolean(),
  uses_extra4: z.boolean(),
})

export interface Carrier {
  id: string
  /** 属する事業（032） */
  businessId: string
  /** キャリア（画面の呼び名。例 docomo） */
  code: string
  /** 会社名（画面の呼び名）。キャリア＋会社名で 1 行（029） */
  name: string
  /** 画面に出す名前。キャリアと会社名が同じならキャリアだけ、違えば「キャリア（会社名）」 */
  label: string
  sortOrder: number
  isActive: boolean
  usage: CarrierItemUsage
}

const CARRIER_SELECT =
  'id, business_id, code, name, sort_order, is_active, uses_mnp, uses_new, uses_up, uses_card, uses_denki, uses_hikari, uses_extra1, uses_extra2, uses_extra3, uses_extra4'

function toCarrier(row: z.infer<typeof carrierRowSchema>): Carrier {
  return {
    id: row.id,
    businessId: row.business_id,
    code: row.code,
    name: row.name,
    label: carrierLabel(row.code, row.name),
    sortOrder: row.sort_order,
    isActive: row.is_active,
    usage: {
      mnp: row.uses_mnp,
      new: row.uses_new,
      up: row.uses_up,
      card: row.uses_card,
      denki: row.uses_denki,
      hikari: row.uses_hikari,
      extra1: row.uses_extra1,
      extra2: row.uses_extra2,
      extra3: row.uses_extra3,
      extra4: row.uses_extra4,
    },
  }
}

/** 画面に出すキャリアの名前。キャリアと会社名が同じならキャリアだけ。 */
export function carrierLabel(code: string, name: string): string {
  return code === name ? code : `${code}（${name}）`
}

/** キャリアの一覧。削除したものは返さない。activeOnly にすると入力画面用に有効なものだけを返す。 */
export async function listCarriers(
  organizationId: string,
  options: { activeOnly?: boolean; businessId?: string } = {},
): Promise<Carrier[]> {
  const supabase = await createClient()

  let query = supabase
    .from('performance_carriers')
    .select(CARRIER_SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)

  if (options.activeOnly === true) query = query.eq('is_active', true)
  if (options.businessId !== undefined) query = query.eq('business_id', options.businessId)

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
  week_start: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']).nullable(),
})

export interface Site {
  id: string
  carrierId: string
  name: string
  isActive: boolean
  /** 週次の集計で週が始まる曜日（029）。未設定なら null（週次の集計に出ない） */
  weekStart: Weekday | null
}

const SITE_SELECT = 'id, carrier_id, name, is_active, week_start'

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
    weekStart: row.week_start,
  }))
}

const clientRowSchema = z.object({
  id: z.string(),
  name: z.string(),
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

  // 取引先の表はメンバーには見えない（048）。実績で選ぶのに要る名前だけを関数で取る
  const { data, error } = await supabase.rpc('list_performance_clients', { target_organization_id: organizationId })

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
  client_id: z.string().nullable(),
  mnp_count: z.number(),
  new_count: z.number(),
  up_count: z.number(),
  card_count: z.number(),
  denki_count: z.number(),
  hikari_count: z.number(),
  extra1_count: z.number(),
  extra2_count: z.number(),
  extra3_count: z.number(),
  extra4_count: z.number(),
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
  /** 発注元（取引先）。記録しない会社の明細は ''。 */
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
    mnp_count, new_count, up_count, card_count, denki_count, hikari_count, extra1_count, extra2_count, extra3_count, extra4_count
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
      // クライアントを記録しない会社の明細は null（028）。画面では '' を「なし」として扱う
      clientId: entry.client_id ?? '',
      counts: {
        mnp: entry.mnp_count,
        new: entry.new_count,
        up: entry.up_count,
        card: entry.card_count,
        denki: entry.denki_count,
        hikari: entry.hikari_count,
        extra1: entry.extra1_count,
        extra2: entry.extra2_count,
        extra3: entry.extra3_count,
        extra4: entry.extra4_count,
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

/**
 * 期間内に登録がある人（提出状況の突合に使う）。
 *
 * 【今日と昨日を 1 回で取る】
 *   日ごとに問い合わせると往復が日数ぶん増える。
 *   返るのは member_id と worked と work_date だけなので、
 *   数日ぶんまとめても運ぶ量はほとんど変わらない。
 */
export async function listDayRecordsInRange(
  organizationId: string,
  range: { from: string; to: string },
): Promise<Array<{ memberId: string; worked: boolean; workDate: string; submittedAt: string }>> {
  const supabase = await createClient()

  // created_at は提出した時刻（本日の提出状況に分まで出す。2026-11-06）
  const { data, error } = await supabase
    .from('performance_days')
    .select('member_id, worked, work_date, created_at')
    .eq('organization_id', organizationId)
    .gte('work_date', range.from)
    .lte('work_date', range.to)
    .is('deleted_at', null)

  if (error) throw new Error(`提出状況の取得に失敗しました: ${error.message}`)

  return z
    .array(
      z.object({ member_id: z.string(), worked: z.boolean(), work_date: z.string(), created_at: z.string() }),
    )
    .parse(data ?? [])
    .map((row) => ({
      memberId: row.member_id,
      worked: row.worked,
      workDate: row.work_date,
      submittedAt: row.created_at,
    }))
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
  extra1_total: z.number().nullable(),
  extra2_total: z.number().nullable(),
  extra3_total: z.number().nullable(),
  extra4_total: z.number().nullable(),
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
  extra1_total: z.number().nullable(),
  extra2_total: z.number().nullable(),
  extra3_total: z.number().nullable(),
  extra4_total: z.number().nullable(),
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
      'year, month, carrier_id, site_id, client_id, mnp_total, new_total, up_total, card_total, denki_total, hikari_total, extra1_total, extra2_total, extra3_total, extra4_total, entry_count, member_days',
    )
    .eq('organization_id', organizationId)
    .or(filter)

  if (error) throw new Error(`キャリア別集計の取得に失敗しました: ${error.message}`)

  return z
    .array(breakdownRowSchema)
    .parse(data ?? [])
    .flatMap((row) => {
      // ビューの列はすべて null になりうる型で生成されるため、ここで落とす
      // client_id はクライアントを記録しない会社では null（028）。'' を「なし」として残す
      if (row.carrier_id === null || row.site_id === null) return []
      if (row.year === null || row.month === null) return []

      return [
        {
          year: row.year,
          month: row.month,
          carrierId: row.carrier_id,
          siteId: row.site_id,
          clientId: row.client_id ?? '',
          counts: {
            mnp: row.mnp_total ?? 0,
            new: row.new_total ?? 0,
            up: row.up_total ?? 0,
            card: row.card_total ?? 0,
            denki: row.denki_total ?? 0,
            hikari: row.hikari_total ?? 0,
            extra1: row.extra1_total ?? 0,
            extra2: row.extra2_total ?? 0,
            extra3: row.extra3_total ?? 0,
            extra4: row.extra4_total ?? 0,
          },
          entryCount: row.entry_count ?? 0,
          memberDays: row.member_days ?? 0,
        },
      ]
    })
}

const MONTHLY_SELECT =
  'member_id, year, month, worked_days, submitted_days, mnp_total, new_total, up_total, card_total, denki_total, hikari_total, extra1_total, extra2_total, extra3_total, extra4_total, entry_count'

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
  options: { memberId?: string; businessId?: string } = {},
): Promise<MonthlyByMember[]> {
  const rows = await listMonthlyByMonths(organizationId, [target], options)
  return rows.map((row) => row.totals)
}

export interface MonthlyRow {
  yearMonth: { year: number; month: number }
  totals: MonthlyByMember
}

/**
 * 複数月の社員別集計を 1 回で取る。
 *
 * 【月ごとに問い合わせない】
 *   推移のグラフは直近 6 か月を使う。月ごとに取ると往復が 6 倍になり、
 *   そのぶんだけ画面が出るのが遅くなる。
 *   ビューには year と month の列があるので、まとめて絞れる。
 */
export async function listMonthlyByMonths(
  organizationId: string,
  months: ReadonlyArray<{ year: number; month: number }>,
  options: { memberId?: string; businessId?: string } = {},
): Promise<MonthlyRow[]> {
  if (months.length === 0) return []
  if (options.businessId !== undefined) {
    return listMonthlyByMonthsForBusiness(organizationId, months, {
      memberId: options.memberId,
      businessId: options.businessId,
    })
  }

  const supabase = await createClient()

  // 年をまたぐ指定もありうるため、(year, month) の組をそのまま or 条件にする
  const filter = months
    .map((item) => `and(year.eq.${item.year},month.eq.${item.month})`)
    .join(',')

  let query = supabase
    .from('v_performance_monthly_by_member')
    .select(MONTHLY_SELECT)
    .eq('organization_id', organizationId)
    .or(filter)

  if (options.memberId !== undefined) query = query.eq('member_id', options.memberId)

  const { data, error } = await query

  if (error) throw new Error(`月次集計の取得に失敗しました: ${error.message}`)

  return z
    .array(monthlyRowSchema)
    .parse(data ?? [])
    .flatMap((row) => {
      // ビューの列はすべて null になりうる型で生成されるため、ここで落とす
      if (row.member_id === null || row.year === null || row.month === null) return []
      return [
        {
          yearMonth: { year: row.year, month: row.month },
          totals: {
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
              extra1: row.extra1_total ?? 0,
              extra2: row.extra2_total ?? 0,
              extra3: row.extra3_total ?? 0,
              extra4: row.extra4_total ?? 0,
            },
          },
        },
      ]
    })
}

/**
 * 事業ごとの社員別集計（032）。
 *
 * 件数と稼働人日は事業のビュー（その事業の明細がある 人 × 日）から、
 * 提出日数は会社全体のビューから取る（提出は事業に関係なく 1 日 1 回のため）。
 */
async function listMonthlyByMonthsForBusiness(
  organizationId: string,
  months: ReadonlyArray<{ year: number; month: number }>,
  options: { memberId?: string; businessId: string },
): Promise<MonthlyRow[]> {
  const supabase = await createClient()
  const filter = months
    .map((item) => `and(year.eq.${item.year},month.eq.${item.month})`)
    .join(',')

  let businessQuery = supabase
    .from('v_performance_monthly_by_member_business')
    .select(
      'member_id, year, month, worked_days, mnp_total, new_total, up_total, card_total, denki_total, hikari_total, extra1_total, extra2_total, extra3_total, extra4_total, entry_count',
    )
    .eq('organization_id', organizationId)
    .eq('business_id', options.businessId)
    .or(filter)
  if (options.memberId !== undefined) businessQuery = businessQuery.eq('member_id', options.memberId)

  const [businessRows, overall] = await Promise.all([
    businessQuery,
    listMonthlyByMonths(organizationId, months, { memberId: options.memberId }),
  ])
  if (businessRows.error) throw new Error(`事業の月次集計の取得に失敗しました: ${businessRows.error.message}`)

  const submitted = new Map(
    overall.map((row) => [
      `${row.totals.memberId}|${row.yearMonth.year}|${row.yearMonth.month}`,
      row.totals.submittedDays,
    ]),
  )

  return z
    .array(monthlyRowSchema.omit({ submitted_days: true }))
    .parse(businessRows.data ?? [])
    .flatMap((row) => {
      if (row.member_id === null || row.year === null || row.month === null) return []
      return [
        {
          yearMonth: { year: row.year, month: row.month },
          totals: {
            memberId: row.member_id,
            workedDays: row.worked_days ?? 0,
            submittedDays: submitted.get(`${row.member_id}|${row.year}|${row.month}`) ?? 0,
            entryCount: row.entry_count ?? 0,
            counts: {
              mnp: row.mnp_total ?? 0,
              new: row.new_total ?? 0,
              up: row.up_total ?? 0,
              card: row.card_total ?? 0,
              denki: row.denki_total ?? 0,
              hikari: row.hikari_total ?? 0,
              extra1: row.extra1_total ?? 0,
              extra2: row.extra2_total ?? 0,
              extra3: row.extra3_total ?? 0,
              extra4: row.extra4_total ?? 0,
            },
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
const rangeTotalsRowSchema = z.object({
  worked_days: z.number(),
  submitted_days: z.number(),
  mnp_total: z.number(),
  new_total: z.number(),
  up_total: z.number(),
  card_total: z.number(),
  denki_total: z.number(),
  hikari_total: z.number(),
  extra1_total: z.number(),
  extra2_total: z.number(),
  extra3_total: z.number(),
  extra4_total: z.number(),
  entry_count: z.number(),
})

/**
 * 期間の合計。
 *
 * 【DB 側で足す】
 *   以前は期間内の稼働日と明細をすべて読み出して JS で足していた。
 *   社員 10 人・1 人 20 日・1 日 2 明細なら 1 か月で 600 行。
 *   全体サマリーは当月と前月の 2 回ぶん読むので、画面を開くたびに
 *   1,200 行を運んでいた。そこから作る数字は 10 個ほどしかない。
 *   PostgreSQL の中で足して 1 行だけ返す（migration 021）。
 *
 * 【RLS はそのまま効く】
 *   関数は security invoker なので、呼んだ人に見える行しか数えない。
 */
export async function sumRange(
  organizationId: string,
  range: { from: string; to: string },
  options: { memberId?: string; businessId?: string } = {},
): Promise<MonthlyTotals> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('performance_range_totals', {
    target_org: organizationId,
    range_from: range.from,
    range_to: range.to,
    target_member: options.memberId ?? null,
    target_business: options.businessId ?? null,
  })

  if (error) throw new Error(`期間集計の取得に失敗しました: ${error.message}`)

  const row = z.array(rangeTotalsRowSchema).parse(data ?? [])[0]

  if (row === undefined) {
    return {
      workedDays: 0,
      submittedDays: 0,
      counts: { ...ZERO_COUNTS },
      entryCount: 0,
    }
  }

  return {
    workedDays: row.worked_days,
    submittedDays: row.submitted_days,
    entryCount: row.entry_count,
    counts: {
      mnp: row.mnp_total,
      new: row.new_total,
      up: row.up_total,
      card: row.card_total,
      denki: row.denki_total,
      hikari: row.hikari_total,
      extra1: row.extra1_total,
      extra2: row.extra2_total,
      extra3: row.extra3_total,
      extra4: row.extra4_total,
    },
  }
}

// =============================================================================
// 提出設定
// =============================================================================

const settingRowSchema = z.object({
  member_id: z.string(),
  is_required: z.boolean(),
  weekdays: z.array(z.string()),
  uses_schedule: z.boolean(),
  note: z.string().nullable(),
})

export interface SubmissionSetting {
  memberId: string
  isRequired: boolean
  weekdays: Weekday[]
  /** true = 出勤予定（シフト制）で決める。曜日は見ない（023）。 */
  usesSchedule: boolean
  note: string | null
}

export async function listSubmissionSettings(
  organizationId: string,
): Promise<SubmissionSetting[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_submission_settings')
    .select('member_id, is_required, weekdays, uses_schedule, note')
    .eq('organization_id', organizationId)

  if (error) throw new Error(`提出設定の取得に失敗しました: ${error.message}`)

  return z.array(settingRowSchema).parse(data ?? []).map((row) => ({
    memberId: row.member_id,
    isRequired: row.is_required,
    weekdays: normaliseWeekdays(row.weekdays),
    usesSchedule: row.uses_schedule,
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
  return toSubmissionTargets(members, settings)
}

const exceptionRowSchema = z.object({
  member_id: z.string(),
  work_date: z.string(),
  is_required: z.boolean(),
  note: z.string().nullable(),
})

export interface DatedSubmissionException extends SubmissionException {
  workDate: string
}

/**
 * 期間内の例外を日付つきで返す。
 *
 * 【日ごとに問い合わせない】
 *   提出状況は今日と昨日を同時に見る。1 日ずつ取ると往復が倍になる。
 *   返るのは 4 列だけなので、数日ぶんまとめても運ぶ量は変わらない。
 *   新しい日付が上に来る。
 */
export async function listSubmissionExceptionRange(
  organizationId: string,
  range: { from: string; to: string },
): Promise<DatedSubmissionException[]> {
  const supabase = await createClient()

  // 提出履歴（1 か月ぶん）は出勤予定を含めて 1,000 行を超えることがある。
  // 1 回に返るのは 1,000 行までなので、id の順に区切って全部読む（2026-11-07）
  const PAGE = 1000
  const rows: DatedSubmissionException[] = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase
      .from('performance_submission_exceptions')
      .select('member_id, work_date, is_required, note')
      .eq('organization_id', organizationId)
      .gte('work_date', range.from)
      .lte('work_date', range.to)
      .is('deleted_at', null)
      .order('work_date', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1)

    if (error) throw new Error(`提出の例外の取得に失敗しました: ${error.message}`)

    const page = z.array(exceptionRowSchema).parse(data ?? [])
    for (const row of page) {
      rows.push({
        memberId: row.member_id,
        workDate: row.work_date,
        isRequired: row.is_required,
        note: row.note,
      })
    }
    if (page.length < PAGE) return rows
  }
}

/**
 * 提出履歴に使う、期間内の実績の日（2026-11-07）。
 *
 * id はマスから実績の画面へ進むため、created_at は提出した時刻（遅れて出したかを見る）。
 * 1 か月 × 全員で 1,000 行を超えるため、区切って全部読む。
 */
export async function listDayHistory(
  organizationId: string,
  range: { from: string; to: string },
): Promise<Array<{ id: string; memberId: string; workDate: string; worked: boolean; submittedAt: string }>> {
  const supabase = await createClient()
  const schema = z.array(
    z.object({
      id: z.string(),
      member_id: z.string(),
      work_date: z.string(),
      worked: z.boolean(),
      created_at: z.string(),
    }),
  )

  const PAGE = 1000
  const rows: Array<{ id: string; memberId: string; workDate: string; worked: boolean; submittedAt: string }> = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase
      .from('performance_days')
      .select('id, member_id, work_date, worked, created_at')
      .eq('organization_id', organizationId)
      .gte('work_date', range.from)
      .lte('work_date', range.to)
      .is('deleted_at', null)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1)

    if (error) throw new Error(`提出履歴の取得に失敗しました: ${error.message}`)

    const page = schema.parse(data ?? [])
    for (const row of page) {
      rows.push({
        id: row.id,
        memberId: row.member_id,
        workDate: row.work_date,
        worked: row.worked,
        submittedAt: row.created_at,
      })
    }
    if (page.length < PAGE) return rows
  }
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
  entries: Array<Record<string, string | number | null>>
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

/**
 * 期間内の実績の明細（週次の集計用。029）。削除した日は含めない。
 *
 * 1 回の問い合わせで返る行数には上限（既定 1,000 行）があるため、1,000 行ずつ読む。
 */
export async function listEntriesInRange(
  organizationId: string,
  range: { from: string; to: string },
): Promise<Array<{ workDate: string; siteId: string; carrierId: string; counts: PerformanceCounts }>> {
  const supabase = await createClient()
  const PAGE = 1000
  const rows: Array<{ workDate: string; siteId: string; carrierId: string; counts: PerformanceCounts }> = []

  const schema = z.array(
    z.object({
      site_id: z.string(),
      carrier_id: z.string(),
      mnp_count: z.number(),
      new_count: z.number(),
      up_count: z.number(),
      card_count: z.number(),
      denki_count: z.number(),
      hikari_count: z.number(),
      extra1_count: z.number(),
      extra2_count: z.number(),
      extra3_count: z.number(),
      extra4_count: z.number(),
      performance_days: z.object({ work_date: z.string() }),
    }),
  )

  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase
      .from('performance_entries')
      .select(
        'site_id, carrier_id, mnp_count, new_count, up_count, card_count, denki_count, hikari_count, extra1_count, extra2_count, extra3_count, extra4_count, performance_days!inner(work_date, deleted_at)',
      )
      .eq('organization_id', organizationId)
      .gte('performance_days.work_date', range.from)
      .lte('performance_days.work_date', range.to)
      .is('performance_days.deleted_at', null)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1)

    if (error) throw new Error(`実績の取得に失敗しました: ${error.message}`)

    const page = schema.parse(data ?? [])
    for (const row of page) {
      rows.push({
        workDate: row.performance_days.work_date,
        siteId: row.site_id,
        carrierId: row.carrier_id,
        counts: {
          mnp: row.mnp_count,
          new: row.new_count,
          up: row.up_count,
          card: row.card_count,
          denki: row.denki_count,
          hikari: row.hikari_count,
          extra1: row.extra1_count,
          extra2: row.extra2_count,
          extra3: row.extra3_count,
          extra4: row.extra4_count,
        },
      })
    }
    if (page.length < PAGE) break
  }

  return rows
}

/**
 * 現場、またはキャリア（会社名の行）を削除する（029）。
 * その現場で登録した実績の明細も消える。権限（admin 以上）の判定は DB 関数が行う。
 */
export async function deletePerformanceMaster(
  kind: 'site' | 'carrier' | 'business',
  id: string,
): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('delete_performance_master', {
    target_kind: kind,
    target_id: id,
  })
  if (error) throw new Error(`マスタの削除に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('マスタの削除の結果を解釈できませんでした')
  return parsed.data
}

export async function setSubmissionSetting(input: {
  memberId: string
  isRequired: boolean
  weekdays: readonly Weekday[]
  usesSchedule: boolean
  note: string | null
}): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('set_submission_setting', {
    target_member_id: input.memberId,
    target_is_required: input.isRequired,
    target_weekdays: [...input.weekdays],
    target_note: input.note,
    target_uses_schedule: input.usesSchedule,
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

/**
 * 1 か月ぶんの出勤予定を置き換える（023）。
 *
 * 【1 回で送る】
 *   31 日ぶんを 1 日ずつ保存すると、画面を 1 回押すのに 31 往復になる。
 *   選んだ日をまとめて渡し、その月の予定そのものとして置き換える。
 */
export async function setSubmissionSchedule(input: {
  memberId: string
  year: number
  month: number
  dates: readonly string[]
  note: string | null
}): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('set_submission_schedule', {
    target_member_id: input.memberId,
    target_year: input.year,
    target_month: input.month,
    target_dates: [...input.dates],
    target_note: input.note,
  })

  if (error) throw new Error(`出勤予定の保存に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('出勤予定の保存の結果を解釈できませんでした')
  return parsed.data
}

/**
 * シフト表の取り込み（049・ADR 0035）。1 か月ぶんを、渡した人の分だけ置き換える。
 * 判定（取り込める人か・会社のメンバーか・日付がその月か）は DB の app.import_shift_schedules が行う。
 */
export async function importShiftSchedules(input: {
  organizationId: string
  year: number
  month: number
  entries: ReadonlyArray<{ memberId: string; dates: readonly string[] }>
}): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('import_shift_schedules', {
    target_organization_id: input.organizationId,
    target_year: input.year,
    target_month: input.month,
    entries: input.entries.map((entry) => ({ member_id: entry.memberId, dates: [...entry.dates] })),
  })

  if (error) throw new Error(`シフト表の取り込みに失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('シフト表の取り込みの結果を解釈できませんでした')
  return parsed.data
}

/** シフト表の読み方の指定を会社ごとに覚える（049）。 */
export async function saveShiftImportPreset(input: {
  organizationId: string
  preset: { orientation: string | null; symbols: Record<string, string>; names: Record<string, string> }
}): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('save_shift_import_preset', {
    target_organization_id: input.organizationId,
    preset: input.preset,
  })

  if (error) throw new Error(`シフト表の読み方の保存に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('シフト表の読み方の保存の結果を解釈できませんでした')
  return parsed.data
}

/**
 * シフト表のスプレッドシートを会社ごとに保存する（051）。null で連携をやめる。
 * 「シフトを取り込む」の人だけ（DB の app.save_shift_sheet_source が確かめる）。
 */
export async function saveShiftSheetSource(input: {
  organizationId: string
  source: { spreadsheet_id: string; sheet_name: string | null; leave_symbol: string } | null
}): Promise<PerformanceRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('save_shift_sheet_source', {
    target_organization_id: input.organizationId,
    source: input.source,
  })

  if (error) throw new Error(`シフト表のスプレッドシートの保存に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('シフト表のスプレッドシートの保存の結果を解釈できませんでした')
  return parsed.data
}

// =============================================================================
// マスタの書き込み（通常のテーブル操作。RLS が admin 以上に限る）
// =============================================================================

export async function insertCarrier(
  organizationId: string,
  actorUserId: string,
  values: {
    businessId: string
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
      business_id: values.businessId,
      code: values.code,
      name: values.name,
      sort_order: values.sortOrder,
      uses_mnp: values.usage.mnp,
      uses_new: values.usage.new,
      uses_up: values.usage.up,
      uses_card: values.usage.card,
      uses_denki: values.usage.denki,
      uses_hikari: values.usage.hikari,
      uses_extra1: values.usage.extra1,
      uses_extra2: values.usage.extra2,
      uses_extra3: values.usage.extra3,
      uses_extra4: values.usage.extra4,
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
      uses_extra1: values.usage.extra1,
      uses_extra2: values.usage.extra2,
      uses_extra3: values.usage.extra3,
      uses_extra4: values.usage.extra4,
      updated_by: actorUserId,
    })
    .eq('id', carrierId)
    .eq('organization_id', organizationId)

  if (error) throw new Error(`キャリアの更新に失敗しました: ${error.message}`)
}

export async function insertSite(
  organizationId: string,
  actorUserId: string,
  values: { carrierId: string; name: string; weekStart: Weekday },
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('performance_sites')
    .insert({
      organization_id: organizationId,
      carrier_id: values.carrierId,
      name: values.name,
      week_start: values.weekStart,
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
  values: { name: string; isActive: boolean; weekStart: Weekday },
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
      week_start: values.weekStart,
      updated_by: actorUserId,
    })
    .eq('id', siteId)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)

  if (error) throw new Error(`現場の更新に失敗しました: ${error.message}`)
}

// ---------------------------------------------------------------------------
// 現場ごとの週の区切り（042・ADR 0029）
// ---------------------------------------------------------------------------

const siteWeekRowSchema = z.object({ site_id: z.string(), week_of: z.string(), start_date: z.string() })

/**
 * 週の区切り（基本の初日 → 実際の初日）を現場ごとに読む。
 * 基本どおりに戻した行（start_date = week_of）も読むが、区切りの計算では同じ結果になる。
 */
export async function listSiteWeekOverrides(
  organizationId: string,
  range: { from: string; to: string },
  siteId?: string,
): Promise<Map<string, Map<string, string>>> {
  const supabase = await createClient()

  let query = supabase
    .from('performance_site_weeks')
    .select('site_id, week_of, start_date')
    .eq('organization_id', organizationId)
    .gte('week_of', range.from)
    .lte('week_of', range.to)
  if (siteId !== undefined) query = query.eq('site_id', siteId)

  const { data, error } = await query.limit(5000)
  if (error) {
    // 042 をまだ流していない環境（アプリだけ先に公開された）では、すべて基本どおりとして扱う。
    // 週次の画面ごと止めないため。保存のほうは失敗して、その旨が画面に出る
    if (error.code === '42P01' || error.code === 'PGRST205') {
      console.warn('[performance] performance_site_weeks がまだありません（042 が未適用）。週の区切りは基本どおりにします')
      return new Map()
    }
    throw new Error(`週の区切りの取得に失敗しました: ${error.message}`)
  }

  const bySite = new Map<string, Map<string, string>>()
  for (const row of z.array(siteWeekRowSchema).parse(data ?? [])) {
    const map = bySite.get(row.site_id) ?? new Map<string, string>()
    map.set(row.week_of, row.start_date)
    bySite.set(row.site_id, map)
  }
  return bySite
}

/** 週の区切りを保存する（その週と次の週の初日をまとめて。1 回の問い合わせなので片方だけ残ることはない）。 */
export async function saveSiteWeekStarts(
  organizationId: string,
  actorUserId: string,
  siteId: string,
  rows: ReadonlyArray<{ weekOf: string; start: string }>,
): Promise<void> {
  const supabase = await createClient()

  const { error } = await supabase.from('performance_site_weeks').upsert(
    rows.map((row) => ({
      organization_id: organizationId,
      site_id: siteId,
      week_of: row.weekOf,
      start_date: row.start,
      created_by: actorUserId,
      updated_by: actorUserId,
    })),
    { onConflict: 'site_id,week_of' },
  )

  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') {
      throw new Error('週の区切りを保存する表がまだありません。データベースの更新（042）を先に行ってください。')
    }
    throw new Error(`週の区切りの保存に失敗しました: ${error.message}`)
  }
}

// =============================================================================
// 店舗の実績（店舗の日報。052・ADR 0039）
//   1 店舗（現場）1 日 1 行。会社の全員が見られる。書き込みは app.save_site_report だけ。
// =============================================================================

export interface SiteReport {
  siteId: string
  carrierId: string
  workDate: string
  counts: PerformanceCounts
  /** うちブース（MNP・新規。全体に含まれる。054） */
  booth: BoothCounts
  note: string | null
  updatedAt: string
  /** 最後に入れた人（users.id） */
  updatedBy: string | null
}

const SITE_REPORT_SELECT =
  'site_id, carrier_id, work_date, mnp_count, new_count, up_count, card_count, denki_count, hikari_count, extra1_count, extra2_count, extra3_count, extra4_count, mnp_booth_count, new_booth_count, note, updated_at, updated_by'

const siteReportRowSchema = z.object({
  site_id: z.string(),
  carrier_id: z.string(),
  work_date: z.string(),
  mnp_count: z.number(),
  new_count: z.number(),
  up_count: z.number(),
  card_count: z.number(),
  denki_count: z.number(),
  hikari_count: z.number(),
  extra1_count: z.number(),
  extra2_count: z.number(),
  extra3_count: z.number(),
  extra4_count: z.number(),
  mnp_booth_count: z.number(),
  new_booth_count: z.number(),
  note: z.string().nullable(),
  updated_at: z.string(),
  updated_by: z.string().nullable(),
})

function toSiteReport(row: z.infer<typeof siteReportRowSchema>): SiteReport {
  return {
    siteId: row.site_id,
    carrierId: row.carrier_id,
    workDate: row.work_date,
    counts: {
      mnp: row.mnp_count,
      new: row.new_count,
      up: row.up_count,
      card: row.card_count,
      denki: row.denki_count,
      hikari: row.hikari_count,
      extra1: row.extra1_count,
      extra2: row.extra2_count,
      extra3: row.extra3_count,
      extra4: row.extra4_count,
    },
    booth: { mnp: row.mnp_booth_count, new: row.new_booth_count },
    note: row.note,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  }
}

/** 期間（両端を含む）の店舗の実績。 */
export async function listSiteReports(
  organizationId: string,
  range: { from: string; to: string },
): Promise<SiteReport[]> {
  const supabase = await createClient()
  const PAGE = 1000
  const rows: SiteReport[] = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase
      .from('performance_site_reports')
      .select(SITE_REPORT_SELECT)
      .eq('organization_id', organizationId)
      .gte('work_date', range.from)
      .lte('work_date', range.to)
      .order('work_date', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1)
    if (error) throw new Error(`店舗の実績の取得に失敗しました: ${error.message}`)
    const page = z.array(siteReportRowSchema).parse(data ?? [])
    rows.push(...page.map(toSiteReport))
    if (page.length < PAGE) break
  }
  return rows
}

/** 1 店舗の 1 日の実績（無ければ null）。 */
export async function getSiteReport(organizationId: string, siteId: string, workDate: string): Promise<SiteReport | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('performance_site_reports')
    .select(SITE_REPORT_SELECT)
    .eq('organization_id', organizationId)
    .eq('site_id', siteId)
    .eq('work_date', workDate)
    .maybeSingle()
  if (error) throw new Error(`店舗の実績の取得に失敗しました: ${error.message}`)
  return data === null ? null : toSiteReport(siteReportRowSchema.parse(data))
}

/** 店舗の 1 日の実績を入れる・上書きする（DB の app.save_site_report）。 */
export async function saveSiteReport(input: {
  siteId: string
  workDate: string
  counts: PerformanceCounts
  booth: BoothCounts
  note: string | null
}): Promise<PerformanceRpcResult> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('save_site_report', {
    target_site_id: input.siteId,
    target_work_date: input.workDate,
    target_counts: { ...input.counts, mnp_booth: input.booth.mnp, new_booth: input.booth.new },
    target_note: input.note ?? '',
  })
  if (error) throw new Error(`店舗の実績の保存に失敗しました: ${error.message}`)
  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('店舗の実績の保存の結果を解釈できませんでした')
  return parsed.data
}
