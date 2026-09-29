/**
 * 会社設定の「区画ごとの保存」が、他の区画を消さないことの検査。
 *
 * 会社設定の画面は 7 つの区画に分かれ、保存ボタンも区画ごとにある。
 * 検証に使う organizationSettingsSchema.partial() は、渡されなかった項目にも
 * .default() の値を入れて返すため、検証結果をそのまま保存すると
 * 「会社情報を保存したらメール設定が消える」という事故になる（実際に起きた）。
 */

import { describe, expect, it } from 'vitest'

import { organizationSettingsSchema, pickProvidedSettings } from '@/modules/organizations/settings'

describe('会社設定の保存対象', () => {
  const companyInfo = {
    invoice_registration_number: 'T1234567890123',
    postal_code: '100-0001',
    address: '東京都千代田区千代田1-1',
    tel: '03-0000-0000',
    contact_email: 'info@example.com',
  }

  it('検証結果には渡していない項目まで含まれる（この性質が事故の原因）', () => {
    const parsed = organizationSettingsSchema.partial().safeParse(companyInfo)
    expect(parsed.success).toBe(true)
    if (!parsed.success) return

    // 渡していない mail_from_address まで入ってくる
    expect(Object.keys(parsed.data).length).toBeGreaterThan(Object.keys(companyInfo).length)
    expect('mail_from_address' in parsed.data).toBe(true)
  })

  it('保存対象は、その画面が送ってきた項目だけに絞られる', () => {
    const parsed = organizationSettingsSchema.partial().safeParse(companyInfo)
    if (!parsed.success) throw new Error('検証に失敗しました')

    const values = pickProvidedSettings(companyInfo, parsed.data)

    expect(Object.keys(values).sort()).toEqual(Object.keys(companyInfo).sort())
    expect(values.invoice_registration_number).toBe('T1234567890123')
    // 他の区画の項目は保存対象に入らない = 上書きされない
    expect('mail_from_address' in values).toBe(false)
    expect('tax_round' in values).toBe(false)
    expect('invoice_number_prefix' in values).toBe(false)
  })

  it('空欄は null として保存対象に残る（未設定に戻せる）', () => {
    const input = { mail_from_address: null, mail_from_name: null }
    const parsed = organizationSettingsSchema.partial().safeParse(input)
    if (!parsed.success) throw new Error('検証に失敗しました')

    const values = pickProvidedSettings(input, parsed.data)
    expect(Object.keys(values).sort()).toEqual(['mail_from_address', 'mail_from_name'])
    expect(values.mail_from_address).toBeNull()
  })
})
