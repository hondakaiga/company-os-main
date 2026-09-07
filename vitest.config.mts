import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // tsconfig.json の paths（@/* → ./src/*）をそのまま使う
    tsconfigPaths: true,
    alias: {
      // server-only はビルド時の目印であり実行時の振る舞いを持たない。
      // Node 上のテストでは空モジュールに差し替える（tests/stubs/server-only.ts 参照）。
      'server-only': fileURLToPath(new URL('./tests/stubs/server-only.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: ['node_modules/**'],
    // 実画像を生成する統合テストは単体テストより時間がかかる
    testTimeout: 30_000,
  },
})
