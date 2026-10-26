-- =============================================================================
-- 041. 明細の行の種類・社員による年末調整の申告・源泉徴収票の交付（ADR 0027）
--
-- 【利用者の指示 2026-10-27】（改善の提案への返事）
--   「全員分まとめてはそれで作成し、1 人だけ編集等も可能ですか？可能であれば実装して」
--   「（年末調整の申告は社員の入力と管理者の転記の）どちらも対応できるように」
--   「（行の種類で数える）も実装して」
--
-- 【1. payslip_items.category（行の種類）】
--   これまで社会保険料・所得税・住民税・通勤手当などを「行の名前」で見分けていた。
--   名前を少し変えると帳簿・年末調整・仕訳で数えられなくなるため、行に種類を持たせる。
--     支給: pay（給与・手当・報酬）/ commute（通勤手当）/ reimburse（立替経費の精算）/ year_end（年末調整の還付）
--     控除: social（社会保険料）/ income_tax（所得税・源泉徴収税）/ resident_tax（住民税）/ year_end（年末調整の徴収）/ other
--   041 より前の行は null のまま（送信済みの行は書き換えない）。null の行はアプリが名前から推し量る。
--   save_payslip（036）と start_payslip_correction（038）を、種類も受け取り・写すように作り直す。
--
-- 【2. year_end_submissions（社員が出す年末調整の申告）】
--   本人がスマホで申告書の内容を入れて「会社に出す」。管理者は内容を見て年末調整に取り込む。
--   管理者が紙から写す方法（year_end_adjustments.declaration に直接）はそのまま使える。
--   本人と admin 以上が読める。本人は、会社が取り込むまで直せる（draft / submitted）。
--   源泉徴収票を電子で受け取る同意（electronic_consent_at）もここに持つ（所得税法 226 条 4 項・
--   施行令 353 条: 電磁的方法で交付するには、方法の種類と内容を示して本人の承諾を得る）。
--
-- 【3. withholding_slip_deliveries（源泉徴収票の交付）】
--   管理者が「本人の画面に出す」と、その時点の PDF を保存し、本人の画面からダウンロードできる。
--   本人と admin 以上が読める。作るのは admin 以上だけ。作り直すと新しい行を足し、前の行は superseded にする。
--
-- 【4. member_payroll_profiles.payee_account（給与の振込先）】
--   全銀形式の振込データ（総合振込）を作るための、本人の振込先口座（銀行・支店の番号と名前のカナ・種目・口座番号・名義のカナ）。
--   admin 以上だけが読み書きできる（給与の設定と同じ）。形はアプリ（zod）で確かめる。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 行の種類
-- -----------------------------------------------------------------------------

alter table public.payslip_items
  add column if not exists category text;

alter table public.payslip_items drop constraint if exists payslip_items_category_valid;
alter table public.payslip_items
  add constraint payslip_items_category_valid check (
    category is null
    or (section = 'earning' and category in ('pay', 'commute', 'reimburse', 'year_end'))
    or (section = 'deduction' and category in ('social', 'income_tax', 'resident_tax', 'year_end', 'other'))
  );

comment on column public.payslip_items.category is
  '行の種類（041）。支給: pay / commute / reimburse / year_end、控除: social / income_tax / resident_tax / year_end / other。null は 041 より前の行（アプリが名前から推し量る）。';


-- -----------------------------------------------------------------------------
-- 1-2. 保存の関数（036 の app.save_payslip に行の種類を足して作り直す。引数は同じ）
-- -----------------------------------------------------------------------------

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
  category_   text;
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

    -- 行の種類（041）。無ければ null（名前から推し量る古い行と同じ扱い）
    if item ? 'category' and jsonb_typeof(item -> 'category') not in ('string', 'null') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    category_ := nullif(item ->> 'category', '');
    if category_ is not null and not (
         (section_ = 'earning' and category_ in ('pay', 'commute', 'reimburse', 'year_end'))
      or (section_ = 'deduction' and category_ in ('social', 'income_tax', 'resident_tax', 'year_end', 'other'))
    ) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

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
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable, category)
    values (
      org, new_id, idx,
      (item ->> 'section')::app.payslip_section,
      btrim(item ->> 'name'),
      (item ->> 'amount')::bigint,
      case when item ->> 'section' = 'earning' then coalesce((item ->> 'taxable')::boolean, true) else true end,
      nullif(item ->> 'category', '')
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
  '給与明細書・賞与明細書・支払明細書を保存する（admin 以上）。合計と業務委託の消費税は行から計算し、引数では受け取らない。勤怠は給与明細書だけ、消費税率は業務委託だけ（036）。行の種類（category）も受け取る（041）。';


-- -----------------------------------------------------------------------------
-- 1-3. 訂正版を作る関数（038 の app.start_payslip_correction。行の種類も写す）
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

  insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable, category)
  select organization_id, new_id, line_no, section, name, amount, taxable, category
    from public.payslip_items
   where payslip_id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', new_id, 'original_id', slip.id);
