import { describe, expect, it } from 'vitest'

import { numberOrDraft, previewNumber } from '@/modules/shared/domain/document-number'

describe('番号の見せ方（034: 番号は送るときに付く）', () => {
  it('番号があればそのまま、無ければ作りかけと出す', () => {
    expect(numberOrDraft('INV-2026-0001')).toBe('INV-2026-0001')
    expect(numberOrDraft(null)).toBe('番号なし（作りかけ）')
  })

  it('PDF の下見では、いつ番号が付くかを書く', () => {
    expect(previewNumber('PAY-2026-0003', 'payslip')).toBe('PAY-2026-0003')
    expect(previewNumber(null, 'invoice')).toContain('承認して送るとき')
    expect(previewNumber(null, 'payslip')).toContain('送るとき')
  })
})
