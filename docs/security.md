# セキュリティ方針

要件第 10 章・第 11 章と、設計提案書 3 章・8 章の実装方針をまとめます。

---

## 1. 多層防御の考え方

Company OS のセキュリティは「気をつける」ではなく「**間違えたら止まる**」形で実装します。

| 層 | 守るもの | 実装 |
|---|---|---|
| 1. CI | RLS の設定漏れ、秘密情報のコミット | `check-rls.ts`、`gitleaks` |
| 2. DB 権限 | 削除・改ざん | `revoke delete`、追記のみトリガ |
| 3. RLS | 組織分離 | 全テーブルのポリシー |
| 4. アプリ | 操作権限、入力検証 | Server Action での二重チェック、Zod |
| 5. 監査 | 事後追跡 | `audit_logs` |

**RLS だけに頼りません。** アプリのバグで RLS を迂回する経路ができたときに無防備になるためです。
逆にアプリ層だけに頼ると、SQL の直叩きで抜けます。両方に置きます。

---

## 2. 認証

### 2-1. ログインの条件

```
本人確認に成功（メールに届いたコード / 連携済みの LINE）
        AND
allowed_email_domains に一致（設定されている場合）
        AND
organization_members に登録済み
        ↓
      ログイン可
```

未登録ユーザーは認証に成功してもアクセスを拒否します（要件 4-1）。

ログイン画面に出す方法は、メールアドレス（届いたコード）と LINE だけです（2026-10-22。Google は使わない）。
メールアドレスでのログイン（ADR 0016）は、登録済みで利用中のメンバーのアドレスにだけコードを送ります。
画面の応答は登録の有無で変えません（送る処理は応答の後に行う）。
送信は 1 分に 1 回・1 時間に 5 回まで、コードの有効期限は 10 分、1 つのコードで試せるのは 5 回までです。
回数は監査ログ（`auth.email_code_sent` / `auth.email_code_attempt`）から数え、記録できないときは送らない・照合しません。
チェックは `middleware.ts` で行いますが、**仮に画面へ到達しても RLS により全テーブルが 0 行**です。

### 2-2. LINE ログインは実装しない

要件 4-1 のとおりです。ただし LINE のリッチメニュー経由でアクセスする場合、
**Google は WebView 内での OAuth をブロックします**（`403: disallowed_useragent`）。

リッチメニューの URL には `?openExternalBrowser=1` を付け、外部ブラウザで開かせてください。
詳細は `docs/decisions/0003-line-external-browser.md` を参照。

### 2-3. OAuth スコープ

| 用途 | スコープ | 審査 |
|---|---|---|
| ログイン | `openid` / `email` / `profile` | **不要** |
| Drive / Sheets | サービスアカウント | **不要**（ユーザーデータにアクセスしないため） |

**ログイン用の OAuth クライアントと Drive/Sheets 用のサービスアカウントを分離**します。
混ぜると Google の審査対象になります。

---

## 3. 権限

### 3-1. ロール

| ロール | 権限 |
|---|---|
| `owner` | 全権限。組織設定・メンバー・連携設定の変更 |
| `admin` | 承認・精算・請求書送信・マスタ管理 |
| `member` | 経費申請・請求書作成（**送信は不可**） |
| `viewer` | 閲覧のみ（組織の全データ） |

階層は `app.role_rank()` で定義します: `viewer(1) < member(2) < admin(3) < owner(4)`。

### 3-2. 閲覧範囲の非対称性

`viewer` は「閲覧専用ロール」なので**組織の全データ**を見られます。
`member` は「申請者ロール」なので**自分の分だけ**です。

階層の数値では `viewer < member` ですが、閲覧範囲は逆転します。
これは要件 4-3 の定義どおりで、意図的なものです。判定は `app.can_view_all()` に集約しています。

### 3-3. 特に制限する操作

**請求書の送信と経費の精算実行は `admin` 以上に限定**します（要件 4-3）。

