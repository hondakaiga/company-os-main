/**
 * 実績の入力検証（純粋関数）。
 *
 * 【DB と同じ規則をここにも書く理由】
 *   最終的な判定は DB の app.save_performance_day() が行う（SQL 直叩きでも抜けない）。
 *   ただし DB まで行って弾かれると、画面に出せる情報が理由コードだけになる。
 *   どの行のどの項目が悪いのかを示すため、同じ規則を画面側にも置く。
 *
 * 【現在時刻をここで取らない】
 *   「今日」は呼び出し側が JST で求めて渡す（ドメイン層は Date.now を使わない）。
 */

import {
  PERFORMANCE_ITEMS,
  type CarrierItemUsage,
  type PerformanceCounts,
  type PerformanceItem,
} from './performance'

/** 1 明細の入力。 */
export interface EntryInput {
  carrierId: string
  siteId: string
  /** 発注元（取引先）。記録しない会社・選んでいないときは ''。 */
  clientId: string
  counts: PerformanceCounts
}

export interface DayInput {
  workDate: string
  worked: boolean
  note: string | null
  entries: EntryInput[]
}

/** 検証に必要なマスタの情報。 */
export interface ValidationContext {
  /** JST の今日（'YYYY-MM-DD'）。呼び出し側が渡す。 */
  today: string
  /** 本人が未提出の過去日を登録できる日数。DB の app.performance_submit_window_days() と一致させる。 */
  submitWindowDays: number
  /** 管理者として操作しているか（過去日の制限が外れる）。 */
  isAdmin: boolean
  /** 既存の記録を直しているか（新規登録とは制限が違う）。 */
  isEditing: boolean
  /** 現場 id → その現場のキャリア id。 */
  siteCarrier: ReadonlyMap<string, string>
  /** キャリア id → そのキャリアで使う項目。 */
  carrierUsage: ReadonlyMap<string, CarrierItemUsage>
  /**
   * クライアント（発注元）を記録する会社か（会社設定 performance_client_enabled）。
   * true なら明細ごとに必須。false なら入力されていても捨てる（DB も保存しない）。
   */
  clientRequired: boolean
}

export interface ValidationError {
  /** フォームの name（画面でその項目に印を付けるため）。 */
  field: string
  message: string
}

export type ValidationResult =
  | { ok: true; input: DayInput }
  | { ok: false; errors: ValidationError[] }

/**
 * 本人が未提出の過去日を登録できる日数。
 * DB の app.performance_submit_window_days() と一致させること。
 */
export const SUBMIT_WINDOW_DAYS = 3

export const MAX_ENTRIES_PER_DAY = 50
export const MAX_COUNT = 999

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 'YYYY-MM-DD' の差（日数）。a - b。 */
export function daysBetween(a: string, b: string): number | null {
  if (!DATE_PATTERN.test(a) || !DATE_PATTERN.test(b)) return null
  const left = Date.parse(`${a}T00:00:00Z`)
  const right = Date.parse(`${b}T00:00:00Z`)
  if (Number.isNaN(left) || Number.isNaN(right)) return null
  return Math.round((left - right) / 86_400_000)
}

/**
 * その日を今から登録・修正できるか。
 *
 * 編集（登録済みを直す）と新規登録（まだ出していない日を出す）は
 * リスクが違うので分けて判定する。
 *   編集     … 当日のみ本人。過去日は管理者のみ
 *   新規登録 … 3 日以内なら本人。それより前は管理者のみ
 */
export function checkEditableDate(
  workDate: string,
  context: Pick<ValidationContext, 'today' | 'submitWindowDays' | 'isAdmin' | 'isEditing'>,
): ValidationError | null {
  const diff = daysBetween(context.today, workDate)
  if (diff === null) {
    return { field: 'work_date', message: '使用日の形式が正しくありません。' }
  }

  if (diff < 0) {
    return { field: 'work_date', message: '未来の日付は登録できません。' }
  }

  if (context.isAdmin) return null

  if (context.isEditing) {
    if (diff > 0) {
      return {
        field: 'work_date',
        message: '登録済みの実績を修正できるのは当日のみです。過去の分は管理者に依頼してください。',
      }
    }
    return null
  }

  if (diff > context.submitWindowDays) {
    return {
      field: 'work_date',
      message: `${context.submitWindowDays} 日より前の実績は管理者のみ登録できます。管理者に依頼してください。`,
    }
  }

  return null
}

