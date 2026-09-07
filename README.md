# Company OS

複数企業へ展開できる業務基盤。経費精算・請求書発行/受領を、
**会社固有情報を設定として外部化した共通コードベース**として実装します。

```
「1 社目が使える」ではなく
「2 社目を設定だけで追加できる」

これを Company OS の型の完成条件とする
```

---

## 何ができるか

| モジュール | 内容 | 状態 |
|---|---|---|
| 基盤 | 組織・ユーザー・権限・RLS・監査ログ・会社設定 | Phase 1 |
| 経費精算 | 領収書の AI 読取、申請、承認、**社員単位の一括精算**、月次集計メール | Phase 1 |
| 請求書（発行） | 明細入力、消費税計算、採番、承認、PDF、送信・予約送信 | Phase 3 |
| 請求書（受領） | メール転送による取り込み、AI 読取、支払管理 | Phase 3 |

---

## 技術スタック

| 分類 | 技術 |
|---|---|
| フレームワーク | Next.js（App Router）+ TypeScript |
| DB / 認証 | Supabase（PostgreSQL / Auth / RLS / Storage） |
| ホスティング | Vercel |
| メール | Resend（送信・受信） |
| 外部連携 | Google OAuth / Drive / Sheets |
| AI | OpenAI / Claude（プロバイダ交換可能） |

---

## セットアップ（開発）

```bash
# 1. 依存をインストール
nvm use            # .nvmrc の Node バージョン
npm install

# 2. 環境変数
cp .env.example .env.local
#    .env.local に実際の値を入れる（値は絶対にコミットしない）

# 3. ローカル Supabase を起動して migration を適用
supabase start
for f in supabase/migrations/*.sql; do psql "$DATABASE_URL" -f "$f"; done

# 4. 検証
npm run verify         # 型チェック + Lint + 単体テスト
bash scripts/verify-db.sh   # migration + RLS + 不変性の検証

# 5. 起動
npm run dev
```

---

## よく使うコマンド

| コマンド | 内容 |
|---|---|
| `npm run dev` | 開発サーバー |
| `npm run verify` | 型チェック + Lint + 単体テスト |
| `npm run test` | 単体テスト |
| `npm run check:rls` | **RLS の設定漏れを検出**（`DATABASE_URL` が必要） |
| `bash scripts/verify-db.sh` | migration 適用 + RLS + 不変性の全検証 |
| `npm run db:types` | DB スキーマから TypeScript の型を生成（`DATABASE_URL` が必要） |

---

## リポジトリの構成

```
docs/          設計ドキュメント。requirements.md が原典
supabase/      migration と検証用のテストハーネス
src/app/       画面・Server Actions・Route Handlers
src/modules/   業務ロジック。domain/ 配下は純粋関数のみ
src/lib/       Supabase / Resend / Google / AI のアダプタ
tests/         単体テスト
scripts/       seed・移行・RLS 検証
```

---

## 開発者・エージェントが最初に読むもの

| ファイル | 内容 |
|---|---|
| **`CLAUDE.md`** | 開発指針。**コードを書く前に必読** |
| `AGENTS.md` | エージェント向けの手順と禁止事項 |
| `docs/requirements.md` | 要件定義書（原典） |
| `docs/design-proposal.md` | 設計提案書と確定事項 |
| `docs/database.md` | テーブル定義と設計意図 |
| `docs/security.md` | RLS・権限・監査ログ |
| `docs/deployment.md` | **新規顧客の環境構築手順** |
| `docs/operations.md` | 運用・障害対応 |
| `docs/ai-setup.md` | AI 読取のセットアップ（API キーの取得手順・費用対策） |
| `docs/line-verification.md` | **LINE 経由ログインの実機検証手順（Phase 2 の前に必須）** |

---

## 新しい会社を追加するには

`docs/deployment.md` の手順に従ってください。
**この手順にコード修正は一切含まれません。** 含まれる場合は設計に問題があります。

---

## ライセンス

`LICENSE` を参照してください。著作権は開発元に帰属し、顧客には使用許諾を付与します。
