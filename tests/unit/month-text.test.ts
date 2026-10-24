import { describe, expect, it } from 'vitest'

import { shiftMonthsInText } from '@/modules/shared/domain/month-text'

describe('前回の件名の月を進める', () => {
  it('「9月分」は「10月分」になる', () => {
    expect(shiftMonthsInText('9月分 業務委託')).toBe('10月分 業務委託')
    expect(shiftMonthsInText('業務委託費（2026年9月分）')).toBe('業務委託費（2026年10月分）')
  })

  it('12 月から 1 月に回ると、年も進む', () => {
    expect(shiftMonthsInText('2026年12月分 業務委託')).toBe('2027年1月分 業務委託')
  })

  it('全角の数字も進める', () => {
    expect(shiftMonthsInText('９月分')).toBe('10月分')
  })

  it('日付（9月30日）や期間（3か月・3ヶ月）、月の無い文は変えない', () => {
    expect(shiftMonthsInText('9月30日納品分')).toBe('9月30日納品分')
    expect(shiftMonthsInText('保守 3か月')).toBe('保守 3か月')
    expect(shiftMonthsInText('保守 3ヶ月')).toBe('保守 3ヶ月')
    expect(shiftMonthsInText('業務委託費')).toBe('業務委託費')
  })

  it('13月のような月でないものは変えない', () => {
    expect(shiftMonthsInText('13月')).toBe('13月')
  })
})
