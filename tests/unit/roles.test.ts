import { describe, expect, it } from 'vitest'

import {
  can,
  canViewAll,
  hasRole,
  isMemberRole,
  MEMBER_ROLES,
  requiredRoleFor,
  roleRank,
  type Capability,
  type MemberRole,
} from '@/modules/auth/domain/roles'

describe('ロール階層', () => {
  it('viewer < member < admin < owner', () => {
    expect(roleRank('viewer')).toBeLessThan(roleRank('member'))
    expect(roleRank('member')).toBeLessThan(roleRank('admin'))
    expect(roleRank('admin')).toBeLessThan(roleRank('owner'))
  })

  it('hasRole は自分自身以上を満たす', () => {
    expect(hasRole('admin', 'admin')).toBe(true)
    expect(hasRole('owner', 'admin')).toBe(true)
    expect(hasRole('member', 'admin')).toBe(false)
  })

  it('不正な値をロールと認めない', () => {
    expect(isMemberRole('admin')).toBe(true)
    expect(isMemberRole('superuser')).toBe(false)
    expect(isMemberRole(null)).toBe(false)
  })
})

describe('canViewAll: 閲覧範囲は階層と逆転する（要件 4-3）', () => {
  it('viewer は閲覧専用ロールなので全件を見られる', () => {
    expect(canViewAll('viewer')).toBe(true)
  })

  it('member は申請者ロールなので自分の分だけ', () => {
    expect(canViewAll('member')).toBe(false)
  })

  it('admin と owner は全件を見られる', () => {
    expect(canViewAll('admin')).toBe(true)
    expect(canViewAll('owner')).toBe(true)
  })
})

describe('操作権限（要件 4-3 の表）', () => {
  it('請求書の送信は admin 以上に限定される', () => {
    expect(can('viewer', 'invoice.send')).toBe(false)
    expect(can('member', 'invoice.send')).toBe(false)
    expect(can('admin', 'invoice.send')).toBe(true)
    expect(can('owner', 'invoice.send')).toBe(true)
  })

  it('精算の実行は admin 以上に限定される', () => {
    expect(can('member', 'settlement.execute')).toBe(false)
    expect(can('admin', 'settlement.execute')).toBe(true)
  })

  it('標準のメンバーは請求書を作れない（2026-11-12 利用者の指示「請求書は、オーナー以外には見えないようにしたい」。048）', () => {
    expect(can('member', 'invoice.create')).toBe(false)
    expect(can('member', 'invoice.view_all')).toBe(false)
    expect(can('member', 'invoice.send')).toBe(false)
  })

  it('member は経費を申請できるが承認はできない', () => {
    expect(can('member', 'expense.create')).toBe(true)
    expect(can('member', 'expense.approve')).toBe(false)
  })

  it('viewer は何も作成・実行できない', () => {
    const writeCapabilities: Capability[] = [
      'expense.create',
      'expense.approve',
      'settlement.execute',
      'invoice.create',
      'invoice.send',
      'received_invoice.create',
      'received_invoice.manage',
      'master.partners',
      'master.bank',
      'organization.manage',
    ]
    for (const capability of writeCapabilities) {
      expect(can('viewer', capability)).toBe(false)
    }
  })

  it('組織設定の変更は owner のみ', () => {
    expect(can('admin', 'organization.manage')).toBe(false)
    expect(can('owner', 'organization.manage')).toBe(true)
  })

  it('owner はすべての操作ができる', () => {
    const all: Capability[] = [
      'expense.create',
      'expense.approve',
      'settlement.execute',
      'invoice.create',
      'invoice.send',
      'master.partners',
      'master.bank',
      'organization.manage',
      'audit.view',
    ]
    for (const capability of all) {
      expect(can('owner', capability)).toBe(true)
    }
  })

  it('受領請求書: 登録も確認・支払の記録も admin 以上（048。標準のメンバーには無い）', () => {
    expect(can('member', 'received_invoice.create')).toBe(false)
    expect(can('member', 'received_invoice.manage')).toBe(false)
    expect(can('admin', 'received_invoice.manage')).toBe(true)
  })

  it('給与明細を作る・送る・全員分を見るのはオーナーだけ（2026-11-08。045）', () => {
    expect(can('member', 'payslip.manage')).toBe(false)
    expect(can('viewer', 'payslip.manage')).toBe(false)
    expect(can('admin', 'payslip.manage')).toBe(false)
    expect(can('owner', 'payslip.manage')).toBe(true)
  })

  it('監査ログの閲覧は admin 以上', () => {
    expect(can('member', 'audit.view')).toBe(false)
    expect(can('admin', 'audit.view')).toBe(true)
  })
})

describe('権限判定の一貫性', () => {
  it('requiredRoleFor と can が矛盾しない', () => {
    const capabilities: Capability[] = [
      'expense.create',
      'expense.approve',
      'settlement.execute',
      'invoice.create',
      'invoice.send',
      'master.partners',
      'master.bank',
      'organization.manage',
      'audit.view',
    ]

    for (const capability of capabilities) {
      const required = requiredRoleFor(capability)
      for (const role of MEMBER_ROLES as readonly MemberRole[]) {
        expect(can(role, capability)).toBe(hasRole(role, required))
      }
    }
  })
})
