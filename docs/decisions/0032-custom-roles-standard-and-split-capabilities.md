# 0032. 役職を鍵の無い標準の機能にし、できることを 28 項目に分ける

- 状態: 採用
- 日付: 2026-11-09
- 関連: migration 046・047、ADR 0030（鍵と役職。役職を鍵で出し分ける部分はこの ADR で置き換え）、ADR 0031（標準のロール）
  - `src/modules/auth/domain/roles.ts`（`CAPABILITIES`・`CAPABILITY_GROUPS`・`IMPLIED_BY`・`normalizeCapabilities`）
  - `src/app/(app)/settings/roles/page.tsx`（役職の画面。「一緒に付くもの」）
  - `supabase/test-harness/034_assert_custom_roles.sql`・`037_assert_split_capabilities.sql`
  - `tests/unit/custom-roles.test.ts`（DB の 047 とアプリの一覧・既定・引き継ぎの一致）

## 背景（利用者の指示 2026-11-09）

> 基本的に全顧客それぞれの役職オプションを構築する必要があると見ています。
> 役職は鍵にはしません。基本に組み込み各自編集にします
> なので操作を細かく分ける必要があると思います

28 項目の案を示し、「それで良いです、進めてください」。

## 決定

### 1. 役職は鍵の無い標準の機能（046）

- どの会社でも、オーナーが 設定 →「役職」で役職を作り、メンバーに付けられる
- `app.has_capability`: 役職を付けた人は、鍵の有無にかかわらず役職で決める（止めた役職は何もできない）
- `organization_roles` の作る・直すは、オーナーだけ（鍵の条件を外した）
- 鍵の仕組み（`organization_licenses`・`app.has_feature`・`npm run license:issue`）は残す。今は鍵で出し分ける機能は無いが、
  これから有料の機能を作るときに使う。入っている鍵の行もそのまま（害は無い）
- 構築ツールの「役職を自由に作る（有料オプション）」の質問と、鍵を入れる手順は外した

### 2. できることを 17 → 28 に分ける（047）

各社が自分で役職を作るため、性格の違う操作を別々に付けられるようにする。

| 今までの項目 | 分けた後 |
|---|---|
| 経費の承認 `expense.approve` | 承認 `expense.approve` ／ 代理入力 `expense.proxy`（ほかの人の経費・交通費） |
| 請求書の送信 `invoice.send` | 承認と送信 `invoice.send` ／ 入金の記録 `invoice.payment` ／ メール送信の記録 `email.view` |
| 実績の代理入力・提出設定 `performance.manage` | 代理入力 `performance.proxy`（過去の修正・削除を含む） ／ 提出設定と全員の出勤予定 `performance.submission` |
| 給与明細 `payslip.manage` | 明細を作る・送る `payslip.manage` ／ 全員分を見る `payslip.view_all` ／ 人ごとの給与設定 `payroll.profile` ／ 年末調整 `payroll.year_end` |
| マスタ `master.manage` | 取引先 `master.partners` ／ 経費の分類と部門 `master.expense` ／ 会社の振込先 `master.bank` ／ 実績のマスタ `master.performance` |
| （新しく） | 月次集計・CSV `report.export`（アプリの画面だけで使う。データの読み取りは「全員分を見る」の RLS のまま） |

- **役職の無い人の既定は分ける前と同じ**（分けた項目は元の項目と同じロール）。給与の 4 つはオーナーだけ（045）
- **一緒に付くもの**（`app.role_grants` とアプリの `IMPLIED_BY`）: 操作に要る「見る」「作る」は操作から引き継ぐ
  （見られない画面で承認する、が起きないように）。役職の画面に「一緒にできること」として出す
  - 経費の全員分 ← 承認・代理入力・精算 ／ 経費を申請する ← 承認・代理入力
  - 請求書の全員分 ← 送信・入金 ／ 請求書を作る・メールの記録 ← 送信
  - 実績の全員分・実績を登録する ← 代理入力・提出設定
  - 給与明細の全員分・人ごとの給与設定 ← 明細を作る・年末調整
- **今ある役職は、同じことができるように付け替える**（`app.split_legacy_capabilities`。監査ログ `role.capabilities_migrated`）。
  全員分を見られた役職には月次集計・CSV も付ける（分ける前は見られれば出せたため）。誰の権限も変わらない。何度流しても同じ結果
- ポリシー 41 本・関数 11 本の判定を、分けた項目に置き換えた（すべての migration を流した状態の定義から機械的に作った。043 と同じやり方）。
  ストレージの追加ポリシーは、源泉徴収票の PDF のため年末調整の担当も置けるようにした
- アプリは古い名前（`performance.manage`・`master.manage`）を読んだら分けた後の項目に付け替える（047 を流す前の DB でも動く）

## 影響

- 「承認だけ」「閲覧だけ」「マスタの一部だけ」などの役職を、どの会社でもオーナーが作れる
- 説明書: 管理者用ガイド 2-3（役職を作る）・0 章、導入前のご準備・ご記入シートから「有料オプション」を外した
- 構築手順書 13-7（鍵を入れる）は、これからの有料機能のための手順として残す
