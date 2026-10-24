'use client'

/**
 * 画面の検索（上の帯の虫めがね）。2026-10-24 利用者の指示「検索するとそのページが開く」。
 *
 *   - 虫めがねを押す（PC では「/」キーでも）と入力欄が開く
 *   - 打つたびに当たる画面が並ぶ。押すか Enter でその画面へ移る（↑↓ で選べる）
 *   - Esc か外側を押すと閉じる
 *
 * 探す中身（画面の一覧と言い換え）は modules/navigation/domain/search.ts。
 */

import { useRouter } from 'next/navigation'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import type { MemberRole } from '@/modules/auth/domain/roles'
import type { FeatureFlags } from '@/modules/navigation/domain/menu'
import { searchScreens } from '@/modules/navigation/domain/search'

export function ScreenSearch({ role, features }: { role: MemberRole; features?: FeatureFlags }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  const hits = useMemo(() => searchScreens(query, role, features ?? {}), [query, role, features])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  // 「/」キーで開く（入力中の欄があるときは何もしない）
  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key !== '/' || open) return
      const target = event.target as HTMLElement | null
      if (target !== null && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // 外側を押したら閉じる
  useEffect(() => {
    if (!open) return
    function onPointer(event: PointerEvent): void {
      if (boxRef.current !== null && !boxRef.current.contains(event.target as Node)) close()
    }
    window.addEventListener('pointerdown', onPointer)
    return () => window.removeEventListener('pointerdown', onPointer)
  }, [open])

  function close(): void {
    setOpen(false)
    setQuery('')
  }

  function go(href: string): void {
    close()
    router.push(href)
  }

  return (
    <div className="screen-search" ref={boxRef}>
      <button
        type="button"
        className="screen-search-toggle"
        aria-label="画面を検索"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16l4.5 4.5" />
        </svg>
      </button>

      {open && (
        <div className="screen-search-panel">
          <input
            ref={inputRef}
            type="search"
            value={query}
            placeholder="画面を検索（例: 給与、振込先、シフト）"
            aria-label="画面を検索"
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-controls={listId}
            aria-activedescendant={hits.length > 0 ? `${listId}-${selected}` : undefined}
            onChange={(event) => {
              setQuery(event.target.value)
              setSelected(0)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') close()
              else if (event.key === 'ArrowDown') {
                event.preventDefault()
                setSelected((index) => Math.min(index + 1, Math.max(hits.length - 1, 0)))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setSelected((index) => Math.max(index - 1, 0))
              } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                const hit = hits[selected]
                if (hit !== undefined) go(hit.href)
              }
            }}
          />
          {query.trim() !== '' && (
            <ul className="screen-search-results" id={listId} role="listbox">
              {hits.length === 0 ? (
                <li className="muted screen-search-empty">見つかりませんでした。別の言葉で試してください。</li>
              ) : (
                hits.map((hit, index) => (
                  <li
                    key={hit.href}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === selected}
                    onMouseEnter={() => setSelected(index)}
                    onClick={() => go(hit.href)}
                  >
                    <strong>{hit.label}</strong>
                    <span className="muted">{hit.place}</span>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
