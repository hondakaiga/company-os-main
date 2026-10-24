'use client'

/**
 * 人ごとの給与設定のうち、行を足して入れるもの（035・段階 1）。
 *   - 標準報酬月額の履歴（決定通知書が届くたびに 1 行）
 *   - 産前産後休業・育児休業
 *   - 通勤の方法（非課税限度額）
 *   - 住民税の 12 か月の表
 * どれも、隠した欄に JSON で入れて、ほかの欄と一緒に「給与の設定を保存する」で保存する。
 */

import { useState } from 'react'

import {
  COMMUTE_METHODS,
  COMMUTE_METHOD_LABELS,
  type CommuteMethod,
  type CommuteSetting,
} from '@/modules/payroll/domain/commute'
import {
  LEAVE_KINDS,
  LEAVE_KIND_LABELS,
  RESIDENT_TAX_MONTH_LABELS,
  STANDARD_REASONS,
  STANDARD_REASON_LABELS,
  residentTaxMonths,
  type LeaveKind,
  type LeavePeriod,
  type ResidentTaxTable,
  type StandardHistoryEntry,
  type StandardReason,
} from '@/modules/payroll/domain/eligibility'
import { STANDARD_MONTHLY_VALUES } from '@/modules/payroll/domain/rates'

const YEN = new Intl.NumberFormat('ja-JP')

let nextKey = 1

// ---------------------------------------------------------------------------
// 標準報酬月額の履歴
// ---------------------------------------------------------------------------

interface HistoryRow {
  key: number
  /** 'YYYY-MM' */
  from: string
  amount: string
  reason: StandardReason
}