end;
$$;


-- -----------------------------------------------------------------------------
-- 2. 社員が出す年末調整の申告
-- -----------------------------------------------------------------------------

create table if not exists public.year_end_submissions (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.organization_members (id) on delete restrict,
  year            integer not null,

  declaration  jsonb not null default '{}'::jsonb,
  status       text  not null default 'draft',
  submitted_at timestamptz,
  -- 会社が年末調整に取り込んだ日時（取り込んだ後は本人は直せない）
  accepted_at  timestamptz,
  accepted_by  uuid references public.users (id),
  -- 源泉徴収票を電子で受け取ることへの同意
  electronic_consent_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id),

  unique (organization_id, member_id, year),

  constraint year_end_submissions_valid check (
    year between 2020 and 2100
    and jsonb_typeof(declaration) = 'object'
    and status in ('draft', 'submitted', 'accepted')
    and ((status = 'draft') or submitted_at is not null)
    and ((status = 'accepted') = (accepted_at is not null))
  )
);

comment on table public.year_end_submissions is
  '社員が出す年末調整の申告（1 人 1 年 1 行。041・ADR 0027）。本人と admin 以上が読める。本人は取り込まれるまで直せる。';

drop trigger if exists year_end_submissions_set_updated_at on public.year_end_submissions;
create trigger year_end_submissions_set_updated_at
  before update on public.year_end_submissions
  for each row execute function app.set_updated_at();

alter table public.year_end_submissions enable row level security;
alter table public.year_end_submissions force row level security;
revoke all on public.year_end_submissions from anon, authenticated;
grant select, insert, update on public.year_end_submissions to authenticated;

drop policy if exists year_end_submissions_select on public.year_end_submissions;
create policy year_end_submissions_select on public.year_end_submissions
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- 本人だけが自分の申告を作れる（管理者が代わりに作るときは year_end_adjustments に直接入れる）
drop policy if exists year_end_submissions_insert on public.year_end_submissions;
create policy year_end_submissions_insert on public.year_end_submissions
  for insert to authenticated
  with check (
    member_id = (select app.current_member_id(organization_id))
    and status in ('draft', 'submitted')
    and accepted_at is null
  );

-- 本人と admin 以上が更新できる。何を変えてよいかはトリガ（下）で細かく決める
drop policy if exists year_end_submissions_update on public.year_end_submissions;
create policy year_end_submissions_update on public.year_end_submissions
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  )
  with check (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- 【変えてよいもの】
--   本人      : 取り込まれる前は申告の中身・状態（draft / submitted）・同意。取り込まれた後は同意だけ
--   管理者    : 状態（取り込み accepted・差し戻し draft）と取り込みの記録だけ。申告の中身と同意は変えない
create or replace function app.guard_year_end_submission()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  is_self boolean := new.member_id = app.current_member_id(new.organization_id);
begin
  if new.member_id is distinct from old.member_id
  or new.organization_id is distinct from old.organization_id
  or new.year is distinct from old.year then
    raise exception 'year_end_submissions: member and year cannot be changed'
      using errcode = 'restrict_violation';
  end if;

  if is_self then
    if old.status = 'accepted' then
      if new.declaration is distinct from old.declaration
      or new.status is distinct from old.status
      or new.submitted_at is distinct from old.submitted_at
      or new.accepted_at is distinct from old.accepted_at
      or new.accepted_by is distinct from old.accepted_by then
        raise exception 'year_end_submissions: accepted declaration cannot be changed by the member'
          using errcode = 'restrict_violation';
      end if;
    elsif new.status = 'accepted' or new.accepted_at is not null or new.accepted_by is not null then
      raise exception 'year_end_submissions: only an admin can accept'
        using errcode = 'restrict_violation';
    end if;
  else
    if new.declaration is distinct from old.declaration
    or new.electronic_consent_at is distinct from old.electronic_consent_at
    or new.submitted_at is distinct from old.submitted_at then
      raise exception 'year_end_submissions: only the member can change the declaration and consent'
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists year_end_submissions_guard on public.year_end_submissions;
create trigger year_end_submissions_guard
  before update on public.year_end_submissions
  for each row execute function app.guard_year_end_submission();

create index if not exists year_end_submissions_year_idx
  on public.year_end_submissions (organization_id, year);

-- -----------------------------------------------------------------------------
-- 3. 源泉徴収票の交付
-- -----------------------------------------------------------------------------

create table if not exists public.withholding_slip_deliveries (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.organization_members (id) on delete restrict,
  year            integer not null,
  file_id         uuid not null references public.files (id) on delete restrict,
  -- 確定した年末調整の結果で作ったか（無ければ支払金額と徴収した税額だけ）
  adjusted        boolean not null default false,
  published_at    timestamptz not null default now(),
  -- 作り直したとき、前の交付に入る（本人の画面には新しい方だけを出す）
  superseded_at   timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id),

  constraint withholding_slip_deliveries_valid check (year between 2020 and 2100)
);

