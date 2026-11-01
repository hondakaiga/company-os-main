'use client'

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveSiteWeekAction } from '@/modules/performance/actions'
import { IDLE } from '@/modules/shared/action-result'

function Buttons({ changed }: { changed: boolean }) {
  const { pending } = useFormStatus()
  return (
    <span className="week-edit-buttons">
      <button type="submit" name="intent" value="save" className="button" disabled={pending}>
        {pending ? '保存中…' : '保存'}
      </button>
      {changed && (
        <button type="submit" name="intent" value="reset" className="button secondary" disabled={pending}>
          基本に戻す
        </button>
      )}
    </span>
  )
}

/** 1 つの週の開始日・終了日を直す（週の区切りの画面の 1 行） */
export function WeekEditForm({
  siteId,
  weekOf,
  from,
  to,
  changed,
  fromMin,
  fromMax,
  toMin,
  toMax,
}: {
  siteId: string
  weekOf: string
  from: string
  to: string
  changed: boolean
  fromMin: string
  fromMax: string
  toMin: string
  toMax: string
}) {
  const [state, formAction] = useActionState(saveSiteWeekAction, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="week-edit">
      <input type="hidden" name="site_id" value={siteId} />
      <input type="hidden" name="week_of" value={weekOf} />
      {/* 保存のあと、表の期間が変わったら入力欄も作り直す（key に期間を入れる） */}
      <span className="week-edit-dates" key={`${from}-${to}`}>
        <label>
          <span className="week-edit-label">開始日</span>
          <input type="date" name="from" defaultValue={from} min={fromMin} max={fromMax} required aria-label="開始日" />
        </label>
        <span aria-hidden="true" className="week-edit-sep">
          〜
        </span>
        <label>
          <span className="week-edit-label">終了日</span>
          <input type="date" name="to" defaultValue={to} min={toMin} max={toMax} required aria-label="終了日" />
        </label>
      </span>
      <Buttons changed={changed} />
      {state.status !== 'idle' && state.message !== undefined && (
        <span className={state.status === 'error' ? 'week-edit-message is-error' : 'week-edit-message'} role="status">
          {state.message}
        </span>
      )}
    </form>
  )
}
