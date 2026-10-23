/**
 * 実績の型とラベル（純粋関数）。
 *
 * 【ここに業務の語彙を集める】
 *   実績項目は MNP・新規・UP・クレカ・でんき・光の 6 つと、追加用の枠 4 つ（extra1〜4。030）。
 *   項目の名前と使う／使わないは会社設定（performance_item_labels / performance_items_hidden）で変えられる。
 *   どのキャリアでどの項目を使うかはキャリアマスタが持つ。
 *   項目の呼び名・並び順・どれが生産性の分子に入るかは、すべてこのファイルで決める。
 *
 * 【会社固有の値は持たない】
 *   キャリア名・現場名・クライアント名は DB のマスタから来る。
 *   ここに書いてよいのは業種共通の語彙（項目名）だけ。
 */

/** 実績項目のキー。DB の列名（<key>_count）と対応する。 */
export const PERFORMANCE_ITEMS = [
  'mnp',
  'new',
  'up',
  'card',
  'denki',
  'hikari',
  'extra1',
  'extra2',
  'extra3',
  'extra4',
] as const
export type PerformanceItem = (typeof PERFORMANCE_ITEMS)[number]

/** 追加用の枠（030）。会社設定で名前を付けて「使う」にしたものだけが出る。 */
export const EXTRA_ITEMS: readonly PerformanceItem[] = ['extra1', 'extra2', 'extra3', 'extra4']

/** 画面とCSVの見出しの既定値。会社設定 performance_item_labels で変えられる。 */
export const PERFORMANCE_ITEM_LABELS: Record<PerformanceItem, string> = {
  mnp: 'MNP',
  new: '新規',
  up: 'UP',
  card: 'クレカ',
  denki: 'でんき',
  hikari: '光',
  extra1: '追加項目1',
  extra2: '追加項目2',
  extra3: '追加項目3',
  extra4: '追加項目4',
}

/** 会社ごとの項目の名前と、使う項目（並び順）。 */
export interface ItemSettings {
  labels: Record<PerformanceItem, string>
  /** 使う項目（画面に出す順）。少なくとも 1 つ */
  visible: PerformanceItem[]
}

/**
 * 会社設定から、項目の名前と使う項目を決める。
 *
 * @param overrides 会社設定 performance_item_labels（項目 → 名前）。空欄は既定の名前
 * @param hidden    会社設定 performance_items_hidden（使わない項目）
 */
export function resolveItemSettings(
  overrides: Readonly<Record<string, string>>,
  hidden: readonly string[],
): ItemSettings {
  const labels = { ...PERFORMANCE_ITEM_LABELS }
  for (const item of PERFORMANCE_ITEMS) {
    const name = overrides[item]?.trim()
    if (name !== undefined && name !== '') labels[item] = name
  }
  const visible = PERFORMANCE_ITEMS.filter((item) => !hidden.includes(item))
  return { labels, visible: visible.length > 0 ? visible : ['mnp'] }
}

/**
 * 生産性（All）の分子に入る項目。
 *
 * 【ここだけで決める理由】
 *   移植元のシステムは画面によって「MNP + 新規 + UP」で計算している箇所があり、
 *   同じ「生産性」という言葉が別の数字を指していた。
 *   分子の定義を 1 か所に閉じ込めることで、画面・CSV・集計がずれない。
 *   UP・クレカ・でんき・光は件数としては集計するが、分子には入れない。
 */
export const PRODUCTIVITY_ITEMS: readonly PerformanceItem[] = ['mnp', 'new']

/** 生産性（MNP のみ）の分子に入る項目。 */
export const MNP_PRODUCTIVITY_ITEMS: readonly PerformanceItem[] = ['mnp']

/**
 * 「案件数」に入る項目。
 *
 * 【生産性の分子とは別物】
 *   生産性は MNP + 新規、案件数は MNP + 新規 + UP。
 *   同じ画面に並ぶのに範囲が違うため、定数を分けて取り違えを防ぐ。
 *   クレカ・でんき・光は件数としては集計するが、案件数には入れない
 *   （移植元の全体サマリー・キャリア別タブの定義に合わせた。2026-10-06 に先方へ照会して確定）。
 */
export const CASE_COUNT_ITEMS: readonly PerformanceItem[] = ['mnp', 'new', 'up']

export function itemLabel(item: PerformanceItem): string {
  return PERFORMANCE_ITEM_LABELS[item]
}

export function isPerformanceItem(value: unknown): value is PerformanceItem {
  return typeof value === 'string' && (PERFORMANCE_ITEMS as readonly string[]).includes(value)
}

/** 実績項目ごとの件数。 */
export type PerformanceCounts = Record<PerformanceItem, number>

export const ZERO_COUNTS: PerformanceCounts = Object.fromEntries(
  PERFORMANCE_ITEMS.map((item) => [item, 0]),
) as PerformanceCounts

