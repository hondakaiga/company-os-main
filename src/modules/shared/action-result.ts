/**
 * Server Action の戻り値。
 *
 * 【例外を投げずに戻り値で表現する理由】
 *   入力ミスや業務ルール違反は「想定内」であり、利用者が直せるもの。
 *   例外にすると画面がエラーページに飛び、何を直せばよいか分からなくなる。
 *
 *   DB 障害やバグなど「想定外」のものだけ例外を投げる。
 */

export interface ActionResult {
  status: 'idle' | 'success' | 'error'
  /** 利用者向けのメッセージ。何をすればよいかが分かる日本語にすること。 */
  message?: string
  /** 項目ごとのエラー。キーはフォームの name。 */
  fieldErrors?: Record<string, string>
}

export const IDLE: ActionResult = { status: 'idle' }

export function success(message: string): ActionResult {
  return { status: 'success', message }
}

export function failure(message: string, fieldErrors?: Record<string, string>): ActionResult {
  return fieldErrors ? { status: 'error', message, fieldErrors } : { status: 'error', message }
}

/** Zod の検証エラーを項目ごとのメッセージに変換する。 */
export function fieldErrorsFromZod(issues: readonly { path: PropertyKey[]; message: string }[]): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const issue of issues) {
    const key = issue.path.map(String).join('.')
    if (key !== '' && !(key in errors)) errors[key] = issue.message
  }
  return errors
}
