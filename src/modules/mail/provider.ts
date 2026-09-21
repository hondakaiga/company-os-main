/**
 * メール送信の抽象化。
 *
 * 【セーフモード】
 *   開発・ステージング・Preview 環境では MAIL_SAFE_MODE=true にして、
 *   宛先を強制的に差し替える。本番以外から顧客の取引先へメールが飛ぶ事故を防ぐ。
 */

export interface SendMailInput {
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  text: string
  /** 同じ内容の二重送信を防ぐためのキー。 */
  idempotencyKey?: string
  /** 返信先。未指定なら差出人に返る。 */
  replyTo?: string[]
  /** 添付ファイル（請求書 PDF など）。 */
  attachments?: MailAttachment[]
}

export interface MailAttachment {
  filename: string
  content: Uint8Array
  contentType?: string
}

export interface SendMailResult {
  ok: boolean
  providerMessageId: string | null
  error: string | null
  /** セーフモードで宛先が差し替えられた場合の元の宛先。 */
  originalTo?: string[]
}

export interface MailProvider {
  send(input: SendMailInput): Promise<SendMailResult>
}
