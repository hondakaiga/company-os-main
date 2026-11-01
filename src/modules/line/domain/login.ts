/**
 * LINE でのログインの判定（純粋関数）。ADR 0014。
 *
 * 【誰が LINE でログインできるか】
 *   通知の連携（6 桁コード）を済ませた人だけ。
 *   連携は「ログインしている本人」（Google かメールのコードで本人確認済み）が、
 *   自分の LINE からコードを送らないと成立しない。
 *   つまり LINE のユーザー ID とメンバーの対応は、本人がそのアカウントと LINE の両方を
 *   持っていることを確かめたうえで作られている。ログインではそれを使う。
 *
 *   LINE のユーザー ID だけを頼りに新しいメンバーを作ることはしない。
 *   入口が増えても「管理者が登録した人だけが入れる」（要件 4-1）は崩さない。
 *
 * 【この判定を純粋関数にしている理由】
 *   「誰が入れるか」は最も間違えたくない判定なので、
 *   DB もネットワークも介さずに全パターンをテストできる形にしておく（access.ts と同じ）。
 */

/** LINE のユーザー ID に紐付いているメンバーの候補（組織ごとに最大 1 件）。 */
export interface LineLoginCandidate {
  organizationId: string
  memberId: string
  /** line_accounts.status */
  lineStatus: 'pending' | 'linked' | 'unlinked' | 'blocked'
  /** メンバーが利用中か（停止・削除されていないか） */
  memberActive: boolean
  /** メンバーがログイン済みの Supabase ユーザー。招待だけで未ログインなら null */
  userId: string | null
  organizationActive: boolean
  /** 会社設定 line_login_enabled */
  lineLoginEnabled: boolean
}

export type LineLoginRefusal =
  /** この LINE はどのメンバーにも連携されていない */
  | 'not_linked'
  /** 連携はあるが、その会社で LINE ログインが無効 */
  | 'disabled'
  /** メンバーが停止されている、または会社が無効 */
  | 'inactive'
  /** 複数の会社で別々の人に連携されていて、誰としてログインさせるか決められない */
  | 'ambiguous'

export type LineLoginDecision =
  | { allowed: true; userId: string; organizationId: string; memberId: string }
  | { allowed: false; reason: LineLoginRefusal }

/**
 * 候補からログインさせる相手を決める。
 *
 * - 連携が生きているもの（linked / blocked）だけを見る。
 *   blocked は「公式アカウントをブロックした」だけで、LINE とメンバーの対応は正しいまま。
 *   通知が届かなくなるだけで、本人であることは変わらない。
 *   unlinked / pending は対応が無いので数えない（解除した瞬間にログインもできなくなる）。
 * - 会社で LINE ログインが有効なものだけを見る。
 * - 停止中のメンバー・無効な会社は除く。
 * - 残った候補の Supabase ユーザーが 1 人に決まるときだけ許可する。
 *   同じ人が複数の会社にいる場合（同じ Google アカウント）は、その人としてログインさせてよい。
 *   別々の人に決まる場合は、取り違えを避けるため断る。
 */
export function decideLineLogin(candidates: readonly LineLoginCandidate[]): LineLoginDecision {
  const linked = candidates.filter(
    (candidate) => candidate.lineStatus === 'linked' || candidate.lineStatus === 'blocked',
  )
  if (linked.length === 0) return { allowed: false, reason: 'not_linked' }

  const enabled = linked.filter((candidate) => candidate.lineLoginEnabled)
  if (enabled.length === 0) return { allowed: false, reason: 'disabled' }

  const usable = enabled.filter(
    (candidate) => candidate.memberActive && candidate.organizationActive && candidate.userId !== null,
  )
  if (usable.length === 0) return { allowed: false, reason: 'inactive' }

  const userIds = new Set(usable.map((candidate) => candidate.userId))
  if (userIds.size > 1) return { allowed: false, reason: 'ambiguous' }

  const chosen = usable[0]!
  return {
    allowed: true,
    userId: chosen.userId!,
    organizationId: chosen.organizationId,
    memberId: chosen.memberId,
  }
}

/** 断った理由を、本人が次に何をすればよいか分かる日本語にする。 */
export function lineLoginRefusalMessage(reason: LineLoginRefusal | 'invalid_token' | 'not_configured'): string {
  switch (reason) {
    case 'not_linked':
      return (
        'この LINE はまだアプリと連携されていません。' +
        '最初の 1 回だけ、Safari や Chrome でアプリを開いてメールアドレスでログインし、' +
        '設定 →「LINE 連携」で連携してください。次からは LINE でログインできます。'
      )
    case 'disabled':
      return 'この会社では LINE でのログインが有効になっていません。メールアドレスでログインしてください。'
    case 'inactive':
      return 'このアカウントの利用は停止されています。管理者にお問い合わせください。'
    case 'ambiguous':
      return (
        'この LINE は複数の会社で別々の人に連携されているため、LINE ではログインできません。' +
        'メールアドレスでログインしてください。'
      )
    case 'invalid_token':
      return 'LINE の確認に失敗しました。もう一度お試しください。繰り返す場合は管理者にお問い合わせください。'
    case 'not_configured':
      return 'LINE でのログインはまだ準備中です。メールアドレスでログインしてください。'
  }
}

