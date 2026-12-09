'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef } from 'react'

import type { Access } from '@/modules/auth/domain/roles'
import {
  activeLink,
  activeSection,
  badgeCount,
  buildMenu,
  type FeatureFlags,
} from '@/modules/navigation/domain/menu'

/**
 * 画面上部のナビゲーション（2 段）。
 *
 *   1 段目（MainNav）: ホーム ／（実績）／ 経費 ／ 請求書 ／ 精算 ／ 設定
 *   2 段目（SubNav） : 1 段目で選んでいるものの中身（例: 経費 → 一覧・承認待ち・月次集計）
 *
 * 【置き場所】（2026-10-13 利用者が A 案を選んだ）
 *   PC    : 1 段目は会社名・名前と同じ 1 本の帯の中。2 段目は見出しの上に下線のタブ
 *   スマホ: 1 段目は画面の下に固定したアイコン付きのタブ（親指で押せる）。2 段目は上に下線のタブ
 *
 * 「実績」は会社設定で有効にした会社にだけ出る（業種特化機能のため）。
 * どのタブに何を入れるかは modules/navigation/domain/menu.ts に集約している。
 *
 * 権限の無いリンクは表示しない。
 * ただし表示を隠すのは親切のためであり、実際の遮断は各ページと RLS が行う。
 */

interface NavProps {
  access: Access
  features?: FeatureFlags
  /** 画面の行き先 → 未対応の件数。0 より多い所に赤い点と件数を出す（例: 希望休の申請） */
  badges?: Record<string, number>
}

/** 赤い点と件数。色だけで伝えないよう、読み上げ用の文字も付ける。 */
function Badge({ count }: { count: number }) {
  if (count <= 0) return null
  return (
    <>
      <span className="nav-badge" aria-hidden="true">
        {count > 99 ? '99+' : count}
      </span>
      <span className="visually-hidden">（未対応 {count} 件）</span>
    </>
  )
}

function useMenu({ access, features }: NavProps) {
  const pathname = usePathname()
  const router = useRouter()
  // 同じリンクを何度も先読みしないように、済んだものを覚えておく
  const prefetched = useRef<Set<string>>(new Set())

  const sections = buildMenu(access, features ?? {})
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

  return { sections, current, currentLink, warm }
}

/** 1 段目。PC では上の帯の中、スマホでは画面の下に固定する（見た目は globals.css）。 */
export function MainNav(props: NavProps) {
  const { sections, current, warm } = useMenu(props)

  return (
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
          <NavIcon name={section.key} />
          <span>{section.label}</span>
          <Badge count={badgeCount(section.links, props.badges)} />
        </Link>
      ))}
    </nav>
  )
}

/**
 * 2 段目。下線のタブ。
 * スマホでは折り返して全部を見せる（2026-10-31）。パソコンで幅が足りないときだけ横に滑らせるので、開いたときに選んでいる項目を見える位置へ送る。
 */
export function SubNav(props: NavProps) {
  const { current, currentLink, warm } = useMenu(props)
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    const active = ref.current?.querySelector<HTMLElement>('[aria-current="page"]')
    const box = ref.current
    if (active === null || active === undefined || box === null) return
    box.scrollLeft = active.offsetLeft - (box.clientWidth - active.offsetWidth) / 2
  }, [currentLink])

  // 中身が 1 つしかないタブ（精算など）では 2 段目を出さない
  if (current === null || current.links.length <= 1) return null

  return (
    <nav className="subnav" aria-label={`${current.label}の中のメニュー`} ref={ref}>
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
          <Badge count={badgeCount([link], props.badges)} />
        </Link>
      ))}
    </nav>
  )
}

/** スマホの下のタブに出す線の絵。PC では出さない（文字だけで足りる）。 */
const ICON_PATHS: Record<string, string[]> = {
  home: ['M4 11l8-7 8 7', 'M6 9.5V20h12V9.5', 'M10 20v-5h4v5'],
  performance: ['M4 20h16', 'M7 16v-5', 'M12 16V7', 'M17 16v-8'],
  expenses: ['M6 3h12v18l-3-2-3 2-3-2-3 2z', 'M9 8h6', 'M9 12h6'],
  invoices: ['M7 3h7l4 4v14H7z', 'M14 3v4h4', 'M10 12h5', 'M10 16h5'],
  settlements: ['M3 7h18v10H3z', 'M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5', 'M6 10v4', 'M18 10v4'],
  settings: [
    'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6',
    'M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1',
  ],
}

function NavIcon({ name }: { name: string }) {
  const paths = ICON_PATHS[name] ?? ICON_PATHS.home ?? []
  return (
    <svg
      className="nav-icon"
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}
