-- =============================================================================
-- 036. 給与明細・賞与明細・支払明細書を別の書式に（ADR 0021）
--
-- 【利用者の指示 2026-10-25】
--   「給与明細が支払明細になっている。全くの別物なのでフォーマット変更必須」
--   「賞与はオプションにして固定給とは分けて」
--   業務委託の支払明細書は「消費税を分けて載せる（インボイス制度の支払通知書）」、
--   給与明細は「勤怠の欄を載せる」を利用者が選んだ。
--
-- 【足すもの】
--   payslip_kind に 'bonus'（賞与明細書）。会社設定 payroll_bonus_enabled が true の会社だけ作れる
--   payslips.attendance            勤怠（給与明細だけ）。{"work_days": 20, "overtime_hours": 12.5, …}
--   payslips.taxable_total         税の対象の支給の合計
--                                    給与・賞与: 所得税の対象（非課税の通勤手当などを除く）
--                                    業務委託: 消費税・源泉徴収の対象（税抜の報酬。立替経費を除く）
--   payslips.consumption_tax_rate  業務委託の消費税率（10 / 8。載せないなら null）
--   payslips.consumption_tax       消費税額（税抜の報酬の合計 × 税率。端数は請求書と同じ tax_round）
--   payslip_items.taxable          その行が税の対象か（上の taxable_total の内訳）
--   member_payroll_profiles.employment_type     雇用（employee）か業務委託（contractor）か
--   member_payroll_profiles.registration_number 業務委託の方の適格請求書発行事業者の登録番号（T＋13 桁）
--   member_payroll_profiles.trade_name          業務委託の方の屋号
--
-- 【1 人 1 月 1 枚の例外】
--   賞与は毎月の給与と同じ月に払うことがあるため、賞与だけは別に 1 枚持てる。
--   一意の条件に「賞与かどうか」を足す。'bonus' はこの migration で足した値で、
--   同じトランザクションの中では使えない（PostgreSQL の決まり）ため、
--   「給与でも業務委託でもない」と書く（kind not in ('salary', 'contract')）。
--
-- 【金額は DB が計算する】（025 から変えない）
--   消費税も DB が税抜の報酬の行から計算する。支給の合計 = 行の合計 + 消費税。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter type app.payslip_kind add value if not exists 'bonus';

comment on type app.payslip_kind is
  'salary = 給与明細書（雇用）、bonus = 賞与明細書（雇用・会社設定でオンにした会社だけ。036）、contract = 支払明細書（業務委託）。書式が違う（ADR 0021）。';


-- -----------------------------------------------------------------------------
-- 1. 列を足す
-- -----------------------------------------------------------------------------

alter table public.payslips
  add column if not exists attendance           jsonb    not null default '{}'::jsonb,
  add column if not exists taxable_total        bigint   not null default 0,
  add column if not exists consumption_tax_rate smallint,
  add column if not exists consumption_tax      bigint   not null default 0;

alter table public.payslips drop constraint if exists payslips_format_valid;
alter table public.payslips
  add constraint payslips_format_valid check (
    jsonb_typeof(attendance) = 'object'
    and taxable_total >= 0
    and consumption_tax >= 0
    and (consumption_tax_rate is null or consumption_tax_rate in (8, 10))
    and (consumption_tax_rate is not null or consumption_tax = 0)
  );

comment on column public.payslips.attendance is
  '勤怠（給与明細書だけ。036）。{"work_days":出勤日数,"absence_days":欠勤日数,"paid_leave_days":有給休暇,"work_hours":労働時間,"overtime_hours":残業時間,"late_night_hours":深夜労働,"holiday_hours":休日労働}。';
comment on column public.payslips.taxable_total is
  '税の対象の支給の合計（036）。給与・賞与は所得税の対象、業務委託は消費税・源泉徴収の対象（税抜の報酬）。';
comment on column public.payslips.consumption_tax is
  '業務委託の消費税額（036）。税抜の報酬の合計 × 税率を、請求書と同じ端数処理（tax_round）で 1 回だけ計算する。';

alter table public.payslip_items
  add column if not exists taxable boolean not null default true;

comment on column public.payslip_items.taxable is
  '税の対象の行か（036）。給与・賞与: 所得税の対象（非課税の通勤手当などは false）。業務委託: 消費税・源泉徴収の対象（立替経費は false）。控除の行は常に true。';

alter table public.member_payroll_profiles
  add column if not exists employment_type     text,
  add column if not exists registration_number text,
  add column if not exists trade_name          text;

alter table public.member_payroll_profiles drop constraint if exists member_payroll_profiles_format_valid;
alter table public.member_payroll_profiles
  add constraint member_payroll_profiles_format_valid check (
    (employment_type is null or employment_type in ('employee', 'contractor'))
    and (registration_number is null or registration_number ~ '^T[0-9]{13}$')
    and (trade_name is null or (btrim(trade_name) <> '' and char_length(trade_name) <= 100))
  );

comment on column public.member_payroll_profiles.employment_type is
  '雇用（employee）か業務委託（contractor）か（036）。明細の種類（給与明細書・賞与明細書／支払明細書）を決める。';
