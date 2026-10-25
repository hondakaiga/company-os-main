/**
 * 給与明細書・賞与明細書・支払明細書の PDF（ADR 0021）。
 *
 * 【A4 1 枚に収める】（2026-10-25 利用者の指示）
 *   紙の給与明細と同じく、支給と控除を左右に並べ、合計を下の 1 段にまとめる。
 *   左右の表はそれぞれ独立した表で、各表の下に合計を付ける（行の高さをそろえないので、金額を取り違えない）。
 *   文字と行の高さは、A4 1 枚に収まるいちばん大きいものを選ぶ（下の PAYSLIP_FITS）。
 *   行が少ないふつうの明細は大きく、行が多い明細は小さくなる。
 *
 * 【書式は 2 つ】
 *   雇用（給与明細書・賞与明細書）: 勤怠（1 段）→ 支給 ｜ 控除（社会保険・税・そのほか）→ 合計の段
 *   業務委託（支払明細書）: 報酬（税抜）・消費税・立替経費 ｜ 差引 → 合計の段。支払先の登録番号を載せる
 *
 * 【ここでは内容を決めない】
 *   何を載せるかは domain/pdf-model.ts が決める。
 *   このファイルは受け取った文字列を並べるだけにする。
 *
 * 【字体は BIZ UDP ゴシック】（2026-10-25 利用者の指示「AI 感が強すぎるので Word で作成した時と同じ字体に」）
 *   Word の説明書は游ゴシックだが、游ゴシックは OS に付く有償の字体で、アプリに入れて配れない。
 *   Word・Windows に標準で入っていて、SIL Open Font License で配れる BIZ UDP ゴシック（モリサワ）を使う
 *   （利用者が選択）。assets/fonts に置き、next.config.ts の outputFileTracingIncludes で配布物に含めている。
 *   見た目も Word の書類に寄せ、表題の字の間隔と表の見出しの色を付けない（罫線だけ）。
 */

import 'server-only'

import path from 'node:path'

