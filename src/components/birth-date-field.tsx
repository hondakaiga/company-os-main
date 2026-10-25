'use client'

/**
 * 生年月日を「年・月・日」の 3 つの選択欄で入れる（2026-10-25 利用者の指摘）。
 *
 * 【カレンダーの欄を使わない理由】
 *   <input type="date"> は、ブラウザによって見た目と操作が違う。Chrome は右にカレンダーのマークが出るが、
 *   Safari（Mac・iPhone）には出ず、数十年前の日付を選ぶのに手間がかかる。
 *   年の一覧（和暦つき）から選べば、どのブラウザでも同じ手間で選べる。
 *   送る値は従来と同じ 'YYYY-MM-DD'（隠し欄 name）なので、保存の処理は変えない。
 */

import { useState } from 'react'

import { japaneseEraOf, joinDate, splitDate } from '@/modules/shared/domain/japanese-era'

export function BirthDateField({
  id,
  name,
  defaultValue,
  /** 一覧に出す最も新しい年（既定: 今年） */
  latestYear = new Date().getFullYear(),
  /** 一覧に出す最も古い年 */
  earliestYear = 1920,
}: {
  id: string
  name: string
  defaultValue: string | null
  latestYear?: number
  earliestYear?: number
}) {
  const initial = splitDate(defaultValue)
  const [year, setYear] = useState<number | null>(initial?.year ?? null)
  const [month, setMonth] = useState<number | null>(initial?.month ?? null)
  const [day, setDay] = useState<number | null>(initial?.day ?? null)

  const years: number[] = []
  for (let value = latestYear; value >= earliestYear; value -= 1) years.push(value)
  const lastDay = year !== null && month !== null ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 31
  const value = joinDate(year, month, day !== null && day > lastDay ? null : day)
  const incomplete = (year !== null || month !== null || day !== null) && value === ''

  const toNumber = (raw: string): number | null => (raw === '' ? null : Number(raw))

  return (
    <div>
      <input type="hidden" name={name} value={value} />
      <div className="date-select" role="group" aria-labelledby={`${id}-label`}>
        <select id={id} value={year ?? ''} onChange={(event) => setYear(toNumber(event.target.value))} aria-label="年">
          <option value="">年</option>
          {years.map((item) => (
            <option key={item} value={item}>
              {item}年（{japaneseEraOf(item)}）
            </option>
          ))}
        </select>
        <select value={month ?? ''} onChange={(event) => setMonth(toNumber(event.target.value))} aria-label="月">
          <option value="">月</option>
          {Array.from({ length: 12 }, (_, index) => index + 1).map((item) => (
            <option key={item} value={item}>
              {item}月
            </option>
          ))}
        </select>
        <select value={day ?? ''} onChange={(event) => setDay(toNumber(event.target.value))} aria-label="日">
          <option value="">日</option>
          {Array.from({ length: lastDay }, (_, index) => index + 1).map((item) => (
            <option key={item} value={item}>
              {item}日
            </option>
          ))}
        </select>
      </div>
      {incomplete && <p className="hint">年・月・日をすべて選ぶと登録されます（そろわないときは未登録のままです）。</p>}
    </div>
  )
}
