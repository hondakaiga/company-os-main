/**
 * Supabase Storage の保存キーの検査。
 *
 * 日本語のフォルダ名・ファイル名をそのまま渡すと Supabase Storage は
 * "Invalid key" で保存を拒否する（実際に請求書の送信がここで失敗した）。
 * 受け付けられる文字だけに直しつつ、別の名前が同じキーにならないことを確かめる。
 */

import { describe, expect, it } from 'vitest'

import { buildStoragePath, toStorageSegment } from '@/modules/files/supabase-storage'

/** Supabase Storage がキーに許す文字（スラッシュは区切りとして別扱い）。 */
const ALLOWED = /^[A-Za-z0-9._\-/]*$/

const ORG = '037b7e63-8cc2-499f-a6ce-9ba909a47be2'

describe('Supabase Storage の保存キー', () => {
  it('英数字だけの名前はそのまま使う', () => {
    expect(toStorageSegment('20260925_invoice.pdf')).toBe('20260925_invoice.pdf')
    expect(toStorageSegment('99_unclassified')).toBe('99_unclassified')
  })

  it('日本語を含む名前でも許された文字だけになる', () => {
    const segment = toStorageSegment('テスト取引先（動作確認用）')
    expect(segment).toMatch(ALLOWED)
    expect(segment).not.toMatch(/[^\x20-\x7e]/)
  })

  it('拡張子は残す', () => {
    expect(toStorageSegment('20260925_動作確認テスト.pdf')).toMatch(/\.pdf$/)
  })

  it('違う名前は違うキーになる', () => {
    expect(toStorageSegment('株式会社アルファ')).not.toBe(toStorageSegment('株式会社ベータ'))
  })

  it('同じ名前は同じキーになる（同名衝突の検出を壊さない）', () => {
    expect(toStorageSegment('株式会社アルファ')).toBe(toStorageSegment('株式会社アルファ'))
  })

  it('実際に失敗したパスが、許された文字だけに直る', () => {
    const path = buildStoragePath({
      organizationId: ORG,
      folders: ['invoices', '99_未分類', 'テスト取引先（動作確認用）'],
      fileName: '20260925_動作確認テスト（8月分改善コンサル費）_INV-2026-0001.pdf',
      mimeType: 'application/pdf',
      body: Buffer.from(''),
    })

    expect(path).toMatch(ALLOWED)
    // 組織による分離は先頭セグメントで判定するため、ここは変えない
    expect(path.startsWith(`${ORG}/invoices/`)).toBe(true)
    expect(path).toMatch(/\.pdf$/)
  })
})
