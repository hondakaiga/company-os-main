import { describe, expect, it } from 'vitest'

import {
  checkIdTokenClaims,
  decideLineLogin,
  LINE_ID_TOKEN_ISSUER,
  liffStateTarget,
  liffTargetPath,
  lineLoginRefusalMessage,
  safeNextPath,
  type LineLoginCandidate,
} from '@/modules/line/domain/login'
import {
  createLineLoginFlow,
  parseFlow,
  sameState,
  serialiseFlow,
} from '@/modules/line/login-flow'

const ORG_A = '00000000-0000-0000-0000-00000000000a'
const ORG_B = '00000000-0000-0000-0000-00000000000b'

function candidate(overrides: Partial<LineLoginCandidate> = {}): LineLoginCandidate {
  return {
    organizationId: ORG_A,
    memberId: 'member-a',
    lineStatus: 'linked',
    memberActive: true,
    userId: 'user-1',
    organizationActive: true,
    lineLoginEnabled: true,
    ...overrides,
  }
}

describe('decideLineLogin（誰を LINE でログインさせるか）', () => {
  it('連携済み・有効・利用中なら、その人としてログインさせる', () => {
    expect(decideLineLogin([candidate()])).toEqual({
      allowed: true,
      userId: 'user-1',
      organizationId: ORG_A,
      memberId: 'member-a',
    })
  })

  it('どこにも連携されていない LINE は断る', () => {
    expect(decideLineLogin([])).toEqual({ allowed: false, reason: 'not_linked' })
  })

  it('連携を解除した（unlinked）・コードを出しただけ（pending）は連携とみなさない', () => {
    expect(decideLineLogin([candidate({ lineStatus: 'unlinked' })])).toEqual({ allowed: false, reason: 'not_linked' })
    expect(decideLineLogin([candidate({ lineStatus: 'pending' })])).toEqual({ allowed: false, reason: 'not_linked' })
  })

  it('公式アカウントをブロックしただけ（blocked）なら本人なのでログインさせる', () => {
    expect(decideLineLogin([candidate({ lineStatus: 'blocked' })]).allowed).toBe(true)
  })

  it('会社で LINE ログインが無効なら断る（既定は無効）', () => {
    expect(decideLineLogin([candidate({ lineLoginEnabled: false })])).toEqual({ allowed: false, reason: 'disabled' })
  })

  it('停止中のメンバー・無効な会社・未ログインのメンバーは断る', () => {
    expect(decideLineLogin([candidate({ memberActive: false })])).toEqual({ allowed: false, reason: 'inactive' })
    expect(decideLineLogin([candidate({ organizationActive: false })])).toEqual({ allowed: false, reason: 'inactive' })
    expect(decideLineLogin([candidate({ userId: null })])).toEqual({ allowed: false, reason: 'inactive' })
  })

  it('同じ人（同じユーザー）が 2 社にいるなら、その人としてログインさせる', () => {
    const decision = decideLineLogin([
      candidate(),
      candidate({ organizationId: ORG_B, memberId: 'member-b' }),
    ])
    expect(decision.allowed).toBe(true)
    if (decision.allowed) expect(decision.userId).toBe('user-1')
  })

  it('同じ LINE が 2 社で別々の人に連携されていたら、取り違えを避けて断る', () => {
    expect(
      decideLineLogin([candidate(), candidate({ organizationId: ORG_B, memberId: 'member-b', userId: 'user-2' })]),
    ).toEqual({ allowed: false, reason: 'ambiguous' })
  })

  it('無効な会社の連携は数えず、有効な会社の連携だけで決める', () => {
    const decision = decideLineLogin([
      candidate({ lineLoginEnabled: false, userId: 'user-2', organizationId: ORG_B }),
      candidate(),
    ])
    expect(decision).toMatchObject({ allowed: true, userId: 'user-1', organizationId: ORG_A })
  })

  it('断る理由ごとに、次に何をすればよいかの文がある', () => {
    for (const reason of ['not_linked', 'disabled', 'inactive', 'ambiguous', 'invalid_token', 'not_configured'] as const) {
      expect(lineLoginRefusalMessage(reason).length).toBeGreaterThan(10)
    }
  })
})

