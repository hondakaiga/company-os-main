# 新規顧客の環境構築手順

**この手順にコード修正は一切含まれません。** 含める必要が生じた場合は設計に問題があります。
その場合は手順を回避せず、元本の設計を直してください（要件 15）。

所要時間の目安: 半日（DNS の反映待ちを除く）

---

## 事前に用意するもの

| # | 項目 | 誰が |
|---|---|---|
| 1 | GitHub アカウント（組織推奨） | 顧客 |
| 2 | Vercel アカウント（**Pro プラン**） | 顧客 |
| 3 | Supabase アカウント（**Pro プラン**） | 顧客 |
| 4 | Google Workspace の管理者権限 | 顧客 |
| 5 | 送信に使うドメインの DNS 設定権限 | 顧客 |
| 6 | Resend アカウント | 顧客 |
| 7 | OpenAI または Anthropic の API キー | 顧客 |

> **Pro プランが必須な理由**: Vercel Cron の分単位実行（予約送信）と
> `maxDuration = 60`（PDF 生成・AI 読取）に必要です。無料プランでは予約送信が機能しません。

---

## 1. リポジトリを用意する

元本リポジトリの GitHub Template から、**顧客の GitHub organization に**新しいリポジトリを作成します。

```
元本リポジトリ → [Use this template] → 顧客の org に作成
```

- **fork ではなく template を使ってください。** fork は上流との履歴リンクが残り、
  意図しない同期経路になります。
- 作成後、`VERSION` の値を控えてください。この顧客がどの世代から始まったかの記録になります。
- 以後、このリポジトリは顧客が管理します。開発元は権限を持ちません。

---

## 2. Supabase プロジェクトを作る

1. **顧客名義**で Supabase プロジェクトを作成（リージョン: `Northeast Asia (Tokyo)`）

> **リージョンを間違えないでください。ここが最大の落とし穴です。**
>
> Supabase のリージョンは**プロジェクト作成時にしか決められず、あとから変更できません**。
> 直すにはプロジェクトを作り直してデータを移すしかなく、
> 実データが入ってからでは停止時間と移行作業が発生します。
>
> `vercel.json` の `regions` は `hnd1`（東京）に固定してあります。
> これは Vercel の関数を DB のすぐ隣で動かすための指定です。
> **Supabase を東京以外に作ると、この 2 つが離れます。**
>
> 実測値（東京の関数 ↔ シンガポールの DB だった時期）:
>
> | 区間 | 実測 |
> |---|---|
> | サーバー側の処理（DB 問い合わせ込み） | 8〜76ms |
> | リージョンをまたぐ往復 | **約 250ms** |
>
> 1 クリックあたり 250ms、つまり体感のほぼすべてが移動時間になります。
> 顧客が日本国内である限り、**Supabase = 東京 / Vercel = `hnd1`** から動かさないでください。
2. Settings → Database から接続文字列を控える
3. Settings → API から以下を控える
   - `Project URL`
   - `anon public` キー
   - `service_role` キー（**取り扱い注意**）

---

## 3. マイグレーションを適用する

```bash
git clone <顧客のリポジトリ>
cd company-os
npm install

export DATABASE_URL="<Supabase の接続文字列>"

for f in supabase/migrations/*.sql; do
  echo "applying $f"
  psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f "$f"
done

# RLS の設定漏れがないことを確認する
npm run check:rls
```

`check:rls` が合格しない状態で先に進まないでください。

---

## 4. Vercel プロジェクトを作る

1. **顧客名義**で Vercel プロジェクトを作成
2. 手順 1 で作った GitHub リポジトリを連携
3. Framework Preset: Next.js（自動検出されます）
4. まだデプロイしない（環境変数の設定が先）

---

## 5. 環境変数を設定する

`.env.example` の全項目を Vercel の Environment Variables に設定します。

| 変数 | 値 |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | 手順 2 の Project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | 手順 2 の publishable キー（`sb_publishable_...`）。旧形式なら `NEXT_PUBLIC_SUPABASE_ANON_KEY` |
| `SUPABASE_SECRET_KEY` | 手順 2 の secret キー（`sb_secret_...`）。旧形式なら `SUPABASE_SERVICE_ROLE_KEY` |
| `NEXT_PUBLIC_APP_URL` | 本番の公開 URL |
| `CRON_SECRET` | ランダムな 32 文字以上（`openssl rand -base64 32`） |
| `RESEND_API_KEY` | 手順 7-1 で取得 |
| `RESEND_WEBHOOK_SECRET` | 手順 7-2 で取得 |
| `MAIL_SAFE_MODE` | 本番は `false`、それ以外は `true` |
| `AI_PROVIDER` | `openai` または `anthropic`。空欄なら AI 読取は無効（手入力になる） |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | 使用するほうだけ。**取得手順は `docs/ai-setup.md`** |
| `AI_MODEL` | Vision 対応モデル名。**未設定だと AI 読取は無効** |
| `GOOGLE_OAUTH_CLIENT_ID` / `_SECRET` | 手順 6 で取得 |
| `ENCRYPTION_KEY` | `openssl rand -base64 32` |

