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
| `member` | 経費申請・実績の登録（請求書・取引先・受け取った請求書は見られない。048） |
| `viewer` | 閲覧のみ（組織の全データ） |

階層は `app.role_rank()` で定義します: `viewer(1) < member(2) < admin(3) < owner(4)`。

**標準で選べるのは `owner` と `member` の 2 つです（045・ADR 0031。2026-11-08）。**
`admin` / `viewer` は DB の値としては残しますが、画面・API（`authenticated`）からは付けられません（トリガ `app.guard_standard_roles`）。
その間の権限は、各社のオーナーが役職（3-2-2）で作ります。
**給与（明細を作る・全員分を見る・人ごとの設定・年末調整）の既定は `owner` だけ**です（本人は自分の分を見られる）。

### 3-2. 閲覧範囲の非対称性

`viewer` は「閲覧専用ロール」なので**組織の全データ**を見られます。
`member` は「申請者ロール」なので**自分の分だけ**です。

階層の数値では `viewer < member` ですが、閲覧範囲は逆転します。
これは要件 4-3 の定義どおりで、意図的なものです。判定は `app.can_view_all()` に集約しています。

### 3-2-2. 役職（043・046・047・ADR 0030・0032）

どの会社でも、オーナーが会社ごとの**役職**（名前・数は自由）を作り、
役職ごとに「できること」（Capability。`src/modules/auth/domain/roles.ts` の `CAPABILITIES`、29 項目。049 でシフト表の取り込みを足した）を選べます。
2026-11-09 から鍵は要りません（046。利用者の指示「役職は鍵にはしません。基本に組み込み各自編集にします」）。

- 判定は DB の `app.has_capability(org, cap)` とアプリの `can(context.access, cap)` に集約しています（同じ規則）
  - owner → 常に可
  - 役職がある → 役職の `capabilities`（操作に要る「見る」「作る」は操作から引き継ぐ。`app.role_grants` とアプリの `IMPLIED_BY`）。止めた役職は何もできない
  - それ以外 → ロールの既定（`app.capability_default`。上の表と 3-2 と同じ結果）
- できることは 29 項目（047 で 17 から分けた。049 で「シフト表を取り込む」を足した）。性格の違う操作を別々に付けられるようにしている

  | 分野 | できること |
  |---|---|
  | 経費 | 申請する・全員分を見る・承認・代理入力（ほかの人の経費・交通費）・精算 |
  | 請求書 | 作る・全員分を見る・承認と送信・入金の記録（受け取った請求書の 2 つは 2026-11-13 に外した。ADR 0034） |
  | 実績 | 登録する・全員分を見る・代理入力（過去の修正・削除を含む）・提出設定と全員の出勤予定 |
  | 給与 | 全員分の明細を見る・明細を作る・送る・人ごとの給与設定・年末調整 |
  | マスタ | 取引先・経費の分類と部門・会社の振込先・実績のマスタ |
  | その他 | 操作の記録を見る・LINE の管理・月次集計と CSV・メール送信の記録を見る |

  `report.export`（月次集計・CSV）はアプリの画面だけで使います。データの読み取りは「全員分を見る」の RLS のままです。
- 役職を付けられるのはロールが `member` の人だけ（DB の check）
- 会社設定・メンバー・役職（`organization.manage`）は役職に付けられない（オーナーだけ）。役職をどう作っても、誰も設定を直せない状態にならない
- 自己承認の禁止・給与は本人と担当者だけ・送信した請求書は直せない、などの守りは関数の中の判定で、役職では外せない
- 画面・処理でロールだけを渡して判定すると役職が無視されるため、`can(context.role, …)`・`canViewAll(…)` を src で使うと単体テストが落ちる（`tests/unit/custom-roles.test.ts`）
- DB とアプリの一覧・既定・引き継ぎが食い違わないことを単体テストで確かめている（同じテストの「DB の 047 と一致する」）

