# Company OS 設計提案書（実装着手前の提示）

- 対象：`requirements.md`（要件定義・実装指示書）第20章「最初に提示すること」
- 作成日：2026-09-06
- ステータス：**承認済み（2026-09-06）**。第10章の確定事項に基づき、`/docs` 配下の設計ドキュメント作成と Phase 1 実装に着手します。

---

## 0. はじめに

### 0-1. 現状確認（STEP 1）

| 項目 | 状態 |
|---|---|
| `~/Documents/company-os` | **存在するが空**。Git リポジトリ未初期化 |
| 既存コード | なし（ゼロからの構築） |

つまり、既存資産との整合を気にせず、最初から「型」として正しい構造で作れる状態です。

### 0-2. 本書の位置づけ

要件定義書は業務仕様として非常によく書けており、**大きな方針転換が必要な箇所はありません**。
本書は以下の3つで構成します。

1. 第20章で求められた8項目の設計提示（1章〜8章）
2. 要件定義書の記述をそのまま実装すると問題が出る箇所の指摘と決定内容（9章）
3. 確定事項と次のアクション（10章）

9章には要件定義書の記述を変更する決定が4件含まれます。特に **LINE経由のGoogleログイン（9-3）と電子帳簿保存法の区分（9-4）** は、後から気づくと作り直しになる種類のものです。

---

## 1. 推奨アーキテクチャ

### 1-1. 全体像

