# 0030. 有料オプションの鍵と、会社ごとに自由に作る役職

- 状態: 採用（役職を鍵で出し分ける部分は ADR 0032 で置き換え。2026-11-09 から役職は鍵の無い標準の機能。鍵の仕組みは残す）
- 日付: 2026-11-02
- 関連: migration 043、ADR 0025（取り下げた「契約機能」）
  - `src/lib/license/`（鍵の確認）、`scripts/license/`（鍵の発行・署名用の鍵の作成）
  - `src/modules/auth/domain/roles.ts`（Capability・既定の対応表・`can`）、`src/modules/auth/context.ts`（AuthContext.access）
  - `src/modules/roles/`（役職の読み書き）、`src/app/(app)/settings/roles/`（役職の画面）

## 背景（利用者の指示 2026-11-02）

> Vertexに導入した方にだけ追加したい機能がありますが可能ですか？
> 2社目以降は不要なのでこのようなお願いをしています。権限をVertex専用にしたいためです。追加料金なのでこれをしたいです
> 例えば権限の付与を3段階にして、別の会社では役職の名前も違う5段階にしたら元本が無茶苦茶になる気がしているのですが
> 鍵だけ設定して中身を会社単位で自由に変更することできますか？

確認した内容（同日）:
- 有料の機能は「鍵」で出し分ける（会社設定のスイッチにはしない。オーナーが自分で入れられないように）
- 最初に鍵の後ろに置く機能は「役職を自由に作る」
- 役職の中身を直すのは、提供する側とオーナーの両方

## 決定

### 1. 鍵（有料オプション）

- 鍵は `RKY1.<内容>.<署名>`（内容は JSON を base64url。署名は Ed25519）
  - 内容: `{ "v": 1, "org": "<organizations.id>", "features": ["custom_roles"], "issued": "2026-11-02", "note": "..." }`
  - **会社の番号（organizations.id）に結び付ける**。別の会社の DB に写しても、番号が違うので通らない
- 署名用の秘密の鍵は、提供する側の Mac の元本のフォルダの `.license/license-signing-key.pem` にだけ置く（`.gitignore` 済み。GitHub・Vercel・Supabase に入れない。Vertex のリポジトリにも置かない）
  - 作るのは `npm run license:keygen`（1 回だけ。既にあれば作らない）。公開用の鍵を表示するので `src/lib/license/public-key.ts` に入れる
  - 発行は `npm run license:issue -- --org <organizations.id> --feature custom_roles [--note ...]`。鍵と、DB に入れる SQL を表示する
  - 秘密の鍵を失くしたら、新しい組で作り直して、全社の鍵を発行し直す。古い鍵はアプリでは公開用の鍵を替えた時点で通らなくなるが、DB の判定は署名を見ないため、**古い行には必ず `revoked_at` を入れる**
- アプリには**公開用の鍵だけ**を入れる（全社共通。会社ごとの値ではない）
- 鍵は DB の `organization_licenses` に入れる
  - 読むのは会社のメンバー（画面の出し分けに使う）。**authenticated には insert / update の権限を与えない**（画面・API から誰も書けない）
  - 入れるのは提供する側（SQL Editor に貼り、Run は利用者。鍵は秘密の情報ではない）。止めるときは `revoked_at` を入れる
- 機能が有効なのは「鍵が DB にあり、取り消されておらず、**アプリで署名と会社の番号を確かめて通ったとき**」
  - DB の判定（`app.has_feature`）は署名を確かめない（Postgres で Ed25519 を確かめる手段が標準に無い）。
    `organization_licenses` に書けるのは DB の管理者だけで、DB の管理者は元々何でもできるため、ここは防ぐ対象にしない
  - 防ぐのは「アプリの画面・API から有料機能を勝手に使うこと」まで。導入先が自分の Supabase に直接入って書き換えることは防げない（データベースの持ち主だから）
- ADR 0025（契約機能を organization_settings に持つ案）は、オーナーが API から自分で書き換えられたため取り下げた。鍵はその穴をふさぐ

- 鍵の行は鍵の中身と一致させる（insert / update のトリガ `app.check_license_row`）。鍵の会社の番号が行の会社と違う、機能の欄が鍵の中身と違う、形が崩れている … どれも入らない。
  DB の判定（行の features）とアプリの判定（鍵の中身）が食い違わないようにするため。別の会社の鍵の貼り間違いもここで止まる

### 2. できること（Capability）

コードに一覧を 1 つだけ持つ。役職は、この一覧から選ぶ。

