/**
 * 構築ツールの部品の検査。
 * 実際のファイル（create-organization.sql など）を書き換えられるかも確かめる。
 * ファイルの形が変わって書き換えに失敗すると、構築の途中で止まるため。
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  buildEnvVars,
  failedChecks,
  fillOrganizationSql,
  fillScheduledSendingSql,
  formatDnsRecords,
  withDmarc,
  inspectBundle,
  isValidSlug,
  lineFriendUrl,
  lineMenuLink,
  parseGithubRemote,
  richMenuSpec,
  pickProductionDomain,
  pickSupabaseKeys,
  randomSecret,
  sqlLiteral,
  toVercelEnv,
  upsertSettingSql,
  vercelProjectName,
} from '../../scripts/setup/lib'

const deploy = (name: string) => readFileSync(path.join(process.cwd(), 'supabase/deploy', name), 'utf8')

describe('fillOrganizationSql', () => {
  it('実際のファイルの 4 行を書き換える', () => {
    const out = fillOrganizationSql(deploy('create-organization.sql'), {
      slug: 'abc-shoji',
      name: "O'Brien 商事",
      legalName: null,
      ownerEmail: 'owner@abc.example',
    })
    expect(out).toMatch(/v_slug\s+text := 'abc-shoji';/)
    expect(out).toMatch(/v_name\s+text := 'O''Brien 商事';/)
    expect(out).toMatch(/v_legal_name\s+text := null;/)
    expect(out).toMatch(/v_owner_email text := 'owner@abc.example';/)
  })

  it('正式名称を入れられる', () => {
    const out = fillOrganizationSql(deploy('create-organization.sql'), {
      slug: 'abc',
      name: 'ABC',
      legalName: '株式会社ABC',
      ownerEmail: 'a@b.example',
    })
    expect(out).toMatch(/v_legal_name\s+text := '株式会社ABC';/)
  })

  it('書き換え先が無ければ止まる', () => {
    expect(() =>
      fillOrganizationSql('select 1', { slug: 'a', name: 'b', legalName: null, ownerEmail: 'c@d.e' }),
    ).toThrow()
  })
})

describe('fillScheduledSendingSql', () => {
  it('実際のファイルの 2 行を書き換える', () => {
    const out = fillScheduledSendingSql(deploy('enable-scheduled-sending.sql'), 'https://x.vercel.app', 'secret$1value')
    expect(out).toContain("app_url     text := 'https://x.vercel.app';")
    expect(out).toContain("cron_secret text := 'secret$1value';")
  })
})

describe('upsertSettingSql', () => {
  it('JSON にして入れ、あれば上書きする', () => {
    const sql = upsertSettingSql("o'k", 'alert_recipients', ['a@b.example'])
    expect(sql).toContain(`'["a@b.example"]'::jsonb`)
    expect(sql).toContain("slug = 'o''k'")
    expect(sql).toContain('on conflict (organization_id, key) do update')
  })
})

describe('pickSupabaseKeys', () => {
  it('新しい形式を優先する', () => {
    const keys = pickSupabaseKeys([
      { name: 'anon', api_key: 'eyJanon' },
      { name: 'service_role', api_key: 'eyJsrv' },
      { name: 'default', api_key: 'sb_publishable_abc' },
      { name: 'default', api_key: 'sb_secret_xyz' },
    ])
    expect(keys).toEqual({ kind: 'new', publishable: 'sb_publishable_abc', secret: 'sb_secret_xyz' })
  })

  it('新しい形式が無ければ旧形式', () => {
    expect(pickSupabaseKeys([{ name: 'anon', api_key: 'a' }, { name: 'service_role', api_key: 's' }])).toEqual({
      kind: 'legacy',
      anon: 'a',
      serviceRole: 's',
    })
  })

  it('どちらも無ければ null', () => {
    expect(pickSupabaseKeys([])).toBeNull()
  })
})

describe('buildEnvVars / toVercelEnv', () => {
  const base = {
    supabaseUrl: 'https://r.supabase.co',
    keys: { kind: 'new' as const, publishable: 'sb_publishable_p', secret: 'sb_secret_s' },
    appUrl: 'https://a.vercel.app',
    cronSecret: 'c',
    encryptionKey: 'e',
    mailSafeAddress: 'me@example.com',
  }

  it('公開の値は config、キーは secret', () => {
    const vars = buildEnvVars(base)
    const kind = (k: string) => vars.find((v) => v.key === k)?.kind
    expect(kind('NEXT_PUBLIC_SUPABASE_URL')).toBe('config')
    expect(kind('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')).toBe('config')
    expect(kind('SUPABASE_SECRET_KEY')).toBe('secret')
    expect(kind('CRON_SECRET')).toBe('secret')
    expect(vars.find((v) => v.key === 'MAIL_SAFE_MODE')?.value).toBe('true')
  })

  it('使わない機能の変数は入れない', () => {
    const keys = buildEnvVars(base).map((v) => v.key)
    expect(keys).not.toContain('RESEND_API_KEY')
    expect(keys).not.toContain('LINE_CHANNEL_SECRET')
    expect(keys).not.toContain('AI_PROVIDER')
  })

  it('LINE ログインは ID と秘密の 2 つそろったときだけ入れる', () => {
    const only = buildEnvVars({ ...base, lineLoginChannelId: '123' }).map((v) => v.key)
    expect(only).not.toContain('LINE_LOGIN_CHANNEL_ID')
    const both = buildEnvVars({ ...base, lineLoginChannelId: '123', lineLoginChannelSecret: 's' })
    expect(both.find((v) => v.key === 'LINE_LOGIN_CHANNEL_ID')?.kind).toBe('config')
    expect(both.find((v) => v.key === 'LINE_LOGIN_CHANNEL_SECRET')?.kind).toBe('secret')
  })

  it('AI は 3 つそろったときだけ入れる', () => {
    const keys = buildEnvVars({ ...base, aiProvider: 'anthropic', aiApiKey: 'k', aiModel: 'm' }).map((v) => v.key)
    expect(keys).toEqual(expect.arrayContaining(['AI_PROVIDER', 'AI_MODEL', 'ANTHROPIC_API_KEY']))
  })

  it('NEXT_PUBLIC_ を sensitive にしない', () => {
    for (const v of toVercelEnv(buildEnvVars(base))) {
      if (v.key.startsWith('NEXT_PUBLIC_')) expect(v.type).toBe('encrypted')
      if (v.type === 'sensitive') expect(v.target).not.toContain('development')
    }
  })
})

describe('その他の部品', () => {
  it('識別子の決まり', () => {
    expect(isValidSlug('abc-1')).toBe(true)
    expect(isValidSlug('A')).toBe(false)
    expect(isValidSlug('-abc')).toBe(false)
  })

  it('文字列リテラル', () => {
    expect(sqlLiteral("a'b")).toBe("'a''b'")
    expect(sqlLiteral(null)).toBe('null')
  })

  it('ランダムな値は毎回違い、十分に長い', () => {
    const a = randomSecret()
    expect(a.length).toBeGreaterThanOrEqual(40)
    expect(a).not.toBe(randomSecret())
  })

  it('Vercel のプロジェクト名', () => {
    expect(vercelProjectName('abc')).toBe('abc-company-os')
  })

  it('公開 URL は *.vercel.app のいちばん短いもの', () => {
    expect(pickProductionDomain(['x.example.com', 'abc-company-os-team.vercel.app', 'abc-company-os.vercel.app'])).toBe(
      'abc-company-os.vercel.app',
    )
    expect(pickProductionDomain(['x.example.com'])).toBeNull()
  })

  it('確認の結果から OK でないものを拾う', () => {
    expect(
      failedChecks([
        { 確認する項目: 'テーブル', 結果: '30 個', 判定: 'OK' },
        { 確認する項目: 'RLS', 結果: '1 個漏れ', 判定: '不足' },
      ]),
    ).toEqual(['RLS: 1 個漏れ（不足）'])
  })

  it('確認の「参考」の行は問題として扱わない（構築直後の会社 0 社など）', () => {
    expect(
      failedChecks([
        { 確認する項目: 'テーブル', 結果: '30 個', 判定: 'OK' },
        { 確認する項目: '登録済みの会社', 結果: '0 社', 判定: '参考（構築の直後は 0 社）' },
      ]),
    ).toEqual([])
  })

  it('画面のプログラムの検査', () => {
    expect(inspectBundle('x sb_publishable_abc y')).toEqual({ hasPublicKey: true, secretLeaked: false })
    expect(inspectBundle('sb_secret_abcdefghijkl').secretLeaked).toBe(true)
  })
})

describe('自動化の部品', () => {
  it('公開 URL は渡したときだけ入れる', () => {
    const base = {
      supabaseUrl: 'https://r.supabase.co',
      keys: { kind: 'new' as const, publishable: 'sb_publishable_p', secret: 'sb_secret_s' },
      cronSecret: 'c',
      encryptionKey: 'e',
      mailSafeAddress: 'me@example.com',
    }
    expect(buildEnvVars(base).map((v) => v.key)).not.toContain('NEXT_PUBLIC_APP_URL')
    expect(buildEnvVars({ ...base, appUrl: 'https://a.vercel.app' }).map((v) => v.key)).toContain('NEXT_PUBLIC_APP_URL')
  })

  it('GitHub の接続先を読む', () => {
    expect(parseGithubRemote('https://github.com/kai/company-os.git')).toBe('kai/company-os')
    expect(parseGithubRemote('git@github.com:kai/company-os.git')).toBe('kai/company-os')
    expect(parseGithubRemote('https://gitlab.com/kai/x')).toBeNull()
  })

  it('友だち追加の URL', () => {
    expect(lineFriendUrl('@abc1234')).toBe('https://line.me/R/ti/p/%40abc1234')
  })

  it('リッチメニューの行き先は LIFF があれば LIFF、無ければ外部ブラウザ', () => {
    expect(lineMenuLink('/expenses/new', 'https://a.vercel.app', '123-abc')).toBe('https://liff.line.me/123-abc/expenses/new')
    expect(lineMenuLink('/expenses/new', 'https://a.vercel.app', null)).toBe(
      'https://a.vercel.app/expenses/new?openExternalBrowser=1',
    )
  })

  it('リッチメニューのボタンは画像の幅いっぱいに並ぶ', () => {
    for (const performance of [true, false]) {
      const spec = richMenuSpec({ appUrl: 'https://a.vercel.app', liffId: null, performance })
      const areas = spec.body.areas
      expect(areas).toHaveLength(2)
      expect(areas.reduce((sum, a) => sum + a.bounds.width, 0)).toBe(2500)
      expect(spec.image).toBe(performance ? 'richmenu-2-performance.png' : 'richmenu-2.png')
    }
  })

  it('実績を使う会社は「経費を申請」「実績を登録」の 2 つ（交通費は実績の登録画面で入れる）', () => {
    const withPerformance = richMenuSpec({ appUrl: 'https://a.vercel.app', liffId: '123-abc', performance: true })
    expect(withPerformance.body.areas.map((a) => a.action.label)).toEqual(['経費を申請', '実績を登録'])
    expect(withPerformance.body.areas[1]!.action.uri).toBe('https://liff.line.me/123-abc/performance/new')
    const without = richMenuSpec({ appUrl: 'https://a.vercel.app', liffId: '123-abc', performance: false })
    expect(without.body.areas.map((a) => a.action.label)).toEqual(['経費を申請', '交通費'])
  })

  it('DNS レコードを表の行にする', () => {
    const rows = formatDnsRecords('mail.example.co.jp', [
      { name: 'send', type: 'MX', value: 'feedback-smtp.ap-northeast-1.amazonses.com', priority: 10 },
    ])
    expect(rows[0]).toContain('MX')
    expect(rows[0]).toContain('（優先度 10）')
  })
})

describe('withDmarc', () => {
  it('送信元のサブドメインに DMARC（p=none）を足す', () => {
    const out = withDmarc([
      { type: 'TXT', name: 'resend._domainkey.mail', value: 'p=abc' },
      { type: 'MX', name: 'send.mail', value: 'feedback-smtp.ap-northeast-1.amazonses.com', priority: 10 },
    ])
    expect(out.at(-1)).toEqual({ type: 'TXT', name: '_dmarc.mail', value: 'v=DMARC1; p=none;' })
  })
  it('会社のドメインそのものから送る場合は _dmarc', () => {
    expect(withDmarc([{ type: 'TXT', name: 'resend._domainkey', value: 'p=abc' }]).at(-1)?.name).toBe('_dmarc')
  })
  it('すでに DMARC があれば足さない', () => {
    const recs = [
      { type: 'TXT', name: 'resend._domainkey.mail', value: 'p=abc' },
      { type: 'TXT', name: '_dmarc', value: 'v=DMARC1; p=none;' },
    ]
    expect(withDmarc(recs)).toHaveLength(2)
  })
})

describe('実績のお知らせを毎時動かす SQL（2026-10-25）', () => {
  it('構築用の SQL に、予約送信と実績のお知らせの 2 つのジョブが入っている', () => {
    const sql = deploy('enable-scheduled-sending.sql')
    expect(sql).toContain("'company-os-scheduled-invoices'")
    expect(sql).toContain("'company-os-performance-daily'")
    expect(sql).toContain("'5 * * * *'")
    expect(sql).toContain('/api/cron/performance-daily')
  })

  it('既存の環境向けの SQL は書き換える所が無く、Vault の値を使う', () => {
    const sql = deploy('enable-hourly-notices.sql')
    expect(sql).not.toContain('ここに')
    expect(sql).toContain("name = 'company_os_cron_secret'")
    expect(sql).toContain("'company-os-performance-daily'")
  })
})
