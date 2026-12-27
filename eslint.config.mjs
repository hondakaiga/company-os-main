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
      // Server Action は (previous, formData) の形が決まっている。
      // 使わない引数でも省略できないため、_ 始まりを明示的な「使わない」印にする。
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@/lib/supabase/admin',
              message:
                'admin クライアントは service_role キーを使い RLS を迂回します。' +
                ' Webhook / Cron / 精算 / 請求書送信 / 監査ログ / LINE ログイン以外では使わないでください。' +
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
      'src/modules/mail/**/*.ts',
      'src/modules/settlements/**/*.ts',
      // 保存先の判定は「誰が操作しているか」に依存してはならない。
      // integrations の閲覧は owner に限定されているため、
      // member のアップロードでも同じ保存先を選べるよう admin で読む。
      'src/modules/integrations/repository.ts',
      // 書き出しは全社員の経費を対象にするため RLS を迂回する。
      // 実行できるのは owner のみ（Server Action 側で確認する）。
      'src/modules/sheets/**/*.ts',
      'src/modules/invoices/send/**/*.ts',
      // 受領メールの Webhook と予約送信の Cron は利用者のセッションを持たないため、
      // ファイルの保存・読み出しを秘密キーで行う（options.system = true のときだけ）。
      // 保存パスの先頭と files.organization_id は必ず呼び出し元の組織に固定される。
      'src/modules/files/repository.ts',
      'src/modules/files/supabase-storage.ts',
      // 受領請求書の取り込み（Webhook から呼ばれる部分のみ）
      'src/modules/received-invoices/inbound/**/*.ts',
      // 実績の未提出リマインドは Cron から動き、全員ぶんを横断して見る。
      'src/modules/performance/reminder.ts',
      // LINE の Webhook は利用者のセッションを持たない。
      // 通知の送信も、承認や精算の裏側で動き、送信先は操作者とは限らない。
      // system-repository.ts だけに限定し、organization_id の絞り込みは自分で書く。
      'src/modules/line/system-repository.ts',
      // LINE でのログイン（ADR 0014）。ログイン前なので RLS の下では何も読めず、
      // セッションも管理用 API でしか作れない。LINE が本物と確かめた ID トークンを
      // 受け取った後だけ動き、読むのはその LINE ユーザー ID で絞った行だけ。
      'src/modules/line/login.ts',
      // メールアドレスとコードでのログイン（ADR 0016）。ログイン前は RLS の下で何も読めない。
      // 読むのは入力されたアドレスで絞ったメンバーと、その会社の設定・送信の記録だけ。
      // コードの発行も管理用 API でしか行えない（Supabase からはメールを送らせず、会社のメールで送るため）。
      'src/modules/auth/email-login.ts',
      // 本人確認に成功した直後に、そのアドレスで招待されたメンバーへ紐付ける。
      // まだ誰にも紐付いていないメンバーしか書き換えない。
      'src/modules/auth/link-membership.ts',
      // ログイン画面の会社名（2026-10-26 利用者が承認）。ログイン前は何も読めない。
      // 利用中の会社がちょうど 1 社のときに、その名前の列だけを読む。
      'src/modules/organizations/login-name.ts',
      // 社内規定の PDF（ADR 0044）。規定ごとに見られる人を絞るため、バケットには会社の人向けのポリシーを作らず、
      // 置く・見る・消すはここだけが行う。呼ぶ前に RLS で見られるか（閲覧）・オーナーか（登録）を必ず確かめる。
      // 扱うのはバケット company-policies の、呼び出し元の会社の場所だけ。
      'src/modules/policies/storage.ts',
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
