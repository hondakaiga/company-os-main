import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // tsconfig.json の paths（@/* → ./src/*）をそのまま使う
    tsconfigPaths: true,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // 統合テスト（RLS）は Supabase への接続が必要なため、
    // 接続情報が設定されているときだけ実行する。
    exclude: process.env.SUPABASE_TEST_URL
      ? ['node_modules/**']
      : ['node_modules/**', 'tests/integration/**'],
  },
})
