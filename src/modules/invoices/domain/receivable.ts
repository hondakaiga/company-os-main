/**
 * 未入金の判定と集計（純粋関数）。
 *
 * 【ここに置く理由】
 *   「期日を過ぎているか」「何日滞留しているか」「取引先ごとにいくら残っているか」は
 *   すべて計算であって、画面でも CSV でも同じ答えでなければならない。
 *   JSX の中で書くと、一覧と合計で条件がずれても誰も気づけない。
 *
 * 【日付は文字列のまま比べる】
 *   'YYYY-MM-DD' は辞書順と時系列が一致する。Date に変換すると、
 *   実行環境のタイムゾーンによって 1 日ずれる事故が起きる。
 *   「今日」は呼び出し側が JST で求めて引数で渡す（ドメイン層は Date.now を使わない）。
 *
 * 【金額は円の整数のまま】
 *   足し算と引き算しかしないので割り算の端数は出ない。
 */

/**
 * 期日の何日前から「まもなく期日」と表示するか。
 *
 * 受領請求書（支払う側）の DUE_SOON_DAYS と同じ 7 日にそろえている。
 * 片方だけ変えると、同じ画面構成なのに警告の出方が違うことになる。
 */
export const DUE_SOON_DAYS = 7

/** 未入金 1 件分。ビュー v_invoice_receivables の 1 行に対応する。 */
export interface Receivable {
  invoiceId: string
  /** 034〜038 の間に送った請求書だけが持つ番号（039 から付けない） */
  invoiceNumber: string | null
  partnerId: string
  /** 請求した時点の宛名（取引先マスタを直しても変わらない）。 */
  partnerName: string
  subject: string
  issueDate: string
  dueDate: string
  /** 請求額（税込）。 */
  total: number
  /** 入金済みの合計（取り消した分は含まない）。 */
  paidTotal: number
  /** 未入金額。total - paidTotal。 */
  outstanding: number
  lastPaidOn: string | null
  paymentCount: number
}

export type ReceivableState =
  /** 支払期日を過ぎていて、まだ残っている */
  | 'overdue'
  /** 期日までもう少し */
  | 'due_soon'
  /** 期日まで余裕がある */
  | 'open'
  /** 全額入金済み */
  | 'paid'

export const RECEIVABLE_STATE_LABELS: Record<ReceivableState, string> = {
  overdue: '期日超過',
  due_soon: 'まもなく期日',
  open: '入金待ち',
  paid: '入金済み',
}

export function receivableStateTone(state: ReceivableState): 'red' | 'orange' | 'blue' | 'green' {
  switch (state) {
    case 'overdue':
      return 'red'
    case 'due_soon':
      return 'orange'
    case 'open':
      return 'blue'
    case 'paid':
      return 'green'
  }
}

/** 'YYYY-MM-DD' に日数を足す。UTC で計算するのでタイムゾーンの影響を受けない。 */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

/** 2 つの日付の差（日数）。後 - 前。 */
export function daysBetween(from: string, to: string): number {
  const parse = (value: string): number => {
    const [year, month, day] = value.split('-').map(Number) as [number, number, number]
    return Date.UTC(year, month - 1, day)
  }
  return Math.round((parse(to) - parse(from)) / 86_400_000)
}

export function receivableState(receivable: Receivable, today: string): ReceivableState {
  if (receivable.outstanding <= 0) return 'paid'
  if (receivable.dueDate < today) return 'overdue'
  return receivable.dueDate <= addDays(today, DUE_SOON_DAYS) ? 'due_soon' : 'open'
}

/**
 * 滞留の区分（エイジング）。
 *
 * 【なぜ区分に分けるか】
 *   未入金の合計だけでは「忘れられているのか、まだ期日前なのか」が分からない。
 *   超過した日数で分けると、催促の優先順位がそのまま並ぶ。
 *   区切りは経理で広く使われる 30 日単位にそろえている。
 */
export const AGING_BUCKETS = ['not_due', 'd1_30', 'd31_60', 'd61_plus'] as const
export type AgingBucket = (typeof AGING_BUCKETS)[number]

export const AGING_BUCKET_LABELS: Record<AgingBucket, string> = {
  not_due: '期日前',
  d1_30: '1〜30 日超過',
  d31_60: '31〜60 日超過',
  d61_plus: '61 日以上超過',
}

