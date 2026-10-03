import { describe, expect, it } from 'vitest'

import {
  canTransition,
  collectWarnings,
  EXPENSE_STATUSES,
  isEditableByPayer,
  isSettleable,
  isUnsettled,
  MAX_EXPENSE_AMOUNT,
  resolveUsedOn,
  validateExpense,
  type ExpenseInput,
  type ExpenseStatus,
} from '@/modules/expenses/domain/expense'

function input(overrides: Partial<ExpenseInput> = {}): ExpenseInput {
  return {
    payerMemberId: 'member-1',
    payerNameOther: null,
    usedOn: '2026-09-01',
    categoryId: 'category-1',
    amount: 14_280,
    taxRateType: 'rate_10',
    paymentMethod: 'personal_advance',
    description: '新幹線',
    partnerId: null,
    partnerNameRaw: 'JR東海',
    hasReceipt: true,
    note: null,
    receiptFileIds: ['file-1'],
    ...overrides,
  }
}

/**
 * 検査の既定。
 *
 * categoryRequired は会社設定で変わる。
 * - true  … 勘定科目として扱う会社。分類は必須
 * - false … 既定。分類は「用途」という任意の項目で、未選択は要確認にしない
 */
const NORMAL = { categoryIsUnknown: false, categoryRequired: true }

describe('validateExpense: 正常系', () => {
  it('正しい入力を受け入れる', () => {
    const result = validateExpense(input(), NORMAL)

    expect(result.ok).toBe(true)
    expect(result.warnings).toEqual([])
  })

  it('使用日が空欄でも受け入れる（申請日を使う）', () => {
    expect(validateExpense(input({ usedOn: null }), NORMAL).ok).toBe(true)
  })
})

describe('validateExpense: 立替者', () => {
  it('立替者が未選択なら拒否する', () => {
    const result = validateExpense(input({ payerMemberId: null, payerNameOther: null }), NORMAL)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.map((error) => error.field)).toContain('payerMemberId')
  })

  it('メンバーと「その他」の両方は指定できない', () => {
    const result = validateExpense(
      input({ payerMemberId: 'member-1', payerNameOther: '山田' }),
      NORMAL,
    )

    expect(result.ok).toBe(false)
  })

  it('「その他」の立替者は個人立替にできない（振込先を特定できないため）', () => {
    const result = validateExpense(
      input({ payerMemberId: null, payerNameOther: '取引先の田中さん', paymentMethod: 'personal_advance' }),
      NORMAL,
    )

    expect(result.ok).toBe(false)
    if (result.ok) return

    const error = result.errors.find((item) => item.field === 'paymentMethod')
    expect(error?.message).toContain('精算できない')
  })

  it('「その他」の立替者でも法人カード・現金なら記帳できる', () => {
    expect(
      validateExpense(
        input({ payerMemberId: null, payerNameOther: '取引先の田中さん', paymentMethod: 'corporate_card' }),
        NORMAL,
      ).ok,
    ).toBe(true)

    expect(
      validateExpense(
        input({ payerMemberId: null, payerNameOther: '取引先の田中さん', paymentMethod: 'petty_cash' }),
        NORMAL,
      ).ok,
    ).toBe(true)
  })
})

describe('validateExpense: 金額', () => {
  it('未入力を拒否する', () => {
    expect(validateExpense(input({ amount: null }), NORMAL).ok).toBe(false)
  })

  it('0 円以下を拒否する', () => {
    expect(validateExpense(input({ amount: 0 }), NORMAL).ok).toBe(false)
    expect(validateExpense(input({ amount: -100 }), NORMAL).ok).toBe(false)
  })

  it('1 円は受け入れる（境界値）', () => {
    expect(validateExpense(input({ amount: 1 }), NORMAL).ok).toBe(true)
  })

  it('小数を拒否する', () => {
    expect(validateExpense(input({ amount: 100.5 }), NORMAL).ok).toBe(false)
  })

  it('上限ちょうどは受け入れ、超えたら拒否する（桁の打ち間違い対策）', () => {
    expect(validateExpense(input({ amount: MAX_EXPENSE_AMOUNT }), NORMAL).ok).toBe(true)

    const result = validateExpense(input({ amount: MAX_EXPENSE_AMOUNT + 1 }), NORMAL)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.find((e) => e.field === 'amount')?.message).toContain('桁')
  })
})

describe('validateExpense: 必須項目', () => {
  it('勘定科目・税率・支払方法・内容が必須', () => {
    const result = validateExpense(
      input({ categoryId: null, taxRateType: null, paymentMethod: null, description: '  ' }),
      NORMAL,
    )

    expect(result.ok).toBe(false)
    if (result.ok) return

    const fields = result.errors.map((error) => error.field)
    expect(fields).toContain('categoryId')
    expect(fields).toContain('taxRateType')
    expect(fields).toContain('paymentMethod')
    expect(fields).toContain('description')
  })

  it('用途として扱う会社では分類は必須にならない', () => {
    const result = validateExpense(input({ categoryId: null }), {
      categoryIsUnknown: false,
      categoryRequired: false,
    })

    expect(result.ok).toBe(true)
  })

  it('使用日の形式が不正なら拒否する', () => {
    expect(validateExpense(input({ usedOn: '2026/09/01' }), NORMAL).ok).toBe(false)
  })

  it('税率が必須のエラーメッセージは「不明」を選べることを伝える', () => {
    const result = validateExpense(input({ taxRateType: null }), NORMAL)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.find((e) => e.field === 'taxRateType')?.message).toContain('不明')
  })
})

