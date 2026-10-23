/**
 * 実績の CSV の検査。
 *
 * CSV は「開いたら文字化けする」「列がずれる」で簡単に使えなくなる。
 * BOM・改行・エスケープ・稼働なしの行を固定する。
 * とくに「同日 3 明細が CSV でも 3 行になる」ことは、
 * 移植元が内訳を失っていた問題がそのまま CSV に出ないことの確認でもある。
 */

import { describe, expect, it } from 'vitest'

import type { PerformanceCounts } from '@/modules/performance/domain/performance'
import {
  CSV_HEADER,
  toPerformanceCsv,
  type CsvDayOnlyRow,
  type CsvEntryRow,
} from '@/modules/performance/csv'
import { csvCell, toCsvFile } from '@/modules/shared/domain/csv'

const counts = (partial: Partial<PerformanceCounts>): PerformanceCounts => ({
  mnp: 0,
  new: 0,
  up: 0,
  card: 0,
  denki: 0,
  hikari: 0,
  extra1: 0,
  extra2: 0,
  extra3: 0,
  extra4: 0,
  ...partial,
})

const entry = (overrides: Partial<CsvEntryRow> = {}): CsvEntryRow => ({
  workDate: '2026-10-05',
  memberName: '田中',
  worked: true,
  carrierName: 'KDDI',
  siteName: '現場A',
  clientName: '株式会社サンプル',
  counts: counts({ mnp: 2, new: 1 }),
  note: null,
  ...overrides,
})

const dayOnly = (overrides: Partial<CsvDayOnlyRow> = {}): CsvDayOnlyRow => ({
  workDate: '2026-10-06',
  memberName: '田中',
  worked: false,
  note: null,
  ...overrides,
})

/** BOM を除いた行の配列にする。 */
const lines = (csv: string): string[] => csv.replace(/^﻿/, '').replace(/\r\n$/, '').split('\r\n')

describe('CSV の基本形', () => {
  it('BOM を付ける（Excel で文字化けしないため）', () => {
    expect(toPerformanceCsv([]).startsWith('﻿')).toBe(true)
  })

  it('改行は CRLF', () => {
    const csv = toPerformanceCsv([entry()])
    expect(csv).toContain('\r\n')
    expect(csv.endsWith('\r\n')).toBe(true)
  })

  it('見出しの列が固定されている', () => {
    expect(CSV_HEADER).toEqual([
      '使用日',
      '氏名',
      '稼働',
      'キャリア',
      '現場',
      'クライアント',
      'MNP',
      '新規',
      'UP',
      'クレカ',
      'でんき',
      '光',
      '備考',
    ])
  })

  it('明細が無くても見出しだけは出る', () => {
    expect(lines(toPerformanceCsv([]))).toHaveLength(1)
  })
})

describe('明細の行', () => {
  it('明細 1 件 = CSV 1 行', () => {
    const csv = lines(toPerformanceCsv([entry()]))
    expect(csv).toHaveLength(2)
    expect(csv[1]).toContain('"KDDI"')
    expect(csv[1]).toContain('"現場A"')
    expect(csv[1]).toContain('"株式会社サンプル"')
  })

  it('同じ日に 3 明細あれば 3 行出る（内訳が CSV にも残る）', () => {
    const csv = lines(
      toPerformanceCsv([
        entry({ siteName: '現場A', counts: counts({ mnp: 2, new: 1 }) }),
        entry({ siteName: '現場B', counts: counts({ mnp: 1, card: 1 }) }),
        entry({ carrierName: 'SoftBank', siteName: '現場C', counts: counts({ new: 1 }) }),
      ]),
    )
    expect(csv).toHaveLength(4)
    expect(csv[1]).toContain('"現場A"')
    expect(csv[2]).toContain('"現場B"')
    expect(csv[3]).toContain('"現場C"')
    // 3 行すべてが同じ日付
    expect(csv.slice(1).every((line) => line.startsWith('"2026-10-05"'))).toBe(true)
  })

  it('件数は 6 項目すべての列に出る', () => {
    const csv = lines(
      toPerformanceCsv([
        entry({ counts: counts({ mnp: 1, new: 2, up: 3, card: 4, denki: 5, hikari: 6 }) }),
      ]),
    )
    expect(csv[1]).toBe(
      '"2026-10-05","田中","稼働あり","KDDI","現場A","株式会社サンプル","1","2","3","4","5","6",""',
    )
  })
})

describe('稼働なし・明細 0 件の行', () => {
  it('稼働なしの日も 1 行出る（提出したことが分かる）', () => {
    const csv = lines(toPerformanceCsv([dayOnly({ note: '定休日' })]))
    expect(csv).toHaveLength(2)
    expect(csv[1]).toBe('"2026-10-06","田中","稼働なし","","","","","","","","","","定休日"')
  })

  it('稼働ありで明細 0 件の日も 1 行出る', () => {
    const csv = lines(toPerformanceCsv([dayOnly({ worked: true, note: '成果なし' })]))
    expect(csv[1]).toContain('"稼働あり"')
    expect(csv[1]).toContain('"成果なし"')
  })

  it('明細の行と明細なしの行が混ざっても列数が揃う', () => {
    const csv = lines(toPerformanceCsv([entry(), dayOnly()]))
    const columnCount = (line: string): number => line.split('","').length
    expect(columnCount(csv[1]!)).toBe(columnCount(csv[2]!))
    expect(columnCount(csv[0]!)).toBe(columnCount(csv[1]!))
  })
})

describe('エスケープ', () => {
  it('カンマを含む値で列がずれない', () => {
    const csv = lines(toPerformanceCsv([entry({ clientName: '株式会社サンプル, 東京支店' })]))
    expect(csv[1]).toContain('"株式会社サンプル, 東京支店"')
    // 列数が増えていない
    expect(csv[1]!.split('","')).toHaveLength(13)
  })

  it('引用符を含む値は二重にする', () => {
    const csv = lines(toPerformanceCsv([entry({ siteName: '現場"A"' })]))
    expect(csv[1]).toContain('"現場""A"""')
  })

  it('改行を含む備考でも壊れない', () => {
    const csv = toPerformanceCsv([entry({ note: '1 行目\n2 行目' })])
    // 引用符の中の改行はそのまま。行の区切りは CRLF
    expect(csv).toContain('"1 行目\n2 行目"')
  })
})

describe('数式として解釈させない（CSV インジェクション対策）', () => {
  it.each(['=1+1', '+SUM(A1)', '-1', '@foo', '\tfoo'])('%s は先頭にアポストロフィを付ける', (value) => {
    expect(csvCell(value)).toBe(`"'${value}"`)
  })

  it('普通の文字列には付けない', () => {
    expect(csvCell('現場A')).toBe('"現場A"')
    expect(csvCell(123)).toBe('"123"')
  })

  it('現場名が = で始まっていても安全に出る', () => {
    const csv = lines(toPerformanceCsv([entry({ siteName: '=cmd' })]))
    expect(csv[1]).toContain(`"'=cmd"`)
  })

  it('null と undefined は空文字にする', () => {
    expect(csvCell(null)).toBe('""')
    expect(csvCell(undefined)).toBe('""')
  })
})

describe('共通モジュール', () => {
  it('toCsvFile は BOM と CRLF を付ける', () => {
    expect(toCsvFile(['a', 'b'])).toBe('﻿a\r\nb\r\n')
  })
})
