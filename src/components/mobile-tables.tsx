'use client'

/**
 * スマホで一覧表を横に滑らせず、1 行 1 枚のカードにする（2026-10-27）。
 *
 * 【利用者の指示】
 *   2026-10-27「基本的にスマホでは横のスライドは無くしたいです。縦も限度があるのでPCとUIを完璧に揃える必要がないですが
 *    デザイン優先で行きたいです。基本的に管理者はPCから作業することが多いと思われます。携帯からはメンバーを想定しています」
 *   2026-10-31「スマホは基本縦スクロールでお願いします」
 *
 * 【やり方】
 *   画面にある一覧表（.table-scroll の中の表）の各セルに、見出しの文字を data-label として付け、
 *   class="is-stacked" を付ける。カードの見た目は globals.css（640px 以下だけ）が決める。PC の見た目は変わらない。
 *   入力欄があるセルには class="has-control" を付け、見出しを上・入力欄を全幅にする（2026-10-31）。
 *   チェックボックス・ラジオボタン 1 つだけのセルは、見出しの右に置く（ほかのセルと同じ）。
 *   次の表はカードにしない:
 *     - 見出し（thead）が無い表、見出し・本文でセルを結合している表、本文に見出しのセル（合計の行など）がある表
 *       （合計の行が tfoot にあるだけなら、カードにして合計は下に出す）
 *     - 自前でスマホの形を持っている表（下の OWN_LAYOUT。compact は列を詰めて 1 画面の幅に収める表）、class="no-stack" を付けた表
 *   画面の切り替えや一覧の書き換えにも付いていくよう、DOM の変化を見て付け直す。
 */

import { useEffect } from 'react'

const OWN_LAYOUT = ['calendar', 'slip-lines', 'payroll-month-table', 'year-end-result', 'item-table', 'compact', 'no-stack']

/** 入力欄（操作ボタンのフォームが持つ hidden の input は数えない） */
const CONTROL = 'input:not([type="hidden"]), select, textarea'

function isToggle(element: Element): boolean {
  return element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')
}

function stack(table: HTMLTableElement): void {
  if (table.dataset.stackChecked === '1') return
  table.dataset.stackChecked = '1'
  table.classList.remove('is-stacked')
  if (OWN_LAYOUT.some((name) => table.classList.contains(name))) return
  const head = table.tHead?.rows[0]
  if (head === undefined) return
  const spanned = ':is([rowspan]:not([rowspan="1"]), [colspan]:not([colspan="1"]))'
  if (table.querySelector(`thead ${spanned}, tbody ${spanned}`) !== null) return
  if (table.querySelector('tbody th') !== null) return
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
        const controls = [...cell.querySelectorAll(CONTROL)]
        cell.classList.toggle('has-control', controls.length > 1 || (controls.length === 1 && !isToggle(controls[0]!)))
      })
    }
  }
  // 合計の行: 結合したセルは、その先頭の列の見出しを付ける（先頭のセルは「合計」などの題）
  for (const row of table.tFoot?.rows ?? []) {
    let column = 0
    for (const cell of row.cells) {
      const label = labels[column]
      if (column > 0 && label !== undefined && label !== '' && cell.colSpan === 1) cell.dataset.label = label
      column += cell.colSpan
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
