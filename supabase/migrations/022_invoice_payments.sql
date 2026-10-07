-- =============================================================================
-- 022. 発行請求書の入金を記録し、未入金を見えるようにする
--
-- 【今まで何が無かったか】
--   請求書は「送信済み」になったら、そこで終わりだった。
--   入金があったかどうかを置く場所がどこにも無く、
--   「いくら請求して、いくら回収できていないか」が分からない。
--   通帳と請求書の突き合わせは人の記憶と目視に頼ることになる。
--
-- 【なぜ invoices に paid_at を足さないか】
--   ① 送信済みの請求書は app.guard_invoice_update() が守っており、
--      status を含む主要な列を一切変更できない。
--      入金を status の遷移で表すと、この守りを緩めることになる。
--   ② 入金は 1 回とは限らない。手数料を引かれた分だけ後から振り込まれる、
--      月末にまとめて複数件ぶん入る、といったことが実際に起きる。
--      1 行に 1 つの日付しか置けないと、そこで破綻する。
--   ③ 入金の記録はお金の出入りの記録そのものなので、
--      settlements や audit_logs と同じく「足すだけ」にしておきたい。
--
--   そこで、請求書とは別の表に 1 件ずつ足していく形にする。
--
-- 【間違えたときは消さずに「取り消し」にする】
--   入力ミスは必ず起きる。しかし行を物理的に消すと、
--   「いつ誰がいくらと記録し、いつ取り消したか」が追えなくなる。
--   取り消しは voided_at を立てるだけにして、行は残す。
--   集計は取り消し済みを除く。金額や日付そのものは後から変えられない。
--
-- 【割り算も端数処理もしない】
--   入金額は円の整数。請求額との差額（未入金額）は引き算だけで出る。
-- =============================================================================

-- =============================================================================
-- 【何度流しても同じ結果になるように書く】
--   Supabase の SQL エディタは複数の文をまとめて 1 つの取引にしない。
--   途中で止まると「前半だけ入った」状態が残り、同じものをもう一度流すと
--   「すでにある」で止まって先へ進めなくなる。
--   そこで、作る前に有無を確かめる書き方にそろえてある。
-- =============================================================================

-- 入金が別の会社の請求書に付かないようにするための複合外部キーの受け皿。
-- （id だけの外部キーだと、組織をまたいだ行を作られても DB が気づけない）
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invoices_org_id_key'
       and conrelid = 'public.invoices'::regclass
  ) then
    alter table public.invoices
      add constraint invoices_org_id_key unique (organization_id, id);
  end if;
end;
$$;


create table if not exists public.invoice_payments (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  invoice_id      uuid not null references public.invoices (id) on delete restrict,

  -- 通帳に入った日。請求日や記録した日ではない
  paid_on         date not null,
  -- 円の整数。1 円以上。過入金・返金はこの表では扱わない
  amount          bigint not null,
  -- 「振込」「現金」など。会社ごとに呼び方が違うので自由入力にする
  method          text,
  -- 「振込手数料 440 円が引かれている」など、差額の理由を残す場所
  note            text,

  -- 取り消し（行は消さない）
  voided_at       timestamptz,
  voided_by       uuid references public.organization_members (id),
  void_reason     text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint invoice_payments_amount_positive check (amount > 0),
  constraint invoice_payments_void_has_reason check (
    voided_at is null or void_reason is not null
  ),
  -- 組織をまたいだ請求書には入金を付けられない
  constraint invoice_payments_same_organization
    foreign key (organization_id, invoice_id)
    references public.invoices (organization_id, id)
);

comment on table public.invoice_payments is
  '発行請求書への入金。1 件の請求書に複数回入る（分割入金・手数料差引）ため 1 行 1 入金で足していく。訂正は行を消さず voided_at を立てる。';

comment on column public.invoice_payments.paid_on is
  '通帳に入った日。請求日でも記録した日でもない。未入金の判定はこの日付ではなく請求書の支払期日で行う。';

comment on column public.invoice_payments.voided_at is
  '取り消した日時。立っている行は集計から外すが、行は残して誰がいつ記録し取り消したかを追えるようにする。';

-- 未入金の画面は「請求書ごとの入金合計」を引く
create index if not exists invoice_payments_invoice_idx
  on public.invoice_payments (invoice_id)
  where voided_at is null;

-- 「今月いくら入ったか」を期間で引く
create index if not exists invoice_payments_org_paid_on_idx
  on public.invoice_payments (organization_id, paid_on)
  where voided_at is null;

drop trigger if exists invoice_payments_set_updated_at on public.invoice_payments;
create trigger invoice_payments_set_updated_at
  before update on public.invoice_payments
  for each row execute function app.set_updated_at();


-- =============================================================================
-- 記録した内容は後から書き換えられない
--
--   変えてよいのは「取り消す」ことだけ。金額・日付・請求書を後から直せると、
--   通帳と突き合わせた記録という性質が失われる。
--   直したいときは取り消して、正しい内容でもう 1 件記録する。
-- =============================================================================

