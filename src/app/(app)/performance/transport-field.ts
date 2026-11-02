import type { AuthContext } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { EXPENSE_STATUS_LABELS } from '@/modules/expenses/domain/expense'
import { performanceTransportField } from '@/modules/expenses/domain/transport'
import { getTransportForPerformance } from '@/modules/expenses/repository'

import type { TransportFieldProps } from './new/performance-form'

/**
 * 実績の登録・修正画面（明細の下）に出す交通費の欄。
 * 入力は実績と同じ画面で終わらせ、日ごとの確認・管理はカレンダーと月次集計で行う。
 * 会社設定で無効、または交通費を申請できないロールなら undefined（欄を出さない）。
 */
export async function transportFieldFor(
  context: AuthContext,
  memberId: string,
  workDate: string,
): Promise<TransportFieldProps | undefined> {
  if (!context.settings.performance_transport_input) return undefined
  if (!can(context.access, 'expense.create')) return undefined

  const { today, previous } = await getTransportForPerformance(
    context.organizationId,
    memberId,
    workDate,
  )
  const field = performanceTransportField(today, previous)
  if (field.kind === 'locked') {
    return {
      defaultAmount: '',
      defaultRoute: '',
      locked: {
        amount: field.amount,
        route: field.route,
        statusLabel: EXPENSE_STATUS_LABELS[field.status],
      },
    }
  }
  return { defaultAmount: field.defaultAmount, defaultRoute: field.defaultRoute, locked: null }
}
