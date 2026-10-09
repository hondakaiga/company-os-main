/**
 * LINE 通知の検査。
 *
 * ここで守りたいのは 3 つ。
 *   1. 送ってはいけないときに送らない（無効・未連携・ブロック・上限）
 *   2. 給与明細の通知に金額を書かない
 *   3. 連携コードを取り違えない（他人の LINE に紐付けたら事故になる）
 */

import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
  LINE_EVENTS,
  LINE_EVENT_SPECS,
  checkQuota,
  decideSend,
  extractLinkCode,
  isLineEvent,
  normaliseNotifyEvents,
  renderLineMessage,
  renderLinkFailure,
  MAX_MESSAGE_LENGTH,
  type SendConditions,
} from '@/modules/line/domain/notification'
import { parseLineEvents, verifyLineSignature } from '@/modules/line/domain/signature'

const context = {
  companyName: 'ベータ工業',
  appUrl: 'https://example.com',
}

function conditions(overrides: Partial<SendConditions> = {}): SendConditions {
  return {
    enabled: true,
    notifyEvents: [...LINE_EVENTS],
    accountStatus: 'linked',
    quota: checkQuota(0, 200),
    ...overrides,
  }
}

describe('出来事の一覧', () => {
  it('すべての出来事に説明と宛先がある', () => {
    for (const event of LINE_EVENTS) {
      expect(LINE_EVENT_SPECS[event].label).not.toBe('')
      expect(LINE_EVENT_SPECS[event].description).not.toBe('')
    }
  })

  it('知らない値は受け付けない', () => {
    expect(isLineEvent('expense_approved')).toBe(true)
    expect(isLineEvent('expense_deleted')).toBe(false)
    expect(isLineEvent(null)).toBe(false)
  })

  it('設定に混ざった知らない値は捨てる', () => {
    expect(normaliseNotifyEvents(['expense_approved', 'bogus'])).toEqual(['expense_approved'])
  })

  it('重複しても 1 つに畳む', () => {
    expect(normaliseNotifyEvents(['invoice_sent', 'invoice_sent'])).toEqual(['invoice_sent'])
  })
})

describe('無料枠', () => {
  it('残りを数える', () => {
    const quota = checkQuota(150, 200)
    expect(quota.remaining).toBe(50)
    expect(quota.state).toBe('ok')
  })

  it('残り 2 割を切ったら警告にする', () => {
    expect(checkQuota(180, 200).state).toBe('warning')
  })

  it('使い切ったら exhausted', () => {
    expect(checkQuota(200, 200).state).toBe('exhausted')
    expect(checkQuota(260, 200).remaining).toBe(0)
  })

  it('上限 0 は「無制限」ではなく「送らない」', () => {
    expect(checkQuota(0, 0).state).toBe('exhausted')
  })
})

describe('送るかどうか', () => {
  it('条件がそろえば送る', () => {
    expect(decideSend('expense_approved', conditions()).send).toBe(true)
  })

  it('LINE が無効なら送らない', () => {
    const decision = decideSend('expense_approved', conditions({ enabled: false }))
    expect(decision).toEqual({ send: false, reason: 'line_disabled' })
  })

  it('選ばれていない出来事は送らない', () => {
    const decision = decideSend('invoice_sent', conditions({ notifyEvents: ['expense_approved'] }))
    expect(decision.reason).toBe('event_not_selected')
  })

  it('未連携なら送らない', () => {
    expect(decideSend('expense_approved', conditions({ accountStatus: null })).reason).toBe(
      'not_linked',
    )
    expect(decideSend('expense_approved', conditions({ accountStatus: 'pending' })).reason).toBe(
      'not_linked',
    )
  })

  it('ブロックされていたら、未連携ではなくブロックとして記録する', () => {
    expect(decideSend('expense_approved', conditions({ accountStatus: 'blocked' })).reason).toBe(
      'blocked',
    )
  })

  it('上限に達していたら送らない', () => {
    const decision = decideSend('expense_approved', conditions({ quota: checkQuota(200, 200) }))
    expect(decision.reason).toBe('quota_exhausted')
  })

  it('無効が最優先（上限と重なっても「無効」と記録する）', () => {
    const decision = decideSend(
      'expense_approved',
      conditions({ enabled: false, quota: checkQuota(200, 200) }),
    )
    expect(decision.reason).toBe('line_disabled')
  })
})

