'use client'

import { useRouter } from 'next/navigation'

/** 現場を選ぶと、その現場の週の区切りを開く（選んだらすぐ移る。「表示」を押させない） */
export function SitePicker({
  choices,
  selectedId,
  month,
}: {
  choices: ReadonlyArray<{ id: string; label: string; ready: boolean }>
  selectedId: string
  month: string
}) {
  const router = useRouter()
  return (
    <label className="week-site-picker">
      <span>現場</span>
      <select
        value={selectedId}
        onChange={(event) => router.push(`/performance/weekly/periods?month=${month}&site=${event.target.value}`)}
      >
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
            {choice.ready ? '' : '・週のはじまり未設定'}
          </option>
        ))}
      </select>
    </label>
  )
}
