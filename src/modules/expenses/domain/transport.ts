/**
 * 交通費の検証と組み立て（純粋関数）。
 *
 * 【入力画面と DB で同じ規則を持つ】
 *   最終的な判定は app.save_transport_expenses が行う（SQL を直に叩いても抜けない）。
 *   ただし DB まで行って弾かれると、画面に出せるのは理由コードだけになる。
 *   どの日のどの欄が悪いのかを示すため、同じ規則をここにも置く。
 *
 * 【金額は円の整数】
 *   実費をその都度入れる運用。往復かどうかは金額に効かせず、根拠として残すだけ。
 *   「往復なら 2 倍」にすると、片道だけ割引がある区間で合わなくなる。
 */

import { divideAndRound } from '@/modules/shared/domain/integer-math'

import type { ExpenseStatus } from './expense'


/** 1 日ぶんの交通費。 */
export interface TransportRow {
  /** 'YYYY-MM-DD' */
  usedOn: string
  /** 円。0 なら「その日は入れない（既にあれば取り消す）」。 */
  amount: number
  /** 現場マスタの id。選ばなければ null。 */
  siteId: string | null
  /** 行き先。現場を選んだときは画面側で名前が入る。 */
  destination: string | null
  /** 区間（例: 新宿〜町田）。 */
  route: string | null
  roundTrip: boolean
}

/** 1 日の上限。桁の打ち間違いを止めるための値で、法律上の上限ではない。 */
export const MAX_TRANSPORT_AMOUNT = 100_000

/**
 * 領収書が無くても帳簿だけで仕入税額控除が認められる上限（公共交通機関特例）。
 *
 * これを超える交通費は領収書が要る。止めはしないが、入力時に注意を出す。
 * 税法の値であって会社ごとの設定ではないため、ここに定数として置く。
 */
export const RECEIPT_REQUIRED_OVER = 30_000

export interface TransportIssue {
  usedOn: string
  field: 'amount' | 'destination' | 'route'
  message: string
}

export interface TransportWarning {
  usedOn: string
  message: string
}

export interface TransportCheck {
  /** 保存してよい行（金額が 1 円以上のもの）。 */
  rows: TransportRow[]
  /** 取り消される行（金額が 0 のもの）。 */
  clearing: TransportRow[]
  issues: TransportIssue[]
  warnings: TransportWarning[]
}

/**
 * 画面から受け取った 1 か月ぶんを検証する。
 *
 * 金額が 0 の行は「入れない日」であって誤りではない。
 * ただし行き先だけ書いて金額を忘れた行は、入れ忘れとして拾う。
 */
export function checkTransportRows(rows: readonly TransportRow[]): TransportCheck {
  const issues: TransportIssue[] = []
  const warnings: TransportWarning[] = []
  const saving: TransportRow[] = []
  const clearing: TransportRow[] = []
  const seen = new Set<string>()

  for (const row of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.usedOn)) {
      issues.push({ usedOn: row.usedOn, field: 'amount', message: '日付が正しくありません。' })
      continue
    }

    // 同じ日が 2 行あると、どちらが正しいか決められない
    if (seen.has(row.usedOn)) {
      issues.push({
        usedOn: row.usedOn,
        field: 'amount',
        message: '同じ日が 2 行あります。1 日 1 行にまとめてください。',
      })
      continue
    }
    seen.add(row.usedOn)

    const hasDetail =
      row.siteId !== null ||
      (row.destination !== null && row.destination !== '') ||
      (row.route !== null && row.route !== '')

    if (row.amount <= 0) {
      // 行き先だけ書いて金額を忘れた日は、入れ忘れとして拾う
      if (hasDetail) {
        issues.push({
          usedOn: row.usedOn,
          field: 'amount',
          message: '行き先を入れた日は、金額も入れてください。',
        })
        continue
      }
      clearing.push(row)
      continue
    }

    if (!Number.isSafeInteger(row.amount)) {
      issues.push({ usedOn: row.usedOn, field: 'amount', message: '金額は整数で入力してください。' })
      continue
    }

    if (row.amount > MAX_TRANSPORT_AMOUNT) {
      issues.push({
        usedOn: row.usedOn,
        field: 'amount',
        message: `1 日の交通費が ${MAX_TRANSPORT_AMOUNT.toLocaleString('ja-JP')} 円を超えています。桁を確かめてください。`,
      })
      continue
    }

    // 区間は必須（金額の根拠。月末の集計で「どこからどこまで」を確かめるため。2026-10-13 利用者の指示）
    if (row.route === null || row.route.trim() === '') {
      issues.push({
        usedOn: row.usedOn,
        field: 'route',
        message: '区間を入れてください（例: 新宿〜町田）。金額の根拠として残します。',
      })
      continue
    }

    if (row.amount > RECEIPT_REQUIRED_OVER) {
      warnings.push({
        usedOn: row.usedOn,
        message: `${RECEIPT_REQUIRED_OVER.toLocaleString('ja-JP')} 円を超える交通費は領収書が必要です。経費の画面から領収書を添えて申請してください。`,
      })
    }

    saving.push(row)
  }

  return { rows: saving, clearing, issues, warnings }
}

