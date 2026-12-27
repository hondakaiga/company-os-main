# 0044. 社内規定（PDF の保管と閲覧）

- 状態: 採用
- 日付: 2026-12-27
- 関連: `supabase/migrations/011_storage.sql`（領収書のバケット）。導入先A社の 057・ADR 0043 と同じ機能
  - `supabase/migrations/054_company_policies.sql`
  - `supabase/test-harness/043_assert_company_policies.sql`
  - `src/modules/policies/`（入力の確かめ・保存場所・DB・PDF の置き場・Server Actions）
  - `src/app/(app)/settings/policies/`（一覧・登録・変更）、`src/app/api/policies/[id]/file/route.ts`（PDF を開く）
  - `tests/unit/company-policies.test.ts`

## 背景（利用者の指示 2026-12-27）

> 設定などの欄に社内規定や社宅規定を PDF で保管し社員等がいつでも閲覧できるようにしたいです

確かめたこと:
- **元本と導入先A社の両方**に入れる
- 登録・差し替え・削除は **オーナーだけ**
- **規定ごとに見られる人を選ぶ**（全員か、選んだ人だけ）
- 差し替えても **古い版は残さない・通知もしない**

## 決定

1. 上のメニュー「設定」の中に **「社内規定」**（`/settings/policies`）。全員が開け、自分が見られる規定だけが出る。
   社員にとっては「設定」の中が「LINE 連携」と「社内規定」になる
2. 表 `company_policies`（名前・説明・見られる人の区分・PDF の場所と大きさ）と `company_policy_viewers`（選んだ人）。
   見られるかは `app.can_view_company_policy`（全員向け・オーナー・選ばれた人）で、RLS もこれを使う。
   書き込みは関数だけ（`save_company_policy`・`delete_company_policy`。オーナーかを DB が確かめ、監査ログに残す）
3. PDF は **新しい非公開バケット `company-policies`** に置く（PDF だけ・25MB まで）。
   領収書の `documents` バケットは会社の全員が読めるポリシーなので、規定ごとに絞れない。
   新しいバケットには会社の人向けのポリシーを作らず、**見る・置く・消すはサーバー（管理用のクライアント）だけ**が行う
   - 開くとき: 利用者のクライアントで規定を読み（RLS で見られるときだけ行が返る）、5 分だけ有効な URL に転送する
   - 置くとき: Vercel の関数は 4.5MB を超える送信を受け取れないので、オーナーだと確かめてから 1 回だけ使える署名付き URL を出し、
     ブラウザから直接置く。置いたあとサーバーが中身（先頭が `%PDF-`）と大きさを確かめてから DB に登録する。合わなければ消す
4. 差し替えたら前の PDF はバケットから消す（古い版は残さない）。規定を消したときは一覧から消し（`deleted_at`）、PDF は残す（監査のため）
5. 会社設定のオン・オフは設けない。規定が 1 件も無い会社では「まだありません」と出るだけ

## 本番に入れるとき

- migration はバケットも作る。Supabase のプランなどで SQL からバケットを作れなかったときは警告が出るので、
  管理画面の Storage で `company-policies` を **非公開・PDF だけ・25MB** で作る（ポリシーは作らない）

## 見送ったこと

- 古い版の保管・変更の通知（利用者の回答で不要）
- 役職ごとに見られる人を選ぶ（まずは人で選ぶ。必要になったら足す）
- 「読みました」の記録
