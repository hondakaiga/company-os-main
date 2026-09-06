/**
 * 金額計算のための整数演算ユーティリティ。
 *
 * 【なぜ浮動小数点を使わないか】
 * 消費税の端数処理に `ceil` を使う場合、`3333 * 0.08` のような浮動小数点演算の
 * 誤差が結果を 1 円ずらす可能性がある。現実的な金額範囲では実測上差が出ないことを
 * 確認しているが（tests/unit/integer-math.test.ts のリグレッションテスト参照）、
 * 将来の税率追加や金額拡大で保証が崩れるため、金額に関わる除算はすべてこの
 * モジュールの整数演算を経由する。
 *
 * このファイルは純粋関数のみを置く。DB・設定・会社固有の値を参照してはならない。
 */

export type RoundMode = 'ceil' | 'floor' | 'round'

/**
 * 整数除算の商を、浮動小数点の誤差なしに求める。
 *
 * `Math.floor(n / d)` は n/d が数学的にちょうど整数でも
 * 浮動小数点表現の都合で 1 小さい値を返しうるため、商を補正する。
 *
 * @param n 被除数（整数）
 * @param d 除数（正の整数）
 * @returns n / d を下方向に丸めた整数（floor division）
 */
function floorDiv(n: number, d: number): number {
  if (!Number.isInteger(n)) throw new RangeError(`floorDiv: n must be an integer (got ${n})`)
  if (!Number.isInteger(d) || d <= 0) {
    throw new RangeError(`floorDiv: d must be a positive integer (got ${d})`)
  }

  let q = Math.floor(n / d)
  // 浮動小数点の丸め誤差を補正する（高々 1 ステップで収束する）
  while (q * d > n) q -= 1
  while ((q + 1) * d <= n) q += 1
  return q
}

/**
 * n / d を指定モードで丸めた整数を返す。誤差なしの整数演算で計算する。
 *
 * 負の値（値引き行など）に対する挙動:
 *   - `floor` : 数学的な床関数（-1.5 → -2）
 *   - `ceil`  : 数学的な天井関数（-1.5 → -1）
 *   - `round` : 0.5 は常に大きい方へ（-0.5 → 0）。いわゆる round-half-up。
 *
 * @param n 被除数（整数）
 * @param d 除数（正の整数）
 * @param mode 丸めモード
 */
export function divideAndRound(n: number, d: number, mode: RoundMode): number {
  const q = floorDiv(n, d)
  const r = n - q * d // 0 <= r < d が保証される

  if (r === 0) return q

  switch (mode) {
    case 'floor':
      return q
    case 'ceil':
      return q + 1
    case 'round':
      // r * 2 >= d のとき切り上げ（round-half-up）
      return r * 2 >= d ? q + 1 : q
  }
}

/**
 * 数量 × 単価の行金額を求める。
 *
 * 数量は小数を許容するが、`QUANTITY_SCALE` の桁数までとする。
 * 内部でスケーリングして整数演算に落とすことで、
 * `1.1 * 3 = 3.3000000000000003` のような誤差の混入を防ぐ。
 *
 * 行金額は要件どおり `floor`（切り捨て）で固定する。
 * 端数処理の会社設定（tax_round）は消費税額にのみ適用され、行金額には適用しない。
 */
export const QUANTITY_SCALE = 1000 // 数量は小数第3位まで

export function calcLineAmount(quantity: number, unitPrice: number): number {
  if (!Number.isFinite(quantity)) throw new RangeError(`calcLineAmount: invalid quantity ${quantity}`)
  if (!Number.isInteger(unitPrice)) {
    throw new RangeError(`calcLineAmount: unitPrice must be an integer (got ${unitPrice})`)
  }

  const scaled = Math.round(quantity * QUANTITY_SCALE)
  if (Math.abs(scaled / QUANTITY_SCALE - quantity) > 1e-9) {
    throw new RangeError(
      `calcLineAmount: quantity must have at most 3 decimal places (got ${quantity})`,
    )
  }

  // floor(quantity * unitPrice) を整数演算で求める
  return divideAndRound(scaled * unitPrice, QUANTITY_SCALE, 'floor')
}

/** 安全に扱える整数の範囲に収まっているかを検証する。 */
export function assertSafeAmount(value: number, label = 'amount'): number {
  if (!Number.isInteger(value)) {
    throw new RangeError(`${label} must be an integer (got ${value})`)
  }
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} exceeds the safe integer range (got ${value})`)
  }
  return value
}
