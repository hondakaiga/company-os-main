'use client'

/**
 * 月の明細の作業台（管理者。2026-10-27・ADR 0027）。
 *
 * 【利用者の指示 2026-10-27】
 *   「全員分まとめてはそれで作成し、1人だけ編集等も可能ですか？」
 *   「ボタンがかなり多くなると思いますがレイアウトにはきちんと熟考し安っぽく、AIっぽくは避けてください」
 *
 * 【画面の組み立て】
 *   - 行ごとのボタンは置かない。その月に明細を払う人を 1 行ずつ並べ、名前を押すとその人の明細（無ければ作る画面）を開く。
 *     1 人だけ直すのは、これまでどおり明細の画面から行う
 *   - まとめての操作は、行を選んだときだけ画面の下に出る帯にまとめる（ボタンは「作る」「送る」の 2 つだけ）。
 *     選んだ行のうち、作れる・送れる件数をボタンに出す（作れない行・送れない行を選んでいても押せる）
 *   - 押すと帯の上に確認が開き、誰に・いくらを並べてから実行する（送信は取り消せないため）
 *   - 実行は 1 件ずつ順に行い、帯に進み具合を出す。失敗した人だけ理由を残す
 */

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState } from 'react'

import { createPayslipFromPreviousAction } from '@/modules/payslips/bulk-actions'
import { sendPayslipFromListAction } from '@/modules/payslips/actions'

const YEN = new Intl.NumberFormat('ja-JP')

export interface MonthRow {
  key: string
  memberId: string
  name: string
  kind: 'salary' | 'bonus' | 'contract'
  kindLabel: string
  state: 'missing' | 'unsent' | 'sent' | 'other'
  href: string
  slipId: string | null
  netTotal: number | null
  payDateText: string | null
  badge: { label: string; tone: string }
  sendError: boolean
  recipients: string[]
  previous: { label: string; netTotal: number; nextPayDate: string | null } | null
  creatable: boolean
  sendable: boolean
}

type Filter = 'all' | 'missing' | 'unsent' | 'sent'

interface Outcome {
  ok: boolean
  message: string
}

interface Run {
  action: 'create' | 'send'
  /** この回に実行した行 */
  keys: string[]
  total: number
  done: number
  current: string | null
  finished: boolean
}

const FILTERS: ReadonlyArray<{ key: Filter; label: string }> = [
  { key: 'all', label: 'すべて' },
  { key: 'missing', label: '未作成' },
  { key: 'unsent', label: '送信前' },
  { key: 'sent', label: '送信済み' },
]

/** 支払日を空にしたときに入る日を、選んだ人の分だけ示す */
function payDateHint(rows: readonly MonthRow[]): string {
  const dates = [...new Set(rows.map((row) => row.previous?.nextPayDate ?? null))]
  const text = (value: string): string => {
    const [, month, day] = value.split('-')
    // 「11 月」の間で折り返さない
    return `${Number(month)}\u00a0月\u00a0${Number(day)}\u00a0日`
  }
  const known = dates.filter((value): value is string => value !== null).sort()
  if (known.length === 0) return '空欄なら、前回の支払日を同じ月数だけずらします。'
  const listed = known.length <= 3 ? known.map(text).join('・') : `${text(known[0]!)} など`
  return known.length === 1 && dates.length === 1
    ? `空欄なら、前回の支払日を同じ月数だけずらして ${listed} にします。`
    : `空欄なら、前回の支払日を同じ月数だけずらします（人によって ${listed}）。`
}

