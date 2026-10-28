/**
 * 月の明細をまとめて作る・送る（純粋関数。2026-10-27・ADR 0027）。
 *
 * 【利用者の指示 2026-10-27】
 *   「全員分まとめてはそれで作成し、1人だけ編集等も可能ですか？可能であれば実装してください」
 *
 * 【作り方】
 *   1 人ずつ、その月より前の直近の明細（同じ種類）を写して作る。
 *     - 年末調整の行（還付・徴収）は、その月だけの精算なので写さない
 *     - 控除は、写した支給から計算し直す（社会保険料・所得税・住民税は月で変わる）か、前回の額のまま
 *     - 支払日は、前回の支払日を同じ月数だけずらす（月末を超える日は月末に）
 *   作った明細は送信待ちになるだけで、送るのは別の操作（中身を確かめてから）。
 */

import { AUTO_DEDUCTION_NAMES, type PayrollLine } from '@/modules/payroll/domain/calculate'
import { daysInMonth, type YearMonth } from '@/modules/shared/domain/month'

import { categoryOf, type ItemCategory } from './item-category'
import type { PayslipItemInput, PayslipKind, PayslipStatus } from './payslip'

/** 写すときの元の行（保存してある行） */
export interface SourceItem {
  section: 'earning' | 'deduction'
  name: string
  amount: number
  taxable: boolean
  category: ItemCategory | null
}

/** 前回の明細から写す行。年末調整の行は写さない */
export function carryOverItems(kind: PayslipKind, items: readonly SourceItem[]): PayslipItemInput[] {
  return items
    .map((item) => ({ ...item, category: categoryOf(kind, item) }))
    .filter((item) => item.category !== 'year_end')
    .map((item) =>
      item.section === 'earning'
        ? { section: item.section, name: item.name, amount: item.amount, taxable: item.taxable, category: item.category }
        : { section: item.section, name: item.name, amount: item.amount, category: item.category },
    )
}

/**
 * 計算に渡す額。
 *   給与: 総額は立替経費と年末調整を除いた支給の合計。うち所得税の対象外（通勤手当・非課税の手当）を別に渡す
 *   業務委託: 源泉徴収の対象（税抜の報酬。立替経費を除く）
 */
export function calculationBaseOf(
  kind: 'salary' | 'contract',
  items: readonly PayslipItemInput[],
): { gross: number; commute: number } {
  let gross = 0
  let commute = 0
  for (const item of items) {
    if (item.section !== 'earning') continue
    const category = categoryOf(kind, item)
    if (category === 'year_end' || category === 'reimburse') continue
    if (kind === 'contract') {
      if (item.taxable !== false) gross += item.amount
      continue
    }
    gross += item.amount
    if (item.taxable === false) commute += item.amount
  }
  return { gross, commute }
}

/**
 * 計算した控除で置き換える。明細の画面の「総額から計算」と同じく、自動で入れる名前の行だけを置き換え、
 * 手で足した行（社宅費など）は残す。名前を変えた保険料・税の行が残るときは、二重にならないか知らせる。
 */
export function replaceAutoDeductions(
  items: readonly PayslipItemInput[],
  lines: readonly PayrollLine[],
  kind: PayslipKind,
): { items: PayslipItemInput[]; overlaps: string[] } {
  const auto: readonly string[] = AUTO_DEDUCTION_NAMES
  const earnings = items.filter((item) => item.section === 'earning')
  const kept = items.filter((item) => item.section === 'deduction' && !auto.includes(item.name.trim()))
  const overlaps = kept
    .filter((item) => {
      const category = categoryOf(kind, item)
      return category === 'social' || category === 'income_tax' || category === 'resident_tax'
    })
    .map((item) => item.name.trim())
  return {
    items: [
      ...earnings,
      ...lines.map((line) => ({ section: 'deduction' as const, name: line.name, amount: line.amount, category: line.category })),
      ...kept,
    ],
    overlaps,
  }
}

function monthIndex(value: YearMonth): number {
  return value.year * 12 + (value.month - 1)
}

