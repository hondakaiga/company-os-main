# 外部連携仕様

Google / Resend / AI プロバイダとの連携方針です。

**すべての連携は会社ごとに ON/OFF でき、全部 OFF でも Company OS は完全に動作します**（要件 8-4）。
設定は `integrations` テーブルが持ちます。

---

## 1. 基本思想

```
Supabase = システムの正本データ（Single Source of Truth）
Google   = 認証・ファイル保管・閲覧のための「外付け」
```

**Google を正本 DB にしません。** Google が落ちても、連携を OFF にしても業務は続きます。

---

## 2. Google ログイン（使っていない。ADR 0016）

> **2026-10-22 から、ログインはメールアドレスに届くコードと LINE だけです**（ログイン画面に Google のボタンは無く、構築でも Google Cloud を設定しない）。
> 以下は以前の方式の記録です。すでに Google を設定した環境では、その設定が残っていても害はありません。

| 項目 | 内容 |
|---|---|
| 方式 | Supabase Auth の Google Provider |
| スコープ | `openid` / `email` / `profile` **のみ** |
| 審査 | **不要**（基本スコープのため） |

ログイン用の OAuth クライアントと、Drive / Sheets 用のサービスアカウントは
**完全に分離**します。混ぜると Google の審査対象になります（要件 19-9）。

### LINE 経由でのログイン

Google は WebView 内での OAuth をブロックします（`403: disallowed_useragent`）。
LINE の内蔵ブラウザは WebView なので、リッチメニューの URL には
`?openExternalBrowser=1` を付けて外部ブラウザで開かせます。

詳細は `docs/decisions/0003-line-external-browser.md`。

---

## 3. Google Drive

### 3-1. 認証方式

**サービスアカウント方式**を採用します。

| 案 | 評価 |
|---|---|
| ユーザー OAuth（会社共有アカウント） | 不採用。`drive` スコープは審査対象になり得る。パスワード変更や 2 段階認証の設定変更で refresh token が失効し、気づかないうちに保存が止まる |
| **サービスアカウント** | 採用。審査不要。トークンが失効しない。権限を共有ドライブ内に限定できる |

詳細は `docs/decisions/0005-google-service-account.md`。

### 3-2. 保存先

- **個人 My Drive ではなく共有ドライブ**を使う
- 顧客の Workspace 管理者が、共有ドライブにサービスアカウントを**編集者**として追加する
- `integrations.config.drive_root_folder_id` にルートフォルダ ID を持つ

### 3-3. Supabase 側に必ず保持する情報

```
files.id / organization_id / provider
files.google_drive_file_id / uploaded_by / uploaded_at / sha256
```

Drive 側でフォルダを移動されても `google_drive_file_id` で追跡できるため、
**フォルダ構造に依存しません**（要件 8-2）。

### 3-4. 保存パス

```
{区分フォルダ} / {取引先名} / {YYYYMMDD}_{請求概要}.pdf
例: 01_発行_売上 / 株式会社サンプル / 20260827_8月分業務委託.pdf
```

- **区分は取引先マスタの `category` から自動決定**する。入力者に選ばせない（要件 6-7）
- 区分 → フォルダ名の対応は `organization_settings.file_categories`。3 つ以上に増やせる
- ファイル名に使えない文字は除去、長すぎる場合は切り詰め
- **同名衝突時は請求書番号を付与**して回避

実装は `src/modules/files/domain/file-naming.ts`（純粋関数・テスト済み）。

### 3-5. OFF の場合

`integrations.google_drive.is_enabled = false` のとき、Supabase Storage に保存します。
アプリのコードは `FileStorageProvider` インターフェース越しに呼ぶため、切り替えを意識しません。

```ts
interface FileStorageProvider {
  put(input: PutInput): Promise<StoredFile>
  getSignedUrl(file: StoredFile, ttlSec: number): Promise<string>
  // delete は定義しない（電子帳簿保存法。物理削除を作らせない）
}
```

---

## 4. Google Sheets

```
Supabase ──(上書き)──> Sheets     ※逆方向は行わない
```

| 項目 | 内容 |
|---|---|
| 用途 | 経理向けの一覧・集計・確認・エクスポート **のみ** |
| 方向 | **一方向**（Supabase → Sheets） |
| 方式 | 対象シートをクリアして全件書き直す |
| 設定 | `integrations.google_sheets.config.sheet_id` と `is_enabled` |

Sheets 側でセルを消されても列を動かされても、次回同期で正しい状態に戻り、
**正本データには一切影響しません**（要件 8-3）。

---

## 5. Resend（メール）

### 5-1. ドメイン

