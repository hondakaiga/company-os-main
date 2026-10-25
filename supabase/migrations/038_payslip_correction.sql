-- =============================================================================
-- 038. 送った給与明細・賞与明細を直して送り直す（訂正版。ADR 0022）
--
-- 【利用者の指示 2026-10-25】
--   「送信した明細を給与明細のみ再編集、再送信できるようにして欲しいです」
--   これまでは「破棄して、空から作り直す」しかなく、手間がかかり、本人には「破棄」と見えていた。
--
-- 【送ったものは書き換えない（025 の決まりは変えない）】
--   送った明細そのものを書き換えると、本人の手元の PDF と会社に残る内容がずれ、
--   「いつ・何を渡したか」が分からなくなる。
--   そこで、送った明細を写した「訂正版」を新しく作り、それを直して送る。
--     - 元の明細  … 送ったまま残す。superseded_by に訂正版を指す
--     - 訂正版    … corrects_payslip_id に元の明細を指す。普通の明細と同じく直して送る
--   訂正版を送るまでは、本人には元の明細だけが見える（027 のとおり、送ったものだけ見える）。
--   訂正版を送ると、元の明細に superseded_at が入り、「訂正前」として残る。
--
-- 【給与明細書・賞与明細書だけ】
--   支払明細書（業務委託）は、インボイス制度の仕入明細書を兼ねる。
--   相手の確認を受けて使う書類なので、これまでどおり「破棄して作り直す」にする。
--
-- 【1 人 1 月 1 枚の決まり】
--   「いまの明細」は superseded_by が空のもの。訂正中は訂正版が「いまの明細」になる。
--   一意インデックスもそれに合わせる。訂正版は元と同じ人・同じ月・同じ種類から動かせない。
--
-- 何度流しても同じ結果になるように書く（SQL Editor は文ごとに実行するため。docs/handover.md 2-3）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 列
-- -----------------------------------------------------------------------------

alter table public.payslips add column if not exists corrects_payslip_id uuid;
alter table public.payslips add column if not exists superseded_by uuid;
alter table public.payslips add column if not exists superseded_at timestamptz;

-- 訂正版を作るときは「元に訂正版を書く → 訂正版を入れる」の順になるので、外部キーは確定時に確かめる
alter table public.payslips drop constraint if exists payslips_corrects_fk;
alter table public.payslips
  add constraint payslips_corrects_fk foreign key (corrects_payslip_id)
  references public.payslips (id) deferrable initially deferred;
alter table public.payslips drop constraint if exists payslips_superseded_by_fk;
alter table public.payslips
  add constraint payslips_superseded_by_fk foreign key (superseded_by)
  references public.payslips (id) deferrable initially deferred;

-- 訂正前になった日時は、訂正版を指しているときだけ持つ
alter table public.payslips drop constraint if exists payslips_superseded_valid;
alter table public.payslips
  add constraint payslips_superseded_valid check (superseded_at is null or superseded_by is not null);

comment on column public.payslips.corrects_payslip_id is
  '訂正版のとき、元の明細（038）。元と同じ人・月・種類から動かせない。';
comment on column public.payslips.superseded_by is
  '訂正版を作ったとき、その訂正版（038）。入っている明細は「いまの明細」ではない。';
comment on column public.payslips.superseded_at is
  '訂正版を本人に送った日時（038）。入っていれば「訂正前」。';

-- -----------------------------------------------------------------------------
-- 2. 1 人 1 月 1 枚は「いまの明細」で数える
-- -----------------------------------------------------------------------------

drop index if exists public.payslips_member_month_unique;
create unique index payslips_member_month_unique
  on public.payslips (organization_id, member_id, year, month, (kind not in ('salary', 'contract')))
  where status <> 'discarded' and superseded_by is null;

-- 1 つの明細に、同時に 2 つの訂正版は作らない
create unique index if not exists payslips_one_correction
  on public.payslips (corrects_payslip_id)
  where corrects_payslip_id is not null and status <> 'discarded';

-- -----------------------------------------------------------------------------
-- 3. 送信済みは変更できない（訂正版は人・月・種類を動かせない）
-- -----------------------------------------------------------------------------

create or replace function app.guard_payslip_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- 送信済みから動かせるのは「破棄」と、訂正版とのつながり（superseded_by / superseded_at）だけ。
  if old.status = 'sent' and new.status <> 'discarded' then
    if new.member_id            is distinct from old.member_id
    or new.kind                 is distinct from old.kind
    or new.year                 is distinct from old.year
    or new.month                is distinct from old.month
    or new.pay_date             is distinct from old.pay_date
    or new.slip_number          is distinct from old.slip_number
    or new.recipient_snapshot   is distinct from old.recipient_snapshot
    or new.gross_total          is distinct from old.gross_total
    or new.deduction_total      is distinct from old.deduction_total
    or new.net_total            is distinct from old.net_total
    or new.attendance           is distinct from old.attendance
    or new.taxable_total        is distinct from old.taxable_total
    or new.consumption_tax_rate is distinct from old.consumption_tax_rate
    or new.consumption_tax      is distinct from old.consumption_tax
    or new.pdf_file_id          is distinct from old.pdf_file_id
    or new.corrects_payslip_id  is distinct from old.corrects_payslip_id
    or new.status               is distinct from old.status then
      raise exception
        'payslip % has been sent and cannot be modified; make a correction instead',
        old.id
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 訂正版は、元の明細と同じ人・同じ月・同じ種類のまま
  if old.corrects_payslip_id is not null
     and (new.member_id is distinct from old.member_id
          or new.kind  is distinct from old.kind
          or new.year  is distinct from old.year
          or new.month is distinct from old.month
          or new.corrects_payslip_id is distinct from old.corrects_payslip_id) then
    raise exception 'a correction keeps the member, kind and month of the original payslip'
      using errcode = 'restrict_violation';
  end if;

  -- 破棄したものを戻すと、送った記録が崩れる
  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'payslip % has been discarded and cannot be reactivated', old.id
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. 訂正版を送った・破棄したときに、元の明細へ書き戻す
-- -----------------------------------------------------------------------------

