import { describe, expect, it } from 'vitest'

import { leaveDateBlock, leaveDeadlineOf, leaveReasonMessage } from '@/modules/performance/domain/leave'

describe('希望休の締め切り（2026-11-16。049）', () => {
  it('その月の希望休は前月の N 日まで', () => {
    expect(leaveDeadlineOf('2026-12-05', 20)).toBe('2026-11-20')
    expect(leaveDeadlineOf('2027-01-31', 20)).toBe('2026-12-20')
    expect(leaveDeadlineOf('2026-12-05', 1)).toBe('2026-11-01')
  })

  it('締め切りの設定が無い・範囲外なら締め切りなし', () => {
    expect(leaveDeadlineOf('2026-12-05', null)).toBeNull()
    expect(leaveDeadlineOf('2026-12-05', 0)).toBeNull()
    expect(leaveDeadlineOf('2026-12-05', 29)).toBeNull()
  })
})

describe('申請できる日', () => {
  const today = '2026-11-16'

  it('今日より前は出せない。今日は出せる', () => {
    expect(leaveDateBlock('2026-11-15', today, null)).toBe('past')
    expect(leaveDateBlock('2026-11-16', today, null)).toBeNull()
  })

  it('締め切りを過ぎた月は出せない', () => {
    // 12 月分の締め切りは 11 月 20 日 → 16 日なら出せる
    expect(leaveDateBlock('2026-12-10', today, 20)).toBeNull()
    // 11 月分の締め切りは 10 月 20 日 → もう出せない
    expect(leaveDateBlock('2026-11-25', today, 20)).toBe('past_deadline')
    // 締め切り当日は出せる、翌日は出せない
    expect(leaveDateBlock('2026-12-10', '2026-11-20', 20)).toBeNull()
    expect(leaveDateBlock('2026-12-10', '2026-11-21', 20)).toBe('past_deadline')
  })

  it('1 年より先は出せない', () => {
    expect(leaveDateBlock('2027-11-17', today, null)).toBeNull()
    expect(leaveDateBlock('2027-11-18', today, null)).toBe('too_far')
  })
})

describe('DB の理由の文', () => {
  it('締め切りの文に日付が入る', () => {
    expect(leaveReasonMessage('past_deadline', { date: '2026-11-25', deadline: '2026-10-20' })).toContain('2026-10-20')
    expect(leaveReasonMessage('note_required')).toContain('理由')
  })
})

describe('日付の書き方', () => {
  it('月/日（曜）', async () => {
    const { formatLeaveDate } = await import('@/modules/performance/domain/leave')
    expect(formatLeaveDate('2026-12-05')).toBe('12/5（土）')
    expect(formatLeaveDate('2026-11-16')).toBe('11/16（月）')
  })
})
