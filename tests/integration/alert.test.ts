/**
 * 障害通知の検査。
 *
 * 通知は「気づくため」の仕組みであって、業務そのものではない。
 * 通知が失敗したせいで予約送信が止まる、という事故を防ぐため、
 * この関数は何があっても例外を外に出さないことを保証する。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

let settings: Record<string, unknown> = {}
let sendBehaviour: 'ok' | 'fail' | 'throw' = 'ok'
let profileThrows = false
const sendCalls: Array<Record<string, unknown>> = []

vi.mock('@/modules/invoices/send/system-repository', () => ({
  loadOrganizationProfileForSystem: vi.fn(async () => {
    if (profileThrows) throw new Error('DB が落ちています')
    return { name: '株式会社テスト', legalName: null, settings }
  }),
}))

vi.mock('@/modules/mail/resend', () => ({
  resolveMailConfig: (from: string | null) =>
    from === null ? null : { apiKey: 'k', fromAddress: from, fromName: null, safeMode: true, safeAddress: 'safe@example.com' },
  createResendProvider: (config: Record<string, unknown>) => ({
    send: async (input: Record<string, unknown>) => {
      sendCalls.push({ ...input, safeMode: config['safeMode'] })
      if (sendBehaviour === 'throw') throw new Error('ネットワーク障害')
      if (sendBehaviour === 'fail') return { ok: false, providerMessageId: null, error: '拒否されました' }
      return { ok: true, providerMessageId: 'msg_1', error: null }
    },
  }),
}))

const { notifyFailure } = await import('@/modules/mail/alert')

const alert = { organizationId: 'org-1', title: '予約送信に失敗しました（1 件）', detail: 'INV-2026-0001' }

describe('障害通知', () => {
  beforeEach(() => {
    sendCalls.length = 0
    sendBehaviour = 'ok'
    profileThrows = false
    settings = { alert_recipients: ['ops@example.com'], mail_from_address: 'noreply@example.com', mail_from_name: null }
  })

  it('通知先が設定されていれば送る', async () => {
    const sent = await notifyFailure(alert)

    expect(sent).toBe(true)
    expect(sendCalls).toHaveLength(1)
    expect(sendCalls[0]?.['to']).toEqual(['ops@example.com'])
    expect(String(sendCalls[0]?.['subject'])).toContain('予約送信に失敗しました')
  })

  it('運用者宛なので、テスト用アドレスへ差し替えない', async () => {
    await notifyFailure(alert)

    // セーフモードで差し替えると、障害通知が運用者に届かなくなる
    expect(sendCalls[0]?.['safeMode']).toBe(false)
  })

  it('通知先が未設定なら、送らずに false を返す（例外にしない）', async () => {
    settings = { alert_recipients: [], mail_from_address: 'noreply@example.com', mail_from_name: null }

    await expect(notifyFailure(alert)).resolves.toBe(false)
    expect(sendCalls).toHaveLength(0)
  })

  it('メール設定が無ければ、送らずに false を返す', async () => {
    settings = { alert_recipients: ['ops@example.com'], mail_from_address: null, mail_from_name: null }

    await expect(notifyFailure(alert)).resolves.toBe(false)
    expect(sendCalls).toHaveLength(0)
  })

  it('送信に失敗しても例外を投げない', async () => {
    sendBehaviour = 'fail'

    await expect(notifyFailure(alert)).resolves.toBe(false)
  })

  it('送信中に例外が起きても、外へ投げない', async () => {
    sendBehaviour = 'throw'

    await expect(notifyFailure(alert)).resolves.toBe(false)
  })

  it('会社設定を読めなくても、外へ投げない', async () => {
    profileThrows = true

    await expect(notifyFailure(alert)).resolves.toBe(false)
  })
})
