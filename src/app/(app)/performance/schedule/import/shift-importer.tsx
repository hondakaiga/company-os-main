'use client'

/**
 * シフト表の取り込みの画面（049・ADR 0035）。
 *
 * 貼る → アプリが表の読み方を推測 → 違うところを直す → 確認 → 取り込む、の 1 画面。
 * 読み取りは domain/shift-import.ts（純粋関数）。サーバーに送るのは人ごとの出勤日と、覚える指定だけ。
 */

import { useActionState, useMemo, useState, useTransition } from 'react'
import { useFormStatus } from 'react-dom'

import {
  buildShiftPlan,
  collectSymbols,
  detectLayout,
  layoutFor,
  markOf,
  matchMember,
  normalizeCell,
  orient,
  parseClipboardTable,
  shiftRows,
  type ShiftImportPreset,
  type ShiftLayout,
  type ShiftMark,
  type Grid,
  type ShiftOrientation,
} from '@/modules/performance/domain/shift-import'
import { columnLetter } from '@/modules/performance/domain/shift-sheet'
import { importShiftAction } from '@/modules/performance/shift-actions'
import { loadShiftSheetAction } from '@/modules/performance/shift-sheet-actions'
import { IDLE } from '@/modules/shared/action-result'
import type { YearMonth } from '@/modules/shared/domain/month'

export interface ImporterMember {
  id: string
  label: string
  displayName: string | null
  displayNameKana: string | null
  employeeCode: string | null
  /** 提出設定: なし／対象外／出勤予定で決める／曜日で決める */
  submission: 'none' | 'excluded' | 'schedule' | 'weekday'
}

interface Note {
  memberId: string
  workDate: string
  note: string
  isRequired: boolean
}

interface Manual {
  orientation: ShiftOrientation
  headerIndex: number
  nameIndex: number
}

/** 覚える指定の 1 つの鍵の長さの上限（DB とサーバーの確かめと同じ） */
const MAX_SYMBOL_KEY = 60
const MAX_NAME_KEY = 80

/** 承認した希望休のメモ（DB の app.decide_leave_request と同じ文）。取り込み直しても消えない（051） */
const APPROVED_LEAVE_NOTE = '希望休（承認）'

/** 見出しの線・名前の位置の選択肢に出す、中身の見本（先頭の数個）。 */
function preview(cells: readonly string[]): string {
  const filled = cells.map(normalizeCell).filter((value) => value !== '')
  const head = filled.slice(0, 5).join(' ')
  return filled.length > 5 ? `${head} …` : head === '' ? '（空）' : head
}

function dayList(dates: readonly string[]): string {
  if (dates.length === 0) return '出勤なし'
  return dates.map((date) => String(Number(date.slice(8)))).join('・')
}

