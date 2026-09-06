import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // 型エラー・Lint エラーがあるままビルドを通さない。
  // CI で落とすが、ローカルでも気づけるようにする。
  typescript: { ignoreBuildErrors: false },

  // 領収書・請求書 PDF を扱うため、アップロードの上限を緩めに取る。
  experimental: {
    serverActions: { bodySizeLimit: '25mb' },
  },
}

export default nextConfig
