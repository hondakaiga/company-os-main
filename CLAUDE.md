# CLAUDE.md — Company OS の開発指針

このファイルは Claude Code / Codex がこのリポジトリで作業するときの規範です。
**コードを書く前に必ず読んでください。**

> **作業を始める前に `docs/handover.md` も読んでください。**
> このファイルは「守るべき規範」、`docs/handover.md` は
> 「いまどこまで進んでいて、どう進めればよいか（落とし穴と残りの作業を含む）」です。
> リポジトリ直下に `HANDOVER-LOCAL.md`（git 管理外）があれば、それも読んでください。
> いま構築中の環境に固有の情報が書いてあります。

---

## 1. このプロジェクトが何であるか

Company OS は「1 社のための業務アプリ」ではなく、**複数企業へ展開できる共通コードベース**です。

```
「1 社目が使える」ではなく
「2 社目を設定だけで追加できる」

これが完成条件である
```

顧客ごとに Vercel / Supabase を別建てし、コードは同一のものを使います。
したがって、**会社によって変わる値がコードに入った瞬間にプロジェクトは失敗します**。

---

## 2. 絶対に守る原則

### 2-1. 会社固有ロジックをハードコードしない

**やってはいけない**

```ts
if (company === 'Vertex') { taxRound = 'ceil' }
const prefix = 'Vertex'
const bankName = 'みずほ銀行'
```

**正しい**

```ts
const settings = await getOrganizationSettings(organizationId)
const taxRound = settings.tax_round
const prefix = settings.invoice_number_prefix
```

会社名・登録番号・振込先・勘定科目・立替者・税率端数処理・請求書番号接頭辞・締め日・
メールテンプレート・ファイル区分は、**すべて `organization_settings` で管理**します。

新しい会社固有の値が必要になったら、`src/modules/organizations/settings.ts` に key を追加してください。
**そこに追加せずにコードへ書くことは、いかなる理由があっても認められません。**

### 2-2. 既定値も中立に保つ

`settings.ts` の既定値は「どの会社にも当てはまる値」にしてください。
特定の会社に都合の良い値を既定値にすると、実質的なハードコードになります。

```ts
tax_round: z.enum(['ceil','floor','round']).default('round')  // ○ 一般的な四捨五入
tax_round: z.enum(['ceil','floor','round']).default('ceil')   // × Vertex に寄せている
```

Vertex 固有の値（`tax_round = 'ceil'`、`invoice_number_prefix = 'Vertex'`）は
`scripts/seed-organization.ts` で投入します。

### 2-3. 全業務テーブルに organization_id と RLS

新しいテーブルを作るときは、必ず以下をセットで書きます。1 つでも欠けると
`npm run check:rls` が CI で失敗します。

```sql
create table public.new_table (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  -- ...
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id)
);

alter table public.new_table enable row level security;
alter table public.new_table force row level security;
revoke all on public.new_table from anon, authenticated;
grant select, insert, update on public.new_table to authenticated;

create policy new_table_select on public.new_table
  for select to authenticated using ((select app.is_member(organization_id)));
create policy new_table_insert on public.new_table
  for insert to authenticated with check ((select app.has_role(organization_id, 'member')));
create policy new_table_update on public.new_table
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));
```

- `(select ...)` で包むのは、PostgreSQL に InitPlan として 1 回だけ評価させるためです。素で呼ぶと行ごとに評価され遅くなります。
- **DELETE ポリシーは原則として書きません。** 削除が必要なら `deleted_at` を使ってください。
- ビューには必ず `with (security_invoker = true)` を付けます。付け忘れると作成者権限で評価され、RLS が無効になります。

### 2-4. 金額は bigint の整数（円単位）

浮動小数点を使わないでください。除算が必要な場合は
`src/modules/shared/domain/integer-math.ts` の `divideAndRound` を使います。

### 2-5. 秘密情報をコミットしない

`.env.local` のみに書き、`.env.example` には変数名だけを書きます。
CI で `gitleaks` が走るため、コミットすると検出されます。

---

## 3. レイヤ構成

依存の向きは **UI → ドメイン → インフラ** の一方向です。逆流させないでください。

