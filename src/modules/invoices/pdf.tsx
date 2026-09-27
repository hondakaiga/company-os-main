/**
 * 請求書 PDF の描画（要件 6-6）。
 *
 * 【ここでは内容を決めない】
 *   何を載せるか・どう表記するかは domain/pdf-model.ts が決める。
 *   このファイルは受け取った文字列を GAS 版のレイアウトで並べるだけにする。
 *
 * 【フォントを同梱する】
 *   Vercel 上の実行環境には日本語フォントが無い。
 *   assets/fonts の Noto Sans JP（SIL Open Font License）を読み込む。
 *   next.config.ts の outputFileTracingIncludes で、関数の配布物に含めている。
 */

import 'server-only'

import path from 'node:path'

import { Document, Font, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer'

import type { PdfModel } from './domain/pdf-model'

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

  // 日本語には単語の区切り（空白）が無いため、既定のままだと長い品目名が折り返されず
  // 枠からはみ出す。1 文字ずつ折り返せるようにする（要件 6-6「切り捨て禁止」）。
  // 空文字を挟むのは、折り返し位置にハイフンを入れさせないため。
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
  title: { fontSize: 20, fontWeight: 'bold', textAlign: 'center', letterSpacing: 6, marginBottom: 14 },
  meta: { position: 'absolute', top: 36, right: 40, fontSize: 8.5, textAlign: 'right' },
  headRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 },
  billTo: { width: '52%' },
  billToLine: { fontSize: 11 },
  billToLast: { fontSize: 12, fontWeight: 'bold', borderBottomWidth: 1, borderBottomColor: INK, paddingBottom: 3 },
  issuer: { width: '42%', fontSize: 8.5 },
  issuerName: { fontSize: 10.5, fontWeight: 'bold', marginBottom: 2 },
  kv: { flexDirection: 'row', marginBottom: 3 },
  kvLabel: { width: 70, color: '#52606d' },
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
    marginBottom: 14,
    width: '66%',
  },
  // 金額が長くなっても（億単位でも）枠からはみ出さないようにする。
  // ラベルは縮めず、金額との間に余白を取る。
  //
  // 【枠と文字の位置あわせ】
  //   Noto Sans JP は文字の上下に大きな余白（ascent/descent）を持つため、
  //   既定のまま並べると文字が枠の下寄りになり、金額が枠線に触れて見える。
  //   実際に PDF を書き出して画素を測り、ラベルと金額の両方が枠の中央に来る
  //   値にしている（paddingTop 4 / paddingBottom 12 と、下の lineHeight）。
  //   フォントや文字サイズを変えたら、必ず測り直すこと。
  //     PDF_OUT=/tmp/a.pdf npx vitest run tests/integration/invoice-pdf.test.ts
  //     pdftoppm -png -r 200 /tmp/a.pdf /tmp/a   → 枠の上下の余白を見る
  amountLabel: { fontSize: 11, fontWeight: 'bold', flexShrink: 0, lineHeight: 0.8 },
  amountValue: { fontSize: 18, fontWeight: 'bold', marginLeft: 10, lineHeight: 1.2 },
  table: { borderTopWidth: 1, borderTopColor: INK },
  headerRow: { flexDirection: 'row', backgroundColor: TINT, borderBottomWidth: 1, borderBottomColor: INK },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: LINE },
  cell: { paddingVertical: 4, paddingHorizontal: 4 },
  colName: { width: '46%' },
  colQty: { width: '10%', textAlign: 'right' },
  colPrice: { width: '16%', textAlign: 'right' },
  colRate: { width: '10%', textAlign: 'center' },
  colAmount: { width: '18%', textAlign: 'right' },
  totals: { alignSelf: 'flex-end', width: '42%', marginTop: 8 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2, paddingHorizontal: 4 },
  totalStrong: { borderTopWidth: 1, borderTopColor: INK, marginTop: 2, paddingTop: 4, fontWeight: 'bold', fontSize: 11 },
  section: { marginTop: 14 },
  sectionTitle: { fontWeight: 'bold', marginBottom: 3 },
  box: { borderWidth: 0.5, borderColor: LINE, padding: 6 },
  footer: { position: 'absolute', bottom: 18, left: 40, right: 40, fontSize: 7.5, color: '#7b8794', textAlign: 'right' },
})

