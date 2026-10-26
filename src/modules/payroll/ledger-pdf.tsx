/**
 * 帳簿の PDF（賃金台帳・源泉徴収簿・給与の集計。2026-10-26）。
 *
 * A4 横。表の見出しは各ページに繰り返す。列が多いほど文字を小さくする。
 * 何を載せるかは domain/ledger.ts などが決め、ここは受け取った表を並べるだけにする。
 * 字体は給与明細と同じ BIZ UDP ゴシック。
 */

import 'server-only'

import { Document, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer'

import { FAMILY, registerFonts } from '@/modules/payslips/pdf'

import type { LedgerCell, LedgerTable } from './domain/ledger'

const INK = '#1f2933'
const LINE = '#9aa5b1'
const INK_SUB = '#3e4c59'

const YEN = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 })

export interface LedgerPdfInput {
  title: string
  /** 表題の下に並べる項目（氏名・性別など） */
  facts: ReadonlyArray<readonly [string, string]>
  /** 右上（会社名・作った日） */
  issuer: string[]
  table: LedgerTable
  /** 合計の列を付けるか */
  withTotal: boolean
  /** 項目の列の幅（pt）。月が列の帳簿は狭く、月が行の帳簿は広く */
  labelWidth?: number
  notes: string[]
}

function cellText(value: LedgerCell): string {
  if (value === null) return ''
  return typeof value === 'number' ? YEN.format(value) : value
}

function LedgerDocument({ input }: { input: LedgerPdfInput }) {
  const columnCount = input.table.columns.length + (input.withTotal ? 1 : 0)
  const fontSize = columnCount <= 8 ? 8.5 : columnCount <= 12 ? 7.5 : columnCount <= 15 ? 6.8 : 6
  const labelWidth = input.labelWidth ?? (columnCount <= 8 ? 150 : 100)
  const styles = StyleSheet.create({
    page: { fontFamily: FAMILY, color: INK, fontSize, paddingTop: 26, paddingBottom: 30, paddingHorizontal: 28, lineHeight: 1.3 },
    title: { fontSize: 15, fontWeight: 'bold', textAlign: 'center', marginBottom: 6 },
    issuer: { position: 'absolute', top: 26, right: 28, fontSize: 8, textAlign: 'right' },
    facts: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8, fontSize: 8.5 },
    fact: { marginRight: 18, marginBottom: 2 },
    factLabel: { color: INK_SUB },
    table: { borderTopWidth: 1, borderTopColor: INK },
    headerRow: { flexDirection: 'row', borderBottomWidth: 0.75, borderBottomColor: INK, color: INK_SUB, fontWeight: 'bold' },
    row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: LINE },
    groupRow: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: LINE, backgroundColor: '#f2f4f6' },
    totalRow: { flexDirection: 'row', borderBottomWidth: 0.75, borderBottomColor: INK, fontWeight: 'bold' },
    label: { width: labelWidth, paddingVertical: 2, paddingHorizontal: 3 },
    cell: { flexGrow: 1, flexBasis: 0, paddingVertical: 2, paddingHorizontal: 2, textAlign: 'right', borderLeftWidth: 0.5, borderLeftColor: LINE },
    headCell: { flexGrow: 1, flexBasis: 0, paddingVertical: 2, paddingHorizontal: 2, textAlign: 'center', borderLeftWidth: 0.5, borderLeftColor: LINE },
    notes: { marginTop: 8, fontSize: 7.5, color: INK_SUB },
    page_no: { position: 'absolute', bottom: 14, left: 0, right: 0, textAlign: 'center', fontSize: 7, color: INK_SUB },
  })

  return (
    <Document title={input.title} author={input.issuer[0] ?? ''}>
      <Page size="A4" orientation="landscape" style={styles.page}>
        <Text style={styles.title}>{input.title}</Text>
        <View style={styles.issuer}>
          {input.issuer.map((line) => (
            <Text key={line}>{line}</Text>
          ))}
        </View>
        <View style={styles.facts}>
          {input.facts.map(([label, value]) => (
            <Text key={label} style={styles.fact}>
              <Text style={styles.factLabel}>{label}: </Text>
              {value}
            </Text>
          ))}
        </View>
        <View style={styles.table}>
          <View style={styles.headerRow} fixed>
            <Text style={styles.label}>項目</Text>
            {input.table.columns.map((column, index) => (
              <Text key={`${column}-${index}`} style={styles.headCell}>
                {column}
              </Text>
            ))}
            {input.withTotal && <Text style={styles.headCell}>合計</Text>}
          </View>
          {input.table.rows.map((row, index) => (
            <View
              key={`${row.label}-${index}`}
              style={row.kind === 'group' ? styles.groupRow : row.kind === 'total' ? styles.totalRow : styles.row}
              wrap={false}
            >
              <Text style={styles.label}>{row.label}</Text>
              {row.kind === 'group'
                ? null
                : row.values.map((value, column) => (
                    <Text key={column} style={styles.cell}>
                      {cellText(value)}
                    </Text>
                  ))}
              {row.kind !== 'group' && input.withTotal && <Text style={styles.cell}>{cellText(row.total)}</Text>}
            </View>
          ))}
        </View>
        {input.notes.length > 0 && (
          <View style={styles.notes}>
            {input.notes.map((note) => (
              <Text key={note}>※ {note}</Text>
            ))}
          </View>
        )}
        <Text style={styles.page_no} render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} fixed />
      </Page>
    </Document>
  )
}

export async function renderLedgerPdf(input: LedgerPdfInput): Promise<Buffer> {
  registerFonts()
  return renderToBuffer(<LedgerDocument input={input} />)
}
