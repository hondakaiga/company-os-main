-- =============================================================================
-- 027: 給与明細は、送られてから本人に見せる
--
-- 【何が問題だったか】
--   025 の payslips_select は「admin 以上、または本人」で、状態を見ていなかった。
--   そのため管理者が作りかけている明細（下書き・送信待ち）や、送る前に破棄した明細が、
--   本人の「給与明細」の一覧に出ていた。金額が確定する前の数字を本人が見てしまう。
--
-- 【どう直すか】
--   本人に見せるのは、一度でも送ったもの（sent_at が入っているもの）だけにする。
--     - 送信済み                     … 見える
--     - 送ったあとで破棄したもの     … 見える（本人の手元に PDF が届いているので、
--                                      「破棄された」ことが分かる方が混乱しない）
--     - 下書き・送信待ち・送る前の破棄 … 見えない
--   admin 以上は従来どおりすべて見える。
--   明細の行（payslip_items）も同じ条件にする。親が見えないのに行だけ見える状態を作らない。
--
-- 【何度流しても同じ結果になる】
--   Supabase の SQL Editor は複数の文を 1 つのトランザクションにまとめないため、
--   drop policy if exists → create policy の形にしている（docs/handover.md 2-3）。
-- =============================================================================

drop policy if exists payslips_select on public.payslips;
create policy payslips_select on public.payslips
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or (
      member_id = (select app.current_member_id(organization_id))
      and sent_at is not null
    )
  );

drop policy if exists payslip_items_select on public.payslip_items;
create policy payslip_items_select on public.payslip_items
  for select to authenticated
  using (
    exists (
      select 1 from public.payslips p
       where p.id = payslip_items.payslip_id
         and (
           (select app.has_role(p.organization_id, 'admin'))
           or (
             p.member_id = (select app.current_member_id(p.organization_id))
             and p.sent_at is not null
           )
         )
    )
  );

comment on policy payslips_select on public.payslips is
  'admin 以上はすべて。本人は一度でも送られた明細（sent_at あり）だけ。作りかけの明細を本人に見せない（027）。';
