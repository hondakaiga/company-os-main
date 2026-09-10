# AGENTS.md — エージェント向け作業ルール

Claude Code / Codex / その他の自動化エージェントがこのリポジトリで作業するときのルールです。
設計指針は `CLAUDE.md` を、要件は `docs/requirements.md` を参照してください。
このファイルは**手順と禁止事項**に絞ります。

---

## 作業の開始時

1. `CLAUDE.md` を読む（会社固有ロジックの禁止・レイヤ構成）
2. 変更対象に関係する `docs/` を読む
3. 既存のテストを確認する（`tests/unit`, `supabase/test-harness`）

---

## 変更を加える前に

| 変更内容 | 必要な作業 |
|---|---|
| DB スキーマ | 新しい migration ファイルを追加する。**既存の migration を書き換えない** |
| ドメインロジック | 先にテストを書く。特に税計算・採番・期日 |
| RLS ポリシー | `supabase/test-harness/020_assert_rls.sql` に検証を追加する |
| 会社固有になりうる値 | `src/modules/organizations/settings.ts` に key を追加する |
| 重要な設計判断 | `docs/decisions/` に ADR を追加する |

---

## 完了の条件

以下がすべて通ってから完了を報告してください。

```bash
npm run typecheck            # 型エラーなし
npm run lint                 # Lint エラーなし
npm run test                 # 単体テスト全通過
npm run check:hardcoding     # 会社固有の値がコードに無い
npm run check:rls            # RLS の漏れなし（DATABASE_URL が必要）
npm run verify:second-company # 2 社目が立ち上がる（DATABASE_URL が必要）
```

DB を変更した場合は、ローカル PostgreSQL に全 migration を適用し直し、
`supabase/test-harness/020_assert_rls.sql` が最後まで通ることを確認してください。

```bash
bash scripts/verify-db.sh
```

---

## 絶対にやらないこと

| # | 禁止事項 | 理由 |
|---|---|---|
| 1 | 会社名・登録番号・振込先などをコードに書く | 2 社目で作り直しになる |
| 2 | `settings.ts` の既定値を特定の会社に寄せる | 実質的なハードコード |
| 3 | 新しいテーブルを RLS なしで作る | 他組織へのデータ漏洩 |
| 4 | ビューに `security_invoker = true` を付け忘れる | RLS が無効になる |
| 5 | 行ごとに消費税を計算して合算する | インボイス制度違反 |
| 6 | 請求書番号を「読んでから書く」方式で採番する | 同時発行で重複する |
| 7 | 承認を経由しない送信経路を作る | 誤送信は取り返しがつかない |
| 8 | `settlements` / `audit_logs` の追記のみ制約を外す | 電子帳簿保存法違反 |
| 9 | 既存の migration ファイルを書き換える | 適用済み環境と不整合になる |
| 10 | `.env.local` の値をコミットする / `.env.example` に実値を書く | 一度 push すると履歴に残る |
| 11 | 秘密キー（`SUPABASE_SECRET_KEY` / 旧 `SUPABASE_SERVICE_ROLE_KEY`）をクライアント側で参照する | 全データが読み書き可能になる |
| 12 | 承認を得ずに課金設定・本番環境・Google Cloud を変更する | 要件 17-1 |

---

## 迷ったときの判断基準

- **会社によって変わりうるか？** → 変わりうるなら設定に出す
- **間違えたら取り返しがつくか？** → つかないなら人の確認を挟む
- **1 テーブル漏れたら何が起きるか？** → 情報漏洩ならテストで守る

一般的な SaaS のベストプラクティスに沿って合理的に判断し、
細かい確認で作業を止めないでください。ただし上記の「絶対にやらないこと」だけは例外です。