/** 前回の支払日を、対象月の差だけずらす（25 日払いなら 25 日のまま。31 日は月末に寄せる） */
export function shiftPayDate(payDate: string | null, from: YearMonth, to: YearMonth): string | null {
  if (payDate === null) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(payDate)
  if (match === null) return null
  const diff = monthIndex(to) - monthIndex(from)
  const shifted = Number(match[1]) * 12 + (Number(match[2]) - 1) + diff
  const year = Math.floor(shifted / 12)
  const month = (shifted % 12) + 1
  const day = Math.min(Number(match[3]), daysInMonth(year, month))
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// 月の一覧の行（作業台）
// ---------------------------------------------------------------------------

export interface WorkspaceMember {
  id: string
  name: string
  employeeCode: string | null
  active: boolean
  employmentType: 'employee' | 'contractor' | null
}

export interface WorkspaceSlip {
  id: string
  memberId: string
  kind: PayslipKind
  status: PayslipStatus
  netTotal: number
  payDate: string | null
  recipients: readonly string[]
  sendError: string | null
  supersededBy: string | null
  supersededAt: string | null
  correctsPayslipId: string | null
}

export interface WorkspacePrevious {
  label: string
  netTotal: number
  /** 支払日を空にして作ったときの支払日（前回の支払日をずらしたもの。前回に支払日が無ければ null） */
  nextPayDate?: string | null
}

export type WorkspaceState = 'missing' | 'unsent' | 'sent' | 'other'

export interface WorkspaceRow {
  key: string
  memberId: string
  name: string
  employeeCode: string | null
  kind: PayslipKind
  /** その月の明細（無ければ未作成） */
  slip: WorkspaceSlip | null
  /** 写せる前回の明細（未作成の行だけ使う） */
  previous: WorkspacePrevious | null
  state: WorkspaceState
}

const UNSENT_STATUSES: readonly PayslipStatus[] = ['draft', 'pending_approval', 'approved', 'sending']

export function workspaceStateOf(slip: WorkspaceSlip | null): WorkspaceState {
  if (slip === null) return 'missing'
  if (UNSENT_STATUSES.includes(slip.status)) return 'unsent'
  if (slip.status === 'sent') return 'sent'
  return 'other'
}

/** まとめて送れる明細か（送信待ち・送信に失敗した承認済み。訂正版を作った元の明細は除く） */
export function canBulkSend(slip: WorkspaceSlip | null): boolean {
  return (
    slip !== null &&
    (slip.status === 'pending_approval' || slip.status === 'approved') &&
    slip.supersededBy === null &&
    slip.recipients.length > 0
  )
}

/** まとめて作れる行か（その月に明細が無く、写せる前回がある在籍の人） */
export function canBulkCreate(row: Pick<WorkspaceRow, 'slip' | 'previous' | 'kind'>): boolean {
  return row.slip === null && row.previous !== null && row.kind !== 'bonus'
}

/**
 * 月の作業台の行。
 *   在籍している人は、明細が無くても「未作成」の行を出す（雇用は給与明細書、業務委託は支払明細書）。
 *   賞与・退職した人・設定と違う種類の明細は、その月に明細があるときだけ出す。
 *   送った後に破棄した明細は「その他」として出す（作り直した明細があればそちら）。訂正前の元の明細は、訂正版の行にまとめる。
 *   一度も送らずに破棄した明細は、一覧の取得の時点で除いてある。
 */
export function buildWorkspaceRows(input: {
  members: readonly WorkspaceMember[]
  slips: readonly WorkspaceSlip[]
  previous: ReadonlyMap<string, WorkspacePrevious>
}): WorkspaceRow[] {
  const memberOf = new Map(input.members.map((member) => [member.id, member]))
  const rows = new Map<string, WorkspaceRow>()
  const keyOf = (memberId: string, kind: PayslipKind): string => `${memberId}:${kind}`

  // 訂正の元（まだ有効な訂正版がある）は、訂正版の方を出す
  const replaced = new Set(
    input.slips
      .filter((slip) => slip.correctsPayslipId !== null && slip.status !== 'discarded')
      .map((slip) => slip.correctsPayslipId!),
  )
  for (const slip of input.slips) {
    if (replaced.has(slip.id)) continue
    const key = keyOf(slip.memberId, slip.kind)
    const existing = rows.get(key)
    // 同じ人・種類で、送った後に破棄したものと作り直したものが並んだら、作り直した方
    if (existing?.slip !== undefined && existing.slip !== null && existing.slip.status !== 'discarded' && slip.status === 'discarded') continue
    const member = memberOf.get(slip.memberId)
    rows.set(key, {
      key,
      memberId: slip.memberId,
      name: member?.name ?? '（退職した方）',
      employeeCode: member?.employeeCode ?? null,
      kind: slip.kind,
      slip,
      previous: null,
      state: workspaceStateOf(slip),
    })
  }

  for (const member of input.members) {
    if (!member.active) continue
    const kind: PayslipKind =
      member.employmentType === 'contractor'
        ? 'contract'
        : member.employmentType === 'employee'
          ? 'salary'
          : // 雇用形態が未設定: 前回の明細の種類（無ければ給与）
            input.previous.has(keyOf(member.id, 'contract')) && !input.previous.has(keyOf(member.id, 'salary'))
            ? 'contract'
            : 'salary'
    const key = keyOf(member.id, kind)
    if (rows.has(key)) continue
    rows.set(key, {
      key,
      memberId: member.id,
      name: member.name,
      employeeCode: member.employeeCode,
      kind,
      slip: null,
      previous: input.previous.get(key) ?? null,
      state: 'missing',
    })
  }

  const kindOrder: Record<PayslipKind, number> = { salary: 0, contract: 1, bonus: 2 }
  return [...rows.values()].sort(
    (a, b) =>
      kindOrder[a.kind] - kindOrder[b.kind] ||
      (a.employeeCode ?? '￿').localeCompare(b.employeeCode ?? '￿', 'ja', { numeric: true }) ||
      a.name.localeCompare(b.name, 'ja'),
  )
}
