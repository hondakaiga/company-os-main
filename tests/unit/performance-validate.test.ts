/**
 * 実績の入力検証の検査。
 *
 * 編集できる期間（当日のみ本人 / 未提出の過去日は 3 日以内）は、
 * 画面と DB の両方で同じ規則にしないと「画面では直せたのに保存で弾かれる」が起きる。
 * DB 側は 025_assert_performance.sql が検証しているので、ここは画面側を固定する。
 */

import { describe, expect, it } from 'vitest'

import type { CarrierItemUsage, PerformanceCounts } from '@/modules/performance/domain/performance'
import {
  checkEditableDate,
  openSubmitDates,
  daysBetween,
  toEntriesJson,
  toFieldErrors,
  validateDayInput,
  type DayInput,
  type EntryInput,
  type ValidationContext,
} from '@/modules/performance/domain/validate'

const DOCOMO = 'carrier-docomo'
const KDDI = 'carrier-kddi'
const SITE_DOCOMO = 'site-a-docomo'
const SITE_KDDI = 'site-a-kddi'
const CLIENT = 'client-1'

const docomoUsage: CarrierItemUsage = {
  mnp: true,
  new: true,
  up: true,
  card: false,
  denki: false,
  hikari: false,
  extra1: false,
  extra2: false,
  extra3: false,
  extra4: false,
}

const kddiUsage: CarrierItemUsage = {
  mnp: true,
  new: true,
  up: true,
  card: true,
  denki: true,
  hikari: true,
  extra1: false,
  extra2: false,
  extra3: false,
  extra4: false,
}

const context = (overrides: Partial<ValidationContext> = {}): ValidationContext => ({
  today: '2026-10-05',
  submitWindowDays: 3,
  isAdmin: false,
  isEditing: false,
  siteCarrier: new Map([
    [SITE_DOCOMO, DOCOMO],
    [SITE_KDDI, KDDI],
  ]),
  carrierUsage: new Map([
    [DOCOMO, docomoUsage],
    [KDDI, kddiUsage],
  ]),
  clientRequired: true,
  ...overrides,
})

const counts = (partial: Partial<PerformanceCounts>): PerformanceCounts => ({
  mnp: 0,
  new: 0,
  up: 0,
  card: 0,
  denki: 0,
  hikari: 0,
  extra1: 0,
  extra2: 0,
  extra3: 0,
  extra4: 0,
  ...partial,
})

const entry = (overrides: Partial<EntryInput> = {}): EntryInput => ({
  carrierId: KDDI,
  siteId: SITE_KDDI,
  clientId: CLIENT,
  counts: counts({ mnp: 1 }),
  ...overrides,
})

const input = (overrides: Partial<DayInput> = {}): DayInput => ({
  workDate: '2026-10-05',
  worked: true,
  note: null,
  entries: [entry()],
  ...overrides,
})

describe('日付の差', () => {
  it('同じ日は 0、前日は 1、翌日は -1', () => {
    expect(daysBetween('2026-10-05', '2026-10-05')).toBe(0)
    expect(daysBetween('2026-10-05', '2026-10-04')).toBe(1)
    expect(daysBetween('2026-10-05', '2026-10-06')).toBe(-1)
  })

  it('月をまたいでも正しい', () => {
    expect(daysBetween('2026-10-01', '2026-09-28')).toBe(3)
  })

  it('形式が不正なら null', () => {
    expect(daysBetween('2026/10/05', '2026-10-05')).toBeNull()
  })
})

