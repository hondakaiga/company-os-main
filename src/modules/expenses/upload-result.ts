/**
 * 領収書アップロードの結果型。
 *
 * 【actions.ts と分けている理由】
 *   'use server' を付けたファイルは async 関数しかエクスポートできない。
 *   型と定数はここに置く。
 */

/** AI が読み取った下書き。人間が確認して確定する。 */
export interface ReceiptDraft {
  usedOn: string | null
  merchant: string | null
  amount: number | null
  taxRateType: string | null
  /** 会社の勘定科目に対応づいた場合のみ。 */
  categoryId: string | null
  categoryName: string | null
  confidence: number
  /** 「要確認」の表示文言。 */
  reviewMessages: string[]
  /** ai_reviews の id。申請確定時に人間の確定値を紐付ける。 */
  reviewId: string | null
}

export interface UploadedReceipt {
  fileId: string
  thumbnailFileId: string | null
  fileName: string
  widthPx: number | null
  heightPx: number | null
  effectiveDpi: number | null
}

export interface UploadReceiptResult {
  status: 'idle' | 'success' | 'error'
  message?: string
  /** 拒否理由。撮り直しの手がかりになるよう、すべて返す。 */
  violations?: string[]
  file?: UploadedReceipt
  /** AI 読取の結果。AI が未設定・失敗の場合は undefined。 */
  draft?: ReceiptDraft
}

export const UPLOAD_IDLE: UploadReceiptResult = { status: 'idle' }