> **Preview 環境では必ず `MAIL_SAFE_MODE=true`** にしてください。
> 本番以外から顧客の取引先へ請求書が飛ぶ事故を防ぎます。

### 5-1. `NEXT_PUBLIC_` で始まる変数は Config（Sensitive にしない）

Vercel の環境変数には **Config** と **Sensitive** の 2 種類があります。
`NEXT_PUBLIC_` で始まる 2 つは **必ず Config** にしてください。

| 変数 | 種別 | 理由 |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | **Config** | ブラウザに配られる値。隠す意味がない |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | **Config** | 同上。Supabase が「公開して問題ない」と明記しているキー |
| `SUPABASE_SECRET_KEY` ほか | **Sensitive** | 漏れると全データにアクセスされる |

Sensitive は **保存したあと中身を二度と確認できません**。
公開キーをこれにすると、値が 1 文字でも壊れていたときに誰も気づけません。
実際に、貼り付けミスで壊れた公開キーが Sensitive で保存され、
`Invalid API key` の原因特定に 2 日かかりました。

種別は**後から変更できません**。直すには削除して作り直します。

### 5-2. 環境変数を変えたら必ず再ビルドする

`NEXT_PUBLIC_` の値は**ビルド時にプログラムへ焼き込まれます**。
画面で値を直しても、作り直すまで反映されません。

Deployments → 最上段の ⋯ → Redeploy →
**「Use existing Build Cache」のチェックを外して** Redeploy。

### 5-3. 反映されたことを確認する

ブラウザで公開後のログイン画面を開き、開発者ツールのコンソールで次を実行します。

```js
const srcs = [...document.querySelectorAll('script[src]')].map(s => s.src)
let all = ''
for (const s of srcs) all += await (await fetch(s)).text()
console.log({
  url: all.match(/https:\/\/[a-z0-9]+\.supabase\.co/)?.[0],
  key: /sb_publishable_/.test(all),        // true でなければ設定が届いていない
  secretLeaked: /sb_secret_[A-Za-z0-9_-]{10,}/.test(all),  // 必ず false
})
```

`key` が `false` なら、公開キーが届いていません。5-1 と 5-2 を見直してください。
`secretLeaked` が `true` なら**秘密キーがブラウザに漏れています**。直ちに
Supabase でキーを再発行してください。

---

## 6. Google Cloud を設定する

### 6-1. ログイン用の OAuth クライアント

1. Google Cloud Console で**顧客名義**のプロジェクトを作成
2. APIs & Services → OAuth consent screen
   - User Type: 社内利用のみなら `Internal`、社外も使うなら `External`
   - スコープは `openid` / `email` / `profile` **のみ**（これ以外を追加すると審査対象になります）
3. Credentials → Create Credentials → OAuth client ID
   - Application type: Web application
   - Authorized redirect URI: `https://<Supabase の Project URL>/auth/v1/callback`
4. Client ID と Client Secret を控える
5. Supabase の Authentication → Providers → Google に貼り付けて有効化

### 6-2. Drive / Sheets 用のサービスアカウント（連携する場合のみ）

1. 同じ Google Cloud プロジェクトで、Google Drive API と Google Sheets API を有効化
2. IAM → Service Accounts → サービスアカウントを作成
3. 鍵を作成（JSON）してダウンロード
4. **Google Workspace の共有ドライブ**を作成し、
   サービスアカウントのメールアドレスを**編集者**として追加
   - 個人の My Drive ではなく共有ドライブを使ってください
5. 共有ドライブの中に保存用フォルダを作り、その URL を控える
6. Sheets も使う場合は、書き出し先のスプレッドシートを作り、
   サービスアカウントのメールアドレスに**編集者**として共有する

### 6-3. 鍵を Vercel に設定する

ダウンロードした JSON 鍵を、Vercel の環境変数
`GOOGLE_SERVICE_ACCOUNT_JSON` に設定します。

JSON をそのまま貼るか、改行が入れられない場合は base64 にして貼ります。

```bash
base64 -i service-account.json | tr -d '\n'
```

**この鍵はサーバー専用です。** `NEXT_PUBLIC_` を付けないでください。

### 6-4. 管理画面から ON にする

鍵を設定して再デプロイしたあと、`/settings/integrations` を開き、
フォルダ URL とスプレッドシート URL を貼って ON にします。