| Capability | 画面の名前 | 既定（役職の無い人） |
|---|---|---|
| `expense.create` | 経費を申請する | member 以上 |
| `expense.view_all` | 経費・精算の全員分を見る | viewer・admin・owner |
| `expense.approve` | 経費を承認・差し戻す | admin 以上 |
| `settlement.execute` | 精算する | admin 以上 |
| `invoice.create` | 請求書を作る | member 以上 |
| `invoice.view_all` | 未入金の一覧を見る | viewer・admin・owner |
| `invoice.send` | 請求書を承認・送信する、入金を記録する | admin 以上 |
| `received_invoice.create` | 受け取った請求書を登録する | member 以上 |
| `received_invoice.manage` | 受け取った請求書を確認・支払済にする | admin 以上 |
| `performance.create` | 実績を登録する | member 以上 |
| `performance.view_all` | 実績の全員分・提出状況を見る | viewer・admin・owner |
| `performance.manage` | 実績の代理入力・過去の修正・提出設定 | admin 以上 |
| `payslip.manage` | 給与明細を作る・送る（全員分を見る） | admin 以上 |
| `master.manage` | マスタ（取引先・経費の分類・振込先・実績のマスタ）を直す | admin 以上 |
| `line.manage` | LINE 連携の状況を見る・解除する | admin 以上 |
| `audit.view` | 監査ログを見る | admin 以上 |
| `organization.manage` | 会社設定・メンバー・役職（**オーナーだけ。役職には付けられない**） | owner |

- 「全員分を見る」は、これまでの `canViewAll`（viewer・admin・owner）を経費・請求書・実績に分けた。役職の無い人の結果は変わらない
- 給与は今までどおり `can_view_all` を使わない（本人と `payslip.manage` だけ）

### 3. 役職

- `organization_roles`: 会社ごとの役職（名前・できること `capabilities text[]`・並び順・有効）。削除はせず、使わなくなったら無効にする
- `organization_members.custom_role_id`: その人の役職（空なら今までどおりロールで決まる）
- **オーナーは固定**（何でもできる。役職を付けられない）。会社設定・メンバー・役職を直せるのはオーナーだけなので、役職をどう作っても「誰も設定を直せない」状態にならない
- 役職を付けた人のロールは `member` にする。**鍵が外れたら役職は使われず、ロール（member）で動く**（権限が広がる方向に倒れない）
- 操作に要る「見る」「作る」は操作から引き継ぐ（`app.role_grants` / `roleGrants`）: 承認・精算 → 経費の全員分、代理入力 → 実績の全員分、送信 → 未入金、承認 → 経費の申請、代理入力 → 実績の登録、送信 → 請求書の作成
- 請求書・取引先・受け取った請求書・メンバーの一覧は、これまでどおり会社のメンバー全員が読める（`is_member`）。役職で狭めるのは操作と、経費・実績の全員分
- メンバー・役職の所属の会社と番号は書き換えさせない（トリガ `app.guard_identity_columns`。update の WITH CHECK も USING と同じ条件にした）。
  ある会社のオーナーが、自分の所属する別の会社へ人や役職を移せないようにするため（独立したレビューで見つかった）
- 承認者・管理者宛の LINE は、その操作ができる人へ（経費の申請 → expense.approve、請求書の送信 → invoice.send、実績の提出状況 → performance.manage。閲覧のみには送らない）
- 今ある守りは役職と関係なく残す（自分の立て替えた経費の自己承認の禁止、給与は本人と担当者だけ、送信した請求書は直せない、など。これらは関数の中の判定で、役職では外せない）
- 役職を直せるのは、鍵のある会社のオーナー（会社設定 →「役職」）と、提供する側（同じ画面、または SQL）。直したことは監査ログ（`role.created`・`role.updated`・`member.role_assigned`）

### 4. 判定（DB とアプリで同じ規則）

- DB: `app.has_capability(org, cap)`
  - owner → 常に true
  - 役職があり、鍵（`app.has_feature(org, 'custom_roles')`）がある → 役職の `capabilities` に含まれるか
  - それ以外 → `app.capability_default(role, cap)`（上の表の既定。これまでの `has_role` / `can_view_all` と同じ結果）
- 043 で、ポリシー 75 本（＋ストレージの追加ポリシー）と関数 27 本の `has_role` / `can_view_all` / `role_rank` の判定を `has_capability` に置き換える
  - 置き換えは、すべての migration を流した状態の定義（`pg_policies`・`pg_get_functiondef`）から機械的に作り、対応表（どの判定がどの Capability か）を 043 のコメントに残す
  - `has_role` / `can_view_all` 自体は残す（ほかの関数・古い環境からの呼び出しのため）
- アプリ: `AuthContext.access`（ロール・役職の Capability・鍵の有無）を `can(access, cap)` で判定する。`canViewAll` は `can(access, 'expense.view_all')` などに置き換える
- **鍵の無い会社では、どの判定もこれまでと同じ結果になる**。既存の権限テスト（test-harness）と単体テストを書き換えずに通すことを、その証拠にする

## 既存の会社

- 鍵の無い会社（デモ・2 社目以降）は何も変わらない
- Vertex は、043 を流したあと鍵を入れると、会社設定に「役職」が出る

## 採らなかった案

- 会社名でコードを分ける（`if (company === 'Vertex')`）: 禁止（CLAUDE.md 2-1）。会社が増えるたびに全画面・全ポリシーに分岐が増える
- Vertex のリポジトリだけを直す: 元本との差が広がり、元本で直して Vertex に反映する流れが使えなくなる
- 会社設定のスイッチ: オーナーが自分でオンにできる（料金の線が引けない）
- 役職を「基本のロール ＋ 一部を外す」にする: DB の RLS は基本のロールのまま広いので、外したはずの操作が API からはできてしまう
