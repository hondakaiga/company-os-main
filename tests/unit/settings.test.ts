import { describe, expect, it } from 'vitest'

import {
  defaultOrganizationSettings,
  parseOrganizationSettings,
  toSettingRows,
} from '@/modules/organizations/settings'

describe('parseOrganizationSettings', () => {
  it('行が無ければすべて既定値になる', () => {
    const { settings, warnings } = parseOrganizationSettings([])

    expect(warnings).toEqual([])
    expect(settings.tax_round).toBe('round')
    expect(settings.mail_from_name).toBeNull()
    expect(settings.timezone).toBe('Asia/Tokyo')
    expect(settings.allow_self_approval).toBe(false)
  })

  it('既定値は中立な値であり、特定の会社に寄せていない', () => {
    // Vertex の tax_round = 'ceil' は seed で投入する値であって既定値ではない。
    // ここが 'ceil' になっていたら、実質的なハードコードになっている。
    expect(defaultOrganizationSettings().tax_round).toBe('round')
    expect(defaultOrganizationSettings().mail_from_name).toBeNull()
  })

  it('DB の値で既定値を上書きする', () => {
    const { settings } = parseOrganizationSettings([
      { key: 'tax_round', value: 'ceil' },
      { key: 'mail_from_name', value: 'Vertex 経理' },
      { key: 'invoice_registration_number', value: 'T1270001009095' },
    ])

    expect(settings.tax_round).toBe('ceil')
    expect(settings.mail_from_name).toBe('Vertex 経理')
    expect(settings.invoice_registration_number).toBe('T1270001009095')
  })

  it('未知の key は無視する（新しい設定が古いコードを壊さない）', () => {
    const { settings, warnings } = parseOrganizationSettings([
      { key: 'a_setting_from_the_future', value: 123 },
      { key: 'tax_round', value: 'floor' },
    ])

    expect(warnings).toEqual([])
    expect(settings.tax_round).toBe('floor')
  })

  it('不正な値は既定値へフォールバックし、警告を返す', () => {
    const { settings, warnings } = parseOrganizationSettings([
      { key: 'tax_round', value: 'invalid_mode' },
      { key: 'mail_from_name', value: 'Vertex 経理' },
    ])

    expect(settings.tax_round).toBe('round')
    expect(settings.mail_from_name).toBe('Vertex 経理') // 壊れた 1 件で全体が落ちない
    expect(warnings.join('\n')).toContain('tax_round')
  })

  it('登録番号の形式を検証する（T + 13 桁）', () => {
    const ok = parseOrganizationSettings([{ key: 'invoice_registration_number', value: 'T1270001009095' }])
    expect(ok.warnings).toEqual([])

    const ng = parseOrganizationSettings([{ key: 'invoice_registration_number', value: '1270001009095' }])
    expect(ng.settings.invoice_registration_number).toBeNull()
    expect(ng.warnings).toHaveLength(1)
  })

  it('配列・オブジェクト型の設定を扱える', () => {
    const { settings } = parseOrganizationSettings([
      { key: 'mail_bcc', value: ['keiri@example.co.jp'] },
      { key: 'file_categories', value: { 売上: '01_発行_売上' } },
      { key: 'allowed_email_domains', value: ['example.co.jp'] },
    ])

    expect(settings.mail_bcc).toEqual(['keiri@example.co.jp'])
    expect(settings.file_categories).toEqual({ 売上: '01_発行_売上' })
    expect(settings.allowed_email_domains).toEqual(['example.co.jp'])
  })

  it('月次集計メールの送信日は 1-28 に制限する', () => {
    expect(parseOrganizationSettings([{ key: 'monthly_report_day', value: 31 }]).settings.monthly_report_day).toBe(1)
    expect(parseOrganizationSettings([{ key: 'monthly_report_day', value: 15 }]).settings.monthly_report_day).toBe(15)
  })
})

describe('toSettingRows', () => {
  it('保存用の行に変換できる', () => {
    expect(toSettingRows({ tax_round: 'ceil', mail_from_name: 'Vertex 経理' })).toEqual([
      { key: 'tax_round', value: 'ceil' },
      { key: 'mail_from_name', value: 'Vertex 経理' },
    ])
  })
})

describe('実績の全体で事業をまとめて見るタブの名前', () => {
  it('既定は「全事業」で、会社ごとに変えられる', () => {
    expect(defaultOrganizationSettings().performance_overview_label).toBe('全事業')
    const { settings } = parseOrganizationSettings([{ key: 'performance_overview_label', value: 'グループ全体' }])
    expect(settings.performance_overview_label).toBe('グループ全体')
  })
})

describe('契約機能（2026-10-26）', () => {
  it('契約機能はすべて既定でオフ（会社が契約したものだけ、開発側がオンにする）', async () => {
    const { CONTRACT_FEATURES } = await import('@/modules/organizations/contract-features')
    const defaults = defaultOrganizationSettings() as unknown as Record<string, unknown>
    expect(CONTRACT_FEATURES.length).toBeGreaterThan(0)
    for (const feature of CONTRACT_FEATURES) {
      expect(defaults[feature.key], feature.key).toBe(false)
    }
  })

  it('給与の自動計算は DB の値でオンにできる', () => {
    const { settings } = parseOrganizationSettings([{ key: 'payroll_auto_calc_enabled', value: true }])
    expect(settings.payroll_auto_calc_enabled).toBe(true)
  })
})
