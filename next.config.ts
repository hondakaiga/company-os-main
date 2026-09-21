import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // 型エラー・Lint エラーがあるままビルドを通さない。
  // CI で落とすが、ローカルでも気づけるようにする。
  typescript: { ignoreBuildErrors: false },

  // 請求書 PDF の描画ライブラリはバンドルせず Node のモジュールとして読む。
  // バンドルすると React の二重読み込みで描画に失敗することがある。
  serverExternalPackages: ['@react-pdf/renderer'],

  // PDF に埋め込む日本語フォント（assets/fonts）を、サーバー関数の配布物に含める。
  // 含めないと Vercel 上でフォントが見つからず、PDF の生成に失敗する。
  outputFileTracingIncludes: {
    '/**/*': ['./assets/fonts/**/*'],
  },

  // 領収書・請求書 PDF を扱うため、アップロードの上限を緩めに取る。
  experimental: {
    serverActions: { bodySizeLimit: '25mb' },
  },
}

export default nextConfig
