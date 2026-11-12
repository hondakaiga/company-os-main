# データベース設計

`supabase/migrations/` の内容と、そこに至った設計意図をまとめます。
SQL の正本は migration ファイルです。矛盾があれば migration が正しいものとします。

---

## 1. 全テーブルに共通する規約

| 規約 | 内容 | 理由 |
|---|---|---|
| `organization_id` | 全業務テーブルに NOT NULL + FK | マルチテナント分離。RLS の判定軸 |
| 主キー | `uuid`（`gen_random_uuid()`）。監査ログのみ `bigint` の連番 | URL に出しても推測されない。監査ログは順序が意味を持つ |
| 金額 | `bigint`（円単位の整数） | `integer` は約 21.4 億円で溢れる。浮動小数点は使わない |
| 時刻 | `timestamptz` | タイムゾーンのずれを防ぐ |
| 日付 | `date`（暦日として扱う） | 締め日・支払期日は時刻を持たない |
| 共通列 | `created_at` / `updated_at` / `created_by` / `updated_by` | 監査 |
| 削除 | `deleted_at` による論理削除 | 電子帳簿保存法（7 年保存） |
| RLS | 全テーブルで `enable` + `force` | 1 つの漏れが情報漏洩になる |

`force row level security` を付けているのは、**テーブル所有者にも RLS を適用する**ためです。
これがないと、所有者権限で接続した処理が全組織のデータを見られてしまいます。

---

## 2. マイグレーションの構成

