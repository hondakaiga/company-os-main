/**
 * 保存ファイル名・保存パスの組み立て（要件 6-7）。
 *
 *   {区分フォルダ} / {取引先名} / {YYYYMMDD}_{請求概要}.pdf
 *
 * 【区分は入力者に選ばせない】
 *   取引先マスタの category から、会社設定のマッピングで自動決定する。
 *   マッピングは organization_settings.file_categories に保存され、
 *   3 つ以上に増やせる。このファイルに区分名をハードコードしてはならない。
 */

/** 区分 → フォルダ名のマッピング。organization_settings.file_categories の型。 */
export type FileCategoryMap = Record<string, string>

/** マッピングに該当しない取引先を入れるフォルダ。 */
export const UNCLASSIFIED_FOLDER = '99_未分類'

/** ファイル名に使えない文字（Windows / macOS / Google Drive の和集合）。 */
const FORBIDDEN_CHARS = /[/\\:*?"<>|\u0000-\u001f]/g

/** 1 セグメントあたりの最大文字数。Drive の 255 バイト制限に余裕を持たせる。 */
const MAX_SEGMENT_LENGTH = 80

/**
 * パスの 1 セグメントとして安全な文字列に整える。
 * 使えない文字を除去し、長すぎる場合は切り詰める。
 */
export function sanitiseSegment(input: string, maxLength = MAX_SEGMENT_LENGTH): string {
  const cleaned = input
    .replace(FORBIDDEN_CHARS, '')
    .replace(/[.\s]+$/, '') // 末尾のピリオド・空白（Windows で問題になる）
    .replace(/^[.\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (cleaned === '') return '_'
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned
}

/** 取引先の区分からフォルダ名を決める。該当がなければ未分類へ。 */
export function resolveCategoryFolder(
  partnerCategory: string | null | undefined,
  categoryMap: FileCategoryMap,
): string {
  if (!partnerCategory) return UNCLASSIFIED_FOLDER
  const folder = categoryMap[partnerCategory]
  return folder ? sanitiseSegment(folder) : UNCLASSIFIED_FOLDER
}

export interface InvoiceFilePathInput {
  /** 取引先の区分（partners.category）。 */
  partnerCategory: string | null | undefined
  /** 取引先名。 */
  partnerName: string
  /** 請求日。'YYYY-MM-DD'。 */
  issueDate: string
  /** 請求概要（件名）。 */
  subject: string
  /** 区分 → フォルダ名のマッピング（会社設定）。 */
  categoryMap: FileCategoryMap
  /**
   * 同名衝突を回避するために付ける文字（時刻など。039 から請求書番号は使わない）。
   * 既存ファイルと衝突した場合にのみ渡す。
   */
  disambiguator?: string | null
}

export interface InvoiceFilePath {
  /** ['01_発行_売上', '株式会社サンプル'] のようなフォルダ階層。 */
  folders: string[]
  /** '20260827_8月分業務委託.pdf' */
  fileName: string
  /** フォルダとファイル名を '/' で連結したもの。 */
  fullPath: string
}

/**
 * メールに添付する・ダウンロードするときの請求書のファイル名（039。番号の代わり）。
 * 例: 20260827_8月分業務委託.pdf（保存するときと同じ形）
 */
export function invoiceFileName(issueDate: string, subject: string): string {
  return buildInvoiceFilePath({ partnerCategory: null, partnerName: '-', issueDate, subject, categoryMap: {} }).fileName
}

export function buildInvoiceFilePath(input: InvoiceFilePathInput): InvoiceFilePath {
  const categoryFolder = resolveCategoryFolder(input.partnerCategory, input.categoryMap)
  const partnerFolder = sanitiseSegment(input.partnerName)

  const compactDate = input.issueDate.replace(/-/g, '')
  if (!/^\d{8}$/.test(compactDate)) {
    throw new RangeError(`buildInvoiceFilePath: issueDate must be 'YYYY-MM-DD' (got ${input.issueDate})`)
  }

  const subject = sanitiseSegment(input.subject, MAX_SEGMENT_LENGTH - compactDate.length - 1)
  const suffix = input.disambiguator ? `_${sanitiseSegment(input.disambiguator)}` : ''
  const fileName = `${compactDate}_${subject}${suffix}.pdf`

  const folders = [categoryFolder, partnerFolder]
  return { folders, fileName, fullPath: [...folders, fileName].join('/') }
}