```
┌─────────────────────────────────────────────────────────┐
│  ブラウザ（PC / スマホ / LINE経由）                        │
└───────────────┬─────────────────────────────────────────┘
                │ HTTPS
┌───────────────▼─────────────────────────────────────────┐
│  Vercel（顧客ごとに1プロジェクト）                         │
│                                                          │
│  Next.js App Router                                      │
│   ├ app/          画面・Server Actions・Route Handlers    │
│   ├ modules/      業務ロジック（ドメイン層）               │
│   └ lib/          外部サービスのアダプタ                   │
│                                                          │
│  Vercel Cron  … 予約送信 / 月次集計メール / Sheets同期     │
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

### 1-2. レイヤ構成と依存の向き

会社固有ロジックがコードに紛れ込むのを構造的に防ぐため、3層に分けます。

| 層 | 置き場所 | 役割 | 禁止事項 |
|---|---|---|---|
| **UI / ルーティング層** | `src/app`, `src/components` | 画面、Server Actions、Route Handler | 業務ルールを書かない。SQL を書かない |
| **ドメイン層** | `src/modules/*` | 業務ロジック。税計算・採番・承認遷移・集計 | 会社名・固定値を書かない。**設定は引数で受け取る** |
| **インフラ層** | `src/lib/*` | Supabase / Resend / Google / AI のアダプタ | 業務判断をしない |

依存の向きは **UI → ドメイン → インフラ** の一方向です。

**この構造が「ハードコード禁止」を担保する仕組み**になります。ドメイン層の関数は、会社設定を必ず引数で受け取る純粋関数として書きます。

```ts
// modules/invoices/domain/tax.ts
export type TaxRound = 'ceil' | 'floor' | 'round'

export function calcInvoiceTotals(
  lines: InvoiceLine[],
  taxRound: TaxRound,          // ← 会社設定を引数で受け取る
): InvoiceTotals { ... }
```

呼び出し側が `org.settings.tax_round` を渡すので、ドメイン層は「どの会社か」を一切知りません。結果として会社固有の分岐が書けなくなります。

### 1-3. データ読み書きの原則

| 操作 | 経路 | 理由 |
|---|---|---|
| 参照（一覧・詳細） | Server Component から Supabase（anon key + RLS） | RLS でユーザー権限がそのまま効く |
| 更新（申請・承認・送信） | **Server Action / Route Handler 経由のみ** | バリデーション・監査ログ・権限チェックを必ず通すため |
| Webhook / Cron / seed | service role key（サーバー限定） | ユーザーコンテキストが存在しない処理のため |

**クライアントから Supabase に直接書き込む経路は作りません。** 書き込みを1箇所に集約することで、監査ログの記録漏れを構造的に防ぎます。

### 1-4. 主要な技術選定

| 項目 | 採用 | 理由 |
|---|---|---|
| バリデーション | **Zod** | 入力検証とDB型・AI出力JSONの検証を同じスキーマで共有できる |
| PDF生成 | **@react-pdf/renderer** | Puppeteer/Chromium は Vercel 上で起動が重くタイムアウトしやすい。React PDF は純Nodeで動き、日本語フォント埋め込みも可能 |
| フォント | **Noto Sans JP（サブセット化）** | SIL Open Font License で商用再配布可。全文字だと数MBなのでサブセット化 |
| テスト | **Vitest**（ドメイン層）+ **統合テスト**（RLS） | 税計算・採番・パーサは純粋関数なのでテストが容易 |
| 非同期処理 | **Vercel Cron** | Phase 1 の規模ではキュー基盤は過剰。予約送信は分単位のcronで拾う |
| 型生成 | `supabase gen types typescript` | DBスキーマとTSの型を自動同期 |

### 1-5. 重い処理・時間のかかる処理

| 処理 | 想定時間 | 対策 |
|---|---|---|
| 領収書のAI読取 | 3〜10秒 | Route Handler（`maxDuration = 60`）。UIは非同期表示 |
| PDF生成 | 1〜3秒 | 同上。生成後は Storage/Drive に保存し、次回以降は再生成しない |
| 月次集計メール | 数秒 | Cron |
| Sheets同期 | 件数依存 | Cron。件数が増えたら差分同期へ |

---

## 2. DB構成

### 2-1. 設計の前提

| 原則 | 内容 |
|---|---|
| マルチテナント | 全業務テーブルに `organization_id`（NOT NULL, FK）。RLS で分離 |
| 金額 | **`bigint`**（円単位の整数）。※要件書は `integer` ですが理由は9-1参照 |
| 時刻 | `timestamptz`。表示時にJST変換 |
| 削除 | 論理削除（`deleted_at`）。請求書・経費・精算は**物理削除を権限レベルで剥奪** |
| 共通列 | `created_at` / `updated_at` / `created_by` / `updated_by` |
| ID | `uuid`（`gen_random_uuid()`） |

### 2-2. ER図（主要部分）

```mermaid
erDiagram
    organizations ||--o{ organization_settings : has
    organizations ||--o{ organization_members : has
    organizations ||--o{ departments : has
    organizations ||--o{ partners : has
    organizations ||--o{ expense_categories : has
    organizations ||--o{ payment_terms : has
    organizations ||--o{ integrations : has
    organizations ||--o{ audit_logs : has

    users ||--o{ organization_members : belongs
    departments ||--o{ organization_members : assigned

    organization_members ||--o{ expenses : submits
    expense_categories ||--o{ expenses : classifies
    partners ||--o{ expenses : "paid to"
    expenses ||--o{ receipts : has
    receipts }o--|| files : stores
    expenses ||--o{ ai_reviews : "extracted by"
    expenses ||--o{ approvals : "approved via"

    settlements ||--|{ settlement_items : contains
    expenses ||--o| settlement_items : "settled in"

    partners ||--o{ invoices : "billed to"
    payment_terms ||--o{ partners : defines
    invoices ||--|{ invoice_items : contains
    invoices ||--o{ email_messages : "sent via"
    invoices }o--o| invoices : corrects
    invoice_counters ||--o{ invoices : numbers

    partners ||--o{ received_invoices : "issued by"
    received_invoices }o--|| files : stores
```

### 2-3. テーブル一覧

#### (A) 基盤

| テーブル | 主なカラム | 備考 |
|---|---|---|
| `organizations` | `id`, `slug`, `name`, `legal_name`, `invoice_registration_number`, `postal_code`, `address`, `tel`, `email`, `is_active` | 1環境1レコード運用だが複数可能 |
| `organization_settings` | `organization_id`, `key`, `value(jsonb)`, `updated_by` | UNIQUE(org, key)。**会社固有情報の置き場** |
| `users` | `id`(= auth.users.id), `email`, `display_name`, `avatar_url` | Supabase Auth のプロフィール |
| `organization_members` | `organization_id`, `user_id`(nullable), `invited_email`, `role`, `department_id`, `employee_code`, `is_active`, `deleted_at` | **`user_id` が NULL = 招待済み未ログイン** |
| `departments` | `organization_id`, `name`, `parent_id`, `sort_order` | |
| `roles` / `permissions` | | Phase 1 では `role` enum で運用。テーブルは将来用に定義のみ（9-5参照） |
| `partners` | `organization_id`, `name`, `kana`, `category`, `department`, `contact_name`, `email`, `address`, `invoice_registration_number`, `payment_term_id`, `is_customer`, `is_vendor` | **請求先と支払先を共用** |
| `payment_terms` | `organization_id`, `code`, `label`, `rule(jsonb)` | 支払サイト定義（2-6参照） |
| `files` | `organization_id`, `provider`, `bucket`, `path`, `google_drive_file_id`, `filename`, `mime_type`, `size_bytes`, `sha256`, `uploaded_by`, `uploaded_at` | Storage / Drive を抽象化 |
| `workflows` / `workflow_steps` / `approvals` | `target_type`, `target_id`, `step_no`, `approver_id`, `action`, `comment`, `acted_at` | 経費・請求書・将来の稟議で共用 |
| `integrations` | `organization_id`, `provider`, `is_enabled`, `config(jsonb)`, `secret_ref` | Drive / Sheets / Slack / AI の ON/OFF と設定 |
| `audit_logs` | `organization_id`, `actor_user_id`, `action`, `target_type`, `target_id`, `before(jsonb)`, `after(jsonb)`, `ip`, `user_agent`, `created_at` | **追記のみ。UPDATE/DELETE 権限を剥奪** |

#### (B) 経費モジュール

| テーブル | 主なカラム | 備考 |
|---|---|---|
| `expense_categories` | `organization_id`, `code`, `name`, `sort_order`, `is_unknown`, `is_active` | **会社ごとに定義。`is_unknown = true` が「わからない」** |
| `expenses` | `organization_id`, `payer_member_id`, `payer_name_other`, `used_on`, `category_id`, `amount(bigint)`, `tax_rate_type`, `payment_method`, `description`, `partner_id`, `partner_name_raw`, `has_receipt`, `note`, `status`, `submitted_at`, `approved_by`, `approved_at`, `settlement_id` | |
| `receipts` | `expense_id`, `file_id`, `sort_order`, `captured_at`, `width_px`, `height_px`, `color_depth`, `dpi_estimated`, `is_color`, `thumbnail_file_id` | 複数可。**スキャナ保存要件のため画像仕様を保存**（9-4） |
| `settlements` | `organization_id`, `member_id`, `amount(bigint)`, `settled_at`, `settled_by`, `method`, `note`, `reversal_of_settlement_id` | **UPDATE/DELETE 禁止** |
| `settlement_items` | `settlement_id`, `expense_id`, `amount(bigint)` | UNIQUE(expense_id) で二重精算を防止 |
| `ai_reviews` | `organization_id`, `target_type`, `target_id`, `provider`, `model`, `raw_response(jsonb)`, `extracted(jsonb)`, `confidence`, `accepted(jsonb)`, `created_at` | AI出力と人間の最終値を両方保存し、精度を後から測れるようにする |

**enum 定義**

```
expense_status      : draft | submitted | approved | awaiting_settlement | settled | returned | rejected
payment_method      : personal_advance | corporate_card | petty_cash
tax_rate_type       : rate_10 | rate_8 | exempt | unknown
member_role         : owner | admin | member | viewer
```

#### (C) 請求書モジュール

| テーブル | 主なカラム | 備考 |
|---|---|---|
| `invoices` | `organization_id`, `invoice_number`, `partner_id`, `bill_to_snapshot(jsonb)`, `issue_date`, `due_date`, `subject`, `status`, `subtotal_10`, `tax_10`, `subtotal_8`, `tax_8`, `total`, `scheduled_at`, `approved_by`, `approved_at`, `sent_at`, `pdf_file_id`, `corrects_invoice_id`, `discarded_at`, `discard_reason` | **UNIQUE(organization_id, invoice_number)** |
| `invoice_items` | `invoice_id`, `line_no`, `name`, `quantity`, `unit_price(bigint)`, `tax_rate_type`, `line_amount(bigint)` | `line_amount` は保存するが、計算は必ずサーバー |
| `invoice_counters` | `organization_id`, `year`, `doc_type`, `last_number` | PK(org, year, doc_type)。**原子的採番** |
| `received_invoices` | `organization_id`, `partner_id`, `issuer_name_raw`, `invoice_number_raw`, `amount(bigint)`, `issue_date`, `due_date`, `file_id`, `status`, `paid_on`, `payment_method`, `received_at`, `source`, `raw_email(jsonb)` | 状態：`unconfirmed / confirmed / paid` |
| `email_messages` | `organization_id`, `provider_message_id`, `to`, `cc`, `bcc`, `subject`, `body`, `related_type`, `related_id`, `status`, `error`, `sent_at` | 送信記録 |
| `email_events` | `email_message_id`, `event`, `payload(jsonb)`, `occurred_at` | Resend Webhook（delivered / bounced / complained） |

**invoice_status**

```
draft → pending_approval → approved → sending → sent
                         → scheduled → sending → sent
                         → discarded
```

### 2-4. 「請求書番号を欠番なく、重複なく」の実装

要件（6-3）は「欠番を作らない」かつ「破棄しても番号は消費したまま記録を残す」なので、**採番は請求書の作成（保存）時**に行います。

```sql
-- 単一 UPDATE ... RETURNING で行ロックを取り、原子的に採番する
insert into invoice_counters (organization_id, year, doc_type, last_number)
values ($1, $2, $3, 0)
on conflict (organization_id, year, doc_type) do nothing;

update invoice_counters
   set last_number = last_number + 1
 where organization_id = $1 and year = $2 and doc_type = $3
returning last_number;
```

- 単一の `UPDATE` 文なので、同時実行時は片方が行ロックを待ち、**重複は発生しません**（採番シーケンスを別トランザクションで読んで書く実装は絶対に採用しません）。
- 破棄しても `invoices` レコードは `status = 'discarded'` で残るため、**番号は欠番になりません**。
- 保険として `UNIQUE(organization_id, invoice_number)` を張ります。

**番号書式**は会社設定から組み立てます。

```
{prefix}-{year}-{seq:4桁ゼロ埋め}   例：Vertex-2026-0001
```

### 2-5. 消費税計算（インボイス制度対応）

要件6-2の仕様をそのまま純粋関数として実装します。**行ごとに税額を計算して合算する実装は型レベルで作れないようにします。**

```ts
// 1. 行金額 = floor(数量 × 単価)
const lineAmount = Math.floor(quantity * unitPrice)

// 2. 税率ごとに集計してから、税率ごとに1回だけ端数処理
const base10 = sum(lines.filter(l => l.rate === 10).map(lineAmount))
const base8  = sum(lines.filter(l => l.rate ===  8).map(lineAmount))

const tax10 = roundFn(base10 * 0.10)   // roundFn は org設定 tax_round
const tax8  = roundFn(base8  * 0.08)

const total = base10 + base8 + tax10 + tax8
```

**検算例**（`tax_round = ceil`、Vertex 初期値）

| 項目 | 値 |
|---|---|
| 10%対象 | 10,000 |
| 8%対象 | 3,333 |
| 消費税(10%) | `ceil(1000.0)` = 1,000 |
| 消費税(8%) | `ceil(266.64)` = **267** |
| 合計 | **14,600** |

**端数処理と浮動小数点について**：`ceil` を使う場合、`base * 0.08` の浮動小数点誤差が結果を1円ずらす懸念があります。実際に 1円〜2,000万円の全整数で `Math.ceil(b * 0.08)` と整数演算の切上げを突き合わせて検証したところ、**現実的な金額範囲では差は発生しませんでした**。とはいえ将来の税率追加や金額拡大で保証が崩れるため、**実装は整数演算（`ceil(base * 8 / 100)` を余りの有無で判定）で統一**し、この検証テストをリグレッションテストとして残します。

### 2-6. 支払期日の自動計算

`payment_terms.rule` を JSONB で持ち、ルールエンジン化します。会社ごと・取引先ごとに増やせます。

| `code` | `rule` | 請求日 2026/08/27 の結果 |
|---|---|---|
| `month_end_next_month` | `{"type":"month_end","offset_months":1}` | 2026/09/30 |
| `month_end_2months` | `{"type":"month_end","offset_months":2}` | 2026/10/31 |
| `next_month_10` | `{"type":"day_of_month","offset_months":1,"day":10}` | 2026/09/10 |
| `next_month_20` | `{"type":"day_of_month","offset_months":1,"day":20}` | 2026/09/20 |
| `days_after_30` | `{"type":"days_after","days":30}` | 2026/09/26 |
| 未設定 | フォールバック = `month_end_next_month` | 2026/09/30 |

- 計算は JST 固定（`Asia/Tokyo`）で行います。UTC で計算すると日付が1日ずれます。
- `day_of_month` で指定日が存在しない月（例：31日指定の2月）は月末に丸めます。

### 2-7. 電子帳簿保存法の検索要件（第11章）

「取引年月日・取引金額・取引先」の3項目で、発行請求書・受領請求書・経費を**横断検索**できるビューを作ります。

```sql
create view v_ebook_documents as
  select 'invoice'          as doc_type, id, organization_id,
         issue_date         as transaction_date,
         total              as amount,
         partner_id, pdf_file_id as file_id
    from invoices where discarded_at is null
  union all
  select 'received_invoice', id, organization_id, issue_date, amount, partner_id, file_id
    from received_invoices
  union all
  select 'expense', id, organization_id, coalesce(used_on, submitted_at::date), amount, partner_id, null
    from expenses where deleted_at is null;
```

検索UIはこのビュー1本を叩きます。3項目の組み合わせ検索・範囲検索に対応し、`(organization_id, transaction_date)` と `(organization_id, amount)` に索引を張ります。

---

## 3. 認証・RLS設計

### 3-1. ログインの流れ

```
① Google OAuth（Supabase Auth）
        ↓ 成功
② allowed_email_domains チェック（会社設定）
        ↓ 通過
③ organization_members に登録があるか？
        │
        ├ user_id で一致        → ログイン可
        ├ invited_email で一致  → user_id を紐付けてログイン可（初回ログイン）
        └ 該当なし              → サインアウト＋「管理者に登録を依頼してください」画面
```

**ポイントは「先にメンバー登録、後からログイン」**です。管理者が `organization_members` にメールアドレスで招待を登録しておき、本人が初めて Google ログインしたときに `user_id` を紐付けます。これにより「Googleアカウントを持っていれば誰でも入れる」状態を防ぎます。

チェックは `middleware.ts` で行い、未登録ユーザーは業務画面に一切到達しません。加えて RLS により、仮に画面に到達しても**どのテーブルも0行**しか返りません（二重の防壁）。

### 3-2. 組織コンテキストの解決方式

RLS で「自組織のみ」を判定する方法は2案あります。

| 案 | 方式 | 長所 | 短所 |
|---|---|---|---|
| **A（採用）** | `SECURITY DEFINER` ヘルパー関数で `organization_members` を参照 | ロール変更が即時反映。実装が単純 | 行ごとに関数評価されると遅い → `(select ...)` で包んで対処 |
| B | JWT カスタムクレームに `org_id` / `role` を埋め込む | 高速（DB参照ゼロ） | ロール変更がトークン再発行まで反映されない |

**A を採用します。** Phase 1 の規模では性能問題は出ず、「ロールを剥奪したのにまだ操作できる」という事故を避けられるためです。性能が問題になった時点で B へ移行できるよう、判定はヘルパー関数に集約します。

```sql
-- 無限再帰を避けるため SECURITY DEFINER で定義する
create function app.is_member(org uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from organization_members m
     where m.organization_id = org
       and m.user_id = auth.uid()
       and m.is_active and m.deleted_at is null
  );
$$;

create function app.has_role(org uuid, min_role text) returns boolean ...
-- ロール階層：viewer(1) < member(2) < admin(3) < owner(4)
```

### 3-3. RLS ポリシーの型

全業務テーブルに以下4本を機械的に適用します。

```sql
alter table expenses enable row level security;
alter table expenses force row level security;   -- テーブル所有者にも適用

create policy sel on expenses for select
  using ( (select app.is_member(organization_id)) );

create policy ins on expenses for insert
  with check ( (select app.is_member(organization_id)) );

create policy upd on expenses for update
  using       ( (select app.has_role(organization_id,'member')) )
  with check  ( (select app.is_member(organization_id)) );

-- DELETE ポリシーは作らない（＝誰も削除できない）
revoke delete on expenses from authenticated, anon;
```

- `(select ...)` で包むのは、PostgreSQL が結果をキャッシュ（InitPlan化）して行ごとの再評価を避けるためです。
- **`expenses` / `invoices` / `settlements` / `audit_logs` は DELETE 権限そのものを剥奪**します。ポリシーの書き忘れではなく、権限レベルで削除できない状態にします（電帳法・第11章の要件）。

### 3-4. 操作権限のマトリクス

| 操作 | viewer | member | admin | owner |
|---|---|---|---|---|
| 経費の閲覧（自分） | ✓ | ✓ | ✓ | ✓ |
| 経費の閲覧（全員） | ✓ | | ✓ | ✓ |
| 経費の申請 | | ✓ | ✓ | ✓ |
| 経費の承認・差戻し | | | ✓ | ✓ |
| **精算の実行** | | | ✓ | ✓ |
| 請求書の作成 | | ✓ | ✓ | ✓ |
| **請求書の送信・予約承認** | | | ✓ | ✓ |
| マスタ管理（取引先・科目） | | | ✓ | ✓ |
| 組織設定・メンバー管理 | | | | ✓ |

**権限チェックは RLS と Server Action の両方で行います。** RLS だけに頼ると「アプリのバグでRLSをすり抜けるパスができた」ときに無防備になり、アプリ層だけに頼ると SQL 直叩きで抜けます。

### 3-5. 鍵の扱い

| 鍵 | 置き場所 | 対策 |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | クライアント可 | RLS 前提なので公開可 |
| `SUPABASE_SERVICE_ROLE_KEY` | **サーバーのみ** | `lib/supabase/admin.ts` の1ファイルからのみ import 可。ESLint の `no-restricted-imports` でクライアントからの import をビルドエラーにする |
| AI APIキー / Resend APIキー | **サーバーのみ** | 同上 |
| Google の認証情報 | **DB に暗号化保存** | 4-2 参照 |

---

## 4. Google 連携方針

### 4-1. 基本方針

```
Supabase = 正本データ（Single Source of Truth）
Google   = 認証・ファイル保管・閲覧のための「外付け」
```

Google が落ちても、Google 連携を OFF にしても、Company OS は完全に動作します。`integrations` テーブルで機能ごとに ON/OFF できる構造にします。

### 4-2. Google Drive — サービスアカウント方式を推奨

要件書は「会社ごとに連携情報を持つ」とだけ書かれています。実装方式として2案あり、**サービスアカウント方式を採用**します。

| 案 | 内容 | 評価 |
|---|---|---|
| ユーザーOAuth（会社共有アカウント） | 会社の Google アカウントで一度認可し、refresh token を保存 | **不採用**。①**Google の OAuth 審査対象になり得る**（`drive` スコープは機密スコープ扱い）②パスワード変更・2段階認証の設定変更・不審なアクセス検知で **refresh token が失効**し、再認可作業が発生する ③失効に気づかないと領収書の保存が静かに止まる |
| **サービスアカウント** | 顧客の Google Cloud でサービスアカウントを作り、共有ドライブにメンバー追加する | **採用**。①**OAuth 審査が不要** ②トークンが失効しない ③権限範囲を共有ドライブ内に限定できる ④設定の手間は OAuth 方式とほぼ同じ |

会社の共有アカウントで運用する前提であれば「退職で壊れる」リスクはありませんが、**トークン失効と OAuth 審査の2点はサービスアカウントでしか回避できない**ため、こちらを採用します。

なお保存処理は `FileStorageProvider` インターフェース（4-3）の背後にあるため、将来ユーザーOAuth方式が必要になっても、実装を1つ追加するだけで切り替えられます。

- 保存先は**個人 My Drive ではなく共有ドライブ**（要件8-2に合致）。
- 顧客の Workspace 管理者に「共有ドライブにサービスアカウントを編集者として追加する」作業を1回だけお願いします（手順は `docs/deployment.md` に記載）。
- サービスアカウントの JSON 鍵は `integrations.secret_ref` 経由で暗号化保存します（**Supabase Vault** を使用。Vault が使えない場合はアプリ層 AES-256-GCM）。

**Supabase に必ず保持する情報**（要件8-2のとおり）

```
file_id / organization_id / provider / google_drive_file_id
uploaded_by / uploaded_at / sha256
```

Drive 側でフォルダを移動されても `google_drive_file_id` で追跡できるため、**フォルダ構造に依存しません**。

### 4-3. ファイル保存の抽象化

```ts
interface FileStorageProvider {
  put(input: PutInput): Promise<StoredFile>
  getSignedUrl(file: StoredFile, ttlSec: number): Promise<string>
  // delete は定義しない（電帳法対応。物理削除を作らせない）
}
```

実装は `SupabaseStorageProvider` と `GoogleDriveProvider` の2つ。`integrations.google_drive.is_enabled` で切り替えます。**OFF の場合は Supabase Storage**（要件8-2）。

保存パスは要件6-7のとおり、取引先マスタの `category` から**自動決定**します。

```
{区分フォルダ} / {取引先名} / {YYYYMMDD}_{請求概要}.pdf
例：01_発行_売上 / 株式会社サンプル / 20260827_8月分業務委託.pdf
```

- 区分の定義（`売上 → 01_発行_売上` 等）は `organization_settings` に持ち、**3つ以上に増やせます**。
- ファイル名に使えない文字（`/ \ : * ? " < > |`）は除去、長すぎる場合は切り詰め。
- **同名衝突時は請求書番号を付与**して回避します。

### 4-4. Google Sheets — 一方向同期

```
Supabase ──(上書き)──> Sheets     ※逆方向は行わない
```

- 用途は経理向けの一覧・集計・エクスポートに限定。
- 同期は「対象シートをクリアして全件書き直す」方式。Sheets 側でセルを消されても列を動かされても、次回同期で正しい状態に戻り、**正本データには一切影響しません**。
- 会社ごとに `google_sheet_id` と ON/OFF を設定。

### 4-5. OAuth スコープの分離

| 用途 | スコープ | 審査 |
|---|---|---|
| ログイン | `openid` / `email` / `profile` | **不要** |
| Drive | サービスアカウント（`drive`） | **不要**（ユーザーデータにアクセスしないため） |
| Sheets | サービスアカウント（`spreadsheets`） | **不要** |

**ログイン用の OAuth クライアントと、Drive/Sheets 用のサービスアカウントを完全に分離します。** これにより Google の審査（機密スコープ・制限付きスコープ）を回避できます。要件19-9のリスクへの回答です。

---

## 5. メール送信方針

### 5-1. Resend の構成

| 項目 | 内容 |
|---|---|
| 送信ドメイン | **顧客のドメインのサブドメイン**（例：`mail.example.co.jp`）を推奨 |
| DNS レコード | **SPF / DKIM / DMARC を必ず登録**。未登録では迷惑メール判定される |
| 送信元 | `organization_settings.mail_from_address` / `mail_from_name` |
| BCC | `mail_bcc`（控え） |
| 受信 | `invoice@{サブドメイン}`（Inbound Webhook） |

**サブドメインを推奨する理由**：顧客の本体ドメイン（`example.co.jp`）で送信すると、SPF/DMARC の設定ミスが顧客の通常業務メールの到達性に影響します。サブドメインを切れば影響を隔離できます。

### 5-2. 請求書メールの送信フロー（二重送信の防止）

```
[承認者が「送信する」を押す]
        ↓
① UPDATE invoices SET status='sending'
     WHERE id=$1 AND status='approved'    ← 更新行数が0なら即中断
        ↓
② PDF生成（未生成の場合のみ）
        ↓
③ Resend API 送信（idempotency key = invoice_id + attempt）
        ↓
④ email_messages に記録 / audit_logs に記録
        ↓
⑤ UPDATE invoices SET status='sent', sent_at=now()
```

**①の「更新行数が0なら中断」が排他制御の本体です。** 2人が同時にボタンを押しても、DBの行ロックにより片方しか `approved → sending` の遷移に成功しません。ボタンの二度押し防止（UI側）だけでは不十分です。

途中で失敗した場合は `status='approved'` に戻し、`email_messages.status='failed'` とエラー内容を記録して再送可能にします。

### 5-3. 予約送信

```sql
-- Cron（5分間隔）が拾うクエリ
select * from invoices
 where status = 'scheduled'
   and approved_at is not null      -- ★承認されていないものは絶対に拾わない
   and scheduled_at <= now();
```

`approved_at is not null` が要件6-1の絶対要件2（予約送信も承認必須）の実装です。承認されていない予約は、時刻が来ても永久に送信されません。

### 5-4. メール本文

要件7-3のとおり、**本文に金額・請求書番号・支払期限を書きません**。詳細は添付PDFのみに記載します。件名には請求概要を含めます。

```
件名：【請求書】{件名}（{自社名}）
```

本文テンプレートは `organization_settings` に持ち、会社ごとに差し替え可能にします。

### 5-5. 受領請求書（Inbound）

```
取引先 → 顧客のメールアドレス
   ↓ 顧客が転送設定
invoice@{サブドメイン}
   ↓ Resend Inbound Webhook（署名検証必須）
Company OS
   ↓
PDF添付を抽出 → files へ保存
   ↓
AI で読取（発行元・請求書番号・金額・支払期日）
   ↓
received_invoices（status = 'unconfirmed'）
```

- **Webhook の署名検証は必須**です。検証しないと誰でも偽の請求書を投入できます。
- **AI の抽出結果を自動で支払済にはしません**（要件6-8）。必ず人が確認します。
- 添付が無い／PDFでないメールも `raw_email` として記録し、UIで「要確認」として一覧に出します（取りこぼしを防ぐため）。
- 支払期日が近いものを管理画面で警告表示します。

### 5-6. 送信記録と到達性の監視

| 記録 | 内容 |
|---|---|
| `email_messages` | 宛先・件名・本文・ステータス・エラー・送信日時 |
| `email_events` | Resend Webhook 経由の `delivered` / `bounced` / `complained` |

バウンスが発生したら管理画面に警告を出します。**送っただけで届いていない状態を検知できるようにする**ことが目的です。

---

## 6. ディレクトリ構成

要件書第12章をベースに、テスト・CI・ドメイン層を明示的に加えたものです。

```
company-os/
├ CLAUDE.md                       Claude Code 向け開発指針（ハードコード禁止の徹底等）
├ AGENTS.md                       エージェント向け作業ルール
├ README.md
├ LICENSE                         使用許諾条件（著作権は開発元。改変後は保守対象外）
├ VERSION                         元本の世代（例：1.0.0）
├ CHANGELOG.md                    変更履歴。顧客が自分の世代を把握するため
├ .env.example                    変数名のみ。値は書かない
├ .gitignore                      .env.local, .vercel, node_modules
├ .github/
│   ├ workflows/ci.yml            型チェック / Lint / ビルド / テスト / 秘密情報スキャン
│   └ dependabot.yml              脆弱性の自動検知
├ docs/
│   ├ requirements.md             要件定義書（本プロジェクトの原典）
│   ├ architecture.md
│   ├ database.md                 ER図・テーブル定義・enum
│   ├ security.md                 RLS方針・鍵の扱い・監査ログ
│   ├ integrations.md             Google / Resend / AI
│   ├ coding-rules.md             層の責務・命名・禁止事項
│   ├ ui-rules.md
│   ├ deployment.md               新規顧客の環境構築手順（第15章）
│   ├ operations.md               障害時の対処・設定変更手順（第14章）
│   └ decisions/                  ADR（設計判断の記録）
│       ├ 0001-multitenant-rls.md
│       ├ 0002-tax-rounding.md
│       └ ...
├ supabase/
│   ├ migrations/                 001_base.sql, 002_expenses.sql, ...
│   ├ functions/                  app.is_member 等のヘルパー
│   └ seed.sql                    開発用のダミーデータ
├ src/
│   ├ app/
│   │   ├ (auth)/                 ログイン・未登録案内
│   │   ├ (app)/                  業務画面
│   │   │   ├ expenses/
│   │   │   ├ settlements/
│   │   │   ├ invoices/
│   │   │   ├ received-invoices/
│   │   │   ├ partners/
│   │   │   └ settings/           組織設定・科目・メンバー
│   │   └ api/
│   │       ├ cron/               予約送信 / 月次メール / Sheets同期
│   │       └ webhooks/resend/    Inbound・配信イベント
│   ├ modules/
│   │   ├ organizations/          settings の型付きアクセサ
│   │   ├ auth/
│   │   ├ workflow/
│   │   ├ expenses/
│   │   │   ├ domain/             ★純粋関数（集計・ステータス遷移）
│   │   │   ├ repository.ts
│   │   │   └ actions.ts
│   │   ├ settlements/
│   │   ├ invoices/
│   │   │   ├ domain/
│   │   │   │   ├ tax.ts          ★消費税計算
│   │   │   │   ├ numbering.ts    ★請求書番号
│   │   │   │   ├ due-date.ts     ★支払期日
│   │   │   │   └ parse-items.ts  ★テキスト一括入力パーサ
│   │   │   ├ repository.ts
│   │   │   └ actions.ts
│   │   ├ partners/
│   │   ├ integrations/
│   │   ├ mail/
│   │   ├ pdf/
│   │   ├ files/                  FileStorageProvider 抽象
│   │   ├ audit/
│   │   └ ai/
│   │       ├ provider.ts         インターフェース定義
│   │       ├ openai.ts
│   │       ├ anthropic.ts
│   │       └ receipt-extract.ts
│   ├ components/
│   └ lib/
│       ├ supabase/{client,server,admin}.ts
│       ├ resend.ts
│       ├ google/{drive,sheets,auth}.ts
│       └ crypto.ts
├ tests/
│   ├ unit/                       ドメイン層（税計算・パーサ・期日）
│   └ integration/
│       └ rls.spec.ts             ★他組織ユーザーで全テーブル0行を自動検証
└ scripts/
    ├ seed-organization.ts        新規顧客の初期データ投入
    ├ import-from-gas.ts          GAS版からのデータ移行
    └ check-rls.ts                RLS未有効テーブルの検出（CIで実行）
```

**要件書からの主な追加**

| 追加 | 理由 |
|---|---|
| `modules/*/domain/` | 純粋関数を隔離し、単体テスト可能にする。ハードコード防止の要 |
| `tests/integration/rls.spec.ts` | RLS漏れ（最大リスク）を自動検知する |
| `scripts/check-rls.ts` | 新テーブル追加時の RLS 有効化忘れを CI で落とす |
| `.github/` | 要件第14章（保守の自動化）の実体 |
| `docs/operations.md` | 要件第14章-3で求められている |
| `modules/files/` | Storage / Drive の抽象化層 |

---

## 7. Phase 1 の実装順序

「動くものを早く」ではなく、**土台の安全性を先に固めてから機能を積む**順序にします。RLS と監査ログは後付けが困難なためです。

| # | ステップ | 主な成果物 | 完了の判定 |
|---|---|---|---|
| 0 | リポジトリ初期化 | Next.js雛形 / CI / `CLAUDE.md` / `AGENTS.md` / `docs` 一式 | CI が緑になる |
| 1 | 基盤スキーマ + RLS | `001_base.sql`、`app.is_member` 等 | **RLS統合テストが通る**（他組織で0行） |
| 2 | 認証 | Google OAuth / middleware / メンバー招待 | 未登録ユーザーが弾かれる |
| 3 | 監査ログ基盤 | `audit_logs` + 記録ヘルパー | 承認・送信・設定変更が記録される |
| 4 | 組織設定UI | 会社情報 / 勘定科目 / メンバー / 取引先 | 画面から全設定を変更できる |
| 5 | ファイル抽象化 | `FileStorageProvider` + Supabase Storage 実装 + **画像仕様の検証**（解像度・カラー） | 低解像度・白黒画像が拒否される。署名URLで閲覧できる |
| 6 | 経費申請 | 申請フォーム / 一覧 / 詳細 | 社員が申請できる |
| 7 | AI読取 | `ai/provider.ts` + Vision | 領収書からフォームが自動入力される |
| 8 | 承認フロー | 承認 / 差戻し / 却下 | ステータスが正しく遷移する |
| 9 | **精算** | 社員単位の一括精算 / 履歴 | 精算レコードが更新・削除できない |
| 10 | ダッシュボード | 管理者指標 / 本人の未精算額 | 要件5-6の全指標が出る |
| 11 | 月次集計メール | Resend + Cron + 「要確認」警告 | 前月分の集計メールが届く |
| 12 | Drive / Sheets 連携 | ON/OFF 切替 | OFF でも全機能が動く |
| 13 | **2社目検証（引き渡し可否の関門）** | `seed-organization.ts` / `docs/deployment.md` の実地検証 | **コード変更ゼロで2社目が立ち上がる**。1行でも修正が必要なら設計に戻る |
| 14 | 受入テスト | Phase 1 完成条件14項目の確認 | 全項目クリア |

### なぜこの順序か

- **ステップ1でRLSテストを書く**：テーブルが5個のうちに RLS 検証の仕組みを作れば、以降テーブルが増えても自動で守られます。20個になってから書くのは現実的ではありません。
- **ステップ3で監査ログ**：業務機能を作る前に記録の仕組みを用意しないと、必ず記録漏れが出ます。
- **ステップ13を「最後の機能」ではなく検証工程に**：要件18で最重要とされた「2社目をコード変更なしで追加できる」は、**実際に2社目を立てて初めて証明できます**。開発用Supabaseに2つ目の organization を作り、Vertex 固有の値がどこにも埋まっていないことを実地で確認します。

---

## 8. 想定される重大リスクと対策

要件第19章の10項目への回答です。**「起きにくくする」ではなく「起きたらCIやDBが止める」形にする**ことを基本方針とします。

### 8-1. 要件書で挙げられた10リスク

| # | リスク | 対策 |
|---|---|---|
| 1 | **RLS の設定漏れ**（1テーブルでも漏れると他組織のデータが見える） | ① `scripts/check-rls.ts` で `pg_class.relrowsecurity` を全テーブル検査し、**RLS未有効テーブルがあればCIを落とす** ② 統合テストで「B社ユーザーでA社データを全テーブル読む → 全件0行」を自動検証 ③ `revoke all` してから必要な権限だけ `grant` する default-deny 方針 ④ migration にテンプレートを用意し、新テーブルは必ず4ポリシーとセットで作る |
| 2 | **請求書の誤送信**（取り返しがつかない） | ① 作成と送信を状態機械で完全分離（`draft → pending_approval → approved → sending → sent`） ② 承認画面で PDF プレビューと**宛先メールアドレスを大きく表示**して確認 ③ 開発・ステージング環境では `MAIL_SAFE_MODE=true` で宛先を強制的にテストアドレスへ上書き ④ 送信は必ず `mail_bcc` に控えを残す ⑤ 送信操作を `audit_logs` に記録 |
| 3 | **番号の重複・欠番** | ① 単一 `UPDATE ... RETURNING` による原子的採番（2-4） ② `UNIQUE(organization_id, invoice_number)` ③ 作成時に採番し、破棄しても `status='discarded'` でレコードを残す ④ 同時採番のテストを書く |
| 4 | **消費税の計算誤り**（端数処理の位置） | ① 計算を `modules/invoices/domain/tax.ts` の純粋関数に一本化。**他の場所で税額を計算しない** ② 行ごとの税額を返す関数を作らない（型で防ぐ） ③ 整数演算で実装し、浮動小数点との差分検証テストを常設 ④ 端数処理の境界値を網羅した単体テストを整備 ⑤ `tax_round` は必ず会社設定から取得 |
| 5 | **Vercel の実行時間制限** | ① PDF は Puppeteer ではなく `@react-pdf/renderer`（純Node、起動オーバーヘッドなし） ② フォントをサブセット化 ③ `maxDuration = 60`（Pro） ④ 生成済みPDFは保存し再生成しない ⑤ それでも足りなければ生成を非同期化し、完了後に通知する方式へ |
| 6 | **メールの到達性** | ① SPF / DKIM / DMARC の DNS 登録を**構築手順の必須項目**にする ② 顧客本体ドメインではなくサブドメインを使い影響を隔離 ③ Resend Webhook で bounce / complaint を記録し管理画面に警告 ④ 稼働直後は送信量を絞る |
| 7 | **AI の誤読**（金額の誤りが精算額に直結） | ① AI は**下書き専用**。人が確認しない限り申請できない ② `confidence` が閾値未満の項目は UI で明示的に警告 ③ 入力画面に領収書画像を並べて表示し、目視照合を容易にする ④ AI出力と人が確定した値の両方を `ai_reviews` に保存し、**誤読率を後から測定**する ⑤ 金額欄はAIが埋めても必ずフォーカスを当てさせる |
| 8 | **電子帳簿保存法の要件不足** | ① 3項目横断検索ビュー `v_ebook_documents` と専用検索UI ② `expenses`/`invoices`/`settlements`/`audit_logs` から **DELETE 権限を剥奪** ③ 全変更を `audit_logs` に before/after で記録 ④ 送信済み請求書は trigger で更新禁止 ⑤ 7年間はアーカイブのみで削除不可 |
| 9 | **Google OAuth の審査** | ① ログインは `openid`/`email`/`profile` のみ（**審査不要**） ② Drive / Sheets はユーザーOAuthを使わず**サービスアカウント**（審査不要） ③ 両者のクライアントを分離 |
| 10 | **秘密情報のコミット** | ① `.env.example` は変数名のみ ② `.gitignore` に `.env*.local` ③ **`gitleaks` を CI と pre-commit hook の両方**に入れる ④ 万一 push した場合の対処（鍵の即時ローテーション）を `docs/operations.md` に記載 |

### 8-2. 要件書に記載のない追加リスク

| # | リスク | 内容と対策 |
|---|---|---|
| 11 | **LINE内ブラウザで Google ログインが失敗する** | 要件16-1で「LINE公式アカウントのリッチメニューURL差し替え」が前提ですが、**Google は WebView 内での OAuth をブロックします**（`disallowed_useragent`）。LINEの内蔵ブラウザは WebView です。→ **対策**：リッチメニューのURLに `?openExternalBrowser=1` を付けて外部ブラウザで開かせる。実機検証を Phase 2 の切替前に必ず行う。**9-3で詳述** |
| 12 | **紙の領収書撮影は「スキャナ保存」要件になる** | 要件11章は電子取引データ保存を想定していますが、**紙の領収書をスマホ撮影する場合は別区分（スキャナ保存）**で、解像度・入力期間などの追加要件が生じます。**9-4で詳述** |
| 13 | **複製方式では、引き渡し後にコード修正が必要だと詰む** | 顧客ごとに完全なコピーを渡し、以後は顧客が自社管理する方式（9-2で確定）のため、開発元は引き渡し後のコードに触れません。したがって**環境構築でコード修正が1行でも必要になった顧客は、自力で立ち上げられません**。→ **対策**：Phase 1 ステップ13の「2社目検証」を引き渡し可否の関門とし、`docs/deployment.md` にコード修正が一切現れないことを確認する。加えて `VERSION` / `CHANGELOG.md` で世代を追跡し、重大なセキュリティ修正を既存顧客へ通知できるようにする |
| 14 | **金額カラムの桁溢れ** | PostgreSQL の `integer` は最大 2,147,483,647（約21.4億円）。→ `bigint` を採用。9-1で詳述 |
| 15 | **Node.js のバージョン不整合** | 開発環境が Node v26 ですが、Vercel のランタイムは LTS 系が基本です。ローカルと本番でバージョンが違うとビルドは通っても本番で落ちる事故が起きます。→ `.nvmrc` と `package.json` の `engines` でバージョンを固定し、Vercel の対応バージョンに合わせる |
| 16 | **領収書に含まれる個人情報** | 領収書には氏名・宛名が含まれます。→ Storage は非公開バケット + **短命の署名URL**（10分程度）でのみ配信。URLをそのまま共有できない設計にする |
| 17 | **タイムゾーンのずれ** | 締め日・月次集計・支払期日を UTC で計算すると1日ずれます。→ 日付計算は必ず `Asia/Tokyo` 固定。組織設定にタイムゾーンを持たせる |
| 18 | **Supabase / Vercel の課金プラン** | Vercel Cron の分単位実行や `maxDuration=60` は Pro 前提です。無料プランでは予約送信が機能しません。→ 構築手順で Pro 契約を必須項目として明記 |

---

## 9. 要件書に対する指摘と代案

実装前に確定させたい、**技術的に問題がある／判断が必要な箇所**です。

### 9-1. 金額型：`bigint` を採用【確定】

要件3-4は「金額は `integer`（円単位）」としていますが、PostgreSQL の `integer` は4バイトで **最大 2,147,483,647（約21.4億円）**です。集計値や年間累計で溢れる余地があるため、`bigint` を採用します。

**扱える上限**

| 層 | 上限 | 円換算 |
|---|---|---|
| PostgreSQL `bigint` | 9,223,372,036,854,775,807 | **約 922京円** |
| JavaScript の安全整数 | 9,007,199,254,740,991 | **約 9,007兆円** |

**実質的な上限は JavaScript 側の約9,007兆円**です。日本の国家予算が年間約110兆円、世界のGDP合計が約1.5京円という規模なので、業務システムとしては上限を意識する必要はありません。

万一これを超える必要が出た場合は、DBを `numeric`、TypeScript を `BigInt` に変更すれば**桁数無制限**になります。ただし `BigInt` は四則演算・JSON変換・集計の書き方がすべて変わるため、Phase 1 では採用しません。

**採用：金額カラムはすべて `bigint`（円単位の整数）。** 「浮動小数点を使わない」という要件の本質は変わりません。

### 9-2. リポジトリの持ち方【確定：テンプレート方式】

**確定した方針**

```
   [ 元本リポジトリ ]  ← 開発元が保有。顧客固有情報はゼロ
          │
          │ 引き渡し時に「その時点の完全なコピー」を複製
          │ （以後、上流とは接続しない）
          ▼
   ├─ 顧客A の GitHub org  → Vercel A → Supabase A   … A社が自社で管理・更新
   ├─ 顧客B の GitHub org  → Vercel B → Supabase B   … B社が自社で管理・更新
   └─ 顧客C の GitHub org  → Vercel C → Supabase C   … C社が自社で管理・更新