/** その月の合計（保存される行だけ）。 */
export function transportTotal(rows: readonly TransportRow[]): number {
  return rows.reduce((sum, row) => sum + (row.amount > 0 ? row.amount : 0), 0)
}

/** 行き先の表示名。現場を選んでいればその名前、無ければ区間。 */
export function describeTransport(row: {
  destination: string | null
  route: string | null
}): string {
  if (row.destination !== null && row.destination !== '') return row.destination
  if (row.route !== null && row.route !== '') return row.route
  return '—'
}

// ---------------------------------------------------------------------------
// 月間の集計（実績の画面に出す）
// ---------------------------------------------------------------------------

/**
 * 集計に数える状態。申請済み・承認済み・精算中・精算済み。
 *
 * 下書き・差戻し・却下は数えない。まだ確定していない金額を混ぜると、
 * 「先月は交通費が多かった」のように見えて判断を誤らせるため。
 */
export const TRANSPORT_COUNTED_STATUSES = ['submitted', 'approved', 'awaiting_settlement', 'settled'] as const

export interface TransportAmountRow {
  payerMemberId: string | null
  amount: number
  status: string
}

export interface TransportMemberTotal {
  /** その月の交通費の合計（円） */
  total: number
  /** 数えた日数（交通費の行の数。1 日 1 行） */
  days: number
}

/** 人ごとに合計する。数えない状態の行と、立替者がメンバーでない行は除く。 */
export function summarizeTransportByMember(
  rows: readonly TransportAmountRow[],
): Map<string, TransportMemberTotal> {
  const counted = new Set<string>(TRANSPORT_COUNTED_STATUSES)
  const result = new Map<string, TransportMemberTotal>()
  for (const row of rows) {
    if (row.payerMemberId === null || !counted.has(row.status) || row.amount <= 0) continue
    const current = result.get(row.payerMemberId) ?? { total: 0, days: 0 }
    result.set(row.payerMemberId, { total: current.total + row.amount, days: current.days + 1 })
  }
  return result
}

/**
 * 稼働 1 日あたりの交通費（円、四捨五入）。
 *
 * 分母は実績の稼働日数（交通費を入れた日数ではない）。
 * 「1 日働くのに交通費がいくらかかっているか」を見るための数字のため。
 * 稼働日数が 0 なら出せないので null。
 */
export function transportPerWorkedDay(total: number, workedDays: number): number | null {
  if (workedDays <= 0) return null
  return divideAndRound(total, workedDays, 'round')
}

/**
 * 「領収書なし」を要確認として扱うか。
 *
 * 交通費（電車・バスの運賃）は領収書が無いのが普通なので、要確認にしない
 * （毎日届く交通費が全部「要確認」になると、本当に見るべきものが埋もれる）。
 * ただし 1 日 30,000 円を超える交通費は領収書が要るので、無ければ要確認にする。
 */
export function isReceiptMissing(expense: {
  hasReceipt: boolean
  isTransport: boolean
  amount: number
}): boolean {
  if (expense.hasReceipt) return false
  if (expense.isTransport) return expense.amount > RECEIPT_REQUIRED_OVER
  return true
}

/** カレンダーの 1 日ぶんの交通費の欄。 */
export interface CalendarTransportCell {
  date: string
  /** 入力された値（全角数字・カンマを含みうる）。 */
  amount: string
  /** 画面を開いたときの値。変わっていない日は保存しない。 */
  initial: string
  /** 区間（日ごと）。 */
  route: string
  /** 画面を開いたときの区間。 */
  initialRoute: string
  /** 申請済み以降で書き換えられない日。 */
  locked: boolean
}

export interface CalendarTransportPick {
  rows: Array<{ date: string; amount: number; route: string | null }>
  errors: string[]
}

/**
 * カレンダーで入れた交通費のうち、申請するものを選ぶ。
 *
 * - 申請できるのは今日までの日だけ（使っていない交通費を先に申請させない）
 * - 空欄・金額も区間も変わっていない日・申請済み以降の日は何もしない
 *   （空欄にしても消さない。消すときは交通費の画面で行う。誤って消える事故を防ぐため）
 * - 金額は 1 〜 100,000 円の整数。区間は必須
 */
