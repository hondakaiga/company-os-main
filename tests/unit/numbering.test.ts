import { describe, expect, it } from 'vitest'

import { formatInvoiceNumber, isValidPrefix, parseInvoiceNumber } from '@/modules/invoices/domain/numbering'

describe('formatInvoiceNumber', () => {
  it('要件 6-3 の例と一致する', () => {
    expect(formatInvoiceNumber({ prefix: 'Vertex', year: 2026, sequence: 1 })).toBe('Vertex-2026-0001')
  })

  it('連番を 4 桁でゼロ埋めする', () => {
    expect(formatInvoiceNumber({ prefix: 'INV', year: 2026, sequence: 42 })).toBe('INV-2026-0042')
    expect(formatInvoiceNumber({ prefix: 'INV', year: 2026, sequence: 9999 })).toBe('INV-2026-9999')
  })

  it('接頭辞は会社ごとに変えられる（ハードコードしない）', () => {
    expect(formatInvoiceNumber({ prefix: 'ACME', year: 2027, sequence: 7 })).toBe('ACME-2027-0007')
  })

  it('年間 9999 通を超えたら黙って桁を増やさず失敗する', () => {
    expect(() => formatInvoiceNumber({ prefix: 'INV', year: 2026, sequence: 10_000 })).toThrow(RangeError)
  })

  it('不正な接頭辞・年・連番を拒否する', () => {
    expect(() => formatInvoiceNumber({ prefix: '', year: 2026, sequence: 1 })).toThrow(RangeError)
    expect(() => formatInvoiceNumber({ prefix: 'A/B', year: 2026, sequence: 1 })).toThrow(RangeError)
    expect(() => formatInvoiceNumber({ prefix: 'INV', year: 26, sequence: 1 })).toThrow(RangeError)
    expect(() => formatInvoiceNumber({ prefix: 'INV', year: 2026, sequence: 0 })).toThrow(RangeError)
  })
})

describe('isValidPrefix', () => {
  it('英数字とハイフン・アンダースコアを許可する', () => {
    expect(isValidPrefix('Vertex')).toBe(true)
    expect(isValidPrefix('ACME_JP')).toBe(true)
    expect(isValidPrefix('A-1')).toBe(true)
  })

  it('ファイル名を壊す文字を拒否する', () => {
    expect(isValidPrefix('A/B')).toBe(false)
    expect(isValidPrefix('A B')).toBe(false)
    expect(isValidPrefix('株式会社')).toBe(false)
    expect(isValidPrefix('-A')).toBe(false)
  })
})

describe('parseInvoiceNumber', () => {
  it('組み立てた番号を分解できる', () => {
    expect(parseInvoiceNumber('Vertex-2026-0001')).toEqual({ prefix: 'Vertex', year: 2026, sequence: 1 })
  })

  it('形式が違う場合は null', () => {
    expect(parseInvoiceNumber('Vertex-2026')).toBeNull()
    expect(parseInvoiceNumber('2026-0001')).toBeNull()
    expect(parseInvoiceNumber('')).toBeNull()
  })
})
