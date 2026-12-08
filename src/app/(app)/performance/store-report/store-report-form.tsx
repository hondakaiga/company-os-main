'use client'

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveSiteReportAction } from '@/modules/performance/store-report-actions'
import { IDLE } from '@/modules/shared/action-result'

/** 店舗の 1 日の実績の入力欄（052・ADR 0039）。すでに入っていれば、その数字を出して上書きする。 */
export function StoreReportForm({
  siteId,
  siteName,
  workDate,
  items,
  note,
  lastSaved,
  canView,
  canEdit,
}: {
  siteId: string
  siteName: string
  workDate: string
  /** booth があるのは MNP と新規（全体とは別に「うちブース」を入れる。053） */
  items: { key: string; label: string; value: string; booth: { value: string } | null }[]
  note: string
  /** すでに入っているとき「12/8 18:30 に 山田 が入力」 */
  lastSaved: string | null
  /** 入っている数字を見られるか（「店舗の実績を見る」） */
  canView: boolean
  /** 入力済みの日を直せるか（「店舗の実績を直す」） */
  canEdit: boolean
}) {
  const [state, formAction] = useActionState(saveSiteReportAction, IDLE)
  const day = `${Number(workDate.slice(5, 7))}月${Number(workDate.slice(8, 10))}日`

  return (
    <form action={formAction} className="panel stack" data-action-status={state.status}>
      <h2>
        {siteName}・{day}
      </h2>
      <input type="hidden" name="site_id" value={siteId} />
      <input type="hidden" name="work_date" value={workDate} />

      {!canView ? (
        <p className="hint">すでに誰かが入れている日は保存できません（直すときは権限のある人に頼んでください）。</p>
      ) : lastSaved !== null ? (
        canEdit ? (
          <p className="notice">すでに入っています（{lastSaved}）。保存すると上書きします。</p>
        ) : (
          <p className="notice">すでに入っています（{lastSaved}）。直すときは権限のある人に頼んでください。</p>
        )
      ) : (
        <p className="hint">まだ誰も入れていません。</p>
      )}

      <div className="field">
        <span className="muted">件数</span>
        <div className="choice-group" style={{ alignItems: 'flex-end' }}>
          {items.map((item) =>
            item.booth === null ? (
              <span key={item.key} style={{ display: 'inline-block', width: 96 }}>
                <label htmlFor={`count_${item.key}`} style={{ display: 'block', fontSize: '0.82rem' }}>
                  {item.label}
                </label>
                <CountInput name={`count_${item.key}`} value={item.value} />
              </span>
            ) : (
              <fieldset key={item.key} className="store-booth">
                <legend>{item.label}</legend>
                <span>
                  <label htmlFor={`count_${item.key}`}>全体</label>
                  <CountInput name={`count_${item.key}`} value={item.value} />
                </span>
                <span>
                  <label htmlFor={`count_${item.key}_booth`}>うちブース</label>
                  <CountInput name={`count_${item.key}_booth`} value={item.booth.value} />
                </span>
              </fieldset>
            ),
          )}
        </div>
        <p className="hint">
          空欄の項目は 0 件として保存します。うちブースは全体に含まれる数です（全体とは足し合わせません）。{items.length === 0 && 'この店舗で使う項目がありません。'}</p>
      </div>

      <div className="field">
        <label htmlFor="store-note">メモ（任意）</label>
        <textarea id="store-note" name="note" rows={2} maxLength={500} defaultValue={note} />
      </div>

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}
      <div className="button-row">
        <Submit overwrite={lastSaved !== null && canEdit} />
      </div>
    </form>
  )
}

function Submit({ overwrite }: { overwrite: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '保存しています…' : overwrite ? '上書きして保存する' : '保存する'}
    </button>
  )
}

function CountInput({ name, value }: { name: string; value: string }) {
  return (
    <input
      id={name}
      name={name}
      type="number"
      inputMode="numeric"
      min={0}
      max={99999}
      placeholder="0"
      defaultValue={value}
    />
  )
}
