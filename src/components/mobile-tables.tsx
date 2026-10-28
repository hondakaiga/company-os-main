'use client'

/**
 * スマホで一覧表を横に滑らせず、1 行 1 枚のカードにする（2026-10-27）。
 *
 * 【利用者の指示 2026-10-27】
 *   「基本的にスマホでは横のスライドは無くしたいです。縦も限度があるのでPCとUIを完璧に揃える必要がないですが
 *    デザイン優先で行きたいです。基本的に管理者はPCから作業することが多いと思われます。携帯からはメンバーを想定しています」
 *
 * 【やり方】
 *   画面にある一覧表（.table-scroll の中の表）の各セルに、見出しの文字を data-label として付け、
 *   class="is-stacked" を付ける。カードの見た目は globals.css（640px 以下だけ）が決める。PC の見た目は変わらない。
 *   次の表はそのまま（横に滑らせる）にする。カードにすると読みにくい・壊れるため:
 *     - 見出し（thead）が無い表、セルを結合している表、本文に見出しのセル（合計の行など）がある表
 *     - 入力欄がある表（操作ボタンのフォームの hidden の input は数えない）、自前でスマホの形を持っている表（下の OWN_LAYOUT）、class="no-stack" を付けた表
 *   画面の切り替えや一覧の書き換えにも付いていくよう、DOM の変化を見て付け直す。
 */

import { useEffect } from 'react'

const OWN_LAYOUT = ['calendar', 'slip-lines', 'payroll-month-table', 'year-end-result', 'item-table', 'no-stack']

function stack(table: HTMLTableElement): void {
  if (table.dataset.stackChecked === '1') return
  table.dataset.stackChecked = '1'
  table.classList.remove('is-stacked')
  if (OWN_LAYOUT.some((name) => table.classList.contains(name))) return
  const head = table.tHead?.rows[0]
  if (head === undefined) return
  if (table.querySelector('[rowspan]:not([rowspan="1"]), [colspan]:not([colspan="1"])') !== null) return
  // 操作のボタンのフォームが持つ hidden の input は入力欄ではない（ボタンだけの行はカードにできる）
  if (table.querySelector('tbody th, input:not([type="hidden"]), select, textarea') !== null) return
  const labels = [...head.cells].map((cell) => (cell.textContent ?? '').trim())
  for (const body of table.tBodies) {
    for (const row of body.rows) {
      if (row.cells.length !== labels.length) return
    }
  }
  for (const body of table.tBodies) {
    for (const row of body.rows) {
      ;[...row.cells].forEach((cell, index) => {
        if (labels[index] !== '') cell.dataset.label = labels[index]
      })
    }
  }
  table.classList.add('is-stacked')
}

function scan(): void {
  for (const table of document.querySelectorAll<HTMLTableElement>('.table-scroll > table')) stack(table)
}

export function MobileTables() {
  useEffect(() => {
    scan()
    let frame = 0
    const observer = new MutationObserver((records) => {
      // 表の中身が書き換わったら、もう一度確かめる
      for (const record of records) {
        const target = record.target instanceof Element ? record.target.closest('table') : null
        if (target instanceof HTMLTableElement) delete target.dataset.stackChecked
      }
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(scan)
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])
  return null
}
