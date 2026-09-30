/**
 * 障害の通知。
 *
 * 【なぜ要るのか】
 *   予約送信や受領請求書の取込は、人が見ていない時間に動く。
 *   失敗してもログに出るだけでは誰も気づかず、「送ったつもりで送られていない」
 *   状態が何日も続く。請求書では取り返しがつかない。
 *
 * 【設計上の約束】
 *   1. 通知の失敗で業務を止めない。この関数は例外を外に出さない。
 *      通知できなかったこと自体は console に出し、呼び出し元は先へ進む。
 *   2. 宛先はコードに書かない。会社設定（alert_recipients）から読む。
 *   3. セーフモードの差し替え対象にしない。障害通知は運用者宛であり、
 *      取引先に誤送信する類のものではないため、設定された宛先へそのまま送る。
 */

import 'server-only'

import { loadOrganizationProfileForSystem } from '@/modules/invoices/send/system-repository'

import { createResendProvider, resolveMailConfig } from './resend'

export interface FailureAlert {
  organizationId: string
  /** 件名に出る短い見出し。例: 「予約送信に失敗しました」 */
  title: string
  /** 本文。何が・いくつ・どれが失敗したかを具体的に書く。 */
  detail: string
}

/**
 * 障害を運用者へ知らせる。送れなくても例外は投げない。
 *
 * @returns 送れたかどうか（呼び出し元が記録したい場合のため）
 */
export async function notifyFailure(alert: FailureAlert): Promise<boolean> {
  try {
    const profile = await loadOrganizationProfileForSystem(alert.organizationId)
    const recipients = profile.settings.alert_recipients

    if (recipients.length === 0) {
      console.warn('[alert] 通知先が未設定のため通知できません', alert.title)
      return false
    }

    const config = resolveMailConfig(
      profile.settings.mail_from_address,
      profile.settings.mail_from_name,
    )
    if (config === null) {
      console.warn('[alert] メール設定が無いため通知できません', alert.title)
      return false
    }

    const provider = createResendProvider({
      ...config,
      // 運用者宛の通知なので、テスト用アドレスへの差し替えはしない
      safeMode: false,
      safeAddress: null,
    })

    const companyName = profile.legalName ?? profile.name
    const result = await provider.send({
      to: recipients,
      subject: `[Company OS] ${alert.title}`,
      text:
        `${companyName} の Company OS で問題が起きました。\n\n` +
        `${alert.detail}\n\n` +
        '― この通知は自動送信です。宛先は「会社設定 → メール → 障害の通知先」で変更できます。\n',
    })

    if (!result.ok) {
      console.error('[alert] 通知メールの送信に失敗しました', result.error)
      return false
    }

    return true
  } catch (cause) {
    // 通知の失敗で呼び出し元を巻き込まない
    console.error('[alert] 通知処理で例外が発生しました', cause)
    return false
  }
}