export function StandardHistoryEditor({ initial }: { initial: readonly StandardHistoryEntry[] }) {
  const [rows, setRows] = useState<HistoryRow[]>(() =>
    initial.map((entry) => ({
      key: nextKey++,
      from: `${entry.from.year}-${String(entry.from.month).padStart(2, '0')}`,
      amount: String(entry.amount),
      reason: entry.reason,
    })),
  )

  const update = (key: number, patch: Partial<HistoryRow>): void =>
    setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))

  // 年月と等級の両方が入った行だけを送る（入れかけの行は送らない）
  const value = JSON.stringify(
    rows
      .filter((row) => row.from !== '' && row.amount !== '')
      .map((row) => ({ from: row.from, amount: Number(row.amount), reason: row.reason })),
  )

  return (
    <details className="optional-section">
      <summary>標準報酬月額の履歴（任意・{rows.length} 件）</summary>
      <p className="hint">
        決定通知書が届いたら、「この月の保険料から」と等級を 1 行足します（例: 定時決定は 9 月から）。
        その月に当たる行があれば、上の「標準報酬月額」より優先して使います。
      </p>
      <input type="hidden" name="standard_history" value={value} />
      {rows.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>この月の保険料から</th>
                <th>標準報酬月額</th>
                <th>理由</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td>
                    <input
                      type="month"
                      value={row.from}
                      onChange={(event) => update(row.key, { from: event.target.value })}
                      aria-label="適用する年月"
                    />
                  </td>
                  <td>
                    <select
                      value={row.amount}
                      onChange={(event) => update(row.key, { amount: event.target.value })}
                      aria-label="標準報酬月額"
                    >
                      <option value="">選ぶ</option>
                      {STANDARD_MONTHLY_VALUES.map((amount, index) => (
                        <option key={amount} value={amount}>
                          {index + 1} 等級　{YEN.format(amount)} 円
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select
                      value={row.reason}
                      onChange={(event) => update(row.key, { reason: event.target.value as StandardReason })}
                      aria-label="理由"
                    >
                      {STANDARD_REASONS.map((reason) => (
                        <option key={reason} value={reason}>
                          {STANDARD_REASON_LABELS[reason]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => setRows(rows.filter((item) => item.key !== row.key))}
                    >
                      消す
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="button-row">
        <button
          type="button"
          className="button secondary"
          onClick={() => setRows([...rows, { key: nextKey++, from: '', amount: '', reason: 'regular' }])}
        >
          ＋ 履歴を足す
        </button>
      </div>
    </details>
  )
}

// ---------------------------------------------------------------------------
// 産前産後休業・育児休業
// ---------------------------------------------------------------------------

interface LeaveRow {
  key: number
  kind: LeaveKind
  startsOn: string
  endsOn: string
}

export function LeaveEditor({ initial }: { initial: readonly LeavePeriod[] }) {
  const [rows, setRows] = useState<LeaveRow[]>(() =>
    initial.map((leave) => ({ key: nextKey++, kind: leave.kind, startsOn: leave.startsOn, endsOn: leave.endsOn ?? '' })),
  )

  const update = (key: number, patch: Partial<LeaveRow>): void =>
    setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))

  const value = JSON.stringify(
    rows
      .filter((row) => row.startsOn !== '')
      .map((row) => ({ kind: row.kind, startsOn: row.startsOn, endsOn: row.endsOn === '' ? null : row.endsOn })),
  )

  return (
    <details className="optional-section">
      <summary>産前産後休業・育児休業（任意・{rows.length} 件）</summary>
      <p className="hint">
        休んでいる月は、健康保険・介護保険・子ども・子育て支援金・厚生年金の保険料が免除になり、自動で 0 円になります
        （雇用保険料は、払った給与にかかります）。年金事務所に「取得者申出書」を出した期間を入れます。終了日が未定なら空のままにします。
      </p>
      <input type="hidden" name="leaves" value={value} />
      {rows.map((row) => (
        <div key={row.key} className="field-row leave-row">
          <div className="field">
            <label>種類</label>
            <select value={row.kind} onChange={(event) => update(row.key, { kind: event.target.value as LeaveKind })}>
              {LEAVE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {LEAVE_KIND_LABELS[kind]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>開始日</label>
            <input type="date" value={row.startsOn} onChange={(event) => update(row.key, { startsOn: event.target.value })} />
          </div>
          <div className="field">
            <label>終了日</label>
            <input type="date" value={row.endsOn} onChange={(event) => update(row.key, { endsOn: event.target.value })} />
          </div>
          <div className="field">
            <label>&nbsp;</label>
            <button
              type="button"
              className="button secondary"
              onClick={() => setRows(rows.filter((item) => item.key !== row.key))}
            >
              消す
            </button>
          </div>
        </div>
      ))}
      <div className="button-row">
        <button
          type="button"
          className="button secondary"
          onClick={() => setRows([...rows, { key: nextKey++, kind: 'maternity', startsOn: '', endsOn: '' }])}
        >
          ＋ 休業を足す
        </button>
      </div>
    </details>
  )
}

// ---------------------------------------------------------------------------
// 通勤
// ---------------------------------------------------------------------------

export function CommuteFields({ initial }: { initial: CommuteSetting }) {
  const [method, setMethod] = useState<CommuteMethod>(initial.method)
  const usesTransit = method === 'transit' || method === 'both'
  const usesVehicle = method === 'vehicle' || method === 'both'

  return (
    <fieldset className="field">
      <legend>通勤の方法（通勤手当の非課税の上限）</legend>
      <select name="commute_method" value={method} onChange={(event) => setMethod(event.target.value as CommuteMethod)}>
        {COMMUTE_METHODS.map((item) => (
          <option key={item} value={item}>
            {COMMUTE_METHOD_LABELS[item]}
          </option>
        ))}
      </select>
      <p className="hint">
        通勤手当のうち、所得税がかからない上限を決めます。上限を超えて払った分は、所得税の対象として自動で計算します。
      </p>
      <div className="field-row">
        {usesTransit && (
          <div className="field">
            <label htmlFor="commute_transit_monthly">1 か月の運賃等（円）</label>
            <input
              id="commute_transit_monthly"
              name="commute_transit_monthly"
              type="text"
              inputMode="numeric"
              defaultValue={initial.transitMonthly}
            />
            <p className="hint">定期代など、いちばん経済的で合理的な経路の 1 か月分（上限 15 万円）。</p>
          </div>
        )}
        {usesVehicle && (
          <div className="field">
            <label htmlFor="commute_distance_km">片道の距離（km）</label>
            <input
              id="commute_distance_km"
              name="commute_distance_km"
              type="text"
              inputMode="decimal"
              defaultValue={initial.distanceKm ?? ''}
              placeholder="12.5"
            />
            <p className="hint">自宅から勤務先までの片道。2km 未満は全額に所得税がかかります。</p>
          </div>
        )}
        {usesVehicle && (
          <div className="field">
            <label htmlFor="commute_parking_monthly">駐車場の料金（円・1 か月）</label>
            <input
              id="commute_parking_monthly"
              name="commute_parking_monthly"
              type="text"
              inputMode="numeric"
              defaultValue={initial.parkingMonthly}
            />
            <p className="hint">
              勤務先や駅の近くの通勤用の駐車場を本人が払っている場合だけ。2026 年 4 月以後の支払から 5,000 円まで上限に足せます。
            </p>
          </div>
        )}
      </div>
    </fieldset>
  )
}

// ---------------------------------------------------------------------------
// 住民税の 12 か月の表
// ---------------------------------------------------------------------------

export function ResidentTaxEditor({
  initial,
  june,
  monthly,
  currentFiscalYear,
}: {
  initial: ResidentTaxTable
  june: number
  monthly: number
  /** いまの住民税の年度（6 月始まり） */
  currentFiscalYear: number
}) {
  const [table, setTable] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(Object.entries(initial).map(([year, months]) => [year, months.map(String)])),
  )
  const [year, setYear] = useState(String(currentFiscalYear))
  const months = table[year]

  const setMonths = (next: string[] | null): void => {
    const copy = { ...table }
    if (next === null) delete copy[year]
    else copy[year] = next
    setTable(copy)
  }

  // 12 か月すべてに数字が入った年度だけを送る
  const value = JSON.stringify(
    Object.fromEntries(
      Object.entries(table)
        .filter(([, values]) => values.length === 12 && values.every((item) => /^\d+$/.test(item)))
        .map(([key, values]) => [key, values.map(Number)]),
    ),
  )

  return (
    <details className="optional-section">
      <summary>住民税の 12 か月の表（任意・{Object.keys(table).length} 年度）</summary>
      <p className="hint">
        決定通知書の月ごとの額が「6 月分・7 月以降が同じ」でないとき（途中で変更通知が来たときなど）だけ使います。
        表を入れた年度は、上の 6 月分・7 月〜翌 5 月分の代わりに、この表の額を引きます。
      </p>
      <input type="hidden" name="resident_tax_table" value={value} />
      <div className="button-row">
        <select value={year} onChange={(event) => setYear(event.target.value)} aria-label="年度">
          {[currentFiscalYear - 1, currentFiscalYear, currentFiscalYear + 1].map((item) => (
            <option key={item} value={item}>
              {item}年度（{item}年6月〜{item + 1}年5月）{table[String(item)] !== undefined ? '・表あり' : ''}
            </option>
          ))}
        </select>
        {months === undefined ? (
          <button
            type="button"
            className="button secondary"
            onClick={() => setMonths(residentTaxMonths(june, monthly).map(String))}
          >
            この年度の表を作る（上の 6 月分・7 月以降の額で埋める）
          </button>
        ) : (
          <button type="button" className="button secondary" onClick={() => setMonths(null)}>
            この年度の表をやめる
          </button>
        )}
      </div>
      {months !== undefined && (
        <div className="resident-months">
          {RESIDENT_TAX_MONTH_LABELS.map((label, index) => (
            <div className="field" key={label}>
              <label>{label}</label>
              <input
                type="text"
                inputMode="numeric"
                value={months[index] ?? ''}
                onChange={(event) => {
                  const next = [...months]
                  next[index] = event.target.value.replace(/[^0-9]/g, '')
                  setMonths(next)
                }}
                aria-label={`${year}年度 ${label}分`}
              />
            </div>
          ))}
        </div>
      )}
    </details>
  )
}