create or replace function app.guard_invoice_payment_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.invoice_id      is distinct from old.invoice_id
  or new.organization_id is distinct from old.organization_id
  or new.paid_on         is distinct from old.paid_on
  or new.amount          is distinct from old.amount
  or new.method          is distinct from old.method
  or new.note            is distinct from old.note
  or new.created_at      is distinct from old.created_at
  or new.created_by      is distinct from old.created_by then
    raise exception 'invoice payment % cannot be edited; void it and record a new one instead', old.id
      using errcode = 'restrict_violation';
  end if;

  -- 取り消しは一方通行。戻せると「取り消した記録」が意味を持たなくなる
  if old.voided_at is not null and new.voided_at is null then
    raise exception 'invoice payment % has been voided and cannot be restored', old.id
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists invoice_payments_guard_update on public.invoice_payments;
create trigger invoice_payments_guard_update
  before update on public.invoice_payments
  for each row execute function app.guard_invoice_payment_update();


-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.invoice_payments enable row level security;
alter table public.invoice_payments force row level security;

revoke all on public.invoice_payments from anon, authenticated;
-- 【重要】DELETE は誰にも与えない
grant select, insert, update on public.invoice_payments to authenticated;

-- 閲覧は全メンバー。請求書そのものが全メンバーに見えるため、そろえる
drop policy if exists invoice_payments_select on public.invoice_payments;
create policy invoice_payments_select on public.invoice_payments
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 記録と取り消しは admin 以上（受領請求書の「支払済み」と同じ水準）
drop policy if exists invoice_payments_insert on public.invoice_payments;
create policy invoice_payments_insert on public.invoice_payments
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

drop policy if exists invoice_payments_update on public.invoice_payments;
create policy invoice_payments_update on public.invoice_payments
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 請求書ごとの未入金額
--
-- 【送信済みだけを対象にする】
--   下書き・承認待ち・予約済みはまだ相手に届いていない。
--   届いていないものを「未入金」と呼ぶと、回収すべき金額が水増しされる。
--   破棄した請求書も status が 'discarded' になるのでここには出ない。
--
-- 【期日が近いかどうかは返さない】
--   「何日前から注意する」は見せ方の決めごとで、会社や担当者で変わる。
--   DB には事実（支払期日・入金額）だけを置き、画面側で判断する。
--   そうしないと、同じ閾値が SQL と画面の 2 か所に書かれて必ずずれる。
-- =============================================================================

-- 列を足したときに create or replace では置き換えられないため、
-- 依存している合計のビューから順に落として作り直す
drop view if exists public.v_invoice_receivable_dashboard;
drop view if exists public.v_invoice_receivables;

create view public.v_invoice_receivables
with (security_invoker = true) as
select
  i.organization_id,
  i.id                                               as invoice_id,
  i.invoice_number,
  i.partner_id,
  -- 請求した時点の宛名。取引先マスタを直しても過去の請求書は変わらない
  coalesce(i.bill_to_snapshot ->> 'name', '')        as partner_name,
  i.subject,
  i.issue_date,
  i.due_date,
  i.sent_at,
  i.total,
  coalesce(p.paid_total, 0)::bigint                  as paid_total,
  (i.total - coalesce(p.paid_total, 0))::bigint      as outstanding,
  p.last_paid_on,
  coalesce(p.payment_count, 0)::bigint               as payment_count
from public.invoices i
left join lateral (
  select
    sum(ip.amount)::bigint as paid_total,
    max(ip.paid_on)        as last_paid_on,
    count(*)               as payment_count
  from public.invoice_payments ip
  where ip.invoice_id = i.id
    and ip.voided_at is null
) p on true
where i.status = 'sent';

comment on view public.v_invoice_receivables is
  '送信済み請求書ごとの請求額・入金済み額・未入金額。取り消した入金は含めない。期日が近いかどうかの判定は画面側で行う。';

grant select on public.v_invoice_receivables to authenticated;


-- =============================================================================
-- 会社全体の未入金（1 行）
--
-- 【なぜ合計をビューにするか】
--   ホーム画面のように「数字だけ欲しい」場所で、未入金の請求書を全件
--   読み出して足すと、年を越えたあたりから重くなる。足し算は DB に任せる。
--
-- 【期日超過だけは DB で判定する】
--   「期日を過ぎている」は閾値ではなく事実（支払期日 < 今日）なので、
--   見せ方の決めごとではない。JST の今日で比べる。
-- =============================================================================

create view public.v_invoice_receivable_dashboard
with (security_invoker = true) as
select
  r.organization_id,
  coalesce(sum(r.outstanding) filter (where r.outstanding > 0), 0)::bigint   as outstanding_total,
  count(*) filter (where r.outstanding > 0)                                  as outstanding_count,
  coalesce(sum(r.outstanding) filter (
    where r.outstanding > 0 and r.due_date < app.today_jst()
  ), 0)::bigint                                                              as overdue_total,
  count(*) filter (where r.outstanding > 0 and r.due_date < app.today_jst()) as overdue_count,
  coalesce(sum(r.total), 0)::bigint                                          as billed_total,
  coalesce(sum(r.paid_total), 0)::bigint                                     as paid_total,
  min(r.due_date) filter (where r.outstanding > 0)                           as oldest_due_date