import { Document, Font, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer'

import type { ContractPdfModel, EmploymentPdfModel, PayslipPdfModel, PayslipPdfRow } from './domain/pdf-model'

const FONT_DIR = path.join(process.cwd(), 'assets', 'fonts')
const FAMILY = 'BIZUDPGothic'

let fontsRegistered = false

function registerFonts(): void {
  if (fontsRegistered) return

  Font.register({
    family: FAMILY,
    fonts: [
      { src: path.join(FONT_DIR, 'BIZUDPGothic-Regular.ttf'), fontWeight: 'normal' },
      { src: path.join(FONT_DIR, 'BIZUDPGothic-Bold.ttf'), fontWeight: 'bold' },
    ],
  })

  // 日本語には単語の区切りが無いため、既定のままだと長い項目名が折り返されず枠からはみ出す
  Font.registerHyphenationCallback((word) =>
    word.length <= 1 ? [word] : Array.from(word).flatMap((char) => [char, '']),
  )

  fontsRegistered = true
}

const INK = '#1f2933'
const LINE = '#9aa5b1'
const INK_SUB = '#3e4c59'

/**
 * 文字・余白の大きさ。scale = 1 が基準（本文 9pt）。
 *
 * 【行が少ない明細ほど大きく】（2026-10-25 利用者の指示「余白が多いので、小さく見えないように」）
 *   行数に関わらず同じ大きさだと、ふつうの明細（支給・控除が 5〜10 行）では下半分が空いてしまう。
 *   文字（scale）と行の高さ（padY）を大きい方から試し、A4 1 枚に収まるいちばん大きい組を使う（renderPayslipPdf）。
 */
interface Fit {
  /** 文字の倍率 */
  scale: number
  /** 表の行の上下の余白（pt） */
  padY: number
}

/** 大きい順。上ほど読みやすい。収まらなければ下へ進む */
export const PAYSLIP_FITS: readonly Fit[] = [
  { scale: 1.3, padY: 8 },
  { scale: 1.3, padY: 6.5 },
  { scale: 1.3, padY: 5 },
  { scale: 1.2, padY: 4.5 },
  { scale: 1.1, padY: 4 },
  { scale: 1.0, padY: 3.5 },
  { scale: 0.94, padY: 2.5 },
  { scale: 0.89, padY: 1.5 },
  { scale: 0.8, padY: 0.8 },
  { scale: 0.72, padY: 0.5 },
]

function makeStyles(k: number, longestSummary: number) {
  const pt = (value: number): number => Math.round(value * k * 100) / 100
  // 合計の段は横に 6 つ並ぶので、大きくしすぎると金額が折り返す（1,281,444円 が 2 行になる）。1.05 倍で止める。
  // 1,000 万円を超える金額（12,345,678円 で 11 文字）があるときは、さらに小さくして枠に収める
  const sk = Math.min(k, longestSummary >= 11 ? 0.86 : 1.05)
  const spt = (value: number): number => Math.round(value * sk * 100) / 100
  return StyleSheet.create({
    page: {
      fontFamily: FAMILY,
      color: INK,
      fontSize: pt(9),
      paddingTop: 30,
      paddingBottom: 30,
      paddingHorizontal: 34,
      lineHeight: 1.35,
    },
    title: { fontSize: pt(17), fontWeight: 'bold', textAlign: 'center', lineHeight: 1.4 },
    period: { fontSize: pt(10.5), textAlign: 'center', lineHeight: 1.4, marginBottom: pt(10) },
    meta: { position: 'absolute', top: 30, right: 34, fontSize: pt(8), textAlign: 'right' },
    headRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: pt(10) },
    recipient: { width: '50%' },
    recipientName: {
      fontSize: pt(12),
      fontWeight: 'bold',
      borderBottomWidth: 1,
      borderBottomColor: INK,
      paddingBottom: 2,
    },
    recipientSub: { fontSize: pt(8.5), marginTop: 2, color: INK_SUB },
    issuer: { width: '44%', fontSize: pt(8) },
    issuerName: { fontSize: pt(9.5), fontWeight: 'bold', marginBottom: 1 },

    sectionTitle: { fontWeight: 'bold', marginBottom: pt(2) },
    table: { borderTopWidth: 1, borderTopColor: INK },
    headerRow: { flexDirection: 'row', borderBottomWidth: 0.75, borderBottomColor: INK, color: INK_SUB },
    row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: LINE },
    groupRow: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: LINE, color: INK_SUB },
    subtotalRow: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: INK, fontWeight: 'bold' },
    colName: { width: '62%' },
    colAmount: { width: '38%', textAlign: 'right' },
    empty: { color: '#7b8794' },

    columns: { flexDirection: 'row', justifyContent: 'space-between', marginTop: pt(10) },
    column: { width: '48.5%' },

    // 勤怠（給与明細書の上の 1 段）
    attendance: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: INK, borderBottomWidth: 0.75, borderBottomColor: INK },
    attendanceCell: { flexGrow: 1, flexBasis: 0, borderRightWidth: 0.5, borderRightColor: LINE, paddingVertical: pt(3.5) },
    attendanceLast: { flexGrow: 1, flexBasis: 0, paddingVertical: pt(3.5) },
    attendanceLabel: { textAlign: 'center', color: INK_SUB },
    attendanceValue: { textAlign: 'center', fontWeight: 'bold' },

    // 合計の段（横に並べる。いちばん右が差引支給額・お支払額）
    summary: { flexDirection: 'row', marginTop: pt(14), borderWidth: 1, borderColor: INK },
    summaryCell: { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', borderRightWidth: 0.5, borderRightColor: LINE, paddingVertical: pt(5), paddingHorizontal: 5 },
    summaryLabel: { color: INK_SUB, fontSize: spt(8.6) },
    summaryValue: { textAlign: 'right', fontSize: spt(10.8), marginTop: pt(2) },
    summaryNet: { flexGrow: 1.5, flexShrink: 0, flexBasis: 'auto', paddingVertical: pt(5), paddingHorizontal: 7, borderLeftWidth: 1, borderLeftColor: INK },
    summaryNetLabel: { fontWeight: 'bold', fontSize: spt(9.5) },
    summaryNetValue: { textAlign: 'right', fontWeight: 'bold', fontSize: spt(15), marginTop: pt(1) },

    notes: { marginTop: pt(12), borderWidth: 0.5, borderColor: LINE, padding: pt(6), fontSize: pt(8) },
  })
}

type Styles = ReturnType<typeof makeStyles>

type Line = { kind: 'row'; row: PayslipPdfRow } | { kind: 'group'; title: string }

