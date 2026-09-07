/**
 * 領収書アップロードの結果型。
 *
 * 【actions.ts と分けている理由】
 *   'use server' を付けたファイルは async 関数しかエクスポートできない。
 *   型と定数はここに置く。
 */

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
}

export const UPLOAD_IDLE: UploadReceiptResult = { status: 'idle' }
