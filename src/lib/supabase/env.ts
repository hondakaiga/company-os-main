/**
 * Supabase の接続情報を読む。
 *
 * 【キーの新旧を両方受け付ける】
 *   Supabase は API キーの名前と形式を切り替えた。権限は 1 対 1 で対応する。
 *
 *     旧 anon         (JWT)  →  新 publishable  (sb_publishable_...)   RLS が効く
 *     旧 service_role (JWT)  →  新 secret       (sb_secret_...)        RLS を迂回する
 *
 *   旧キーは 2026 年末に廃止予定。ただし、すでに稼働している顧客の環境を
 *   その日に壊さないため、新しい名前を優先しつつ古い名前も読む。
 *   顧客は自分の都合のよいときに環境変数を入れ替えればよい。
 *
 * 【NEXT_PUBLIC_ を動的に読んではならない】
 *   Next.js は NEXT_PUBLIC_ で始まる環境変数を、ビルド時に**文字列として埋め込む**。
 *   置換されるのは process.env.NEXT_PUBLIC_XXX という形の記述だけで、
 *   process.env[name] のような動的な参照は置換されず、ブラウザでは undefined になる。
 *   そのためここでは必ず直接書く。関数でまとめるのは構わない（置換は文字列単位のため）。
 */

/**
 * 空文字を「未設定」として扱う。
 *
 * 【なぜ必要か】
 *   Vercel は .env.example から変数名を読み取り、値が空のまま環境変数を作る。
 *   その状態で ?? を使うと、空文字は null ではないため新しい名前が「設定済み」と
 *   判定され、実際に値の入っている古い名前へ落ちてこない。
 *   結果として、設定してあるのに動かないという分かりにくい状態になる。
 *
 *   trim も行う。貼り付け時に前後の改行や空白が混ざることが実際にある。
 */
function clean(value: string | undefined): string | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/** ブラウザにも出てよい値。RLS が前提なので公開されても問題ない。 */
const URL_VALUE = clean(process.env.NEXT_PUBLIC_SUPABASE_URL)

const PUBLISHABLE_VALUE =
  clean(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
  ?? clean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)

/** 設定されていれば URL、なければ null。middleware のように落としたくない場所で使う。 */
export function supabaseUrlOrNull(): string | null {
  return URL_VALUE
}

export function publishableKeyOrNull(): string | null {
  return PUBLISHABLE_VALUE
}

export function supabaseUrl(): string {
  const value = supabaseUrlOrNull()
  if (value === null) {
    throw new Error('環境変数 NEXT_PUBLIC_SUPABASE_URL が設定されていません')
  }
  return value
}

export function publishableKey(): string {
  const value = publishableKeyOrNull()
  if (value === null) {
    throw new Error(
      '公開キーが設定されていません。'
        + ' NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY（sb_publishable_ で始まる値）を設定してください。'
        + ' 旧形式を使う場合は NEXT_PUBLIC_SUPABASE_ANON_KEY でも構いません。',
    )
  }
  return value
}

/**
 * RLS を迂回するキー。**サーバー以外で読んではならない。**
 *
 * 値を持ち回さないよう、呼ばれたときに読む。
 * NEXT_PUBLIC_ が付かないため、ブラウザ向けのバンドルには最初から含まれない。
 */
export function secretKey(): string {
  const value = clean(process.env.SUPABASE_SECRET_KEY) ?? clean(process.env.SUPABASE_SERVICE_ROLE_KEY)

  if (value === null) {
    throw new Error(
      '秘密キーが設定されていません。'
        + ' SUPABASE_SECRET_KEY（sb_secret_ で始まる値）をサーバー環境にのみ設定してください。'
        + ' 旧形式を使う場合は SUPABASE_SERVICE_ROLE_KEY でも構いません。',
    )
  }

  return value
}
