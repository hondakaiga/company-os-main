import type { Metadata } from 'next'

import './globals.css'

export const metadata: Metadata = {
  title: 'Company OS',
  description: '経費精算・請求書の業務基盤',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <head>
        {/*
          画面の書体（A 案）。見出しは明朝、本文はゴシック。
          請求書という書類を扱う道具としての落ち着きを出すために選んでいる。

          【next/font を使わない理由】
            next/font はビルド時に Google のサーバーから字形を取りに行く。
            取得に失敗するとビルドごと落ちるため、デプロイが外部サービスの
            可用性に依存してしまう。ここは読み込みに失敗しても
            端末の明朝・ゴシックで表示が成立するようにしておく。
        */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Shippori+Mincho+B1:wght@600;700&family=Zen+Kaku+Gothic+New:wght@400;500;700&display=swap"
        />
      </head>
      <body>{children}</body>
    </html>
  )
}
