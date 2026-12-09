'use client'

/**
 * シフト表のスプレッドシートの登録（051・ADR 0038）。
 *
 * 会社がスプレッドシートを Rakumy のサービスアカウントに「編集者」として共有し、その URL をここに入れる。
 * 登録すると、取り込みの画面で直接読めるようになり、承認した希望休がその日のマスに書き込まれる。
 */

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveShiftSheetSourceAction } from '@/modules/performance/shift-sheet-actions'
import { IDLE } from '@/modules/shared/action-result'

export interface SheetSourceView {
  spreadsheetId: string
  sheetName: string | null
  leaveSymbol: string
}

export function ShiftSheetPanel({
  source,
  serviceAccountEmail,
}: {
  source: SheetSourceView | null
  /** 共有してもらうサービスアカウント。鍵が無ければ null（連携は使えない） */
  serviceAccountEmail: string | null
}) {
  const [state, formAction] = useActionState(saveShiftSheetSourceAction, IDLE)
  const [editing, setEditing] = useState(source === null)

  const url = source === null ? '' : `https://docs.google.com/spreadsheets/d/${source.spreadsheetId}/edit`

  return (
    <section className="panel stack">
      <h2>スプレッドシートと連携する</h2>
      <p className="hint">
        シフト表のスプレッドシートを登録すると、コピーして貼らなくても直接読み込めます。
        また、希望休を承認すると、その人のその日のマスに休みの記号が書き込まれます（出勤の記号が入っている日は書き換えず、知らせます）。
      </p>

      {serviceAccountEmail === null ? (
        <p className="notice">
          Google のサービスアカウントの鍵が設定されていないため、スプレッドシートとは連携できません（導入担当者に連絡してください）。
        </p>
      ) : (
        <>
          {source !== null && !editing ? (
            <dl className="approval-facts">
              <div>
                <dt>スプレッドシート</dt>
                <dd>
                  <a href={url} target="_blank" rel="noreferrer">
                    開く
                  </a>
                </dd>
              </div>
              <div>
                <dt>シート名</dt>
                <dd>{source.sheetName ?? '月の名前が付いたシートを探す'}</dd>
              </div>
              <div>
                <dt>希望休の記号</dt>
                <dd>{source.leaveSymbol}</dd>
              </div>
            </dl>
          ) : (
            <ol className="hint">
              <li>
                スプレッドシートの「共有」で、<code>{serviceAccountEmail}</code> を「編集者」として追加します。
              </li>
              <li>スプレッドシートの URL を下に貼り、登録します。</li>
            </ol>
          )}

          {editing ? (
            <form action={formAction} className="stack" data-action-status={state.status}>
              <div className="field">
                <label htmlFor="sheet-url">スプレッドシートの URL</label>
                <input id="sheet-url" name="sheet_url" defaultValue={url} placeholder="https://docs.google.com/spreadsheets/d/…" required />
                {state.fieldErrors?.['sheet_url'] !== undefined && <p className="hint warning">{state.fieldErrors['sheet_url']}</p>}
              </div>
              <div className="field">
                <label htmlFor="sheet-name">シート名（任意）</label>
                <input id="sheet-name" name="sheet_name" defaultValue={source?.sheetName ?? ''} placeholder="例: {month}月 ／ {year}年{month}月" />
                <p className="hint">
                  月ごとにシートを分けている場合の名前の決まりです。{'{year}'}・{'{month}'}・{'{mm}'}（2 桁の月）が、その月に置き換わります。
                  空欄なら「12月」「2026年12月」のような名前のシートを探します（シートが 1 枚だけならそれを読みます）。
                </p>
              </div>
              <div className="field">
                <label htmlFor="leave-symbol">希望休の記号</label>
                <input id="leave-symbol" name="leave_symbol" defaultValue={source?.leaveSymbol ?? '休'} maxLength={10} required />
                <p className="hint">承認した希望休の日に書き込む記号です（例: 休・希・公）。</p>
              </div>
              <div className="decision-buttons">
                {source !== null && (
                  <button type="button" className="button secondary" onClick={() => setEditing(false)}>
                    やめる
                  </button>
                )}
                <SaveButton />
              </div>
              {state.status !== 'idle' && state.message !== undefined && (
                <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
                  {state.message}
                </p>
              )}
            </form>
          ) : (
            <form action={formAction} className="decision-buttons" data-action-status={state.status}>
              <button type="button" className="button secondary" onClick={() => setEditing(true)}>
                変更する
              </button>
              <button type="submit" name="intent" value="disconnect" className="button secondary">
                連携をやめる
              </button>
              {state.status !== 'idle' && state.message !== undefined && (
                <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
                  {state.message}
                </p>
              )}
            </form>
          )}
        </>
      )}
    </section>
  )
}

function SaveButton() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '確かめています…' : '登録する'}
    </button>
  )
}
