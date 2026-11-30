import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  accessLabel,
  accessOf,
  can,
  CAPABILITIES,
  CAPABILITY_DETAILS,
  impliedCapabilities,
  MEMBER_ROLES,
  normalizeCapabilities,
  roleGrants,
  ROLE_ASSIGNABLE_CAPABILITIES,
  type Capability,
} from '@/modules/auth/domain/roles'
import { buildMenu } from '@/modules/navigation/domain/menu'
import {
  canDeactivateRole,
  customRoleChoice,
  parseAssignableRoleChoice,
  parseRoleChoice,
  validateRoleInput,
} from '@/modules/roles/domain/custom-roles'

const role = (capabilities: Capability[], name = '店長') => ({ id: '00000000-0000-4000-8000-000000000001', name, capabilities })

describe('役職（ADR 0030）: 判定', () => {
  it('役職のある人は、選んだことだけができる', () => {
    const access = accessOf('member', role(['performance.create', 'performance.view_all']))
    expect(can(access, 'performance.view_all')).toBe(true)
    expect(can(access, 'expense.create')).toBe(false)
    expect(can(access, 'expense.view_all')).toBe(false)
    expect(can(access, 'organization.manage')).toBe(false)
  })

  it('操作に要る「見る」は操作から引き継ぐ（DB の app.role_grants と同じ）', () => {
    expect(can(accessOf('member', role(['expense.approve'])), 'expense.view_all')).toBe(true)
    expect(can(accessOf('member', role(['settlement.execute'])), 'expense.view_all')).toBe(true)
    expect(can(accessOf('member', role(['performance.proxy'])), 'performance.view_all')).toBe(true)
    expect(can(accessOf('member', role(['performance.submission'])), 'performance.view_all')).toBe(true)
    expect(can(accessOf('member', role(['expense.proxy'])), 'expense.view_all')).toBe(true)
    expect(can(accessOf('member', role(['invoice.payment'])), 'invoice.view_all')).toBe(true)
    expect(can(accessOf('member', role(['invoice.send'])), 'email.view')).toBe(true)
    expect(can(accessOf('member', role(['payslip.manage'])), 'payslip.view_all')).toBe(true)
    expect(can(accessOf('member', role(['payroll.year_end'])), 'payroll.profile')).toBe(true)
    expect(can(accessOf('member', role(['invoice.send'])), 'invoice.view_all')).toBe(true)
    expect(can(accessOf('member', role(['expense.create'])), 'expense.view_all')).toBe(false)
  })

  it('承認・代理入力・送信できる人は、その分野の「作る」もできる（DB の関数が先に「作る」を確かめるため）', () => {
    expect(can(accessOf('member', role(['expense.approve'])), 'expense.create')).toBe(true)
    expect(can(accessOf('member', role(['performance.proxy'])), 'performance.create')).toBe(true)
    expect(can(accessOf('member', role(['performance.submission'])), 'performance.create')).toBe(true)
    expect(can(accessOf('member', role(['expense.proxy'])), 'expense.create')).toBe(true)
    expect(can(accessOf('member', role(['invoice.send'])), 'invoice.create')).toBe(true)
    expect(can(accessOf('member', role(['settlement.execute'])), 'expense.create')).toBe(false)
  })

  it('役職は member にしか効かない（owner は常に何でもでき、admin に役職は付かない）', () => {
    expect(can(accessOf('owner', role([])), 'payslip.manage')).toBe(true)
    expect(accessOf('admin', role([])).customRole).toBeNull()
    expect(can(accessOf('admin', role([])), 'expense.approve')).toBe(true)
  })

  it('役職の無い人は、ロールだけで渡したときと同じ結果になる（これまでの判定と同じ）', () => {
    for (const memberRole of MEMBER_ROLES) {
      for (const capability of CAPABILITIES) {
        expect(can(accessOf(memberRole), capability)).toBe(can(memberRole, capability))
      }
    }
  })

  it('画面に出す名前は、役職があれば役職の名前', () => {
    expect(accessLabel(accessOf('member', role([], 'エリア長')))).toBe('エリア長')
    expect(accessLabel(accessOf('admin'))).toBe('管理者')
  })

  it('メニューも役職に従う（実績の全員分を見られる店長には「全体」が出て、「月次集計」は出ない）', () => {
    const access = accessOf('member', role(['performance.create', 'performance.view_all']))
    const links = buildMenu(access, { performance: true, performanceMonthly: true, performanceWeekly: true })
      .flatMap((section) => section.links.map((link) => link.href))
    expect(links).toContain('/performance/summary')
    expect(links).not.toContain('/expenses/monthly')
    expect(links).not.toContain('/settings/roles')
  })

  it('役職の画面のメニューは、どの会社でもオーナーだけ（046 で鍵をやめた）', () => {
    const hrefs = (who: Parameters<typeof buildMenu>[0]) =>
      buildMenu(who, {}).flatMap((section) => section.links.map((link) => link.href))
    expect(hrefs('owner')).toContain('/settings/roles')
    expect(hrefs('admin')).not.toContain('/settings/roles')
    expect(hrefs('member')).not.toContain('/settings/roles')
  })
})

