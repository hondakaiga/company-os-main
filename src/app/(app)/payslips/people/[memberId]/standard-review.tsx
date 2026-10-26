/**
 * 標準報酬月額の見直し（定時決定・随時改定）の候補（2026-10-26）。社会保険に入っている人だけ。
 * 判定は src/modules/payroll/domain/standard-review.ts。ここは根拠を並べて見せるだけ。
 */

import { BASE_DAYS_MIN, healthGradeOf, type PayMonth } from '@/modules/payroll/domain/standard-review'
import type { StandardReviewResult } from '@/modules/payroll/standard-review'

import { AddStandardForm } from './standard-review-form'

const YEN = new Intl.NumberFormat('ja-JP')

function yen(value: number): string {
  return `${YEN.format(value)} 円`
}

function grade(amount: number | null): string {
  if (amount === null) return '未登録'
  const value = healthGradeOf(amount)
  return value === null ? yen(amount) : `${yen(amount)}（${value} 等級）`
}

function MonthTable({ months, showFixed }: { months: readonly PayMonth[]; showFixed: boolean }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>支払月</th>
            <th className="amount">報酬</th>
            {showFixed && <th className="amount">うち固定的賃金</th>}
            <th>支払基礎日数</th>
            <th>平均に</th>
          </tr>
        </thead>
        <tbody>
          {months.map((row) => (
            <tr key={`${row.year}-${row.month}`}>
              <td>
                {row.year}年{row.month}月
              </td>
              <td className="amount">{yen(row.remuneration)}</td>
              {showFixed && <td className="amount">{yen(row.fixed)}</td>}
              <td>{row.baseDays === null ? '勤怠の記録なし' : `${row.baseDays} 日`}</td>
              <td>{row.counted ? '入れる' : `入れない（${BASE_DAYS_MIN} 日未満）`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function StandardReviewSection({ memberId, review }: { memberId: string; review: StandardReviewResult }) {
  const { regular, changes, skipped } = review
  const ym = (value: { year: number; month: number }): string => `${value.year}年${value.month}月`
  const key = (value: { year: number; month: number }): string => `${value.year}-${String(value.month).padStart(2, '0')}`

  return (
    <section className="panel">
      <h2>標準報酬月額の見直し（定時決定・随時改定）</h2>
      <p className="muted">
        この人の給与明細書（賞与を除く）から、定時決定と随時改定の候補を出します。登録すると、その月の保険料から計算に使います。
        届出（算定基礎届・月額変更届）は別に出し、届いた決定通知書の額と同じか確かめてから登録してください。
      </p>

      <h3>定時決定（{regular.year}年9月分の保険料から）</h3>
      {regular.kind === 'excluded' && <p>{regular.message}</p>}
      {regular.kind === 'keep' && (
        <>
          {regular.months.length > 0 && <MonthTable months={regular.months} showFixed={false} />}
          <p>
            {regular.message}（いまの額: {grade(regular.previous)}）
          </p>
        </>
      )}
      {regular.kind === 'decided' && (
        <div className="stack">
          <MonthTable months={regular.months} showFixed={false} />
          <p>
            平均 <strong>{yen(regular.average)}</strong> → 標準報酬月額 <strong>{grade(regular.next)}</strong>
            <br />
            それまでの額: {grade(regular.previous)}
            {regular.previous === regular.next ? '（同じ額です）' : ''}
          </p>
          {regular.registered !== null && regular.registered.amount === regular.next ? (
            <p className="notice success">登録済みです（{ym(regular.from)}から {yen(regular.registered.amount)}）。</p>
          ) : (
            <>
              {regular.registered !== null && (
                <p className="notice">
                  {ym(regular.from)}から {yen(regular.registered.amount)} が登録されています。決定通知書の額を確かめてください。
                </p>
              )}
              <AddStandardForm
                memberId={memberId}
                reason="regular"
                from={key(regular.from)}
                label={`${ym(regular.from)}から ${yen(regular.next)} を登録する`}
                confirmation={`${ym(regular.from)}分の保険料から、標準報酬月額 ${yen(regular.next)}（定時決定）を使います。\n決定通知書の額と同じか確かめてから登録してください。`}
              />
            </>
          )}
        </div>
      )}

      <h3>随時改定の候補</h3>
      {changes.length === 0 ? (
        <p className="muted">いまの明細では、随時改定の候補はありません。</p>
      ) : (
        changes.map((item) => (
          <div key={key(item.changedIn)} className="stack">
            <p>
              <strong>{ym(item.changedIn)}</strong>に払った給与で、固定的賃金が {yen(item.previousFixed)} → {yen(item.fixed)}（
              {item.direction === 'up' ? '上がった' : '下がった'}）
            </p>
            <MonthTable months={item.months} showFixed />
            <p>
              3 か月の平均 <strong>{yen(item.average)}</strong> → 標準報酬月額 <strong>{grade(item.next)}</strong>
              <br />
              それまでの額: {grade(item.previous)}（{Math.abs(item.gradeDiff)} 等級{item.gradeDiff > 0 ? '上がる' : '下がる'}）
            </p>
            {item.registered !== null && item.registered.amount === item.next ? (
              <p className="notice success">登録済みです（{ym(item.from)}から {yen(item.registered.amount)}）。</p>
            ) : (
              <>
                {item.registered !== null && (
                  <p className="notice">
                    {ym(item.from)}から {yen(item.registered.amount)} が登録されています。決定通知書の額を確かめてください。
                  </p>
                )}
                <AddStandardForm
                  memberId={memberId}
                  reason="change"
                  from={key(item.from)}
                  label={`${ym(item.from)}から ${yen(item.next)} を登録する`}
                  confirmation={`${ym(item.from)}分の保険料から、標準報酬月額 ${yen(item.next)}（随時改定）を使います。\n月額変更届を出し、決定通知書の額と同じか確かめてから登録してください。`}
                />
              </>
            )}
          </div>
        ))
      )}
      {skipped.length > 0 && (
        <>
          <p className="hint">固定的賃金が変わったが、随時改定にならない月:</p>
          <ul className="hint">
            {skipped.map((item) => (
              <li key={key(item.changedIn)}>
                {ym(item.changedIn)}: {item.reason}
              </li>
            ))}
          </ul>
        </>
      )}

      <details>
        <summary className="hint">この判定の前提</summary>
        <ul className="hint">
          <li>報酬は、支給の行の合計です。通勤手当は入れ、名前に「立替」「精算」「年末調整」を含む行は入れません。支払日の月で数えます。</li>
          <li>
            固定的賃金は、支給の行のうち、名前に「時間外」「残業」「深夜」「休日」「歩合」「インセンティブ」「賞与」「立替」「精算」
            「年末調整」を含まない行の合計です。名前で判断しているので、行の名前が違うと正しく出ません。
          </li>
          <li>
            支払基礎日数は、勤怠の「出勤日数」と「有給休暇」の合計です。月給で欠勤控除をしていない人は暦日数が支払基礎日数なので、
            勤怠の記録が無い月も平均に入れます。
          </li>
          <li>
            短時間労働者（週の労働時間などが通常の 4 分の 3 未満で加入している人）は {BASE_DAYS_MIN} 日ではなく 11 日以上が基準です。
            この画面は {BASE_DAYS_MIN} 日で判定するので、当てはまる人は届出の内容で確かめてください。
          </li>
          <li>
            上限・下限の等級での特例、年間平均による算定、昇給の遡及分の差し引き、厚生年金だけの等級の差は扱いません。
          </li>
        </ul>
      </details>
    </section>
  )
}