| ファイル | 内容 |
|---|---|
| `001_base.sql` | 拡張機能・`app` スキーマ・列挙型・共通トリガ関数 |
| `002_organizations.sql` | 組織・ユーザー・所属・部署・会社設定・**RLS 判定関数** |
| `003_masters.sql` | 取引先・支払サイト・勘定科目・ファイル・外部連携 |
| `004_audit.sql` | 監査ログ（追記のみ） |
| `005_workflow.sql` | 承認基盤 |
| `006_expenses.sql` | 経費・領収書・AI 読取結果 |
| `007_settlements.sql` | 精算（追記のみ） |
| `008_invoices.sql` | 請求書・明細・採番 |
| `009_received_invoices_and_mail.sql` | 受領請求書・メール送信記録 |
| `010_views.sql` | 集計ビュー・電子帳簿保存法の検索ビュー |
| `011_storage.sql` | 領収書・PDF の保存場所（Storage）のポリシー |
| `012_expense_approval.sql` | 経費の承認・差戻し・却下 |
| `013_settlement_execution.sql` | 精算の実行・取消 |
| `014_settings_nullable.sql` | 会社設定の未入力を許す（導入直後に保存できるようにする） |
| `015_invoice_issuance.sql` | 請求書の作成・送信・予約・破棄・復旧 |
| `016_bank_accounts.sql` | 振込先口座（複数登録・請求書ごとの選択・論理削除） |
| `017_received_invoice_dismiss.sql` | 受領請求書の「対象外」（請求書でないメールの仕分け） |
| `018_performance.sql` | 実績管理（稼働日と実績明細、キャリア・現場のマスタ、提出設定）。業種特化機能のため会社設定 `performance_enabled` で切り替える |
| `019_performance_submission_exceptions.sql` | 実績の提出対象を日単位で上書きする例外（シフトが不定の人向け） |
| `020_performance_breakdown_view.sql` | キャリア × 現場 × クライアントの月次集計ビュー |
| `021_performance_range_totals.sql` | 期間合計を DB 側で計算する関数と、期間検索用の索引 |
| `022_invoice_payments.sql` | 発行請求書への入金（追記のみ）と未入金のビュー |
| `023_performance_schedule.sql` | 出勤予定（シフト制）。提出対象を曜日ではなく月ごとの出勤日で決める。自分の予定は本人も入れられる |
| `024_transport_expenses.sql` | 交通費。経費の行に交通費の欄を足し、1 か月ぶんをまとめて保存する |
| `025_payslips.sql` | 給与明細／支払明細書。雇用と業務委託を 1 つの形で扱い、本人へメールで送る |
| `026_line.sql` | LINE 通知（連携・送信記録） |
| `027_payslip_visibility.sql` | 給与明細は送信済みのものだけ本人に見せる |
| `028_performance_client_optional.sql` | 実績のクライアント（発注元）を会社設定 `performance_client_enabled` で使う会社だけ必須にする。`performance_entries.client_id` を空にできるようにする |
| `029`〜`035` | 実績のマスタ・実績項目・給与計算の設定・事業・人ごとの都道府県・番号は送るときに・給与計算 段階 1（各 ADR と handover.md を参照） |
| `036_payslip_formats_and_bonus.sql` | 給与明細書・賞与明細書・支払明細書を別の書式に（ADR 0021）。`payslip_kind` に `bonus`（会社設定 `payroll_bonus_enabled` の会社だけ）、`payslips.attendance`（勤怠）・`taxable_total`・`consumption_tax_rate`・`consumption_tax`（業務委託の消費税。DB が計算）、`payslip_items.taxable`、`member_payroll_profiles.employment_type`・`registration_number`・`trade_name`。1 人 1 月 1 枚は賞与だけ別に 1 枚 |
| `037_payslip_without_number.sql` | 給与明細・支払明細書に番号を付けない（ADR 0021 追記）。送信済みでも `slip_number` を持たなくてよい。作りかけの削除と送った後の破棄は `sent_at` で見分ける |
| `038_payslip_correction.sql` | 送った給与明細書・賞与明細書の訂正版（ADR 0022）。`payslips.corrects_payslip_id`（訂正版 → 元）・`superseded_by`（元 → 訂正版）・`superseded_at`（訂正版を送った日時）。1 人 1 月 1 枚は `superseded_by` が空のもので数える。`app.start_payslip_correction`、訂正版を送った・削除したときに元へ書き戻すトリガ、訂正版の人・月・種類を固定するガード |
| `039_invoice_without_number.sql` | 請求書に番号を付けない（ADR 0024）。送信済みでも `invoice_number` を持たなくてよい。作りかけの削除と送った後の破棄は `sent_at` で見分ける。付いた番号は「以前の請求書番号」として残す |
| `042_performance_site_weeks.sql` | 現場ごとの週の区切り（ADR 0029）。`performance_site_weeks`（基本の週の初日 `week_of` ごとの実際の初日 `start_date`。前後 6 日まで。週の終わりは次の週の初日の前日）。読むのはメンバー、作る・直すのは admin 以上（現場が同じ会社であることも確かめる）。DELETE なし |
| `041_payroll_items_and_self_service.sql` | 明細の行の種類・本人の年末調整の申告・源泉徴収票の交付・振込先（ADR 0027）。`payslip_items.category`（支給・控除ごとに決まった値。null は名前から推し量る）と、それを保存・訂正版に写す `save_payslip`・`start_payslip_correction`。本人の申告 `year_end_submissions`（本人と admin 以上が読める。本人だけが作る。トリガ `guard_year_end_submission` で、取り込み後は本人は同意だけ・admin は状態だけ）。交付 `withholding_slip_deliveries`（admin 以上が作る。本人は自分の分を読む。記録は「前の交付」の印だけ付けられる）。`member_payroll_profiles.payee_account`（振込先の jsonb） |
| `040_payroll_year_end.sql` | 年末調整・源泉徴収票・丙欄・帳簿（ADR 0026）。`member_payroll_profiles` に丙欄（`withholding_column = 'hei'`）・フリガナ・性別・住所・入社日・退職日・住民税の納付先の市区町村。年末調整の `year_end_adjustments`（1 人 1 年 1 行。申告内容 `declaration`・確定した結果 `result`・`status`。admin 以上だけ。DELETE なし）。マイナンバーは持たない |

**既存の migration ファイルは書き換えません。** 変更は必ず新しい番号のファイルで行います。

---

## 3. ER 図

```mermaid
erDiagram
    organizations ||--o{ organization_settings : has
    organizations ||--o{ organization_members : has
    organizations ||--o{ departments : has
    organizations ||--o{ partners : has
    organizations ||--o{ expense_categories : has
    organizations ||--o{ payment_terms : has
    organizations ||--o{ integrations : has
    organizations ||--o{ bank_accounts : has
    organizations ||--o{ audit_logs : has
    organizations ||--o{ performance_carriers : has
    organizations ||--o{ performance_sites : has

    users ||--o{ organization_members : links
    departments ||--o{ organization_members : assigned

    organization_members ||--o{ expenses : pays
    expense_categories ||--o{ expenses : classifies
    partners ||--o{ expenses : "paid to"
    expenses ||--o{ receipts : has
    receipts }o--|| files : stores

    settlements ||--|{ settlement_items : contains
    expenses ||--o| settlement_items : "settled in"
    settlements }o--o| settlements : reverses

    partners ||--o{ invoices : "billed to"
    bank_accounts ||--o{ invoices : "paid into"
    payment_terms ||--o{ partners : defines
    invoices ||--|{ invoice_items : contains
    invoices ||--o{ invoice_payments : "paid by"
    invoices }o--o| invoices : corrects
    invoices ||--o{ email_messages : "sent via"
    email_messages ||--o{ email_events : tracks

    partners ||--o{ received_invoices : "issued by"
    received_invoices }o--|| files : stores

    organization_members ||--o| performance_submission_settings : "submits on"
    organization_members ||--o{ performance_submission_exceptions : "excused on"
    organization_members ||--o{ performance_days : works
    performance_days ||--o{ performance_entries : contains
    performance_carriers ||--o{ performance_sites : "operates at"
    performance_sites ||--o{ performance_entries : "worked at"
    performance_carriers ||--o{ performance_entries : "sold for"
    partners ||--o{ performance_entries : "client of"
```

