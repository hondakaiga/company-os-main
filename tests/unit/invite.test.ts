import { describe, expect, it } from 'vitest'

import {
  inviteMail,
  validateDeactivation,
  validateInvite,
  validateRoleChange,
  type MemberSummary,
} from '@/modules/members/domain/invite'

describe('validateInvite', () => {
  it('正しい入力を受け付ける', () => {
    const result = validateInvite({ email: 'taro@example.co.jp', displayName: '山田太郎', role: 'member' }, [])

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.invite.email).toBe('taro@example.co.jp')
      expect(result.invite.role).toBe('member')
    }
  })

  it('メールアドレスを小文字に正規化する', () => {
    const result = validateInvite({ email: '  Taro@Example.CO.JP ', displayName: null, role: 'owner' }, [])

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.invite.email).toBe('taro@example.co.jp')
  })

  it('標準のロールはメンバーとオーナーだけ（管理者・閲覧のみでは招待できない。045）', () => {
    for (const role of ['admin', 'viewer']) {
      const result = validateInvite({ email: 'a@example.com', displayName: null, role }, [])
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.field).toBe('role')
    }
  })

  it('空欄を拒否する', () => {
    const result = validateInvite({ email: '   ', displayName: null, role: 'member' }, [])

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.field).toBe('email')
  })

  it('形式が不正なメールアドレスを拒否する', () => {
    for (const email of ['not-an-email', 'taro@', '@example.co.jp', 'taro@example']) {
      expect(validateInvite({ email, displayName: null, role: 'member' }, []).ok).toBe(false)
    }
  })

  it('大文字小文字が違っても重複として扱う', () => {
    const result = validateInvite(
      { email: 'TARO@example.co.jp', displayName: null, role: 'member' },
      ['taro@example.co.jp'],
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.field).toBe('email')
      expect(result.message).toContain('既に登録されています')
    }
  })

  it('不正なロールを拒否する', () => {
    const result = validateInvite({ email: 'a@b.co.jp', displayName: null, role: 'superuser' }, [])

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.field).toBe('role')
  })

  it('空欄の表示名は null にする', () => {
    const result = validateInvite({ email: 'a@b.co.jp', displayName: '   ', role: 'member' }, [])

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.invite.displayName).toBeNull()
  })
})

describe('validateRoleChange: 最後のオーナーを守る', () => {
  const twoOwners: MemberSummary[] = [
    { id: 'o1', role: 'owner', isActive: true },
    { id: 'o2', role: 'owner', isActive: true },
    { id: 'm1', role: 'member', isActive: true },
  ]

  const oneOwner: MemberSummary[] = [
    { id: 'o1', role: 'owner', isActive: true },
    { id: 'a1', role: 'admin', isActive: true },
  ]

  it('オーナーが 2 人いれば降格できる', () => {
    expect(validateRoleChange(twoOwners, 'o1', 'admin').ok).toBe(true)
  })

  it('最後のオーナーは降格できない', () => {
    const result = validateRoleChange(oneOwner, 'o1', 'admin')

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('最後のオーナー')
  })

  it('最後のオーナーでも owner のままなら変更できる', () => {
    expect(validateRoleChange(oneOwner, 'o1', 'owner').ok).toBe(true)
  })

  it('停止中のオーナーはオーナー数に数えない', () => {
    const members: MemberSummary[] = [
      { id: 'o1', role: 'owner', isActive: true },
      { id: 'o2', role: 'owner', isActive: false },
    ]

    expect(validateRoleChange(members, 'o1', 'member').ok).toBe(false)
  })

  it('オーナー以外の昇格・降格は自由', () => {
    expect(validateRoleChange(oneOwner, 'a1', 'owner').ok).toBe(true)
    expect(validateRoleChange(oneOwner, 'a1', 'viewer').ok).toBe(true)
  })

  it('存在しないメンバーを拒否する', () => {
    expect(validateRoleChange(oneOwner, 'unknown', 'admin').ok).toBe(false)
  })
})

describe('validateDeactivation', () => {
  it('最後のオーナーは停止できない', () => {
    const members: MemberSummary[] = [{ id: 'o1', role: 'owner', isActive: true }]
    const result = validateDeactivation(members, 'o1')

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('最後のオーナー')
  })

  it('オーナーが 2 人いれば停止できる', () => {
    const members: MemberSummary[] = [
      { id: 'o1', role: 'owner', isActive: true },
      { id: 'o2', role: 'owner', isActive: true },
    ]

    expect(validateDeactivation(members, 'o1').ok).toBe(true)
  })

  it('一般メンバーは停止できる', () => {
    const members: MemberSummary[] = [
      { id: 'o1', role: 'owner', isActive: true },
      { id: 'm1', role: 'member', isActive: true },
    ]

    expect(validateDeactivation(members, 'm1').ok).toBe(true)
  })

  it('既に停止中のメンバーを再度停止できない', () => {
    const members: MemberSummary[] = [
      { id: 'o1', role: 'owner', isActive: true },
      { id: 'm1', role: 'member', isActive: false },
    ]

    const result = validateDeactivation(members, 'm1')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('既に停止')
  })
})

describe('validateInvite（停止中の人を招待し直す）', () => {
  it('停止中の人は招待せず、「停止中」タブからの再開を案内する', () => {
    const result = validateInvite(
      { email: 'Taro@example.co.jp', displayName: null, role: 'member' },
      ['taro@example.co.jp'],
      ['taro@example.co.jp'],
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.field).toBe('email')
      expect(result.message).toContain('停止中')
      expect(result.message).toContain('再開する')
    }
  })

  it('利用中の人は従来どおり「既に登録されています」', () => {
    const result = validateInvite(
      { email: 'taro@example.co.jp', displayName: null, role: 'member' },
      ['taro@example.co.jp'],
      [],
    )
    expect(!result.ok && result.message).toContain('既に登録されています')
  })
})

describe('inviteMail（招待のメール）', () => {
  const base = {
    organizationName: '株式会社サンプル',
    displayName: '山田太郎',
    email: 'taro@example.co.jp',
    appUrl: 'https://app.example.com',
    lineFriendUrl: null,
    lineOneTap: false,
  }
  it('ログインのアドレスと、本人のメールアドレスを書く', () => {
    const mail = inviteMail(base)
    expect(mail.subject).toContain('株式会社サンプル')
    expect(mail.text).toContain('https://app.example.com/login')
    expect(mail.text).toContain('taro@example.co.jp')
    expect(mail.text).toContain('山田太郎 さん')
    expect(mail.text).not.toContain('LINE')
  })
  it('LINE を使う会社では、友だち追加のリンクとつなぎ方を書く', () => {
    const oneTap = inviteMail({ ...base, lineFriendUrl: 'https://line.me/R/ti/p/@abc', lineOneTap: true })
    expect(oneTap.text).toContain('https://line.me/R/ti/p/@abc')
    expect(oneTap.text).toContain('メニューを押し')
    const byCode = inviteMail({ ...base, lineFriendUrl: 'https://line.me/R/ti/p/@abc', lineOneTap: false })
    expect(byCode.text).toContain('「LINE 連携」')
  })
})
