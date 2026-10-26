/**
 * 源泉徴収票（受給者交付用）・支払調書の PDF（2026-10-26・ADR 0026）。
 *
 * 国税庁の様式の欄の並び（上から: 支払を受ける者 → 金額 → 配偶者・扶養 → 保険料 → 摘要 → 内訳 → 家族 → 本人の区分 →
 * 支払者）に合わせ、枠で区切った表にする。何を載せるかは domain/withholding-slip.ts が決める。
 * 字体は給与明細と同じ BIZ UDP ゴシック。
 */

import 'server-only'

import { Document, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer'

import { FAMILY, registerFonts } from '@/modules/payslips/pdf'

import type { PaymentReportModel, WithholdingSlipModel } from './domain/withholding-slip'

const INK = '#1f2933'
const LINE = '#52606d'
const SUB = '#3e4c59'

const styles = StyleSheet.create({
  page: { fontFamily: FAMILY, color: INK, fontSize: 8, paddingTop: 28, paddingBottom: 28, paddingHorizontal: 30, lineHeight: 1.3 },
  title: { fontSize: 13, fontWeight: 'bold', textAlign: 'center', marginBottom: 2 },
  subtitle: { fontSize: 8, textAlign: 'center', color: SUB, marginBottom: 8 },
  table: { borderTopWidth: 1, borderLeftWidth: 1, borderColor: LINE },
  row: { flexDirection: 'row' },
  cell: { borderRightWidth: 1, borderBottomWidth: 1, borderColor: LINE, paddingVertical: 2, paddingHorizontal: 3, minHeight: 24 },
  label: { fontSize: 6.5, color: SUB },
  value: { fontSize: 9, marginTop: 1 },
  amount: { fontSize: 10, marginTop: 1, textAlign: 'right' },
  note: { fontSize: 7.5 },
  footer: { marginTop: 6, fontSize: 7, color: SUB },
})

function Cell({ label, value, flex = 1, amount = false, small = false }: { label: string; value: string; flex?: number; amount?: boolean; small?: boolean }) {
  return (
    <View style={[styles.cell, { flexGrow: flex, flexBasis: 0 }]}>
      <Text style={styles.label}>{label}</Text>
      <Text style={amount ? styles.amount : small ? styles.note : styles.value}>{value}</Text>
    </View>
  )
}

function SlipDocument({ model }: { model: WithholdingSlipModel }) {
  const relatives = [...model.relatives, ...Array.from({ length: Math.max(0, 4 - model.relatives.length) }, () => null)]
  const under16 = [...model.under16Relatives, ...Array.from({ length: Math.max(0, 4 - model.under16Relatives.length) }, () => null)]
  return (
    <Document title={model.title} author={model.payer.name}>
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>{model.title}</Text>
        <Text style={styles.subtitle}>（受給者交付用）{model.adjusted ? '' : '　年末調整をしていません'}</Text>

        <View style={styles.table}>
          <View style={styles.row}>
            <Cell label="支払を受ける者　住所又は居所" value={model.recipient.address} flex={3} />
            <Cell label="（受給者番号）" value={model.recipient.code} />
          </View>
          <View style={styles.row}>
            <Cell label="（フリガナ）" value={model.recipient.kana} flex={2} />
            <Cell label="氏名" value={model.recipient.name} flex={2} />
          </View>
          <View style={styles.row}>
            <Cell label="種別" value={model.kind} />
            <Cell label="支払金額（円）" value={model.paid} amount />
            <Cell label="給与所得控除後の金額（調整控除後）（円）" value={model.afterAdjustment} amount />
            <Cell label="所得控除の額の合計額（円）" value={model.totalDeductions} amount />
            <Cell label="源泉徴収税額（円）" value={model.tax} amount />
          </View>
          <View style={styles.row}>
            <Cell label="（源泉）控除対象配偶者の有無等" value={`${model.spouse.has}${model.spouse.elderly !== '' ? '　老人' : ''}`} />
            <Cell label="配偶者（特別）控除の額（円）" value={model.spouse.deduction} amount />
            <Cell label="控除対象扶養親族の数　特定（人）" value={model.dependents.specific} />
            <Cell
              label="老人（内 同居老親等）（人）"
              value={model.dependents.elderly === '' ? '' : `${model.dependents.elderly}${model.dependents.elderlyCohabiting !== '' ? `（内 ${model.dependents.elderlyCohabiting}）` : ''}`}
            />
            <Cell label="その他（人）" value={model.dependents.other} />
            <Cell label="特親（人）" value={model.dependents.specificRelative} />
          </View>
          <View style={styles.row}>
            <Cell label="16歳未満扶養親族の数（人）" value={model.under16} />
            <Cell
              label="障害者の数（本人を除く）特別（内 同居）（人）"
              value={model.disabled.special === '' ? '' : `${model.disabled.special}${model.disabled.specialCohabiting !== '' ? `（内 ${model.disabled.specialCohabiting}）` : ''}`}
            />
            <Cell label="障害者の数　その他（人）" value={model.disabled.other} />
            <Cell label="非居住者である親族の数（人）" value={model.nonResidentRelatives} />
          </View>
          <View style={styles.row}>
            <Cell
              label="社会保険料等の金額（円）"
              value={`${model.social}${model.smallBusiness !== '' ? `（内 ${model.smallBusiness}）` : ''}`}
              amount
            />
            <Cell label="生命保険料の控除額（円）" value={model.life} amount />
            <Cell label="地震保険料の控除額（円）" value={model.earthquake} amount />
            <Cell label="住宅借入金等特別控除の額（円）" value={model.housing} amount />
          </View>
          <View style={styles.row}>
            <Cell label="（摘要）" value={model.note.join('\n')} small />
          </View>
          {model.lifeBreakdown.length > 0 && (
            <View style={styles.row}>
              {model.lifeBreakdown.map(([label, value]) => (
                <Cell key={label} label={label} value={value} amount />
              ))}
            </View>
          )}
          {model.housingBreakdown.length > 0 && (
            <View style={styles.row}>
              {model.housingBreakdown.map(([label, value]) => (
                <Cell key={label} label={label} value={value} />
              ))}
            </View>
          )}
          <View style={styles.row}>
            <Cell label="（源泉・特別）控除対象配偶者　氏名" value={model.spousePerson.name} flex={2} />
            <Cell label="（フリガナ）" value={model.spousePerson.kana} flex={2} />
            <Cell label="区分（非居住者）" value={model.spousePerson.nonResident} />
            <Cell label="配偶者の合計所得（円）" value={model.spousePerson.income} amount />
          </View>
          {model.extra.length > 0 && (
            <View style={styles.row}>
              {model.extra.map(([label, value]) => (
                <Cell key={label} label={`${label}（円）`} value={value} amount />
              ))}
            </View>
          )}
          {relatives.map((item, index) => (
            <View key={`relative-${index}`} style={styles.row}>
              <Cell label={`控除対象扶養親族 ${index + 1}　氏名`} value={item?.name ?? ''} flex={2} />
              <Cell label="（フリガナ）" value={item?.kana ?? ''} flex={2} />
              <Cell label="区分" value={item?.kind ?? ''} />
              <Cell label={`16歳未満の扶養親族 ${index + 1}　氏名`} value={under16[index]?.name ?? ''} flex={2} />
              <Cell label="区分" value={under16[index]?.kind ?? ''} />
            </View>
          ))}
          <View style={styles.row}>
            {model.flags.map(([label, value]) => (
              <Cell key={label} label={label} value={value} />
            ))}
          </View>
          <View style={styles.row}>
            <Cell label="中途就・退職" value={model.career.kind} />
            <Cell label="年月日" value={model.career.date} flex={2} />
            <Cell label="受給者生年月日" value={model.birthDate} flex={2} />
          </View>
          <View style={styles.row}>
            <Cell label="支払者　住所（居所）又は所在地" value={model.payer.address} flex={3} />
            <Cell label="氏名又は名称" value={model.payer.name} flex={2} />
            <Cell label="（電話）" value={model.payer.tel} />
          </View>
        </View>
        <Text style={styles.footer}>
          ※ 受給者交付用のため、個人番号・法人番号は記載していません。金額の単位は円です。
        </Text>
      </Page>
    </Document>
  )
}

function ReportDocument({ model }: { model: PaymentReportModel }) {
  return (
    <Document title={model.title}>
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>{model.title}</Text>
        <Text style={styles.subtitle}>（控え・内容の確認用）</Text>
        <View style={styles.table}>
          {model.rows.map(([label, value]) => (
            <View key={label} style={styles.row}>
              <Cell label={label} value={value} />
            </View>
          ))}
          <View style={styles.row}>
            <Cell label="（摘要）" value={model.note.join('\n')} small />
          </View>
        </View>
        <Text style={styles.footer}>
          ※ 税務署へ出すときは、所定の様式（または e-Tax）に、支払を受ける者と支払者の個人番号・法人番号を書き足して出してください。
        </Text>
      </Page>
    </Document>
  )
}

export async function renderWithholdingSlipPdf(model: WithholdingSlipModel): Promise<Buffer> {
  registerFonts()
  return renderToBuffer(<SlipDocument model={model} />)
}

export async function renderPaymentReportPdf(model: PaymentReportModel): Promise<Buffer> {
  registerFonts()
  return renderToBuffer(<ReportDocument model={model} />)
}
