/**
 * 折れ線グラフの座標計算（純粋関数）。
 *
 * 【なぜドメイン層に置くか】
 *   「値 → 座標」は計算であって描画ではない。ここに置けば単体テストで固定でき、
 *   軸の向き（SVG は y が下向き）を取り違えてグラフが上下逆になる事故を防げる。
 *   JSX 側は、ここが返した座標をそのまま線にするだけにする。
 *
 * 【ライブラリを入れない理由】
 *   グラフのために依存を 1 つ増やすと、顧客ごとの環境でそのバージョン差が
 *   そのまま障害になる。折れ線 1 種類なら SVG を直接書いたほうが小さく、
 *   サーバーで描画できるぶん表示も速い（JS が無くても出る）。
 *
 * 【値が無い月の扱い】
 *   運用を始める前の月は実績が無い。0 として描くと「成果が 0 だった月」に見える。
 *   null のまま受け取り、線を切る（点も打たない）。
 */

/** グラフの 1 点。value が null の月は線を切る。 */
export interface ChartPoint {
  label: string
  value: number | null
}

export interface PlottedPoint {
  label: string
  value: number
  x: number
  y: number
}

/** 線の 1 区間（null で切れた前後は別の区間になる）。 */
export interface PlottedSegment {
  points: PlottedPoint[]
}

export interface ChartGeometry {
  width: number
  height: number
  /** 値がある点（丸を打つ位置）。 */
  points: PlottedPoint[]
  /** 線を引く区間。null で切れるため複数になりうる。 */
  segments: PlottedSegment[]
  /** 横罫線の y 座標と、その値。 */
  gridLines: Array<{ y: number; value: number }>
  /** 目盛りの上限（切りの良い値に丸めたもの）。 */
  max: number
}

export interface ChartOptions {
  width?: number
  height?: number
  /** 上下左右の余白。文字が切れないぶんだけ取る。 */
  padding?: { top: number; right: number; bottom: number; left: number }
  /** 横罫線の本数（0 を含む）。 */
  gridCount?: number
  /**
   * 目盛りの上限を外から与える。
   *
   * 複数の線を重ねるときは、全系列の最大値から求めた同じ上限を渡す。
   * 系列ごとに上限を計算すると、軸が 2 本あるのと同じことになり、
   * 「平均より上に見えるのに実は下」という読み違いが起きる。
   */
  max?: number
}

const DEFAULTS = {
  width: 640,
  height: 200,
  padding: { top: 12, right: 12, bottom: 24, left: 36 },
  // niceMax が 1・2・5 の刻みを返すので、2 等分なら目盛りも切りの良い数字になる
  // （3 等分にすると 1.7・3.3 のような読みにくい目盛りが並ぶ）
  gridCount: 2,
}

/**
 * 目盛りの上限を切りの良い値にする。
 *
 * 実測の最大値をそのまま上限にすると、最大の点が必ず枠の天井に貼り付き、
 * 「振り切れている」ように見える。1・2・5 の刻みに繰り上げて余白を作る。
 */
export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1

  const exponent = Math.floor(Math.log10(value))
  const base = 10 ** exponent
  const normalised = value / base

  const step = normalised <= 1 ? 1 : normalised <= 2 ? 2 : normalised <= 5 ? 5 : 10
  return step * base
}

/**
 * 点の並びを SVG の座標にする。
 *
 * 【y 軸は必ず 0 から】
 *   最小値を下端にすると、わずかな差が急な山に見える。
 *   生産性も件数も「0 からどれだけあるか」で読む数字なので、下端は 0 で固定する。
 */
export function plotLine(points: readonly ChartPoint[], options: ChartOptions = {}): ChartGeometry {
  const width = options.width ?? DEFAULTS.width
  const height = options.height ?? DEFAULTS.height
  const padding = options.padding ?? DEFAULTS.padding
  const gridCount = options.gridCount ?? DEFAULTS.gridCount

  const innerWidth = Math.max(1, width - padding.left - padding.right)
  const innerHeight = Math.max(1, height - padding.top - padding.bottom)

  const values = points.map((point) => point.value).filter((value): value is number => value !== null)
  const max =
    options.max !== undefined && options.max > 0
      ? options.max
      : niceMax(values.length === 0 ? 0 : Math.max(...values))

  // 点が 1 つだけのときに 0 で割らない。中央に置く。
  const stepX = points.length <= 1 ? 0 : innerWidth / (points.length - 1)
  const xOf = (index: number): number =>
    points.length <= 1 ? padding.left + innerWidth / 2 : padding.left + stepX * index
  const yOf = (value: number): number => padding.top + innerHeight - (value / max) * innerHeight

  const plotted: PlottedPoint[] = []
  const segments: PlottedSegment[] = []
  let current: PlottedPoint[] = []

  points.forEach((point, index) => {
    if (point.value === null) {
      // 実績が無い月。ここで線を切る。
      if (current.length > 0) segments.push({ points: current })
      current = []
      return
    }

    const plottedPoint: PlottedPoint = {
      label: point.label,
      value: point.value,
      x: xOf(index),
      y: yOf(point.value),
    }
    plotted.push(plottedPoint)
    current.push(plottedPoint)
  })

  if (current.length > 0) segments.push({ points: current })

  const gridLines = Array.from({ length: gridCount + 1 }, (_, index) => {
    const value = (max / gridCount) * index
    return { y: yOf(value), value }
  })

  return { width, height, points: plotted, segments, gridLines, max }
}

/** 区間を SVG の path にする（点が 1 つだけの区間は線を引かない）。 */
export function toPath(segment: PlottedSegment): string {
  return segment.points
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${round(point.x)} ${round(point.y)}`)
    .join(' ')
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 複数の系列で共有する目盛りの上限を求める。
 *
 * 軸を 1 本に保つための関数。すべての線を同じ物差しで読ませる。
 */
export function sharedMax(seriesList: ReadonlyArray<readonly ChartPoint[]>): number {
  const values = seriesList
    .flat()
    .map((point) => point.value)
    .filter((value): value is number => value !== null)

  return niceMax(values.length === 0 ? 0 : Math.max(...values))
}
