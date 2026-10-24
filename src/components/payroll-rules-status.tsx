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

  if (compact) {
    if (state === 'ok') return null
    return (
      <p className={state === 'overdue' ? 'notice error' : 'notice'} role="status">
        {state === 'overdue'
          ? `給与計算の料率・税額表の確認期限（${formatPlainDate(RULES_REVIEW_BY)}）を過ぎています。保守を頼んでいる先に、最新の値への更新を依頼してください。`
          : `給与計算の料率・税額表の確認期限（${formatPlainDate(RULES_REVIEW_BY)}）が近づいています。新しい年度の料率が公表されると、保守する側が更新します。`}
      </p>
    )
  }

  return (
    <div className={state === 'overdue' ? 'notice error' : state === 'due_soon' ? 'notice' : 'rules-status'}>
      <p>
        <strong>料率・税額表（法令の値）</strong>: {formatPlainDate(RULES_REVIEWED_ON)} に公表値を確認済み。次の確認期限は{' '}
        {formatPlainDate(RULES_REVIEW_BY)}
        {state === 'overdue' ? '（期限切れ。保守を頼んでいる先に更新を依頼してください）' : ''}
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
        法令の値はこのシステムに組み込まれていて、改正があれば保守する側が更新して届けます（会社で入れ直す必要はありません）。
        登録した期間の外の月は、古い値で計算せずに止めます。健康保険組合の料率だけは、組合から通知が来たら会社設定で入れ直してください。
      </p>
    </div>
  )
}
