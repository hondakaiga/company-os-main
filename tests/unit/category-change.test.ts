import { describe, expect, it } from 'vitest'

import {
  canChangeCategory,
  categoryChangeBlock,
  describeCategoryChangeBlock,
  type CategoryChangeBlock,
  type CategoryChangeInput,
} from '@/modules/approvals/domain/category-change'

const base: CategoryChangeInput = {
  canApprove: true,
  status: 'submitted',
  isTransport: false,
  isSelf: false,
  allowSelfApproval: false,
}

describe('categoryChangeBlock: 承認する人が勘定科目を直せるか', () => {
  it('承認できる人は、他の人の承認待ちの経費を直せる', () => {
    expect(categoryChangeBlock(base)).toBeNull()
    expect(canChangeCategory(base)).toBe(true)
  })

  it('承認できない人は直せない', () => {
    expect(categoryChangeBlock({ ...base, canApprove: false })).toBe('no_permission')
  })

  it('承認待ち以外は直せない（下書き・差戻しは本人、承認済み・精算済みは帳簿に載った後）', () => {
    for (const status of ['draft', 'returned', 'approved', 'settled', 'rejected'] as const) {
      expect(categoryChangeBlock({ ...base, status })).toBe('not_pending')
    }
  })

  it('交通費は直せない（会社設定の分類に揃える）', () => {
    expect(categoryChangeBlock({ ...base, isTransport: true })).toBe('transport')
  })

  it('自分の経費は、自己承認を許す会社だけ直せる', () => {
    expect(categoryChangeBlock({ ...base, isSelf: true })).toBe('self')
    expect(categoryChangeBlock({ ...base, isSelf: true, allowSelfApproval: true })).toBeNull()
  })
})

describe('describeCategoryChangeBlock', () => {
  it('すべての理由に説明がある', () => {
    const blocks: CategoryChangeBlock[] = ['no_permission', 'not_pending', 'transport', 'self']
    for (const block of blocks) {
      expect(describeCategoryChangeBlock(block).length).toBeGreaterThan(10)
    }
  })
})