**鍵（今は鍵で出し分ける機能は無い。これからの有料機能のために残している）**: `RKY1.<内容>.<署名>`（Ed25519）。会社の番号（organizations.id）に結び付けてあり、別の会社に写しても通りません。
署名用の秘密の鍵は提供する側の Mac の元本の `.license/`（git 管理外）にだけあり、アプリには公開用の鍵だけを入れています。
鍵は `organization_licenses` に入れ、`authenticated` には書く権限がありません（画面・API から誰も入れられない）。
DB の判定（`app.has_feature`）は署名を確かめません（Postgres に手段が無い）。書けるのは DB の管理者だけで、DB の管理者は元々何でもできるためです。
アプリは署名と会社の番号を確かめてから機能を出します。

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
app.has_capability(org, cap)    -- その操作をしてよいか（043。ポリシーと関数の判定はこれに置き換えた）
app.has_feature(org, feature)   -- 有料オプションの鍵があるか（043。署名はアプリで確かめる。今は使っていない）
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
| 有料オプションの鍵の**署名用の秘密の鍵** | **提供する側の Mac の元本の `.license/` だけ** | `.gitignore` 済み。GitHub・Vercel・Supabase・Vertex のリポジトリに入れない。失くしたら作り直して全社の鍵を発行し直す（ADR 0030） |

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
- **ファイルが見える人は、紐づく行が見える人と、置いた本人だけ**（048・ADR 0033）
  - `files` の RLS: `uploaded_by = auth.uid()`、または `receipts`・`invoices.pdf_file_id`・`received_invoices.file_id`・
    `payslips.pdf_file_id`・`withholding_slip_deliveries.file_id` のどれかで、その行が呼び出した人に見える
    （それぞれの表の RLS がそのまま効く。給与明細の PDF は本人と給与の担当だけ）
  - Storage（`documents`）の閲覧ポリシーも同じ: 置いた本人（`owner_id`）か、`files` の行が見える人だけ。
    署名付き URL は利用者のクライアントで作るため、ここで止まる
  - 領収書・受け取った請求書に付けられるのは、自分で置いたファイルだけ（`app.file_uploaded_by_me`。
    他人のファイルの番号を付けて読む、をさせない。files の RLS と循環しないよう秘密の権限の関数で確かめる）
  - `/api/files/[id]/content` は利用者のクライアントで `files` を読むので、同じ RLS で止まる

### 7-1. 請求書・取引先・受け取った請求書の見える範囲（048）

> 受け取った請求書の画面・取り込みは 2026-11-13 に外した（ADR 0034）。取り込み済みのデータを残すため、表と下の RLS はそのまま。

2026-11-12 利用者の指示「請求書は、オーナー以外には見えないようにしたい」「請求書・取引先・受け取った請求書の一覧を、
オーナー（または権限を付けた役職）以外には見えないようにしてほしい」による。

| 表 | 見える人 |
|---|---|
| `invoices`（`invoice_items`・`invoice_payments` は請求書が見えるときだけ） | `invoice.view_all`。`invoice.create` だけの人は `created_by = auth.uid()` の行だけ |
| `received_invoices` | `received_invoice.manage`。`received_invoice.create` だけの人は自分が登録した行だけ（`created_by`。048 で追加） |
| `partners`・`payment_terms` | `app.can_see_partners()`: 取引先を直す・請求書を作る／全員分・受け取った請求書を登録／確認・経費の全員分 |
| 実績のクライアント名 | `app.list_performance_clients()`（名前だけ。実績を登録する人・全員分を見る人） |
| `ai_reviews` | `organization.manage`（アプリは秘密キーでしか読まない） |

- 標準のメンバーの既定から `invoice.create`・`received_invoice.create` を外した（経費と実績だけ）
- `app.save_invoice` の修正: 全員分を見られない人は、自分が作った請求書だけ（ほかの人の番号を渡しても `invoice_not_found`）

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
