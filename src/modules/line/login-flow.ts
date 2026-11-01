/**
 * ログイン画面の「LINE でログイン」（認可コードの流れ）で、行きと帰りをつなぐ値。ADR 0014。
 *
 *   state     … 帰ってきたのが、自分が送り出したログインかを確かめる（CSRF 対策）
 *   nonce     … ID トークンが、このログインのために発行されたかを確かめる（使い回し対策）
 *   verifier  … PKCE。認可コードを横取りされても、これが無いとトークンに換えられない
 *   next      … ログイン後に開く画面
 *
 * どれもブラウザの Cookie（JavaScript から読めない・10 分で消える）に入れて、
 * 帰りに 1 回だけ読む。サーバー側には何も保存しない。
 */

import 'server-only'

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import { z } from 'zod'

import { safeNextPath } from './domain/login'

export const LINE_FLOW_COOKIE = 'line_login_flow'
/** Cookie を送る範囲。行き（/auth/line）と帰り（/auth/line/callback）だけ */
export const LINE_FLOW_COOKIE_PATH = '/auth/line'
export const LINE_FLOW_MAX_AGE_SECONDS = 600

export const LINE_CALLBACK_PATH = '/auth/line/callback'

const flowSchema = z.object({
  state: z.string().min(16),
  nonce: z.string().min(16),
  verifier: z.string().min(43).max(128),
  next: z.string(),
  /**
   * login … LINE でログインする（これまでどおり）
   * link  … ログインしている本人の LINE をつなぐ（設定の「LINE で連携する」、2026-11-01）
   */
  mode: z.enum(['login', 'link']).default('login'),
})
export type LineLoginFlow = z.infer<typeof flowSchema>

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}

/** 新しいログインの値を作る。verifier は PKCE の決まりで 43〜128 文字。 */
export function createLineLoginFlow(
  next: string | null,
  mode: 'login' | 'link' = 'login',
): LineLoginFlow & { codeChallenge: string } {
  const verifier = randomToken(48) // 64 文字
  const codeChallenge = createHash('sha256').update(verifier).digest('base64url')
  return {
    state: randomToken(24),
    nonce: randomToken(24),
    verifier,
    next: safeNextPath(next),
    mode,
    codeChallenge,
  }
}

export function serialiseFlow(flow: LineLoginFlow): string {
  return Buffer.from(
    JSON.stringify({ state: flow.state, nonce: flow.nonce, verifier: flow.verifier, next: flow.next, mode: flow.mode }),
  ).toString('base64url')
}

export function parseFlow(value: string | undefined): LineLoginFlow | null {
  if (value === undefined || value === '') return null
  try {
    const parsed = flowSchema.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** state を、時間差で中身を推測されない比べ方で比べる。 */
export function sameState(expected: string, actual: string | null): boolean {
  if (actual === null) return false
  const a = Buffer.from(expected)
  const b = Buffer.from(actual)
  return a.length === b.length && timingSafeEqual(a, b)
}
