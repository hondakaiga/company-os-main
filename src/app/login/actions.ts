'use server'

/**
 * ログイン画面の「メールアドレスでログイン」（Server Action）。ADR 0016。
 *
 * 判定と処理は src/modules/auth/email-login.ts に置き、ここは入力の整形と
 * 画面に返す文言だけを受け持つ。
 */

import { after } from 'next/server'

import {
  EMAIL_LOGIN_RULES,
  parseLoginCode,
  parseLoginEmail,
} from '@/modules/auth/domain/email-login'
import { sendEmailLoginCode, verifyEmailLoginCode } from '@/modules/auth/email-login'

export type LoginCodeActionResult = { ok: true } | { ok: false; message: string }

/**
 * コードを送る。
 *
 * 登録されていないアドレスでも同じ結果を返す（誰が登録されているかを探らせないため）。
 * 送る処理そのものは応答を返した後に行う。
 */
export async function requestLoginCode(rawEmail: string): Promise<LoginCodeActionResult> {
  const email = parseLoginEmail(rawEmail)
  if (email === null) {
    return { ok: false, message: 'メールアドレスの形式が正しくありません。' }
  }

  after(async () => {
    try {
      await sendEmailLoginCode(email)
    } catch (cause) {
      console.error('[email-login] コードの送信処理で例外が発生しました', cause)
    }
  })

  return { ok: true }
}

/** 届いたコードでログインする。成功したら画面側で移動する。 */
export async function signInWithLoginCode(rawEmail: string, rawCode: string): Promise<LoginCodeActionResult> {
  const email = parseLoginEmail(rawEmail)
  const code = parseLoginCode(rawCode)
  if (email === null || code === null) {
    return { ok: false, message: '届いた 6 桁の数字を入力してください。' }
  }

  let result: Awaited<ReturnType<typeof verifyEmailLoginCode>>
  try {
    result = await verifyEmailLoginCode(email, code)
  } catch (cause) {
    console.error('[email-login] コードの照合で例外が発生しました', cause)
    return { ok: false, message: 'ログインできませんでした。少し時間をおいてからもう一度お試しください。' }
  }

  if (!result.ok) {
    return {
      ok: false,
      message:
        'コードが正しくないか、有効期限が切れています。' +
        `コードの有効期限は ${EMAIL_LOGIN_RULES.codeValidMinutes} 分、入力できるのは ${EMAIL_LOGIN_RULES.maxAttemptsPerCode} 回までです。` +
        '分からなくなったときは「コードを送り直す」を押してください。',
    }
  }

  return { ok: true }
}
