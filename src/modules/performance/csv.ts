/**
 * 実績の CSV（純粋関数）。
 *
 * 【明細 1 件 = CSV 1 行】
 *   同じ日に 3 現場で稼働したら 3 行出る。
 *   移植元のシステムは現場・クライアントが最後のものだけ残っていたため、
 *   CSV にも内訳が出なかった。ここでは内訳をそのまま出す。
 *
 * 【「稼働なし」の日も 1 行出す】
 *   明細の列は空にする。提出したことが CSV でも確認できるようにするため。
 *   行が無いと「未提出」と区別がつかない。
 *
 * 【エスケープと BOM は共通モジュール】
 *   経費の CSV と同じ shared/domain/csv.ts を通すので、
 *   どちらかだけ文字化けする・列がずれるという状態にならない。
 */

import { csvRow, toCsvFile } from '@/modules/shared/domain/csv'

import { EXTRA_ITEMS, resolveItemSettings } from './domain/performance'
import type { ItemSettings, PerformanceCounts } from './domain/performance'

/** 会社設定が無いときの項目（MNP〜光の 6 つ） */
const DEFAULT_ITEMS = resolveItemSettings({}, EXTRA_ITEMS)

/** CSV に出す 1 明細。表示名はすべて呼び出し側で解決してから渡す。 */
export interface CsvEntryRow {
  workDate: string
  memberName: string
  worked: boolean
  carrierName: string
  siteName: string
  clientName: string
  counts: PerformanceCounts
  note: string | null
}

/** 稼働なし、または明細 0 件の日。 */
export interface CsvDayOnlyRow {
  workDate: string
  memberName: string
  worked: boolean
  note: string | null
}

/** 段の列の見出し（事業ごとの呼び名。032） */
export interface CsvLevelLabels {
  parent: string
  leaf: string
}

const DEFAULT_LEVELS: CsvLevelLabels = { parent: 'キャリア', leaf: '現場' }

/** 見出し。項目の列は事業で使う項目だけ（名前は事業の設定。030・032） */
export function csvHeader(items: ItemSettings = DEFAULT_ITEMS, levels: CsvLevelLabels = DEFAULT_LEVELS): string[] {
  return [
    '使用日',
    '氏名',
    '稼働',
    levels.parent,
    levels.leaf,
    'クライアント',
    ...items.visible.map((item) => items.labels[item]),
    '備考',
  ]
}

export const CSV_HEADER = csvHeader()

function workedLabel(worked: boolean): string {
  return worked ? '稼働あり' : '稼働なし'
}

/**
 * 実績を CSV にする。
 *
 * 行は呼び出し側が日付の昇順に並べてから渡す
 * （表計算ソフトで並べ替えずに読めるようにするため）。
 */
export function toPerformanceCsv(
  rows: ReadonlyArray<CsvEntryRow | CsvDayOnlyRow>,
  items: ItemSettings = DEFAULT_ITEMS,
  levels: CsvLevelLabels = DEFAULT_LEVELS,
): string {
  const lines: string[] = [csvRow(csvHeader(items, levels))]

  for (const row of rows) {
    if ('counts' in row) {
      lines.push(
        csvRow([
          row.workDate,
          row.memberName,
          workedLabel(row.worked),
          row.carrierName,
          row.siteName,
          row.clientName,
          ...items.visible.map((item) => row.counts[item]),
          row.note ?? '',
        ]),
      )
      continue
    }

    // 稼働なし、または稼働したが明細が無い日。
    // 明細の列を空にして、提出した事実だけを残す。
    lines.push(
      csvRow([
        row.workDate,
        row.memberName,
        workedLabel(row.worked),
        '',
        '',
        '',
        ...items.visible.map(() => ''),
        row.note ?? '',
      ]),
    )
  }

  return toCsvFile(lines)
}
