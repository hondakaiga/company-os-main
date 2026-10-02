'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useRef } from 'react'

import { can, canViewAll, type MemberRole } from '@/modules/auth/domain/roles'

/**
 * 画面上部のナビゲーション。
 *
 * 権限の無いリンクは表示しない。
 * ただし表示を隠すのは親切のためであり、実際の遮断は各ページと RLS が行う。
 */
export function Nav({ role }: { role: MemberRole }) {
  const pathname = usePathname()
  const router = useRouter()
  // 同じリンクを何度も先読みしないように、済んだものを覚えておく
  const prefetched = useRef<Set<string>>(new Set())
  const links: Array<{ href: string; label: string }> = [{ href: '/', label: 'ホーム' }]

  // 経費は viewer 以外の全員が使う（viewer は閲覧のみだが一覧は見られる）
  links.push({ href: '/expenses', label: '経費' })

  // 月次集計は会社全体の金額を並べる画面なので、全件を見られるロールだけに出す
  if (canViewAll(role)) {
    links.push({ href: '/expenses/monthly', label: '月次集計' })
  }

  // 請求書は閲覧を全員に、作成を member 以上に許す（送信は各画面で admin 以上に限る）
  links.push({ href: '/invoices', label: '請求書' })
  links.push({ href: '/received-invoices', label: '受領請求書' })

  if (can(role, 'expense.approve')) {
    links.push({ href: '/approvals', label: '承認待ち' })
  }

  if (can(role, 'settlement.execute')) {
    links.push({ href: '/settlements', label: '精算' })
  }

  if (can(role, 'master.manage')) {
    links.push(
      { href: '/settings/categories', label: '勘定科目' },
      { href: '/settings/partners', label: '取引先' },
      { href: '/settings/bank-accounts', label: '振込先' },
    )
  }

  if (can(role, 'organization.manage')) {
    links.push(
      { href: '/settings', label: '会社設定' },
      { href: '/settings/members', label: 'メンバー' },
      { href: '/settings/integrations', label: '外部連携' },
    )
  }

  // 【現在地は 1 つに絞る】
  //   /expenses/monthly は「経費」にも「月次集計」にも前方一致するため、
  //   単純な startsWith だと 2 つ同時に現在地として下線が付く。
  //   一致したうちの最も長い href だけを現在地とする。
  const current = links
    .filter((link) => (link.href === '/' ? pathname === '/' : pathname.startsWith(link.href)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href

  /**
   * マウスを乗せた（スマホなら指を触れた）時点で、その画面の取得を始める。
   *
   * 【なぜクリックまで待たないか】
   *   どの画面も DB を読む動的ページなので、クリックしてから取りに行くと
   *   回線 + 関数の起動 + DB の往復（0.3〜0.5 秒、冷えていれば 1 秒以上）を
   *   そのまま待つことになる。
   *   人はクリックの前に 0.1〜0.3 秒ほどマウスを乗せているので、
   *   そこで先に取り始めれば、押したときにはほぼ揃っている。
   *
   * 【なぜ全リンクを自動で先読みしないか】
   *   Link の既定の先読みは、画面に入ったリンクを片端から取りに行く。
   *   どのページもサーバーで DB を読むため、1 画面開くたびに
   *   全ページ分の問い合わせが走り、かえって遅くなる（以前それで遅くなった）。
   *   「触れたものだけ」に絞るのが、速さと負荷の釣り合いが取れる。
   */
  function warm(href: string): void {
    if (prefetched.current.has(href)) return
    prefetched.current.add(href)
    router.prefetch(href)
  }

  return (
    <nav className="nav">
      {/*
        自動の先読み（prefetch）は切ったうえで、上の warm() で
        「マウスを乗せたリンクだけ」を先読みする。
        既定のままだと 1 画面開くたびに全ページ分のサーバー描画（DB 問い合わせつき）が
        走り、かえって遅くなる。
      */}
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          prefetch={false}
          onMouseEnter={() => warm(link.href)}
          onFocus={() => warm(link.href)}
          onTouchStart={() => warm(link.href)}
          // 今どの画面にいるかを下線と太字で示す（/ は完全一致でのみ現在地）
          aria-current={link.href === current ? 'page' : undefined}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  )
}
