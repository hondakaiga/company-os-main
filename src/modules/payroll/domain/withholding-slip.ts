/**
 * 給与所得の源泉徴収票（受給者交付用）・支払調書に載せる内容（純粋関数。2026-10-26・ADR 0026）。
 *
 * 【受給者交付用だけを作る】
 *   本人に渡す源泉徴収票には、個人番号（マイナンバー）・法人番号を書かない決まり。
 *   このアプリはマイナンバーを持たないので、交付用だけを作る。
 *   市区町村へ出す給与支払報告書・税務署へ出す支払調書は、番号を書き足して eLTAX・e-Tax・所定の様式で出す。
 *
 * 【年末調整をしたか】
 *   確定した年末調整があれば、その結果（前の勤務先を含む総額・年税額・控除）を載せる。
 *   無ければ（乙欄・退職者・未確定）、この会社が払った額と徴収した税額だけを載せる。
 */

import type { YearEndDeclaration, YearEndResult, ListedRelative } from './year-end'

const YEN = new Intl.NumberFormat('ja-JP')

export function yenText(value: number | null): string {
  return value === null ? '' : YEN.format(value)
}

/** 'YYYY-MM-DD' を元号の日付にする（改元の日まで見る） */
export function eraDate(value: string | null): string {
  if (value === null) return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return ''
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const eras: Array<[string, string, number]> = [
    ['令和', '2019-05-01', 2018],
    ['平成', '1989-01-08', 1988],
    ['昭和', '1926-12-25', 1925],
    ['大正', '1912-07-30', 1911],
    ['明治', '1868-01-25', 1867],
  ]
  const era = eras.find(([, start]) => value >= start)
  if (era === undefined) return value
  const eraYear = year - era[2]
  return `${era[0]}${eraYear === 1 ? '元' : eraYear}年${month}月${day}日`
}

export interface SlipParty {
  name: string
  kana: string | null
  address: string | null
}

export interface WithholdingSlipInput {
  year: number
  recipient: SlipParty & { birthDate: string | null; employeeCode: string | null }
  payer: { name: string; address: string | null; tel: string | null }
  /** この会社の明細から集めた額 */
  payroll: { paid: number; withheld: number; socialPayroll: number; hasBonus: boolean }
  /** 確定した年末調整（無ければ null） */
  adjusted: { result: YearEndResult; declaration: YearEndDeclaration } | null
  column: 'kou' | 'otsu' | 'hei'
  hiredOn: string | null
  retiredOn: string | null
}

export interface WithholdingSlipModel {
  title: string
  recipient: { address: string; name: string; kana: string; code: string }
  kind: string
  paid: string
  afterAdjustment: string
  totalDeductions: string
  tax: string
  spouse: { has: string; elderly: string; deduction: string }
  dependents: { specific: string; elderly: string; elderlyCohabiting: string; other: string; specificRelative: string }
  under16: string
  disabled: { special: string; specialCohabiting: string; other: string }
  nonResidentRelatives: string
  social: string
  smallBusiness: string
  life: string
  earthquake: string
  housing: string
  note: string[]
  lifeBreakdown: Array<[string, string]>
  housingBreakdown: Array<[string, string]>
  spousePerson: { name: string; kana: string; nonResident: string; income: string }
  extra: Array<[string, string]>
  relatives: Array<{ name: string; kana: string; kind: string }>
  under16Relatives: Array<{ name: string; kana: string; kind: string }>
  flags: Array<[string, string]>
  career: { kind: string; date: string }
  birthDate: string
  payer: { address: string; name: string; tel: string }
  adjusted: boolean
}

const KIND_LABELS: Record<ListedRelative['kind'], string> = {
  specific: '特定',
  elderly: '老人',
  elderly_cohabiting: '同居老親等',
  other: '',
  under16: '',
  specific_relative: '特定親族',
  none: '',
}

function count(value: number): string {
  return value === 0 ? '' : String(value)
}