実績の明細は `(site_id, carrier_id)` の**複合外部キー**で現場を参照します。
現場はキャリアに紐づくため（「現場A / docomo」と「現場A / KDDI」は別物）、
単独の外部キーだと「明細は KDDI、現場は docomo の現場A」という矛盾した行が作れてしまいます。

クライアントは既存の `partners` を使います。実績専用のマスタを作らないのは、
将来「実績 → 請求 → 入金 → 未入金」を突き合わせるときに、
請求先と実績のクライアントが別管理だと照合できないためです。

キャリア別の画面は `v_performance_monthly_breakdown` を使います。
粒度を「月 × キャリア × 現場 × クライアント」まで細かくしてあるので、
キャリア別・クライアント別・現場別のどれもこの 1 本を足し上げるだけで出せます。
画面ごとにビューを作ると、同じ数字の定義が何か所にも散ります。
このビューは**件数だけ**を返し、稼働人日は返しません。稼働人日は「人 × 日」で数えるため、
1 日に 2 キャリアで稼働した人をキャリアごとに数えると合計が実際の稼働日数を超えるからです。

提出義務は 2 段構えです。`performance_submission_settings` が「人 × 曜日」を決め、
`performance_submission_exceptions` が「人 × 日」で上書きします。
曜日だけではシフトが不定の人を扱えず、その人たちは休みの日がすべて「未提出」として並び、
提出状況の画面が使われなくなるためです。例外は曜日より強く、事前にも事後にも置けます。
どちらも実績そのものには影響しません（対象外にしても登録済みの実績は集計に残ります）。

---

## 4. 重要な設計判断

### 4-1. `organization_settings` は key-value 方式

会社固有の値を 1 つの JSONB 列にまとめる案もありましたが、key-value を選びました。

| 理由 |
|---|
| 設定を 1 件だけ更新でき、更新の競合が起きにくい |
| `updated_by` / `updated_at` を設定ごとに持てる（監査に有利） |
| 新しい設定を追加しても既存行に影響しない |

型の正本は `src/modules/organizations/settings.ts` の Zod スキーマです。
DB 側は `jsonb` で受け、アプリ側で検証します。

**未知の key は無視し、不正な値は既定値へフォールバック**します。
これにより、新しいバージョンの設定が古いコードを壊すことも、
1 件の壊れた設定で画面全体が落ちることもありません。

### 4-2. `organization_members.user_id` は NULL を許す

「先にメンバー登録、後からログイン」を実現するためです。

```
管理者が invited_email でメンバーを登録（user_id は NULL）
        ↓
本人が初めて Google ログイン
        ↓
auth.users への INSERT トリガが invited_email の一致を見て user_id を紐付ける
```

これにより「Google アカウントを持っていれば誰でも入れる」状態を防ぎます（要件 4-1）。
未登録ユーザーは認証に成功しても、RLS によりどのテーブルも 0 行しか返りません。

### 4-3. 経費の「その他（自由入力）」立替者は精算対象外

要件 5-3 は立替者に「その他」の自由入力を許していますが、
自由入力の立替者は**ログインできず、振込先も特定できない**ため精算できません。

DB 制約でこれを保証しています。

```sql
constraint expenses_other_payer_not_settleable check (
  payer_name_other is null or payment_method <> 'personal_advance'
)
```

自由入力の立替者は法人カード・現金（記帳のみ）でのみ使えます。
振込が必要な場合は、非メンバーとしてマスタ登録する運用にします。

### 4-4. 精算の取消は逆仕訳レコード

`settlements` は UPDATE / DELETE をトリガで拒否します。取消は
`reversal_of_settlement_id` を持つ**負の金額のレコード**を追加して表現します。

