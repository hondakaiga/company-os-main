/**
 * メールを本番の送信に切り替える（構築手順書 第 10 章）。
 *
 *   npm run setup:mail-live
 *
 * 構築ツールは、メールの送信元のドメインを作ったところで止め、
 * すべてのメールを構築する人のアドレスに届ける形（MAIL_SAFE_MODE=true）にしている。
 * 導入先が DNS を登録したあとにこれを実行すると、
 *   1. Resend にドメインの認証を確かめさせ、
 *   2. 認証が済んでいれば MAIL_SAFE_MODE を false にして、アプリを作り直す。
 * 認証がまだなら何も変えずに止まる（認証していないドメインから送ると迷惑メールになるため）。
 */

import { ask, askSecret, bold, closeInput, green, info, ok, reportFailure, SetupError, step, warn } from './io'
import { formatDnsRecords, isValidSlug } from './lib'
import { deployProduction, loadState, resend, saveState, sleep, vercel, type ResendDomain } from './services'

async function main(): Promise<void> {
  console.log(bold('\nCompany OS: メールを本番の送信に切り替える'))
  const slug = await ask('会社の識別子', { validate: (v) => (isValidSlug(v) ? null : '英小文字・数字・ハイフンで') })
  const state = await loadState(slug)
  if (state === null) throw new SetupError('この識別子の記録がありません。npm run setup:company を実行した Mac で行ってください')
  if (state.resendDomainId === undefined || state.vercelProjectId === undefined) {
    throw new SetupError('メールの送信元のドメインがまだ作られていません。npm run setup:company で Resend の API キーを入れてください')
  }
  if (state.mailLive === true) {
    ok('すでに本番の送信に切り替えてあります')
    return
  }

  const resendKey = await askSecret('Resend の API キー', { prefix: 're_' })
  const vercelToken = await askSecret('Vercel のトークン')

  step(`ドメインの認証を確かめる（${state.mailDomain}）`)
  // 認証の確認の依頼（POST /verify）は、認証済みのドメインに送ると状態が pending に戻り、確認がやり直しになる。
  // そのため、まず今の状態を見て、認証済みならそのまま進む。未認証のときだけ依頼し、最大 5 分待つ。
  let domain: ResendDomain | null = await resend<ResendDomain>(resendKey, 'GET', `/domains/${state.resendDomainId}`, 'ドメインの取得')
  if (domain.status !== 'verified') {
    if (domain.status !== 'pending') {
      await resend(resendKey, 'POST', `/domains/${state.resendDomainId}/verify`, '認証の確認の依頼').catch(() => undefined)
    }
    info('認証の確認を待っています（最大 5 分）…')
    for (let i = 0; i < 30; i++) {
      await sleep(10000)
      domain = await resend<ResendDomain>(resendKey, 'GET', `/domains/${state.resendDomainId}`, 'ドメインの取得')
      if (domain.status === 'verified') break
    }
  }
  if (domain?.status !== 'verified') {
    warn(`まだ認証が済んでいません（状態: ${domain?.status ?? '不明'}）。DNS の反映には数時間〜1 日かかります`)
    info('導入先に登録してもらうレコード（もう一度表示します）:')
    for (const row of formatDnsRecords(state.mailDomain ?? '', domain?.records ?? [])) info(`  ${row}`)
    info('時間をおいて、もう一度このコマンドを実行してください。何も変えていません。')
    return
  }
  ok('認証が済んでいます')

  step('本番の送信に切り替えて、アプリを作り直す')
  const teamId = state.vercelTeamId ?? ''
  await vercel(vercelToken, teamId, 'POST', `/v10/projects/${state.vercelProjectId}/env?upsert=true`, '環境変数の更新', [
    { key: 'MAIL_SAFE_MODE', value: 'false', type: 'encrypted', target: ['production', 'preview', 'development'] },
  ])
  const appUrl = await deployProduction(vercelToken, teamId, state.vercelProjectId)
  state.mailLive = true
  await saveState(state)
  ok('切り替えました')
  console.log(`\n${green(bold('これで、請求書などのメールが本当の宛先に届きます。'))}`)
  info(`ログインのコードも届くようになりました。続きは構築手順書 第 11 章です（${appUrl} でオーナーのアドレスにコードを送り、Resend で届いたことを確かめる）。`)
  info('請求書の試しの送信は、導入先が初期設定を入れたあとの動作確認（13-1）で行います。')
}

main()
  .catch((error: unknown) => {
    reportFailure(error, 'npm run setup:mail-live')
    process.exitCode = 1
  })
  .finally(() => closeInput())