export function agingBucket(dueDate: string, today: string): AgingBucket {
  const overdueDays = daysBetween(dueDate, today)
  if (overdueDays <= 0) return 'not_due'
  if (overdueDays <= 30) return 'd1_30'
  if (overdueDays <= 60) return 'd31_60'
  return 'd61_plus'
}

/** 取引先ごとの滞留。 */
export interface PartnerReceivable {
  partnerId: string
  partnerName: string
  outstanding: number
  invoiceCount: number
  overdueOutstanding: number
  overdueCount: number
  /** いちばん古い支払期日（残っているものの中で）。 */
  oldestDueDate: string
  /** いちばん古いものが何日超過しているか。期日前なら 0。 */
  oldestOverdueDays: number
}

export interface ReceivableSummary {
  /** 未入金が残っている請求書だけ。期日の古い順。 */
  open: Receivable[]
  outstandingTotal: number
  outstandingCount: number
  overdueTotal: number
  overdueCount: number
  dueSoonTotal: number
  dueSoonCount: number
  /** 滞留の区分ごとの金額と件数。 */
  aging: Record<AgingBucket, { amount: number; count: number }>
  /** 取引先ごと。滞留額の大きい順。 */
  byPartner: PartnerReceivable[]
}

function emptyAging(): Record<AgingBucket, { amount: number; count: number }> {
  return {
    not_due: { amount: 0, count: 0 },
    d1_30: { amount: 0, count: 0 },
    d31_60: { amount: 0, count: 0 },
    d61_plus: { amount: 0, count: 0 },
  }
}

/**
 * 未入金をまとめる。
 *
 * @param receivables 送信済み請求書の一覧（入金済みのものを含んでよい）
 * @param today       JST の今日（'YYYY-MM-DD'）
 *
 * 入金済みのものは open にも合計にも入らない。
 * 「請求した合計」は別の数字なので、ここでは扱わない。
 */
export function summariseReceivables(
  receivables: readonly Receivable[],
  today: string,
): ReceivableSummary {
  const open = receivables
    .filter((item) => item.outstanding > 0)
    // 期日の早い順。同じ期日なら請求日、請求概要の順（番号は付けないので使わない。039）
    .sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.issueDate.localeCompare(b.issueDate) ||
        a.subject.localeCompare(b.subject, 'ja'),
    )

  const aging = emptyAging()
  const partners = new Map<string, PartnerReceivable>()

  let outstandingTotal = 0
  let overdueTotal = 0
  let overdueCount = 0
  let dueSoonTotal = 0
  let dueSoonCount = 0

  for (const item of open) {
    const state = receivableState(item, today)
    const bucket = aging[agingBucket(item.dueDate, today)]

    outstandingTotal += item.outstanding
    bucket.amount += item.outstanding
    bucket.count += 1

    if (state === 'overdue') {
      overdueTotal += item.outstanding
      overdueCount += 1
    } else if (state === 'due_soon') {
      dueSoonTotal += item.outstanding
      dueSoonCount += 1
    }

    const existing = partners.get(item.partnerId)
    if (existing === undefined) {
      partners.set(item.partnerId, {
        partnerId: item.partnerId,
        partnerName: item.partnerName,
        outstanding: item.outstanding,
        invoiceCount: 1,
        overdueOutstanding: state === 'overdue' ? item.outstanding : 0,
        overdueCount: state === 'overdue' ? 1 : 0,
        oldestDueDate: item.dueDate,
        oldestOverdueDays: Math.max(0, daysBetween(item.dueDate, today)),
      })
      continue
    }

    existing.outstanding += item.outstanding
    existing.invoiceCount += 1
    if (state === 'overdue') {
      existing.overdueOutstanding += item.outstanding
      existing.overdueCount += 1
    }
    if (item.dueDate < existing.oldestDueDate) {
      existing.oldestDueDate = item.dueDate
      existing.oldestOverdueDays = Math.max(0, daysBetween(item.dueDate, today))
    }
  }

  const byPartner = [...partners.values()].sort((a, b) => b.outstanding - a.outstanding)

  return {
    open,
    outstandingTotal,
    outstandingCount: open.length,
    overdueTotal,
    overdueCount,
    dueSoonTotal,
    dueSoonCount,
    aging,
    byPartner,
  }
}
