import { describe, expect, it } from 'vitest'

import { buildBillTo } from '@/modules/invoices/domain/bill-to'

describe('buildBillTo: 敬称は一番下の宛名に付く（要件 6-5）', () => {
  it('部署あり + 担当者あり → 担当者名に敬称', () => {
    const result = buildBillTo({
      companyName: '株式会社サンプル',
      department: '経理部',
      contactName: '山田太郎',
    })

    expect(result.lines).toEqual(['株式会社サンプル', '経理部', '山田太郎 様'])
    expect(result.honorificLineIndex).toBe(2)
  })

  it('部署あり + 担当者なし → 部署に敬称', () => {
    const result = buildBillTo({ companyName: '株式会社サンプル', department: '経理部' })

    expect(result.lines).toEqual(['株式会社サンプル', '経理部 御中'])
    expect(result.honorificLineIndex).toBe(1)
  })

  it('部署なし + 担当者なし → 会社名に敬称', () => {
    const result = buildBillTo({ companyName: '株式会社サンプル' })

    expect(result.lines).toEqual(['株式会社サンプル 御中'])
    expect(result.honorificLineIndex).toBe(0)
  })

  it('部署なし + 担当者あり → 担当者名に敬称', () => {
    const result = buildBillTo({ companyName: '株式会社サンプル', contactName: '山田太郎' })

    expect(result.lines).toEqual(['株式会社サンプル', '山田太郎 様'])
  })

  it('空文字・空白のみの部署や担当者は「なし」として扱う', () => {
    expect(buildBillTo({ companyName: 'A社', department: '   ', contactName: '' }).lines).toEqual(['A社 御中'])
    expect(buildBillTo({ companyName: 'A社', department: null, contactName: null }).lines).toEqual(['A社 御中'])
  })

  it('敬称は会社設定で差し替えられる（ハードコードしない）', () => {
    const result = buildBillTo({
      companyName: 'A社',
      contactName: '山田',
      personHonorific: 'さん',
      organizationHonorific: '殿',
    })

    expect(result.lines).toEqual(['A社', '山田 さん'])
    expect(buildBillTo({ companyName: 'A社', organizationHonorific: '殿' }).lines).toEqual(['A社 殿'])
  })

  it('会社名が空の場合は失敗する', () => {
    expect(() => buildBillTo({ companyName: '   ' })).toThrow(RangeError)
  })
})