describe('役職（ADR 0030）: 入力', () => {
  it('会社設定は役職に付けられない', () => {
    expect(ROLE_ASSIGNABLE_CAPABILITIES).not.toContain('organization.manage')
    const result = validateRoleInput('副社長', ['organization.manage'])
    expect(result.ok).toBe(false)
  })

  it('名前は 1〜30 文字。できることは一覧の順にそろえる', () => {
    expect(validateRoleInput('  ', []).ok).toBe(false)
    expect(validateRoleInput('あ'.repeat(31), []).ok).toBe(false)
    const result = validateRoleInput(' 店長 ', ['performance.view_all', 'expense.create'])
    expect(result).toEqual({ ok: true, name: '店長', capabilities: ['expense.create', 'performance.view_all'] })
  })

  it('一覧に無い値は断る', () => {
    expect(validateRoleInput('店長', ['expense.delete_everything']).ok).toBe(false)
  })

  it('メンバーの選択欄: 役職を選ぶとロールは member', () => {
    const id = '00000000-0000-4000-8000-000000000009'
    expect(parseRoleChoice(customRoleChoice(id))).toEqual({ ok: true, role: 'member', customRoleId: id })
    expect(parseRoleChoice('member')).toEqual({ ok: true, role: 'member', customRoleId: null })
    expect(parseRoleChoice('owner')).toEqual({ ok: true, role: 'owner', customRoleId: null })
    // 標準のロールはメンバーとオーナーだけ（045・ADR 0031）
    expect(parseRoleChoice('admin')).toEqual({ ok: false })
    expect(parseRoleChoice('viewer')).toEqual({ ok: false })
    expect(parseRoleChoice('custom:../../x')).toEqual({ ok: false })
    expect(parseRoleChoice('superuser')).toEqual({ ok: false })
  })

  it('役職の人が残っている間は、役職を使わないようにできない', () => {
    expect(canDeactivateRole(0)).toBe(true)
    expect(canDeactivateRole(1)).toBe(false)
  })
})

describe('役職（ADR 0030）: 判定の書き方の検査', () => {
  // 画面・処理でロールだけを渡して判定すると、役職が無視される。必ず context.access を渡す
  it('src では can(context.role, …) と canViewAll(…) を使っていない', () => {
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.(ts|tsx)$/.test(entry) && !path.endsWith(join('auth', 'domain', 'roles.ts'))) {
          const source = readFileSync(path, 'utf8')
          if (/can\(\s*context\.role\b|canViewAll\(|hasRole\(\s*context\.role\b/.test(source)) offenders.push(path)
        }
      }
    }
    walk(join(process.cwd(), 'src'))
    expect(offenders).toEqual([])
  })
})

