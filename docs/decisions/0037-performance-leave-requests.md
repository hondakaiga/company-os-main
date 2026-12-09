# 0037. 希望休の申請（Vertex の ADR 0035 を元本に移した）

- 状態: 採用
- 日付: 2026-12-04
- 関連: migration 050（Vertex の 049）、ADR 0038（シフト表とスプレッドシートの連携）、ADR 0035（シフト表の取り込み）
  - `src/modules/performance/domain/leave.ts`・`leave-repository.ts`・`leave-actions.ts`
  - `src/app/(app)/performance/leave/`（一覧・承認・却下）、`src/app/(app)/performance/leave/new/`（申請）
  - `supabase/test-harness/040_assert_leave_requests.sql`、`tests/unit/leave.test.ts`

## 背景

希望休の申請は 2026-11-16 に Vertex のリポジトリだけに入れた（「元本はいじらなくていいです」）。
2026-12-04、シフト表とスプレッドシートの連携（承認した希望休をシフト表に書き込む）を元本と Vertex の両方に入れることになり、
その前提として希望休の申請も元本に入れる（利用者の回答「希望休ごと元本にも入れる」）。

## 決定

内容は Vertex の ADR 0035 と同じ。

1. 会社設定で切り替える（`performance_leave_request_enabled` 既定 false、`performance_leave_request_deadline_day` 既定なし）。会社名はコードに書かない
2. 表 `performance_leave_requests`（1 行 = 1 人の 1 日）。書き込みは関数だけ（`app.submit_leave_request`・`app.decide_leave_request`）。
   見えるのは本人と「希望休に対応する」の人
3. 承認すると、その日を本人の提出対象から外す（`performance_submission_exceptions` に「希望休（承認）」の対象外）
4. 自分の希望休は自分で承認・却下できない（オーナーを除く）
5. できること `performance.leave`「希望休に対応する（承認・却下）」を足した（元本は 30 項目）。役職の無い人の既定は管理者以上
6. 画面: 実績 →「自分の実績」に「希望休を申請する」。実績の「カレンダー」の隣に「希望休」（未対応・対応済み）

## Vertex との違い

- migration の番号（元本 050 / Vertex 049）と、`app.capabilities_all()` の中身（元本には店舗の目標 `performance.target` が無い）。
  Vertex の 049 をそのまま流すと、シフトの取り込み（`performance.shift`）が一覧から落ちるので流さない

## 追記（2026-12-09）未対応の希望休を、どの画面でも見えるようにする

- 利用者の指示: 「申請が来た際にパッとわかる赤点などをつけて下さい」「どの画面にいてもわかるようにして下さい」
- 上のメニューの「実績」と、2 段目の「希望休」に、未対応の件数を赤い点で出す（スマホは下のタブの右上）。色だけで伝えないよう、件数の数字と読み上げ用の文字も付ける。
- 出すのは「希望休に対応する」（`performance.leave`）人だけ。RLS は本人の申請も見せるため、権限の無い人には数えない。
- 共通レイアウトで数えるので、どの画面でも出る。件数が取れなくても画面は止めない（点が出ないだけ）。
- メール・LINE での通知はしない（見ていない間に気づく仕組みではない）。必要になったら別に足す。