function Table({
  styles,
  title,
  lines,
  total,
  totalLabel,
  padY,
}: {
  styles: Styles
  title: string
  lines: Line[]
  total: string | null
  totalLabel: string
  padY: number
}) {
  const cell = { paddingVertical: padY, paddingHorizontal: 5 }
  return (
    <View>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.table}>
        <View style={styles.headerRow}>
          <Text style={[cell, styles.colName]}>項目</Text>
          <Text style={[cell, styles.colAmount]}>金額</Text>
        </View>
        {lines.length === 0 ? (
          <Text style={[cell, styles.empty]}>（なし）</Text>
        ) : (
          lines.map((line, index) =>
            line.kind === 'group' ? (
              <View key={`g-${line.title}-${index}`} style={styles.groupRow}>
                <Text style={[cell, styles.colName]}>〔{line.title}〕</Text>
              </View>
            ) : (
              <View key={`r-${line.row.name}-${index}`} style={styles.row}>
                <Text style={[cell, styles.colName]}>{line.row.name}</Text>
                <Text style={[cell, styles.colAmount]}>{line.row.amount}</Text>
              </View>
            ),
          )
        )}
        {total !== null && (
          <View style={styles.subtotalRow}>
            <Text style={[cell, styles.colName]}>{totalLabel}</Text>
            <Text style={[cell, styles.colAmount]}>{total}</Text>
          </View>
        )}
      </View>
    </View>
  )
}

const rowsOf = (rows: PayslipPdfRow[]): Line[] => rows.map((row) => ({ kind: 'row', row }))

function Header({ model, styles }: { model: PayslipPdfModel; styles: Styles }) {
  return (
    <>
      <Text style={styles.meta}>{model.payDateLine}</Text>

      <Text style={styles.title}>{model.title}</Text>
      <Text style={styles.period}>{model.period}</Text>

      <View style={styles.headRow}>
        <View style={styles.recipient}>
          <Text style={styles.recipientName}>{model.recipientLines[0]}</Text>
          {model.recipientLines.slice(1).map((line) => (
            <Text key={line} style={styles.recipientSub}>
              {line}
            </Text>
          ))}
        </View>

        <View style={styles.issuer}>
          {model.issuerLines.map((line, index) => (
            <Text key={`${line}-${index}`} style={index === 0 ? styles.issuerName : undefined}>
              {line}
            </Text>
          ))}
        </View>
      </View>
    </>
  )
}

function Summary({ model, styles }: { model: PayslipPdfModel; styles: Styles }) {
  return (
    <View style={styles.summary} wrap={false}>
      {model.summary.map((item) => (
        <View key={item.label} style={styles.summaryCell}>
          <Text style={styles.summaryLabel}>{item.label}</Text>
          <Text style={styles.summaryValue}>{item.value}</Text>
        </View>
      ))}
      <View style={styles.summaryNet}>
        <Text style={styles.summaryNetLabel}>{model.netLabel}</Text>
        <Text style={styles.summaryNetValue}>{model.netAmount}</Text>
      </View>
    </View>
  )
}

function Notes({ notes, styles }: { notes: string[]; styles: Styles }) {
  if (notes.length === 0) return null
  return (
    <View style={styles.notes} wrap={false}>
      {notes.map((note, index) => (
        // 和文と数字の間の半角空白で改行されると「7」と「日以内」が別の行に分かれるので、PDF では空白を詰める
        <Text key={`${note}-${index}`}>{note.replace(/(?<=[0-9%])\s+(?=[^\x00-\x7f])|(?<=[^\x00-\x7f])\s+(?=[0-9])/g, '')}</Text>
      ))}
    </View>
  )
}

