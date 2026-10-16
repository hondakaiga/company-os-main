/**
 * このアプリの公開 URL（https://xxx.vercel.app）を決める。
 *
 * 【なぜ環境変数だけに頼らないか】
 *   公開 URL は、Vercel に最初に公開するまで確定しない（名前が空いていなければ別の名前になる）。
 *   NEXT_PUBLIC_APP_URL だけで決めると、確定した URL を入れ直してもう一度作り直す必要があった。
 *   Vercel は本番の URL を VERCEL_PROJECT_PRODUCTION_URL（https:// なし）として渡すので、
 *   NEXT_PUBLIC_APP_URL が無いときはそれを使う。独自ドメインを付けた場合もそちらに変わる。
 *
 * 優先順: NEXT_PUBLIC_APP_URL（明示）→ VERCEL_PROJECT_PRODUCTION_URL → null
 */
export function resolveAppUrl(env: Readonly<Record<string, string | undefined>>): string | null {
  const explicit = env['NEXT_PUBLIC_APP_URL']?.trim()
  if (explicit) return explicit.replace(/\/+$/, '')
  const production = env['VERCEL_PROJECT_PRODUCTION_URL']?.trim()
  if (production) return `https://${production.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`
  return null
}
