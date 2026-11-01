'use client'

/**
 * 端末に覚えた値（localStorage）を、画面の初期値として読む（2026-11-01）。
 *
 * サーバーで作る最初の画面では読めないため、サーバーでは fallback を使い、
 * ブラウザに着いてから覚えた値に差し替わる（useSyncExternalStore が食い違いを扱う）。
 * プライベートブラウズなどで読めないときも fallback のまま。覚えた値は使い勝手のためだけで、無くても困らない。
 */

import { useSyncExternalStore } from 'react'

const noSubscribe = (): (() => void) => () => {}

export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 覚えられなくても困らない
  }
}

export function useStoredValue(key: string, fallback: string, accept: (value: string) => boolean = () => true): string {
  return useSyncExternalStore(
    noSubscribe,
    () => {
      const value = readStored(key)
      return value !== null && value !== '' && accept(value) ? value : fallback
    },
    () => fallback,
  )
}
