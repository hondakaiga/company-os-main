'use client'

/**
 * 入力の誤りで送り返されたとき、入れた内容を消さない（2026-11-01）。
 *
 * 【起きていたこと】
 *   React 19 は、<form action={…}> の送信が終わるたびに、フォームの入力欄を初期値に戻す
 *   （form.reset() を呼ぶ）。Server Action が「必須の欄が空です」などのエラーを返したときも同じで、
 *   経費・交通費・請求書・年末調整の申告などで、それまで入れた内容が全部消えていた。
 *
 * 【やり方】
 *   useActionState を使うフォームには data-action-status={state.status} を付けてある。
 *   React が form.reset() を呼ぶのは、新しい状態（error）を画面に書いた後なので、
 *   reset イベントの時点でこの値を見れば「エラーで戻ってきた送信」かが分かる。
 *   そのときだけ reset を取り消す。成功したとき（新しい 1 件を続けて入れる画面など）は、これまでどおり空に戻る。
 *
 *   React の onReset ではこのイベントを受け取れない（React の処理の途中で起きるため）。
 *   ブラウザの reset イベントを document で直接受ける。
 */

import { useEffect } from 'react'

export function FormResetGuard() {
  useEffect(() => {
    const onReset = (event: Event) => {
      const form = event.target
      if (form instanceof HTMLFormElement && form.dataset['actionStatus'] === 'error') event.preventDefault()
    }
    document.addEventListener('reset', onReset, true)
    return () => document.removeEventListener('reset', onReset, true)
  }, [])
  return null
}