これらは RLS だけでなく、Server Action 側でも権限を再確認します。
また、精算の実行と請求書の送信は複数テーブルを 1 トランザクションで更新するため、
`service_role` を使ったサーバー処理として実装します。
**クライアントから直接これらのテーブルに INSERT できる経路は作りません。**

---

## 4. RLS

### 4-1. 判定関数

```sql
app.is_member(org)              -- 有効なメンバーか
app.has_role(org, min_role)     -- min_role 以上か
app.can_view_all(org)           -- 組織の全データを見られるか
app.current_member_id(org)      -- 自分の member_id
```

すべて `SECURITY DEFINER` です。`organization_members` 自身の RLS ポリシーから
呼ぶと無限再帰するため、RLS を迂回させて再帰を断ち切っています。

### 4-2. ポリシーの書き方

```sql
create policy xxx_select on public.xxx
  for select to authenticated
  using ((select app.is_member(organization_id)));
```

**`(select ...)` で包むこと。** PostgreSQL が InitPlan として 1 回だけ評価します。
素で呼ぶと行ごとに評価され、大量データで極端に遅くなります。

### 4-3. default deny

Supabase は既定で `anon` / `authenticated` に広い権限を付与します。
そのため各 migration で必ず以下を行います。

```sql
revoke all on public.xxx from anon, authenticated;
grant select, insert, update on public.xxx to authenticated;
```

`anon`（未認証）にはどのテーブルにも権限を与えません。`check-rls.ts` が違反を検出します。

### 4-4. DELETE は原則与えない

`expenses` / `invoices` / `settlements` / `audit_logs` などは
**DELETE 権限そのものを剥奪**します。ポリシーの書き忘れではなく、権限レベルで削除できません。

---

## 5. 鍵と秘密情報

