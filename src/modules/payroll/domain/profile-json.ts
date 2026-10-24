/**
 * 人ごとの給与設定のうち、jsonb で持つもの（標準報酬月額の履歴・休業・住民税の表）の読み書き（純粋関数）。035。
 *
 * DB には「配列・オブジェクトであること」しか確かめさせていないので、形はここで確かめる。
 * 読むときは、壊れた要素を捨てて読める分だけを返す（1 件の誤りで給与の画面が開けなくなるのを避ける）。
 * 画面から保存するときは、1 件でも形が違えば保存しない（parse…Input）。
 */

import { z } from 'zod'

import {
  LEAVE_KINDS,
  STANDARD_REASONS,
  type LeavePeriod,
  type ResidentTaxTable,
  type StandardHistoryEntry,
} from './eligibility'
import { STANDARD_MONTHLY_VALUES } from './rates'

const DATE = /^\d{4}-\d{2}-\d{2}$/
const MONTH = /^(\d{4})-(\d{2})$/

function isRealDate(value: string): boolean {
  if (!DATE.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

const historySchema = z.object({
  from: z.string().regex(MONTH),
  amount: z.number().int(),
  reason: z.enum(STANDARD_REASONS),
})

const leaveSchema = z.object({
  kind: z.enum(LEAVE_KINDS),
  startsOn: z.string().refine(isRealDate),
  endsOn: z.string().refine(isRealDate).nullable(),
})

function toHistory(raw: z.infer<typeof historySchema>): StandardHistoryEntry | null {
  const match = MONTH.exec(raw.from)
  if (match === null) return null
  const month = Number(match[2])
  if (month < 1 || month > 12 || !STANDARD_MONTHLY_VALUES.includes(raw.amount)) return null
  return { from: { year: Number(match[1]), month }, amount: raw.amount, reason: raw.reason }
}

function toLeave(raw: z.infer<typeof leaveSchema>): LeavePeriod | null {
  if (raw.endsOn !== null && raw.endsOn < raw.startsOn) return null
  return { kind: raw.kind, startsOn: raw.startsOn, endsOn: raw.endsOn }
}

/** DB の値を読む（壊れた要素は捨てる） */
export function readStandardHistory(value: unknown): StandardHistoryEntry[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => historySchema.safeParse(item))
    .flatMap((result) => (result.success ? [toHistory(result.data)] : []))
    .filter((item): item is StandardHistoryEntry => item !== null)
}

export function readLeaves(value: unknown): LeavePeriod[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => leaveSchema.safeParse(item))
    .flatMap((result) => (result.success ? [toLeave(result.data)] : []))
    .filter((item): item is LeavePeriod => item !== null)
}

const residentRowSchema = z.array(z.number().int().min(0).max(10_000_000)).length(12)

export function readResidentTaxTable(value: unknown): ResidentTaxTable {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const table: Record<string, number[]> = {}
  for (const [year, months] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d{4}$/.test(year)) continue
    const parsed = residentRowSchema.safeParse(months)
    if (parsed.success) table[year] = parsed.data
  }
  return table
}

/** DB に書く形 */
export function writeStandardHistory(history: readonly StandardHistoryEntry[]): Array<z.infer<typeof historySchema>> {
  return [...history]
    .sort((a, b) => a.from.year - b.from.year || a.from.month - b.from.month)
    .map((item) => ({
      from: `${item.from.year}-${String(item.from.month).padStart(2, '0')}`,
      amount: item.amount,
      reason: item.reason,
    }))
}

export function writeLeaves(
  leaves: readonly LeavePeriod[],
): Array<{ kind: string; startsOn: string; endsOn: string | null }> {
  return [...leaves]
    .sort((a, b) => a.startsOn.localeCompare(b.startsOn))
    .map((leave) => ({ kind: leave.kind, startsOn: leave.startsOn, endsOn: leave.endsOn }))
}

export function writeResidentTaxTable(table: ResidentTaxTable): Record<string, number[]> {
  return Object.fromEntries(Object.entries(table).map(([year, months]) => [year, [...months]]))
}

export type InputResult<T> = { ok: true; value: T } | { ok: false; message: string }

/** 画面から送られた JSON（標準報酬月額の履歴）。1 件でも形が違えば止める */
export function parseStandardHistoryInput(text: string | null): InputResult<StandardHistoryEntry[]> {
  if (text === null || text.trim() === '') return { ok: true, value: [] }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, message: '標準報酬月額の履歴を読み取れませんでした。画面を開き直してください。' }
  }
  if (!Array.isArray(raw)) return { ok: false, message: '標準報酬月額の履歴を読み取れませんでした。' }
  const entries: StandardHistoryEntry[] = []
  for (const item of raw) {
    const parsed = historySchema.safeParse(item)
    const entry = parsed.success ? toHistory(parsed.data) : null
    if (entry === null) return { ok: false, message: '標準報酬月額の履歴に、年月か等級の入っていない行があります。' }
    entries.push(entry)
  }
  const keys = entries.map((entry) => `${entry.from.year}-${entry.from.month}`)
  if (new Set(keys).size !== keys.length) {
    return { ok: false, message: '標準報酬月額の履歴に、同じ年月の行が 2 つあります。' }
  }
  return { ok: true, value: entries }
}

export function parseLeavesInput(text: string | null): InputResult<LeavePeriod[]> {
  if (text === null || text.trim() === '') return { ok: true, value: [] }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, message: '休業の期間を読み取れませんでした。画面を開き直してください。' }
  }
  if (!Array.isArray(raw)) return { ok: false, message: '休業の期間を読み取れませんでした。' }
  const leaves: LeavePeriod[] = []
  for (const item of raw) {
    const parsed = leaveSchema.safeParse(item)
    const leave = parsed.success ? toLeave(parsed.data) : null
    if (leave === null) {
      return { ok: false, message: '休業の期間に、開始日の無い行か、終了日が開始日より前の行があります。' }
    }
    leaves.push(leave)
  }
  return { ok: true, value: leaves }
}

export function parseResidentTaxInput(text: string | null): InputResult<Record<string, number[]>> {
  if (text === null || text.trim() === '') return { ok: true, value: {} }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, message: '住民税の表を読み取れませんでした。画面を開き直してください。' }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: '住民税の表を読み取れませんでした。' }
  }
  const table: Record<string, number[]> = {}
  for (const [year, months] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = residentRowSchema.safeParse(months)
    if (!/^\d{4}$/.test(year) || !parsed.success) {
      return { ok: false, message: '住民税の表は、12 か月分を 0 円以上の数で入れてください。' }
    }
    table[year] = parsed.data
  }
  return { ok: true, value: table }
}
