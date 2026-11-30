import { describe, expect, it } from 'vitest'

import {
  buildShiftPlan,
  collectSymbols,
  dayOfHeader,
  daysInLine,
  detectLayout,
  guessMark,
  layoutFor,
  matchMember,
  normalizeName,
  parseClipboardTable,
  shiftRows,
  type ShiftMember,
} from '@/modules/performance/domain/shift-import'

const members: ShiftMember[] = [
  { id: 'm1', displayName: '大道 太郎', displayNameKana: 'おおみち たろう', employeeCode: 'V001' },
  { id: 'm2', displayName: '安原 拓夢', displayNameKana: 'ヤスハラ タクム', employeeCode: null },
  { id: 'm3', displayName: '小林 美保', displayNameKana: null, employeeCode: null },
  { id: 'm4', displayName: '小林 奨平', displayNameKana: null, employeeCode: null },
]

/** 12 月の表（人が縦、日付が横）を作る。2026-12-01 は火曜。 */
function decemberRows(): string {
  const header = ['名前', ...Array.from({ length: 31 }, (_, i) => `${i + 1}`)]
  const weekdays = ['', ...Array.from({ length: 31 }, (_, i) => '火水木金土日月'[i % 7]!)]
  const omichi = ['大道', ...Array.from({ length: 31 }, (_, i) => (i % 7 < 5 ? '○' : '休'))]
  const yasu = ['安原さん', ...Array.from({ length: 31 }, (_, i) => (i < 3 ? '9-18' : ''))]
  const total = ['出勤人数', ...Array.from({ length: 31 }, () => '2')]
  return [['2026年12月 シフト表'], header, weekdays, omichi, yasu, total].map((line) => line.join('\t')).join('\n')
}

describe('parseClipboardTable', () => {
  it('タブ区切りを読み、末尾の空の行・列を落として長さをそろえる', () => {
    expect(parseClipboardTable('a\tb\t\nc\n\n')).toEqual([
      ['a', 'b'],
      ['c', ''],
    ])
  })

  it('改行やタブを含むセル（"…" で囲まれる）と "" をそのまま読む', () => {
    expect(parseClipboardTable('"早\n番"\t"a""b"\tx\r\ny\tz\tw')).toEqual([
      ['早\n番', 'a"b', 'x'],
      ['y', 'z', 'w'],
    ])
  })

  it('タブが無ければカンマ区切りとして読む', () => {
    expect(parseClipboardTable('名前,1,2\n大道,○,休')).toEqual([
      ['名前', '1', '2'],
      ['大道', '○', '休'],
    ])
  })
})

describe('dayOfHeader', () => {
  it.each([
    ['1', 1],
    ['01', 1],
    ['１日', 1],
    ['3(水)', 3],
    ['3（水）', 3],
    ['12/3', 3],
    ['12月3日', 3],
    ['12/3(水)', 3],
    ['2026/12/3', 3],
    ['2026-12-03', 3],
    ['2026年12月3日', 3],
    ['31', 31],
  ])('%s は 12 月 %i 日', (cell, day) => {
    expect(dayOfHeader(cell, 2026, 12)).toBe(day)
  })

  it.each(['', '名前', '11/30', '2026/11/3', '2027/12/3', '32', '0', '9-18', '合計'])('%s は読まない', (cell) => {
    expect(dayOfHeader(cell, 2026, 12)).toBeNull()
  })

  it('2 月 30 日は無い', () => {
    expect(dayOfHeader('30', 2027, 2)).toBeNull()
  })

  it('前月の 26〜30 から始まる見出しは、1 日より前を捨てる。翌月の 1・2 は重ねない', () => {
    const line = ['名前', '26', '27', '28', '29', '30', ...Array.from({ length: 31 }, (_, i) => `${i + 1}`), '1', '2']
    const days = daysInLine(line, 2026, 12)
    expect(days[0]).toEqual({ index: 6, day: 1 })
    expect(days).toHaveLength(31)
    expect(days[30]).toEqual({ index: 36, day: 31 })
  })
})

describe('名前の照合', () => {
  it('空白・敬称・カナの違いをそろえる', () => {
    expect(normalizeName(' 安原　さん ')).toBe('安原')
    expect(normalizeName('ヤスハラ')).toBe('やすはら')
  })

  it('表示名・よみがな・社員番号で当てる', () => {
    expect(matchMember('大道太郎', members)).toBe('m1')
    expect(matchMember('やすはら たくむ', members)).toBe('m2')
    expect(matchMember('V001', members)).toBe('m1')
  })

  it('苗字だけでも、当てはまる人が 1 人なら当てる。2 人いれば当てない', () => {
    expect(matchMember('大道', members)).toBe('m1')
    expect(matchMember('安原さん', members)).toBe('m2')
    expect(matchMember('小林', members)).toBeNull()
  })

  it('覚えている指定を先に使う（取り込まない指定も）', () => {
    expect(matchMember('小林（妹）', members, { [normalizeName('小林（妹）')]: 'm3' })).toBe('m3')
    expect(matchMember('大道', members, { 大道: 'skip' })).toBe('skip')
    // いなくなった人を指していれば、覚えている指定は使わない
    expect(matchMember('大道', members, { 大道: 'gone' })).toBe('m1')
  })

  it('1 文字だけの名前では、頭だけの照合をしない', () => {
    expect(matchMember('大', members)).toBeNull()
  })
})

describe('guessMark', () => {
  it.each(['○', '◎', '出', '9-18', '早', '遅', 'A', '10:00-19:00', '1'])('%s は出勤と推測する', (value) => {
    expect(guessMark(value)).toBe('work')
  })
  it.each(['', '休', '公休', '公', '有給', '欠勤', '振休', '代休', '希望休', 'OFF', '×', 'x', '-', '－', '/', 'ー'])(
    '%s は休みと推測する',
    (value) => {
      expect(guessMark(value)).toBe('off')
    },
  )
})

