'use client'

/**
 * 給与明細書・賞与明細書・支払明細書の入力（ADR 0021）。
 *
 * 【種類で書式が変わる】
 *   給与明細書（雇用・毎月）: 勤怠・支給・控除。支給の行に「非課税」（通勤手当など）の印
 *   賞与明細書（雇用・オプション）: 支給・控除。前月の給与から所得税の率を選ぶ
 *   支払明細書（業務委託）: 税抜の報酬・消費税・立替経費・源泉徴収税。相手の登録番号を載せる
 *   選べる種類は、個人の給与設定の「雇用か業務委託か」で決まる。
 *
 * 【支給と控除を分けて並べる】
 *   1 つの並びに「金額にマイナスを入れたら控除」とすると、
 *   打ち間違いがそのまま支給の増額になる。欄ごと分ける。
 *
 * 【合計をその場で出す】
 *   保存してから金額を知る形にすると、桁の間違いに気づけない。
 *   ここで出す合計は目安で、保存される値は DB が行から計算する（消費税も同じ式）。
 */

import { useActionState, useMemo, useRef, useState, useTransition } from 'react'
import { useFormStatus } from 'react-dom'

import { calculatePayrollAction } from '@/modules/payroll/actions'
import {
  categoriesFor,
  categoryLabel,
  categoryOf,
  type DeductionCategory,
  type ItemCategory,
} from '@/modules/payslips/domain/item-category'
import { AUTO_DEDUCTION_NAMES, type PayrollResult } from '@/modules/payroll/domain/calculate'
import { savePayslipAction } from '@/modules/payslips/actions'
import {
  ATTENDANCE_FIELDS,
  CONSUMPTION_TAX_RATES,
  DEDUCTION_LABELS,
  EARNING_LABELS,
  EMPLOYMENT_TYPE_LABELS,
  NET_LABELS,
  PAYSLIP_KIND_LABELS,
  PAYSLIP_TITLES,
  SUGGESTED_ITEMS,
  kindsFor,
  memberKindKey as previousKey,
  previewTotals,
  type Attendance,
  type AttendanceKey,
  type ConsumptionTaxRate,
  type EmploymentType,
  type PayslipKind,
  type PayslipSection,
} from '@/modules/payslips/domain/payslip'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'
import type { RoundMode } from '@/modules/shared/domain/integer-math'

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * 行の種類（041）。支給は「給与・手当」と「非課税の手当」を分けて選べるようにする
 * （種類と「税の対象か」を 1 つの選択にまとめ、欄を増やさない）。
 */
type RowKind = 'pay' | 'pay_nontax' | 'commute' | 'reimburse' | 'year_end' | DeductionCategory

interface Row {
  key: number
  name: string
  amount: string
  kind: RowKind
  /** 種類を人が選んだか（選んでいなければ、項目名から目安を入れる） */
  kindTouched: boolean
}

export interface PayslipLine {
  name: string
  amount: number
  taxable?: boolean
  category?: ItemCategory | null
}

/** 行の種類の選択肢（明細の種類ごと） */
function rowKindOptions(kind: PayslipKind, section: PayslipSection): Array<{ value: RowKind; label: string }> {
  if (section === 'earning') {
    if (kind === 'contract') return [{ value: 'pay', label: '報酬' }, { value: 'reimburse', label: '立替経費' }]
    if (kind === 'bonus') return [{ value: 'pay', label: '賞与' }, { value: 'pay_nontax', label: '非課税' }]
    return [
      { value: 'pay', label: '給与・手当' },
      { value: 'pay_nontax', label: '非課税の手当' },
      { value: 'commute', label: '通勤手当' },
      { value: 'reimburse', label: '立替経費' },
      { value: 'year_end', label: '年末調整の還付' },
    ]
  }
  return categoriesFor(kind, 'deduction').map((value) => ({
    value: value as DeductionCategory,
    label: categoryLabel(kind, 'deduction', value),
  }))
}

function rowKindOf(kind: PayslipKind, section: PayslipSection, line: { name: string; taxable?: boolean; category?: ItemCategory | null }): RowKind {
  const category = categoryOf(kind, { section, name: line.name, taxable: line.taxable !== false, category: line.category ?? null })
  if (section === 'earning' && category === 'pay' && line.taxable === false) return 'pay_nontax'
  return category as RowKind
}