| 層 | 場所 | 役割 | 禁止 |
|---|---|---|---|
| UI / ルーティング | `src/app`, `src/components` | 画面、Server Actions、Route Handler | 業務ルールを書かない。SQL を書かない |
| ドメイン | `src/modules/*/domain` | 税計算・採番・期日・パース・ステータス遷移 | **会社固有の値を持たない。設定は引数で受け取る。I/O をしない** |
| リポジトリ | `src/modules/*/repository.ts` | DB アクセス | 業務判断をしない |
| インフラ | `src/lib/*` | Supabase / Resend / Google / AI のアダプタ | 業務判断をしない |

**ドメイン層は純粋関数だけで構成します。** DB もネットワークも触らないので、
すべて単体テストで検証できます。ここに業務ルールを集めることが、
「会社固有ロジックが紛れ込まない」ことの担保になります。

---

## 4. 触るときに特に注意が必要な箇所

以下は間違えると実害が出ます。変更する場合は必ずテストを追加してください。

| 箇所 | なぜ危険か |
|---|---|
| `modules/invoices/domain/tax.ts` | 端数処理の位置を誤ると全請求書の金額がずれる。**行ごとに税額を計算して合算する実装はインボイス制度違反**。行単位の税額を返す関数を作らないこと |
| `app.next_invoice_sequence()` | 単一 UPDATE ... RETURNING で採番している。「読んでから書く」実装に変えると同時発行で番号が重複する |
| `invoices` のステータス遷移 | 作成＝送信ではない。承認を経由しない送信経路を作らないこと。予約送信も `approved_at is not null` を必ず条件に含めること |
| `settlements` / `audit_logs` | 追記のみ。UPDATE / DELETE のトリガと権限剥奪を外さないこと（電子帳簿保存法） |
| RLS ポリシー | 1 テーブルの漏れが他組織へのデータ漏洩になる。`npm run check:rls` と RLS 統合テストを必ず通すこと |

---

## 5. 作業の進め方

1. **いきなり全コードを生成しない。** 設計 → スキーマ → 実装の順に進めます。
2. 各ステップで、一般的な SaaS のベストプラクティスに基づいて合理的に判断し、
   不必要に細かい確認を求めないでください。
3. ただし以下は**実行前に必ず報告し、承認を得てください**（要件 17-1）。
   - セキュリティに関わる判断
   - データ消失の可能性がある操作
   - Google Cloud の設定変更
   - Supabase 本番環境の変更
   - **課金が発生する設定**
   - 外部公開
4. 重要な設計判断は `docs/decisions/` に ADR として残してください。

---

## 6. コミット前のチェック

```bash
npm run verify                 # 型 + Lint + 単体テスト + ハードコード検査
npm run verify:db              # migration 適用 + RLS + 不変性（DATABASE_URL が必要）
npm run verify:second-company  # 2 社立ち上げ + 完成条件の検証（DATABASE_URL が必要）
```

`verify:second-company` が**完成条件そのもの**です。
実際に業種も設定も違う 2 社を立ち上げ、申請 → 承認 → 精算まで通し、
データが混ざらないことを確認します。ここが落ちたらマージしないでください。

`npm run check:hardcoding` と `npm run check:vercel` は `verify` に含まれています。

- `check:hardcoding` … 会社名・登録番号・金融機関名・組織 ID での分岐がコードに入ると失敗します
- `check:vercel` … `vercel.json` に Vercel が知らない項目があると失敗します。
  この誤りはローカルのビルドでは検出されず、デプロイした瞬間に初めて失敗します。
  **JSON にコメントは書けません。** 説明は呼び出される Route Handler のコメントに書いてください

---

## 7. 参照すべきドキュメント

| ファイル | 内容 |
|---|---|
| **`docs/handover.md`** | **引き継ぎ書。現在地・進め方・落とし穴・残りの作業（最初に読む）** |
| `docs/requirements.md` | 要件定義書（原典） |
| `docs/design-proposal.md` | 設計提案書と確定事項 |
| `docs/architecture.md` | アーキテクチャ |
| `docs/database.md` | テーブル定義と設計意図 |
| `docs/security.md` | RLS・権限・監査ログ |
| `docs/coding-rules.md` | コーディング規約 |
| `docs/deployment.md` | 新規顧客の環境構築手順 |
| `docs/operations.md` | 運用・障害対応 |
| `docs/acceptance.md` | 受入テスト（完成条件 14 項目の確認方法） |
| `docs/integrations.md` | 外部連携（Google / Resend / AI）の仕様 |
| `docs/decisions/` | 設計判断の記録（ADR） |
| `docs/manual/` | **利用者向けの説明書**（社員向け・管理者向け）。画面や権限を変えたら一緒に直す |