comment on table public.withholding_slip_deliveries is
  '源泉徴収票の交付（041・ADR 0027）。管理者が本人の画面に出した PDF。本人と admin 以上が読める。作れるのは admin 以上。';

drop trigger if exists withholding_slip_deliveries_set_updated_at on public.withholding_slip_deliveries;
create trigger withholding_slip_deliveries_set_updated_at
  before update on public.withholding_slip_deliveries
  for each row execute function app.set_updated_at();

alter table public.withholding_slip_deliveries enable row level security;
alter table public.withholding_slip_deliveries force row level security;
revoke all on public.withholding_slip_deliveries from anon, authenticated;
grant select, insert, update on public.withholding_slip_deliveries to authenticated;

drop policy if exists withholding_slip_deliveries_select on public.withholding_slip_deliveries;
create policy withholding_slip_deliveries_select on public.withholding_slip_deliveries
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

drop policy if exists withholding_slip_deliveries_insert on public.withholding_slip_deliveries;
create policy withholding_slip_deliveries_insert on public.withholding_slip_deliveries
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'admin'))
    and exists (
      select 1 from public.organization_members m
       where m.id = withholding_slip_deliveries.member_id
         and m.organization_id = withholding_slip_deliveries.organization_id
    )
  );

drop policy if exists withholding_slip_deliveries_update on public.withholding_slip_deliveries;
create policy withholding_slip_deliveries_update on public.withholding_slip_deliveries
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.has_role(organization_id, 'admin')));

create index if not exists withholding_slip_deliveries_member_idx
  on public.withholding_slip_deliveries (organization_id, member_id, year);

-- 交付した記録は書き換えない（本人に渡した書類の記録）。作り直したときに「前の交付」とする印だけを付けられる
create or replace function app.guard_withholding_slip_delivery()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.organization_id is distinct from old.organization_id
  or new.member_id is distinct from old.member_id
  or new.year is distinct from old.year
  or new.file_id is distinct from old.file_id
  or new.adjusted is distinct from old.adjusted
  or new.published_at is distinct from old.published_at
  or (old.superseded_at is not null and new.superseded_at is distinct from old.superseded_at) then
    raise exception 'withholding_slip_deliveries: a delivery can only be marked as superseded'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists withholding_slip_deliveries_guard on public.withholding_slip_deliveries;
create trigger withholding_slip_deliveries_guard
  before update on public.withholding_slip_deliveries
  for each row execute function app.guard_withholding_slip_delivery();

-- -----------------------------------------------------------------------------
-- 4. 給与の振込先
-- -----------------------------------------------------------------------------

alter table public.member_payroll_profiles
  add column if not exists payee_account jsonb;

alter table public.member_payroll_profiles drop constraint if exists member_payroll_profiles_payee_valid;
alter table public.member_payroll_profiles
  add constraint member_payroll_profiles_payee_valid
    check (payee_account is null or jsonb_typeof(payee_account) = 'object');

comment on column public.member_payroll_profiles.payee_account is
  '給与の振込先（041）。{"bankCode":"0001","bankName":"ﾐｽﾞﾎ","branchCode":"001","branchName":"ﾄｳｷﾖｳ","accountType":"ordinary|checking|savings","accountNumber":"1234567","holderKana":"ﾔﾏﾀﾞ ﾀﾛｳ"}。全銀形式の振込データに使う。';
