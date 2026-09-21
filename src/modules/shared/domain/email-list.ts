/**
 * メールアドレスの並び（CC など）を読む（純粋関数）。
 *
 * GAS 版の customers シートでは CC を「a@x.jp,b@y.jp」とカンマ区切りで書いていた。
 * 画面では カンマ・読点・全角カンマ・改行・空白 のどれで区切っても受け付ける。
 */

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export type EmailListResult = { ok: true; emails: string[] } | { ok: false; invalid: string[] }

export function parseEmailList(text: string | null | undefined): EmailListResult {
  const parts = String(text ?? '')
    .split(/[,，、;\s]+/)
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== '')

  const invalid = parts.filter((part) => !EMAIL.test(part))
  if (invalid.length > 0) return { ok: false, invalid }

  return { ok: true, emails: [...new Set(parts)] }
}

export function isEmail(value: string): boolean {
  return EMAIL.test(value.trim())
}
