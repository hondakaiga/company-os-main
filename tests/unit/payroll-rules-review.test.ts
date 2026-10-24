import { describe, expect, it } from 'vitest'

import { RULES_REVIEW_BY, RULES_REVIEWED_ON, rulesCoverage, rulesReviewState } from '@/modules/payroll/domain/rates'

describe('法令の値の確認期限', () => {
  it('確かめた日は期限より前', () => {
    expect(RULES_REVIEWED_ON < RULES_REVIEW_BY).toBe(true)
  })

  it('期限の 30 日前から「もうすぐ」、過ぎたら「期限切れ」', () => {
    expect(rulesReviewState('2026-10-25')).toBe('ok')
    expect(rulesReviewState('2027-01-25')).toBe('due_soon')
    expect(rulesReviewState(RULES_REVIEW_BY)).toBe('due_soon')
    expect(rulesReviewState('2027-02-21')).toBe('overdue')
  })

  it('登録している範囲を画面用に返す', () => {
    const coverage = rulesCoverage()
    expect(coverage.map((row) => row.label)).toContain('所得税（源泉徴収税額表）')
    expect(coverage.find((row) => row.label.startsWith('健康保険'))?.until).toBe('2027年2月分まで')
  })
})
