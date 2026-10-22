import { describe, expect, it } from 'vitest'

import {
  chooseEmailLoginTarget,
  decideCodeSend,
  decideCodeVerify,
  EMAIL_LOGIN_RULES,
  loginCodeMail,
  parseLoginCode,
  parseLoginEmail,
  type EmailCodeEvent,
  type EmailLoginCandidate,
} from '@/modules/auth/domain/email-login'

const candidate: EmailLoginCandidate = {
  organizationId: 'org-1',
  memberId: 'member-1',
  userId: null,
  memberActive: true,
  organizationActive: true,
  emailLoginEnabled: true,
  allowedEmailDomains: [],
}

const now = new Date('2026-10-22T12:00:00Z')
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000)
const sent = (seconds: number): EmailCodeEvent => ({ kind: 'sent', at: ago(seconds) })
const attempt = (seconds: number): EmailCodeEvent => ({ kind: 'attempt', at: ago(seconds) })

describe('parseLoginEmail', () => {
  it('前後の空白と大文字を整える', () => {
    expect(parseLoginEmail('  Taro@Example.CO.JP ')).toBe('taro@example.co.jp')
  })

  it('Gmail 以外のどのドメインでも受け付ける', () => {
    expect(parseLoginEmail('hanako@xserver-mail.jp')).toBe('hanako@xserver-mail.jp')
    expect(parseLoginEmail('jiro@icloud.com')).toBe('jiro@icloud.com')
  })

  it('形が正しくなければ null', () => {
    expect(parseLoginEmail('')).toBeNull()
    expect(parseLoginEmail('taro')).toBeNull()
    expect(parseLoginEmail('taro@localhost')).toBeNull()
    expect(parseLoginEmail('ta ro@example.jp')).toBeNull()
  })
})

describe('parseLoginCode', () => {
  it('6 桁の数字を受け付ける', () => {
    expect(parseLoginCode('123456')).toBe('123456')
  })

  it('全角数字・空白・ハイフンを整える', () => {
    expect(parseLoginCode('１２３４５６')).toBe('123456')
    expect(parseLoginCode(' 123 456 ')).toBe('123456')
    expect(parseLoginCode('123-456')).toBe('123456')
  })

  it('桁が足りない・数字以外は null', () => {
    expect(parseLoginCode('12345')).toBeNull()
    expect(parseLoginCode('12345a')).toBeNull()
    expect(parseLoginCode('')).toBeNull()
  })
})

describe('chooseEmailLoginTarget: 要件 4-1「登録された人だけが入れる」', () => {
  it('登録済みで利用中なら送る相手になる', () => {
    expect(chooseEmailLoginTarget('taro@example.jp', [candidate])).toEqual({
      organizationId: 'org-1',
      memberId: 'member-1',
      userId: null,
    })
  })

  it('登録が無ければ送らない', () => {
    expect(chooseEmailLoginTarget('taro@example.jp', [])).toBeNull()
  })

  it('停止中のメンバー・無効な会社には送らない', () => {
    expect(chooseEmailLoginTarget('taro@example.jp', [{ ...candidate, memberActive: false }])).toBeNull()
    expect(chooseEmailLoginTarget('taro@example.jp', [{ ...candidate, organizationActive: false }])).toBeNull()
  })

  it('会社でメールでのログインを無効にしていれば送らない', () => {
    expect(chooseEmailLoginTarget('taro@example.jp', [{ ...candidate, emailLoginEnabled: false }])).toBeNull()
  })

  it('許可ドメインの外なら送らない', () => {
    expect(
      chooseEmailLoginTarget('taro@example.jp', [{ ...candidate, allowedEmailDomains: ['other.co.jp'] }]),
    ).toBeNull()
    expect(
      chooseEmailLoginTarget('taro@example.jp', [{ ...candidate, allowedEmailDomains: ['example.jp'] }]),
    ).not.toBeNull()
  })

  it('ログイン済みの行を優先する', () => {
    const target = chooseEmailLoginTarget('taro@example.jp', [
      { ...candidate, organizationId: 'org-2', memberId: 'member-2' },
      { ...candidate, userId: 'user-1' },
    ])
    expect(target?.memberId).toBe('member-1')
    expect(target?.userId).toBe('user-1')
  })

  it('同じアドレスが別々のユーザーに紐付いていれば、取り違えを避けて断る', () => {
    expect(
      chooseEmailLoginTarget('taro@example.jp', [
        { ...candidate, userId: 'user-1' },
        { ...candidate, organizationId: 'org-2', memberId: 'member-2', userId: 'user-2' },
      ]),
    ).toBeNull()
  })
})