/** LINE が確かめた ID トークンの中身のうち、こちらでも確かめる部分。 */
export interface VerifiedIdTokenClaims {
  iss: string
  sub: string
  aud: string
  exp: number
  nonce?: string | undefined
  /** LINE の表示名（scope に profile があるとき）。連携の画面に「LINE「◯◯」に届きます」と出すために使う */
  name?: string | undefined
}

export const LINE_ID_TOKEN_ISSUER = 'https://access.line.me'

/**
 * LINE の検証 API が返した中身を、念のためこちらでも確かめる。
 *
 * 検証 API は署名・発行者・期限・宛先（aud）・nonce を確かめたうえで返すが、
 * 応答の取り違え（別のチャネルの ID を渡した等）があっても気づけるよう、二重に見る。
 * ログインの入口なので、ここは疑い深くしておく。
 *
 * @param nowSeconds 現在時刻（UNIX 秒）。ドメイン層は時計に触れないので引数で受け取る
 */
export function checkIdTokenClaims(
  claims: VerifiedIdTokenClaims,
  expected: { channelId: string; nonce: string | null; nowSeconds: number },
): { ok: true; lineUserId: string } | { ok: false; problem: string } {
  if (claims.iss !== LINE_ID_TOKEN_ISSUER) return { ok: false, problem: 'issuer' }
  if (claims.aud !== expected.channelId) return { ok: false, problem: 'audience' }
  if (claims.exp <= expected.nowSeconds) return { ok: false, problem: 'expired' }
  if (expected.nonce !== null && claims.nonce !== expected.nonce) return { ok: false, problem: 'nonce' }
  // LINE のユーザー ID は U で始まる 33 文字
  if (!/^U[0-9a-f]{32}$/.test(claims.sub)) return { ok: false, problem: 'subject' }
  return { ok: true, lineUserId: claims.sub }
}

/**
 * ログイン後に移る先を、同じサイトの中のパスに限る。
 *
 * 外のサイトへ飛ばせると、正規のログイン画面を踏み台にした詐欺に使われる
 * （オープンリダイレクト）。`//evil.example` も外のサイトになるので弾く。
 */
export function safeNextPath(next: string | null | undefined): string {
  if (next === null || next === undefined || next === '') return '/'
  // 改行・タブなどの制御文字と「\」は、URL として読むときに消えたり「/」に読み替えられたりして、
  // 「/<タブ>/evil.example」が「//evil.example」（外のサイト）になる。含むものはすべて断る（2026-11-01）
  if (/[\u0000-\u001f\u007f\\]/.test(next)) return '/'
  if (!next.startsWith('/') || next.startsWith('//')) return '/'
  // 最後に、実際に URL として読んで同じサイトの中に収まるかを確かめ、パス・問い合わせ・# だけを返す
  try {
    const base = 'https://app.invalid'
    const url = new URL(next, base)
    if (url.origin !== base) return '/'
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return '/'
  }
}

/**
 * LIFF の URL の後ろに付けたパスから、ログイン後に開く画面を決める。
 *
 * リッチメニューに `https://liff.line.me/<LIFF ID>/expenses/new` と書くと、
 * LIFF は `/liff/<組織>/expenses/new` を開く。後ろの `expenses/new` が行き先になる。
 * 何も付いていなければホーム。
 */
export function liffTargetPath(rest: readonly string[] | undefined, search: string): string {
  const segments = (rest ?? []).filter((segment) => segment !== '' && segment !== '.' && segment !== '..')
  const path = `/${segments.map((segment) => encodeURIComponent(decodeSafe(segment))).join('/')}`
  // LIFF が付ける liff.state 等の管理用パラメータは持ち越さない
  const params = new URLSearchParams(search)
  for (const key of [...params.keys()]) {
    if (key.startsWith('liff.') || key === 'code' || key === 'state') params.delete(key)
  }
  const query = params.toString()
  // 行き先が LIFF の入口そのもの（/liff/…）だと、入口 → 行き先 → 入口 … と戻り続けるのでホームにする
  if (path === '/liff' || path.startsWith('/liff/')) return '/'
  return safeNextPath(query === '' ? path : `${path}?${query}`)
}

/**
 * LINE がリッチメニューの URL を開くとき、最初に入口（/liff/<組織>）を `?liff.state=/performance/new` の形で開く。
 * その liff.state から、最終的に開く画面を決める（ログイン済みなら、LIFF の読み込みを待たずにそこへ移るため）。
 * 読めない値はホームにする。
 */
export function liffStateTarget(state: string): string {
  const decoded = decodeSafe(state)
  if (!decoded.startsWith('/')) return '/'
  const [path = '/', ...rest] = decoded.split('?')
  return liffTargetPath(path.split('/'), rest.join('?'))
}

function decodeSafe(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}