| 鍵 | 置き場所 | 対策 |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`（旧 `..._ANON_KEY`） | クライアント可 | RLS 前提なので公開してよい |
| `SUPABASE_SECRET_KEY`（旧 `SUPABASE_SERVICE_ROLE_KEY`） | **サーバーのみ** | `src/lib/supabase/admin.ts` からのみ参照。ESLint の `no-restricted-imports` でクライアントからの import をビルドエラーにする |
| `RESEND_API_KEY` / AI の API キー | **サーバーのみ** | 同上 |
| Google サービスアカウント鍵 | **DB に暗号化保存** | Supabase Vault。`integrations.secret_ref` が参照名を持つ |
| `ENCRYPTION_KEY` | **サーバーのみ** | Vault が使えない環境でのアプリ層暗号化用 |

`NEXT_PUBLIC_` で始まらない環境変数は Next.js がクライアントバンドルに含めませんが、
それに頼らず import 経路でも制限します。

### 秘密情報をコミットしない

- `.env.example` には**変数名だけ**を書く
- `.env.local` は `.gitignore` 済み
- CI で `gitleaks` が走る
- 万一 push した場合は、**まず鍵をローテーション**してから履歴を消す（履歴を消しても漏洩済みと考える）

---

## 6. 監査ログ

### 6-1. 必ず記録する操作（要件 10-1）

- 請求書の送信 / 予約承認 / 破棄
- 経費の承認 / 差戻し / 却下
- 精算の実行
- 組織設定の変更
- メンバーの追加・削除・ロール変更
- 給与明細の PDF の一括ダウンロード（`payslip.archive_downloaded`）と、人ごとの給与計算の設定の変更
  （`payroll_profile.updated`。生年月日・住民税額などの値は残さず、変えた項目の名前だけを残す。ADR 0018）
- 賃金台帳・源泉徴収簿・給与仕訳・納付一覧・源泉徴収票・支払調書のダウンロード（`payroll.ledger_downloaded`）と、
  年末調整の保存・確定・確定の取り消し（`year_end.saved`・`year_end.finalized`・`year_end.reopened`。申告内容の値は残さない。ADR 0026）
- 個人番号（マイナンバー）はアプリに持たない。番号法の安全管理措置をこの仕組みでは満たせないため（ADR 0026）
- 本人の年末調整の申告の保存・提出・電子交付への同意の変更（`year_end.submission_saved`・`year_end.submitted`・`year_end.consent_changed`）、
  管理者の取り込み・差し戻し（`year_end.submission_imported`・`year_end.submission_returned`）、源泉徴収票の交付（`payroll.withholding_slip_delivered`）、
  振込データ（全銀形式）のダウンロード（`payroll.transfer_file_downloaded`。件数と合計だけ。口座番号は残さない）（ADR 0027）

### 6-2. 記録内容

`organization_id` / `actor_user_id` / `action` / `target_type` / `target_id` /
`before` / `after` / `ip` / `user_agent` / `created_at`

### 6-3. 追記のみ

3 重に守ります。

1. `authenticated` に UPDATE / DELETE を GRANT しない
2. UPDATE / DELETE のポリシーを作らない
3. `app.reject_mutation()` トリガが例外を投げる

トリガがあるため、**`service_role` でも `postgres` 権限でも改ざんできません**。

### 6-4. 記録漏れを防ぐ

監査ログの記録は Server Action の共通ヘルパーに集約します。
書き込み経路を 1 箇所に絞ることで、「記録を忘れた画面」が生まれないようにします。

---

## 7. ファイルへのアクセス

- Supabase Storage は**非公開バケット**
- 配信は**短命の署名付き URL**（既定 10 分）
- URL をそのまま共有できないようにする
- 領収書には氏名・宛名などの個人情報が含まれるため、閲覧も RLS の対象

---

## 8. 誤送信の防止

| 対策 | 内容 |
|---|---|
| 状態機械 | `draft → pending_approval → approved → sending → sent`。承認を飛ばせない |
| 目視確認 | 承認画面で PDF プレビューと**宛先アドレスを大きく表示** |
| 排他制御 | `UPDATE ... WHERE status = 'approved'` の更新行数が 0 なら中断 |
| 予約送信 | `approved_at is not null` を Cron のクエリ条件に必ず含める |
| セーフモード | 開発・ステージングは `MAIL_SAFE_MODE=true` で宛先を強制上書き |
| BCC | `mail_bcc` に控えを必ず残す |
| 監査 | 送信操作を `audit_logs` に記録 |

---

## 9. 電子帳簿保存法

| 要件 | 実装 |
|---|---|
| 検索要件（取引年月日・取引金額・取引先） | `v_ebook_documents` ビューと専用検索 UI |
| 真実性（案 A: 訂正削除履歴） | DELETE 権限の剥奪 + `audit_logs` + 追記のみトリガ |
| 送信済み請求書の変更禁止 | `app.guard_invoice_update()` トリガ |
| 保存期間 7 年 | 論理削除のみ。物理削除の機能を実装しない |
| スキャナ保存（解像度・カラー） | `files` に画像仕様を保存。基準未満はアップロードを拒否 |
| スキャナ保存（入力期間） | `receipt_input_limit_days` を超えた申請を警告表示 |
| タイムスタンプ | **不要**（案 A で代替） |

詳細は `docs/decisions/0004-ebook-scanner-storage.md` を参照。

---

## 10. XSS / CSRF

- React の既定のエスケープに従い、`dangerouslySetInnerHTML` を使わない
- Server Actions は Next.js が CSRF トークンを自動で扱う
- Route Handler（Webhook / Cron）は署名検証・共有シークレットで保護する
  - Resend Webhook: 署名検証（必須。検証しないと偽の請求書を投入できる）
  - Cron: `CRON_SECRET` によるヘッダ認証

---

## 11. 検証

```bash
npm run check:rls            # RLS の設定漏れ
bash scripts/verify-db.sh    # 組織分離・権限・不変性の全検証
```

CI ではこれらに加えて `gitleaks` が走ります。**いずれかが落ちたらマージしません。**