describe('文面', () => {
  it('どの出来事にも会社名が入る', () => {
    for (const event of LINE_EVENTS) {
      expect(renderLineMessage(event, context)).toContain('ベータ工業')
    }
  })

  it('承認依頼には金額を書く（金額が分からないと判断できない）', () => {
    const text = renderLineMessage('expense_submitted', {
      ...context,
      actorName: '佐藤',
      amount: 14_280,
    })
    expect(text).toContain('14,280円')
    expect(text).toContain('佐藤')
  })

  it('給与明細の通知には金額を書かない', () => {
    const text = renderLineMessage('payslip_issued', {
      ...context,
      title: '給与明細',
      period: '2026年10月分',
      amount: 296_307,
    })
    expect(text).toContain('給与明細')
    expect(text).toContain('2026年10月分')
    expect(text).not.toMatch(/[0-9]{1,3},[0-9]{3}/)
  })

  it('アプリの URL が入る', () => {
    expect(renderLineMessage('expense_approved', context)).toContain('https://example.com/expenses')
  })

  it('URL が未設定なら本文だけを出す（壊れたリンクを送らない）', () => {
    const text = renderLineMessage('expense_approved', { ...context, appUrl: '' })
    expect(text).not.toContain('http')
  })

  it('URL の末尾のスラッシュで二重にならない', () => {
    const text = renderLineMessage('expense_approved', { ...context, appUrl: 'https://example.com/' })
    expect(text).not.toContain('com//')
  })

  it('長すぎる文面は切り詰める（送信そのものが失敗するため）', () => {
    const text = renderLineMessage('invoice_sent', {
      ...context,
      title: 'あ'.repeat(10_000),
    })
    expect(text.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH)
  })
})

describe('連携コードの取り出し', () => {
  it('数字だけ送られたら、そのまま使う', () => {
    expect(extractLinkCode('123456')).toBe('123456')
  })

  it('文章に混ざっていても拾う', () => {
    expect(extractLinkCode('連携コードは 123456 です')).toBe('123456')
  })

  it('区切りが入っていても拾う', () => {
    expect(extractLinkCode('123-456')).toBe('123456')
  })

  it('前後の空白や全角を含んでも拾う', () => {
    expect(extractLinkCode('  コード: 123456  ')).toBe('123456')
  })

  it('6 桁が 2 つあるときは取り違えずに諦める', () => {
    expect(extractLinkCode('123456 と 654321')).toBeNull()
  })

  it('桁が足りない・多いときは拾わない', () => {
    expect(extractLinkCode('12345')).toBeNull()
    expect(extractLinkCode('1234567')).toBeNull()
  })

  it('数字が無ければ null', () => {
    expect(extractLinkCode('こんにちは')).toBeNull()
  })
})

describe('連携できなかったときの案内', () => {
  it('期限切れは、やり直し方まで書く', () => {
    expect(renderLinkFailure('code_expired')).toContain('もう一度')
  })

  it('知らない理由でも、やることが分かる文を返す', () => {
    expect(renderLinkFailure('???')).toContain('LINE 連携')
  })
})

describe('Webhook の署名', () => {
  const secret = 'channel-secret'
  const body = '{"events":[]}'
  const valid = createHmac('sha256', secret).update(body, 'utf8').digest('base64')

  it('正しい署名は通す', () => {
    expect(verifyLineSignature(secret, valid, body)).toEqual({ ok: true })
  })

  it('本文が 1 文字でも違えば弾く', () => {
    expect(verifyLineSignature(secret, valid, `${body} `).ok).toBe(false)
  })

  it('別のシークレットで作った署名は弾く', () => {
    const other = createHmac('sha256', 'other').update(body, 'utf8').digest('base64')
    expect(verifyLineSignature(secret, other, body).ok).toBe(false)
  })

  it('署名が無ければ弾く', () => {
    expect(verifyLineSignature(secret, null, body)).toEqual({
      ok: false,
      reason: 'missing_signature',
    })
  })

  it('シークレットが未設定なら弾く（設定漏れを素通りさせない）', () => {
    expect(verifyLineSignature('', valid, body)).toEqual({ ok: false, reason: 'missing_secret' })
  })

  it('長さの違う値でも例外にならない', () => {
    expect(verifyLineSignature(secret, 'YWJj', body).ok).toBe(false)
  })
})