export function buildWithholdingSlipModel(input: WithholdingSlipInput): WithholdingSlipModel {
  const adjusted = input.adjusted
  const r = adjusted?.result ?? null
  const d = adjusted?.declaration ?? null
  const y = input.year

  const note: string[] = []
  if (r === null) {
    if (input.column === 'otsu') note.push('乙欄')
    else note.push('年末調整未済')
  }
  for (const job of d?.previousJobs ?? []) {
    note.push(
      `前職 ${job.payer}${job.address !== '' ? `（${job.address}）` : ''} 支払金額 ${YEN.format(job.paid)} 円 社会保険料等 ${YEN.format(job.social)} 円 源泉徴収税額 ${YEN.format(job.tax)} 円${job.retiredOn !== null ? ` ${eraDate(job.retiredOn)}退職` : ''}`,
    )
  }
  const deductible = (r?.relatives ?? []).filter((item) => ['specific', 'elderly', 'elderly_cohabiting', 'other'].includes(item.kind))
  const under16 = (r?.relatives ?? []).filter((item) => item.kind === 'under16')
  const specificRelatives = (r?.relatives ?? []).filter((item) => item.kind === 'specific_relative')
  for (const item of deductible.slice(4)) note.push(`控除対象扶養親族 ${item.name}${KIND_LABELS[item.kind] !== '' ? `（${KIND_LABELS[item.kind]}）` : ''}`)
  for (const item of under16.slice(4)) note.push(`16歳未満の扶養親族 ${item.name}`)
  for (const item of specificRelatives) note.push(`特定親族 ${item.name}`)
  if (d !== null && d.note !== '') note.push(d.note)

  const social = r === null ? input.payroll.socialPayroll : r.socialPayroll + r.socialDeclared + r.smallBusiness
  const hired = input.hiredOn !== null && input.hiredOn.startsWith(String(y)) ? input.hiredOn : null
  const retired = input.retiredOn !== null && input.retiredOn.startsWith(String(y)) ? input.retiredOn : null
  const minor = input.recipient.birthDate !== null && input.recipient.birthDate > `${y - 18 + 1}-01-01`

  const person = (item: ListedRelative): { name: string; kana: string; kind: string } => ({
    name: item.name,
    kana: item.kana,
    kind: [KIND_LABELS[item.kind], item.nonResident ? '非居住者' : ''].filter((value) => value !== '').join('・'),
  })

  return {
    title: `${y < 2019 ? `平成${y - 1988}` : `令和${y - 2018}`}年分　給与所得の源泉徴収票`,
    recipient: {
      address: input.recipient.address ?? '',
      name: input.recipient.name,
      kana: input.recipient.kana ?? '',
      code: input.recipient.employeeCode ?? '',
    },
    kind: input.payroll.hasBonus ? '給料・賞与' : '給料',
    paid: yenText(r?.paid ?? input.payroll.paid),
    afterAdjustment: r === null ? '' : yenText(r.afterAdjustment),
    totalDeductions: r === null ? '' : yenText(r.totalDeductions),
    tax: yenText(r?.annualTax ?? input.payroll.withheld),
    spouse: {
      has: r?.counts.spouse === true ? '有' : '',
      elderly: r?.counts.spouseElderly === true ? '○' : '',
      deduction: r === null || r.spouseDeduction === 0 ? '' : yenText(r.spouseDeduction),
    },
    dependents: {
      specific: count(r?.counts.specific ?? 0),
      elderly: count(r?.counts.elderly ?? 0),
      elderlyCohabiting: count(r?.counts.elderlyCohabiting ?? 0),
      other: count(r?.counts.other ?? 0),
      specificRelative: count(r?.counts.specificRelative ?? 0),
    },
    under16: count(r?.counts.under16 ?? 0),
    disabled: {
      special: count(r?.counts.disabledSpecial ?? 0),
      specialCohabiting: count(r?.counts.disabledSpecialCohabiting ?? 0),
      other: count(r?.counts.disabledOther ?? 0),
    },
    nonResidentRelatives: count(r?.counts.nonResidentRelatives ?? 0),
    social: yenText(social),
    smallBusiness: r === null || r.smallBusiness === 0 ? '' : yenText(r.smallBusiness),
    life: r === null || r.life.total === 0 ? '' : yenText(r.life.total),
    earthquake: r === null || r.earthquake === 0 ? '' : yenText(r.earthquake),
    housing: r === null || r.housingLoanApplied === 0 ? '' : yenText(r.housingLoanApplied),
    note,
    lifeBreakdown:
      d === null
        ? []
        : [
            ['新生命保険料の金額', d.lifeNew === 0 ? '' : yenText(d.lifeNew)],
            ['旧生命保険料の金額', d.lifeOld === 0 ? '' : yenText(d.lifeOld)],
            ['介護医療保険料の金額', d.careMedical === 0 ? '' : yenText(d.careMedical)],
            ['新個人年金保険料の金額', d.pensionNew === 0 ? '' : yenText(d.pensionNew)],
            ['旧個人年金保険料の金額', d.pensionOld === 0 ? '' : yenText(d.pensionOld)],
          ],
    housingBreakdown:
      d === null || r === null || r.housingLoanDeclared === 0
        ? []
        : [
            ['住宅借入金等特別控除適用数', '1'],
            ['居住開始年月日（1回目）', eraDate(d.housingStartedOn)],
            ['住宅借入金等特別控除可能額', yenText(r.housingLoanDeclared)],
            ['住宅借入金等年末残高（1回目）', d.housingBalance === 0 ? '' : yenText(d.housingBalance)],
          ],
    spousePerson: {
      name: r?.spouseKind === 'none' || d?.spouse === null || d === null ? '' : d.spouse!.name,
      kana: r?.spouseKind === 'none' || d?.spouse === null || d === null ? '' : d.spouse!.kana,
      nonResident: d?.spouse?.nonResident === true && r?.spouseKind !== 'none' ? '○' : '',
      income: r !== null && r.spouseKind !== 'none' && d?.spouse !== null && d !== null ? yenText(d.spouse!.income) : '',
    },
    extra:
      r === null
        ? []
        : [
            ['国民年金保険料等の金額', d === null || d.nationalPension === 0 ? '' : yenText(d.nationalPension)],
            ['旧長期損害保険料の金額', d === null || d.oldLongTerm === 0 ? '' : yenText(d.oldLongTerm)],
            ['基礎控除の額', yenText(r.basic)],
            ['所得金額調整控除額', r.incomeAdjustment === 0 ? '' : yenText(r.incomeAdjustment)],
            ['特定親族特別控除の額', r.specificRelativeDeduction === 0 ? '' : yenText(r.specificRelativeDeduction)],
          ],
    relatives: deductible.slice(0, 4).map(person),
    under16Relatives: under16.slice(0, 4).map(person),
    flags: [
      ['未成年者', minor ? '○' : ''],
      ['外国人', ''],
      ['死亡退職', ''],
      ['災害者', ''],
      ['乙欄', input.column === 'otsu' ? '○' : ''],
      ['本人が障害者（特別）', r?.self.disability === 'special' ? '○' : ''],
      ['本人が障害者（その他）', r?.self.disability === 'general' ? '○' : ''],
      ['寡婦', r?.self.widow === 'widow' ? '○' : ''],
      ['ひとり親', r?.self.widow === 'single_parent' ? '○' : ''],
      ['勤労学生', r?.self.workingStudent === true ? '○' : ''],
    ],
    career: retired !== null ? { kind: '退職', date: eraDate(retired) } : hired !== null ? { kind: '就職', date: eraDate(hired) } : { kind: '', date: '' },
    birthDate: eraDate(input.recipient.birthDate),
    payer: { address: input.payer.address ?? '', name: input.payer.name, tel: input.payer.tel ?? '' },
    adjusted: r !== null,
  }
}

