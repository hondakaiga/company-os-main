import nextCoreWebVitals from 'eslint-config-next/core-web-vitals'
import nextTypescript from 'eslint-config-next/typescript'

const config = [
  ...nextCoreWebVitals,
  ...nextTypescript,

  {
    ignores: ['.next/**', 'node_modules/**', 'next-env.d.ts'],
  },

  // ---------------------------------------------------------------------------
  // 層の境界を機械的に守らせる
  // ---------------------------------------------------------------------------
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@/lib/supabase/admin',
              message:
                'admin クライアントは service_role キーを使い RLS を迂回します。' +
                ' Webhook / Cron / 精算 / 請求書送信 / 監査ログ以外では使わないでください。' +
                ' 通常の処理は @/lib/supabase/server を使います。',
            },
          ],
        },
      ],
    },
  },

  // admin クライアントを使ってよい場所のホワイトリスト。
  // ここに追加するときは、なぜ RLS を迂回する必要があるのかをコメントで説明すること。
  {
    files: [
      'src/lib/supabase/admin.ts',
      'src/modules/audit/**/*.ts',
      'src/modules/ai/**/*.ts',
      'src/modules/settlements/**/*.ts',
      'src/modules/invoices/send/**/*.ts',
      'src/app/api/webhooks/**/*.ts',
      'src/app/api/cron/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': 'off',
    },
  },

  // ---------------------------------------------------------------------------
  // ドメイン層は純粋関数のみ
  //   DB・ネットワーク・現在時刻・環境変数に依存させない。
  //   これを守ることで、会社固有の値が紛れ込む余地がなくなる。
  // ---------------------------------------------------------------------------
  {
    files: ['src/modules/*/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/lib/**', '@supabase/*', 'next/*', 'server-only'],
              message:
                'ドメイン層は純粋関数のみで構成します。DB・ネットワーク・フレームワークに' +
                ' 依存させないでください。必要な値は引数で受け取ります。',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'process',
          message: 'ドメイン層で環境変数を参照しないでください。設定は引数で受け取ります。',
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Date',
          property: 'now',
          message:
            '現在時刻はドメイン層で取得せず、引数で受け取ってください。テストが不安定になります。',
        },
      ],
    },
  },
]

export default config