comment on column public.member_payroll_profiles.registration_number is
  '業務委託の方の適格請求書発行事業者の登録番号（T＋13 桁。036）。支払明細書に載せる。';


-- -----------------------------------------------------------------------------
-- 2. 1 人 1 月 1 枚（賞与だけは別に 1 枚）
-- -----------------------------------------------------------------------------

drop index if exists public.payslips_member_month_unique;
create unique index payslips_member_month_unique
  on public.payslips (organization_id, member_id, year, month, (kind not in ('salary', 'contract')))
  where status <> 'discarded';


-- -----------------------------------------------------------------------------
-- 3. 送信済みは変更できない（足した列も守る）
-- -----------------------------------------------------------------------------

create or replace function app.guard_payslip_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- 送信済みから動かせるのは「破棄」だけ。
  -- 誤った明細を直す唯一の方法が破棄 → 作り直しなので、ここだけ通す。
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
    or new.status               is distinct from old.status then
      raise exception
        'payslip % has been sent and cannot be modified; discard it and issue a new one instead',
        old.slip_number
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 破棄したものを戻すと、番号を使い回したのと同じことになる
  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'payslip % has been discarded and cannot be reactivated', old.slip_number
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;


-- -----------------------------------------------------------------------------
-- 4. 保存（引数に勤怠と消費税率を足すため、古い形を消して作り直す）
-- -----------------------------------------------------------------------------

drop function if exists public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb);
drop function if exists app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb);