/** 1 明細を検証する。index は画面でどの行かを示すために使う。 */
function checkEntry(
  entry: EntryInput,
  index: number,
  context: Pick<ValidationContext, 'siteCarrier' | 'carrierUsage' | 'clientRequired'>,
): ValidationError[] {
  const errors: ValidationError[] = []
  const position = index + 1

  if (entry.carrierId === '') {
    errors.push({ field: `entries.${index}.carrier_id`, message: `実績 ${position}: キャリアを選んでください。` })
  }
  if (entry.siteId === '') {
    errors.push({ field: `entries.${index}.site_id`, message: `実績 ${position}: 現場を選んでください。` })
  }
  if (context.clientRequired && entry.clientId === '') {
    errors.push({ field: `entries.${index}.client_id`, message: `実績 ${position}: クライアントを選んでください。` })
  }

  if (errors.length > 0) return errors

  // 現場とキャリアの一致。DB の複合外部キーでも弾かれるが、
  // どの行が悪いのかを画面に出すためここでも見る。
  const siteCarrier = context.siteCarrier.get(entry.siteId)
  if (siteCarrier === undefined) {
    errors.push({ field: `entries.${index}.site_id`, message: `実績 ${position}: 現場が見つかりません。選び直してください。` })
    return errors
  }
  if (siteCarrier !== entry.carrierId) {
    errors.push({
      field: `entries.${index}.site_id`,
      message: `実績 ${position}: 選んだ現場とキャリアが一致していません。現場を選び直してください。`,
    })
    return errors
  }

  const usage = context.carrierUsage.get(entry.carrierId)
  if (usage === undefined) {
    errors.push({ field: `entries.${index}.carrier_id`, message: `実績 ${position}: キャリアが見つかりません。` })
    return errors
  }

  for (const item of PERFORMANCE_ITEMS) {
    const value = entry.counts[item]

    if (!Number.isInteger(value)) {
      errors.push({ field: `entries.${index}.${item}`, message: `実績 ${position}: 件数は整数で入力してください。` })
      continue
    }
    if (value < 0 || value > MAX_COUNT) {
      errors.push({
        field: `entries.${index}.${item}`,
        message: `実績 ${position}: 件数は 0 〜 ${MAX_COUNT} の範囲で入力してください。`,
      })
      continue
    }
    // そのキャリアで扱わない項目に件数が入っているのは入力ミス
    if (!usage[item] && value > 0) {
      errors.push({
        field: `entries.${index}.${item}`,
        message: `実績 ${position}: このキャリアでは扱わない項目に件数が入っています。`,
      })
    }
  }

  return errors
}

/** 1 日分の入力をまとめて検証する。 */
export function validateDayInput(input: DayInput, context: ValidationContext): ValidationResult {
  const errors: ValidationError[] = []

  const dateError = checkEditableDate(input.workDate, context)
  if (dateError !== null) errors.push(dateError)

  if (!input.worked && input.entries.length > 0) {
    errors.push({
      field: 'worked',
      message: '「稼働なし」で登録する場合、実績の明細は入力できません。',
    })
  }

  if (input.worked && input.entries.length > MAX_ENTRIES_PER_DAY) {
    errors.push({
      field: 'entries',
      message: `1 日に登録できる明細は ${MAX_ENTRIES_PER_DAY} 件までです。`,
    })
  }

  if (input.worked) {
    input.entries.forEach((entry, index) => {
      errors.push(...checkEntry(entry, index, context))
    })
  }

  if (errors.length > 0) return { ok: false, errors }

  return {
    ok: true,
    input: {
      ...input,
      // 稼働なしなら明細は捨てる（画面に残っていても保存しない）。
      // クライアントを記録しない会社では、クライアントの値も捨てる
      entries: input.worked
        ? input.entries.map((entry) =>
            context.clientRequired ? entry : { ...entry, clientId: '' },
          )
        : [],
      note: input.note === null || input.note.trim() === '' ? null : input.note.trim(),
    },
  }
}

/** 検証エラーを ActionResult の fieldErrors に変換する。 */
export function toFieldErrors(errors: readonly ValidationError[]): Record<string, string> {
  const result: Record<string, string> = {}
  for (const error of errors) {
    // 同じ項目に複数のエラーがある場合は最初のものを残す（画面が読みにくくなるため）
    result[error.field] ??= error.message
  }
  return result
}

/** 明細を DB 関数に渡す形（jsonb）へ変換する。 */
export function toEntriesJson(
  entries: readonly EntryInput[],
): Array<Record<string, string | number | null>> {
  return entries.map((entry) => {
    const row: Record<string, string | number | null> = {
      carrier_id: entry.carrierId,
      site_id: entry.siteId,
      // 記録しない会社・未選択は null（DB は会社設定を見て、必須なら client_required を返す）
      client_id: entry.clientId === '' ? null : entry.clientId,
    }
    for (const item of PERFORMANCE_ITEMS) {
      row[item] = entry.counts[item]
    }
    return row
  })
}

/** 明細の件数がすべて 0 か（「稼働したが成果なし」の明細を許すかの判断に使う）。 */
export function hasAnyCount(entry: EntryInput): boolean {
  return PERFORMANCE_ITEMS.some((item: PerformanceItem) => entry.counts[item] > 0)
}

/**
 * 本人がいま登録できる日のうち、まだ出していない日（新しい日から）（2026-11-01）。
 *
 * 「別の日の実績を登録」の行き先に使う。以前は日付を付けずに登録の画面を開いていたため、
 * 今日を出し終えた人が押すと、いつも今日（登録済み）が選ばれ「登録済み」で止まっていた。
 *
 * @param registered 登録済みの日（'YYYY-MM-DD'）
 */
export function openSubmitDates(
  today: string,
  registered: Iterable<string>,
  windowDays: number = SUBMIT_WINDOW_DAYS,
): string[] {
  if (!DATE_PATTERN.test(today)) return []
  const done = new Set(registered)
  const base = Date.parse(`${today}T00:00:00Z`)
  const open: string[] = []
  for (let back = 0; back <= windowDays; back += 1) {
    const date = new Date(base - back * 86_400_000).toISOString().slice(0, 10)
    if (!done.has(date)) open.push(date)
  }
  return open
}