describe('できることを 28 項目に分けた（047・ADR 0032）', () => {
  const only = (capabilities: Capability[]) => accessOf('member', role(capabilities))

  it('分けた項目は、それぞれ別に付けられる', () => {
    expect(can(only(['master.partners']), 'master.partners')).toBe(true)
    expect(can(only(['master.partners']), 'master.bank')).toBe(false)
    expect(can(only(['invoice.payment']), 'invoice.send')).toBe(false)
    expect(can(only(['expense.proxy']), 'expense.approve')).toBe(false)
    expect(can(only(['performance.submission']), 'performance.proxy')).toBe(false)
    expect(can(only(['payslip.view_all']), 'payslip.manage')).toBe(false)
    expect(can(only(['payroll.profile']), 'payslip.view_all')).toBe(false)
  })

  it('月次集計のメニューは、経費の全員分を見る ＋ 月次集計・CSV を出す の両方がある人だけ', () => {
    const links = (capabilities: Capability[]) =>
      buildMenu(only(capabilities), {}).flatMap((section) => section.links.map((link) => link.href))
    expect(links(['expense.view_all'])).not.toContain('/expenses/monthly')
    expect(links(['report.export'])).not.toContain('/expenses/monthly')
    expect(links(['expense.view_all', 'report.export'])).toContain('/expenses/monthly')
  })

  it('役職の無い人の既定は、分ける前と同じ（分けた項目は元の項目と同じロール）', () => {
    expect(can('admin', 'master.bank')).toBe(true)
    expect(can('admin', 'invoice.payment')).toBe(true)
    expect(can('admin', 'performance.submission')).toBe(true)
    expect(can('admin', 'email.view')).toBe(true)
    expect(can('viewer', 'report.export')).toBe(true)
    expect(can('member', 'report.export')).toBe(false)
    expect(can('admin', 'payroll.year_end')).toBe(false)
    expect(can('owner', 'payroll.year_end')).toBe(true)
  })

  it('古い名前（performance.manage・master.manage）は今の項目に付け替えて読む', () => {
    expect(normalizeCapabilities(['performance.manage', 'master.manage', 'unknown'])).toEqual([
      'performance.proxy',
      'performance.submission',
      'master.partners',
      'master.expense',
      'master.bank',
      'master.performance',
    ])
  })

  it('一緒に付くもの（役職の画面に出す）', () => {
    expect(impliedCapabilities(['expense.approve'])).toEqual(['expense.create', 'expense.view_all'])
    expect(impliedCapabilities(['invoice.send'])).toEqual(['invoice.create', 'invoice.view_all', 'email.view'])
  })

  // DB（047）とアプリの一覧・既定・一緒に付くものが食い違うと、画面では押せるのに DB で断られる（またはその逆）
  // 関数は後の migration で作り直すことがある（例: 048 で既定を変えた）。いちばん新しい定義と比べる
  describe('DB（いちばん新しい migration の定義）と一致する', () => {
    const dir = join(process.cwd(), 'supabase/migrations')
    const migrations = readdirSync(dir)
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .map((file) => readFileSync(join(dir, file), 'utf8'))
    const quoted = (text: string) => [...text.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((match) => match[1])
    const body = (name: string) => {
      const marker = `create or replace function app.${name}(`
      const sql = [...migrations].reverse().find((text) => text.includes(marker)) ?? ''
      const start = sql.lastIndexOf(marker)
      return sql.slice(start, sql.indexOf('$$;', start))
    }

    it('一覧（app.capabilities_all）', () => {
      expect(quoted(body('capabilities_all'))).toEqual([...CAPABILITIES])
    })

    it('役職の無い人の既定（app.capability_default）', () => {
      const source = body('capability_default')
      const group = (marker: string) => quoted(source.slice(source.indexOf(marker), source.indexOf('then', source.indexOf(marker))))
      const viewAll = group("when cap in ('expense.view_all'")
      const create = group("when cap in ('expense.create'")
      const ownerOnly = group("when cap in ('organization.manage'")
      expect([viewAll.length, create.length, ownerOnly.length]).toEqual([4, 2, 5])
      for (const capability of CAPABILITIES) {
        const expected = (r: (typeof MEMBER_ROLES)[number]) =>
          viewAll.includes(capability)
            ? r !== 'member'
            : create.includes(capability)
              ? r !== 'viewer'
              : ownerOnly.includes(capability)
                ? r === 'owner'
                : r === 'admin' || r === 'owner'
        for (const r of MEMBER_ROLES) expect([capability, r, can(r, capability)]).toEqual([capability, r, expected(r)])
      }
    })

    it('一緒に付くもの（app.role_grants）', () => {
      const lines = body('role_grants')
        .split('\n')
        .filter((line) => line.includes("or (cap = '"))
      const pairs = lines.flatMap((line) => {
        const [target, ...sources] = quoted(line)
        return sources.map((source) => [target, source] as const)
      })
      expect(pairs).toHaveLength(18)
      for (const [target, source] of pairs) {
        expect([target, source, roleGrants([source as Capability], target as Capability)]).toEqual([target, source, true])
      }
      // 逆向き: アプリで一緒に付くものは、すべて DB にもある
      for (const source of ROLE_ASSIGNABLE_CAPABILITIES) {
        for (const target of impliedCapabilities([source])) {
          expect(pairs).toContainEqual([target, source])
        }
      }
    })
  })
})

describe('招待・ロールの変更で選べるもの（2026-11-30。標準のメンバーを外した。ADR 0036）', () => {
  const id = '9c1d2a8e-0f3b-4c55-9a7d-1e2f3a4b5c6d'

  it('役職とオーナーは選べる', () => {
    expect(parseAssignableRoleChoice(customRoleChoice(id))).toEqual({ ok: true, role: 'member', customRoleId: id })
    expect(parseAssignableRoleChoice('owner')).toEqual({ ok: true, role: 'owner', customRoleId: null })
  })

  it('役職の無いメンバー・空・管理者・閲覧のみは選べない', () => {
    for (const value of ['member', '', 'admin', 'viewer', 'custom:not-a-uuid']) {
      expect(parseAssignableRoleChoice(value).ok).toBe(false)
    }
    const result = parseAssignableRoleChoice('member')
    expect(result.ok === false && result.message).toContain('役職を選んでください')
  })
})

describe('できることの説明（2026-11-30）', () => {
  it('役職に付けられる項目には、すべて具体的な説明がある', () => {
    for (const capability of ROLE_ASSIGNABLE_CAPABILITIES) {
      expect(CAPABILITY_DETAILS[capability].length).toBeGreaterThan(10)
    }
  })
})
