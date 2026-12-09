import { rulesPackStatus } from '@/lib/rules-pack/loader'
import {
  RULES_REVIEWED_ON,
  RULES_REVIEW_BY,
  formatPlainDate,
  rulesCoverage,
  rulesReviewState,
} from '@/modules/payroll/domain/rates'

/**
 * 給与計算に使う法令の値（料率・税額表）を、いつ確かめていて、どこまで入っているか（2026-10-25）。
 * 使う会社が法改正を追わなくても済むよう、保守する側が確かめて更新する。期限が近い・過ぎたら色を変えて知らせる。
 *
 * compact: 給与明細の一覧など、期限が近い・過ぎたときだけ 1 行で出す
 */
export function PayrollRulesStatus({ compact = false }: { compact?: boolean }) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
  const state = rulesReviewState(today)
  const pack = rulesPackStatus()
  const packLine =
    pack.version !== null
      ? `自動更新: 公開された法令値（版 ${pack.version}）を取り込み済みです。`
      : pack.problem !== null
        ? `自動更新: 公開された法令値を取得できていません（${pack.problem}）。取得できるまで、組み込みの値で動きます。`
        : '自動更新: 次に画面を開いたときに、公開された法令値を確かめます。'

  if (compact) {
    if (state === 'ok') return null
    return (
      <p className={state === 'overdue' ? 'notice error' : 'notice'} role="status">
        {state === 'overdue'
          ? `給与計算の料率・税額表の確認期限（${formatPlainDate(RULES_REVIEW_BY)}）を過ぎています。新しい値は公開され次第、自動で取り込まれます。いつまでも変わらないときは、Rakumy の運営へご連絡ください。`
          : `給与計算の料率・税額表の確認期限（${formatPlainDate(RULES_REVIEW_BY)}）が近づいています。新しい年度の料率が公表されると、公開された値が自動で取り込まれます。`}
      </p>
    )
  }

  return (
    <div className={state === 'overdue' ? 'notice error' : state === 'due_soon' ? 'notice' : 'rules-status'}>
      <p>
        <strong>料率・税額表（法令の値）</strong>: {formatPlainDate(RULES_REVIEWED_ON)} に公表値を確認済み。次の確認期限は{' '}
        {formatPlainDate(RULES_REVIEW_BY)}
        {state === 'overdue' ? '（期限切れ。新しい値の公開を待っています）' : ''}
        {state === 'due_soon' ? '（もうすぐ期限）' : ''}。
      </p>
      <ul className="hint">
        {rulesCoverage().map((row) => (
          <li key={row.label}>
            {row.label}: {row.until}
          </li>
        ))}
        <li>通勤手当の非課税限度額・標準報酬月額の等級: 確認した日の時点の最新</li>
      </ul>
      <p className="hint">
        法令の値はこのシステムに組み込まれていて、改正があれば、公開された新しい値を毎日自動で取り込みます（会社で入れ直す必要はありません）。
        登録した期間の外の月は、古い値で計算せずに止めます。健康保険組合の料率だけは、組合から通知が来たら会社設定で入れ直してください。
      </p>
      <p className="hint">{packLine}</p>
    </div>
  )
}