describe('Webhook の中身の読み取り', () => {
  it('テキストの発言を取り出す', () => {
    const events = parseLineEvents({
      events: [
        {
          type: 'message',
          replyToken: 'rt',
          source: { userId: 'U1', type: 'user' },
          message: { type: 'text', text: '123456' },
        },
      ],
    })
    expect(events).toEqual([{ type: 'message', replyToken: 'rt', lineUserId: 'U1', text: '123456' }])
  })

  it('友だち追加とブロックを取り出す', () => {
    const events = parseLineEvents({
      events: [
        { type: 'follow', replyToken: 'rt', source: { userId: 'U1' } },
        { type: 'unfollow', source: { userId: 'U2' } },
      ],
    })
    expect(events.map((event) => event.type)).toEqual(['follow', 'unfollow'])
    expect((events[1] as { replyToken: string | null }).replyToken).toBeNull()
  })

  it('スタンプや画像は捨てる', () => {
    const events = parseLineEvents({
      events: [
        { type: 'message', source: { userId: 'U1' }, message: { type: 'sticker' } },
        { type: 'message', source: { userId: 'U1' }, message: { type: 'image' } },
      ],
    })
    expect(events).toHaveLength(0)
  })

  it('知らない種類が来ても落ちない', () => {
    expect(parseLineEvents({ events: [{ type: 'videoPlayComplete', source: { userId: 'U1' } }] }))
      .toHaveLength(0)
    expect(parseLineEvents({ events: 'not-an-array' })).toHaveLength(0)
    expect(parseLineEvents(null)).toHaveLength(0)
    expect(parseLineEvents({})).toHaveLength(0)
  })

  it('ユーザー ID が無い出来事は捨てる（誰に紐付けるか決められない）', () => {
    expect(parseLineEvents({ events: [{ type: 'follow', source: { type: 'group' } }] })).toHaveLength(
      0,
    )
  })
})

describe('実績の提出状況（1 日 1 回）', () => {
  it('対象・提出・未提出の人数と、未提出者の名前が入る', () => {
    const text = renderLineMessage('performance_daily_summary', {
      ...context,
      period: '2026-10-09',
      total: 10,
      submitted: 8,
      count: 2,
      names: ['佐藤', '鈴木'],
    })
    expect(LINE_EVENT_SPECS.performance_daily_summary.audience).toBe('admin')
    expect(text).toContain('対象 10 名')
    expect(text).toContain('提出 8 名')
    expect(text).toContain('未提出 2 名')
    expect(text).toContain('佐藤、鈴木')
  })

  it('全員そろっていれば、そう書く（名前は出さない）', () => {
    const text = renderLineMessage('performance_daily_summary', {
      ...context,
      period: '2026-10-09',
      total: 10,
      submitted: 10,
      count: 0,
    })
    expect(text).toContain('全員ぶんそろっています')
    expect(text).not.toContain('未提出:')
  })

  it('1 日 1 回であることを設定画面で伝える', () => {
    expect(LINE_EVENT_SPECS.performance_daily_summary.label).toContain('1 日 1 回')
  })
})

describe('実績の未提出リマインド', () => {
  it('本人宛で、対象日が入る', () => {
    const text = renderLineMessage('performance_reminder', { ...context, period: '2026-10-09' })
    expect(LINE_EVENT_SPECS.performance_reminder.audience).toBe('self')
    expect(text).toContain('2026-10-09')
    expect(text).toContain('まだ出ていません')
  })
})

describe('宛先を指名できるのは管理者宛の出来事だけ', () => {
  it('本人宛の出来事は self のまま（他人へ回せる余地を作らない）', () => {
    for (const event of [
      'expense_approved',
      'expense_returned',
      'settlement_done',
      'payslip_issued',
      'performance_reminder',
    ] as const) {
      expect(LINE_EVENT_SPECS[event].audience).toBe('self')
    }
  })

  it('管理者・承認者宛の出来事は宛先を指名できる', () => {
    for (const event of [
      'expense_submitted',
      'invoice_sent',
      'performance_daily_summary',
    ] as const) {
      expect(LINE_EVENT_SPECS[event].audience).not.toBe('self')
    }
  })
})