```

- 開発元は**元本のみ**を持ちます。顧客環境の GitHub / Vercel / Supabase に対する権限を一切持ちません。
- 顧客は完全なソースを受け取り、自社で管理・更新します。
- 上流へのミラーや自動同期は行いません（＝開発元の権限が顧客環境に残らない）。

これは要件0-2「保守は有料。標準では範囲外」と完全に整合します。私が前回懸念していた「全社分を開発元が保守し続けるコスト」は、そもそも保守を請け負わない前提なので発生しません。

**この方式で成立させるために必要なこと**

| # | 対応 | 理由 |
|---|---|---|
| 1 | **元本を GitHub の Template Repository にする** | 複製時に上流との履歴リンクが張られない（fork と違い、意図しない同期経路が残らない） |
| 2 | 元本に**顧客固有情報を1文字も入れない** | 複製した瞬間に他社の情報が混ざる事故を防ぐ。要件0-4の原則そのもの |
| 3 | **`VERSION` と `CHANGELOG.md` を必ず含める** | 「A社は v1.2.0 世代、B社は v1.5.0 世代」を追跡できる。有償保守の見積り根拠にもなる |
| 4 | `LICENSE` に**使用許諾条件**を明記 | 著作権は開発元、顧客には使用許諾（要件0-2）。改変後は保守対象外であることも明記 |
| 5 | **`docs/deployment.md` を完全な自立手順にする** | 開発元に問い合わせずに顧客が環境構築を完了できること |
| 6 | **`docs/operations.md` を完全な運用手順にする** | 障害時・設定変更時に顧客が自力で対処できること（要件14-3） |

**この方式では「2社目をコード変更なしで追加できる」（要件18-14）の重要性がさらに上がります。**

複製後は開発元がコードに触れないため、**顧客側でコード修正が1行でも必要になった時点で、その顧客は自力での立ち上げに失敗します**。したがって Phase 1 のステップ13（2社目検証）は、単なる確認工程ではなく**引き渡し可否を判定する関門**として実施します。

**元本の運用ルール**

- 元本への改善は継続します。**新規顧客は常に最新世代の元本から複製**されます。
- 既存顧客が新機能を欲しがった場合は、有償で差分適用を請け負う（＝要件0-2の「保守は有料」）か、顧客自身が元本の差分を取り込みます。
- 重大なセキュリティ修正が出た場合に備え、**引き渡した顧客の一覧と世代を記録**しておくことを推奨します（`docs/deliveries.md`。元本リポジトリには含めず、開発元の管理下に置く）。

### 9-3. LINE経由の Google ログインが失敗する可能性【重要】

要件16-1は「LINE公式アカウントは継続利用。リッチメニューのURLを差し替えるだけ」としていますが、これは**そのままでは動作しない可能性が高い**です。

**理由**：Google は 2021年以降、**埋め込みWebView からの OAuth 認証をブロック**しています（エラー `403: disallowed_useragent`）。LINE アプリの内蔵ブラウザは WebView に該当します。

GAS版では LINE から開いた画面が Google アカウントのセッションをそのまま使えていたため問題が表面化していなかったと思われますが、新システムでは明示的に Google OAuth を通すため、この制約に直面します。

**対策（いずれか）**

| 案 | 内容 | 評価 |
|---|---|---|
| **A（推奨）** | リッチメニューのURLに `?openExternalBrowser=1` を付ける。LINE が Safari / Chrome で開く | 実装コストゼロ。LINE の公式仕様。**まずこれを検証** |
| B | LIFF アプリ化し、`外部ブラウザで開く` 設定を使う | LINE Developers の設定が必要 |
| C | LINEログインを併用する | 要件4-1が「LINEログインは実装しない」と明示しているため不採用 |

**提案：Aを前提に設計し、Phase 2（経費の切替）の前に実機検証を必ず行う。** ここで動かないと、社員がスマホから申請できないという致命的な状態になります。検証は早い段階（ステップ2の認証実装直後）に行います。

### 9-4. 電子帳簿保存法の「区分」が2種類ある【重要】

要件第11章は保存要件を1種類として扱っていますが、実際には**経費の領収書は2つの区分に分かれます**。

| 区分 | 対象 | 追加要件 |
|---|---|---|
| **電子取引データ保存** | メールやWebで受け取ったPDF請求書・電子レシート | 検索要件3項目 + 真実性（要件11章のとおり。**案Aで対応可**） |
| **スキャナ保存** | **紙の領収書をスマホで撮影したもの** | 上記に加えて：解像度（約200dpi以上）、カラー画像、**入力期間の制限**（概ね業務処理サイクル+7営業日以内）、階調・大きさ情報の保存 など |

要件5-2の社員フロー「領収書画像をアップロード」は、実務上ほとんどが**紙の領収書の撮影**になるため、スキャナ保存区分に該当します。

**確定した方針：紙の原本は保管する。ただしスキャナ保存の要件には妥協せず完全準拠する。**

原本を保管する運用であれば、法令上はスキャナ保存要件を厳密に満たす必要は必ずしもありませんが、**原本保管を将来やめられる状態**（＝いつでも原本破棄に切り替えられる）を維持するため、最初から完全準拠で実装します。後から要件を満たそうとすると、過去分の画像がすべて要件を満たさず作り直しになります。

**Phase 1 で実装する内容**

| 要件 | 実装 |
|---|---|
| **解像度 200dpi 相当以上** | アップロード時に画像の画素数を検証。A4想定で **1,654 × 2,339 px 以上**を必須とし、下回る画像は**アップロードを拒否**して撮り直しを促す |
| **カラー画像（RGB 24bit 以上）** | グレースケール・白黒画像を検出して拒否。EXIF とピクセル解析で判定 |
| **階調・大きさ情報の保存** | `receipts` に `width_px` / `height_px` / `color_depth` / `dpi_estimated` / `file_size` / `sha256` を保存 |
| **入力期間の制限**（概ね業務処理サイクル + 7営業日） | `used_on` から申請までの経過日数を計算し、**上限日数を `organization_settings` で設定可能**に。超過分は申請時と管理画面の両方で警告表示 |
| **タイムスタンプ** | **不要**（要件11-2の案A＝訂正削除履歴の保存で代替。`audit_logs` + 物理削除禁止で担保） |
| **検索要件（3項目）** | `v_ebook_documents` ビューで対応（2-7） |
| **見読可能装置** | 画面での拡大表示とPDF/画像のダウンロードに対応 |
| **入力者情報の保存** | `receipts.uploaded_by` と `captured_at`（EXIF撮影日時）を保存 |

**画像を圧縮しません。** スマホのカメラアプリは自動で JPEG 圧縮をかけますが、システム側でさらにリサイズ・再圧縮すると解像度要件を割る可能性があるため、**アップロードされた原本をそのまま保存**します（Storage 容量は増えますが、要件を優先）。表示用のサムネイルは別ファイルとして生成します。

**運用上の注意**：スマホの「書類スキャン」機能（iOS のメモ／Google ドライブのスキャン）を使うと自動で台形補正と適切な解像度が得られるため、社員向けマニュアルではこの方法を推奨します。

### 9-5. その他の確認事項

| # | 論点 | 提案する暫定判断 |
|---|---|---|
| 1 | 立替者の「その他（自由入力）」（要件5-3） | 自由入力の立替者は**ログインできない＝精算先が特定できない**ため、精算対象外（記帳のみ）とする。振込が必要な場合は「非メンバー立替者」をマスタ登録する運用に |
| 2 | 税率「不明」の経費を月次集計でどう扱うか | 消費税の集計からは除外し、**「要確認」枠で別途件数と金額を表示**する（要件5-7の警告に含める） |
| 3 | 承認は1段階か多段階か | Phase 1 は**1段階（admin以上が承認）**。`workflow_steps` テーブルは多段階に拡張できる形で作る |
| 4 | 承認者は自分の経費を承認できるか | **できない**（自己承認の禁止）。owner が1人しかいない場合の例外を設定で許可できるようにする |
| 5 | `roles` / `permissions` テーブル | Phase 1 では `role` enum で運用し、テーブルは定義のみ。細粒度権限は実運用の要望が出てから（過剰設計の回避） |
| 6 | Inbound メールのドメイン | 顧客ドメインのサブドメイン（例：`invoice@mail.example.co.jp`）を推奨。開発元ドメイン共用は顧客間のドメイン分離が甘くなるため不採用 |
| 7 | Drive のサービスアカウント方式 | 顧客の Workspace 管理者に「共有ドライブへのサービスアカウント追加」を1回依頼する必要あり。承諾いただけるか要確認 |
| 8 | Vercel / Supabase のプラン | Cron の分単位実行と `maxDuration=60` のため **両方 Pro が必須**。要件0-2と整合 |
| 9 | 領収書の保持期間とストレージ容量 | 7年分の画像を Supabase Storage に置くと容量課金が効いてきます。Drive 連携を推奨構成にすることでコストを抑えられます |
| 10 | AI プロバイダの初期選択 | 領収書のVision読取精度と日本語対応から、初期は Claude / GPT のどちらでも可。**抽象化してあるので後から切替可能**。コスト比較は実装後に実データで測定 |

---

## 10. 次のアクション

本書の承認後、以下に着手します。

| 順 | 内容 |
|---|---|
| 1 | `~/Documents/company-os` に Git リポジトリを初期化 |
| 2 | `docs/` 配下に設計ドキュメント一式を作成（architecture / database / security / integrations / coding-rules / deployment / operations / ADR） |
| 3 | `CLAUDE.md` / `AGENTS.md` を作成（ハードコード禁止・層の責務・RLS必須を明文化） |
| 4 | Next.js 雛形 + CI（型チェック / Lint / テスト / gitleaks）を構築 |
| 5 | `supabase/migrations/001_base.sql` と RLS ヘルパー関数、RLS統合テスト |

### 確定した事項（2026-09-06 承認済み）

| # | 論点 | 決定 |
|---|---|---|
| 1 | 金額型（9-1） | **`bigint` を採用**。実質上限は約9,007兆円 |
| 2 | リポジトリの持ち方（9-2） | **テンプレート方式**。元本は開発元が保有し、顧客には完全なコピーを引き渡す。以後は各社が自社で管理・更新。開発元の権限は顧客環境に一切残さない |
| 3 | LINE経由のログイン（9-3） | **`openExternalBrowser=1` 方式**を前提に設計。ステップ2の直後に実機検証 |
| 4 | 紙の領収書（9-4） | **原本は保管する。ただしスキャナ保存要件には完全準拠**（解像度・カラー・入力期間を妥協なく実装） |
| 5 | Google Drive（4-2） | **サービスアカウント方式**。会社アカウント運用でもトークン失効とOAuth審査を回避できるため |

### 9-5 の暫定判断について

9-5 の10項目は、いずれも一般的な業務システムのベストプラクティスに沿った判断です（要件17「不必要に細かい確認を求めず、合理的に判断して進めること」に基づく）。**この暫定判断のまま進めます。** 変更が必要な項目があれば実装中でも修正可能なものが大半ですが、以下の2つだけは後から変えると影響が大きいため、違和感があればお知らせください。

- **9-5-1**：立替者の「その他（自由入力）」は精算対象外（記帳のみ）とする
- **9-5-4**：自己承認を禁止する（自分が申請した経費を自分で承認できない）

### 課金が発生する設定（要件17-1）

以下は**実行前に必ず確認します**。本書の段階では何も契約していません。

- Vercel Pro / Supabase Pro の契約
- OpenAI / Claude API の従量課金
- Resend の有料プラン（月3,000通を超える場合）
- 独自ドメインの取得

---

*本書は `requirements.md` 第20章に対する回答です。第10章の確定事項に基づき、`/docs` の設計ドキュメント作成と Phase 1 の実装へ進みます。*