/** 件数をすべて足す。 */
export function addCounts(a: PerformanceCounts, b: PerformanceCounts): PerformanceCounts {
  return Object.fromEntries(
    PERFORMANCE_ITEMS.map((item) => [item, a[item] + b[item]]),
  ) as PerformanceCounts
}

/** 件数の合計が 0 か（「稼働したが成果なし」の判定に使う）。 */
export function isEmptyCounts(counts: PerformanceCounts): boolean {
  return PERFORMANCE_ITEMS.every((item) => counts[item] === 0)
}

/**
 * キャリアがどの項目を使うか。
 * DB の performance_carriers の uses_* 列に対応する。
 */
export type CarrierItemUsage = Record<PerformanceItem, boolean>

/** そのキャリアで入力させる項目だけを並び順で返す。 */
export function usedItems(usage: CarrierItemUsage): PerformanceItem[] {
  return PERFORMANCE_ITEMS.filter((item) => usage[item])
}

/**
 * 稼働の状態。
 *
 * 移植元では worked = false を送っても未提出と区別できなかった。
 * レコードの有無と worked で 3 つを区別する。
 */
export type WorkedState = 'not_submitted' | 'submitted_not_worked' | 'submitted_worked'

export const WORKED_STATE_LABELS: Record<WorkedState, string> = {
  not_submitted: '未提出',
  submitted_not_worked: '稼働なし',
  submitted_worked: '稼働あり',
}

/**
 * 状態に対応する badge の色。
 * 色の決定もドメイン層に置く（画面に色を書かないため）。
 */
export function workedStateTone(state: WorkedState): 'orange' | 'green' | 'none' {
  switch (state) {
    case 'not_submitted':
      return 'orange'
    case 'submitted_worked':
      return 'green'
    // 稼働なしは「提出済み」だが成果はない。緑にすると稼働ありと見分けにくいので灰色。
    case 'submitted_not_worked':
      return 'none'
  }
}

/**
 * DB 関数が返す失敗理由を、利用者が次に何をすればよいか分かる日本語にする。
 *
 * 【なぜ理由コードで受け取るか】
 *   DB 側のメッセージをそのまま出すと英語の技術的な文になる。
 *   コードで受け取って、文言はこのファイルで決める。
 */
export function performanceReasonMessage(reason: string): string {
  switch (reason) {
    case 'member_not_found':
      return '対象のメンバーが見つかりません。'
    case 'not_a_member':
      return 'この会社のメンバーではありません。'
    case 'insufficient_role':
      return 'この操作を行う権限がありません。'
    case 'not_own_record':
      return '他の人の実績は管理者のみ登録・修正できます。'
    case 'date_required':
      return '使用日を入力してください。'
    case 'worked_required':
      return '稼働あり／なしを選んでください。'
    case 'future_date':
      return '未来の日付は登録できません。'
    case 'submit_window_closed':
      return '3 日より前の実績は管理者のみ登録できます。管理者に依頼してください。'
    case 'edit_window_closed':
      return '登録済みの実績を修正できるのは当日のみです。過去の分は管理者に依頼してください。'
    case 'day_not_found':
      return '対象の実績が見つかりません。すでに削除された可能性があります。'
    case 'duplicate_day':
      return 'この日の実績はすでに登録されています。既存の記録を編集してください。'
    case 'identity_change_not_allowed':
      return '登録済みの実績の日付と担当者は変更できません。削除して登録し直してください。'
    case 'entries_invalid':
      return '実績の明細を読み取れませんでした。入力をご確認ください。'
    case 'entries_without_work':
      return '「稼働なし」で登録する場合、実績の明細は入力できません。'
    case 'too_many_entries':
      return '1 日に登録できる明細は 50 件までです。'
    case 'carrier_not_found':
      return 'キャリアが見つかりません。選び直してください。'
    case 'site_not_found':
      return '現場が見つかりません。選び直してください。'
    case 'site_carrier_mismatch':
      return '選んだ現場とキャリアが一致していません。現場を選び直してください。'
    case 'client_not_found':
      return 'クライアントが見つかりません。一覧に無い場合は管理者に追加を依頼してください。'
    case 'client_required':
      return 'クライアントを選んでください。'
    case 'count_invalid':
      return '件数は数字で入力してください。'
    case 'count_out_of_range':
      return '件数は 0 〜 999 の範囲で入力してください。'
    case 'item_not_used_by_carrier':
      return 'そのキャリアでは扱わない項目に件数が入っています。'
    case 'weekdays_required':
      return '提出対象にする場合は、曜日を 1 つ以上選んでください。対象から外す場合は「提出対象」のチェックを外してください。'
    case 'is_required_required':
      return 'この日を「対象」にするか「対象外」にするかを選んでください。'
    case 'exception_not_found':
      return 'この日の個別設定は見つかりません。すでに取り消された可能性があります。'
    default:
      return '登録できませんでした。入力をご確認ください。'
  }
}
