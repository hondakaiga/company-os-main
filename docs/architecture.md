# アーキテクチャ

---

## 1. 全体像

```
┌─────────────────────────────────────────────────────────┐
│  ブラウザ（PC / スマホ / LINE リッチメニュー経由）          │
└───────────────┬─────────────────────────────────────────┘
                │ HTTPS
┌───────────────▼─────────────────────────────────────────┐
│  Vercel（顧客ごとに 1 プロジェクト）                       │
│                                                          │
│  Next.js App Router                                      │
│   ├ app/          画面・Server Actions・Route Handlers    │
│   ├ modules/      業務ロジック（ドメイン層）               │
│   └ lib/          外部サービスのアダプタ                   │
│                                                          │
│  Vercel Cron  … 予約送信 / 月次集計メール / Sheets 同期    │
└───┬────────────┬───────────┬──────────────┬─────────────┘
    │            │           │              │
┌───▼──────┐ ┌───▼─────┐ ┌───▼──────┐ ┌────▼──────────┐
│ Supabase │ │ Resend  │ │ Google   │ │ AI Provider   │
│ (顧客別)  │ │ 送信/受信│ │ Drive    │ │ OpenAI/Claude │
│ DB/Auth/ │ │         │ │ Sheets   │ │               │
│ RLS/     │ │         │ │ OAuth    │ │               │
│ Storage  │ │         │ │          │ │               │
└──────────┘ └─────────┘ └──────────┘ └───────────────┘
```

顧客ごとに Vercel / Supabase を別建てします。**コードは同一**で、環境変数と DB の設定だけが異なります。

---

## 2. レイヤ構成

依存の向きは **UI → ドメイン → インフラ** の一方向です。

| 層 | 場所 | 役割 | 禁止事項 |
|---|---|---|---|
| UI / ルーティング | `src/app`, `src/components` | 画面、Server Actions、Route Handler | 業務ルールを書かない。SQL を書かない |
| ドメイン | `src/modules/*/domain` | 税計算・採番・期日・パース・ステータス遷移 | **会社固有の値を持たない。I/O をしない** |
| リポジトリ | `src/modules/*/repository.ts` | DB アクセス | 業務判断をしない |
| インフラ | `src/lib/*` | Supabase / Resend / Google / AI のアダプタ | 業務判断をしない |

### なぜこの構造が「ハードコード禁止」を担保するか

ドメイン層の関数は、会社設定を**必ず引数で受け取る純粋関数**として書きます。

```ts
export function calcInvoiceTotals(
  lines: readonly InvoiceLineInput[],
  taxRound: TaxRound,        // ← 会社設定を引数で受け取る
): InvoiceTotals
```

呼び出し側が `settings.tax_round` を渡すので、ドメイン層は「どの会社か」を一切知りません。
`organizationId` を受け取らないので、**会社固有の分岐を書こうとしても書けません**。

これは規律ではなく構造による担保です。レビューで見落としても、
そもそも分岐に必要な情報が関数に届きません。

---

## 3. データの読み書き

| 操作 | 経路 | 理由 |
|---|---|---|
| 参照（一覧・詳細） | Server Component から Supabase（anon key + RLS） | ユーザー権限がそのまま効く |
| 更新（申請・承認・送信） | **Server Action / Route Handler 経由のみ** | 検証・監査ログ・権限チェックを必ず通す |
| Webhook / Cron / seed | service role key（サーバー限定） | ユーザーコンテキストが存在しない |

**クライアントから Supabase に直接書き込む経路は作りません。**
書き込みを 1 箇所に集約することで、監査ログの記録漏れを構造的に防ぎます。

### Supabase クライアントの使い分け

| ファイル | 用途 | 鍵 |
|---|---|---|
| `lib/supabase/client.ts` | ブラウザ | anon key |
| `lib/supabase/server.ts` | Server Component / Server Action | anon key + ユーザーの Cookie |
| `lib/supabase/admin.ts` | Webhook / Cron / 精算・送信処理 | **service role key** |

`admin.ts` は ESLint の `no-restricted-imports` で、クライアントコンポーネントからの
import をビルドエラーにします。

---

## 4. 技術選定とその理由