保存時に**実際に書き込めるかを確認**します。
共有ドライブへの権限付与を忘れていると、その場でエラーになり ON にできません。
「保存したつもりで領収書が Drive に入っていない」状態にはなりません。

> サービスアカウント方式なので、Google の OAuth 審査は不要です。
> 詳細は `docs/decisions/0005-google-service-account.md` を参照。
>
> **連携は設定しなくても構いません。** すべて OFF のままでも全機能が動きます。

---

## 7. Resend（請求書の送信・受領）を設定する

請求書の作成・承認・PDF の確認は、ここを設定しなくても使えます。**送信と、メール転送での受領**に必要です。

### 7-1. 送信

1. Resend でアカウントを作成（無料プランで開始できます）
2. API Keys → Create API Key（権限は Full access）→ 表示された値を Vercel の `RESEND_API_KEY` に**自分で**貼り付ける
3. 動作確認の間は `MAIL_SAFE_MODE=true` と `MAIL_SAFE_ADDRESS=<自分のアドレス>` を設定する。
   どの宛先に送っても、このアドレスにだけ届きます
4. 取引先に実際に送る前に、Domains → Add Domain で送信元ドメインを認証する
   - **顧客ドメインのサブドメイン**を推奨（例: `mail.example.co.jp`）
   - 表示された **SPF / DKIM / DMARC** レコードを DNS に登録し、Verified になるまで待つ
   - 認証後、Company OS の 設定 → メール の「差出人アドレス」を `請求書@mail.example.co.jp` のように設定し、
     `MAIL_SAFE_MODE=false` にして再デプロイする

> **DNS 登録を省略しないでください。** 未登録では請求書メールが
> 迷惑メールに振り分けられ、取引先に届きません（要件 19-6）。

### 7-2. 受領（メール転送）

1. Resend の Receiving（Inbound）で受信アドレスを確認する。
   独自ドメインが無くても `…@<ID>.resend.app` のアドレスがすぐに使えます
2. Company OS の 設定 → メール の「受領請求書の転送先」にそのアドレスを入れて保存する
   （**このアドレスで会社を判定します**。一致しないメールは取り込みません）
3. Resend の Webhooks → Add Endpoint
   - URL: `https://<APP_URL>/api/webhooks/resend`
   - Events: `email.received`（必須）、`email.delivered` / `email.bounced` / `email.complained`（送信結果の記録。任意）
4. 作成後に表示される Signing Secret（`whsec_…`）を Vercel の `RESEND_WEBHOOK_SECRET` に**自分で**貼り付け、再デプロイする
5. 取引先から請求書が届くメールアドレスで、2 の受信アドレスへの**自動転送**を設定する（Gmail・Outlook の転送設定）

署名が合わない呼び出しは 401 で拒否され、何も登録されません。

### 7-3. 予約送信を 5 分ごとに動かす

Vercel の無料プランの Cron は 1 日 1 回しか動かないため、予約送信は Supabase から呼び出します。

1. Vercel に `CRON_SECRET`（32 文字以上のランダムな文字列）が設定されていることを確認する
2. `supabase/deploy/enable-scheduled-sending.sql` の 2 行（Company OS の URL と CRON_SECRET）を書き換え、
   Supabase の SQL Editor で実行する
3. 5 分後、同じファイル末尾の確認用 SQL で `status_code` が 200 になっていることを確認する

設定しなかった場合も、Vercel 側の 1 日 1 回（10 時台）の実行で予約は送られます（遅れるだけです）。

---

## 8. 組織を作る

**この手順は Google ログインの設定より前に行ってください。**
組織と owner の招待が先に無いと、ログインしても所属が無く `/no-access` になります。

### 方法A: ブラウザだけ（推奨）

`supabase/deploy/create-organization.sql` の先頭 4 行（slug・会社名・正式名称・
オーナーのメールアドレス）を書き換え、Supabase の SQL Editor に貼って実行します。

Node も psql も要りません。**顧客ごとに変わるのはこの 4 行だけ**で、
勘定科目・支払サイト・承認フロー・外部連携の枠は自動で揃います。

同じ slug で二度実行すると、最初のチェックで止まり何も変更しません。

### 方法B: スクリプト（開発環境向け）

```bash
export DATABASE_URL="<Supabase の接続文字列>"

npx tsx scripts/seed-organization.ts \
  --slug "example" \
  --name "株式会社サンプル" \
  --owner-email "admin@example.co.jp"
```

どちらの方法でも、組織と最初の owner（招待状態）が作られます。
owner がこのメールアドレスで Google ログインすると、
`app.handle_new_auth_user()` トリガが `user_id` を自動で紐付けます。

