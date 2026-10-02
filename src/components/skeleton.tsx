/**
 * 読み込み中の骨組み（スケルトン）。
 *
 * 【なぜ必要か】
 *   画面の表示には、どんなに速くしても往復の時間（回線 + 関数の起動 + DB）が要る。
 *   その間に何も変わらないと、利用者には「固まった」「押せていない」と見える。
 *   押した瞬間に枠が出れば、同じ待ち時間でも「動いている」と分かる。
 *
 *   実測値は変わらないが、体感はここで決まる。
 */

export function SkeletonLine({ width = '100%' }: { width?: string }) {
  return <span className="skeleton-line" style={{ width }} aria-hidden="true" />
}

/** パネル 1 枚分の骨組み。 */
export function SkeletonPanel({ lines = 3, title = true }: { lines?: number; title?: boolean }) {
  return (
    <section className="panel skeleton" aria-hidden="true">
      {title && <SkeletonLine width="30%" />}
      {Array.from({ length: lines }, (_, index) => (
        <SkeletonLine key={index} width={index === lines - 1 ? '60%' : '100%'} />
      ))}
    </section>
  )
}