```sql
constraint settlements_reversal_sign check (
  (reversal_of_settlement_id is null and amount > 0)
  or
  (reversal_of_settlement_id is not null and amount < 0)
)
```

さらに部分ユニークインデックスで、1 つの精算を二重に取り消せないようにしています。

### 4-5. 精算対象の条件を DB でも保証する

アプリ側にバグがあっても、対象外の経費が精算に混ざらないよう
`app.guard_settlement_item()` トリガで以下を検査します。

- 個人立替（`personal_advance`）であること
- 承認済み（`approved` / `awaiting_settlement`）であること
- 精算の対象社員と経費の立替者が一致すること
- 組織をまたいでいないこと
- 金額が経費の金額と一致すること

### 4-6. 請求書番号は承認（送信・予約）のときに採番する（034・ADR 0020）

要件 6-3 は「欠番を作らない」かつ「破棄しても番号は消費したまま記録を残す」としています。
当初は作成時に採番していましたが、作りかけを誤って作ると、破棄しても番号が 1 つ埋まったままになり、
「下書きなら番号ごと消したい」という利用者の指示（2026-10-25）を受けて、**承認者が送信・予約するとき**
（PDF を作る直前、`app.assign_invoice_number`）に採番するよう変えました。給与明細も送るとき（`app.assign_payslip_number`）です。

- 作りかけ（`pending_approval`）は番号が空のことがある。番号の無いまま破棄したものは「削除」として一覧に出さない
- 承認済み・送信中・送信済みは必ず番号を持つ（CHECK `invoices_number_when_issued` / `payslips_number_when_issued`）
- 一度付いた番号は書き換えも空に戻すこともできない（トリガ `app.guard_document_number`）
- 番号が付いたあとに破棄したものは、従来どおり破棄済みとして残る（欠番にしない）

```sql
update public.invoice_counters
   set last_number = last_number + 1
 where organization_id = $1 and year = $2 and doc_type = $3
returning last_number;
```

**単一の UPDATE 文**なので、同時実行時は片方が行ロックを待ち、番号は重複しません。
「最大値を SELECT してから INSERT する」実装は絶対に採用しません。

番号の付いた請求書を破棄しても `status = 'discarded'` で行が残るため、欠番になりません。

### 4-7. `invoices.tax_round` を保存する理由

会社設定の `tax_round` を後から変更しても、**過去に発行した請求書を再現できる**ようにするためです。
設定を参照して都度計算する実装だと、設定変更で過去の請求書の金額が変わってしまいます。

同じ理由で `bill_to_snapshot` に宛名を凍結保存しています。

### 4-8. 振込先は口座マスタ、請求書には凍結して持つ

振込先は `bank_accounts` に複数登録し、請求書を作るときに選びます。
選んだ内容は `invoices.bank_snapshot` に凍結し、`bank_account_id` は
「どれを選んだか」を辿るためだけに持ちます。

**なぜ会社設定から移したか。** 以前は `organization_settings` の
`bank_*` に 1 組だけ持っていました。会社が口座を使い分ける場合、
請求書を出すたびに会社設定を書き換えることになり、
「戻し忘れたまま別の口座で請求した」という事故が起きます。

**なぜ請求書に凍結するか。** どの口座で請求したかは取引の記録そのものです。
口座を後から編集・削除しても、過去の請求書の振込先は変わってはいけません
（`guard_invoice_update()` は送信済み請求書の `bank_snapshot` の変更も拒否します）。

**なぜ論理削除か。** 行を消すと過去の請求書からの参照が切れます。
`deleted_at` を入れるだけにし、一覧と選択肢から外します。
最後の 1 件は `app.delete_bank_account()` が拒否します
（振込先が無いと請求書を発行できなくなるため）。
既定の口座は組織に 1 つだけで、部分一意インデックスで保証します。

会社設定の `bank_*` は、移行前に発行した請求書の PDF を再生成するときの
予備としてだけ残しています（新しく書き込む経路はありません）。

### 4-9. 送信済み請求書の不変性

`app.guard_invoice_update()` トリガが、`status = 'sent'` の請求書の
金額・宛名・番号・ステータスの変更を拒否します。訂正は
`corrects_invoice_id` を持つ**新しい番号の請求書**で行います（要件 6-1 絶対要件 3）。

破棄済み（`discarded`）の請求書を復活させることもできません。番号の再利用を防ぐためです。

### 4-10. 追記のみのテーブルは 3 重に守る

