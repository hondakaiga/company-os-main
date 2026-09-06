/**
 * 請求書番号の組み立て。
 *
 * 形式: {prefix}-{年}-{4桁連番}   例: Vertex-2026-0001
 *
 * 【採番そのものはここでは行わない】
 *   連番の払い出しは DB の単一 UPDATE ... RETURNING で原子的に行う
 *   （supabase/migrations の app.next_invoice_number を参照）。
 *   このモジュールは払い出された数値を書式に整えるだけの純粋関数を提供する。
 *
 * 【会社固有情報を持たない】
 *   prefix は organization_settings.invoice_number_prefix から渡される。
 */

/** 連番のゼロ埋め桁数。 */
export const SEQUENCE_DIGITS = 4

export interface InvoiceNumberParts {
  prefix: string
  year: number
  sequence: number
}

/** prefix に使用できる文字。ファイル名にも使うため記号を制限する。 */
const PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/

export function isValidPrefix(prefix: string): boolean {
  return PREFIX_PATTERN.test(prefix)
}

/**
 * 請求書番号を組み立てる。
 *
 * @throws prefix が不正、または連番が桁数を超える場合
 */
export function formatInvoiceNumber({ prefix, year, sequence }: InvoiceNumberParts): string {
  if (!isValidPrefix(prefix)) {
    throw new RangeError(
      `invoice number prefix must match ${PREFIX_PATTERN} (got ${JSON.stringify(prefix)})`,
    )
  }
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new RangeError(`invoice number year must be a 4-digit year (got ${year})`)
  }
  if (!Number.isInteger(sequence) || sequence < 1) {
    throw new RangeError(`invoice number sequence must be a positive integer (got ${sequence})`)
  }

  const maxSequence = 10 ** SEQUENCE_DIGITS - 1
  if (sequence > maxSequence) {
    // 年間 9999 通を超えた場合。運用上は起こりにくいが、
    // 黙って桁が増えると既存番号との整合が崩れるため明示的に失敗させる。
    throw new RangeError(
      `invoice number sequence exceeded ${maxSequence} for year ${year}; ` +
        'increase SEQUENCE_DIGITS and migrate existing numbers before continuing',
    )
  }

  return `${prefix}-${year}-${String(sequence).padStart(SEQUENCE_DIGITS, '0')}`
}

/** 請求書番号を分解する。形式が違う場合は null。 */
export function parseInvoiceNumber(value: string): InvoiceNumberParts | null {
  const match = /^([A-Za-z0-9][A-Za-z0-9_-]{0,31})-(\d{4})-(\d{4,})$/.exec(value)
  if (!match) return null

  return {
    prefix: match[1]!,
    year: Number(match[2]),
    sequence: Number(match[3]),
  }
}