**招待されていないアドレスでログインしても、どの組織にも所属しません。**
RLS により全テーブルが 0 行になり、`/no-access` に飛びます（要件 4-1）。

---

## 9. デプロイして管理画面から設定する

Vercel でデプロイし、owner でログインして以下を設定します。
**すべて画面から設定でき、コード修正は不要です。**

| 設定 | 場所 |
|---|---|
| 会社情報（名称・登録番号・住所・TEL・メール） | 設定 → 会社情報 |
| 振込先（銀行・支店・種別・口座番号・名義） | 振込先（複数登録できる。1 件目が自動で既定になる） |
| 消費税の端数処理（`ceil` / `floor` / `round`） | 設定 → 請求書 |
| 請求書番号の接頭辞 | 設定 → 請求書 |
| ファイル区分（区分 → フォルダ名） | 設定 → ファイル |
| メール設定（差出人・BCC・転送先） | 設定 → メール |
| 月次集計メール（送信日・宛先） | 設定 → 経費 |
| 領収書の入力期限日数 | 設定 → 経費 |
| 勘定科目 | マスタ → 勘定科目 |
| 支払サイト | マスタ → 支払サイト |
| 取引先 | マスタ → 取引先 |
| メンバーとロール | 設定 → メンバー |
| 連携の ON/OFF（Drive / Sheets） | 設定 → 連携 |

### 9-1. 実績管理を使う場合のみ

実績管理（携帯販売の実績を記録し生産性を集計する機能）は**業種特化機能**です。
**既定は無効**で、使わない会社では上部メニューに「実績」が出ません。
この業務がない導入先では、この節は読み飛ばしてください。

使う場合は、この順番で設定します（順番を変えると実績を 1 件も登録できません）。

| 順 | 設定 | 場所 |
|---|---|---|
| 1 | 実績管理を使う（チェックを入れる） | 設定 → 実績管理 |
| 2 | キャリア（コード・表示名・使う実績項目） | 設定 → 実績のマスタ |
| 3 | 現場（キャリアごとに登録） | 設定 → 実績のマスタ |
| 4 | クライアント | マスタ → 取引先（既存の取引先マスタを使う） |
| 5 | 提出設定（誰がどの曜日に提出するか） | 実績 → 提出設定 |

注意点:

- **キャリアごとに「使う実績項目」を選びます。** 扱わない項目（docomo のクレカなど）は
  入力画面に出ません。
- **現場は同名でもキャリアが違えば別物**です（「現場A / docomo」と「現場A / KDDI」）。
- **クライアントはスタッフが追加できません**（取引先マスタは admin 以上）。
  入力時に一覧に無いクライアントが出た場合は、管理者が取引先マスタに追加します。
- **提出設定が未設定のメンバーは提出対象になりません。** 未設定の人がいる間は
  提出状況の画面に件数が出続けるので、全員分を決めてください。
- 実績の初期データ（キャリア・現場）は構築 SQL に含まれていません。
  会社によって中身が違うため、この画面から登録します。

---

## 10. 動作確認

**`docs/acceptance.md` の手順に沿って確認してください。**
完成条件 14 項目のうち、自動で確認できるものは自動化されています。

```bash
npm run verify                 # 型・Lint・単体テスト・ハードコード検査
npm run verify:db              # migration + RLS + 不変性
npm run verify:second-company  # 2 社立ち上げ + 完成条件の検証
```

実機でしか確認できないのは次の 5 つです。手順は `docs/acceptance.md` にあります。

| # | 確認項目 | 手順 |
|---|---|---|
| 3 | 招待したメンバーが Google ログインできる（招待していない人はできない） | 手動 A |
| 4 | 領収書をアップロードできる（低解像度・グレースケールが拒否される） | 手動 B |
| 5 | AI が領収書の内容を抽出する（未設定でも手入力で動く） | 手動 C |
| 12 | Drive 連携を ON/OFF できる | 手動 D |
| 13 | Sheets 連携を ON/OFF できる | 手動 E |

LINE 経由のログインを使う場合は、`docs/line-verification.md` を実機で行ってください。

---

## 11. 引き渡し

以下を顧客に伝えてください。

- リポジトリの `VERSION`（どの世代から始まったか）
- `LICENSE` の内容（特に第 5 条: 保守は範囲外、改変すると保守対象外）
- `docs/operations.md`（障害時の対処と設定変更の手順）
- Dependabot が有効であること（脆弱性の PR が自動で作られる）
- Supabase の自動バックアップを有効にすること

開発元は引き渡し後、この顧客の環境に対する権限を持ちません。
重大なセキュリティ修正を通知できるよう、**引き渡した顧客と世代の記録は
開発元の管理下に残してください**（このリポジトリには含めないこと）。
