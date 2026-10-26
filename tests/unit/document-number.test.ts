import { describe, expect, it } from 'vitest'

import { invoiceLabel } from '@/modules/shared/domain/document-number'

describe('請求書の呼び名（039。番号の代わり）', () => {
  it('請求概要と宛先で呼ぶ', () => {
    expect(invoiceLabel({ subject: '8月分 業務委託', partnerName: '株式会社サンプル' })).toBe(
      '「8月分 業務委託」（株式会社サンプル 宛）',
    )
  })

  it('宛先が無ければ請求概要だけ', () => {
    expect(invoiceLabel({ subject: '8月分 業務委託' })).toBe('「8月分 業務委託」')
    expect(invoiceLabel({ subject: '8月分 業務委託', partnerName: null })).toBe('「8月分 業務委託」')
  })

  it('請求概要が空でも何の請求書か分かる言葉を出す', () => {
    expect(invoiceLabel({ subject: '  ' })).toBe('「（請求概要なし）」')
  })
})
