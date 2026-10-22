import { describe, expect, it } from 'vitest'

import {
  accessDeniedMessage,
  decideAccess,
  emailDomain,
  isEmailDomainAllowed,
  loginMethodFromAmr,
  normaliseEmail,
  type MembershipRecord,
} from '@/modules/auth/domain/access'

const activeMembership: MembershipRecord = {
  organizationId: 'org-1',
  memberId: 'member-1',
  role: 'member',
  isActive: true,
  deletedAt: null,
}

function input(overrides: Partial<Parameters<typeof decideAccess>[0]> = {}) {
  return {
    email: 'taro@example.co.jp',
    memberships: [activeMembership],
    allowedEmailDomains: [] as string[],
    googleLoginEnabled: true,
    loginMethod: 'google' as const,
    ...overrides,
  }
}

describe('decideAccess: 要件 4-1「未登録ユーザーはアクセスを拒否する」', () => {
  it('メンバー登録があればログインできる', () => {
    const decision = decideAccess(input())
    expect(decision.allowed).toBe(true)
    if (decision.allowed) expect(decision.membership.organizationId).toBe('org-1')
  })

  it('メンバー登録がなければ拒否する（Googleアカウントを持っていても入れない）', () => {
    const decision = decideAccess(input({ memberships: [] }))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toBe('not_a_member')
  })

  it('無効化されたメンバーは拒否する（退職者など）', () => {
    const decision = decideAccess(input({ memberships: [{ ...activeMembership, isActive: false }] }))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toBe('membership_inactive')
  })

  it('論理削除されたメンバーは拒否する', () => {
    const decision = decideAccess(
      input({ memberships: [{ ...activeMembership, deletedAt: '2026-01-01T00:00:00Z' }] }),
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toBe('membership_inactive')
  })

  it('Google ログインが無効なら、Google で作られたセッションは拒否する', () => {
    const decision = decideAccess(input({ googleLoginEnabled: false }))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toBe('google_login_disabled')
  })

  it('Google ログインが無効でも、メールのコード・LINE でのセッションは通す', () => {
    const decision = decideAccess(input({ googleLoginEnabled: false, loginMethod: 'other' }))
    expect(decision.allowed).toBe(true)
  })

  it('メールのコードでのセッションでも、メンバー登録が無ければ拒否する', () => {
    const decision = decideAccess(input({ loginMethod: 'other', memberships: [] }))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toBe('not_a_member')
  })

  it('メールのコードでのセッションでも、許可ドメイン外なら拒否する', () => {
    const decision = decideAccess(input({ loginMethod: 'other', allowedEmailDomains: ['other.co.jp'] }))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toBe('email_domain_not_allowed')
  })

  it('許可ドメイン外なら拒否する', () => {
    const decision = decideAccess(input({ allowedEmailDomains: ['other.co.jp'] }))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toBe('email_domain_not_allowed')
  })

  it('ドメイン制限を通過してもメンバー登録は別途必要', () => {
    const decision = decideAccess(
      input({ allowedEmailDomains: ['example.co.jp'], memberships: [] }),
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toBe('not_a_member')
  })

  it('複数所属のうち有効なものを選ぶ', () => {
    const decision = decideAccess(
      input({
        memberships: [
          { ...activeMembership, organizationId: 'org-old', isActive: false },
          { ...activeMembership, organizationId: 'org-current', memberId: 'member-2' },
        ],
      }),
    )
    expect(decision.allowed).toBe(true)
    if (decision.allowed) expect(decision.membership.organizationId).toBe('org-current')
  })

  it('拒否理由には利用者が次に何をすればよいかが書かれている', () => {
    expect(accessDeniedMessage('not_a_member')).toContain('管理者に登録を依頼')
    expect(accessDeniedMessage('email_domain_not_allowed')).toContain('会社のアカウント')
  })
})

describe('isEmailDomainAllowed', () => {
  it('空配列なら制限しない', () => {
    expect(isEmailDomainAllowed('anyone@anywhere.com', [])).toBe(true)
  })

  it('一致するドメインを許可する', () => {
    expect(isEmailDomainAllowed('taro@example.co.jp', ['example.co.jp'])).toBe(true)
    expect(isEmailDomainAllowed('taro@other.com', ['example.co.jp'])).toBe(false)
  })

  it('サブドメインも許可する', () => {
    expect(isEmailDomainAllowed('taro@sales.example.co.jp', ['example.co.jp'])).toBe(true)
  })

  it('部分一致では許可しない（notexample.co.jp を弾く）', () => {
    expect(isEmailDomainAllowed('taro@notexample.co.jp', ['example.co.jp'])).toBe(false)
  })

  it('大文字小文字と前後の空白を無視する', () => {
    expect(isEmailDomainAllowed(' Taro@EXAMPLE.co.jp ', [' Example.co.jp '])).toBe(true)
  })

  it('先頭の @ を許容する', () => {
    expect(isEmailDomainAllowed('taro@example.co.jp', ['@example.co.jp'])).toBe(true)
  })

  it('複数ドメインのいずれかに一致すればよい', () => {
    expect(isEmailDomainAllowed('taro@b.co.jp', ['a.co.jp', 'b.co.jp'])).toBe(true)
  })

  it('不正なメールアドレスは許可しない', () => {
    expect(isEmailDomainAllowed('not-an-email', ['example.co.jp'])).toBe(false)
    expect(isEmailDomainAllowed('taro@', ['example.co.jp'])).toBe(false)
    expect(isEmailDomainAllowed('@example.co.jp', ['example.co.jp'])).toBe(false)
  })

  it('空文字のドメイン設定を無視する', () => {
    expect(isEmailDomainAllowed('taro@example.co.jp', ['  '])).toBe(false)
  })
})

describe('メールアドレスの正規化', () => {
  it('小文字化して前後の空白を落とす', () => {
    expect(normaliseEmail('  Taro@Example.CO.JP ')).toBe('taro@example.co.jp')
  })

  it('ドメイン部分を取り出す', () => {
    expect(emailDomain('taro@example.co.jp')).toBe('example.co.jp')
    expect(emailDomain('invalid')).toBeNull()
  })
})

describe('loginMethodFromAmr: セッションがどの方法で作られたか', () => {
  it('Google（oauth）は google', () => {
    expect(loginMethodFromAmr([{ method: 'oauth', timestamp: 1 }])).toBe('google')
    expect(loginMethodFromAmr(['oauth'])).toBe('google')
  })

  it('メールのコード（otp）と LINE（magiclink）は other', () => {
    expect(loginMethodFromAmr([{ method: 'otp', timestamp: 1 }])).toBe('other')
    expect(loginMethodFromAmr([{ method: 'magiclink', timestamp: 1 }])).toBe('other')
    expect(loginMethodFromAmr(['otp'])).toBe('other')
  })

  it('判別できないときは google として扱う（Google を無効にした会社で通さないため）', () => {
    expect(loginMethodFromAmr(undefined)).toBe('google')
    expect(loginMethodFromAmr([])).toBe('google')
    expect(loginMethodFromAmr([{ method: 'password', timestamp: 1 }])).toBe('google')
    expect(loginMethodFromAmr('otp')).toBe('google')
  })

  it('oauth が含まれていれば、ほかが混ざっていても google', () => {
    expect(loginMethodFromAmr([{ method: 'otp', timestamp: 1 }, { method: 'oauth', timestamp: 2 }])).toBe('google')
  })
})
