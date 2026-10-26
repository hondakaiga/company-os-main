import { describe, expect, it } from 'vitest'

import { buildZenginFile, normalizePayee, normalizeSource, readPayee, toZenginText } from '@/modules/payroll/domain/zengin'

const payee = {
  bankCode: '0001',
  bankName: 'ミズホ',
  branchCode: '001',
  branchName: 'トウキョウエイギョウブ',
  accountType: 'ordinary' as const,
  accountNumber: '1234567',
  holderKana: 'さとう　はなこ',
}

describe('全銀形式の文字', () => {
  it('ひらがな・全角カナ・小さいカナ・全角英数を半角に。漢字は使えない', () => {
    expect(toZenginText('さとう　はなこ')).toEqual({ ok: true, value: 'ｻﾄｳ ﾊﾅｺ' })
    expect(toZenginText('ガッコウ')).toEqual({ ok: true, value: 'ｶﾞﾂｺｳ' })
    expect(toZenginText('ｶ)ｻﾝﾌﾟﾙ')).toEqual({ ok: true, value: 'ｶ)ｻﾝﾌﾟﾙ' })
    expect(toZenginText('ＡＢＣ商事')).toEqual({ ok: false, invalid: '商事' })
    expect(toZenginText('abc')).toEqual({ ok: true, value: 'ABC' })
  })

  it('口座を整える。桁や文字が合わなければ欄ごとに知らせる', () => {
    const ok = normalizePayee({ ...payee, accountNumber: '１２３' })
    expect(ok.ok && ok.value.accountNumber).toBe('0000123')
    expect(ok.ok && ok.value.holderKana).toBe('ｻﾄｳ ﾊﾅｺ')
    const ng = normalizePayee({ ...payee, bankCode: '1', holderKana: '佐藤' })
    expect(ng.ok ? [] : ng.issues.map((issue) => issue.field)).toEqual(['bankCode', 'holderKana'])
    expect(readPayee({ broken: true })).toBeNull()
  })
})

describe('振込データ', () => {
  const source = normalizeSource({
    requesterCode: '1234567890',
    requesterName: 'カ）サンプル',
    bankCode: '0005',
    bankName: 'ミツビシユーエフジエイ',
    branchCode: '123',
    branchName: 'ホンテン',
    accountType: 'ordinary',
    accountNumber: '7654321',
    transferType: 'salary',
  })

  it('1 行 120 バイト。ヘッダー・データ・トレーラー・エンドの順で、合計が合う', () => {
    if (!source.ok) throw new Error('source')
    const p = normalizePayee(payee)
    if (!p.ok) throw new Error('payee')
    const file = buildZenginFile({ source: source.value, date: '2026-11-25', records: [{ payee: p.value, amount: 250000 }, { payee: p.value, amount: 1 }] })
    expect(file.lines).toHaveLength(5)
    expect(file.bytes.length).toBe(5 * 122)
    expect(file.lines[0]!.slice(0, 4)).toBe('1110')
    expect(file.lines[0]!.slice(4, 14)).toBe('1234567890')
    expect(file.lines[0]!.slice(54, 58)).toBe('1125')
    expect(file.lines[1]!.slice(0, 1)).toBe('2')
    expect(file.lines[1]!.slice(80, 90)).toBe('0000250000')
    expect(file.lines[3]).toMatch(/^8000002000000250001 /)
    expect(file.lines[4]).toBe('9' + ' '.repeat(119))
    // 半角カナは 1 バイト（0xA1〜0xDF）
    expect([...file.bytes].every((byte) => byte < 0x80 || (byte >= 0xa1 && byte <= 0xdf))).toBe(true)
  })

  it('総合振込は種別 21 で、データの行に振込指定区分 7 が入る', () => {
    if (!source.ok) throw new Error('source')
    const p = normalizePayee(payee)
    if (!p.ok) throw new Error('payee')
    const file = buildZenginFile({ source: { ...source.value, transferType: 'general' }, date: '2026-11-25', records: [{ payee: p.value, amount: 100 }] })
    expect(file.lines[0]!.slice(1, 3)).toBe('21')
    expect(file.lines[1]![111]).toBe('7')
  })

  it('委託者コードは 10 桁', () => {
    const ng = normalizeSource({ ...{ requesterCode: '123', requesterName: 'ｱ', bankCode: '0001', bankName: 'ｱ', branchCode: '001', branchName: 'ｱ', accountType: 'ordinary', accountNumber: '1', transferType: 'general' } })
    expect(ng.ok ? [] : ng.issues.map((issue) => issue.field)).toEqual(['requesterCode'])
  })
})
