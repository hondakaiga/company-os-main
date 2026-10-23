/**
 * LINE のリッチメニュー（トーク画面の下のボタン）だけを作り直す。
 *
 *   npm run setup:line-menu
 *
 * ボタンの構成を変えたとき（2026-10-23: 実績を使う会社は「経費を申請」「実績を登録」の 2 つ）に、
 * 構築ツール全体をやり直さずに差し替えるためのもの。
 *   1. .setup/<識別子>.json から、アプリの URL・LIFF ID・前のリッチメニューを読む
 *   2. Messaging API のチャネルアクセストークンを（画面に出さずに）入れてもらう
 *   3. 新しいリッチメニューを作って全員の既定にし、前のものを消す
 *
 * トークンは保存しない（.setup にも書かない）。
 */

import { ask, askSecret, bold, closeInput, info, ok, reportFailure, SetupError, step } from './io'
import { isValidSlug, richMenuSpec } from './lib'
import { lineReplaceRichMenu, loadState, saveState } from './services'

async function main(): Promise<void> {
  console.log(bold('\nCompany OS: LINE のリッチメニューを作り直す'))
  const slug = await ask('会社の識別子', { validate: (v) => (isValidSlug(v) ? null : '英小文字・数字・ハイフンで') })
  const state = await loadState(slug)
  if (state === null) throw new SetupError('この識別子の記録がありません。npm run setup:company を実行した Mac で行ってください')
  if (state.features.line !== true) throw new SetupError('この会社は LINE 通知を使わない設定です')

  const appUrl = state.appUrl
  if (appUrl === undefined) throw new SetupError('アプリの URL が記録にありません。npm run setup:company を最後まで実行してください')

  const spec = richMenuSpec({ appUrl, liffId: state.lineLiffId ?? null, performance: state.features.performance })
  info(`作るボタン: ${spec.body.areas.map((area) => area.action.label).join(' ／ ')}`)

  const token = await askSecret('LINE（Messaging API）のチャネルアクセストークン（長期）')

  step('リッチメニューを作り直す')
  state.lineRichMenuId = await lineReplaceRichMenu(token, spec.body, spec.image, state.lineRichMenuId)
  await saveState(state)
  ok('作り直しました。LINE のトーク画面を開き直すと新しいボタンが出ます（反映に数分かかることがあります）')
}

main()
  .catch((error: unknown) => {
    reportFailure(error, 'npm run setup:line-menu')
    process.exitCode = 1
  })
  .finally(() => closeInput())
