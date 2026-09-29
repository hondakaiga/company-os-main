'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { can, type MemberRole } from '@/modules/auth/domain/roles'

/**
 * 画面上部のナビゲーション。
 *
 * 権限の無いリンクは表示しない。
 * ただし表示を隠すのは親切のためであり、実際の遮断は各ページと RLS が行う。
 */
export function Nav({ role }: { role: MemberRole }) {
  const pathname = usePathname()
  const links: Array<{ href: string; label: string }> = [{ href: '/', label: 'ホーム' }]

  // 経費は viewer 以外の全員が使う（viewer は閲覧のみだが一覧は見られる）
  links.push({ href: '/expenses', label: '経費' })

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
    )
  }

  if (can(role, 'organization.manage')) {
    links.push(
      { href: '/settings', label: '会社設定' },
      { href: '/settings/members', label: 'メンバー' },
      { href: '/settings/integrations', label: '外部連携' },
    )
  }

  return (
    <nav className="nav">
      {/*
        prefetch を切っている理由:
          このナビはどの画面にも出るため、既定の先読みのままだと 1 画面を開くたびに
          全ページ分のサーバー描画（DB 問い合わせつき）が走り、操作の反応が目に見えて遅くなる。
          どのページも DB を読む動的ページなので、先読みしても結果を使い回せない。
      */}
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          prefetch={false}
          // 今どの画面にいるかを下線と太字で示す（/ は完全一致でのみ現在地）
          aria-current={
            (link.href === '/' ? pathname === '/' : pathname.startsWith(link.href)) ? 'page' : undefined
          }
        >
          {link.label}
        </Link>
      ))}
    </nav>
  )
}