/**
 * 明細の種類を変えて、選べない種類が残った行の扱い（例: 給与 → 業務委託で「通勤手当」が残った）。
 * 税の対象かどうかは変えずに、近い種類に寄せる。
 */
function fitKind(options: ReadonlyArray<{ value: RowKind }>, kind: RowKind): RowKind {
  if (options.some((option) => option.value === kind)) return kind
  const has = (value: RowKind): boolean => options.some((option) => option.value === value)
  if (kind === 'pay') return has('pay') ? 'pay' : options[0]!.value
  if (['pay_nontax', 'commute', 'reimburse', 'year_end'].includes(kind)) {
    if (has('reimburse')) return 'reimburse'
    if (has('pay_nontax')) return 'pay_nontax'
    return options[0]!.value
  }
  return has('other') ? 'other' : options[0]!.value
}

/** 行の種類から、保存する種類と「税の対象か」 */
function rowCategory(kind: RowKind): ItemCategory {
  return kind === 'pay_nontax' ? 'pay' : kind
}
function rowTaxable(kind: RowKind): boolean {
  return kind === 'pay'
}

export interface PayslipFormValues {
  payslipId: string | null
  memberId: string
  kind: PayslipKind
  year: number
  month: number
  payDate: string | null
  note: string | null
  attendance: Attendance
  consumptionTaxRate: ConsumptionTaxRate | null
  earnings: ReadonlyArray<PayslipLine>
  deductions: ReadonlyArray<PayslipLine>
}

export interface PayslipMemberOption {
  id: string
  name: string
  employmentType: EmploymentType | null
  registrationNumber: string | null
  tradeName: string | null
}

/** 個人・種類ごとの前回の明細（新しく作るとき、前回の内容から始めるため） */
export interface PreviousPayslip {
  /** 例: 2026年9月分 */
  label: string
  kind: PayslipKind
  attendance: Attendance
  consumptionTaxRate: ConsumptionTaxRate | null
  earnings: ReadonlyArray<PayslipLine>
  deductions: ReadonlyArray<PayslipLine>
  /** 前回の支払日を、作る月に合わせてずらした日（25 日払いなら 25 日）。前回に支払日が無ければ null */
  nextPayDate?: string | null
}

function isBlank(rows: readonly Row[]): boolean {
  return rows.every((row) => row.name.trim() === '' && row.amount.trim() === '')
}

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '保存しています…' : label}
    </button>
  )
}

function Messages({ state }: { state: ActionResult }) {
  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p
          className={state.status === 'error' ? 'notice error' : 'notice success'}
          role="status"
          style={{ whiteSpace: 'pre-wrap' }}
        >
          {state.message}
        </p>
      )}
      {state.fieldErrors !== undefined && Object.keys(state.fieldErrors).length > 0 && (
        <ul className="notice error">
          {Object.entries(state.fieldErrors).map(([field, message]) => (
            <li key={field}>{message}</li>
          ))}
        </ul>
      )}
    </>
  )
}

let nextKey = 1
function emptyRow(name = '', kind: RowKind = 'pay'): Row {
  return { key: nextKey++, name, amount: '', kind, kindTouched: false }
}

function toRows(items: ReadonlyArray<PayslipLine>, payslipKind: PayslipKind, section: PayslipSection): Row[] {
  const rows: Row[] = items.map((item) => ({
    key: nextKey++,
    name: item.name,
    amount: String(item.amount),
    kind: rowKindOf(payslipKind, section, item),
    kindTouched: true,
  }))
  // 必ず 1 行は空けておく。足すボタンを押さなくても打ち始められる
  rows.push(emptyRow('', section === 'earning' ? 'pay' : 'other'))
  return rows
}

