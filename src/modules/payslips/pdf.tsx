/**
 * 給与明細書・賞与明細書・支払明細書の PDF（ADR 0021）。
 *
 * 【A4 1 枚に収める】（2026-10-25 利用者の指示）
 *   紙の給与明細と同じく、支給と控除を左右に並べ、合計を下の 1 段にまとめる。
 *   左右の表はそれぞれ独立した表で、各表の下に合計を付ける（行の高さをそろえないので、金額を取り違えない）。
 *   行が多い明細は、文字と行の高さを小さくして 1 枚に収める（下の density）。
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

const styles = StyleSheet.create({
  page: {
    fontFamily: FAMILY,
    color: INK,
    paddingTop: 30,
    paddingBottom: 30,
    paddingHorizontal: 34,
    lineHeight: 1.35,
  },
  title: { fontSize: 17, fontWeight: 'bold', textAlign: 'center', lineHeight: 1.4 },
  period: { fontSize: 10.5, textAlign: 'center', lineHeight: 1.4, marginBottom: 10 },
  meta: { position: 'absolute', top: 30, right: 34, fontSize: 8, textAlign: 'right' },
  headRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 },
  recipient: { width: '50%' },
  recipientName: {
    fontSize: 12,
    fontWeight: 'bold',
    borderBottomWidth: 1,
    borderBottomColor: INK,
    paddingBottom: 2,
  },
  recipientSub: { fontSize: 8.5, marginTop: 2, color: INK_SUB },
  issuer: { width: '44%', fontSize: 8 },
  issuerName: { fontSize: 9.5, fontWeight: 'bold', marginBottom: 1 },

  sectionTitle: { fontWeight: 'bold', marginBottom: 2 },
  table: { borderTopWidth: 1, borderTopColor: INK },
  headerRow: { flexDirection: 'row', borderBottomWidth: 0.75, borderBottomColor: INK, color: INK_SUB },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: LINE },
  groupRow: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: LINE, color: INK_SUB },
  subtotalRow: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: INK, fontWeight: 'bold' },
  colName: { width: '62%' },
  colAmount: { width: '38%', textAlign: 'right' },
  empty: { color: '#7b8794' },

  columns: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
  column: { width: '48.5%' },

  // 勤怠（給与明細書の上の 1 段）
  attendance: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: INK, borderBottomWidth: 0.75, borderBottomColor: INK },
  attendanceCell: { flexGrow: 1, flexBasis: 0, borderRightWidth: 0.5, borderRightColor: LINE, paddingVertical: 3 },
  attendanceLast: { flexGrow: 1, flexBasis: 0, paddingVertical: 3 },
  attendanceLabel: { textAlign: 'center', color: INK_SUB },
  attendanceValue: { textAlign: 'center', fontWeight: 'bold' },

  // 合計の段（横に並べる。いちばん右が差引支給額・お支払額）
  summary: { flexDirection: 'row', marginTop: 12, borderWidth: 1, borderColor: INK },
  summaryCell: { flexGrow: 1, flexBasis: 0, borderRightWidth: 0.5, borderRightColor: LINE, paddingVertical: 4, paddingHorizontal: 6 },
  summaryLabel: { color: INK_SUB, fontSize: 8 },
  summaryValue: { textAlign: 'right', fontSize: 10 },
  summaryNet: { flexGrow: 1.4, flexBasis: 0, paddingVertical: 4, paddingHorizontal: 8, borderLeftWidth: 1, borderLeftColor: INK },
  summaryNetLabel: { fontWeight: 'bold', fontSize: 9 },
  summaryNetValue: { textAlign: 'right', fontWeight: 'bold', fontSize: 14 },

  notes: { marginTop: 10, borderWidth: 0.5, borderColor: LINE, padding: 5, fontSize: 7.5 },
  footer: { position: 'absolute', bottom: 14, left: 34, right: 34, fontSize: 7, color: '#7b8794', textAlign: 'right' },
})

/** 行が多いほど文字と行の高さを小さくして、A4 1 枚に収める */
function density(rowCount: number): { fontSize: number; padY: number } {
  if (rowCount <= 16) return { fontSize: 9, padY: 3.5 }
  if (rowCount <= 24) return { fontSize: 8.5, padY: 2.5 }
  if (rowCount <= 32) return { fontSize: 8, padY: 1.5 }
  return { fontSize: 7, padY: 0.8 }
}