describe('decideCodeSend: 送りすぎを防ぐ', () => {
  it('記録が無ければ送れる', () => {
    expect(decideCodeSend([], now)).toEqual({ ok: true })
  })

  it('1 分以内に送っていれば送らない', () => {
    expect(decideCodeSend([sent(30)], now)).toEqual({ ok: false, reason: 'too_soon' })
  })

  it('1 分たてば送り直せる', () => {
    expect(decideCodeSend([sent(61)], now)).toEqual({ ok: true })
  })

  it('1 時間に 5 回送っていれば送らない', () => {
    const events = [sent(100), sent(500), sent(1000), sent(2000), sent(3000)]
    expect(decideCodeSend(events, now)).toEqual({ ok: false, reason: 'too_many' })
  })

  it('1 時間より前の送信は数えない', () => {
    const events = [sent(100), sent(500), sent(1000), sent(2000), sent(3700)]
    expect(decideCodeSend(events, now)).toEqual({ ok: true })
  })

  it('入力の記録は送信の回数に数えない', () => {
    expect(decideCodeSend([attempt(10), attempt(20)], now)).toEqual({ ok: true })
  })
})

describe('decideCodeVerify: 総当たりと期限切れを防ぐ', () => {
  it('送った直後の 1 回目は照合へ進める', () => {
    expect(decideCodeVerify([sent(30), attempt(0)], now)).toEqual({ ok: true })
  })

  it('コードを送っていなければ照合しない', () => {
    expect(decideCodeVerify([attempt(0)], now)).toEqual({ ok: false, reason: 'no_code' })
  })

  it(`送ってから ${EMAIL_LOGIN_RULES.codeValidMinutes} 分を過ぎたら照合しない`, () => {
    expect(decideCodeVerify([sent(10 * 60 + 1), attempt(0)], now)).toEqual({ ok: false, reason: 'expired' })
    expect(decideCodeVerify([sent(9 * 60), attempt(0)], now)).toEqual({ ok: true })
  })

  it('5 回目までは照合へ進め、6 回目からは止める', () => {
    const five = [sent(120), attempt(100), attempt(80), attempt(60), attempt(40), attempt(0)]
    expect(decideCodeVerify(five, now)).toEqual({ ok: true })
    expect(decideCodeVerify([...five, attempt(0)], now)).toEqual({ ok: false, reason: 'too_many_attempts' })
  })

  it('新しいコードを送れば、前のコードへの入力は数えない', () => {
    const events = [
      sent(500),
      attempt(450),
      attempt(440),
      attempt(430),
      attempt(420),
      attempt(410),
      attempt(400),
      sent(100),
      attempt(0),
    ]
    expect(decideCodeVerify(events, now)).toEqual({ ok: true })
  })
})

describe('loginCodeMail', () => {
  it('件名と本文にコードと会社名が入り、有効期限が書かれている', () => {
    const mail = loginCodeMail({ code: '482913', organizationName: 'テスト商事' })
    expect(mail.subject).toContain('482913')
    expect(mail.subject).toContain('テスト商事')
    expect(mail.text).toContain('482913')
    expect(mail.text).toContain(`${EMAIL_LOGIN_RULES.codeValidMinutes} 分`)
  })
})
