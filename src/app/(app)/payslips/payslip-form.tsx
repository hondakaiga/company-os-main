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

import { useActionState, useMemo, useState } from 'react'
import { useFormStatus } from 'react-dom'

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

export function PayslipForm({
  values,
  members,
  canChangeMember,
}: {
  values: PayslipFormValues
  members: ReadonlyArray<{ id: string; name: string }>
  /** 新規作成のときだけメンバーを選べる（作り直すときは番号も変わるため）。 */
  canChangeMember: boolean
}) {
  const [state, formAction] = useActionState(savePayslipAction, IDLE)

  const [kind, setKind] = useState<PayslipKind>(values.kind)
  const [earnings, setEarnings] = useState<Row[]>(() => toRows(values.earnings))
  const [deductions, setDeductions] = useState<Row[]>(() => toRows(values.deductions))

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
    <form action={formAction} className="stack">
      {values.payslipId !== null && (
        <input type="hidden" name="payslip_id" value={values.payslipId} />
      )}
      <Messages state={state} />

      <section className="panel">
        <h2>対象</h2>

        <div className="field">
          <label htmlFor="member_id">誰の明細か</label>
          {canChangeMember ? (
            <select id="member_id" name="member_id" defaultValue={values.memberId} required>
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
