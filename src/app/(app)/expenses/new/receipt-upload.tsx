'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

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
 */
export function ReceiptUpload({
  onUploaded,
  uploaded,
}: {
  onUploaded: (file: UploadedReceipt, draft: ReceiptDraft | undefined) => void
  uploaded: readonly UploadedReceipt[]
}) {
  const [state, formAction] = useActionState(async (previous: typeof UPLOAD_IDLE, formData: FormData) => {
    const result = await uploadReceipt(previous, formData)
    if (result.status === 'success' && result.file) onUploaded(result.file, result.draft)
    return result
  }, UPLOAD_IDLE)

  const [paperSize, setPaperSize] = useState<string>(DEFAULT_PAPER_SIZE)

  return (
    <div className="panel">
      <h2>領収書</h2>
      <p className="muted">
        電子帳簿保存法の保存要件を満たすか、アップロード時に確認します。
        要件を満たさない画像は受け付けません（後から撮り直せないため）。
      </p>

      <form action={formAction} className="stack">
        <div className="field">
          <label htmlFor="paper_size">書類のサイズ</label>
          <select
            id="paper_size"
            name="paper_size"
            value={paperSize}
            onChange={(event) => setPaperSize(event.target.value)}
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
          />
          <p className="hint">
            スマホの「書類スキャン」機能（iOS のメモ / Google ドライブ）を使うと、
            自動で台形補正され、適切な解像度で撮影できます。
          </p>
        </div>

        <UploadButton />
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
      {pending ? '確認しています…' : 'アップロードする'}
    </button>
  )
}
