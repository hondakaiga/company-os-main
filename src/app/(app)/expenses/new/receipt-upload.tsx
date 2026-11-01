'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { useStoredValue, writeStored } from '@/lib/stored-value'

import { uploadReceipt } from '@/modules/expenses/actions'
import { UPLOAD_IDLE, type ReceiptDraft, type UploadedReceipt } from '@/modules/expenses/upload-result'
import { DEFAULT_PAPER_SIZE, PAPER_SIZES } from '@/modules/files/domain/image-requirements'

/**
 * 領収書のアップロード。
 *
 * 【申請フォームと分けている理由】
 *   フォームの検証で弾かれるたびに画像を選び直すのは苦痛なので、
 *   領収書は先に預かってしまう。フォームは file_id だけを持つ。
 *
 * 【書類サイズを選ばせる理由】
 *   解像度は 1 インチあたりの画素数なので、書類の物理サイズが分からないと
 *   判定できない。同じ 1000px でも A4 なら不足、名刺なら十分になる。
 *   選んだサイズは端末に覚えておき、次から最初に選ばれているようにする（2026-11-01）。
 *
 * 【選んだらすぐ送る】（2026-11-01）
 *   以前は写真を選んだ後に「アップロードする」を押す必要があり、押し忘れて申請すると
 *   領収書が付かないまま申請されていた。いまは選んだ時点で送る。
 *   送っている間は、申請のボタンを押せないようにする（onBusy）。
 */
const PAPER_SIZE_KEY = 'rakumy.receiptPaperSize'

export function ReceiptUpload({
  onUploaded,
  onBusy,
  uploaded,
}: {
  onUploaded: (file: UploadedReceipt, draft: ReceiptDraft | undefined) => void
  /** 送っている間 true。申請のボタンを止めるために使う */
  onBusy?: (busy: boolean) => void
  uploaded: readonly UploadedReceipt[]
}) {
  const [state, formAction, uploading] = useActionState(async (previous: typeof UPLOAD_IDLE, formData: FormData) => {
    const result = await uploadReceipt(previous, formData)
    if (result.status === 'success' && result.file) onUploaded(result.file, result.draft)
    return result
  }, UPLOAD_IDLE)

  // 前に選んだサイズ（端末に覚えたもの）。選び直すまではそれを使う
  const storedSize = useStoredValue(PAPER_SIZE_KEY, DEFAULT_PAPER_SIZE, (value) => value in PAPER_SIZES)
  const [chosenSize, setPaperSize] = useState<string | null>(null)
  const paperSize = chosenSize ?? storedSize
  const formRef = useRef<HTMLFormElement>(null)

  useEffect(() => {
    onBusy?.(uploading)
  }, [uploading, onBusy])

  return (
    <div className="panel">
      <h2>領収書</h2>
      <p className="muted">
        電子帳簿保存法の保存要件を満たすか、アップロード時に確認します。
        要件を満たさない画像は受け付けません（後から撮り直せないため）。
      </p>

      <form ref={formRef} data-action-status={state.status} action={formAction} className="stack">
        <div className="field">
          <label htmlFor="paper_size">書類のサイズ</label>
          <select
            id="paper_size"
            name="paper_size"
            value={paperSize}
            onChange={(event) => {
              setPaperSize(event.target.value)
              writeStored(PAPER_SIZE_KEY, event.target.value)
            }}
          >
            {Object.entries(PAPER_SIZES).map(([key, size]) => (
              <option key={key} value={key}>
                {size.label}
              </option>
            ))}
          </select>
          <p className="hint">
            解像度の判定に使います。実際の領収書に近いサイズを選んでください。
          </p>
        </div>

        <div className="field">
          <label htmlFor="receipt">ファイル</label>
          <input
            id="receipt"
            name="receipt"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/tiff,application/pdf"
            required
            // 選んだらすぐ送る。送り終わると React が欄を空に戻すので、続けて別の写真も選べる
            onChange={(event) => {
              const form = formRef.current
              if (form === null || event.target.files === null || event.target.files.length === 0) return
              // requestSubmit が無い古いブラウザ（iOS 15 以前など）では、送信の出来事を直接起こす
              if (typeof form.requestSubmit === 'function') form.requestSubmit()
              else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
            }}
          />
          <p className="hint">
            写真やファイルを選ぶと、すぐに送って確かめます。
            スマホの「書類スキャン」機能（iOS のメモ / Google ドライブ）を使うと、
            自動で台形補正され、適切な解像度で撮影できます。
          </p>
        </div>

        {uploading ? (
          <p className="muted" role="status">
            確認しています…（日付と金額を読み取っています）
          </p>
        ) : (
          state.status === 'error' && <UploadButton />
        )}
      </form>

      {state.status === 'error' && (
        <div className="notice error" role="alert">
          <p style={{ margin: 0 }}>{state.message}</p>
          {state.violations !== undefined && state.violations.length > 0 && (
            <ul style={{ marginBottom: 0 }}>
              {state.violations.map((violation) => (
                <li key={violation}>{violation}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {uploaded.length > 0 && (
        <>
          <h3 style={{ fontSize: '0.95rem', marginBottom: 4 }}>
            添付済み（{uploaded.length} 件）
          </h3>
          <ul className="uploaded-list">
            {uploaded.map((file) => (
              <li key={file.fileId}>
                <strong>{file.fileName}</strong>
                {file.widthPx !== null && file.heightPx !== null && (
                  <span className="muted">
                    {' '}
                    {file.widthPx}×{file.heightPx}px
                    {file.effectiveDpi !== null && ` / 約 ${file.effectiveDpi}dpi`}
                  </span>
                )}
                <input type="hidden" form="expense-form" name="receipt_file_id" value={file.fileId} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function UploadButton() {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '確認しています…' : 'もう一度送る'}
    </button>
  )
}
