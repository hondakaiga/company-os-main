import Link from 'next/link'

import { can, type MemberRole } from '@/modules/auth/domain/roles'

/**
 * 画面上部のナビゲーション。
 *
 * 権限の無いリンクは表示しない。
 * ただし表示を隠すのは親切のためであり、実際の遮断は各ページと RLS が行う。
 */
export function Nav({ role }: { role: MemberRole }) {
  const links: Array<{ href: string; label: string }> = [{ href: '/', label: 'ホーム' }]

  // 経費は viewer 以外の全員が使う（viewer は閲覧のみだが一覧は見られる）
  links.push({ href: '/expenses', label: '経費' })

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
      {links.map((link) => (
        <Link key={link.href} href={link.href}>
          {link.label}
        </Link>
      ))}
    </nav>
  )
}
