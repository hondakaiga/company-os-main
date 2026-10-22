/**
 * メールアドレスとコードでのログインの判定（純粋関数）。ADR 0016。
 *
 * 【流れ】
 *   1. ログイン画面でメールアドレスを入れて「コードを送る」を押す
 *   2. 登録済みで利用中のメンバーなら、会社のメール（Resend）で 6 桁のコードを送る
 *   3. 届いたコードを入れると、そのメンバーの Supabase ユーザーとしてログインする
 *
 * 【誰が入れるか】
 *   管理者がメンバーとして登録したアドレスの持ち主だけ（要件 4-1 は崩さない）。
 *   コードはそのアドレスにしか届かないので、コードを入れられたことが
 *   「そのアドレスの持ち主である」ことの確認になる。
 *
 * 【総当たりと送りすぎを防ぐ決まり】
 *   - 同じ人への送信は 1 分に 1 回、1 時間に 5 回まで
 *   - コードの有効期限は送ってから 10 分
 *   - 1 つのコードで試せるのは 5 回まで（6 回目からは正しくても通さない）
 *   回数は監査ログ（auth.email_code_sent / auth.email_code_attempt）から数える。
 *
 * 【この判定を純粋関数にしている理由】
 *   「誰が入れるか」は最も間違えたくない判定なので、
 *   DB もネットワークも介さずに全パターンをテストできる形にしておく（access.ts と同じ）。
 */

import { isEmailDomainAllowed, normaliseEmail } from './access'

export const EMAIL_LOGIN_RULES = {
  /** 同じ人へ送り直せるまでの間隔（秒） */
  resendIntervalSeconds: 60,
  /** 同じ人へ 1 時間に送れる回数 */
  maxSendsPerHour: 5,
  /** コードの有効期限（分） */
  codeValidMinutes: 10,
  /** 1 つのコードで試せる回数 */
  maxAttemptsPerCode: 5,
} as const

/** メールアドレスとして最低限の形か（実在の確認はできないため、厳密には見ない）。 */
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

/** 入力されたメールアドレスを整える。形が正しくなければ null。 */
export function parseLoginEmail(input: string): string | null {
  const email = normaliseEmail(input)
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return null
  return email
}

/**
 * 入力されたコードを整える。
 *
 * 全角数字（日本語入力のまま打った場合）は半角に直し、空白とハイフンは取り除く。
 * Supabase のコードの桁数は設定で 6〜10 桁に変えられるため、その範囲を受け付ける。
 */
export function parseLoginCode(input: string): string | null {
  const code = input
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/[\s\-－ー]/g, '')
  return /^\d{6,10}$/.test(code) ? code : null
}

/** そのメールアドレスで登録されているメンバー（組織ごとに最大 1 件）。 */
export interface EmailLoginCandidate {
  organizationId: string
  memberId: string
  /** 一度でもログインしていれば、その Supabase ユーザー。招待だけなら null */
  userId: string | null
  /** メンバーが利用中か（停止・削除されていないか） */
  memberActive: boolean
  organizationActive: boolean
  /** 会社設定 email_login_enabled */
  emailLoginEnabled: boolean
  /** 会社設定 allowed_email_domains */
  allowedEmailDomains: readonly string[]
}

export interface EmailLoginTarget {
  organizationId: string
  memberId: string
  userId: string | null
}

/**
 * コードを送る相手（どの会社のどのメンバーとして扱うか）を決める。
 * 送ってよい相手がいなければ null。
 *
 * 1 つの環境には 1 社だけの運用だが、設計としては複数社を前提にする。
 * 同じアドレスは同じ Supabase ユーザーなので、どの会社の行を選んでも
 * ログインする人は同じになる。ログイン済みの行（userId あり）を優先する。
 */