`audit_logs` / `settlements` / `settlement_items` / `approvals` / `email_events` は
以下の 3 つで更新・削除を禁止します。

1. **権限**: `authenticated` に UPDATE / DELETE を GRANT しない
2. **RLS**: UPDATE / DELETE のポリシーを作らない
3. **トリガ**: `app.reject_mutation()` が例外を投げる

トリガがあるため、`service_role` や `postgres` 権限でも変更できません。
これは電子帳簿保存法の真実性確保（要件 11-2 案 A）の実装です。

### 4-11. 入金は請求書に書かず、別表に 1 件ずつ足す

`invoices` に `paid_at` を足さず、`invoice_payments` を別に作りました。理由は 3 つです。

1. **送信済みの請求書は変更できない。** `app.guard_invoice_update()` が `status` を含む
   主要な列を凍結しています（4-9）。入金を `status` の遷移で表すと、この守りを緩めることになります。
2. **入金は 1 回とは限らない。** 振込手数料を引かれた分が後から入る、月末にまとめて入る、
   といったことが起きます。1 行に 1 つの日付しか置けないと、そこで破綻します。
3. **お金が入ったという記録そのもの**なので、`settlements` と同じく追記のみにしたいためです。

訂正は行を消さず `voided_at` を立てます。`app.guard_invoice_payment_update()` が
金額・日付・請求書の変更を拒否し、取り消しを元に戻すこともできません。
直したいときは「取り消して、正しい内容でもう 1 件記録する」に一本化しています。

未入金額は `v_invoice_receivables` が `請求額 − 取り消していない入金の合計` で返します。
**「期日が近い」かどうかはビューに持たせません。** 何日前から注意するかは見せ方の決めごとで、
SQL と画面の 2 か所に書くと必ずずれるためです（判定は `src/modules/invoices/domain/receivable.ts`）。

### 4-12. 提出対象は「曜日」か「出勤予定」のどちらかで決める

018 は提出対象を **人 × 曜日**で決めていました。019 で「人 × 日」の例外を足しましたが、
これは曜日で決まる人のときどきの休みを拾うためのものでした。

導入先に確認したところ（2026-10-07）、**全員が固定曜日ではなく**、
数日続けて出勤して 1〜2 日休む並びが週ごとに変わる運用でした。
曜日ではひとりも決められず、例外だけで運用すると管理者が毎日 1 件ずつ押すことになります。

そこで `performance_submission_settings.uses_schedule` を足しました。

- `false`（既定）… 曜日で決める（018 のまま）
- `true` … **出勤予定で決める**。曜日は見ず、`performance_submission_exceptions` に
  `is_required = true` の行がある日だけが提出対象になります

**「曜日が 0 件」で表さないのはなぜか。** 設定し忘れて空になった人と、
シフト制の人の区別がつかなくなるためです。どちらの決め方を選んだのかをそのまま持ちます。

`app.set_submission_schedule()` は 1 か月ぶんを**置き換え**ます。
保存後のその月の提出対象は、渡した日付そのものになります
（曜日で決める人の場合、曜日では対象だが選ばなかった日には明示的な「対象外」の行が残ります）。
31 日ぶんを 1 日ずつ呼ぶと画面を 1 回保存するのに 31 往復になるため、1 回で終わらせます。

**自分の予定は本人（member 以上）も入れられます。** シフトを一番よく知っているのは本人であり、
管理者だけが入力できると人数が増えたぶん作業が増え、やがて入力されなくなるためです。
他人の予定を触れるのは admin 以上で、RLS と DB 関数の両方で判定します。

### 4-13. 交通費は経費の行に欄を足す（別の表にしない）

交通費は立替えて後で返してもらうお金で、承認も精算も既存の経費とまったく同じ流れです。
別の表にすると `app.execute_settlement`・`v_unsettled_by_member`・`v_expense_dashboard`・
月次集計をすべて二重に書くことになり、合計の合わない画面が必ず出ます。

そこで `expenses` に欄を足しました。

| 列 | 意味 |
|---|---|
| `is_transport` | 交通費の形で入力された行 |
| `transport_site_id` | 現場マスタ（実績管理が無効な会社では null） |
| `transport_destination` | 行き先。現場を選んだときも**その時点の名前を焼き付ける** |
| `transport_route` | 区間（例: 新宿〜町田）。金額の根拠 |
| `transport_round_trip` | 往復か。**金額には効かせない**（金額は実費の手入力） |

