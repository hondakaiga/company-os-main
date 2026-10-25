-- =============================================================================
-- 037. 給与明細・支払明細書に番号を付けない（ADR 0021 追記）
--
-- 【利用者の指示 2026-10-25】
--   「なぜ番号をつけるのですか？不要なものは消去してください。人ごとで管理するので管理も楽です」
--   給与の支払明細書・仕入明細書の記載事項に番号は無い（所得税法 231 条・同施行規則 100 条、消費税法 30 条 9 項）。
--   明細は「誰の・何月の・どの種類か」で見分けられる（1 人 1 月 1 枚。賞与は別に 1 枚）。
--
-- 【変えること】
--   - 送信済み・承認済みでも番号を持たなくてよい（034 の payslips_number_when_issued を外す）
--   - アプリは送るときに番号を付けなくなる（assign_payslip_number を呼ばない）
--   - すでに付いた番号は消さない（送った PDF に載っていることがあるため。表示はしない）
--   - assign_payslip_number は残す（新しいアプリへ切り替わるまでの間、古いアプリが呼んでも動くように）
--
-- 【送ったものを消さない決まりは変えない】
--   送信済みは変更できず、破棄しても「破棄」として残る（電子帳簿保存法の考え方。025）。
--   作りかけ（一度も送っていない）を破棄したものは、画面では「削除」と呼び、一覧に出さない（034 と同じ）。
--   その見分けは、番号の有無ではなく「送ったことがあるか（sent_at）」で行う。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter table public.payslips drop constraint if exists payslips_number_when_issued;
alter table public.payslips drop constraint if exists payslips_number_pair;
alter table public.payslips
  add constraint payslips_number_pair check ((slip_number is null) = (sequence_number is null));

comment on column public.payslips.slip_number is
  '明細番号（034〜036 の間に送った明細だけが持つ）。037 から付けない。明細は人・月・種類で見分ける。';