// ---------------------------------------------------------------------------
// 報酬、料金、契約金及び賞金の支払調書
// ---------------------------------------------------------------------------

export interface PaymentReportInput {
  year: number
  recipient: SlipParty & { tradeName: string | null; registrationNumber: string | null }
  payer: { name: string; address: string | null; tel: string | null }
  /** 区分（明細の報酬の行の名前。複数あれば「・」でつなぐ） */
  category: string
  /** 税抜の報酬の合計 */
  paid: number
  consumptionTax: number
  tax: number
  count: number
}

export interface PaymentReportModel {
  title: string
  rows: Array<[string, string]>
  note: string[]
}

export function buildPaymentReportModel(input: PaymentReportInput): PaymentReportModel {
  const note: string[] = []
  if (input.consumptionTax > 0) note.push(`消費税等の額 ${YEN.format(input.consumptionTax)} 円（支払金額は税抜）`)
  if (input.recipient.registrationNumber !== null) note.push(`登録番号 ${input.recipient.registrationNumber}`)
  note.push(`支払回数 ${input.count} 回`)
  const y = input.year
  return {
    title: `${y < 2019 ? `平成${y - 1988}` : `令和${y - 2018}`}年分　報酬、料金、契約金及び賞金の支払調書`,
    rows: [
      ['支払を受ける者　住所（居所）又は所在地', input.recipient.address ?? ''],
      [
        '支払を受ける者　氏名又は名称',
        input.recipient.tradeName !== null ? `${input.recipient.name}（${input.recipient.tradeName}）` : input.recipient.name,
      ],
      ['区分', input.category],
      ['細目', ''],
      ['支払金額', `${YEN.format(input.paid)} 円`],
      ['源泉徴収税額', `${YEN.format(input.tax)} 円`],
      ['支払者　住所（居所）又は所在地', input.payer.address ?? ''],
      ['支払者　氏名又は名称', input.payer.name],
      ['支払者　電話', input.payer.tel ?? ''],
    ],
    note,
  }
}
