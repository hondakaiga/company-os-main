import type { Metadata } from 'next'

import './globals.css'

export const metadata: Metadata = {
  title: 'Company OS',
  description: '経費精算・請求書の業務基盤',
  // 社内の業務アプリなので、ログイン画面なども検索エンジンに載せない（2026-10-25 利用者との相談）
  robots: { index: false, follow: false, nocache: true },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <head>
        {/*
          画面の書体（B 案「やわらか」）。見出しと数字は丸ゴシック（Zen Maru Gothic）、
          本文は端末の標準のゴシック（読みやすさを優先し、読み込む字形も減らす）。

          【next/font を使わない理由】
            next/font はビルド時に Google のサーバーから字形を取りに行く。
            取得に失敗するとビルドごと落ちるため、デプロイが外部サービスの
            可用性に依存してしまう。ここは読み込みに失敗しても
            端末のゴシックで表示が成立するようにしておく。
        */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/*
          読み込む太さは実際に使う 2 つだけにしている。日本語の字形は重いので、
          使わない太さを 1 つ足すだけで初回表示が目に見えて遅くなる。
          この規則は Pages Router 向けで、App Router の root layout に置いた
          この指定は全ページに効くため、ここでは無効化する。
        */}
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Zen+Maru+Gothic:wght@500;700&display=swap"
        />
      </head>
      <body>{children}</body>
    </html>
  )
}
