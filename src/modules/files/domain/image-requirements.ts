/**
 * 領収書画像の要件判定（電子帳簿保存法・スキャナ保存）。
 *
 * 【なぜアップロード時に拒否するか】
 *   後から「解像度が足りない」と分かっても撮り直せない（領収書を捨てている）。
 *   要件を満たさない画像が 1 枚でも混ざると、その期の保存全体が問われうる。
 *   したがって、受け取る前に止める。
 *
 * 【判定するもの / しないもの】
 *   する  : 解像度（200dpi 相当以上）、カラー撮影であること、階調と大きさの記録
 *   しない: 内容が「カラフルかどうか」
 *
 *   法令が求めるのは「カラーで読み取ること」であって「中身に色があること」ではない。
 *   黒インクのレシートをカラーで撮れば、見た目はほぼ白黒になるが、それは適合している。
 *
 * 【カラー判定を 2 段階で行う理由】
 *   チャンネル数だけでは足りないことが実測で分かった。
 *   グレースケール化した画像を JPEG/PNG で保存すると、
 *   多くの場合 3 チャンネル（sRGB）のまま出力される。
 *   つまり「白黒で撮ったのにカラーに見えるファイル」ができてしまう。
 *
 *   そこで、形式（チャンネル数・色空間）に加えて
 *   「色差がまったく無いか」（hasChroma）も見る。
 *   実際のカメラやスキャナは、紙の色味・照明・センサーノイズにより
 *   必ずわずかな色差を含む。全画素が厳密に R=G=B になるのは、
 *   白黒で撮ったか、後から彩度を落とした場合に限られる。
 *
 * ADR: docs/decisions/0004-ebook-scanner-storage.md
 */

/** 電子帳簿保存法（スキャナ保存）が求める最低解像度。 */
export const SCANNER_MIN_DPI = 200

const MM_PER_INCH = 25.4

/**
 * 書類のサイズ。
 *
 * 解像度は「1 インチあたりの画素数」なので、**書類の物理サイズが分からないと判定できない**。
 * 同じ 1000px でも、A4 なら低解像度、名刺なら十分な解像度になる。
 * そのため、アップロード時に書類サイズを選んでもらう。
 */
export const PAPER_SIZES = {
  a4: { label: 'A4（210×297mm）', widthMm: 210, heightMm: 297 },
  b5: { label: 'B5（182×257mm）', widthMm: 182, heightMm: 257 },
  a5: { label: 'A5（148×210mm）', widthMm: 148, heightMm: 210 },
  a6: { label: 'A6・はがき（105×148mm）', widthMm: 105, heightMm: 148 },
  receipt: { label: 'レシート（幅80mm・長さ200mmまで）', widthMm: 80, heightMm: 200 },
  business_card: { label: '名刺サイズ（91×55mm）', widthMm: 91, heightMm: 55 },
} as const

export type PaperSizeKey = keyof typeof PAPER_SIZES

export function isPaperSizeKey(value: unknown): value is PaperSizeKey {
  return typeof value === 'string' && value in PAPER_SIZES
}

/** 既定の書類サイズ。迷ったら A4 として判定する（最も厳しい）。 */
export const DEFAULT_PAPER_SIZE: PaperSizeKey = 'a4'

/** 画像から読み取った仕様。inspect.ts が実ファイルから作る。 */
export interface ImageSpec {
  widthPx: number
  heightPx: number
  /** 色チャンネル数。グレースケールは 1、RGB は 3、RGBA は 4。 */
  channels: number
  /** 色空間。sharp の metadata.space（'srgb' / 'b-w' / 'cmyk' など）。 */
  colorSpace: string | null
  /** 1 チャンネルあたりのビット数。24bit カラー = 8。 */
  bitsPerChannel: number
  /**
   * 色差を含むか。全画素が厳密に R=G=B なら false。
   * 判定できない場合（PDF など）は null。
   */
  hasChroma: boolean | null
}

export interface ScannerCheckInput {
  image: ImageSpec
  paperSize: PaperSizeKey
}

export type ScannerViolation =
  | { code: 'resolution_too_low'; requiredDpi: number; actualDpi: number; requiredPx: { width: number; height: number } }
  | { code: 'not_color'; colorSpace: string | null; channels: number }
  | { code: 'no_chroma' }
  | { code: 'insufficient_depth'; bitsPerChannel: number }
  | { code: 'invalid_dimensions' }

export interface ScannerCheckResult {
  ok: boolean
  /** 実効解像度（dpi）。書類サイズと画素数から算出する。 */
  effectiveDpi: number
  /** このサイズで必要な最低画素数。 */
  requiredPx: { width: number; height: number }
  violations: ScannerViolation[]
}

function mmToPx(mm: number, dpi: number): number {
  return Math.ceil((mm / MM_PER_INCH) * dpi)
}

/**
 * 実効解像度を求める。
 *
 * 縦横の向きは問わない（横向きに撮っても同じ書類）。
 * 長辺どうし・短辺どうしを突き合わせ、**厳しいほうの値**を採用する。
 */
export function calcEffectiveDpi(image: ImageSpec, paperSize: PaperSizeKey): number {
  const paper = PAPER_SIZES[paperSize]

  const imageLong = Math.max(image.widthPx, image.heightPx)
  const imageShort = Math.min(image.widthPx, image.heightPx)
  const paperLongMm = Math.max(paper.widthMm, paper.heightMm)
  const paperShortMm = Math.min(paper.widthMm, paper.heightMm)

  const dpiLong = imageLong / (paperLongMm / MM_PER_INCH)
  const dpiShort = imageShort / (paperShortMm / MM_PER_INCH)

  return Math.floor(Math.min(dpiLong, dpiShort))
}

