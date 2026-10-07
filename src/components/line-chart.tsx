/**
 * 折れ線グラフ（サーバーで描画する SVG）。
 *
 * 【1 本だけを主役にする】
 *   人数ぶんの線を重ねると、7 人を超えたあたりで誰の線か分からなくなる。
 *   主役の線を 1 本（濃い色）、比較対象を点線のグレー 1 本にとどめる。
 *   個人を見比べたいときは、表のスパークラインで並べて見るほうが速い。
 *
 * 【軸は 1 本】
 *   両方の線を同じ上限で描く（sharedMax）。系列ごとに上限を変えると、
 *   「平均より上に見えるのに実は下」という読み違いが起きる。
 *
 * 【JavaScript を使わない】
 *   サーバーで SVG を返すので、読み込んだ瞬間に出る。
 *   値は <title> で読める（ブラウザ標準のツールチップ・読み上げ対応）。
 *   同じ数字は必ず近くの表にも出す。色や線を読まないと分からない作りにはしない。
 *
 * 【スマホ用に横長でない形も描いておく】
 *   SVG を幅 100% で伸び縮みさせると、中の文字も一緒に伸び縮みする。
 *   横 640 の絵をスマホの 330px に収めると倍率が約 0.5 になり、
 *   11px で書いた軸の数字が 6px ほどになって読めない。
 *   そこで、同じデータで横幅の違う 2 枚を描いておき、CSS でどちらか一方だけ出す。
 *   サーバーで描くので切り替えに JavaScript は要らず、絵は 1 枚ぶんしか見えない。
 */

import { plotLine, sharedMax, toPath, type ChartPoint } from '@/modules/performance/domain/chart'

export interface LineChartSeries {
  name: string
  points: readonly ChartPoint[]
  /** 比較用の線（点線・グレー）にするか。 */
  context?: boolean
}

const AXIS_LEFT = 36
const AXIS_RIGHT = 12

/** 広い画面用（横長）。 */
const WIDE_WIDTH = 640
/** スマホ用。画面の幅に近いので、文字がほぼ原寸で出る。 */
const NARROW_WIDTH = 330

function Plot({
  series,
  valueLabel,
  format,
  width,
  height,
  max,
  className,
}: {
  series: readonly LineChartSeries[]
  valueLabel: string
  format: (value: number) => string
  width: number
  height: number
  max: number
  className: string
}) {
  const geometries = series.map((item) => plotLine(item.points, { width, height, max }))
  const axis = geometries[0]
  if (axis === undefined) return null

  const labels = series[0]?.points.map((point) => point.label) ?? []
  const labelX = (index: number): number =>
    labels.length <= 1
      ? width / 2
      : AXIS_LEFT + ((width - AXIS_LEFT - AXIS_RIGHT) / (labels.length - 1)) * index

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      role="img"
      aria-label={`${valueLabel}の推移`}
      preserveAspectRatio="none"
    >
      {/* 目盛り線は背景として薄く。読むのは線であって罫線ではない */}
      {axis.gridLines.map((line) => (
        <g key={line.value}>
          <line
            x1={AXIS_LEFT}
            x2={width - AXIS_RIGHT}
            y1={line.y}
            y2={line.y}
            className="chart-grid"
            vectorEffect="non-scaling-stroke"
          />
          <text x={AXIS_LEFT - 4} y={line.y + 4} className="chart-axis" textAnchor="end">
            {format(line.value)}
          </text>
        </g>
      ))}

      {series.map((item, index) => {
        const geometry = geometries[index]
        if (geometry === undefined) return null
        const isContext = item.context === true

        return (
          <g key={item.name}>
            {geometry.segments.map((segment, segmentIndex) => (
              <path
                key={segmentIndex}
                d={toPath(segment)}
                className={isContext ? 'chart-line context' : 'chart-line'}
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {!isContext &&
              geometry.points.map((point) => (
                <circle key={point.label} cx={point.x} cy={point.y} r={5} className="chart-dot">
                  <title>{`${point.label} ${item.name}: ${format(point.value)}`}</title>
                </circle>
              ))}
          </g>
        )
      })}

      {/* 横軸は月だけ。すべての点に数字を書くと読めなくなる */}
      {labels.map((label, index) => (
        <text
          key={`${label}-${index}`}
          x={labelX(index)}
          y={height - 6}
          className="chart-axis"
          textAnchor="middle"
        >
          {label}
        </text>
      ))}
    </svg>
  )
}

export function LineChart({
  series,
  valueLabel,
  format = (value: number): string => String(value),
  height = 200,
}: {
  /** 主役の線を先に、比較の線を後に渡す。 */
  series: readonly LineChartSeries[]
  /** 縦軸が何の数字かの説明。 */
  valueLabel: string
  format?: (value: number) => string
  height?: number
}) {
  const hasValue = series.some((item) => item.points.some((point) => point.value !== null))

  if (!hasValue) {
    return <p className="muted">グラフに出せる実績がまだありません（{valueLabel}）。</p>
  }

  // 2 枚とも同じ上限で描く。画面の幅で目盛りが変わると、見比べたときに混乱する。
  const max = sharedMax(series.map((item) => item.points))
  const shared = { series, valueLabel, format, max }

  return (
    <figure className="chart">
      <Plot {...shared} width={WIDE_WIDTH} height={height} className="chart-wide" />
      {/* スマホでは縦に少し伸ばす。横が狭いぶん、線の上下の差が見えなくなるため */}
      <Plot {...shared} width={NARROW_WIDTH} height={height - 20} className="chart-narrow" />

      <figcaption className="muted">
        縦軸は{valueLabel}（0 からの目盛り）。実績が無い月は線が切れます。
        {series.length > 1 && (
          <>
            {' '}
            実線が <strong>{series[0]?.name}</strong>、点線が <strong>{series[1]?.name}</strong>。
          </>
        )}
      </figcaption>
    </figure>
  )
}

/**
 * 表の行に並べる小さな折れ線（スパークライン）。
 *
 * 【なぜ人ごとの線を 1 枚のグラフに重ねないか】
 *   人数が増えると線が絡まって、どれが誰か分からなくなる。
 *   行ごとに小さく並べれば、人数が何人でも形を比べられる。
 *   数字そのものは同じ行に出ているので、形だけ見えれば足りる。
 */
export function Sparkline({ points, label }: { points: readonly ChartPoint[]; label: string }) {
  const width = 96
  const height = 24
  const geometry = plotLine(points, {
    width,
    height,
    padding: { top: 4, right: 3, bottom: 4, left: 3 },
    gridCount: 1,
  })

  if (geometry.points.length === 0) {
    return <span className="muted">—</span>
  }

  const last = geometry.points[geometry.points.length - 1]

  return (
    <svg
      className="sparkline"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      preserveAspectRatio="none"
    >
      <title>{label}</title>
      {geometry.segments.map((segment, index) => (
        <path
          key={index}
          d={toPath(segment)}
          className="chart-line"
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {last !== undefined && <circle cx={last.x} cy={last.y} r={3} className="chart-dot" />}
    </svg>
  )
}