type Line = { kind: 'row'; row: PayslipPdfRow } | { kind: 'group'; title: string }

function Table({
  title,
  lines,
  total,
  totalLabel,
  padY,
}: {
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

function Header({ model }: { model: PayslipPdfModel }) {
  return (
    <>
      <Text style={styles.meta}>
        {model.slipNumber === null ? model.payDateLine : `${model.slipNumber}\n${model.payDateLine}`}
      </Text>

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

function Summary({ model }: { model: PayslipPdfModel }) {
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

function Notes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null
  return (
    <View style={styles.notes} wrap={false}>
      {notes.map((note, index) => (
        <Text key={`${note}-${index}`}>{note}</Text>
      ))}
    </View>
  )
}

/** 給与明細書・賞与明細書 */
function EmploymentBody({ model }: { model: EmploymentPdfModel }) {
  const deductionLines: Line[] = model.deductionGroups.flatMap((group) => [
    ...(model.deductionGroups.length > 1 ? [{ kind: 'group' as const, title: group.title }] : []),
    ...rowsOf(group.rows),
  ])
  const { padY } = density(Math.max(model.earnings.length, deductionLines.length))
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
          <Table title="支給" lines={rowsOf(model.earnings)} total={model.earningTotal} totalLabel="総支給額" padY={padY} />
        </View>
        <View style={styles.column}>
          <Table title="控除" lines={deductionLines} total={model.deductionTotal} totalLabel="控除合計" padY={padY} />
        </View>
      </View>

      <Summary model={model} />
    </>
  )
}

/** 支払明細書（業務委託） */
function ContractBody({ model }: { model: ContractPdfModel }) {
  const feeLines: Line[] = [
    ...rowsOf(model.fees),
    ...(model.taxLine === null
      ? []
      : rowsOf([{ name: '小計（税抜）', amount: model.feeSubtotal }, model.taxLine])),
  ]
  const { padY } = density(Math.max(feeLines.length + model.expenses.length + 2, model.withholdings.length))
  return (
    <>
      <View style={styles.columns}>
        <View style={styles.column}>
          <Table
            title="報酬"
            lines={feeLines}
            total={model.feeTotal}
            totalLabel={model.taxLine === null ? '報酬の合計' : '報酬の合計（税込）'}
            padY={padY}
          />
          {model.expenses.length > 0 && (
            <View style={{ marginTop: 8 }}>
              <Table title="立替経費" lines={rowsOf(model.expenses)} total={model.expenseTotal} totalLabel="合計" padY={padY} />
            </View>
          )}
        </View>
        <View style={styles.column}>
          <Table title="差引" lines={rowsOf(model.withholdings)} total={model.deductionTotal} totalLabel="差引の合計" padY={padY} />
        </View>
      </View>
      <Summary model={model} />
    </>
  )
}

function rowCountOf(model: PayslipPdfModel): number {
  return model.format === 'employment'
    ? Math.max(model.earnings.length, model.deductionGroups.reduce((sum, group) => sum + group.rows.length + 1, 0))
    : Math.max(model.fees.length + model.expenses.length + 4, model.withholdings.length)
}

function PayslipDocument({ model }: { model: PayslipPdfModel }) {
  const { fontSize } = density(rowCountOf(model))
  return (
    <Document title={model.slipNumber === null ? model.title : `${model.title} ${model.slipNumber}`} language="ja">
      <Page size="A4" style={[styles.page, { fontSize }]}>
        <Header model={model} />
        {model.format === 'employment' ? <EmploymentBody model={model} /> : <ContractBody model={model} />}
        <Notes notes={model.notes} />
      </Page>
    </Document>
  )
}

export async function renderPayslipPdf(model: PayslipPdfModel): Promise<Buffer> {
  registerFonts()
  return renderToBuffer(<PayslipDocument model={model} />)
}
