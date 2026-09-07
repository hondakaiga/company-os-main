-- =============================================================================
-- 012_expense_approval.sql
--   経費の承認・差戻し・却下を、原子的に行う関数
--
-- 【なぜアプリ側で 2 回 UPDATE しないのか】
--   承認は「ステータスの更新」と「承認履歴の記録」の 2 つを伴う。
--   アプリ側で順に実行すると、片方だけ成功した状態が起こりうる。
--     ・ステータスだけ変わる → 誰が承認したか分からなくなる（監査不能）
--     ・履歴だけ残る         → 承認していないのに承認記録がある
--
--   1 つの関数にまとめれば、どちらも成功するか、どちらも起きないかになる。
--
-- 【同時実行への対応】
--   2 人の管理者が同時に承認ボタンを押しても、
--   select ... for update で行ロックを取り、後から来たほうは
--   「すでに処理済み」として弾かれる。
--   画面のボタン無効化だけでは不十分（要件 19-2 と同じ考え方）。
-- =============================================================================

create or replace function app.decide_expense(
  target_expense_id uuid,
  decision app.approval_action,
  decision_comment text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e                public.expenses%rowtype;
  approver_id      uuid;
  approver_role    app.member_role;
  allow_self       boolean;
  next_status      app.expense_status;
  updated          integer;
begin
  -- ── 1. 対象を行ロック付きで取得する ──────────────────────
  select * into e
    from public.expenses
   where id = target_expense_id
     and deleted_at is null
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- ── 2. 権限を確認する ────────────────────────────────────
  select m.id, m.role into approver_id, approver_role
    from public.organization_members m
   where m.organization_id = e.organization_id
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;

  if approver_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 承認・差戻し・却下は admin 以上に限定する（要件 4-3）
  if app.role_rank(approver_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- ── 3. 状態を確認する ────────────────────────────────────
  --   承認待ち以外は処理できない。
  --   すでに他の管理者が処理した場合もここで弾かれる。
  if e.status <> 'submitted' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'not_pending',
      'current_status', e.status
    );
  end if;

  -- ── 4. 自己承認を確認する ────────────────────────────────
  --   立替者本人による承認を止める。自分への支払いを自分で承認させないため。
  --
  --   【作成者では判定しない】
  --     経理が社員の代わりに入力して承認する運用は正当なので、
  --     created_by では止めない。止めるのは「自分に返金される経費」だけ。
  select coalesce((value #>> '{}')::boolean, false) into allow_self
    from public.organization_settings
   where organization_id = e.organization_id
     and key = 'allow_self_approval';

  if not coalesce(allow_self, false)
     and e.payer_member_id is not null
     and e.payer_member_id = approver_id then
    return jsonb_build_object('ok', false, 'reason', 'self_approval');
  end if;

  -- ── 5. 差戻しにはコメントを必須にする ────────────────────
  --   何を直せばよいか分からないと、申請者は再申請できない。
  if decision = 'returned'
     and (decision_comment is null or btrim(decision_comment) = '') then
    return jsonb_build_object('ok', false, 'reason', 'comment_required');
  end if;

  -- ── 6. ステータスを遷移させる ────────────────────────────
  next_status := case decision
    when 'approved' then 'approved'::app.expense_status
    when 'returned' then 'returned'::app.expense_status
    when 'rejected' then 'rejected'::app.expense_status
  end;

  update public.expenses
     set status      = next_status,
         approved_by = case when decision = 'approved' then approver_id else null end,
         approved_at = case when decision = 'approved' then now() else null end,
         updated_by  = auth.uid(),
         updated_at  = now()
   where id = target_expense_id
     -- 再確認。ここまでの間に他のトランザクションが変更していないこと。
     and status = 'submitted';

  get diagnostics updated = row_count;

  if updated <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;

  -- ── 7. 承認履歴を残す ────────────────────────────────────
  insert into public.approvals
    (organization_id, target_type, target_id, step_no, approver_id, action, comment)
  values
    (e.organization_id, 'expense', target_expense_id, 1, approver_id, decision,
     nullif(btrim(coalesce(decision_comment, '')), ''));

  return jsonb_build_object(
    'ok', true,
    'expense_id', target_expense_id,
    'status', next_status,
    'approver_id', approver_id,
    'amount', e.amount,
    'payer_member_id', e.payer_member_id
  );
end;
$$;

comment on function app.decide_expense is
  '経費の承認・差戻し・却下。ステータス更新と履歴記録を原子的に行う。'
  ' 権限・自己承認・同時実行をすべてこの中で判定する。';

-- 【authenticated に実行権限を与える理由】
--   この関数は SECURITY DEFINER なので、authenticated が直接持っていない
--   approvals への INSERT 権限を、関数の中でだけ行使できる。
--
--   service_role 経由で呼ぶ案は成立しない。service_role で接続すると
--   auth.uid() が null になり、「誰が承認したか」を関数内で確定できないため。
--   承認者を引数で受け取る形にすると、呼び出し側が他人になりすませてしまう。
--
--   直接呼ばれても安全である。この関数は必ず
--   「権限確認 → 状態確認 → 自己承認確認 → ステータス更新 → 履歴記録」
--   をまとめて行うため、履歴を伴わない承認経路は存在しない。
revoke execute on function app.decide_expense(uuid, app.approval_action, text)
  from public, anon;
grant execute on function app.decide_expense(uuid, app.approval_action, text)
  to authenticated;

-- -----------------------------------------------------------------------------
-- public スキーマの薄いラッパー
--
-- 【なぜ必要か】
--   Supabase の REST/RPC が呼べるのは、API に公開されたスキーマの関数だけ。
--   既定では public のみが公開されている。
--
--   app スキーマを API に公開する案もあるが、それは Supabase 側の設定変更に
--   なるため、「新規顧客の構築手順にコード修正も設定の特殊化も含めない」
--   という方針（要件 15）に反する。
--   ラッパーを 1 つ置くほうが、顧客の環境構築が単純になる。
-- -----------------------------------------------------------------------------

create or replace function public.decide_expense(
  target_expense_id uuid,
  decision app.approval_action,
  decision_comment text default null
)
returns jsonb
language sql
volatile
as $$
  select app.decide_expense(target_expense_id, decision, decision_comment);
$$;

comment on function public.decide_expense is
  'app.decide_expense() の公開ラッパー。Supabase の RPC から呼ぶために存在する。';

revoke execute on function public.decide_expense(uuid, app.approval_action, text)
  from public, anon;
grant execute on function public.decide_expense(uuid, app.approval_action, text)
  to authenticated;
