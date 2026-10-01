/**
 * 振込先口座の入力検査の確認。
 *
 * 振込先は間違えても画面にエラーが出ない種類の誤りで、
 * 「振り込めない請求書」を出してから相手に指摘されて気づくことになる。
 * 通帳の書き方（全角・ハイフン）をこちらで直すことと、
 * 必須項目が欠けたまま保存されないことを、ここで固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  accountTypeLabel,
  checkBankAccount,
  describeBankAccount,
  isAccountType,
  normaliseAccountNumber,
} from '@/modules/bank-accounts/domain/bank-account'

const VALID = {
  label: 'メイン口座',
  bankName: 'さくら銀行',
  bankBranch: '一番支店',
  accountType: 'ordinary',
  accountNumber: '1234567',
  accountHolder: 'カ）サンプル',
}

describe('normaliseAccountNumber', () => {
  it('全角数字を半角にする', () => {
    expect(normaliseAccountNumber('１２３４５６７')).toBe('1234567')
  })

  it('ハイフン・空白を取り除く', () => {
    expect(normaliseAccountNumber(' 123-4567 ')).toBe('1234567')
  })

  it('数字が無ければ空になる', () => {
    expect(normaliseAccountNumber('ふつう')).toBe('')
  })
})

describe('accountTypeLabel', () => {
  it('普通・当座を日本語にする', () => {
    expect(accountTypeLabel('ordinary')).toBe('普通')
    expect(accountTypeLabel('checking')).toBe('当座')
  })

  it('未設定・未知の値は null', () => {
    expect(accountTypeLabel(null)).toBeNull()
    expect(accountTypeLabel('savings')).toBeNull()
  })

  it('isAccountType は普通・当座だけを通す', () => {
    expect(isAccountType('ordinary')).toBe(true)
    expect(isAccountType('savings')).toBe(false)
    expect(isAccountType(null)).toBe(false)
  })
})

describe('checkBankAccount', () => {
  it('正しい入力を受け付け、口座番号を整える', () => {
    const result = checkBankAccount({ ...VALID, accountNumber: '１２３-４５６７' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.values.accountNumber).toBe('1234567')
      expect(result.values.accountType).toBe('ordinary')
    }
  })

  it('前後の空白は落とす', () => {
    const result = checkBankAccount({ ...VALID, label: '  メイン口座  ', accountHolder: ' カ）サンプル ' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.values.label).toBe('メイン口座')
      expect(result.values.accountHolder).toBe('カ）サンプル')
    }
  })

  it.each([
    ['label', { label: '' }],
    ['bank_name', { bankName: '  ' }],
    ['bank_branch', { bankBranch: '' }],
    ['account_holder', { accountHolder: '' }],
    ['account_number', { accountNumber: 'ふつう' }],
    ['account_type', { accountType: 'savings' }],
  ])('%s が欠けていれば保存させない', (field, patch) => {
    const result = checkBankAccount({ ...VALID, ...patch })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(Object.keys(result.fieldErrors)).toContain(field)
  })

  it('誤りは 1 つ目で止めず、すべて返す', () => {
    const result = checkBankAccount({
      label: '',
      bankName: '',
      bankBranch: '',
      accountType: '',
      accountNumber: '',
      accountHolder: '',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(Object.keys(result.fieldErrors)).toHaveLength(6)
  })

  it('10 桁を超える口座番号は受け付けない', () => {
    const result = checkBankAccount({ ...VALID, accountNumber: '12345678901' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.fieldErrors['account_number']).toContain('10 桁')
  })
})

describe('describeBankAccount', () => {
  it('1 行の表記にする', () => {
    expect(
      describeBankAccount({
        bankName: 'さくら銀行',
        bankBranch: '一番支店',
        accountType: 'checking',
        accountNumber: '1234567',
      }),
    ).toBe('さくら銀行 一番支店 当座 1234567')
  })

  it('欠けている部分は詰めて表示する', () => {
    expect(
      describeBankAccount({ bankName: 'さくら銀行', bankBranch: '', accountType: '', accountNumber: '1234567' }),
    ).toBe('さくら銀行 1234567')
  })
})
