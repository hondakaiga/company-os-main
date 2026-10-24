'use client'

/**
 * 給与明細 / 支払明細書の入力。
 *
 * 【支給と控除を分けて並べる】
 *   1 つの並びに「金額にマイナスを入れたら控除」とすると、
 *   打ち間違いがそのまま支給の増額になる。欄ごと分ける。
 *
 * 【合計をその場で出す】
 *   保存してから金額を知る形にすると、桁の間違いに気づけない。
 *   ここで出す合計は目安で、保存される値は DB が行から計算する。
 *
 * 【よく使う項目を押して足せる】
 *   毎回ゼロから項目名を打つのは手間が大きい。
 *   一般的な名前だけを候補に置き、金額は入れない（会社ごとに違うため）。
 */

import { useActionState, useMemo, useRef, useState, useTransition } from 'react'
import { useFormStatus } from 'react-dom'

import { calculatePayrollAction } from '@/modules/payroll/actions'
import { AUTO_DEDUCTION_NAMES, type PayrollResult } from '@/modules/payroll/domain/calculate'
import { savePayslipAction } from '@/modules/payslips/actions'
import {
  DEDUCTION_LABELS,
  EARNING_LABELS,
  NET_LABELS,
  PAYSLIP_KINDS,
  PAYSLIP_KIND_LABELS,
  SUGGESTED_ITEMS,
  previewTotals,
  type PayslipKind,
  type PayslipSection,
} from '@/modules/payslips/domain/payslip'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

const YEN = new Intl.NumberFormat('ja-JP')

interface Row {
  key: number
  name: string
  amount: string
}

export interface PayslipFormValues {
  payslipId: string | null
  memberId: string
  kind: PayslipKind
  year: number
  month: number
  payDate: string | null
  note: string | null
  earnings: ReadonlyArray<{ name: string; amount: number }>
  deductions: ReadonlyArray<{ name: string; amount: number }>
}