describe('表の形の推測と組み立て', () => {
  it('人が縦・日付が横の表: 見出しの行と名前の列を見つけ、曜日の行と見出しより上は人にしない', () => {
    const grid = parseClipboardTable(decemberRows())
    const layout = detectLayout(grid, 2026, 12, members)
    expect(layout).not.toBeNull()
    expect(layout!.orientation).toBe('people_rows')
    expect(layout!.headerIndex).toBe(1)
    expect(layout!.nameIndex).toBe(0)
    expect(layout!.days).toHaveLength(31)

    const rows = shiftRows(grid, layout!)
    expect(rows.map((row) => row.sheetName)).toEqual(['大道', '安原さん', '出勤人数'])

    const names = new Map(rows.map((row) => [row.nameKey, matchMember(row.sheetName, members)]))
    const plan = buildShiftPlan(rows, names, {}, 2026, 12, layout!.days)
    expect(plan.duplicates).toEqual([])
    expect(plan.missingDays).toEqual([])
    // 当たらない名前（出勤人数）は取り込まない
    expect(plan.entries.map((entry) => entry.memberId)).toEqual(['m1', 'm2'])
    const omichi = plan.entries.find((entry) => entry.memberId === 'm1')!
    expect(omichi.dates[0]).toBe('2026-12-01')
    expect(omichi.dates).not.toContain('2026-12-06') // 休
    expect(omichi.dates).toHaveLength(23)
    // 空欄は休み
    expect(plan.entries.find((entry) => entry.memberId === 'm2')!.dates).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
    ])
  })

  it('人が横・日付が縦の表も読む', () => {
    const lines = [
      ['日付', '大道', '安原'],
      ['12/1(火)', '○', ''],
      ['12/2(水)', '休', '早'],
      ['12/3(木)', '○', '早'],
      ['12/4(金)', '○', '公'],
      ['12/5(土)', '', '早'],
    ]
    const grid = parseClipboardTable(lines.map((line) => line.join('\t')).join('\n'))
    const layout = detectLayout(grid, 2026, 12, members)!
    expect(layout.orientation).toBe('people_cols')
    const rows = shiftRows(grid, layout)
    const names = new Map(rows.map((row) => [row.nameKey, matchMember(row.sheetName, members)]))
    const plan = buildShiftPlan(rows, names, {}, 2026, 12, layout.days)
    expect(plan.entries).toEqual([
      { memberId: 'm1', sheetName: '大道', dates: ['2026-12-01', '2026-12-03', '2026-12-04'] },
      { memberId: 'm2', sheetName: '安原', dates: ['2026-12-02', '2026-12-03', '2026-12-05'] },
    ])
    expect(plan.missingDays).toHaveLength(26)
  })

  it('人の指定（記号・向き・名前）が推測より優先される', () => {
    const grid = parseClipboardTable(decemberRows())
    const layout = layoutFor(grid, 'people_rows', 1, 0, 2026, 12)
    const rows = shiftRows(grid, layout)
    const names = new Map<string, string | null>(rows.map((row) => [row.nameKey, matchMember(row.sheetName, members)]))
    names.set(normalizeName('大道'), 'skip')
    const plan = buildShiftPlan(rows, names, { '9-18': 'off' }, 2026, 12, layout.days)
    expect(plan.entries).toEqual([{ memberId: 'm2', sheetName: '安原さん', dates: [] }])
  })

  it('同じ人に 2 行当たっていれば、取り込めない行として返す', () => {
    const grid = parseClipboardTable(['名前\t1\t2\t3\t4\t5', '大道\t○\t○\t\t\t', '大道太郎\t\t\t○\t\t'].join('\n'))
    const layout = detectLayout(grid, 2026, 12, members)!
    const rows = shiftRows(grid, layout)
    const names = new Map(rows.map((row) => [row.nameKey, matchMember(row.sheetName, members)]))
    const plan = buildShiftPlan(rows, names, {}, 2026, 12, layout.days)
    expect(plan.entries).toEqual([])
    expect(plan.duplicates).toEqual([{ memberId: 'm1', sheetNames: ['大道', '大道太郎'] }])
  })

  it('記号の一覧は多い順で、空欄も数える', () => {
    const grid = parseClipboardTable(['名前\t1\t2\t3\t4\t5', '大道\t○\t○\t休\t\t○'].join('\n'))
    const layout = detectLayout(grid, 2026, 12, members)!
    expect(collectSymbols(shiftRows(grid, layout))).toEqual([
      { value: '○', count: 3 },
      { value: '', count: 1 },
      { value: '休', count: 1 },
    ])
  })

  it('日付が並んでいない表は読めない（null）', () => {
    expect(detectLayout(parseClipboardTable('名前\t備考\n大道\ta'), 2026, 12, members)).toBeNull()
  })

  it('覚えている向きで読めるなら、それを使う', () => {
    // 正方形に近い表（どちらの向きでも日付が 5 つ並ぶ）
    const lines = [
      ['', '1', '2', '3', '4', '5'],
      ['1', '○', '', '', '', ''],
      ['2', '', '○', '', '', ''],
      ['3', '', '', '○', '', ''],
      ['4', '', '', '', '○', ''],
      ['5', '', '', '', '', '○'],
    ]
    const grid = parseClipboardTable(lines.map((line) => line.join('\t')).join('\n'))
    expect(detectLayout(grid, 2026, 12, members, { orientation: 'people_cols', symbols: {}, names: {} })!.orientation).toBe(
      'people_cols',
    )
  })
})
