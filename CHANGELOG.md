# CHANGELOG

Company OS の変更履歴。
**顧客に引き渡した世代を追跡するためのファイル**です。引き渡し時点の版は `VERSION` に記載されます。

書式は [Keep a Changelog](https://keepachangelog.com/ja/1.1.0/) に準拠し、
バージョンは [セマンティック バージョニング](https://semver.org/lang/ja/) に従います。

---

## [Unreleased]

### Added

- リポジトリ雛形（Next.js / TypeScript / Vitest / ESLint / CI / Dependabot）
- 設計ドキュメント一式（`docs/`）と ADR
- `CLAUDE.md` / `AGENTS.md`（会社固有ロジックの禁止を明文化）
- Supabase マイグレーション 001〜010
  - 基盤（組織・ユーザー・所属・部署・会社設定）
  - マスタ（取引先・支払サイト・勘定科目・ファイル・外部連携）
  - 監査ログ（追記のみ）
  - 承認基盤
  - 経費・領収書・AI 読取結果
  - 精算（追記のみ・逆仕訳による取消）
  - 請求書・明細・採番
  - 受領請求書・メール送信記録
  - 集計ビューと電子帳簿保存法の検索ビュー
- 全テーブルの RLS と、組織分離の自動検証（`supabase/test-harness/020_assert_rls.sql`）
- RLS の設定漏れ検出スクリプト（`scripts/check-rls.ts`）
- 認証（ステップ2）
  - Google OAuth。スコープは openid / email / profile のみ（審査不要）
  - middleware でセッション更新と未ログインの遮断
  - 業務画面のレイアウトでメンバー登録を確認し、未登録は /no-access へ
  - 招待済み（invited_email）のメンバーに初回ログインで user_id を紐付け
  - LINE 内蔵ブラウザのエラーを検知して外部ブラウザで開く案内を表示
- 監査ログ基盤（ステップ3）
  - 記録経路を modules/audit/record.ts の 1 箇所に集約
  - 記録可能な操作を文字列リテラルで固定
- ESLint による層の境界の強制
  - service_role クライアントは画面から import できない
  - ドメイン層は DB・環境変数・現在時刻に触れない
- DB スキーマからの型生成（scripts/gen-db-types.ts、supabase CLI 不要）
- ドメイン純粋関数と単体テスト
  - 消費税計算（税率ごとに 1 回だけ端数処理）
  - 明細のテキスト一括入力パーサ
  - 支払期日の自動計算
  - 請求書番号の組み立て
  - 宛名と敬称
  - 保存ファイル名・保存パス
  - 会社設定の型付きアクセサ
  - ログイン可否とロール権限の判定

### Notes

- Phase 1 のステップ 0〜3（雛形 / スキーマ+RLS / 認証 / 監査ログ）まで完了しています。
- **LINE 経由ログインの実機検証が未実施です**（docs/line-verification.md）。
- 請求書モジュールはスキーマとドメインロジックのみ実装済み。UI は Phase 3。
