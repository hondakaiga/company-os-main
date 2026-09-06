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
- ドメイン純粋関数と単体テスト
  - 消費税計算（税率ごとに 1 回だけ端数処理）
  - 明細のテキスト一括入力パーサ
  - 支払期日の自動計算
  - 請求書番号の組み立て
  - 宛名と敬称
  - 保存ファイル名・保存パス
  - 会社設定の型付きアクセサ

### Notes

- Phase 1（基盤 + 経費モジュール）の実装途中です。
- 請求書モジュールはスキーマとドメインロジックのみ実装済み。UI は Phase 3。
