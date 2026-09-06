import { describe, expect, it } from 'vitest'

import {
  buildInvoiceFilePath,
  resolveCategoryFolder,
  sanitiseSegment,
  UNCLASSIFIED_FOLDER,
  type FileCategoryMap,
} from '@/modules/files/domain/file-naming'

const categoryMap: FileCategoryMap = {
  売上: '01_発行_売上',
  アライアンス: '02_発行_アライアンス',
  業務提携: '03_発行_業務提携',
}

describe('resolveCategoryFolder: 区分は取引先マスタから自動決定する', () => {
  it('マッピングどおりのフォルダを返す', () => {
    expect(resolveCategoryFolder('売上', categoryMap)).toBe('01_発行_売上')
    expect(resolveCategoryFolder('アライアンス', categoryMap)).toBe('02_発行_アライアンス')
  })

  it('区分は 3 つ以上に増やせる', () => {
    expect(resolveCategoryFolder('業務提携', categoryMap)).toBe('03_発行_業務提携')
  })

  it('未設定・未知の区分は未分類フォルダへ', () => {
    expect(resolveCategoryFolder(null, categoryMap)).toBe(UNCLASSIFIED_FOLDER)
    expect(resolveCategoryFolder('存在しない区分', categoryMap)).toBe(UNCLASSIFIED_FOLDER)
    expect(resolveCategoryFolder('売上', {})).toBe(UNCLASSIFIED_FOLDER)
  })
})

describe('sanitiseSegment', () => {
  it('ファイル名に使えない文字を除去する', () => {
    expect(sanitiseSegment('A/B\\C:D*E?F"G<H>I|J')).toBe('ABCDEFGHIJ')
  })

  it('末尾のピリオドと空白を落とす', () => {
    expect(sanitiseSegment('  資料.  ')).toBe('資料')
  })

  it('連続する空白を 1 個にまとめる', () => {
    expect(sanitiseSegment('8月分   業務委託')).toBe('8月分 業務委託')
  })

  it('長すぎる場合は切り詰める', () => {
    expect(sanitiseSegment('あ'.repeat(200), 10)).toHaveLength(10)
  })

  it('全部除去された場合でも空文字を返さない', () => {
    expect(sanitiseSegment('///')).toBe('_')
  })
})

describe('buildInvoiceFilePath', () => {
  const base = {
    partnerCategory: '売上',
    partnerName: '株式会社サンプル',
    issueDate: '2026-08-27',
    subject: '8月分業務委託',
    categoryMap,
  }

  it('要件 6-7 の形式でパスを組み立てる', () => {
    const result = buildInvoiceFilePath(base)

    expect(result.folders).toEqual(['01_発行_売上', '株式会社サンプル'])
    expect(result.fileName).toBe('20260827_8月分業務委託.pdf')
    expect(result.fullPath).toBe('01_発行_売上/株式会社サンプル/20260827_8月分業務委託.pdf')
  })

  it('同名衝突時は請求書番号を付与して回避する', () => {
    const result = buildInvoiceFilePath({ ...base, disambiguator: 'Vertex-2026-0001' })
    expect(result.fileName).toBe('20260827_8月分業務委託_Vertex-2026-0001.pdf')
  })

  it('取引先名と件名の危険な文字を除去する', () => {
    const result = buildInvoiceFilePath({
      ...base,
      partnerName: 'A/B株式会社',
      subject: '8月分:業務委託',
    })

    expect(result.folders[1]).toBe('AB株式会社')
    expect(result.fileName).toBe('20260827_8月分業務委託.pdf')
  })

  it('件名が長い場合でも 1 セグメントの上限に収める', () => {
    const result = buildInvoiceFilePath({ ...base, subject: 'あ'.repeat(300) })
    expect(result.fileName.length).toBeLessThanOrEqual(80 + '.pdf'.length)
  })

  it('請求日の形式が違う場合は失敗する', () => {
    expect(() => buildInvoiceFilePath({ ...base, issueDate: '2026/08/27' })).toThrow(RangeError)
  })
})
