import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  KYOKAI_HEALTH_RATES,
  RULES_REVIEW_BY,
  rulesCoverage,
  rulesReviewState,
  EMPLOYMENT_RATES,
} from '@/modules/payroll/domain/rates'
import * as rates from '@/modules/payroll/domain/rates'
import {
  RULES_TABLE_NAMES,
  appliedRulesPackVersion,
  applyRulesPack,
  hideInfinity,
  parseRulesPack,
  resetRulesPackForTests,
} from '@/modules/payroll/domain/rules-pack'

/** いま組み込んでいる表を、そのまま法令値ファイルの形にしたもの（JSON を通して、公開されたファイルと同じ状態にする） */
function bundledPack(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const tables = Object.fromEntries(
    RULES_TABLE_NAMES.map((name) => [name, hideInfinity((rates as unknown as Record<string, unknown>)[name])]),
  )
  return JSON.parse(
    JSON.stringify({
      schema: 1,
      packVersion: 'test.1',
      publishedAt: '2026-12-09',
      reviewedOn: '2026-10-26',
      reviewBy: '2027-02-20',
      tables,
      ...overrides,
    }),
  ) as Record<string, unknown>
}

function nextYearHealthPack(reviewBy = '2028-02-20', reviewedOn = '2027-02-25'): Record<string, unknown> {
  const row = JSON.parse(JSON.stringify(KYOKAI_HEALTH_RATES[0])) as Record<string, unknown>
  row['from'] = { year: 2027, month: 3 }
  row['to'] = { year: 2028, month: 2 }
  return {
    schema: 1,
    packVersion: 'test.2',
    publishedAt: '2027-02-25',
    reviewedOn,
    reviewBy,
    tables: { KYOKAI_HEALTH_RATES: [row] },
  }
}

afterEach(() => resetRulesPackForTests())

describe('法令値ファイル: 検査', () => {
  it('いま組み込んでいる全部の表が、そのまま検査を通る（検査の形が実データと合っている）', () => {
    const result = parseRulesPack(bundledPack())
    expect(result.ok).toBe(true)
  })

  it('公開用のファイル（rules/payroll-rules-pack.json）は検査を通る', () => {
    const raw: unknown = JSON.parse(readFileSync(join(process.cwd(), 'rules', 'payroll-rules-pack.json'), 'utf-8'))
    const result = parseRulesPack(raw)
    expect(result.ok).toBe(true)
  })

  it('範囲の外の料率・都道府県の欠け・余計な項目は、ファイル全体を使わない', () => {
    const tooSmall = nextYearHealthPack() as { tables: { KYOKAI_HEALTH_RATES: Array<{ rates: Record<string, number> }> } }
    tooSmall.tables.KYOKAI_HEALTH_RATES[0]!.rates['tokyo'] = 1
    expect(parseRulesPack(tooSmall).ok).toBe(false)

    const missing = nextYearHealthPack() as { tables: { KYOKAI_HEALTH_RATES: Array<{ rates: Record<string, number> }> } }
    delete missing.tables.KYOKAI_HEALTH_RATES[0]!.rates['tokyo']
    expect(parseRulesPack(missing).ok).toBe(false)

    expect(parseRulesPack({ ...nextYearHealthPack(), extra: 1 }).ok).toBe(false)
    expect(parseRulesPack(null).ok).toBe(false)
  })

  it('期間が逆・24 か月超・確認日が期限より後ろは通さない', () => {
    const reversed = nextYearHealthPack() as { tables: { KYOKAI_HEALTH_RATES: Array<Record<string, unknown>> } }
    reversed.tables.KYOKAI_HEALTH_RATES[0]!['to'] = { year: 2026, month: 1 }
    expect(parseRulesPack(reversed).ok).toBe(false)

    const long = nextYearHealthPack() as { tables: { KYOKAI_HEALTH_RATES: Array<Record<string, unknown>> } }
    long.tables.KYOKAI_HEALTH_RATES[0]!['to'] = { year: 2030, month: 2 }
    expect(parseRulesPack(long).ok).toBe(false)

    expect(parseRulesPack({ ...nextYearHealthPack(), reviewedOn: '2029-01-01' }).ok).toBe(false)
  })
})

describe('法令値ファイル: 表への追加', () => {
  it('新しい期間の行は足され、登録の範囲と確認期限が進む', () => {
    const parsed = parseRulesPack(nextYearHealthPack())
    if (!parsed.ok) throw new Error(parsed.message)
    const before = KYOKAI_HEALTH_RATES.length

    expect(applyRulesPack(parsed.pack)).toEqual({ added: 1, replaced: 0 })
    expect(KYOKAI_HEALTH_RATES.length).toBe(before + 1)
    expect(rulesCoverage().find((row) => row.label.startsWith('健康保険'))?.until).toBe('2028年2月分まで')
    expect(rates.RULES_REVIEW_BY).toBe('2028-02-20')
    expect(appliedRulesPackVersion()).toBe('test.2')
  })

  it('同じ期間の行は置き換える（年の途中の訂正を届けられる）。何度流しても同じ結果', () => {
    const corrected = nextYearHealthPack() as { tables: { KYOKAI_HEALTH_RATES: Array<Record<string, unknown>> } }
    corrected.tables.KYOKAI_HEALTH_RATES[0]!['from'] = { year: 2026, month: 3 }
    corrected.tables.KYOKAI_HEALTH_RATES[0]!['to'] = { year: 2027, month: 2 }
    const parsed = parseRulesPack(corrected)
    if (!parsed.ok) throw new Error(parsed.message)
    const before = KYOKAI_HEALTH_RATES.length

    expect(applyRulesPack(parsed.pack)).toEqual({ added: 0, replaced: 1 })
    expect(applyRulesPack(parsed.pack)).toEqual({ added: 0, replaced: 1 })
    expect(KYOKAI_HEALTH_RATES.length).toBe(before)
  })

  it('確認期限は進める向きにしか変えない（過去に戻して警告を消すことはできない）', () => {
    const parsed = parseRulesPack(nextYearHealthPack('2026-11-01', '2026-10-26'))
    if (!parsed.ok) throw new Error(parsed.message)
    const before = RULES_REVIEW_BY

    applyRulesPack(parsed.pack)
    expect(rates.RULES_REVIEW_BY).toBe(before)
  })

  it('いまの表をそのまま取り込んでも、表は変わらない', () => {
    const parsed = parseRulesPack(bundledPack())
    if (!parsed.ok) throw new Error(parsed.message)
    const snapshot = JSON.stringify(hideInfinity({ health: KYOKAI_HEALTH_RATES, employment: EMPLOYMENT_RATES }))

    applyRulesPack(parsed.pack)
    expect(JSON.stringify(hideInfinity({ health: KYOKAI_HEALTH_RATES, employment: EMPLOYMENT_RATES }))).toBe(snapshot)
  })

  it('取り込んだ後に期間が伸びると、期限切れの状態でなくなる', () => {
    expect(rulesReviewState('2027-03-01')).toBe('overdue')
    const parsed = parseRulesPack(nextYearHealthPack())
    if (!parsed.ok) throw new Error(parsed.message)

    applyRulesPack(parsed.pack)
    expect(rulesReviewState('2027-03-01')).toBe('ok')
  })
})