describe('checkIdTokenClaims（LINE が確かめた中身を、こちらでも確かめる）', () => {
  const claims = {
    iss: LINE_ID_TOKEN_ISSUER,
    sub: 'U' + '0123456789abcdef'.repeat(2),
    aud: '1234567890',
    exp: 2_000,
    nonce: 'nonce-1',
  }
  const expected = { channelId: '1234567890', nonce: 'nonce-1', nowSeconds: 1_000 }

  it('すべて合っていれば LINE のユーザー ID を返す', () => {
    expect(checkIdTokenClaims(claims, expected)).toEqual({ ok: true, lineUserId: claims.sub })
  })

  it('発行者が LINE でなければ断る', () => {
    expect(checkIdTokenClaims({ ...claims, iss: 'https://evil.example' }, expected)).toMatchObject({ ok: false, problem: 'issuer' })
  })

  it('別のチャネル宛てのトークンは断る（他のサービスのトークンの使い回し）', () => {
    expect(checkIdTokenClaims({ ...claims, aud: '9999999999' }, expected)).toMatchObject({ ok: false, problem: 'audience' })
  })

  it('期限切れは断る', () => {
    expect(checkIdTokenClaims(claims, { ...expected, nowSeconds: 2_000 })).toMatchObject({ ok: false, problem: 'expired' })
  })

  it('nonce が違えば断る。LIFF（nonce なし）では見ない', () => {
    expect(checkIdTokenClaims({ ...claims, nonce: 'other' }, expected)).toMatchObject({ ok: false, problem: 'nonce' })
    expect(checkIdTokenClaims({ ...claims, nonce: undefined }, { ...expected, nonce: null }).ok).toBe(true)
  })

  it('LINE のユーザー ID の形でなければ断る', () => {
    expect(checkIdTokenClaims({ ...claims, sub: 'not-a-line-user' }, expected)).toMatchObject({ ok: false, problem: 'subject' })
  })
})

