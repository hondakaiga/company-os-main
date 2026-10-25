/**
 * 給与明細書・賞与明細書・支払明細書の PDF（ADR 0021）。
 *
 * 【書式は 2 つ】
 *   雇用（給与明細書・賞与明細書）: 勤怠 → 支給 → 控除（社会保険・税・そのほか）→ 合計
 *   業務委託（支払明細書）: 報酬（税抜）・消費税 → 立替経費 → 差引 → お支払額。支払先の登録番号を載せる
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
 *
 * 【支給と控除を左右に並べない】
 *   紙の給与明細は横に並べる形が多いが、項目数が左右で違うと行がずれて
 *   どの金額がどちらの合計に入るのか分からなくなる。
 *   上下に積み、それぞれに小計を付ける。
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
    fontSize: 9,
    color: INK,
    paddingTop: 36,
    paddingBottom: 40,
    paddingHorizontal: 40,
    lineHeight: 1.45,
  },
  // 【表題と対象月が重ならないようにする】
  //   Noto Sans JP は文字の上下に大きな余白を持つため、
  //   lineHeight を指定しないと 20pt の見出しの行が詰まり、次の行に重なる。
  //   変えたら必ず書き出して見ること。
  //     PAYSLIP_PDF_OUT=/tmp/a.pdf npx vitest run tests/integration/payslip-pdf.test.ts
  //     pdftoppm -png -r 110 /tmp/a.pdf /tmp/a
  title: {
    fontSize: 18,
    fontWeight: 'bold',
    textAlign: 'center',
    lineHeight: 1.4,
    marginBottom: 2,
  },
  period: { fontSize: 11, textAlign: 'center', lineHeight: 1.4, marginBottom: 14 },
  meta: { position: 'absolute', top: 36, right: 40, fontSize: 8.5, textAlign: 'right' },
  headRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 },
  recipient: { width: '52%' },
  recipientName: {
    fontSize: 12,
    fontWeight: 'bold',
    borderBottomWidth: 1,
    borderBottomColor: INK,
    paddingBottom: 3,
  },
  recipientSub: { fontSize: 9, marginTop: 3, color: '#52606d' },
  issuer: { width: '42%', fontSize: 8.5 },
  issuerName: { fontSize: 10.5, fontWeight: 'bold', marginBottom: 2 },

  // 差引支給額の枠。請求書の金額枠と同じ考え方で、
  // Noto Sans JP の上下の余白を見込んだ値にしている（変えたら書き出して測ること）
  amountBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: INK,
    paddingTop: 4,
    paddingBottom: 12,
    paddingHorizontal: 12,
    marginTop: 8,
    marginBottom: 16,
    width: '66%',
  },
  amountLabel: { fontSize: 11, fontWeight: 'bold', flexShrink: 0, lineHeight: 0.8 },
  amountValue: { fontSize: 18, fontWeight: 'bold', marginLeft: 10, lineHeight: 1.2 },

  section: { marginTop: 12 },
  sectionTitle: { fontWeight: 'bold', marginBottom: 3, fontSize: 10.5 },
  table: { borderTopWidth: 1, borderTopColor: INK },
  headerRow: {
    flexDirection: 'row',
    borderBottomWidth: 0.75,
    borderBottomColor: INK,
    color: INK_SUB,
  },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: LINE },
  subtotalRow: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: INK,
    fontWeight: 'bold',
  },
  cell: { paddingVertical: 4, paddingHorizontal: 6 },
  colName: { width: '62%' },
  colAmount: { width: '38%', textAlign: 'right' },
  empty: { paddingVertical: 6, paddingHorizontal: 6, color: '#7b8794' },
  notes: { marginTop: 16, borderWidth: 0.5, borderColor: LINE, padding: 6, fontSize: 8 },

  // 勤怠（給与明細書の上の段）。4 列の升目
  attendance: { flexDirection: 'row', flexWrap: 'wrap', borderTopWidth: 1, borderTopColor: INK },
  attendanceCell: {
    width: '25%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderBottomWidth: 0.5,
    borderBottomColor: LINE,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  attendanceLabel: { color: '#52606d' },
  attendanceValue: { textAlign: 'right' },

  // 合計の段（右寄せの枠）。いちばん下の行が差引支給額・お支払額
  summary: { marginTop: 14, marginLeft: '40%', borderWidth: 1.5, borderColor: INK },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderBottomWidth: 0.5,
    borderBottomColor: LINE,
  },
  summaryNet: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 5,
    paddingBottom: 7,
    paddingHorizontal: 8,
    borderTopWidth: 1,
    borderTopColor: INK,
    fontSize: 13,
    fontWeight: 'bold',
  },
  footer: {
    position: 'absolute',
    bottom: 18,
    left: 40,
    right: 40,
    fontSize: 7.5,
    color: '#7b8794',
    textAlign: 'right',
  },
})

function Rows({
  title,
  rows,
  total,
  totalLabel = '合計',
  extra,
}: {
  title: string
  rows: PayslipPdfRow[]
  total: string | null
  totalLabel?: string
  extra?: PayslipPdfRow | null
}) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.table}>
        <View style={styles.headerRow}>
          <Text style={[styles.cell, styles.colName]}>項目</Text>
          <Text style={[styles.cell, styles.colAmount]}>金額</Text>
        </View>

        {rows.length === 0 ? (
          <Text style={styles.empty}>（なし）</Text>
        ) : (
          rows.map((row, index) => (
            <View key={`${row.name}-${index}`} style={styles.row}>
              <Text style={[styles.cell, styles.colName]}>{row.name}</Text>
              <Text style={[styles.cell, styles.colAmount]}>{row.amount}</Text>
            </View>
          ))
        )}

        {extra !== undefined && extra !== null && (
          <View style={styles.row}>
            <Text style={[styles.cell, styles.colName]}>{extra.name}</Text>
            <Text style={[styles.cell, styles.colAmount]}>{extra.amount}</Text>
          </View>
        )}

        {total !== null && (
          <View style={styles.subtotalRow}>
            <Text style={[styles.cell, styles.colName]}>{totalLabel}</Text>
            <Text style={[styles.cell, styles.colAmount]}>{total}</Text>
          </View>
        )}
      </View>
    </View>
  )
}

function Header({ model }: { model: PayslipPdfModel }) {
  return (
    <>
      <Text style={styles.meta}>
        {model.slipNumber}
        {'\n'}
        {model.payDateLine}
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
        <View key={item.label} style={styles.summaryRow}>
          <Text>{item.label}</Text>
          <Text>{item.value}</Text>
        </View>
      ))}
      <View style={styles.summaryNet}>
        <Text>{model.netLabel}</Text>
        <Text>{model.netAmount}</Text>
      </View>
    </View>
  )
}

function Notes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null
  return (
    <View style={styles.notes}>
      {notes.map((note, index) => (
        <Text key={`${note}-${index}`}>{note}</Text>
      ))}
    </View>
  )
}

/** 給与明細書・賞与明細書 */
function EmploymentBody({ model }: { model: EmploymentPdfModel }) {
  return (
    <>
      {model.attendance.length > 0 && (
        <View style={styles.section} wrap={false}>
          <Text style={styles.sectionTitle}>勤怠</Text>
          <View style={styles.attendance}>
            {model.attendance.map((item) => (
              <View key={item.label} style={styles.attendanceCell}>
                <Text style={styles.attendanceLabel}>{item.label}</Text>
                <Text style={styles.attendanceValue}>{item.value}</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      <Rows title="支給" rows={model.earnings} total={model.earningTotal} totalLabel="総支給額" />

      {model.deductionGroups.length === 0 ? (
        <Rows title="控除" rows={[]} total={model.deductionTotal} totalLabel="控除合計" />
      ) : (
        model.deductionGroups.map((group, index) => (
          <Rows
            key={group.title}
            title={`控除（${group.title}）`}
            rows={group.rows}
            total={index === model.deductionGroups.length - 1 ? model.deductionTotal : null}
            totalLabel="控除合計"
          />
        ))
      )}

      <Summary model={model} />
    </>
  )
}

/** 支払明細書（業務委託） */
function ContractBody({ model }: { model: ContractPdfModel }) {
  return (
    <>
      <Rows
        title="報酬"
        rows={model.taxLine === null ? model.fees : [...model.fees, { name: '小計（税抜）', amount: model.feeSubtotal }]}
        extra={model.taxLine}
        total={model.feeTotal}
        totalLabel={model.taxLine === null ? '報酬の合計' : '報酬の合計（税込）'}
      />
      {model.expenses.length > 0 && <Rows title="立替経費" rows={model.expenses} total={model.expenseTotal} />}
      <Rows title="差引" rows={model.withholdings} total={model.deductionTotal} totalLabel="差引の合計" />
      <Summary model={model} />
    </>
  )
}

function PayslipDocument({ model }: { model: PayslipPdfModel }) {
  return (
    <Document title={`${model.title} ${model.slipNumber}`} language="ja">
      <Page size="A4" style={styles.page}>
        <Header model={model} />
        {model.format === 'employment' ? <EmploymentBody model={model} /> : <ContractBody model={model} />}
        <Notes notes={model.notes} />

        <Text
          style={styles.footer}
          render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`}
          fixed
        />
      </Page>
    </Document>
  )
}

export async function renderPayslipPdf(model: PayslipPdfModel): Promise<Buffer> {
  registerFonts()
  return renderToBuffer(<PayslipDocument model={model} />)
}