export function pickCalendarTransport(
  cells: readonly CalendarTransportCell[],
  today: string,
): CalendarTransportPick {
  const rows: Array<{ date: string; amount: number; route: string | null }> = []
  const errors: string[] = []

  for (const cell of cells) {
    if (cell.locked) continue
    const raw = normalizeAmount(cell.amount)
    const route = cell.route.trim()
    const unchanged =
      raw === normalizeAmount(cell.initial) && route === cell.initialRoute.trim()
    if (raw === '' || unchanged) continue

    const label = `${Number(cell.date.slice(5, 7))}月${Number(cell.date.slice(8, 10))}日`
    if (cell.date > today) {
      errors.push(`${label}: まだ来ていない日の交通費は入れられません。`)
      continue
    }
    if (!/^\d+$/.test(raw)) {
      errors.push(`${label}: 交通費は数字で入れてください。`)
      continue
    }
    // 区間は金額とセットで必須（金額の根拠。月末の集計で確かめるため）
    if (route === '') {
      errors.push(`${label}: 区間を入れてください（例: 新宿〜町田）。`)
      continue
    }
    const amount = Number(raw)
    if (amount <= 0 || amount > MAX_TRANSPORT_AMOUNT) {
      errors.push(`${label}: 交通費は 1 〜 ${MAX_TRANSPORT_AMOUNT.toLocaleString('ja-JP')} 円で入れてください。`)
      continue
    }
    rows.push({ date: cell.date, amount, route: route === '' ? null : route })
  }

  return { rows, errors }
}

/** 全角数字を半角にし、カンマ・空白・「円」を取り除く。 */
function normalizeAmount(value: string): string {
  return value
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/[,，\s円]/g, '')
}

/** 月次集計の「交通費（社員別）」の 1 人ぶん。 */
export interface TransportPerson<T extends { amount: number; usedOn: string; route: string | null }> {
  payerMemberId: string | null
  total: number
  days: number
  /** 区間が入っていない日の数（根拠が欠けている行。月末に確かめる） */
  missingRoute: number
  rows: T[]
}

/**
 * 交通費を社員ごとにまとめる。並びは合計の多い順、各人の行は日付順。
 * 1 日 1 行の前提なので、日数は行の数と同じ。
 */
export function groupTransportByPerson<
  T extends { payerMemberId: string | null; amount: number; usedOn: string; route: string | null },
>(rows: readonly T[]): Array<TransportPerson<T>> {
  const byPerson = new Map<string | null, TransportPerson<T>>()
  for (const row of rows) {
    const current = byPerson.get(row.payerMemberId) ?? {
      payerMemberId: row.payerMemberId,
      total: 0,
      days: 0,
      missingRoute: 0,
      rows: [],
    }
    current.total += row.amount
    current.days += 1
    if (row.route === null || row.route.trim() === '') current.missingRoute += 1
    current.rows.push(row)
    byPerson.set(row.payerMemberId, current)
  }
  return [...byPerson.values()]
    .map((person) => ({
      ...person,
      rows: [...person.rows].sort((a, b) => a.usedOn.localeCompare(b.usedOn)),
    }))
    .sort((a, b) => b.total - a.total)
}

export interface TransportDayInput {
  amount: number
  status: ExpenseStatus
  route: string | null
}

export type PerformanceTransportField =
  | { kind: 'editable'; defaultAmount: string; defaultRoute: string }
  | { kind: 'locked'; amount: number; route: string; status: ExpenseStatus }

/**
 * 実績の登録画面（明細の下）に出す交通費の欄の中身を決める。
 *
 * - その日の交通費がまだ無い、または下書き・差戻しなら入力できる
 *   （初期値はその日の分、無ければ前回の分。毎日ほぼ同じ金額・区間のため）
 * - 申請済み・承認済みなどなら、金額と区間と状態を見せるだけ（直すのはカレンダー・管理者の差し戻し）
 */
export function performanceTransportField(
  today: TransportDayInput | null,
  previous: TransportDayInput | null,
): PerformanceTransportField {
  if (today !== null && today.status !== 'draft' && today.status !== 'returned') {
    return { kind: 'locked', amount: today.amount, route: today.route ?? '', status: today.status }
  }
  const source = today ?? previous
  return {
    kind: 'editable',
    defaultAmount: source === null ? '' : String(source.amount),
    defaultRoute: source?.route ?? '',
  }
}