| 項目 | 採用 | 理由 |
|---|---|---|
| バリデーション | **Zod** | 入力検証・DB 設定・AI 出力 JSON の検証を同じスキーマで共有できる |
| PDF 生成 | **@react-pdf/renderer** | Puppeteer / Chromium は Vercel 上で起動が重くタイムアウトしやすい。純 Node で動く |
| フォント | **Noto Sans JP（サブセット化）** | SIL Open Font License で商用再配布可 |
| テスト | **Vitest**（ドメイン層）+ **psql**（RLS） | 純粋関数なので単体テストが容易。RLS は実 DB でしか検証できない |
| 非同期処理 | **Vercel Cron** | Phase 1 の規模でキュー基盤は過剰。予約送信は 5 分間隔で拾う |
| 型生成 | `supabase gen types typescript` | DB スキーマと TS の型を自動同期 |

### PDF 生成で Puppeteer を使わない理由

Vercel の Function は起動のたびに Chromium をロードする必要があり、
数百 MB のバイナリ展開で実行時間制限（要件 19-5）に触れやすくなります。
`@react-pdf/renderer` は純 Node で動くため、この問題が起きません。

---

## 5. 時間のかかる処理

| 処理 | 想定 | 対策 |
|---|---|---|
| 領収書の AI 読取 | 3〜10 秒 | Route Handler（`maxDuration = 60`）。UI は非同期表示 |
| PDF 生成 | 1〜3 秒 | 同上。生成後は保存し、再生成しない |
| 月次集計メール | 数秒 | Cron |
| Sheets 同期 | 件数依存 | Cron。件数が増えたら差分同期へ |

---

## 6. 冪等性と排他制御

| 対象 | 方式 |
|---|---|
| 請求書番号の採番 | 単一 `UPDATE ... RETURNING`（行ロック） |
| 請求書の送信 | `UPDATE ... WHERE status = 'approved'` の更新行数が 0 なら中断 |
| 予約送信 | `approved_at is not null` を条件に含め、承認なしを絶対に拾わない |
| 経費の二重精算 | `settlement_items` の `UNIQUE(expense_id)` |
| メール送信 | `idempotency_key = invoice_id + attempt` |

**「読んでから書く」実装は採番・送信のいずれでも採用しません。** 同時実行で壊れます。

---

## 7. 外部サービスへの依存を切り離す

Google / Resend / AI プロバイダは、いずれもアダプタの背後に置きます。

```
modules/files/    FileStorageProvider  ← Supabase Storage / Google Drive
modules/mail/     MailProvider         ← Resend
modules/ai/       AIProvider           ← OpenAI / Anthropic
```

会社ごとに `integrations` テーブルで ON/OFF でき、
**Google を全部 OFF にしても Company OS は完全に動作します**（要件 8-4）。

---

## 8. Phase 1 の実装順序

| # | ステップ | 完了の判定 |
|---|---|---|
| 0 | リポジトリ初期化・CI・docs | CI が緑になる |
| 1 | 基盤スキーマ + RLS | **RLS 統合テストが通る** |
| 2 | 認証（Google OAuth・メンバー招待） | 未登録ユーザーが弾かれる |
| 3 | 監査ログ基盤 | 承認・送信・設定変更が記録される |
| 4 | 組織設定 UI | 画面から全設定を変更できる |
| 5 | ファイル抽象化 + 画像検証 | 低解像度・白黒画像が拒否される |
| 6 | 経費申請 | 社員が申請できる |
| 7 | AI 読取 | 領収書からフォームが自動入力される |
| 8 | 承認フロー | ステータスが正しく遷移する |
| 9 | 精算 | 精算レコードが更新・削除できない |
| 10 | ダッシュボード | 要件 5-6 の全指標が出る |
| 11 | 月次集計メール | 前月分の集計メールが届く |
| 12 | Drive / Sheets 連携 | OFF でも全機能が動く |
| 13 | **2 社目検証** | **コード変更ゼロで 2 社目が立ち上がる** |
| 14 | 受入テスト | Phase 1 完成条件 14 項目クリア |

現在の進捗は `CHANGELOG.md` を参照してください。

### ステップ 13 は関門

顧客には完全なコピーを引き渡し、以後は各社が自社で管理します（`docs/decisions/0002-repository-strategy.md`）。
そのため、**環境構築でコード修正が 1 行でも必要になった顧客は自力で立ち上げられません**。

ステップ 13 は確認工程ではなく、引き渡し可否を判定する関門として実施します。
`docs/deployment.md` の手順にコード修正が一切現れないことを実地で確認します。