export function MonthWorkspace({
  year,
  month,
  rows,
  mailReady,
}: {
  year: number
  month: number
  rows: MonthRow[]
  mailReady: boolean
}) {
  const router = useRouter()
  const [filter, setFilter] = useState<Filter>('all')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [sheet, setSheet] = useState<'create' | 'send' | null>(null)
  const [payDate, setPayDate] = useState('')
  const [recalculate, setRecalculate] = useState(true)
  const [run, setRun] = useState<Run | null>(null)
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map())

  const counts = useMemo(
    () => ({
      all: rows.length,
      missing: rows.filter((row) => row.state === 'missing').length,
      unsent: rows.filter((row) => row.state === 'unsent').length,
      sent: rows.filter((row) => row.state === 'sent').length,
    }),
    [rows],
  )
  const visible = filter === 'all' ? rows : rows.filter((row) => row.state === filter)
  const actionable = (row: MonthRow): boolean => row.creatable || (row.sendable && mailReady)
  const visibleActionable = visible.filter(actionable)

  const chosen = rows.filter((row) => selected.has(row.key))
  const toCreate = chosen.filter((row) => row.creatable)
  const toSend = chosen.filter((row) => row.sendable && mailReady)
  const sendTotal = toSend.reduce((acc, row) => acc + (row.netTotal ?? 0), 0)
  const busy = run !== null && !run.finished

  const toggle = (key: string): void => {
    const next = new Set(selected)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setSelected(next)
  }
  const allChecked = visibleActionable.length > 0 && visibleActionable.every((row) => selected.has(row.key))
  const toggleAll = (): void => {
    const next = new Set(selected)
    for (const row of visibleActionable) {
      if (allChecked) next.delete(row.key)
      else next.add(row.key)
    }
    setSelected(next)
  }

  const execute = async (action: 'create' | 'send'): Promise<void> => {
    const targets = action === 'create' ? toCreate : toSend
    if (targets.length === 0) return
    const keys = targets.map((row) => row.key)
    const results = new Map(outcomes)
    for (const key of keys) results.delete(key)
    for (const [index, row] of targets.entries()) {
      setRun({ action, keys, total: targets.length, done: index, current: row.name, finished: false })
      try {
        if (action === 'create') {
          const result = await createPayslipFromPreviousAction({
            memberId: row.memberId,
            kind: row.kind === 'contract' ? 'contract' : 'salary',
            year,
            month,
            payDate: payDate === '' ? null : payDate,
            recalculate,
          })
          results.set(
            row.key,
            result.ok
              ? { ok: true, message: result.notes.length > 0 ? `作成しました。${result.notes.map((note) => note.replace(/。$/, '')).join('。')}。` : '作成しました。' }
              : { ok: false, message: result.message },
          )
        } else {
          const result = await sendPayslipFromListAction(row.slipId!)
          results.set(row.key, { ok: result.ok, message: result.ok ? '送信しました。' : result.message })
        }
      } catch {
        results.set(row.key, { ok: false, message: '通信が切れたか、時間内に終わりませんでした。画面を読み込み直して状態を確かめてください。' })
      }
      setOutcomes(new Map(results))
    }
    setRun({ action, keys, total: targets.length, done: targets.length, current: null, finished: true })
    // 成功した行は選択から外す（失敗した行は選んだまま。直してからもう一度押せる）
    setSelected(new Set([...selected].filter((key) => results.get(key)?.ok !== true)))
    router.refresh()
  }

  const closeSheet = (): void => {
    setSheet(null)
    setRun(null)
  }

  const runOutcomes = run === null ? [] : run.keys.flatMap((key) => {
    const outcome = outcomes.get(key)
    return outcome === undefined ? [] : [[key, outcome] as const]
  })
  const failures = runOutcomes.filter(([, outcome]) => !outcome.ok)
  const noted = runOutcomes.filter(
    ([, outcome]) => outcome.ok && outcome.message !== '作成しました。' && outcome.message !== '送信しました。',
  )
  const nameOf = (key: string): string => rows.find((row) => row.key === key)?.name ?? ''

  const progress = counts.all === 0 ? 0 : Math.round((counts.sent / counts.all) * 100)
  const barOpen = selected.size > 0 || sheet !== null || run !== null

  return (
    <section className="panel payroll-month">
      <div className="payroll-month-head">
        <div>
          <h2>
            {year}年{month}月分
          </h2>
          <p className="payroll-month-sub">
            {counts.all} 人 ・ 未作成 {counts.missing} ・ 送信前 {counts.unsent} ・ 送信済み {counts.sent}
          </p>
        </div>
        <div className="payroll-progress" aria-label={`送信済み ${counts.sent} / ${counts.all}`}>
          <span className="payroll-progress-figure">
            {counts.sent}
            <small> / {counts.all} 送信済み</small>
          </span>
          <span className="payroll-progress-track">
            <span style={{ width: `${progress}%` }} />
          </span>
        </div>
      </div>

      <div className="segmented" role="group" aria-label="表示する明細">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            aria-pressed={filter === item.key}
            onClick={() => setFilter(item.key)}
          >
            {item.label}
            <span className="segmented-count">{counts[item.key]}</span>
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="muted payroll-month-empty">該当する明細はありません。</p>
      ) : (
        <div className="table-scroll">
          <table className="payroll-month-table">
            <thead>
              <tr>
                <th className="col-check">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    disabled={visibleActionable.length === 0 || busy}
                    onChange={toggleAll}
                    aria-label="作れる・送れる明細をすべて選ぶ"
                  />
                </th>
                <th>氏名</th>
                <th className="amount">差引支給額</th>
                <th>支払日</th>
                <th>状態</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const outcome = outcomes.get(row.key)
                const can = actionable(row)
                return (
                  <tr key={row.key} className={selected.has(row.key) ? 'is-selected' : undefined}>
                    <td className="col-check">
                      <input
                        type="checkbox"
                        checked={selected.has(row.key)}
                        disabled={!can || busy}
                        onChange={() => toggle(row.key)}
                        aria-label={`${row.name}を選ぶ`}
                      />
                    </td>
                    <td className="col-name">
                      <Link href={row.href} prefetch={false}>
                        {row.name}
                      </Link>
                      <span className="col-kind">{row.kindLabel}</span>
                      {outcome !== undefined && (
                        <span className={outcome.ok ? 'row-outcome' : 'row-outcome is-error'} title={outcome.message}>
                          {outcome.ok && outcome.message.startsWith('作成しました。') && outcome.message !== '作成しました。'
                            ? '作成しました（確かめることがあります）'
                            : outcome.message}
                        </span>
                      )}
                    </td>
                    <td className="amount col-amount">
                      {row.netTotal !== null ? (
                        `${YEN.format(row.netTotal)} 円`
                      ) : row.previous !== null ? (
                        <span className="faint">前回 {YEN.format(row.previous.netTotal)} 円</span>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td className="col-date">{row.payDateText ?? <span className="faint">—</span>}</td>
                    <td className="col-status">
                      <span className={`badge tone-${row.badge.tone}`}>{row.badge.label}</span>
                      {row.state === 'missing' && row.previous === null && <span className="faint col-note">前回なし</span>}
                      {row.sendError && <span className="warning col-note">送信に失敗</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="hint">
        名前を押すと、その人の明細を開きます（まだ無ければ作る画面）。1 人だけ直す・送るときはそこから行います。
        まとめて作る・送るときは、左の欄で選ぶと画面の下に操作が出ます。
        {!mailReady && ' メール送信の設定がまだのため、まとめて送ることはできません。'}
      </p>

      {barOpen && (
        <div className="bulk-dock">
          {sheet !== null && (
            <div className="bulk-sheet" role="dialog" aria-label={sheet === 'create' ? 'まとめて作る' : 'まとめて送る'}>
              {run === null ? (
                sheet === 'create' ? (
                  <>
                    <h3>前回の内容で {toCreate.length} 人分を作る</h3>
                    <div className="bulk-sheet-list">
                      <table>
                        <thead>
                          <tr>
                            <th>氏名</th>
                            <th>写す明細</th>
                            <th className="amount">前回の差引支給額</th>
                          </tr>
                        </thead>
                        <tbody>
                          {toCreate.map((row) => (
                            <tr key={row.key}>
                              <td>{row.name}</td>
                              <td>{row.previous?.label}</td>
                              <td className="amount">{YEN.format(row.previous?.netTotal ?? 0)} 円</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="bulk-sheet-options">
                      <div className="field">
                        <label htmlFor="bulk_pay_date">支払日</label>
                        <input id="bulk_pay_date" type="date" value={payDate} onChange={(event) => setPayDate(event.target.value)} />
                        <p className="hint">{payDateHint(toCreate)}</p>
                      </div>
                      <fieldset className="field">
                        <legend>控除</legend>
                        <label className="radio">
                          <input type="radio" name="bulk_recalc" checked={recalculate} onChange={() => setRecalculate(true)} />
                          支給から計算し直す（社会保険料・雇用保険料・所得税・住民税）
                        </label>
                        <label className="radio">
                          <input type="radio" name="bulk_recalc" checked={!recalculate} onChange={() => setRecalculate(false)} />
                          前回と同じ金額にする
                        </label>
                      </fieldset>
                    </div>
                    <p className="hint">
                      支給・勤怠は前回の明細を写します（年末調整の行は写しません）。残業代など月で変わる分は、作った後に名前を押して直してください。
                      作るだけで、本人には送りません。
                    </p>
                    <div className="bulk-sheet-actions">
                      <button type="button" className="button" onClick={() => void execute('create')}>
                        {toCreate.length} 人分を作る
                      </button>
                      <button type="button" className="button secondary" onClick={closeSheet}>
                        やめる
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <h3>{toSend.length} 人に送る</h3>
                    <div className="bulk-sheet-list">
                      <table>
                        <thead>
                          <tr>
                            <th>氏名</th>
                            <th>送信先</th>
                            <th className="amount">差引支給額</th>
                          </tr>
                        </thead>
                        <tbody>
                          {toSend.map((row) => (
                            <tr key={row.key}>
                              <td>
                                {row.name}
                                <span className="col-kind">{row.kindLabel}</span>
                              </td>
                              <td className="mail">{row.recipients.join(', ')}</td>
                              <td className="amount">{YEN.format(row.netTotal ?? 0)} 円</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr>
                            <td colSpan={2}>合計</td>
                            <td className="amount">{YEN.format(sendTotal)} 円</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                    <p className="hint">
                      1 人ずつ PDF を作って順に送ります（1 人数秒）。送ったものは取り消せません。終わるまで画面を閉じないでください。
                      送信先を変えるときは、名前を押して 1 人ずつ送ってください。
                    </p>
                    <div className="bulk-sheet-actions">
                      <button type="button" className="button" onClick={() => void execute('send')}>
                        {toSend.length} 人に送る（合計 {YEN.format(sendTotal)} 円）
                      </button>
                      <button type="button" className="button secondary" onClick={closeSheet}>
                        やめる
                      </button>
                    </div>
                  </>
                )
              ) : (
                <>
                  <h3>
                    {run.finished
                      ? `${run.action === 'create' ? '作成' : '送信'}が終わりました`
                      : `${run.action === 'create' ? '作っています' : '送っています'}（${run.done + 1} / ${run.total}）`}
                  </h3>
                  <div className="bulk-meter" aria-hidden="true">
                    <span style={{ width: `${Math.round(((run.finished ? run.total : run.done) / run.total) * 100)}%` }} />
                  </div>
                  {!run.finished && <p className="muted">{run.current} さんの分。画面を閉じずにお待ちください。</p>}
                  {run.finished && (
                    <>
                      <p>
                        {run.total} 件のうち {run.total - failures.length} 件を{run.action === 'create' ? '作りました' : '送りました'}。
                        {failures.length > 0 && ` ${failures.length} 件はできませんでした（選んだままにしてあります）。`}
                      </p>
                      {failures.length > 0 && (
                        <ul className="bulk-issues is-error">
                          {failures.map(([key, outcome]) => (
                            <li key={key}>
                              <strong>{nameOf(key)}</strong> {outcome.message}
                            </li>
                          ))}
                        </ul>
                      )}
                      {noted.length > 0 && (
                        <ul className="bulk-issues">
                          {noted.map(([key, outcome]) => (
                            <li key={key}>
                              <strong>{nameOf(key)}</strong> {outcome.message}
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="bulk-sheet-actions">
                        <button type="button" className="button secondary" onClick={closeSheet}>
                          閉じる
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          <div className="bulk-bar" role="toolbar" aria-label="選んだ明細の操作">
            <span className="bulk-bar-count">
              <strong>{selected.size}</strong> 件を選択中
            </span>
            <button type="button" className="bulk-bar-clear" disabled={busy} onClick={() => setSelected(new Set())}>
              選択を外す
            </button>
            <span className="bulk-bar-spacer" />
            <button
              type="button"
              className="button secondary"
              disabled={toCreate.length === 0 || busy}
              onClick={() => {
                setRun(null)
                setSheet('create')
              }}
            >
              前回の内容で作る<span className="bulk-bar-num">{toCreate.length}</span>
            </button>
            <button
              type="button"
              className="button"
              disabled={toSend.length === 0 || busy}
              onClick={() => {
                setRun(null)
                setSheet('send')
              }}
            >
              本人に送る<span className="bulk-bar-num">{toSend.length}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
