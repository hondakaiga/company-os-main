'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useRef } from 'react'

import type { MemberRole } from '@/modules/auth/domain/roles'
import {
  activeLink,
  activeSection,
  buildMenu,
  type FeatureFlags,
} from '@/modules/navigation/domain/menu'

/**
 * 画面上部のナビゲーション（2 段）。
 *
 *   1 段目: ホーム ／（実績）／ 経費 ／ 請求書 ／ 精算 ／ 設定
 *   2 段目: 1 段目で選んでいるものの中身（例: 経費 → 一覧・承認待ち・月次集計）
 *
 * 「実績」は会社設定で有効にした会社にだけ出る（業種特化機能のため）。
 *
 * 【なぜ 2 段にしたか】
 *   1 段目に 13 個並べていたときは、毎日使うものと導入時に一度触るだけのものが
 *   同じ大きさで並び、どこを見ればよいか分からなかった。
 *   どのタブに何を入れるかは modules/navigation/domain/menu.ts に集約している。
 *
 * 権限の無いリンクは表示しない。
 * ただし表示を隠すのは親切のためであり、実際の遮断は各ページと RLS が行う。
 */
export function Nav({ role, features }: { role: MemberRole; features?: FeatureFlags }) {
  const pathname = usePathname()
  const router = useRouter()
  // 同じリンクを何度も先読みしないように、済んだものを覚えておく
  const prefetched = useRef<Set<string>>(new Set())

  const sections = buildMenu(role, features ?? {})
  const current = activeSection(sections, pathname)
  const currentLink = current === null ? null : activeLink(current, pathname)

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
    <>
      <nav className="nav" aria-label="メインメニュー">
        {sections.map((section) => (
          <Link
            key={section.key}
            href={section.href}
            prefetch={false}
            onMouseEnter={() => warm(section.href)}
            onFocus={() => warm(section.href)}
            onTouchStart={() => warm(section.href)}
            aria-current={section.key === current?.key ? 'page' : undefined}
          >
            {section.label}
          </Link>
        ))}
      </nav>

      {/* 中身が 1 つしかないタブ（精算など）では 2 段目を出さない */}
      {current !== null && current.links.length > 1 && (
        <nav className="subnav" aria-label={`${current.label}の中のメニュー`}>
          {current.links.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              prefetch={false}
              onMouseEnter={() => warm(link.href)}
              onFocus={() => warm(link.href)}
              onTouchStart={() => warm(link.href)}
              aria-current={link.href === currentLink ? 'page' : undefined}
            >
              {link.label}
            </Link>
          ))}
        </nav>
      )}
    </>
  )
}