/** この書類サイズで必要な最低画素数。 */
export function requiredPixels(paperSize: PaperSizeKey): { width: number; height: number } {
  const paper = PAPER_SIZES[paperSize]
  const longMm = Math.max(paper.widthMm, paper.heightMm)
  const shortMm = Math.min(paper.widthMm, paper.heightMm)

  return {
    width: mmToPx(shortMm, SCANNER_MIN_DPI),
    height: mmToPx(longMm, SCANNER_MIN_DPI),
  }
}

/** 形式としてカラーか（チャンネル数・色空間）。 */
function isColorFormat(image: ImageSpec): boolean {
  const space = image.colorSpace?.toLowerCase() ?? ''
  if (space === 'b-w' || space === 'grey' || space === 'gray' || space === 'greyscale') return false
  return image.channels >= 3
}

export function checkScannerRequirements(input: ScannerCheckInput): ScannerCheckResult {
  const { image, paperSize } = input
  const violations: ScannerViolation[] = []
  const required = requiredPixels(paperSize)

  if (image.widthPx <= 0 || image.heightPx <= 0) {
    return { ok: false, effectiveDpi: 0, requiredPx: required, violations: [{ code: 'invalid_dimensions' }] }
  }

  const effectiveDpi = calcEffectiveDpi(image, paperSize)

  if (effectiveDpi < SCANNER_MIN_DPI) {
    violations.push({
      code: 'resolution_too_low',
      requiredDpi: SCANNER_MIN_DPI,
      actualDpi: effectiveDpi,
      requiredPx: required,
    })
  }

  if (!isColorFormat(image)) {
    violations.push({ code: 'not_color', colorSpace: image.colorSpace, channels: image.channels })
  } else if (image.hasChroma === false) {
    // 形式は 3 チャンネルだが、色差がまったく無い。
    // 白黒で撮影したか、後から彩度を落とした画像。
    violations.push({ code: 'no_chroma' })
  }

  // 24bit カラー = 1 チャンネル 8bit 以上
  if (image.bitsPerChannel < 8) {
    violations.push({ code: 'insufficient_depth', bitsPerChannel: image.bitsPerChannel })
  }

  return { ok: violations.length === 0, effectiveDpi, requiredPx: required, violations }
}

/**
 * 違反理由を、利用者が次に何をすればよいか分かる日本語にする。
 */
export function describeViolation(violation: ScannerViolation, paperSize: PaperSizeKey): string {
  const paper = PAPER_SIZES[paperSize]

  switch (violation.code) {
    case 'resolution_too_low':
      return (
        `解像度が不足しています（${violation.actualDpi}dpi 相当）。` +
        `${paper.label} には ${violation.requiredPx.width}×${violation.requiredPx.height}px 以上が必要です。` +
        'スマホの「書類スキャン」機能を使うと、適切な解像度で撮影できます。'
      )
    case 'not_color':
      return (
        'カラーで撮影された画像が必要です。' +
        '白黒・グレースケールの設定になっていないか確認して、撮り直してください。'
      )
    case 'no_chroma':
      return (
        'この画像には色情報がまったく含まれていません（白黒で撮影されたか、彩度が落とされています）。' +
        'カメラやスキャナの設定をカラーに変えて、撮り直してください。'
      )
    case 'insufficient_depth':
      return `色の階調が不足しています（${violation.bitsPerChannel}bit）。カラーで撮り直してください。`
    case 'invalid_dimensions':
      return '画像のサイズを読み取れませんでした。別の形式で保存し直すか、撮り直してください。'
  }
}

// ---------------------------------------------------------------------------
// 入力期間の制限
// ---------------------------------------------------------------------------

/**
 * 使用日から申請までの日数を数える。
 *
 * 電子帳簿保存法（スキャナ保存）は「入力期間の制限」を求めている。
 * 超過しても申請自体は止めない（止めると経費が闇に消える）が、警告する。
 */
export interface InputPeriodResult {
  /** 使用日からの経過日数。使用日が不明なら null。 */
  elapsedDays: number | null
  /** 上限を超えているか。 */
  exceeded: boolean
  limitDays: number
}

export interface PlainDateLike {
  year: number
  month: number
  day: number
}

/** 1970-01-01 からの通算日数。暦日の差を取るためだけに使う。 */
function toDayNumber(date: PlainDateLike): number {
  // Date.UTC は暦の計算にのみ使い、時刻・タイムゾーンには依存しない
  return Math.floor(Date.UTC(date.year, date.month - 1, date.day) / 86_400_000)
}

export function checkInputPeriod(
  usedOn: PlainDateLike | null,
  submittedOn: PlainDateLike,
  limitDays: number,
): InputPeriodResult {
  if (usedOn === null) return { elapsedDays: null, exceeded: false, limitDays }

  const elapsedDays = toDayNumber(submittedOn) - toDayNumber(usedOn)

  return {
    elapsedDays,
    exceeded: elapsedDays > limitDays,
    limitDays,
  }
}

export function describeInputPeriod(result: InputPeriodResult): string | null {
  if (!result.exceeded || result.elapsedDays === null) return null

  return (
    `使用日から ${result.elapsedDays} 日が経過しています（上限 ${result.limitDays} 日）。` +
    '電子帳簿保存法の入力期間を超えているため、経理担当者に確認してください。'
  )
}