from public.v_invoice_receivables r
group by r.organization_id;

comment on view public.v_invoice_receivable_dashboard is
  '会社全体の未入金の合計（送信済み請求書のみ）。期日超過は JST の今日で判定する。';

grant select on public.v_invoice_receivable_dashboard to authenticated;


-- =============================================================================
-- 入金を記録する（admin 以上）
--
-- 【請求額を超える入金は受け付けない】
--   桁を 1 つ多く打つ、同じ入金を 2 回記録する、といった取り違えは必ず起きる。
--   止めずに受け入れると未入金額がマイナスになり、合計が狂う。
--   残額を添えて断り、画面で「残りいくらか」が分かるようにする。
--
-- 【未来の日付は受け付けない】
--   通帳に入った日を記録するものなので、まだ来ていない日は入りえない。
--   入金予定を置きたくなったら、それは別の仕組みにする。
-- =============================================================================

create or replace function app.record_invoice_payment(
  target_invoice uuid,
  target_paid_on date,
  target_amount  bigint,
  target_method  text default null,
  target_note    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv         public.invoices%rowtype;
  actor_id    uuid;
  actor_role  app.member_role;
  paid_total  bigint;
  remaining   bigint;
  payment_id  uuid;
begin
  select * into inv from public.invoices where id = target_invoice;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_sent',
                              'current_status', inv.status::text);
  end if;

  if target_paid_on is null then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_required');
  end if;
  if target_paid_on > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_in_future');
  end if;

  if target_amount is null or target_amount <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive');
  end if;

  select coalesce(sum(amount), 0)::bigint into paid_total
    from public.invoice_payments
   where invoice_id = inv.id and voided_at is null;

  remaining := inv.total - paid_total;
  if target_amount > remaining then
    return jsonb_build_object('ok', false, 'reason', 'amount_exceeds_outstanding',
                              'remaining', remaining);
  end if;

  insert into public.invoice_payments
    (organization_id, invoice_id, paid_on, amount, method, note, created_by, updated_by)
  values
    (inv.organization_id, inv.id, target_paid_on, target_amount,
     nullif(btrim(coalesce(target_method, '')), ''),
     nullif(btrim(coalesce(target_note, '')), ''),
     auth.uid(), auth.uid())
  returning id into payment_id;

  return jsonb_build_object(
    'ok', true,
    'payment_id', payment_id,
    'remaining', remaining - target_amount
  );
end;
$$;

comment on function app.record_invoice_payment is
  '送信済み請求書への入金を 1 件記録する（admin 以上）。残額を超える入金と未来日付は受け付けない。';


-- =============================================================================
-- 入金を取り消す（admin 以上）
--
--   行は消さない。理由を必ず書かせる。
-- =============================================================================

create or replace function app.void_invoice_payment(
  target_payment uuid,
  target_reason  text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  pay        public.invoice_payments%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  reason     text;
begin
  select * into pay from public.invoice_payments where id = target_payment;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payment_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(pay.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if pay.voided_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'payment_already_voided');
  end if;

  reason := nullif(btrim(coalesce(target_reason, '')), '');
  if reason is null then
    return jsonb_build_object('ok', false, 'reason', 'void_reason_required');
  end if;

  update public.invoice_payments
     set voided_at   = now(),
         voided_by   = actor_id,
         void_reason = reason,
         updated_by  = auth.uid()
   where id = pay.id;

  return jsonb_build_object('ok', true, 'payment_id', pay.id);
end;
$$;

comment on function app.void_invoice_payment is
  '入金の記録を取り消す（admin 以上）。行は消さず voided_at を立てる。理由は必須。';


-- -----------------------------------------------------------------------------
-- public の入口（PostgREST から呼べるのはこちら）
-- -----------------------------------------------------------------------------

create or replace function public.record_invoice_payment(
  target_invoice uuid, target_paid_on date, target_amount bigint,
  target_method text default null, target_note text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.record_invoice_payment(target_invoice, target_paid_on, target_amount,
                                    target_method, target_note);
$$;

create or replace function public.void_invoice_payment(
  target_payment uuid, target_reason text
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.void_invoice_payment(target_payment, target_reason);
$$;

revoke execute on function app.record_invoice_payment(uuid, date, bigint, text, text)
  from public, anon;
revoke execute on function public.record_invoice_payment(uuid, date, bigint, text, text)
  from public, anon;
grant execute on function app.record_invoice_payment(uuid, date, bigint, text, text)
  to authenticated;
grant execute on function public.record_invoice_payment(uuid, date, bigint, text, text)
  to authenticated;

revoke execute on function app.void_invoice_payment(uuid, text) from public, anon;
revoke execute on function public.void_invoice_payment(uuid, text) from public, anon;
grant execute on function app.void_invoice_payment(uuid, text) to authenticated;
grant execute on function public.void_invoice_payment(uuid, text) to authenticated;
