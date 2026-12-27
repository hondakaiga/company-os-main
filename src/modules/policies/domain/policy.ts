/**
 * 社内規定（2026-12-27 利用者の指示。054・ADR 0044）。純粋関数だけ。
 *
 * 【利用者の指示】「設定などの欄に社内規定や社宅規定を PDF で保管し社員等がいつでも閲覧できるようにしたい」
 *   確かめたこと: 登録・差し替え・削除はオーナーだけ／規定ごとに見られる人を選ぶ／差し替えても古い版は残さない・通知しない
 */

export const POLICY_TITLE_MAX = 100
export const POLICY_DESCRIPTION_MAX = 500
/** バケットと DB の上限と同じ（25MB） */
export const POLICY_FILE_MAX_BYTES = 25 * 1024 * 1024

export type PolicyVisibility = 'all' | 'selected'

export const VISIBILITY_LABELS: Record<PolicyVisibility, string> = {
  all: '全員',
  selected: '選んだ人だけ',
}

export type PolicyFieldErrors = Partial<Record<'title' | 'description' | 'viewers' | 'file', string>>

export interface PolicyInput {
  title: string
  description: string
  visibility: string
  viewerIds: readonly string[]
  /** 新しく登録するときは必須。直すときは PDF を差し替えるときだけ */
  hasFile: boolean
  isNew: boolean
}

export function isVisibility(value: string): value is PolicyVisibility {
  return value === 'all' || value === 'selected'
}

/** 入力を確かめる。前後の空白は落として数える。 */
export function validatePolicy(input: PolicyInput): PolicyFieldErrors {
  const errors: PolicyFieldErrors = {}
  const title = input.title.trim()
  if (title === '') errors.title = '名前を入れてください'
  else if ([...title].length > POLICY_TITLE_MAX) errors.title = `名前は ${POLICY_TITLE_MAX} 文字までです`
  if ([...input.description.trim()].length > POLICY_DESCRIPTION_MAX) {
    errors.description = `説明は ${POLICY_DESCRIPTION_MAX} 文字までです`
  }
  if (!isVisibility(input.visibility)) errors.viewers = '見られる人を選んでください'
  else if (input.visibility === 'selected' && input.viewerIds.length === 0) {
    errors.viewers = '「選んだ人だけ」のときは、1 人以上選んでください'
  }
  if (input.isNew && !input.hasFile) errors.file = 'PDF を選んでください'
  return errors
}

/** PDF の先頭（%PDF-）か。拡張子や申告された種類は信用しない。 */
export function looksLikePdf(head: Uint8Array): boolean {
  return (
    head.length > 5 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 && head[4] === 0x2d
  )
}

/** 保存場所。先頭は会社の ID（DB の check と同じ）。名前は推測できない ID にする。 */
export function buildPolicyPath(organizationId: string, randomId: string): string {
  return `${organizationId}/${randomId}.pdf`
}

/** その会社の保存場所か（他社の場所・おかしな文字を渡されたら弾く）。 */
export function isOwnPolicyPath(organizationId: string, path: string): boolean {
  const pattern = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/
  return pattern.test(path) && path.startsWith(`${organizationId}/`)
}

/** 画面用のファイルの大きさ（1.2 MB など）。 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(Math.round((bytes / (1024 * 1024)) * 10) / 10).toFixed(1)} MB`
}
