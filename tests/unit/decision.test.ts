import { describe, expect, it } from 'vitest'

import {
  APPROVAL_ACTION_LABELS,
  DECISION_REASONS,
  describeDecisionReason,
  describeDecisionSuccess,
  isApprovalAction,
  isDecisionReason,
} from '@/modules/approvals/domain/decision'

describe('isApprovalAction', () => {
  it('承認・差戻し・却下のみを受け入れる', () => {
    expect(isApprovalAction('approved')).toBe(true)
    expect(isApprovalAction('returned')).toBe(true)
    expect(isApprovalAction('rejected')).toBe(true)
  })

  it('それ以外を拒否する', () => {
    expect(isApprovalAction('settled')).toBe(false)
    expect(isApprovalAction('')).toBe(false)
    expect(isApprovalAction(null)).toBe(false)
  })
})

describe('describeDecisionReason: 次に何をすればよいか伝える', () => {
  it('すべての理由に説明がある', () => {
    for (const reason of DECISION_REASONS) {
      const message = describeDecisionReason(reason)
      expect(message.length).toBeGreaterThan(10)
    }
  })

  it('権限不足は必要なロールを伝える', () => {
    expect(describeDecisionReason('insufficient_role')).toContain('オーナー')
  })

  it('自己承認は代替手段を伝える', () => {
    const message = describeDecisionReason('self_approval')
    expect(message).toContain('他の管理者')
    expect(message).toContain('会社設定')
  })

  it('差戻しのコメント必須は理由を伝える', () => {
    expect(describeDecisionReason('comment_required')).toContain('何を直せばよいか')
  })

  it('処理済みの場合は現在の状態を示し、画面更新を促す', () => {
    const withStatus = describeDecisionReason('not_pending', '承認済み（返金待ち）')
    expect(withStatus).toContain('承認済み（返金待ち）')
    expect(withStatus).toContain('画面を更新')

    // 状態が分からない場合でも案内できる
    expect(describeDecisionReason('not_pending')).toContain('画面を更新')
  })
})

describe('isDecisionReason', () => {
  it('既知の理由だけを受け入れる', () => {
    expect(isDecisionReason('self_approval')).toBe(true)
    expect(isDecisionReason('unknown_reason')).toBe(false)
  })
})

describe('describeDecisionSuccess', () => {
  it('承認は「まだ返金されていない」ことを明示する', () => {
    // approved と settled の分離が本モジュールの中心価値（要件 5-1）
    const message = describeDecisionSuccess('approved', 14280, '山田太郎')

    expect(message).toContain('14,280 円')
    expect(message).toContain('山田太郎')
    expect(message).toContain('まだ返金されていません')
  })

  it('差戻しは再申請できることを伝える', () => {
    expect(describeDecisionSuccess('returned', 5000, '山田太郎')).toContain('再申請')
  })

  it('却下は再申請できないことを伝える', () => {
    expect(describeDecisionSuccess('rejected', 5000, '山田太郎')).toContain('再申請できません')
  })

  it('金額を 3 桁区切りで表示する', () => {
    expect(describeDecisionSuccess('approved', 1234567, '山田')).toContain('1,234,567 円')
  })
})

describe('APPROVAL_ACTION_LABELS', () => {
  it('すべての操作に日本語の表示名がある', () => {
    expect(APPROVAL_ACTION_LABELS.approved).toBe('承認')
    expect(APPROVAL_ACTION_LABELS.returned).toBe('差戻し')
    expect(APPROVAL_ACTION_LABELS.rejected).toBe('却下')
  })
})