export function chooseEmailLoginTarget(
  email: string,
  candidates: readonly EmailLoginCandidate[],
): EmailLoginTarget | null {
  const usable = candidates.filter(
    (candidate) =>
      candidate.memberActive &&
      candidate.organizationActive &&
      candidate.emailLoginEnabled &&
      isEmailDomainAllowed(email, candidate.allowedEmailDomains),
  )
  if (usable.length === 0) return null

  const userIds = new Set(usable.map((c) => c.userId).filter((id): id is string => id !== null))
  // 同じアドレスが別々のユーザーに紐付いていることは通常起きない。起きていたら取り違えを避けて断る
  if (userIds.size > 1) return null

  const chosen = usable.find((c) => c.userId !== null) ?? usable[0]!
  return { organizationId: chosen.organizationId, memberId: chosen.memberId, userId: chosen.userId }
}

/** 監査ログから読んだ、そのメンバーへのコードの送信と入力の記録。 */
export interface EmailCodeEvent {
  kind: 'sent' | 'attempt'
  at: Date
}

export type CodeSendDecision = { ok: true } | { ok: false; reason: 'too_soon' | 'too_many' }

/** いまコードを送ってよいか。events は直近 1 時間ぶんあれば足りる。 */
export function decideCodeSend(events: readonly EmailCodeEvent[], now: Date): CodeSendDecision {
  const sends = events.filter((event) => event.kind === 'sent')

  const intervalMs = EMAIL_LOGIN_RULES.resendIntervalSeconds * 1000
  if (sends.some((event) => now.getTime() - event.at.getTime() < intervalMs)) {
    return { ok: false, reason: 'too_soon' }
  }

  const hourMs = 60 * 60 * 1000
  const lastHour = sends.filter((event) => now.getTime() - event.at.getTime() < hourMs)
  if (lastHour.length >= EMAIL_LOGIN_RULES.maxSendsPerHour) {
    return { ok: false, reason: 'too_many' }
  }

  return { ok: true }
}

export type CodeVerifyDecision =
  | { ok: true }
  | { ok: false; reason: 'no_code' | 'expired' | 'too_many_attempts' }

/**
 * 入力されたコードを Supabase に照合させてよいか。
 *
 * events には、今回の入力の記録（attempt）を書き込んだ後に読んだものを渡す。
 * 先に記録してから数えるので、同時に大量に試されても、
 * 照合まで進めるのは記録の早い 5 回だけになる。
 */
export function decideCodeVerify(events: readonly EmailCodeEvent[], now: Date): CodeVerifyDecision {
  const sends = events.filter((event) => event.kind === 'sent')
  if (sends.length === 0) return { ok: false, reason: 'no_code' }

  const lastSent = sends.reduce((latest, event) => (event.at > latest.at ? event : latest))

  const validMs = EMAIL_LOGIN_RULES.codeValidMinutes * 60 * 1000
  if (now.getTime() - lastSent.at.getTime() > validMs) return { ok: false, reason: 'expired' }

  const attempts = events.filter((event) => event.kind === 'attempt' && event.at >= lastSent.at)
  if (attempts.length > EMAIL_LOGIN_RULES.maxAttemptsPerCode) {
    return { ok: false, reason: 'too_many_attempts' }
  }

  return { ok: true }
}

/** ログイン用のコードを知らせるメールの件名と本文。 */
export function loginCodeMail(input: { code: string; organizationName: string }): {
  subject: string
  text: string
} {
  return {
    subject: `ログイン用のコード ${input.code}（${input.organizationName}）`,
    text:
      'Company OS にログインするためのコードです。\n\n' +
      `    ${input.code}\n\n` +
      'ログイン画面の「届いたコード」の欄に入力してください。\n' +
      `このコードの有効期限は ${EMAIL_LOGIN_RULES.codeValidMinutes} 分です。\n\n` +
      '心当たりがない場合は、このメールを破棄してください（コードを入れない限り、誰もログインできません）。\n' +
      'このコードは誰にも教えないでください。会社の担当者がコードを尋ねることはありません。\n\n' +
      `― ${input.organizationName} の Company OS から自動で送っています。\n`,
  }
}