describe('編集できる期間', () => {
  it('当日の新規登録はできる', () => {
    expect(checkEditableDate('2026-10-05', context())).toBeNull()
  })

  it('未来日はできない', () => {
    expect(checkEditableDate('2026-10-06', context())?.message).toContain('未来の日付')
  })

  describe('新規登録（まだ出していない日を出す）', () => {
    it('3 日前までは本人ができる', () => {
      expect(checkEditableDate('2026-10-02', context())).toBeNull()
    })

    it('4 日前は本人にはできない', () => {
      const error = checkEditableDate('2026-10-01', context())
      expect(error?.message).toContain('管理者のみ登録できます')
    })

    it('管理者なら何日前でもできる', () => {
      expect(checkEditableDate('2026-01-01', context({ isAdmin: true }))).toBeNull()
    })
  })

  describe('編集（登録済みを直す）', () => {
    it('当日なら本人が直せる', () => {
      expect(checkEditableDate('2026-10-05', context({ isEditing: true }))).toBeNull()
    })

    it('前日は本人には直せない（新規登録なら出せる日でも）', () => {
      const error = checkEditableDate('2026-10-04', context({ isEditing: true }))
      expect(error?.message).toContain('修正できるのは当日のみ')
    })

    it('管理者なら過去日も直せる', () => {
      expect(checkEditableDate('2026-09-01', context({ isEditing: true, isAdmin: true }))).toBeNull()
    })
  })
})

describe('稼働なしの入力', () => {
  it('明細が無ければ通る', () => {
    const result = validateDayInput(input({ worked: false, entries: [] }), context())
    expect(result.ok).toBe(true)
  })

  it('明細が付いていたら拒否する', () => {
    const result = validateDayInput(input({ worked: false }), context())
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors.some((e) => e.field === 'worked')).toBe(true)
    }
  })

  it('稼働なしなら備考だけ残して明細は捨てる', () => {
    // 画面で「稼働あり」に入力したあと「稼働なし」に切り替えた場合を想定
    const result = validateDayInput(
      { workDate: '2026-10-05', worked: false, note: '  定休日  ', entries: [] },
      context(),
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.input.entries).toEqual([])
      expect(result.input.note).toBe('定休日')
    }
  })

  it('空白だけの備考は null にする', () => {
    const result = validateDayInput(
      { workDate: '2026-10-05', worked: false, note: '   ', entries: [] },
      context(),
    )
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.input.note).toBeNull()
  })
})

describe('稼働ありの入力', () => {
  it('明細 0 件でも通る（稼働したが成果なしの日）', () => {
    const result = validateDayInput(input({ entries: [] }), context())
    expect(result.ok).toBe(true)
  })

  it('同じ日に複数の明細を持てる', () => {
    const result = validateDayInput(
      input({
        entries: [
          entry({ counts: counts({ mnp: 2, new: 1 }) }),
          entry({ counts: counts({ mnp: 1, card: 1 }) }),
          entry({ carrierId: DOCOMO, siteId: SITE_DOCOMO, counts: counts({ new: 1, up: 1 }) }),
        ],
      }),
      context(),
    )
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.input.entries).toHaveLength(3)
  })

  it('キャリアと現場が一致しないと拒否する', () => {
    // 明細は KDDI だが、現場は docomo の現場
    const result = validateDayInput(
      input({ entries: [entry({ carrierId: KDDI, siteId: SITE_DOCOMO })] }),
      context(),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors[0]?.field).toBe('entries.0.site_id')
      expect(result.errors[0]?.message).toContain('一致していません')
    }
  })

  it('そのキャリアで扱わない項目に件数が入っていたら拒否する', () => {
    // docomo はクレカを扱わない
    const result = validateDayInput(
      input({
        entries: [
          entry({ carrierId: DOCOMO, siteId: SITE_DOCOMO, counts: counts({ card: 1 }) }),
        ],
      }),
      context(),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors.some((e) => e.field === 'entries.0.card')).toBe(true)
    }
  })

  it('扱わない項目が 0 件なら問題ない', () => {
    const result = validateDayInput(
      input({
        entries: [
          entry({ carrierId: DOCOMO, siteId: SITE_DOCOMO, counts: counts({ mnp: 1, card: 0 }) }),
        ],
      }),
      context(),
    )
    expect(result.ok).toBe(true)
  })

  it('件数が負なら拒否する', () => {
    const result = validateDayInput(
      input({ entries: [entry({ counts: counts({ mnp: -1 }) }) ] }),
      context(),
    )
    expect(result.ok).toBe(false)
  })

  it('件数が 1000 以上なら拒否する', () => {
    const result = validateDayInput(
      input({ entries: [entry({ counts: counts({ mnp: 1000 }) }) ] }),
      context(),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors[0]?.message).toContain('0 〜 999')
    }
  })

  it('件数が整数でなければ拒否する', () => {
    const result = validateDayInput(
      input({ entries: [entry({ counts: counts({ mnp: 1.5 }) }) ] }),
      context(),
    )
    expect(result.ok).toBe(false)
  })

  it('キャリア・現場・クライアントが未選択なら、どれが足りないかを示す', () => {
    const result = validateDayInput(
      input({ entries: [entry({ carrierId: '', siteId: '', clientId: '' })] }),
      context(),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      const fields = result.errors.map((e) => e.field)
      expect(fields).toContain('entries.0.carrier_id')
      expect(fields).toContain('entries.0.site_id')
      expect(fields).toContain('entries.0.client_id')
    }
  })

  it('クライアントを記録しない会社では、クライアント無しで通り、入力されていても捨てる', () => {
    const none = validateDayInput(
      input({ entries: [entry({ clientId: '' })] }),
      context({ clientRequired: false }),
    )
    expect(none.ok).toBe(true)

    const given = validateDayInput(
      input({ entries: [entry({ clientId: CLIENT })] }),
      context({ clientRequired: false }),
    )
    expect(given.ok).toBe(true)
    if (given.ok) expect(given.input.entries[0]?.clientId).toBe('')
  })

  it('明細が 50 件を超えたら拒否する', () => {
    const many = Array.from({ length: 51 }, () => entry())
    const result = validateDayInput(input({ entries: many }), context())
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors.some((e) => e.field === 'entries')).toBe(true)
    }
  })

  it('複数行のエラーはどの行かが分かる', () => {
    const result = validateDayInput(
      input({
        entries: [
          entry(),
          entry({ carrierId: KDDI, siteId: SITE_DOCOMO }),
        ],
      }),
      context(),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors[0]?.field).toBe('entries.1.site_id')
      expect(result.errors[0]?.message).toContain('実績 2')
    }
  })
})