**行き先の名前を焼き付けるのはなぜか。** 現場マスタは改名できます。名前が変わると、
過去の交通費がなぜその金額だったのかが追えなくなります（請求書の `bill_to_snapshot` と同じ考え方）。

**領収書なしを「要確認」にしない。** 電車賃は領収書が出ないのが普通で、3 万円未満の
公共交通機関は帳簿の記載だけで仕入税額控除が認められます（公共交通機関特例）。
交通費の行まで要確認にすると、毎日の行がすべて要確認になり、
本当に確認が要る経費が埋もれます。`v_expense_settlement_status.needs_review_receipt` を
`not has_receipt and not is_transport` に変えました。
3 万円を超える日は入力画面で注意を出します（`domain/transport.ts` の `RECEIPT_REQUIRED_OVER`)。

**`app.save_transport_expenses()` は 1 か月ぶんをまとめて受け取ります。**
出勤日ごとに 1 行なので 1 か月で 20 行前後になり、1 行ずつ保存すると画面を 1 回押すのに
20 往復します。日付ごとに 1 行にそろえ、下書きと差戻しの行だけを書き換えます
（申請済みの金額が黙って変わると、承認そのものが意味を失うため）。
金額を 0 にすると下書きの行を取り消します。

どの勘定科目に入れるかは会社ごとに違うため、会社設定 `transport_category_code`
（既定 `travel`）で持ちます。

### 4-14. 給与明細だけは `can_view_all` を使わない

ほかのテーブルは「全件を見られる人（viewer / admin / owner）」を
`app.can_view_all` で判定しています。**`payslips` だけはこれを使いません。**

```sql
create policy payslips_select on public.payslips
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );
```

給与は個人の収入そのもので、閲覧専用の人に全員分を見せる理由がないためです。
本人は自分の分、admin 以上は全員分、という線を引いています。
`roles.ts` の「読み取り専用の capability を足さない」という方針からは外れますが、
ここは意図した例外です（`capability` は `payslip.manage` だけで、作成・送信・破棄に使います）。

**合計は行から計算します。** 行の金額は手入力ですが、合計を人が入力する経路は作りません
（請求書の 4-7 と同じ考え方）。控除も正の数で持ち、差し引きは合計の計算で行います。
控除が支給を超える明細は保存できません。

**送信済みは凍結しますが、破棄だけはできます。** 誤った明細を直す唯一の方法が
「破棄して新しい番号で作り直す」だからです。請求書は送信済みを破棄できませんが、
相手が社外か社内かで取り消しの意味が違うため、ここは分けています。

番号は `invoice_counters` を `doc_type = 'payslip'` で使い、請求書とは別の連番になります。

**人ごとの給与計算の設定（`member_payroll_profiles`・031・ADR 0018）も admin 以上だけ**が読み書きできます。
生年月日・住民税額などを持つため、本人・閲覧のみには見せません。1 人 1 行（`organization_id, member_id` で一意）で、
DELETE は作りません。`health_prefecture`（033）は協会けんぽの都道府県を人ごとに変えるときだけ入れます。035 で、役員・非居住者・通勤の方法・社会保険の資格取得日と喪失日・標準報酬月額の履歴（`standard_history`）・休業（`leaves`）・住民税の 12 か月の表（`resident_tax_table`）を足しました（jsonb の形は `src/modules/payroll/domain/profile-json.ts` で確かめます）。036 で、雇用か業務委託か（`employment_type`。明細の種類を決める）と、業務委託の方の登録番号（T＋13 桁）・屋号を足しました（加入している事業所の所在地。住所ではない。空なら会社設定）。040 で、丙欄と、源泉徴収票・賃金台帳・納付一覧に載せるフリガナ・性別・住所・入社日・退職日・住民税の納付先を足しました。

**年末調整（`year_end_adjustments`・040・ADR 0026）も admin 以上だけ**が読み書きできます。1 人 1 年 1 行で、本人の申告書の数字（扶養・保険料・住宅ローン・前の勤務先）を `declaration`（jsonb。形は `src/modules/payroll/domain/year-end.ts` の zod で確かめる）に、確定した時の計算の結果を `result` に持ちます。確定しているときだけ `finalized_at` と `result` がある（CHECK 制約）。DELETE は作りません。個人番号（マイナンバー）は持ちません（ADR 0026 の 6）。料率・税額表は法定の値なので DB ではなく `src/modules/payroll/domain/rates.ts` に期間つきで持ちます。