/** 人ごとの前回の明細（新しく作るとき、前回の内容から始めるため） */
export interface PreviousPayslip {
  /** 例: 2026年9月分 */
  label: string
  kind: PayslipKind
  earnings: ReadonlyArray<{ name: string; amount: number }>
  deductions: ReadonlyArray<{ name: string; amount: number }>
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
function toRows(items: ReadonlyArray<{ name: string; amount: number }>): Row[] {
  const rows = items.map((item) => ({
    key: nextKey++,
    name: item.name,
    amount: String(item.amount),
  }))
  // 必ず 1 行は空けておく。足すボタンを押さなくても打ち始められる
  rows.push({ key: nextKey++, name: '', amount: '' })
  return rows
}

function Section({
  section,
  title,
  rows,
  setRows,
  suggestions,
}: {
  section: PayslipSection
  title: string
  rows: Row[]
  setRows: (next: Row[]) => void
  suggestions: readonly string[]
}) {
  const update = (key: number, patch: Partial<Row>): void =>
    setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))

  const add = (name = ''): void => setRows([...rows, { key: nextKey++, name, amount: '' }])

  const remove = (key: number): void =>
    setRows(rows.length <= 1 ? rows : rows.filter((row) => row.key !== key))

  return (
    <section className="panel">
      <h2>{title}</h2>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>項目</th>
              <th className="amount">金額（円）</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td>
                  <input
                    name={`${section}_name`}
                    value={row.name}
                    onChange={(event) => update(row.key, { name: event.target.value })}
                    placeholder="項目名"
                    aria-label={`${title}の項目名`}
                  />
                </td>
                <td className="amount">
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
                    style={{ width: '8em', textAlign: 'right' }}
                  />
                </td>
                <td className="row-actions">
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

      <div className="button-row filter-row">
        <button type="button" className="button secondary" onClick={() => add()}>
          行を足す
        </button>
        {suggestions.map((name) => (
          <button
            key={name}
            type="button"
            className="button secondary"
            onClick={() => add(name)}
          >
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
 * 総額から控除を出して、控除の欄に入れる（ADR 0018）。
 *
 * 【入れるだけで保存しない】
 *   出した金額は控除の行に入るだけ。管理者が見て、直してから保存する。
 *   もう一度押すと、自動で入れる名前の行（健康保険料・所得税など）だけを置き換え、
 *   手で足した行（社宅費など）は残す。
 *
 * 【総額と支給の行】
 *   支給の行が空なら、総額から「基本給」（と「通勤手当」）の行を作る。
 *   支給の行があれば、その合計を総額として使う（食い違いを作らないため）。
 */
function PayrollCalculator({
  kind,
  formRef,
  earnings,
  setEarnings,
  deductions,
  setDeductions,
}: {
  kind: PayslipKind
  formRef: React.RefObject<HTMLFormElement | null>
  earnings: Row[]
  setEarnings: (next: Row[]) => void
  deductions: Row[]
  setDeductions: (next: Row[]) => void
}) {
  const [grossInput, setGrossInput] = useState('')
  const [commuteInput, setCommuteInput] = useState('')
  const [result, setResult] = useState<PayrollResult | null>(null)
  const [pending, startTransition] = useTransition()

  const earningsTotal = rowsTotal(earnings)
  const commuteInRows = rowsTotal(earnings, (row) => row.name.includes('通勤'))
  const hasEarnings = earningsTotal > 0

  const run = (): void => {
    const form = formRef.current
    if (form === null) return
    const data = new FormData(form)
    const memberId = String(data.get('member_id') ?? '')
    const year = Number(digits(String(data.get('year') ?? '')))
    const month = Number(digits(String(data.get('month') ?? '')))
    const payDateRaw = String(data.get('pay_date') ?? '')
    const payDate = payDateRaw === '' ? null : payDateRaw

    const gross = hasEarnings ? earningsTotal : Number(grossInput === '' ? '0' : grossInput)
    const commute =
      kind === 'salary'
        ? commuteInput !== ''
          ? Number(commuteInput)
          : hasEarnings
            ? commuteInRows
            : 0
        : 0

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
      })
      setResult(next)
      if (!next.ok) return

      // 支給の行が空なら、総額から作る
      if (!hasEarnings) {
        const made: Row[] = []
        if (kind === 'salary') {
          made.push({ key: nextKey++, name: '基本給', amount: String(gross - commute) })
          if (commute > 0) made.push({ key: nextKey++, name: '通勤手当', amount: String(commute) })
        } else {
          made.push({ key: nextKey++, name: '報酬', amount: String(gross) })
        }
        made.push({ key: nextKey++, name: '', amount: '' })
        setEarnings(made)
      }

      // 自動の行だけ置き換え、手で足した行は残す
      const kept = deductions.filter(
        (row) => row.name.trim() !== '' && !AUTO_NAMES.includes(row.name.trim()),
      )
      setDeductions([
        ...next.deductions.map((line) => ({
          key: nextKey++,
          name: line.name,
          amount: String(line.amount),
        })),
        ...kept,
        { key: nextKey++, name: '', amount: '' },
      ])
    })
  }

  return (
    <section className="panel">
      <h2>総額から計算</h2>
      <p className="hint">
        {kind === 'salary'
          ? '総額を入れて押すと、社会保険料・雇用保険料・所得税・住民税を出して控除の欄に入れます。人ごとの前提（標準報酬月額・扶養・住民税など）は「給与明細 → 人ごと」で登録します。'
          : '総額を入れて押すと、源泉徴収税を出して控除の欄に入れます。源泉徴収の区分は「給与明細 → 人ごと」で登録します。'}
        入るのは下書きです。金額を確かめてから保存してください。
      </p>

      <div className="button-row">
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="calc_gross">{kind === 'salary' ? '支給の総額（円）' : '報酬の総額（円）'}</label>
          <input
            id="calc_gross"
            type="text"
            inputMode="numeric"
            value={grossInput}
            onChange={(event) => setGrossInput(digits(event.target.value))}
            placeholder={hasEarnings ? `支給の行の合計 ${YEN.format(earningsTotal)}` : '例: 300000'}
            style={{ textAlign: 'right' }}
          />
        </div>
        {kind === 'salary' && (
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="calc_commute">うち非課税の通勤手当（円）</label>
            <input
              id="calc_commute"
              type="text"
              inputMode="numeric"
              value={commuteInput}
              onChange={(event) => setCommuteInput(digits(event.target.value))}
              placeholder={hasEarnings ? `「通勤」の行 ${YEN.format(commuteInRows)}` : '0'}
              style={{ textAlign: 'right' }}
            />
          </div>
        )}
      </div>
      {kind === 'salary' && (
        <p className="hint">
          総額は通勤手当を含めた支給の合計です。通勤手当は所得税の対象から除き、雇用保険料の対象には含めます。
          支払日を入れておいてください（料率・税額表・住民税の月を選ぶのに使います）。
        </p>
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
            控除の欄に入れました（まだ保存されていません）。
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

export function PayslipForm({
  values,
  members,
  canChangeMember,
  previousByMember,
  appliedLabel = null,
}: {
  values: PayslipFormValues
  members: ReadonlyArray<{ id: string; name: string }>
  /** 新規作成のときだけメンバーを選べる（作り直すときは番号も変わるため）。 */
  canChangeMember: boolean
  /**
   * 人ごとの前回の明細（新規作成のときだけ）。人を選ぶと、まだ何も入れていなければ前回の行を入れる。
   * 2026-10-25 利用者の指示「二回目以降は前月を自動入力して、そこから手動編集」。
   */
  previousByMember?: Readonly<Record<string, PreviousPayslip>>
  /** 最初から前回の内容を入れて開いたときの、前回の月（例: 2026年9月分） */
  appliedLabel?: string | null
}) {
  const [state, formAction] = useActionState(savePayslipAction, IDLE)
  const formRef = useRef<HTMLFormElement>(null)

  const [memberId, setMemberId] = useState(values.memberId)
  const [kind, setKind] = useState<PayslipKind>(values.kind)
  const [earnings, setEarnings] = useState<Row[]>(() => toRows(values.earnings))
  const [deductions, setDeductions] = useState<Row[]>(() => toRows(values.deductions))
  const [appliedFrom, setAppliedFrom] = useState<string | null>(appliedLabel)

  const previous = previousByMember?.[memberId]

  const applyPrevious = (item: PreviousPayslip): void => {
    setKind(item.kind)
    setEarnings(toRows(item.earnings))
    setDeductions(toRows(item.deductions))
    setAppliedFrom(item.label)
  }

  const chooseMember = (id: string): void => {
    setMemberId(id)
    setAppliedFrom(null)
    const item = previousByMember?.[id]
    // 何も入れていないときだけ自動で入れる（入れかけの内容を消さない）
    if (item !== undefined && isBlank(earnings) && isBlank(deductions)) applyPrevious(item)
  }

  const totals = useMemo(() => {
    const toItems = (rows: Row[], section: PayslipSection) =>
      rows.map((row) => ({
        section,
        name: row.name,
        amount: row.amount === '' ? 0 : Number(row.amount),
      }))
    return previewTotals([
      ...toItems(earnings, 'earning'),
      ...toItems(deductions, 'deduction'),
    ])
  }, [earnings, deductions])

  return (
    <form ref={formRef} action={formAction} className="stack">
      {values.payslipId !== null && (
        <input type="hidden" name="payslip_id" value={values.payslipId} />
      )}
      <Messages state={state} />

      <section className="panel">
        <h2>対象</h2>

        <div className="field">
          <label htmlFor="member_id">誰の明細か</label>
          {canChangeMember ? (
            <select
              id="member_id"
              name="member_id"
              value={memberId}
              onChange={(event) => chooseMember(event.target.value)}
              required
            >
              <option value="">（選んでください）</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          ) : (
            <>
              <input type="hidden" name="member_id" value={values.memberId} />
              <p>{members.find((member) => member.id === values.memberId)?.name ?? '—'}</p>
            </>
          )}
          {canChangeMember && appliedFrom !== null && (
            <p className="hint success-hint">
              前回（{appliedFrom}）の内容を入れました。今月の金額に直してから保存してください。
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
          <legend>支払の種類</legend>
          <div className="choice-group">
            {PAYSLIP_KINDS.map((item) => (
              <label key={item} className="choice">
                <input
                  type="radio"
                  name="kind"
                  value={item}
                  checked={kind === item}
                  onChange={() => setKind(item)}
                />
                <span>{PAYSLIP_KIND_LABELS[item]}</span>
              </label>
            ))}
          </div>
          <p className="hint">
            種類によって表題と言葉づかいが変わります（給与明細／支払明細書）。
            源泉徴収税や社会保険料は、どちらも「{DEDUCTION_LABELS[kind]}」の行に入れます。
          </p>
        </fieldset>

        <div className="button-row">
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="year">対象の年</label>
            <input
              id="year"
              name="year"
              type="text"
              inputMode="numeric"
              defaultValue={values.year}
              required
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="month">対象の月</label>
            <input
              id="month"
              name="month"
              type="text"
              inputMode="numeric"
              defaultValue={values.month}
              required
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="pay_date">支払日（任意）</label>
            <input id="pay_date" name="pay_date" type="date" defaultValue={values.payDate ?? ''} />
          </div>
        </div>
      </section>

      <Section
        section="earning"
        title={EARNING_LABELS[kind]}
        rows={earnings}
        setRows={setEarnings}
        suggestions={SUGGESTED_ITEMS[kind].earnings}
      />

      <PayrollCalculator
        kind={kind}
        formRef={formRef}
        earnings={earnings}
        setEarnings={setEarnings}
        deductions={deductions}
        setDeductions={setDeductions}
      />

      <Section
        section="deduction"
        title={DEDUCTION_LABELS[kind]}
        rows={deductions}
        setRows={setDeductions}
        suggestions={SUGGESTED_ITEMS[kind].deductions}
      />

      <section className="panel">
        <h2>金額の目安</h2>
        <div className="stat-grid">
          <div className="stat">
            <div className="stat-label">{EARNING_LABELS[kind]}の合計</div>
            <div className="stat-value">{YEN.format(totals.gross)}</div>
          </div>
          <div className="stat">
            <div className="stat-label">{DEDUCTION_LABELS[kind]}の合計</div>
            <div className="stat-value">{YEN.format(totals.deduction)}</div>
          </div>
          <div className="stat emphasise">
            <div className="stat-label">{NET_LABELS[kind]}</div>
            <div className="stat-value">{YEN.format(totals.net)}</div>
          </div>
        </div>
        <p className="muted">
          ここに出ているのは目安です。保存すると、入力した行から計算し直した金額が確定します。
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