create or replace function app.save_payslip(
  target_payslip_id uuid,
  target_member_id  uuid,
  target_kind       text,
  target_year       integer,
  target_month      integer,
  target_pay_date   date,
  target_note       text,
  target_items      jsonb,
  target_attendance jsonb   default '{}'::jsonb,
  target_tax_rate   integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m           public.organization_members%rowtype;
  org         uuid;
  actor_id    uuid;
  actor_role  app.member_role;
  slip        public.payslips%rowtype;
  kind_       app.payslip_kind;
  item        jsonb;
  idx         integer := 0;
  section_    app.payslip_section;
  name_       text;
  amount_     bigint;
  taxable_    boolean;
  earnings    bigint := 0;
  taxable_sum bigint := 0;
  deduction   bigint := 0;
  ctax        bigint := 0;
  gross       bigint := 0;
  rounding    text;
  attendance_ jsonb;
  att_key     text;
  att_value   jsonb;
  reg_number  text;
  trade       text;
  snapshot    jsonb;
  number_     text;
  new_id      uuid;
  created     boolean := false;
begin
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_kind not in ('salary', 'contract', 'bonus') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;
  -- 賞与は会社設定でオンにした会社だけ（オプション）
  if target_kind = 'bonus' and coalesce((
       select value #>> '{}' from public.organization_settings
        where organization_id = org and key = 'payroll_bonus_enabled'), 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'reason', 'bonus_disabled');
  end if;
  kind_ := target_kind::app.payslip_kind;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  -- 勤怠は給与明細書だけ。決まった項目に 0〜999.9 の数だけ
  attendance_ := coalesce(target_attendance, '{}'::jsonb);
  if jsonb_typeof(attendance_) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
  end if;
  if target_kind <> 'salary' and attendance_ <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
  end if;
  for att_key, att_value in select * from jsonb_each(attendance_) loop
    if att_key not in ('work_days', 'absence_days', 'paid_leave_days', 'work_hours',
                       'overtime_hours', 'late_night_hours', 'holiday_hours')
       or jsonb_typeof(att_value) <> 'number'
       or (att_value #>> '{}')::numeric < 0
       or (att_value #>> '{}')::numeric > 999.9
       or (att_value #>> '{}')::numeric <> round((att_value #>> '{}')::numeric, 2) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
    end if;
  end loop;

  -- 消費税率は業務委託だけ（10 / 8。載せないなら null）
  if target_tax_rate is not null and (target_kind <> 'contract' or target_tax_rate not in (8, 10)) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_tax_rate');
  end if;

  if jsonb_typeof(target_items) <> 'array' or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if jsonb_array_length(target_items) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  -- 行の検査と合計。ここで初めて金額が決まる
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;

    if (item ->> 'section') not in ('earning', 'deduction') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    section_ := (item ->> 'section')::app.payslip_section;

    name_ := nullif(btrim(coalesce(item ->> 'name', '')), '');
    if name_ is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    amount_ := (item ->> 'amount')::bigint;
    if amount_ is null or amount_ < 0 then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if item ? 'taxable' and jsonb_typeof(item -> 'taxable') <> 'boolean' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    taxable_ := coalesce((item ->> 'taxable')::boolean, true);

    if section_ = 'earning' then
      earnings := earnings + amount_;
      if taxable_ then taxable_sum := taxable_sum + amount_; end if;
    else
      deduction := deduction + amount_;
    end if;
  end loop;

  -- 業務委託の消費税（税抜の報酬の合計に 1 回だけ。端数は請求書と同じ）
  if target_tax_rate is not null then
    select coalesce((select value #>> '{}' from public.organization_settings
                      where organization_id = org and key = 'tax_round'), 'round')
      into rounding;
    if rounding not in ('ceil', 'floor', 'round') then
      rounding := 'round';
    end if;
    ctax := app.round_div(taxable_sum * target_tax_rate, 100, rounding);
  end if;
  gross := earnings + ctax;

  if deduction > gross then
    return jsonb_build_object('ok', false, 'reason', 'deduction_exceeds_gross',
                              'gross', gross, 'deduction', deduction);
  end if;

  -- 宛名（業務委託は屋号と登録番号も）。渡した時点の内容を凍結する
  if target_kind = 'contract' then
    select p.registration_number, p.trade_name into reg_number, trade
      from public.member_payroll_profiles p
     where p.organization_id = org and p.member_id = target_member_id;
  end if;
  snapshot := jsonb_build_object(
    'name', coalesce(m.display_name, m.invited_email),
    'email', m.invited_email,
    'employee_code', m.employee_code
  );
  if reg_number is not null then snapshot := snapshot || jsonb_build_object('registration_number', reg_number); end if;
  if trade is not null then snapshot := snapshot || jsonb_build_object('trade_name', trade); end if;

  -- ── 既存を直す ────────────────────────────────────────────
  if target_payslip_id is not null then
    select * into slip from public.payslips
     where id = target_payslip_id and organization_id = org
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
    end if;
    if slip.status not in ('draft', 'pending_approval') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable',
                                'current_status', slip.status::text);
    end if;

    update public.payslips
       set member_id            = target_member_id,
           kind                 = kind_,
           year                 = target_year,
           month                = target_month,
           issue_year           = case when slip.slip_number is null then target_year else slip.issue_year end,
           pay_date             = target_pay_date,
           recipient_snapshot   = snapshot,
           gross_total          = gross,
           deduction_total      = deduction,
           net_total            = gross - deduction,
           attendance           = attendance_,
           taxable_total        = taxable_sum,
           consumption_tax_rate = target_tax_rate,
           consumption_tax      = ctax,
           note                 = nullif(btrim(coalesce(target_note, '')), ''),
           recipients           = case when array_length(slip.recipients, 1) is null
                                       then array[m.invited_email] else slip.recipients end,
           status               = 'pending_approval',
           updated_by           = auth.uid()
     where id = slip.id;

    new_id  := slip.id;
    number_ := slip.slip_number;

    delete from public.payslip_items where payslip_id = slip.id;
  else
    -- ── 新しく作る（番号はまだ付けない。送るときに付ける。034） ──────
    created := true;
    number_ := null;

    insert into public.payslips (
      organization_id, member_id, kind, year, month, pay_date,
      slip_number, sequence_number, issue_year, recipient_snapshot,
      gross_total, deduction_total, net_total,
      attendance, taxable_total, consumption_tax_rate, consumption_tax,
      note, recipients, status, created_by, updated_by
    ) values (
      org, target_member_id, kind_, target_year, target_month, target_pay_date,
      null, null, target_year, snapshot,
      gross, deduction, gross - deduction,
      attendance_, taxable_sum, target_tax_rate, ctax,
      nullif(btrim(coalesce(target_note, '')), ''),
      array[m.invited_email],
      'pending_approval', auth.uid(), auth.uid()
    )
    returning id into new_id;
  end if;

  -- 行を入れ直す
  idx := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable)
    values (
      org, new_id, idx,
      (item ->> 'section')::app.payslip_section,
      btrim(item ->> 'name'),
      (item ->> 'amount')::bigint,
      case when item ->> 'section' = 'earning' then coalesce((item ->> 'taxable')::boolean, true) else true end
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'payslip_id', new_id,
    'slip_number', number_,
    'created', created,
    'gross_total', gross,
    'deduction_total', deduction,
    'net_total', gross - deduction,
    'consumption_tax', ctax
  );
end;
$$;

comment on function app.save_payslip is
  '給与明細書・賞与明細書・支払明細書を保存する（admin 以上）。合計と業務委託の消費税は行から計算し、引数では受け取らない。番号は付けない（送るときに assign_payslip_number で付ける。034）。勤怠は給与明細書だけ、消費税率は業務委託だけ（036）。';

create or replace function public.save_payslip(
  target_payslip_id uuid, target_member_id uuid, target_kind text,
  target_year integer, target_month integer, target_pay_date date,
  target_note text, target_items jsonb,
  target_attendance jsonb default '{}'::jsonb, target_tax_rate integer default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_payslip(target_payslip_id, target_member_id, target_kind,
                          target_year, target_month, target_pay_date, target_note, target_items,
                          target_attendance, target_tax_rate);
$$;

revoke execute on function app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb, jsonb, integer)
  from public, anon;
revoke execute on function public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb, jsonb, integer)
  from public, anon;
grant execute on function app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb, jsonb, integer)
  to authenticated;
grant execute on function public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb, jsonb, integer)
  to authenticated;