**本人の年末調整の申告（`year_end_submissions`・041・ADR 0027）** は本人と admin 以上が読めます。1 人 1 年 1 行。本人だけが作れ、取り込まれる（`accepted`）までは本人が申告（`declaration`）と状態（`draft`・`submitted`）を変えられます。源泉徴収票の電子交付への同意（`electronic_consent_at`）は本人だけがいつでも変えられます。admin は取り込み・差し戻し（状態と取り込みの記録）だけを変えられ、中身と同意は変えられません（トリガ `app.guard_year_end_submission`）。取り込みはアプリが `year_end_adjustments.declaration` に写します（会社が決める欄は残す）。

**源泉徴収票の交付（`withholding_slip_deliveries`・041）** は admin 以上が作り、本人は自分の分を読めます。PDF は `files` に保存し、交付の記録は書き換えません（作り直したときに `superseded_at` を付けるだけ。トリガ `app.guard_withholding_slip_delivery`）。

**振込先（`member_payroll_profiles.payee_account`・041）** は銀行コード・支店コード・預金種目・口座番号・半角カナの名義を持つ jsonb（形は `src/modules/payroll/domain/zengin.ts`）。振込元は会社設定 `payroll_transfer_source`。

**実績の事業（`performance_businesses`・032・ADR 0019）**: 1 社で複数の事業の実績を持つ。事業ごとに段の呼び名・項目（10 枠の名前と使う項目）・
生産性と案件数の数え方を持つ。キャリアが `business_id` で事業に属し、現場と明細はキャリアを通じて事業に属する。
事業ごとの社員別集計は `v_performance_monthly_by_member_business`（稼働人日はその事業の明細がある 人 × 日）。

### 4-15. LINE 連携は「本人が紐付ける」

`line_accounts` はメンバーと LINE のユーザー ID を 1 対 1 で結びます。
管理者が代わりに登録することはできません。**LINE のユーザー ID は本人にも見えない値**で、
Webhook か LIFF を経由しなければ取得できないためです。

紐付けの流れは、本人が 6 桁のコードを出す → 公式アカウントのトークへ送る →
Webhook が `app.link_line_account()` で照合する、の 3 段です。
コードは 10 分で切れ、**使った瞬間に消えます**（再利用させない）。

```sql
create unique index line_accounts_user_unique
  on public.line_accounts (organization_id, line_user_id)
  where line_user_id is not null;
```

同じ LINE ユーザー ID を 2 人のメンバーに紐付けません。
端末の持ち主が変わったときに古い紐付けが残っていると、前の持ち主宛の通知が
新しい持ち主に届きます。`app.link_line_account()` は紐付けの前に、
同一組織内の同じ LINE ID を持つ古い行を `unlinked` にします。

LINE のユーザー ID は**公式アカウント（チャネル）ごとに違う値**です。
同じ人でも会社が変われば別の ID になるため、一意性は組織の中だけで保証します。

**閲覧は本人と admin 以上だけ**です（4-14 と同じ線引き）。
誰がどの LINE に紐付いているか、誰に何を送ったかを閲覧専用の人に見せる理由がありません。

`line_messages` は**送れなかったものも含めて 1 通 1 行**で残します。
無料プラン（月 200 通）の残りを数えるためと、「通知が来ない」の原因を追うためです。
会社設定 `line_monthly_quota` に達したら送信をやめ、記録だけ残します。
**上限 0 は「無制限」ではなく「送らない」**と解釈します
（設定を消しただけで無制限に送れてしまうのを防ぐため）。

月の区切りは JST で数えます。サーバーの時計は UTC なので、
そのまま数えると月初の 9 時間ぶんが前月に入り、上限の判定が狂います。

**LINE でのログイン（ADR 0014）も `line_accounts` を使います。** テーブルは増やしていません。
`line_user_id` が入っていて状態が `linked` か `blocked` の行だけを「本人の LINE」とみなし、
そのメンバーの Supabase ユーザーとしてログインさせます。連携を解除すると `line_user_id` が消えるため、
その時点で LINE でのログインもできなくなります。
LINE ログインのチャネルを公式アカウントと同じプロバイダーに作る前提です（ユーザー ID が一致するため）。

### 4-16. 有料オプションの鍵と役職（043・ADR 0030）

- `organization_licenses`: 有料オプションの鍵（`license_key`）と、その機能の写し（`features`）。`revoked_at` で止める（消さない）。
  `authenticated` には select しか与えない（画面・API から鍵を入れさせない）。入れるのは SQL Editor（`npm run license:issue` が SQL を出す）
