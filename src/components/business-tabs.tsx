import Link from 'next/link'

/**
 * 実績の事業の切り替え（032）。事業が 2 つ以上あるときだけ出す。
 * 事業を足すと、ここにタブが自動で増える。
 */
export function BusinessTabs({
  businesses,
  selectedId,
  hrefFor,
  extra,
  lead,
}: {
  businesses: ReadonlyArray<{ id: string; name: string }>
  selectedId: string
  hrefFor: (businessId: string) => string
  /** タブの最後に足すもの（マスタの画面の「＋ 事業を足す」など） */
  extra?: { href: string; label: string; current: boolean }
  /** タブの最初に足すもの（全体の画面の、事業をまとめて見るタブなど） */
  lead?: { href: string; label: string; current: boolean }
}) {
  if (businesses.length < 2 && extra === undefined) return null
  const others = extra?.current === true || lead?.current === true
  return (
    <nav className="page-tabs" aria-label="事業の切り替え">
      {lead !== undefined && (
        <Link href={lead.href} aria-current={lead.current ? 'page' : undefined} prefetch={false}>
          {lead.label}
        </Link>
      )}
      {businesses.map((business) => (
        <Link
          key={business.id}
          href={hrefFor(business.id)}
          aria-current={business.id === selectedId && !others ? 'page' : undefined}
          prefetch={false}
        >
          {business.name}
        </Link>
      ))}
      {extra !== undefined && (
        <Link href={extra.href} aria-current={extra.current ? 'page' : undefined} prefetch={false}>
          {extra.label}
        </Link>
      )}
    </nav>
  )
}