export function ShiftImporter({
  months,
  initialMonthIndex,
  members,
  notes,
  preset,
  sheetLinked,
}: {
  months: YearMonth[]
  initialMonthIndex: number
  members: ImporterMember[]
  notes: Note[]
  preset: ShiftImportPreset
  /** シフト表のスプレッドシートが登録されているか（051） */
  sheetLinked: boolean
}) {
  const [monthIndex, setMonthIndex] = useState(initialMonthIndex)
  const [text, setText] = useState('')
  const [manual, setManual] = useState<Manual | null>(null)
  const [symbols, setSymbols] = useState<Record<string, ShiftMark>>(preset.symbols)
  const [names, setNames] = useState<Record<string, string>>(preset.names)
  const [confirmed, setConfirmed] = useState(false)
  const [state, formAction] = useActionState(importShiftAction, IDLE)
  // スプレッドシートから読んだ表（読んだら貼り付けの代わりに使う。051）
  const [loaded, setLoaded] = useState<{ grid: Grid; sheetTitle: string; month: number; year: number } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, startLoading] = useTransition()

  const target = months[monthIndex] ?? months[0]!
  const loadedGrid = loaded !== null && loaded.year === target.year && loaded.month === target.month ? loaded.grid : null
  const pasted = useMemo(() => parseClipboardTable(text), [text])
  const grid = loadedGrid ?? pasted

  const loadFromSheet = () => {
    setLoadError(null)
    startLoading(async () => {
      const result = await loadShiftSheetAction(target.year, target.month)
      if (result.ok) {
        setLoaded({ grid: result.grid, sheetTitle: result.sheetTitle, year: target.year, month: target.month })
        setText('')
        setManual(null)
        setConfirmed(false)
      } else {
        setLoaded(null)
        setLoadError(result.message)
      }
    })
  }

  // 推測は覚えている指定で行う（名前を選び直すたびに表の読み方が変わらないように）
  const detected = useMemo(
    () => (grid.length === 0 ? null : detectLayout(grid, target.year, target.month, members, preset)),
    [grid, target.year, target.month, members, preset],
  )
  const layout: ShiftLayout | null = useMemo(() => {
    if (manual !== null) {
      return layoutFor(grid, manual.orientation, manual.headerIndex, manual.nameIndex, target.year, target.month)
    }
    return detected
  }, [manual, detected, grid, target.year, target.month])

  const rows = useMemo(() => (layout === null ? [] : shiftRows(grid, layout)), [grid, layout])

  // 名前の当て方: 人が選んだもの → 覚えている指定・照合（matchMember が両方を見る）
  const nameMap = useMemo(() => {
    const map = new Map<string, string | null>()
    for (const row of rows) {
      if (!map.has(row.nameKey)) map.set(row.nameKey, matchMember(row.sheetName, members, names))
    }
    return map
  }, [rows, members, names])

  // 記号は「取り込む人」の行だけから集める（合計の行などの数字が混ざらないように）
  const includedRows = useMemo(
    () => rows.filter((row) => {
      const id = nameMap.get(row.nameKey) ?? null
      return id !== null && id !== 'skip'
    }),
    [rows, nameMap],
  )
  const symbolList = useMemo(() => collectSymbols(includedRows), [includedRows])

  const plan = useMemo(
    () => (layout === null ? null : buildShiftPlan(rows, nameMap, symbols, target.year, target.month, layout.days)),
    [layout, rows, nameMap, symbols, target.year, target.month],
  )

  const memberOf = useMemo(() => new Map(members.map((member) => [member.id, member])), [members])
  const monthPrefix = `${target.year}-${String(target.month).padStart(2, '0')}-`

  const lines = layout === null ? [] : orient(grid, layout.orientation)
  const width = lines.reduce((max, line) => Math.max(max, line.length), 0)
  const lineLabel = (orientation: ShiftOrientation, index: number) =>
    orientation === 'people_rows' ? `${index + 1} 行目` : `${columnLetter(index)} 列`
  const positionLabel = (orientation: ShiftOrientation, index: number) =>
    orientation === 'people_rows' ? `${columnLetter(index)} 列` : `${index + 1} 行目`

  const changeText = (value: string) => {
    setText(value)
    setLoaded(null)
    setManual(null)
    setConfirmed(false)
  }
  const changeLayout = (next: Partial<Manual>) => {
    if (layout === null && next.orientation === undefined) return
    const base: Manual = manual ?? {
      orientation: layout?.orientation ?? 'people_rows',
      headerIndex: layout?.headerIndex ?? 0,
      nameIndex: layout?.nameIndex ?? 0,
    }
    const merged = { ...base, ...next }
    if (next.orientation !== undefined && next.orientation !== base.orientation) {
      // 向きを変えたら、その向きで推測し直す（見つからなければ先頭）
      const guess = detectLayout(grid, target.year, target.month, members, { ...preset, orientation: next.orientation })
      merged.headerIndex = guess?.orientation === next.orientation ? guess.headerIndex : 0
      merged.nameIndex = guess?.orientation === next.orientation ? guess.nameIndex : 0
    }
    setManual(merged)
    setConfirmed(false)
  }

  // 送る内容（覚える指定は、今回の表で使ったものを前の指定に重ねる）
  const payload = useMemo(() => {
    if (layout === null || plan === null) return null
    const nextSymbols: Record<string, ShiftMark> = { ...preset.symbols }
    for (const { value } of symbolList) {
      if (value !== '' && value.length <= MAX_SYMBOL_KEY) nextSymbols[value] = markOf(value, symbols)
    }
    const nextNames: Record<string, string> = { ...preset.names }
    for (const [key, id] of nameMap) {
      if (key.length > 0 && key.length <= MAX_NAME_KEY) nextNames[key] = id ?? 'skip'
    }
    return JSON.stringify({
      year: target.year,
      month: target.month,
      entries: plan.entries.map((entry) => ({ memberId: entry.memberId, dates: entry.dates })),
      preset: { orientation: layout.orientation, symbols: nextSymbols, names: nextNames },
    })
  }, [layout, plan, preset, symbolList, symbols, nameMap, target.year, target.month])

  const blocked = plan === null || plan.entries.length === 0 || plan.duplicates.length > 0

  // 送ったら確認のチェックを外す（同じ内容を続けて 2 回送らないように）
  const submit = (formData: FormData) => {
    setConfirmed(false)
    formAction(formData)
  }

  return (
    <div className="stack shift-import">
      <section className="panel stack">
        <h2>1. 表を貼る</h2>
        <div className="field">
          <label htmlFor="shift-month">取り込む月</label>
          <select
            id="shift-month"
            value={monthIndex}
            onChange={(event) => {
              setMonthIndex(Number(event.target.value))
              setLoaded(null)
              setLoadError(null)
              setManual(null)
              setConfirmed(false)
            }}
          >
            {months.map((item, index) => (
              <option key={`${item.year}-${item.month}`} value={index}>
                {item.year}年{item.month}月
              </option>
            ))}
          </select>
        </div>
        {sheetLinked && (
          <div className="field">
            <span className="field-label">スプレッドシートから読む</span>
            <div>
              <button type="button" className="button secondary" onClick={loadFromSheet} disabled={loading}>
                {loading ? '読み込んでいます…' : `${target.year}年${target.month}月のシートを読み込む`}
              </button>
            </div>
            {loadedGrid !== null && loaded !== null && (
              <p className="notice success" role="status">
                「{loaded.sheetTitle}」を読み込みました（{loadedGrid.length} 行）。下で読み方を確かめてから取り込んでください。
              </p>
            )}
            {loadError !== null && (
              <p className="notice error" role="status">
                {loadError}
              </p>
            )}
            <p className="hint">登録したスプレッドシートを直接読みます。下に貼り付けても取り込めます。</p>
          </div>
        )}
        <div className="field">
          <label htmlFor="shift-text">シフト表</label>
          <textarea
            id="shift-text"
            rows={8}
            value={text}
            onChange={(event) => changeText(event.target.value)}
            placeholder="スプレッドシートで、名前と日付を含む範囲を選んでコピーし、ここに貼り付けてください"
            spellCheck={false}
          />
          <p className="hint">
            名前の列（または行）と、日付の並んだ行（または列）を含めてコピーしてください。表の上の題名や下の合計が入っていても構いません。
          </p>
        </div>
      </section>

      {(text.trim() !== '' || loadedGrid !== null) && layout === null && (
        <p className="notice error" role="status">
          {target.year}年{target.month}月の日付が並んだ行（または列）が見つかりません。
          日付の見出しを含めてコピーしたか、取り込む月が合っているかを確かめてください。
        </p>
      )}

      {layout !== null && plan !== null && (
        <>
          <section className="panel stack">
            <h2>2. 表の読み方</h2>
            <p className="hint">アプリが推測しました。違っていれば直してください。</p>
            <div className="field">
              <span className="field-label">人の並び</span>
              <span className="segmented" role="group" aria-label="人の並び">
                {(['people_rows', 'people_cols'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={layout.orientation === value}
                    onClick={() => changeLayout({ orientation: value })}
                  >
                    {value === 'people_rows' ? '縦に並ぶ（1 行が 1 人）' : '横に並ぶ（1 列が 1 人）'}
                  </button>
                ))}
              </span>
            </div>
            <div className="field">
              <label htmlFor="shift-header">日付の見出し</label>
              <select
                id="shift-header"
                value={layout.headerIndex}
                onChange={(event) => changeLayout({ headerIndex: Number(event.target.value) })}
              >
                {lines.map((line, index) => (
                  <option key={index} value={index}>
                    {lineLabel(layout.orientation, index)}: {preview(line)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="shift-name">名前</label>
              <select
                id="shift-name"
                value={layout.nameIndex}
                onChange={(event) => changeLayout({ nameIndex: Number(event.target.value) })}
              >
                {Array.from({ length: width }, (_, index) => (
                  <option key={index} value={index}>
                    {positionLabel(layout.orientation, index)}: {preview(lines.slice(layout.headerIndex + 1).map((line) => line[index] ?? ''))}
                  </option>
                ))}
              </select>
            </div>
            <p className="hint">
              読み取った日付: {layout.days.length} 日分
              {plan.missingDays.length > 0 && (
                <span className="warning">
                  {' '}
                  （{plan.missingDays.join('・')} 日は表にないため、休みになります）
                </span>
              )}
            </p>
          </section>

          <section className="panel stack">
            <h2>3. 記号の扱い</h2>
            <p className="hint">セルに書かれている記号ごとに、出勤か休みかを選んでください。空欄の日は休みです。</p>
            {symbolList.length === 0 ? (
              <p className="muted">取り込む人の行がまだありません（4. で名前を当ててください）。</p>
            ) : (
              <ul className="shift-symbols">
                {symbolList.map(({ value, count }) => (
                  <li key={value === '' ? '(empty)' : value}>
                    <span className="shift-symbol">{value === '' ? '（空欄）' : value}</span>
                    <span className="muted shift-count">{count} マス</span>
                    {value === '' ? (
                      <span className="badge">休み</span>
                    ) : (
                      <span className="segmented" role="group" aria-label={`「${value}」の扱い`}>
                        {(['work', 'off'] as const).map((mark) => (
                          <button
                            key={mark}
                            type="button"
                            aria-pressed={markOf(value, symbols) === mark}
                            onClick={() => {
                              setSymbols((current) => ({ ...current, [value]: mark }))
                              setConfirmed(false)
                            }}
                          >
                            {mark === 'work' ? '出勤' : '休み'}
                          </button>
                        ))}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel stack">
            <h2>4. 名前の当て方</h2>
            <p className="hint">
              表の名前を、アプリの誰に当てるかを選んでください。当てられなかった名前（合計の行など）は「取り込まない」になります。
            </p>
            <ul className="shift-names">
              {[...nameMap.entries()].map(([key, id], index) => {
                const sheetName = rows.find((row) => row.nameKey === key)?.sheetName ?? key
                return (
                  <li key={key}>
                    <label htmlFor={`shift-name-${index}`} className="shift-sheet-name">
                      {sheetName}
                    </label>
                    <select
                      id={`shift-name-${index}`}
                      value={id ?? 'skip'}
                      className={id === null || id === 'skip' ? 'is-skipped' : undefined}
                      onChange={(event) => {
                        const value = event.target.value
                        setNames((current) => ({ ...current, [key]: value }))
                        setConfirmed(false)
                      }}
                    >
                      <option value="skip">取り込まない</option>
                      {members.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.label}
                        </option>
                      ))}
                    </select>
                  </li>
                )
              })}
            </ul>
          </section>

          <section className="panel stack">
            <h2>5. 確認して取り込む</h2>
            {plan.duplicates.length > 0 && (
              <p className="notice error" role="status">
                同じメンバーに 2 つ以上の行が当たっています:{' '}
                {plan.duplicates
                  .map((item) => `${memberOf.get(item.memberId)?.label ?? '—'}（${item.sheetNames.join('・')}）`)
                  .join('、')}
                。どちらかを「取り込まない」にしてください。
              </p>
            )}
            {plan.entries.length === 0 ? (
              <p className="muted">取り込む人がいません。</p>
            ) : (
              <ul className="shift-plan">
                {plan.entries.map((entry) => {
                  const member = memberOf.get(entry.memberId)
                  const inMonth = notes.filter(
                    (item) => item.memberId === entry.memberId && item.workDate.startsWith(monthPrefix),
                  )
                  const lost = inMonth.filter((item) => item.note !== APPROVED_LEAVE_NOTE)
                  const keptLeave = inMonth.filter((item) => item.note === APPROVED_LEAVE_NOTE)
                  return (
                    <li key={entry.memberId}>
                      <div className="shift-plan-head">
                        <strong>{member?.label ?? '—'}</strong>
                        <span className="badge tone-blue">出勤 {entry.dates.length} 日</span>
                      </div>
                      <p className="shift-plan-days">{dayList(entry.dates)}</p>
                      {member?.submission === 'none' && (
                        <p className="warning">提出設定がないため、取り込んでも提出状況には出ません（提出設定で対象にしてください）。</p>
                      )}
                      {member?.submission === 'excluded' && (
                        <p className="warning">提出対象から外れているため、取り込んでも提出状況には出ません。</p>
                      )}
                      {keptLeave.length > 0 && (
                        <p className="hint">
                          承認した希望休（{keptLeave.map((item) => `${Number(item.workDate.slice(8))}日`).join('・')}）は、表で出勤でも休みのまま残ります。
                        </p>
                      )}
                      {lost.length > 0 && (
                        <p className="warning">
                          メモ付きの予定が置き換わります:{' '}
                          {lost.map((item) => `${Number(item.workDate.slice(8))}日「${item.note}」`).join('、')}
                        </p>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            <form action={submit} className="stack" data-action-status={state.status}>
              <input type="hidden" name="payload" value={payload ?? ''} />
              <div className="field checkbox">
                <input
                  id="shift-confirm"
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  disabled={blocked}
                />
                <label htmlFor="shift-confirm">
                  {target.year}年{target.month}月の、上の {plan.entries.length} 人の出勤予定を、表のとおりに置き換えます
                </label>
              </div>
              <ImportButton disabled={blocked || !confirmed} count={plan.entries.length} />
              {state.status !== 'idle' && state.message !== undefined && (
                <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
                  {state.message}
                </p>
              )}
            </form>
          </section>
        </>
      )}
    </div>
  )
}

function ImportButton({ disabled, count }: { disabled: boolean; count: number }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={disabled || pending}>
      {pending ? '取り込んでいます…' : `${count} 人分を取り込む`}
    </button>
  )
}
