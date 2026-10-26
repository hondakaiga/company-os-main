/**
 * 請求書の呼び名（039・ADR 0024）。
 *
 * 請求書には番号を付けない（2026-10-26 利用者の指示「請求書番号は削除」）。
 * 画面・メッセージ・ファイル名では「何の件か（請求概要）」と「どこ宛てか（取引先）」で呼ぶ。
 * 034〜038 の間に送った請求書だけは番号を持っているので、詳細画面には「以前の番号」として出す
 * （取引先から番号で問い合わせが来たときに照らし合わせられるように）。
 */

/** 例: 「8月分 業務委託」（株式会社サンプル 宛） */
export function invoiceLabel(invoice: { subject: string; partnerName?: string | null }): string {
  const subject = invoice.subject.trim() === '' ? '（請求概要なし）' : invoice.subject.trim()
  const to = invoice.partnerName === undefined || invoice.partnerName === null || invoice.partnerName === '' ? '' : `（${invoice.partnerName} 宛）`
  return `「${subject}」${to}`
}