describe('safeNextPath（ログイン後の行き先を、このサイトの中に限る）', () => {
  it.each([
    ['/expenses/new', '/expenses/new'],
    ['/expenses?status=draft', '/expenses?status=draft'],
    [null, '/'],
    ['', '/'],
    ['https://evil.example', '/'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    ['expenses', '/'],
    // 制御文字は URL として読むと消え、「//evil.example」になる（2026-11-01 の点検で見つかった）
    ['/\t/evil.example', '/'],
    ['/\n/evil.example', '/'],
    ['/\r/evil.example', '/'],
    ['/%09/evil.example', '/%09/evil.example'],
    ['/a\\b', '/'],
    ['/auth/line?mode=link&next=%2Fsettings%2Fline', '/auth/line?mode=link&next=%2Fsettings%2Fline'],
  ])('%s → %s', (input, output) => {
    expect(safeNextPath(input)).toBe(output)
  })

  it('同じサイトの中に収まらないものは、どれもホームにする', () => {
    for (const next of ['/\t/evil.example', '/\\evil.example', '//evil.example', 'https://evil.example']) {
      expect(new URL(safeNextPath(next), 'https://app.example').origin).toBe('https://app.example')
    }
  })
})

describe('liffTargetPath（LIFF の入口そのものを行き先にしない）', () => {
  it('/liff/… はホームにする（入口へ戻り続けないように）', () => {
    expect(liffTargetPath(['liff', 'org-id'], '')).toBe('/')
    expect(liffStateTarget('/liff/org-id/expenses')).toBe('/')
  })
})

describe('liffTargetPath（LIFF の URL の後ろのパスから行き先を決める）', () => {
  it('後ろが無ければホーム', () => {
    expect(liffTargetPath(undefined, '')).toBe('/')
    expect(liffTargetPath([], '')).toBe('/')
  })

  it('後ろのパスを行き先にする', () => {
    expect(liffTargetPath(['expenses', 'new'], '')).toBe('/expenses/new')
  })

  it('LIFF の管理用のパラメータは持ち越さず、それ以外は残す', () => {
    expect(liffTargetPath(['expenses', 'transport'], 'liff.state=x&ym=2026-10&code=a&state=b')).toBe(
      '/expenses/transport?ym=2026-10',
    )
  })

  it('.. で上の階層へ抜けたり、外のサイトへ出たりできない', () => {
    expect(liffTargetPath(['..', '..', 'etc'], '')).toBe('/etc')
    expect(liffTargetPath(['', 'evil.example'], '')).toBe('/evil.example')
  })
})

describe('liffStateTarget（LINE が最初に付ける liff.state から行き先を決める）', () => {
  it('リッチメニューのボタンの行き先になる', () => {
    expect(liffStateTarget('/performance/new')).toBe('/performance/new')
    expect(liffStateTarget('%2Fexpenses%2Fnew')).toBe('/expenses/new')
  })

  it('後ろの問い合わせは残し、LIFF の管理用は落とす', () => {
    expect(liffStateTarget('/expenses/transport?ym=2026-10&liff.x=1')).toBe('/expenses/transport?ym=2026-10')
  })

  it('外のサイトや読めない値はホーム／同じサイトの中に限る', () => {
    expect(liffStateTarget('https://evil.example/')).toBe('/')
    expect(liffStateTarget('//evil.example')).toBe('/evil.example')
    expect(liffStateTarget('/../../etc')).toBe('/etc')
    expect(liffStateTarget('')).toBe('/')
  })
})

describe('ログインの行きと帰りをつなぐ値（login-flow）', () => {
  it('Cookie に入れて読み戻すと同じ値になる', () => {
    const flow = createLineLoginFlow('/expenses/new')
    const parsed = parseFlow(serialiseFlow(flow))
    expect(parsed).toEqual({ state: flow.state, nonce: flow.nonce, verifier: flow.verifier, next: '/expenses/new', mode: 'login' })
  })

  it('つなぐ（mode=link）も読み戻せる。前の形の Cookie（mode なし）はログインとして読む', () => {
    const flow = createLineLoginFlow('/settings/line', 'link')
    expect(parseFlow(serialiseFlow(flow))?.mode).toBe('link')
    const old = Buffer.from(JSON.stringify({ state: flow.state, nonce: flow.nonce, verifier: flow.verifier, next: '/' })).toString('base64url')
    expect(parseFlow(old)?.mode).toBe('login')
  })

  it('外のサイトを行き先にしようとしても、ホームに直す', () => {
    expect(createLineLoginFlow('https://evil.example').next).toBe('/')
  })

  it('PKCE の verifier は 43〜128 文字、state と nonce は毎回違う', () => {
    const a = createLineLoginFlow(null)
    const b = createLineLoginFlow(null)
    expect(a.verifier.length).toBeGreaterThanOrEqual(43)
    expect(a.verifier.length).toBeLessThanOrEqual(128)
    expect(a.state).not.toBe(b.state)
    expect(a.nonce).not.toBe(b.nonce)
  })

  it('壊れた Cookie・空の Cookie は読めないものとして扱う', () => {
    expect(parseFlow(undefined)).toBeNull()
    expect(parseFlow('')).toBeNull()
    expect(parseFlow('not-base64-json')).toBeNull()
  })

  it('state は完全に一致したときだけ一致とみなす', () => {
    expect(sameState('abcdefghijklmnop', 'abcdefghijklmnop')).toBe(true)
    expect(sameState('abcdefghijklmnop', 'abcdefghijklmnoq')).toBe(false)
    expect(sameState('abcdefghijklmnop', 'abc')).toBe(false)
    expect(sameState('abcdefghijklmnop', null)).toBe(false)
  })
})
