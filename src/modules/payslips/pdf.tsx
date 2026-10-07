/**
 * 給与明細 / 支払明細書の PDF。
 *
 * 【ここでは内容を決めない】
 *   何を載せるかは domain/pdf-model.ts が決める。
 *   このファイルは受け取った文字列を並べるだけにする。
 *
 * 【フォントは請求書と同じものを使う】
 *   Vercel 上の実行環境には日本語フォントが無い。
 *   assets/fonts の Noto Sans JP（SIL Open Font License）を読み込む。
 *   next.config.ts の outputFileTracingIncludes で配布物に含めている。
 *   登録は 1 回でよいが、請求書と別の入口から呼ばれるため、ここでも行う
 *   （@react-pdf/renderer の Font.register は同じ family を上書きするだけ）。
 *
 * 【支給と控除を左右に並べない】
 *   紙の給与明細は横に並べる形が多いが、項目数が左右で違うと行がずれて
 *   どの金額がどちらの合計に入るのか分からなくなる。
 *   上下に積み、それぞれに小計を付ける。
 */

import 'server-only'

import path from 'node:path'

import { Document, Font, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer'

import type { PayslipPdfModel } from './domain/pdf-model'

const FONT_DIR = path.join(process.cwd(), 'assets', 'fonts')
const FAMILY = 'NotoSansJP'

let fontsRegistered = false

function registerFonts(): void {
  if (fontsRegistered) return

  Font.register({
    family: FAMILY,
    fonts: [
      { src: path.join(FONT_DIR, 'NotoSansJP-Regular.ttf'), fontWeight: 'normal' },
      { src: path.join(FONT_DIR, 'NotoSansJP-Bold.ttf'), fontWeight: 'bold' },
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
const TINT = '#eef3f7'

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
    fontSize: 20,
    fontWeight: 'bold',
    textAlign: 'center',
    letterSpacing: 6,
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
    backgroundColor: TINT,
    borderBottomWidth: 1,
    borderBottomColor: INK,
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
}: {
  title: string
  rows: PayslipPdfModel['earnings']
  total: string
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

        <View style={styles.subtotalRow}>
          <Text style={[styles.cell, styles.colName]}>合計</Text>
          <Text style={[styles.cell, styles.colAmount]}>{total}</Text>
        </View>
      </View>
    </View>
  )
}

function PayslipDocument({ model }: { model: PayslipPdfModel }) {
  return (
    <Document title={`${model.title} ${model.slipNumber}`} language="ja">
      <Page size="A4" style={styles.page}>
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

        <View style={styles.amountBox}>
          <Text style={styles.amountLabel}>{model.netLabel}</Text>
          <Text style={styles.amountValue}>{model.netAmount}</Text>
        </View>

        <Rows title={model.earningLabel} rows={model.earnings} total={model.earningTotal} />
        <Rows title={model.deductionLabel} rows={model.deductions} total={model.deductionTotal} />

        {model.notes.length > 0 && (
          <View style={styles.notes}>
            {model.notes.map((note, index) => (
              <Text key={`${note}-${index}`}>{note}</Text>
            ))}
          </View>
        )}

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
