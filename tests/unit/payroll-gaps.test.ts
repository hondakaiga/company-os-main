import { describe, expect, it } from 'vitest'

import { EMPTY_PAYROLL_PROFILE } from '@/modules/payroll/domain/calculate'
import { profileGaps } from '@/modules/payroll/domain/gaps'

describe('足りない設定', () => {
  const none = { hasPayee: false, transferEnabled: false }

  it('雇用形態が無ければそれだけ', () => {
    expect(profileGaps(null, none)).toEqual([{ label: '雇用か業務委託か', level: 'needed' }])
  })

  it('雇用: 生年月日・標準報酬月額（社会保険に入る人）と、書類の欄', () => {
    const gaps = profileGaps({ ...EMPTY_PAYROLL_PROFILE, employmentType: 'employee', socialInsurance: true, residentTaxMonthly: 10000 }, none)
    expect(gaps.map((gap) => `${gap.level}:${gap.label}`)).toEqual([
      'needed:生年月日',
      'needed:標準報酬月額',
      'document:住民税の納付先',
      'document:フリガナ',
      'document:住所',
      'document:入社日',
    ])
  })

  it('振込データを使う会社では、振込先が無ければ知らせる。業務委託は住所だけ', () => {
    expect(profileGaps({ ...EMPTY_PAYROLL_PROFILE, employmentType: 'contractor' }, { hasPayee: false, transferEnabled: true })).toEqual([
      { label: '振込先', level: 'needed' },
      { label: '住所', level: 'document' },
    ])
    expect(
      profileGaps({ ...EMPTY_PAYROLL_PROFILE, employmentType: 'contractor', address: '東京都' }, { hasPayee: true, transferEnabled: true }),
    ).toEqual([])
  })
})