function Section({
  section,
  kind,
  title,
  rows,
  setRows,
  suggestions,
}: {
  section: PayslipSection
  kind: PayslipKind
  title: string
  rows: Row[]
  setRows: (next: Row[]) => void
  suggestions: readonly string[]
}) {
  const update = (key: number, patch: Partial<Row>): void =>
    setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))

  const blankKind: RowKind = section === 'earning' ? 'pay' : 'other'
  const rename = (row: Row, name: string): void =>
    update(row.key, row.kindTouched ? { name } : { name, kind: name.trim() === '' ? blankKind : rowKindOf(kind, section, { name }) })

  const add = (name = ''): void =>
    setRows([...rows, emptyRow(name, name === '' ? blankKind : rowKindOf(kind, section, { name }))])
  const options = rowKindOptions(kind, section)

  const remove = (key: number): void =>
    setRows(rows.length <= 1 ? rows : rows.filter((row) => row.key !== key))

  const earning = section === 'earning'

  return (
    <section className="panel">
      <h2>{title}</h2>

      {/* スマホでは 1 行を「項目名」と「金額・印・消す」の 2 段に組み直す（globals.css の .slip-lines） */}
      <div className="table-scroll">
        <table className="slip-lines">
          <thead>
            <tr>
              <th>項目</th>
              <th className="amount">
                金額（円{kind === 'contract' && earning ? '・税抜' : ''}）
              </th>
              <th>種類</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="slip-name">
                  <input
                    name={`${section}_name`}
                    value={row.name}
                    onChange={(event) => rename(row, event.target.value)}
                    placeholder="項目名"
                    aria-label={`${title}の項目名`}
                  />
                </td>
                <td className="amount slip-amount">
                  <input
                    name={`${section}_amount`}
                    type="text"
                    inputMode="numeric"
                    value={row.amount}
                    onChange={(event) =>
                      update(row.key, {
                        amount: event.target.value.replace(/[^0-9]/g, '').slice(0, 10),
                      })
                    }
                    aria-label={`${title}の金額`}
                    placeholder="0"
                  />
                </td>
                <td className="slip-kind">
                  {earning && <input type="hidden" name={`${section}_taxable`} value={rowTaxable(fitKind(options, row.kind)) ? '1' : '0'} />}
                  <input type="hidden" name={`${section}_category`} value={rowCategory(fitKind(options, row.kind))} />
                  <select
                    value={fitKind(options, row.kind)}
                    onChange={(event) => update(row.key, { kind: event.target.value as RowKind, kindTouched: true })}
                    aria-label={`${row.name || title}の種類`}
                  >
                    {options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="slip-remove">
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => remove(row.key)}
                    disabled={rows.length <= 1}
                  >
                    消す
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">
        種類は項目名から目安で入ります。帳簿・年末調整・給与仕訳・納付の集計は、項目名ではなくこの種類で数えます
        {earning && kind !== 'contract' ? '（「非課税の手当」「通勤手当」「立替経費」「年末調整の還付」は所得税の対象外）' : ''}
        {earning && kind === 'contract' ? '（立替経費は消費税・源泉徴収の対象外）' : ''}。
      </p>

      <div className="button-row filter-row">
        <button type="button" className="button secondary" onClick={() => add()}>
          行を足す
        </button>
        {suggestions.map((name) => (
          <button key={name} type="button" className="button secondary" onClick={() => add(name)}>
            ＋ {name}
          </button>
        ))}
      </div>
    </section>
  )
}

/** 数字だけを残す（全角も半角に）。 */
function digits(value: string): string {
  return value
    .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[^0-9]/g, '')
    .slice(0, 10)
}

function rowsTotal(rows: Row[], filter: (row: Row) => boolean = () => true): number {
  return rows
    .filter((row) => row.name.trim() !== '' && filter(row))
    .reduce((sum, row) => sum + (row.amount === '' ? 0 : Number(row.amount)), 0)
}

const AUTO_NAMES: readonly string[] = AUTO_DEDUCTION_NAMES

/**
 * 総額から控除を出して、控除の欄に入れる（ADR 0018・0021）。
 *
 * 【入れるだけで保存しない】
 *   出した金額は控除の行に入るだけ。管理者が見て、直してから保存する。
 *   もう一度押すと、自動で入れる名前の行（健康保険料・所得税など）だけを置き換え、
 *   手で足した行（社宅費など）は残す。
 *
 * 【総額と支給の行】
 *   支給の行が空なら、総額から行を作る（給与: 基本給と通勤手当、賞与: 賞与、業務委託: 業務委託報酬）。
 *   支給の行があれば、その合計を総額として使う（食い違いを作らないため）。
 */