function InvoiceDocument({ model }: { model: PdfModel }) {
  const lastBillTo = model.billToLines.length - 1

  return (
    <Document title={`${model.title} ${model.invoiceNumber}`} language="ja">
      <Page size="A4" style={styles.page} wrap>
        <View style={styles.meta} fixed>
          <Text>請求書番号 {model.invoiceNumber}</Text>
          <Text>発行日 {model.issueDate}</Text>
        </View>

        <Text style={styles.title}>{model.title}</Text>

        <View style={styles.headRow}>
          <View style={styles.billTo}>
            {model.billToLines.map((line, index) => (
              <Text key={index} style={index === lastBillTo ? styles.billToLast : styles.billToLine}>
                {line}
              </Text>
            ))}

            <View style={{ marginTop: 12 }}>
              <View style={styles.kv}>
                <Text style={styles.kvLabel}>件名</Text>
                <Text style={{ flex: 1 }}>{model.subject}</Text>
              </View>
              <View style={styles.kv}>
                <Text style={styles.kvLabel}>お支払期限</Text>
                <Text style={{ flex: 1 }}>{model.dueDate}</Text>
              </View>
            </View>
          </View>

          <View style={styles.issuer}>
            {model.issuerLines.map((line, index) => (
              <Text key={index} style={index === 0 ? styles.issuerName : undefined}>
                {line}
              </Text>
            ))}
          </View>
        </View>

        <Text>下記のとおりご請求申し上げます。</Text>
        <View style={styles.amountBox}>
          <Text style={styles.amountLabel}>ご請求金額（税込）</Text>
          <Text style={styles.amountValue}>{model.totalAmount}</Text>
        </View>

        <View style={styles.table}>
          <View style={styles.headerRow} fixed>
            <Text style={[styles.cell, styles.colName]}>品目</Text>
            <Text style={[styles.cell, styles.colQty]}>数量</Text>
            <Text style={[styles.cell, styles.colPrice]}>単価</Text>
            <Text style={[styles.cell, styles.colRate]}>税率</Text>
            <Text style={[styles.cell, styles.colAmount]}>金額</Text>
          </View>
          {model.rows.map((row, index) => (
            <View key={index} style={styles.row} wrap={false}>
              <Text style={[styles.cell, styles.colName]}>{row.name}</Text>
              <Text style={[styles.cell, styles.colQty]}>{row.quantity}</Text>
              <Text style={[styles.cell, styles.colPrice]}>{row.unitPrice}</Text>
              <Text style={[styles.cell, styles.colRate]}>{row.taxRate}</Text>
              <Text style={[styles.cell, styles.colAmount]}>{row.amount}</Text>
            </View>
          ))}
        </View>

        {/* 合計欄は分割しない。複数ページになっても最後のページにまとまる */}
        <View style={styles.totals} wrap={false}>
          {model.totalRows.map((row) => (
            <View key={row.label} style={row.strong ? [styles.totalRow, styles.totalStrong] : styles.totalRow}>
              <Text>{row.label}</Text>
              <Text>{row.value}</Text>
            </View>
          ))}
        </View>

        {model.bankLines.length > 0 && (
          <View style={styles.section} wrap={false}>
            <Text style={styles.sectionTitle}>お振込先</Text>
            <View style={styles.box}>
              {model.bankLines.map((line, index) => (
                <Text key={index}>{line}</Text>
              ))}
            </View>
          </View>
        )}

        {model.notes.length > 0 && (
          <View style={styles.section} wrap={false}>
            <Text style={styles.sectionTitle}>備考</Text>
            <View style={styles.box}>
              {model.notes.map((line, index) => (
                <Text key={index}>{line}</Text>
              ))}
            </View>
          </View>
        )}

        <Text
          style={styles.footer}
          fixed
          render={({ pageNumber, totalPages }) => (totalPages > 1 ? `${pageNumber} / ${totalPages}` : '')}
        />
      </Page>
    </Document>
  )
}

/** 請求書 PDF を生成してバイト列で返す。 */
export async function renderInvoicePdf(model: PdfModel): Promise<Buffer> {
  registerFonts()
  return renderToBuffer(<InvoiceDocument model={model} />)
}
