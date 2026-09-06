import type { Metadata } from 'next'

import './globals.css'

export const metadata: Metadata = {
  title: 'Company OS',
  description: '経費精算・請求書の業務基盤',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  )
}