| 項目 | 内容 |
|---|---|
| 送信ドメイン | **顧客ドメインのサブドメイン**（例: `mail.example.co.jp`） |
| DNS | **SPF / DKIM / DMARC を必ず登録**。未登録では迷惑メール判定される |
| 受信 | `invoice@{サブドメイン}` |

サブドメインを使うのは、SPF / DMARC の設定ミスが
**顧客の通常業務メールの到達性に影響しないようにする**ためです。

### 5-2. 会社ごとの設定

| 設定 key | 内容 |
|---|---|
| `mail_from_address` | 差出人アドレス |
| `mail_from_name` | 差出人表示名 |
| `mail_bcc` | 控えの BCC 先（複数可） |
| `inbound_address` | 受領請求書の転送先 |
| `invoice_mail_subject_template` | 件名テンプレート |
| `invoice_mail_body_template` | 本文テンプレート |

### 5-3. 請求書メールの本文

**本文に金額・請求書番号・支払期限を記載しません。** コンプライアンス上の判断であり、
詳細は添付 PDF に記載します（要件 7-3）。

件名には請求概要を含めます。取引先が複数の請求書を区別できるようにするためです。

```
件名: 【請求書】{件名}（{自社名}）
```

### 5-4. 送信の記録

| テーブル | 内容 |
|---|---|
| `email_messages` | 宛先・件名・本文・ステータス・エラー・送信日時 |
| `email_events` | Resend Webhook 経由の `delivered` / `bounced` / `complained` |

バウンスが発生したら管理画面に警告を出します。
**送ったのに届いていない状態を検知できること**が目的です。

### 5-5. 二重送信の防止

```
① UPDATE invoices SET status='sending'
     WHERE id=$1 AND status='approved'    ← 更新行数が 0 なら即中断
② PDF 生成（未生成の場合のみ）
③ Resend API 送信（idempotency key = invoice_id + attempt）
④ email_messages / audit_logs に記録
⑤ UPDATE invoices SET status='sent', sent_at=now()
```

**①の「更新行数が 0 なら中断」が排他制御の本体**です。
2 人が同時にボタンを押しても、行ロックにより片方しか遷移に成功しません。
UI の二度押し防止だけでは不十分です。

### 5-6. 予約送信

```sql
select * from invoices
 where status = 'scheduled'
   and approved_at is not null      -- ★承認されていないものは絶対に拾わない
   and scheduled_at <= now();
```

`approved_at is not null` が要件 6-1 絶対要件 2 の実装です。
承認されていない予約は、時刻が来ても永久に送信されません。

### 5-7. セーフモード

`MAIL_SAFE_MODE=true` のとき、宛先を `MAIL_SAFE_ADDRESS` に強制的に差し替えます。
**開発・ステージング・Preview 環境では必ず有効**にしてください。

### 5-8. 受領請求書（Inbound）

```
取引先 → 顧客のメールアドレス
   ↓ 顧客が転送設定
invoice@{サブドメイン}
   ↓ Resend Inbound Webhook（★署名検証必須）
Company OS
   ↓
PDF 添付を抽出 → files へ保存
   ↓
AI で読取（発行元・請求書番号・金額・支払期日）
   ↓
received_invoices（status = 'unconfirmed'）
```

- 実装: `src/app/api/webhooks/resend/route.ts` → `src/modules/received-invoices/inbound/process.ts`
- **Webhook の署名検証は必須。** 検証しないと誰でも偽の請求書を投入できます
  （Svix 形式。`src/modules/received-invoices/domain/webhook-signature.ts`。svix ライブラリと同じ署名になることを確認済み）
- 宛先を会社設定 `inbound_address` と照合して会社を決めます。一致しない・複数に一致するメールは取り込みません
- 添付の中身は Webhook に入っていないため、`GET /emails/receiving/{email_id}/attachments` で取得します
- Resend の再送で二重に取り込まないよう、メール ID と添付 ID の組で一意にしています
- 郵送・手渡しの請求書は、画面（受領請求書 → 請求書を登録）から PDF・写真で登録します
- 状態は 未確認 → 確認済 → 支払済 の順にしか進めません（DB のトリガ `app.guard_received_invoice`）
- **AI の抽出結果を自動で支払済にしません**（要件 6-8）。必ず人が確認します
- 添付がない・PDF でないメールも `raw_email` として記録し、「要確認」として一覧に出します
- Gmail API は使いません。制限付きスコープの審査が必要で SaaS 提供に不向きなためです

#### 請求書でないメールの扱い（「対象外」）

受信アドレスに届いたメールは、**請求書かどうかを判定せずに全件登録します**。
AI に判定させて自動で捨てる作りにはしていません。
広告メールが 1 行並ぶ損害より、**本物の請求書を捨てて支払いを落とす損害**の方が重いためです。

仕分けは 2 段で行います。

