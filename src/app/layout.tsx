import type { Metadata, Viewport } from 'next'

import { FormResetGuard } from '@/components/form-reset-guard'
import { PRODUCT_NAME } from '@/modules/shared/product'

import './globals.css'

export const metadata: Metadata = {
  title: { default: PRODUCT_NAME, template: `%s | ${PRODUCT_NAME}` },
  description: '経費精算・請求書・給与明細・実績の業務基盤',
  // 社内の業務アプリなので、ログイン画面なども検索エンジンに載せない（2026-10-25 利用者との相談）
  robots: { index: false, follow: false, nocache: true },
}

/** スマホのアドレスバーの色を、上の帯の紺に合わせる */
export const viewport: Viewport = {
  themeColor: '#070d2b',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <head>
        {/*
          画面の書体（2026-10-26 ロゴ決定に合わせて作り直し）。
            - 数字と英字: Manrope（ロゴの文字と同じ幾何学的な形。桁をそろえる表示にも対応）
            - 日本語: Noto Sans JP（細部まで整った角ゴシック。端末ごとの差を減らす）
          丸ゴシック（前の B 案）は親しみはあるが軽く見えるため、業務の数字を扱う画面としての信頼感を優先した。

          【next/font を使わない理由】
            next/font はビルド時に Google のサーバーから字形を取りに行く。
            取得に失敗するとビルドごと落ちるため、デプロイが外部サービスの
            可用性に依存してしまう。ここは読み込みに失敗しても
            端末のゴシックで表示が成立するようにしておく。
          日本語の字形は Google が文字の範囲ごとに分けて配るので、画面で使う文字の分だけが読み込まれる。
        */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* この規則は Pages Router 向けで、App Router の root layout に置いたこの指定は全ページに効く */}
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700&family=Noto+Sans+JP:wght@400;500;700&display=swap"
        />
      </head>
      <body>
        {children}
        <FormResetGuard />
      </body>
    </html>
  )
}