- `organization_roles`: 会社ごとの役職（`name`・`capabilities text[]`・`sort_order`・`is_active`）。作る・直すのはオーナーだけ（RLS。046 で鍵の条件を外した。ADR 0032）。
  `capabilities` は `app.capabilities_for_roles()`（`organization.manage` を除く一覧）の中だけ（check）
- `organization_members.custom_role_id`: その人の役職。`(organization_id, custom_role_id)` で役職に外部キー（他社の役職を付けられない）。
  役職を付けられるのはロールが `member` の人だけ（check）
- 判定は `app.has_capability(org, cap)`。043 で、ポリシー 75 本・関数 27 本の `has_role` / `can_view_all` / `role_rank` の判定をこれに置き換えた
  （すべての migration を流した状態の定義から機械的に作った。対応は 043 のそれぞれの直前のコメント）。役職の無い人・鍵の無い会社の結果はこれまでと同じ
- 048 で請求書・受け取った請求書・取引先・支払条件・添付ファイル（files・receipts・Storage）の閲覧を、権限のある人だけにした（ADR 0033）。`received_invoices.created_by` を追加
- 047 でできることを 28 項目に分けた（ポリシー 41 本・関数 11 本の判定を、分けた項目へ置き換えた）。今ある役職は `app.split_legacy_capabilities()` で同じことができるように付け替え、監査ログ（`role.capabilities_migrated`）に残した

### 4-15. ビューには必ず `security_invoker = true`

指定しないと、ビュー作成者の権限で下位テーブルの RLS が評価され、
**組織分離が完全に無効になります**。`scripts/check-rls.ts` が指定漏れを検出します。

---

## 5. 列挙型

| 型 | 値 |
|---|---|
| `app.member_role` | `viewer` / `member` / `admin` / `owner` |
| `app.expense_status` | `draft` / `submitted` / `approved` / `awaiting_settlement` / `settled` / `returned` / `rejected` |
| `app.payment_method` | `personal_advance` / `corporate_card` / `petty_cash` |
| `app.tax_rate_type` | `rate_10` / `rate_8` / `exempt` / `unknown` |
| `app.invoice_status` | `draft` / `pending_approval` / `approved` / `scheduled` / `sending` / `sent` / `discarded` |
| `app.received_invoice_status` | `unconfirmed` / `confirmed` / `paid` |
| `app.storage_provider` | `supabase` / `google_drive` |
| `app.approval_action` | `approved` / `returned` / `rejected` |
| `app.email_status` | `queued` / `sent` / `failed` |

`tax_rate_type` に `unknown` があるのは、**判断に迷う入力者を止めないため**です（要件 5-3）。
不明な経費は月次集計で「要確認」として警告表示します。

---

## 6. ビュー

| ビュー | 用途 |
|---|---|
| `v_ebook_documents` | 電子帳簿保存法の検索要件（取引年月日・取引金額・取引先）を発行請求書・受領請求書・経費で横断的に満たす |
| `v_expense_settlement_status` | 経費 1 件ごとの精算状況と要確認フラグ |
| `v_unsettled_by_member` | 社員別の未精算額（要件 5-6） |
| `v_expense_dashboard` | 管理画面の指標を 1 行で返す |
| `v_performance_monthly_by_member` | 社員別の実績の月次集計。**件数と稼働人日を整数で返すだけ**で、生産性（割り算）はアプリのドメイン層が計算する |
| `v_performance_monthly_breakdown` | キャリア × 現場 × クライアントの月次集計。同じく整数のみ |
| `v_invoice_receivables` | 送信済み請求書ごとの請求額・入金済み額・未入金額。取り消した入金は含めない |
| `v_invoice_receivable_dashboard` | 会社全体の未入金を 1 行で返す。期日超過は JST の今日で判定する |

検索 UI は `v_ebook_documents` **1 本だけ**を参照します。
テーブルごとに検索画面を作ると、必ずどれかが要件を満たさなくなるためです。

---

## 7. 検証

DB 変更後は必ず以下を実行してください。

```bash
bash scripts/verify-db.sh
```

このスクリプトは以下を行います。

1. 全 migration をクリーンな DB へ適用
2. `scripts/check-rls.ts` で RLS の設定漏れを検出
3. 2 組織のテストデータを投入
4. `020_assert_rls.sql` で組織分離・権限・不変性を検証

`020_assert_rls.sql` は `organization_id` を持つテーブルを**自動列挙**するため、
新しいテーブルを追加しても検証対象に自動で含まれます。