describe('collectWarnings: 入力者を止めずに可視化する（要件 5-3 / 5-7）', () => {
  it('税率「不明」は警告になるがエラーにはならない', () => {
    const result = validateExpense(input({ taxRateType: 'unknown' }), NORMAL)

    expect(result.ok).toBe(true)
    expect(result.warnings.map((w) => w.code)).toContain('tax_rate_unknown')
  })

  it('勘定科目「わからない」は警告になるがエラーにはならない', () => {
    const result = validateExpense(input(), { categoryIsUnknown: true, categoryRequired: true })

    expect(result.ok).toBe(true)
    expect(result.warnings.map((w) => w.code)).toContain('category_unknown')
  })

  it('用途として扱う会社では、分類が未選択でも要確認にしない', () => {
    // 任意の項目なので、未選択を要確認にすると全件が要確認になり、
    // 本当に見るべきもの（領収書なし・税率不明）が埋もれる
    const result = validateExpense(input({ categoryId: null }), {
      categoryIsUnknown: true,
      categoryRequired: false,
    })

    expect(result.ok).toBe(true)
    expect(result.warnings.map((w) => w.code)).not.toContain('category_unknown')
  })

  it('領収書「なし」は警告になるがエラーにはならない', () => {
    const result = validateExpense(input({ hasReceipt: false, receiptFileIds: [] }), NORMAL)

    expect(result.ok).toBe(true)
    expect(result.warnings.map((w) => w.code)).toContain('no_receipt')
  })

  it('領収書「あり」なのにファイルが無い場合は別の警告を出す', () => {
    const result = validateExpense(input({ hasReceipt: true, receiptFileIds: [] }), NORMAL)

    expect(result.ok).toBe(true)
    expect(result.warnings.map((w) => w.code)).toContain('no_receipt_file')
  })

  it('領収書「なし」のときはファイル未添付の警告を重ねない', () => {
    const warnings = collectWarnings(input({ hasReceipt: false, receiptFileIds: [] }), NORMAL)

    expect(warnings.map((w) => w.code)).toContain('no_receipt')
    expect(warnings.map((w) => w.code)).not.toContain('no_receipt_file')
  })

  it('要確認が重なってもすべて返す', () => {
    const result = validateExpense(
      input({ taxRateType: 'unknown', hasReceipt: false, receiptFileIds: [] }),
      { categoryIsUnknown: true, categoryRequired: true },
    )

    expect(result.ok).toBe(true)
    expect(result.warnings).toHaveLength(3)
  })
})

describe('ステータス遷移', () => {
  it('要件 5-4 の遷移を許可する', () => {
    expect(canTransition('draft', 'submitted')).toBe(true)
    expect(canTransition('submitted', 'approved')).toBe(true)
    expect(canTransition('submitted', 'returned')).toBe(true)
    expect(canTransition('submitted', 'rejected')).toBe(true)
    expect(canTransition('returned', 'submitted')).toBe(true)
    expect(canTransition('approved', 'settled')).toBe(true)
  })

  it('承認を飛ばして精算済みにできない', () => {
    expect(canTransition('draft', 'settled')).toBe(false)
    expect(canTransition('submitted', 'settled')).toBe(false)
  })

  it('精算済みは終端（取消は逆仕訳で表現する）', () => {
    for (const status of EXPENSE_STATUSES) {
      expect(canTransition('settled', status)).toBe(false)
    }
  })

  it('却下も終端', () => {
    for (const status of EXPENSE_STATUSES) {
      expect(canTransition('rejected', status)).toBe(false)
    }
  })

  it('申請者が編集できるのは下書きと差戻しだけ', () => {
    expect(isEditableByPayer('draft')).toBe(true)
    expect(isEditableByPayer('returned')).toBe(true)

    const locked: ExpenseStatus[] = ['submitted', 'approved', 'awaiting_settlement', 'settled', 'rejected']
    for (const status of locked) {
      expect(isEditableByPayer(status)).toBe(false)
    }
  })
})

describe('isUnsettled: 本モジュールの中心指標（要件 5-1）', () => {
  it('個人立替の承認済みは未精算', () => {
    expect(isUnsettled('approved', 'personal_advance')).toBe(true)
    expect(isUnsettled('awaiting_settlement', 'personal_advance')).toBe(true)
  })

  it('精算済みは未精算ではない', () => {
    expect(isUnsettled('settled', 'personal_advance')).toBe(false)
  })

  it('承認前は未精算ではない', () => {
    expect(isUnsettled('draft', 'personal_advance')).toBe(false)
    expect(isUnsettled('submitted', 'personal_advance')).toBe(false)
  })

  it('法人カード・現金は承認済みでも未精算にならない（記帳のみ）', () => {
    expect(isUnsettled('approved', 'corporate_card')).toBe(false)
    expect(isUnsettled('approved', 'petty_cash')).toBe(false)
  })
})

describe('isSettleable: 精算対象は個人立替のみ（要件 5-3）', () => {
  it('個人立替のみ true', () => {
    expect(isSettleable('personal_advance')).toBe(true)
    expect(isSettleable('corporate_card')).toBe(false)
    expect(isSettleable('petty_cash')).toBe(false)
  })
})

describe('resolveUsedOn', () => {
  it('使用日が空欄なら申請日を使う（要件 5-3）', () => {
    expect(resolveUsedOn(null, '2026-09-06')).toBe('2026-09-06')
    expect(resolveUsedOn('2026-08-01', '2026-09-06')).toBe('2026-08-01')
  })
})