1. **添付の有無で自動的に弾く**（上記）。広告・連絡のメールはここで落ちます
2. **転送する側のフィルタ**（Gmail などで「添付あり」等の条件を付けて転送）。
   関係ないメールがそもそも届かないので、さらに確実です
3. **画面で「対象外にする」**（017）。理由を書いて一覧から外します。
   - 行は削除しません。`dismissed_at` / `dismiss_reason` / `dismissed_by` を入れるだけです
   - 外せるのは **未確認** のものだけ。確認済・支払済は会計上の記録なので外せません
   - 対象外のまま確認済にはできません（先に「対象外から戻す」）
   - **普段の一覧（未払い・未確認・支払済・すべて）には一切出ません。**
     「対象外」タブは **管理者（`received_invoice.manage`）にだけ**表示し、
     間違えて外したときに戻せるようにしています
   - 監査ログに `received_invoice.dismissed` / `restored` を記録します

---

## 6. AI（領収書読取）

### 6-1. 位置づけ

**AI に最終的な会計判断をさせません。** 補助機能として使います。

```
領収書画像 → Vision AI → JSON → フォームへ自動入力 → 人間が確認・修正 → 申請
```

### 6-2. 出力形式

```json
{
  "date": "2026-09-05",
  "merchant": "JR東海",
  "amount": 14280,
  "tax_rate": 10,
  "category_hint": "旅費交通費",
  "confidence": 0.97
}
```

`confidence` が `AI_CONFIDENCE_THRESHOLD` 未満の場合、UI で**要確認である旨を明示**します。

### 6-3. 抽象化

```
src/modules/ai/
  ├ provider.ts             インターフェース定義
  ├ openai.ts               OpenAI 実装
  ├ anthropic.ts            Claude 実装
  ├ receipt-extract.ts      ユースケース
  ├ repository.ts           ai_reviews への記録
  └ domain/extraction.ts    正規化・対応づけ（純粋関数）
```

プロバイダ固有の実装を UI 層に漏らしません。
**API キーはサーバーサイドのみで扱い、クライアントに露出させません。**

**SDK を使わず fetch で呼びます。** 顧客が自力で運用する前提なので、
1 回の API 呼び出しのために依存パッケージを増やすと、その更新も顧客の保守対象になるためです。

設定手順は `docs/ai-setup.md` を参照してください。

### 6-4. AI の出力を信用しない

AI は指示しても揺れた形式で返します。日付は `2026/09/05` や `令和8年9月5日`、
金額は `14,280円` や `¥14,280` になりえます。

`domain/extraction.ts` で正規化し、**直せない値は捨てて null にします**。
空欄なら人間が入力しますが、誤った値が入っていると見逃されるためです。

| 判断 | 理由 |
|---|---|
| 小数の金額を丸めずに捨てる | AI が桁を誤読した可能性がある |
| 税率が判断できなければ null（10% を入れない） | 軽減税率の取引が 10% で申請される事故を防ぐ |
| 勘定科目はあいまい一致させない | 「旅費」を「旅費交通費」に結びつけると、会社によっては別科目への誤割当になる |
| 現実的でない日付・金額を捨てる | 2999 年や 1 億円超は誤読 |

### 6-5. 費用を抑える

- **原本ではなく縮小画像を送る**（最大辺 1600px の JPEG）。原本は一切変更しない
- **PDF は AI に送らない**（電子取引データとして受け取るため読取が不要）
- 1 回のアップロードにつき 1 回だけ呼ぶ

### 6-6. 誤読への備え

`ai_reviews` テーブルに **AI の抽出値（`extracted`）と人が確定した値（`accepted`）の両方**を保存します。
これにより、後から誤読率を実データで測定できます（測り方は `docs/ai-setup.md` 6 章）。

AI が値を入れた欄には画面上で印を付け、確認を促します。
**金額は信頼度に関係なく必ず確認対象**です。誤りがそのまま精算額になるためです。

### 6-7. AI が無くても動く

`AI_PROVIDER` / API キー / `AI_MODEL` の 3 つが揃わない場合、AI 読取は無効になり、
経費申請は手入力で通常どおり動きます。AI の呼び出しが失敗した場合も同じです。
**AI の不調で経費申請が止まってはなりません。**

---

## 7. 連携の ON/OFF

`integrations` テーブルで会社ごとに制御します。

| provider | OFF のときの挙動 |
|---|---|
| `google_drive` | Supabase Storage に保存する |
| `google_sheets` | 同期しない（機能は使える） |
| `slack` | 通知しない（将来） |

Google をすべて OFF にしても、ログイン以外の全機能が動作します。
ログインも `google_login_enabled` で制御でき、将来は他の認証方式を追加できる構造です。