describe('エラーの変換', () => {
  it('同じ項目の最初のエラーだけを残す', () => {
    const merged = toFieldErrors([
      { field: 'work_date', message: '最初' },
      { field: 'work_date', message: 'あとの方' },
      { field: 'worked', message: '別の項目' },
    ])
    expect(merged).toEqual({ work_date: '最初', worked: '別の項目' })
  })
})

describe('DB へ渡す形', () => {
  it('明細を jsonb の配列にする（追加の枠を含む全項目を明示的に入れる）', () => {
    const json = toEntriesJson([entry({ counts: counts({ mnp: 2, hikari: 1 }) })])
    expect(json).toEqual([
      {
        carrier_id: KDDI,
        site_id: SITE_KDDI,
        client_id: CLIENT,
        mnp: 2,
        new: 0,
        up: 0,
        card: 0,
        denki: 0,
        hikari: 1,
        extra1: 0,
        extra2: 0,
        extra3: 0,
        extra4: 0,
      },
    ])
  })

  it('クライアントが無い明細は client_id を null で渡す', () => {
    const json = toEntriesJson([entry({ clientId: '' })])
    expect(json[0]?.client_id).toBeNull()
  })

  it('明細が無ければ空配列（稼働なしのとき）', () => {
    expect(toEntriesJson([])).toEqual([])
  })
})

describe('openSubmitDates（まだ出していない、出せる日）', () => {
  it('今日から 3 日前までのうち、登録の無い日を新しい順に返す', () => {
    expect(openSubmitDates('2026-11-01', ['2026-11-01', '2026-10-30'])).toEqual(['2026-10-31', '2026-10-29'])
  })
  it('月や年をまたいでも数える', () => {
    expect(openSubmitDates('2026-01-01', [])).toEqual(['2026-01-01', '2025-12-31', '2025-12-30', '2025-12-29'])
  })
  it('全部出してあれば空', () => {
    expect(openSubmitDates('2026-11-01', ['2026-11-01', '2026-10-31', '2026-10-30', '2026-10-29'])).toEqual([])
  })
  it('日付の形が違えば空（画面で変な日を開かない）', () => {
    expect(openSubmitDates('2026/11/01', [])).toEqual([])
  })
})