create or replace function app.sync_payslip_correction()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.corrects_payslip_id is null then
    return null;
  end if;

  -- 訂正版を送った → 元の明細は「訂正前」
  if new.status = 'sent' and old.status is distinct from 'sent' then
    update public.payslips
       set superseded_at = coalesce(new.sent_at, now())
     where id = new.corrects_payslip_id
       and superseded_by = new.id;
  end if;

  -- 訂正版を破棄した → 元の明細が「いまの明細」に戻る（訂正をやめた）
  if new.status = 'discarded' and old.status is distinct from 'discarded' then
    update public.payslips
       set superseded_by = null,
           superseded_at = null
     where id = new.corrects_payslip_id
       and superseded_by = new.id;
  end if;

  return null;
end;
$$;

drop trigger if exists payslips_sync_correction on public.payslips;
create trigger payslips_sync_correction
  after update of status on public.payslips
  for each row execute function app.sync_payslip_correction();

-- -----------------------------------------------------------------------------
-- 5. 訂正版を作る（admin 以上）
-- -----------------------------------------------------------------------------

create or replace function app.start_payslip_correction(target_payslip_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  new_id     uuid := gen_random_uuid();
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 給与明細書・賞与明細書だけ（支払明細書は破棄して作り直す）
  if slip.kind not in ('salary', 'bonus') then
    return jsonb_build_object('ok', false, 'reason', 'not_correctable_kind');
  end if;
  if slip.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'not_correctable',
                              'current_status', slip.status::text);
  end if;
  -- すでに訂正版がある（作りかけ・送信済みのどちらでも）
  if slip.superseded_by is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_corrected',
                              'payslip_id', slip.superseded_by);
  end if;

  -- 先に元の明細を「いまの明細」から外す（1 人 1 月 1 枚の一意インデックスのため）
  update public.payslips set superseded_by = new_id, updated_by = auth.uid() where id = slip.id;

  insert into public.payslips (
    organization_id, id, member_id, kind, year, month, pay_date,
    slip_number, sequence_number, issue_year, recipient_snapshot,
    gross_total, deduction_total, net_total,
    attendance, taxable_total, consumption_tax_rate, consumption_tax,
    note, recipients, status, corrects_payslip_id, created_by, updated_by
  ) values (
    slip.organization_id, new_id, slip.member_id, slip.kind, slip.year, slip.month, slip.pay_date,
    null, null, slip.year, slip.recipient_snapshot,
    slip.gross_total, slip.deduction_total, slip.net_total,
    slip.attendance, slip.taxable_total, slip.consumption_tax_rate, slip.consumption_tax,
    slip.note, slip.recipients, 'pending_approval', slip.id, auth.uid(), auth.uid()
  );

  insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable)
  select organization_id, new_id, line_no, section, name, amount, taxable
    from public.payslip_items
   where payslip_id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', new_id, 'original_id', slip.id);
end;
$$;

comment on function app.start_payslip_correction is
  '送った給与明細書・賞与明細書を写して訂正版（送信待ち）を作る（admin 以上。038）。元の明細は書き換えない。';

-- -----------------------------------------------------------------------------
-- 6. 破棄（訂正中・訂正前の元の明細は破棄しない）
-- -----------------------------------------------------------------------------

create or replace function app.discard_payslip(
  target_payslip_id uuid,
  reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.status in ('sending', 'discarded') then
    return jsonb_build_object('ok', false, 'reason', 'not_discardable',
                              'current_status', slip.status::text);
  end if;

  -- 訂正版がある元の明細は破棄しない（訂正版の方を直す・破棄する。038）
  if slip.superseded_by is not null then
    return jsonb_build_object('ok', false, 'reason', 'has_correction',
                              'payslip_id', slip.superseded_by);
  end if;

  update public.payslips
     set status         = 'discarded',
         discarded_at   = now(),
         discard_reason = nullif(btrim(coalesce(reason, '')), ''),
         updated_by     = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id,
                            'original_id', slip.corrects_payslip_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- public の入口
-- -----------------------------------------------------------------------------

create or replace function public.start_payslip_correction(target_payslip_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.start_payslip_correction(target_payslip_id);
$$;

revoke execute on function app.start_payslip_correction(uuid) from public, anon;
revoke execute on function public.start_payslip_correction(uuid) from public, anon;
grant execute on function app.start_payslip_correction(uuid) to authenticated;
grant execute on function public.start_payslip_correction(uuid) to authenticated;
