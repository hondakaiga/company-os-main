/**
 * 交通費の検証と組み立て（純粋関数）。
 *
 * 【入力画面と DB で同じ規則を持つ】
 *   最終的な判定は app.save_transport_expenses が行う（SQL を直に叩いても抜けない）。
 *   ただし DB まで行って弾かれると、画面に出せるのは理由コードだけになる。
 *   どの日のどの欄が悪いのかを示すため、同じ規則をここにも置く。
 *
 * 【金額は円の整数】
 *   実費をその都度入れる運用。往復かどうかは金額に効かせず、根拠として残すだけ。
 *   「往復なら 2 倍」にすると、片道だけ割引がある区間で合わなくなる。
 */

/** 1 日ぶんの交通費。 */
export interface TransportRow {
  /** 'YYYY-MM-DD' */
  usedOn: string
  /** 円。0 なら「その日は入れない（既にあれば取り消す）」。 */
  amount: number
  /** 現場マスタの id。選ばなければ null。 */
  siteId: string | null
  /** 行き先。現場を選んだときは画面側で名前が入る。 */
  destination: string | null
  /** 区間（例: 新宿〜町田）。 */
  route: string | null
  roundTrip: boolean
}

/** 1 日の上限。桁の打ち間違いを止めるための値で、法律上の上限ではない。 */
export const MAX_TRANSPORT_AMOUNT = 100_000

/**
 * 領収書が無くても帳簿だけで仕入税額控除が認められる上限（公共交通機関特例）。
 *
 * これを超える交通費は領収書が要る。止めはしないが、入力時に注意を出す。
 * 税法の値であって会社ごとの設定ではないため、ここに定数として置く。
 */
export const RECEIPT_REQUIRED_OVER = 30_000

export interface TransportIssue {
  usedOn: string
  field: 'amount' | 'destination'
  message: string
}

export interface TransportWarning {
  usedOn: string
  message: string
}

export interface TransportCheck {
  /** 保存してよい行（金額が 1 円以上のもの）。 */
  rows: TransportRow[]
  /** 取り消される行（金額が 0 のもの）。 */
  clearing: TransportRow[]
  issues: TransportIssue[]
  warnings: TransportWarning[]
}

/**
 * 画面から受け取った 1 か月ぶんを検証する。
 *
 * 金額が 0 の行は「入れない日」であって誤りではない。
 * ただし行き先だけ書いて金額を忘れた行は、入れ忘れとして拾う。
 */
export function checkTransportRows(rows: readonly TransportRow[]): TransportCheck {
  const issues: TransportIssue[] = []
  const warnings: TransportWarning[] = []
  const saving: TransportRow[] = []
  const clearing: TransportRow[] = []
  const seen = new Set<string>()

  for (const row of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.usedOn)) {
      issues.push({ usedOn: row.usedOn, field: 'amount', message: '日付が正しくありません。' })
      continue
    }

    // 同じ日が 2 行あると、どちらが正しいか決められない
    if (seen.has(row.usedOn)) {
      issues.push({
        usedOn: row.usedOn,
        field: 'amount',
        message: '同じ日が 2 行あります。1 日 1 行にまとめてください。',
      })
      continue
    }
    seen.add(row.usedOn)

    const hasDetail =
      row.siteId !== null ||
      (row.destination !== null && row.destination !== '') ||
      (row.route !== null && row.route !== '')

    if (row.amount <= 0) {
      // 行き先だけ書いて金額を忘れた日は、入れ忘れとして拾う
      if (hasDetail) {
        issues.push({
          usedOn: row.usedOn,
          field: 'amount',
          message: '行き先を入れた日は、金額も入れてください。',
        })
        continue
      }
      clearing.push(row)
      continue
    }

    if (!Number.isSafeInteger(row.amount)) {
      issues.push({ usedOn: row.usedOn, field: 'amount', message: '金額は整数で入力してください。' })
      continue
    }

    if (row.amount > MAX_TRANSPORT_AMOUNT) {
      issues.push({
        usedOn: row.usedOn,
        field: 'amount',
        message: `1 日の交通費が ${MAX_TRANSPORT_AMOUNT.toLocaleString('ja-JP')} 円を超えています。桁を確かめてください。`,
      })
      continue
    }

    if (!hasDetail) {
      issues.push({
        usedOn: row.usedOn,
        field: 'destination',
        message: '行き先か区間のどちらかを入れてください（金額の根拠として残します）。',
      })
      continue
    }

    if (row.amount > RECEIPT_REQUIRED_OVER) {
      warnings.push({
        usedOn: row.usedOn,
        message: `${RECEIPT_REQUIRED_OVER.toLocaleString('ja-JP')} 円を超える交通費は領収書が必要です。経費の画面から領収書を添えて申請してください。`,
      })
    }

    saving.push(row)
  }

  return { rows: saving, clearing, issues, warnings }
}

/** その月の合計（保存される行だけ）。 */
export function transportTotal(rows: readonly TransportRow[]): number {
  return rows.reduce((sum, row) => sum + (row.amount > 0 ? row.amount : 0), 0)
}

/** 行き先の表示名。現場を選んでいればその名前、無ければ区間。 */
export function describeTransport(row: {
  destination: string | null
  route: string | null
}): string {
  if (row.destination !== null && row.destination !== '') return row.destination
  if (row.route !== null && row.route !== '') return row.route
  return '—'
}