/** 給与明細書・賞与明細書 */
function EmploymentBody({ model, styles, padY }: { model: EmploymentPdfModel; styles: Styles; padY: number }) {
  const deductionLines: Line[] = model.deductionGroups.flatMap((group) => [
    ...(model.deductionGroups.length > 1 ? [{ kind: 'group' as const, title: group.title }] : []),
    ...rowsOf(group.rows),
  ])
  return (
    <>
      {model.attendance.length > 0 && (
        <View wrap={false}>
          <Text style={styles.sectionTitle}>勤怠</Text>
          <View style={styles.attendance}>
            {model.attendance.map((item, index) => (
              <View
                key={item.label}
                style={index === model.attendance.length - 1 ? styles.attendanceLast : styles.attendanceCell}
              >
                <Text style={styles.attendanceLabel}>{item.label}</Text>
                <Text style={styles.attendanceValue}>{item.value}</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      <View style={styles.columns}>
        <View style={styles.column}>
          <Table styles={styles} title="支給" lines={rowsOf(model.earnings)} total={model.earningTotal} totalLabel="総支給額" padY={padY} />
        </View>
        <View style={styles.column}>
          <Table styles={styles} title="控除" lines={deductionLines} total={model.deductionTotal} totalLabel="控除合計" padY={padY} />
        </View>
      </View>

      <Summary model={model} styles={styles} />
    </>
  )
}

/** 支払明細書（業務委託） */
function ContractBody({ model, styles, padY }: { model: ContractPdfModel; styles: Styles; padY: number }) {
  const feeLines: Line[] = [
    ...rowsOf(model.fees),
    ...(model.taxLine === null
      ? []
      : rowsOf([{ name: '小計（税抜）', amount: model.feeSubtotal }, model.taxLine])),
  ]
  return (
    <>
      <View style={styles.columns}>
        <View style={styles.column}>
          <Table
            styles={styles}
            title="報酬"
            lines={feeLines}
            total={model.feeTotal}
            totalLabel={model.taxLine === null ? '報酬の合計' : '報酬の合計（税込）'}
            padY={padY}
          />
          {model.expenses.length > 0 && (
            <View style={{ marginTop: 8 }}>
              <Table styles={styles} title="立替経費" lines={rowsOf(model.expenses)} total={model.expenseTotal} totalLabel="合計" padY={padY} />
            </View>
          )}
        </View>
        <View style={styles.column}>
          <Table styles={styles} title="差引" lines={rowsOf(model.withholdings)} total={model.deductionTotal} totalLabel="差引の合計" padY={padY} />
        </View>
      </View>
      <Summary model={model} styles={styles} />
    </>
  )
}

/** 縦に並ぶ表の行の数（左右の多い方）。最初に試す大きさの目安にする */
export function payslipRowCount(model: PayslipPdfModel): number {
  return model.format === 'employment'
    ? Math.max(
        model.earnings.length,
        model.deductionGroups.reduce((sum, group) => sum + group.rows.length + (model.deductionGroups.length > 1 ? 1 : 0), 0),
      )
    : Math.max(
        model.fees.length + (model.taxLine === null ? 0 : 2) + (model.expenses.length > 0 ? model.expenses.length + 4 : 0),
        model.withholdings.length,
      )
}

/** 最初に試す大きさ（行数から。収まらなければ小さい方へ進む） */
export function firstFitIndex(rowCount: number): number {
  if (rowCount <= 8) return 0
  if (rowCount <= 10) return 1
  if (rowCount <= 12) return 2
  if (rowCount <= 15) return 3
  if (rowCount <= 18) return 4
  if (rowCount <= 22) return 5
  if (rowCount <= 27) return 6
  return 7
}

function PayslipDocument({ model, fit }: { model: PayslipPdfModel; fit: Fit }) {
  const longest = Math.max(model.netAmount.length, ...model.summary.map((item) => item.value.length))
  const styles = makeStyles(fit.scale, longest)
  return (
    <Document title={`${model.title} ${model.period}`} language="ja">
      <Page size="A4" style={styles.page}>
        <Header model={model} styles={styles} />
        {model.format === 'employment' ? (
          <EmploymentBody model={model} styles={styles} padY={fit.padY} />
        ) : (
          <ContractBody model={model} styles={styles} padY={fit.padY} />
        )}
        <Notes notes={model.notes} styles={styles} />
      </Page>
    </Document>
  )
}

export function pageCountOf(pdf: Buffer): number {
  return (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length
}

/**
 * PDF を作る。A4 1 枚に収まる、いちばん大きい文字・行の高さを使う。
 * 行数から当たりを付けて作り、2 枚になったら 1 段小さくして作り直す（多くは 1〜2 回で決まる）。
 */
export async function renderPayslipPdf(model: PayslipPdfModel): Promise<Buffer> {
  registerFonts()
  const render = (index: number): Promise<Buffer> =>
    renderToBuffer(<PayslipDocument model={model} fit={PAYSLIP_FITS[index]!} />)

  let index = firstFitIndex(payslipRowCount(model))
  let pdf = await render(index)

  if (pageCountOf(pdf) <= 1) {
    // 当たりより大きくても収まるなら、大きい方を使う（勤怠の段が無い賞与などは行数の割に余る）
    while (index > 0) {
      const larger = await render(index - 1)
      if (pageCountOf(larger) > 1) break
      index -= 1
      pdf = larger
    }
    return pdf
  }

  // 2 枚になったら、1 枚に収まるまで小さくする
  while (index < PAYSLIP_FITS.length - 1) {
    index += 1
    pdf = await render(index)
    if (pageCountOf(pdf) <= 1) return pdf
  }
  return pdf
}