function PayrollCalculator({
  kind,
  payslipId,
  formRef,
  earnings,
  setEarnings,
  deductions,
  setDeductions,
}: {
  kind: PayslipKind
  payslipId: string | null
  formRef: React.RefObject<HTMLFormElement | null>
  earnings: Row[]
  setEarnings: (next: Row[]) => void
  deductions: Row[]
  setDeductions: (next: Row[]) => void
}) {
  const [grossInput, setGrossInput] = useState('')
  const [commuteInput, setCommuteInput] = useState('')
  const [previousInput, setPreviousInput] = useState('')
  const [noPrevious, setNoPrevious] = useState(false)
  const [longPeriod, setLongPeriod] = useState(false)
  const [result, setResult] = useState<PayrollResult | null>(null)
  const [pending, startTransition] = useTransition()

  // 業務委託は、源泉徴収の対象（税抜の報酬。立替経費を除く）で計算する
  // 年末調整の還付の行は、給与ではない（所得税の精算）ので、総額にも通勤手当にも入れない（040）
  // 立替経費の精算も賃金ではないので、社会保険料・雇用保険料・所得税のどれの対象にもしない（041）
  const isWage = (row: Row): boolean => row.kind !== 'year_end' && row.kind !== 'reimburse'
  const earningsTotal =
    kind === 'contract' ? rowsTotal(earnings, (row) => rowTaxable(row.kind)) : rowsTotal(earnings, isWage)
  const nonTaxableInRows = rowsTotal(earnings, (row) => !rowTaxable(row.kind) && isWage(row))
  const hasEarnings = rowsTotal(earnings) > 0

  const run = (): void => {
    const form = formRef.current
    if (form === null) return
    const data = new FormData(form)
    const memberId = String(data.get('member_id') ?? '')
    const year = Number(digits(String(data.get('year') ?? '')))
    const month = Number(digits(String(data.get('month') ?? '')))
    const payDateRaw = String(data.get('pay_date') ?? '')
    const payDate = payDateRaw === '' ? null : payDateRaw
    // 丙欄の 1 日あたりの額に使う（全角の数字も読む）
    const workDaysRaw = String(data.get('attendance_work_days') ?? '')
      .trim()
      .replace(/[０-９．]/g, (c) => (c === '．' ? '.' : String.fromCharCode(c.charCodeAt(0) - 0xfee0)))
    const workDays = workDaysRaw === '' || Number.isNaN(Number(workDaysRaw)) ? null : Number(workDaysRaw)

    const gross = hasEarnings ? earningsTotal : Number(grossInput === '' ? '0' : grossInput)
    const commute =
      kind === 'salary' ? (commuteInput !== '' ? Number(commuteInput) : hasEarnings ? nonTaxableInRows : 0) : 0

    if (hasEarnings && grossInput !== '' && Number(grossInput) !== earningsTotal) {
      setResult({
        ok: false,
        message: `総額（${YEN.format(Number(grossInput))} 円）と、支給の行の合計（${YEN.format(earningsTotal)} 円）が違います。支給の行を直すか、総額の欄を空にしてください。`,
      })
      return
    }

    startTransition(async () => {
      const next = await calculatePayrollAction({
        memberId,
        kind,
        gross,
        commute,
        payDate,
        year,
        month,
        payslipId,
        ...(kind === 'salary' ? { workDays } : {}),
        ...(kind === 'bonus'
          ? {
              previousSalary: noPrevious ? null : previousInput === '' ? undefined : Number(previousInput),
              longPeriod,
            }
          : {}),
      })
      setResult(next)
      if (!next.ok) return

      // 支給の行が空なら、総額から作る
      if (!hasEarnings) {
        const made: Row[] = []
        if (kind === 'salary') {
          made.push({ ...emptyRow('基本給'), amount: String(gross - commute) })
          if (commute > 0) made.push({ ...emptyRow('通勤手当', 'commute'), amount: String(commute) })
        } else if (kind === 'bonus') {
          made.push({ ...emptyRow('賞与'), amount: String(gross) })
        } else {
          made.push({ ...emptyRow('業務委託報酬'), amount: String(gross) })
        }
        made.push(emptyRow())
        setEarnings(made)
      }

      // 自動の行だけ置き換え、手で足した行は残す
      const autoNames: readonly string[] = next.autoNames ?? AUTO_NAMES
      const kept = deductions.filter((row) => row.name.trim() !== '' && !autoNames.includes(row.name.trim()))
      setDeductions([
        ...next.deductions.map((line) => ({ ...emptyRow(line.name, line.category), amount: String(line.amount), kindTouched: true })),
        ...kept,
        emptyRow('', 'other'),
      ])
    })
  }

  const grossLabel =
    kind === 'salary' ? '支給の総額（円）' : kind === 'bonus' ? '賞与の額（円）' : '報酬（税抜・円）'

  return (
    <section className="panel">
      <h2>{kind === 'contract' ? '報酬から計算' : '総額から計算'}</h2>
      <p className="hint">
        {kind === 'salary' &&
          '総額を入れて押すと、社会保険料・雇用保険料・所得税・住民税を出して控除の欄に入れます。個人の前提（標準報酬月額・扶養・住民税など）は「給与明細 → 個人」で登録します。'}
        {kind === 'bonus' &&
          '賞与の額を入れて押すと、標準賞与額（1,000 円未満切り捨て）から社会保険料を、前月の給与から所得税の率を選んで、控除の欄に入れます。住民税は賞与からは引きません。'}
        {kind === 'contract' &&
          '税抜の報酬を入れて押すと、源泉徴収税を出して差引の欄に入れます（消費税を分けて書くので、源泉徴収は税抜の額にかけます）。源泉徴収の区分は「給与明細 → 個人」で登録します。'}
        入るのは下書きです。金額を確かめてから保存してください。
      </p>

      {/* 見出しの行数が違っても入力欄の高さをそろえる */}
      <div className="button-row" style={{ alignItems: 'flex-end' }}>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="calc_gross">{grossLabel}</label>
          <input
            id="calc_gross"
            type="text"
            inputMode="numeric"
            value={grossInput}
            onChange={(event) => setGrossInput(digits(event.target.value))}
            placeholder={hasEarnings ? YEN.format(earningsTotal) : '例: 300000'}
            style={{ textAlign: 'right' }}
          />
        </div>
        {kind === 'salary' && (
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="calc_commute">うち非課税の通勤手当など（円）</label>
            <input
              id="calc_commute"
              type="text"
              inputMode="numeric"
              value={commuteInput}
              onChange={(event) => setCommuteInput(digits(event.target.value))}
              placeholder={hasEarnings ? YEN.format(nonTaxableInRows) : '0'}
              style={{ textAlign: 'right' }}
            />
          </div>
        )}
        {kind === 'bonus' && (
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="calc_previous">前月の給与（社会保険料等を引いた額・円）</label>
            <input
              id="calc_previous"
              type="text"
              inputMode="numeric"
              value={previousInput}
              disabled={noPrevious}
              onChange={(event) => setPreviousInput(digits(event.target.value))}
              placeholder="空なら自動"
              style={{ textAlign: 'right' }}
            />
          </div>
        )}
      </div>
      {kind === 'salary' && (
        <p className="hint">
          総額は通勤手当を含めた支給の合計です。支給の行を入れてあれば、空欄のままで行の合計（薄い字の額）を使います。
          通勤手当は所得税の対象から除き（非課税の限度額まで）、雇用保険料の対象には含めます。
          支払日を入れておいてください（料率・税額表・住民税の月を選ぶのに使います）。
        </p>
      )}
      {kind === 'bonus' && (
        <p className="hint">前月の給与は、空欄なら前月に払った給与明細書（支払日が前月のもの）から出します。</p>
      )}
      {kind === 'bonus' && (
        <div className="choice-group">
          <label className="choice">
            <input type="checkbox" checked={noPrevious} onChange={(event) => setNoPrevious(event.target.checked)} />
            <span>前月に給与を払っていない（入社した月の賞与など）</span>
          </label>
          <label className="choice">
            <input type="checkbox" checked={longPeriod} onChange={(event) => setLongPeriod(event.target.checked)} />
            <span>賞与の計算の対象の期間が 6 か月を超える</span>
          </label>
        </div>
      )}

      <div className="button-row">
        <button type="button" className="button" onClick={run} disabled={pending}>
          {pending ? '計算しています…' : '控除を計算して入れる'}
        </button>
      </div>

      {result !== null && !result.ok && (
        <p className="notice error" role="status">
          {result.message}
        </p>
      )}
      {result !== null && result.ok && (
        <div className="stack">
          <p className="notice success" role="status">
            {DEDUCTION_LABELS[kind]}の欄に入れました（まだ保存されていません）。
          </p>
          {result.warnings.length > 0 && (
            <ul className="notice error">
              {result.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
          <details>
            <summary>計算の根拠</summary>
            <ul>
              {result.basis.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </section>
  )
}

function AttendanceFields({ initial }: { initial: Attendance }) {
  return (
    <section className="panel">
      <h2>勤怠</h2>
      <p className="hint">給与明細書の上の段に出ます。空欄の項目は載りません。時間は 7.5 のように小数で入れます。</p>
      <div className="attendance-grid">
        {ATTENDANCE_FIELDS.map((field) => (
          <div className="field" key={field.key}>
            <label htmlFor={`attendance_${field.key}`}>
              {field.label}（{field.unit}）
            </label>
            <input
              id={`attendance_${field.key}`}
              name={`attendance_${field.key}`}
              type="text"
              inputMode="decimal"
              defaultValue={initial[field.key as AttendanceKey] ?? ''}
              style={{ textAlign: 'right' }}
            />
          </div>
        ))}
      </div>
    </section>
  )
}

export function PayslipForm({
  values,
  members,
  canChangeMember,
  previousByMember,
  appliedLabel = null,
  bonusEnabled,
  taxRound,
  lockTarget = false,
}: {
  values: PayslipFormValues
  members: ReadonlyArray<PayslipMemberOption>
  /** 新規作成のときだけメンバーを選べる（直すときに人を変えると、別の人の明細になってしまうため）。 */
  canChangeMember: boolean
  /**
   * 個人・種類ごとの前回の明細（新規作成のときだけ）。人を選ぶと、まだ何も入れていなければ前回の行を入れる。
   * 2026-10-25 利用者の指示「二回目以降は前月を自動入力して、そこから手動編集」。
   */
  previousByMember?: Readonly<Record<string, PreviousPayslip>>
  /** 最初から前回の内容を入れて開いたときの、前回の月（例: 2026年9月分） */
  appliedLabel?: string | null
  /** 賞与の明細を使う会社か（会社設定・オプション） */
  bonusEnabled: boolean
  /** 消費税の端数処理（請求書と同じ会社設定） */
  taxRound: RoundMode
  /** 訂正版のとき、種類と対象の年月を動かさない（元の明細と同じにする。038） */
  lockTarget?: boolean
}) {
  const [state, formAction] = useActionState(savePayslipAction, IDLE)
  const formRef = useRef<HTMLFormElement>(null)

  const [memberId, setMemberId] = useState(values.memberId)
  const [kind, setKind] = useState<PayslipKind>(values.kind)
  const [taxRate, setTaxRate] = useState<ConsumptionTaxRate | null>(values.consumptionTaxRate)
  const [attendance, setAttendance] = useState<Attendance>(values.attendance)
  const [formKey, setFormKey] = useState(0)
  const [earnings, setEarnings] = useState<Row[]>(() => toRows(values.earnings, values.kind, 'earning'))
  const [deductions, setDeductions] = useState<Row[]>(() => toRows(values.deductions, values.kind, 'deduction'))
  const [appliedFrom, setAppliedFrom] = useState<string | null>(appliedLabel)
  // 支払日も前回から引き継ぐ（2026-11-01）。給与では必須で、毎回打つ必要があった
  const [payDate, setPayDate] = useState<string>(values.payDate ?? '')

  const member = members.find((item) => item.id === memberId)
  const allowed = kindsFor(member?.employmentType ?? null, bonusEnabled || values.kind === 'bonus')
  const previous = previousByMember?.[previousKey(memberId, kind)]

  const applyPrevious = (item: PreviousPayslip): void => {
    setKind(item.kind)
    setTaxRate(item.consumptionTaxRate)
    setAttendance(item.attendance)
    setFormKey((value) => value + 1)
    setEarnings(toRows(item.earnings, item.kind, 'earning'))
    setDeductions(toRows(item.deductions, item.kind, 'deduction'))
    setAppliedFrom(item.label)
    const nextPayDate = item.nextPayDate ?? null
    if (nextPayDate !== null) setPayDate((current) => (current === '' ? nextPayDate : current))
  }

  const chooseKind = (next: PayslipKind, forMember: string): void => {
    setKind(next)
    if (next === 'contract' && taxRate === null) setTaxRate(10)
    setAppliedFrom(null)
    const item = previousByMember?.[previousKey(forMember, next)]
    if (item !== undefined && isBlank(earnings) && isBlank(deductions)) applyPrevious(item)
  }

  const chooseMember = (id: string): void => {
    setMemberId(id)
    setAppliedFrom(null)
    const target = members.find((item) => item.id === id)
    const kinds = kindsFor(target?.employmentType ?? null, bonusEnabled)
    // 雇用形態に合う種類にそろえる（業務委託の方を給与明細にしない）
    const nextKind = kinds.includes(kind) ? kind : kinds[0]!
    chooseKind(nextKind, id)
  }

  const totals = useMemo(() => {
    const toItems = (rows: Row[], section: PayslipSection) =>
      rows.map((row) => ({
        section,
        name: row.name,
        amount: row.amount === '' ? 0 : Number(row.amount),
        taxable: section === 'earning' ? rowTaxable(row.kind) : true,
      }))
    return previewTotals([...toItems(earnings, 'earning'), ...toItems(deductions, 'deduction')], {
      rate: kind === 'contract' ? taxRate : null,
      mode: taxRound,
    })
  }, [earnings, deductions, kind, taxRate, taxRound])

  const nonTaxable = rowsTotal(earnings, (row) => !rowTaxable(row.kind))

  return (
    <form data-action-status={state.status} ref={formRef} action={formAction} className="stack">
      {values.payslipId !== null && <input type="hidden" name="payslip_id" value={values.payslipId} />}
      <Messages state={state} />

      <section className="panel">
        <h2>対象</h2>

        <div className="field">
          <label htmlFor="member_id">誰の明細か</label>
          {canChangeMember ? (
            <select id="member_id" name="member_id" value={memberId} onChange={(event) => chooseMember(event.target.value)} required>
              <option value="">（選んでください）</option>
              {members.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.employmentType === 'contractor' ? '（業務委託）' : ''}
                </option>
              ))}
            </select>
          ) : (
            <>
              <input type="hidden" name="member_id" value={values.memberId} />
              <p>{member?.name ?? '—'}</p>
            </>
          )}
          {canChangeMember && appliedFrom !== null && (
            <p className="hint success-hint">
              前回（{appliedFrom}）の内容を入れました。今回の金額に直してから保存してください。
            </p>
          )}
          {canChangeMember && appliedFrom === null && previous !== undefined && (
            <div className="button-row">
              <button type="button" className="button secondary" onClick={() => applyPrevious(previous)}>
                前回（{previous.label}）の内容を入れる
              </button>
              <span className="hint">いま入っている行は置き換わります。</span>
            </div>
          )}
        </div>

        <fieldset className="field">
          <legend>明細の種類</legend>
          {lockTarget ? (
            <>
              <input type="hidden" name="kind" value={kind} />
              <p>
                {PAYSLIP_KIND_LABELS[kind]} → {PAYSLIP_TITLES[kind]}
              </p>
            </>
          ) : (
            <div className="choice-group">
              {allowed.map((item) => (
                <label key={item} className="choice">
                  <input
                    type="radio"
                    name="kind"
                    value={item}
                    checked={kind === item}
                    onChange={() => chooseKind(item, memberId)}
                  />
                  <span>
                    {PAYSLIP_KIND_LABELS[item]} → {PAYSLIP_TITLES[item]}
                  </span>
                </label>
              ))}
            </div>
          )}
          {!lockTarget && memberId !== '' && member?.employmentType === null && (
            <p className="hint">
              この方は「雇用か業務委託か」が未登録です。給与明細 →「個人」で登録すると、種類が自動で決まります。
            </p>
          )}
          {member?.employmentType !== null && member?.employmentType !== undefined && (
            <p className="hint">個人の設定: {EMPLOYMENT_TYPE_LABELS[member.employmentType]}</p>
          )}
        </fieldset>

        <div className="button-row">
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="year">対象の年</label>
            <input id="year" name="year" type="text" inputMode="numeric" defaultValue={values.year} readOnly={lockTarget} required />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="month">対象の月</label>
            <input id="month" name="month" type="text" inputMode="numeric" defaultValue={values.month} readOnly={lockTarget} required />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="pay_date">支払日{kind === 'contract' ? '（任意）' : ''}</label>
            <input
              id="pay_date"
              name="pay_date"
              type="date"
              value={payDate}
              onChange={(event) => setPayDate(event.target.value)}
            />
          </div>
        </div>
        {kind !== 'contract' && (
          <p className="hint">支払日は、料率・税額表・住民税の月を選ぶのに使います。必ず入れてください。</p>
        )}
        {lockTarget && (
          <p className="hint">訂正版は、元の明細と同じ人・同じ種類・同じ対象月のままです（支払日は直せます）。</p>
        )}

        {kind === 'contract' && (
          <div className="field">
            <label htmlFor="consumption_tax_rate">消費税</label>
            <select
              id="consumption_tax_rate"
              name="consumption_tax_rate"
              value={taxRate === null ? '' : String(taxRate)}
              onChange={(event) =>
                setTaxRate(event.target.value === '' ? null : (Number(event.target.value) as ConsumptionTaxRate))
              }
            >
              {CONSUMPTION_TAX_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}%（税抜の報酬に足す）
                </option>
              ))}
              <option value="">載せない（報酬に消費税を含めている・払わない）</option>
            </select>
            <p className="hint">
              {member?.registrationNumber
                ? `登録番号 ${member.registrationNumber}${member.tradeName ? `（${member.tradeName}）` : ''} を支払明細書に載せます。`
                : '登録番号が未登録です（適格請求書発行事業者でない方は空のままで構いません）。登録している方は、給与明細 →「個人」で入れると支払明細書に載ります。'}
            </p>
          </div>
        )}
      </section>

      {kind === 'salary' && <AttendanceFields key={`attendance-${formKey}`} initial={attendance} />}

      <Section
        section="earning"
        kind={kind}
        title={kind === 'contract' ? '報酬（税抜）・立替経費' : EARNING_LABELS[kind]}
        rows={earnings}
        setRows={setEarnings}
        suggestions={SUGGESTED_ITEMS[kind].earnings}
      />

      <PayrollCalculator
        kind={kind}
        payslipId={values.payslipId}
        formRef={formRef}
        earnings={earnings}
        setEarnings={setEarnings}
        deductions={deductions}
        setDeductions={setDeductions}
      />

      <Section
        section="deduction"
        kind={kind}
        title={kind === 'contract' ? '差引（源泉徴収税など）' : DEDUCTION_LABELS[kind]}
        rows={deductions}
        setRows={setDeductions}
        suggestions={SUGGESTED_ITEMS[kind].deductions}
      />

      <section className="panel">
        <h2>金額の目安</h2>
        <div className="stat-grid">
          {kind === 'contract' ? (
            <>
              <div className="stat">
                <div className="stat-label">報酬（税抜）</div>
                <div className="stat-value">{YEN.format(totals.taxable)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">消費税{taxRate === null ? '' : `（${taxRate}%）`}</div>
                <div className="stat-value">{YEN.format(totals.consumptionTax)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">立替経費</div>
                <div className="stat-value">{YEN.format(nonTaxable)}</div>
              </div>
            </>
          ) : (
            <div className="stat">
              <div className="stat-label">{EARNING_LABELS[kind]}の合計</div>
              <div className="stat-value">{YEN.format(totals.gross)}</div>
            </div>
          )}
          <div className="stat">
            <div className="stat-label">{kind === 'contract' ? '差引' : DEDUCTION_LABELS[kind]}の合計</div>
            <div className="stat-value">{YEN.format(totals.deduction)}</div>
          </div>
          <div className="stat emphasise">
            <div className="stat-label">{NET_LABELS[kind]}</div>
            <div className="stat-value">{YEN.format(totals.net)}</div>
          </div>
        </div>
        <p className="muted">
          ここに出ているのは目安です。保存すると、入力した行から計算し直した金額（消費税も）が確定します。
        </p>

        <div className="field">
          <label htmlFor="note">備考（任意）</label>
          <textarea id="note" name="note" defaultValue={values.note ?? ''} rows={3} />
          <p className="hint">PDF の下部に出ます。</p>
        </div>

        <Submit label="保存する（まだ送信されません）" />
      </section>
    </form>
  )
}
