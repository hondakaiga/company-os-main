-- =============================================================================
-- 018_performance.sql
--   実績管理（稼働日と実績明細、現場・キャリアのマスタ、提出設定）。
--
-- 【なぜ「1 人 1 日」と「明細」を分けるのか】
--   移植元のシステムは「1 人 × 1 日 = 1 レコード」に 3 キャリア分の実績を
--   持っていた。1 人が同じ日に複数の現場で稼働すると、件数は合算されるが
--   現場・クライアントは最後のものだけが残り、内訳が失われていた。
--   どこで何件取ったかは事実そのものであり、合算値から復元する方法は無い。
--
--   そのため請求書（invoices / invoice_items）と同じ親子構造にする。
--     performance_days    1 人 × 1 日。稼働したかどうかを持つ
--     performance_entries キャリア × 現場 × クライアントごとの実績
--
--   「1 人の 1 日の稼働日数は 1 日」は部分一意インデックスで DB が保証する。
--   1 日に 3 明細あっても稼働人日は 1 である。
--
-- 【未提出と「稼働なし」を区別する】
--   移植元では worked = false を送っても未提出と区別できなかった。
--     行が無い                  = 未提出
--     行があり worked = false   = 稼働なしを正式に提出
--     行があり worked = true    = 稼働ありで提出
--
-- 【キャリアはマスタ、実績項目は固定列】
--   扱うキャリアは会社によって違い、増えることもある（要件: 会社固有の値を
--   コードに書かない）。一方で実績項目（MNP・新規・UP・クレカ・でんき・光）は
--   業種の構造に近く、変わる頻度が桁違いに低い。
--   そのためキャリアはマスタ表、実績項目は固定の 6 列とし、
--   「このキャリアでどの項目を使うか」はキャリアマスタの boolean で持つ。
--
-- 【キャリアと現場の矛盾を DB で拒否する】
--   現場は「現場A / docomo」と「現場A / KDDI」が別物である。
--   明細が carrier_id と site_id を別々に持つと、
--   「明細は KDDI、現場は docomo の現場A」という矛盾した行が作れてしまう。
--   集計が静かに狂うため、複合外部キー (site_id, carrier_id) で DB が拒否する。
--
-- 【生産性はここで計算しない】
--   このファイルのビューは「件数」と「稼働人日」を整数で返すだけにする。
--   割り算（生産性）はアプリのドメイン層で表示直前に 1 回だけ行う。
--   SQL で割ると丸めが各所に散り、画面と CSV で値が食い違う。
--
-- 【日付は JST で判定する】
--   Supabase の既定タイムゾーンは UTC なので、current_date は朝 9 時より前の
--   JST の日付と 1 日ずれる。朝に当日分を入力したスタッフが
--   「未来の日付」で弾かれるため、日付の判定には app.today_jst() を使う。
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 共通: JST の今日
--   既存コードが todayInJst() を各画面で定義しているのと同じ意図を DB 側に置く。
-- -----------------------------------------------------------------------------

create or replace function app.today_jst()
returns date
language sql
stable
as $$
  select (now() at time zone 'Asia/Tokyo')::date;
$$;

comment on function app.today_jst is
  'JST の今日。Supabase の既定タイムゾーンは UTC なので current_date は使わない。';

revoke execute on function app.today_jst() from public, anon;
grant execute on function app.today_jst() to authenticated;


-- =============================================================================
-- 1. キャリアマスタ
-- =============================================================================

create table public.performance_carriers (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  -- 画面やCSVの並び・突き合わせに使う識別子。例 'docomo'
  code            text not null,
  name            text not null,
  sort_order      integer not null default 0,
  is_active       boolean not null default true,

  -- このキャリアで入力させる実績項目。false の項目は入力欄ごと出さない。
  -- 例: docomo はクレカ・でんき・光を扱わない
  uses_mnp        boolean not null default true,
  uses_new        boolean not null default true,
  uses_up         boolean not null default true,
  uses_card       boolean not null default false,
  uses_denki      boolean not null default false,
  uses_hikari     boolean not null default false,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint performance_carriers_code_format
    check (code ~ '^[a-z0-9_]{1,32}$'),
  constraint performance_carriers_name_present
    check (btrim(name) <> ''),
  -- 1 つも項目を使わないキャリアは入力できないため意味がない
  constraint performance_carriers_any_item
    check (uses_mnp or uses_new or uses_up or uses_card or uses_denki or uses_hikari)
);

comment on table public.performance_carriers is
  '実績のキャリアマスタ。会社ごとに登録する（扱うキャリアは会社によって違い、増えることもある）。削除せず is_active で無効化する。';

comment on column public.performance_carriers.uses_card is
  'このキャリアでクレカを入力させるか。false なら入力欄を出さない（docomo など）。';

create unique index performance_carriers_code_unique
  on public.performance_carriers (organization_id, code);

create index performance_carriers_org_idx
  on public.performance_carriers (organization_id, sort_order)
  where is_active;

create trigger performance_carriers_set_updated_at
  before update on public.performance_carriers
  for each row execute function app.set_updated_at();

alter table public.performance_carriers enable row level security;
alter table public.performance_carriers force row level security;

revoke all on public.performance_carriers from anon, authenticated;
grant select, insert, update on public.performance_carriers to authenticated;

-- 閲覧は全メンバー（実績を登録するときに選ぶため）
create policy performance_carriers_select on public.performance_carriers
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 登録・変更は admin 以上（取引先・経費の分類・振込先と同じ扱い）
create policy performance_carriers_insert on public.performance_carriers
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy performance_carriers_update on public.performance_carriers
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 2. 現場マスタ
-- =============================================================================

create table public.performance_sites (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  carrier_id      uuid not null references public.performance_carriers (id) on delete restrict,
  name            text not null,
  is_active       boolean not null default true,
  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint performance_sites_name_present check (btrim(name) <> '')
);

comment on table public.performance_sites is
  '実績の現場マスタ。同名でもキャリアが違えば別の現場（「現場A / docomo」と「現場A / KDDI」は別物）。削除は論理削除。';

-- 同じ名前 + 同じキャリアは重複させない
create unique index performance_sites_name_unique
  on public.performance_sites (organization_id, name, carrier_id)
  where deleted_at is null;

-- performance_entries の複合外部キー (site_id, carrier_id) の受け皿。
-- これが無いと複合外部キーを張れない（参照先に一意制約が必要）。
create unique index performance_sites_id_carrier
  on public.performance_sites (id, carrier_id);

create index performance_sites_org_idx
  on public.performance_sites (organization_id, carrier_id)
  where deleted_at is null and is_active;

create trigger performance_sites_set_updated_at
  before update on public.performance_sites
  for each row execute function app.set_updated_at();

alter table public.performance_sites enable row level security;
alter table public.performance_sites force row level security;

revoke all on public.performance_sites from anon, authenticated;
grant select, insert, update on public.performance_sites to authenticated;

create policy performance_sites_select on public.performance_sites
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy performance_sites_insert on public.performance_sites
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy performance_sites_update on public.performance_sites
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 3. 稼働日（1 人 × 1 日）
-- =============================================================================

create table public.performance_days (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,
  work_date       date not null,

  -- true = 稼働あり / false = 稼働なしを正式に提出
  -- 行が無い状態（未提出）と区別するために必要な列
  worked          boolean not null,
  note            text,

  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  -- 誤入力の下限。未来日の禁止は app.today_jst() を使うため関数側で判定する
  constraint performance_days_date_floor check (work_date >= date '2020-01-01')
);

comment on table public.performance_days is
  '1 人 × 1 日の稼働。行が無い = 未提出、worked = false = 稼働なしを提出、worked = true = 稼働ありで提出。';

comment on column public.performance_days.worked is
  '稼働したかどうか。false の日に実績明細は持てない（トリガが拒否する）。';

-- 「1 人の 1 日の稼働日数は 1 日」をここで保証する。
-- where 句が無いと、論理削除した日を再登録できない。
create unique index performance_days_member_date_unique
  on public.performance_days (organization_id, member_id, work_date)
  where deleted_at is null;

create index performance_days_date_idx
  on public.performance_days (organization_id, work_date)
  where deleted_at is null;

create index performance_days_member_idx
  on public.performance_days (organization_id, member_id, work_date desc)
  where deleted_at is null;

create trigger performance_days_set_updated_at
  before update on public.performance_days
  for each row execute function app.set_updated_at();

alter table public.performance_days enable row level security;
alter table public.performance_days force row level security;

revoke all on public.performance_days from anon, authenticated;
grant select, insert, update on public.performance_days to authenticated;

-- 全件を見られるロールは組織全体、member は自分の分だけ。
-- created_by を含めるのは、代理入力した管理者が自分の入れた行を追えるようにするため
-- （既存の expenses_select と同じ考え方）。
create policy performance_days_select on public.performance_days
  for select to authenticated
  using (
    (select app.can_view_all(organization_id))
    or member_id = (select app.current_member_id(organization_id))
    or created_by = (select auth.uid())
  );

create policy performance_days_insert on public.performance_days
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'member')));

-- 編集できる期間（当日のみ本人 / 過去日は管理者）は関数とトリガで判定する。
-- ポリシーは「誰の行に触れるか」までを決める。
create policy performance_days_update on public.performance_days
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  )
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 4. 実績明細
-- =============================================================================

create table public.performance_entries (
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  id                  uuid primary key default gen_random_uuid(),

  performance_day_id  uuid not null references public.performance_days (id) on delete restrict,
  carrier_id          uuid not null references public.performance_carriers (id) on delete restrict,
  -- site_id は単独の外部キーを張らず、carrier_id との複合で張る（下記）
  site_id             uuid not null,
  client_id           uuid not null references public.partners (id) on delete restrict,

  mnp_count    integer not null default 0,
  new_count    integer not null default 0,
  up_count     integer not null default 0,
  card_count   integer not null default 0,
  denki_count  integer not null default 0,
  hikari_count integer not null default 0,

  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid references public.users (id),
  updated_by   uuid references public.users (id),

  -- 選んだ現場のキャリアと、明細のキャリアが一致していることを DB が保証する。
  -- 列を揃えるだけでは「明細は KDDI、現場は docomo」という矛盾行が作れてしまう。
  constraint performance_entries_site_carrier_fk
    foreign key (site_id, carrier_id)
    references public.performance_sites (id, carrier_id) on delete restrict,

  constraint performance_entries_mnp_range    check (mnp_count    between 0 and 999),
  constraint performance_entries_new_range    check (new_count    between 0 and 999),
  constraint performance_entries_up_range     check (up_count     between 0 and 999),
  constraint performance_entries_card_range   check (card_count   between 0 and 999),
  constraint performance_entries_denki_range  check (denki_count  between 0 and 999),
  constraint performance_entries_hikari_range check (hikari_count between 0 and 999)
);

comment on table public.performance_entries is
  'その日の実績明細（キャリア × 現場 × クライアント）。同じ人・同じ日・同じキャリアでも複数持てる（内訳を失わないため）。編集は全削除 → 再挿入で行う。';

comment on constraint performance_entries_site_carrier_fk on public.performance_entries is
  '現場のキャリアと明細のキャリアの一致を DB で保証する。集計が静かに狂うのを防ぐ。';

create index performance_entries_day_idx
  on public.performance_entries (performance_day_id);

create index performance_entries_carrier_idx
  on public.performance_entries (organization_id, carrier_id);

create index performance_entries_site_idx
  on public.performance_entries (organization_id, site_id);

create index performance_entries_client_idx
  on public.performance_entries (organization_id, client_id);

create trigger performance_entries_set_updated_at
  before update on public.performance_entries
  for each row execute function app.set_updated_at();

alter table public.performance_entries enable row level security;
alter table public.performance_entries force row level security;

-- 明細の書き込みは app.save_performance_day() 経由のみ。
-- クライアントから直接入れられると、親の稼働日の状態と矛盾させられる。
-- 請求書の明細（invoice_items）と同じ扱い。
revoke all on public.performance_entries from anon, authenticated;
grant select on public.performance_entries to authenticated;

-- 親の稼働日が見えるかどうかは、親のポリシーが判定する
create policy performance_entries_select on public.performance_entries
  for select to authenticated
  using (
    exists (
      select 1 from public.performance_days d
       where d.id = performance_day_id
         and d.deleted_at is null
    )
  );


-- =============================================================================
-- 5. 提出設定
--
-- 【なぜ organization_members に列を足さないのか】
--   提出対象かどうかを判断するのは、現場を把握している管理者（admin）である。
--   しかし organization_members の UPDATE は RLS で owner 限定になっている
--   （メンバーの追加・ロール変更・停止という組織の根幹を守るための設計）。
--   運用レベルの機能のためにその境界に例外を作るべきではないため、
--   テーブルを分けて admin が編集できるようにする。
--   結果として「人ごとに提出する曜日を変える」ことも表現できる。
--
-- 【行が無いメンバーの扱い】
--   行が無い = 提出対象外。経理担当や閲覧専用の人を自動で未提出に並べないため。
--   ただしそれだけだと新入社員が提出対象に入らず、実績が抜けたまま
--   誰も気づかない。画面側で「提出設定が未設定のメンバー」を常に表示して
--   管理者に判断を促す。
-- =============================================================================

create table public.performance_submission_settings (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,

  is_required     boolean not null default true,
  -- 提出が必要な曜日。既定は毎日（休みの日は「稼働なし」を提出する運用）
  weekdays        text[] not null default '{mon,tue,wed,thu,fri,sat,sun}',
  -- 「○○現場のみ稼働」など、管理者が判断の根拠を残すための覚書
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint performance_submission_weekdays_valid
    check (weekdays <@ array['mon','tue','wed','thu','fri','sat','sun']::text[]),
  -- 「対象なのに曜日が 0 件」は矛盾。対象から外すなら is_required を false にする
  constraint performance_submission_weekdays_present
    check (array_length(weekdays, 1) >= 1)
);

comment on table public.performance_submission_settings is
  '実績の提出設定。行が無いメンバーは提出対象外（画面側で「未設定」として管理者に促す）。admin が編集できるよう organization_members とは別に持つ。';

comment on column public.performance_submission_settings.weekdays is
  '提出が必要な曜日。既定は毎日。人によって出勤曜日が違う場合に外す。';

create unique index performance_submission_member_unique
  on public.performance_submission_settings (organization_id, member_id);

create index performance_submission_required_idx
  on public.performance_submission_settings (organization_id)
  where is_required;

create trigger performance_submission_settings_set_updated_at
  before update on public.performance_submission_settings
  for each row execute function app.set_updated_at();

alter table public.performance_submission_settings enable row level security;
alter table public.performance_submission_settings force row level security;

revoke all on public.performance_submission_settings from anon, authenticated;
grant select, insert, update on public.performance_submission_settings to authenticated;

-- 本人も「自分に提出義務があるか」を知る必要があるため、閲覧は全メンバー
create policy performance_submission_settings_select on public.performance_submission_settings
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy performance_submission_settings_insert on public.performance_submission_settings
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy performance_submission_settings_update on public.performance_submission_settings
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 6. 不変条件を守るトリガ
-- =============================================================================

-- 稼働日: 同一性のある列は動かせない。稼働なしに戻すなら明細を先に消す。
create or replace function app.guard_performance_day()
returns trigger
language plpgsql
as $$
begin
  -- 誰の・いつの記録かは、作り直す以外の方法で変えてはならない。
  -- ここを許すと部分一意インデックスをすり抜けて二重登録ができてしまう。
  if new.member_id is distinct from old.member_id
  or new.work_date is distinct from old.work_date then
    raise exception 'performance_days: member_id and work_date cannot be changed'
      using errcode = 'restrict_violation';
  end if;

  -- 「稼働なし」に変えるなら、先に明細を消しておく必要がある
  if new.worked = false and old.worked = true then
    if exists (select 1 from public.performance_entries e where e.performance_day_id = new.id) then
      raise exception 'performance_days: cannot mark as not worked while entries exist'
        using errcode = 'restrict_violation';
    end if;
  end if;

  return new;
end;
$$;

comment on function app.guard_performance_day is
  '稼働日の同一性（本人・日付）を凍結し、明細がある日を「稼働なし」に戻せないようにする。';

create trigger performance_days_guard
  before update on public.performance_days
  for each row execute function app.guard_performance_day();


-- 明細: 親が「稼働あり」で、組織が一致していることを保証する。
create or replace function app.guard_performance_entry()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  d public.performance_days%rowtype;
begin
  select * into d from public.performance_days where id = new.performance_day_id;
  if not found then
    raise exception 'performance_entries: parent day not found'
      using errcode = 'foreign_key_violation';
  end if;

  if d.deleted_at is not null then
    raise exception 'performance_entries: parent day has been deleted'
      using errcode = 'restrict_violation';
  end if;

  -- 稼働なしの日に実績は存在しない
  if d.worked = false then
    raise exception 'performance_entries: cannot add entries to a day marked as not worked'
      using errcode = 'restrict_violation';
  end if;

  -- 組織をまたいだ行を作れないようにする。
  -- 現場・クライアント・キャリアの組織一致は app.save_performance_day() が検査する。
  if new.organization_id <> d.organization_id then
    raise exception 'performance_entries: organization mismatch with parent day'
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

comment on function app.guard_performance_entry is
  '明細の親が「稼働あり」で、組織が一致していることを保証する。';

create trigger performance_entries_guard
  before insert or update on public.performance_entries
  for each row execute function app.guard_performance_entry();


-- =============================================================================
-- 7. 稼働日と明細をまとめて保存する
--
-- 【なぜ関数にするのか】
--   稼働日と明細は 1 回の操作で整合していなければならない。
--   アプリから 2 回に分けて書くと、明細だけが残る・稼働日だけが残るといった
--   中途半端な状態が作れてしまう。請求書（app.save_invoice）と同じ扱いにする。
--
-- 【編集できる期間】
--   編集（登録済みの数字を直す）と新規登録（まだ出していない日を出す）は
--   リスクが違う。編集は一度出した数字が変わり月次集計が動くが、
--   新規登録は無かったものが増えるだけで既存の数字は動かない。
--     編集     … 当日のみ本人。過去日は管理者のみ
--     新規登録 … 3 日以内なら本人。それより前は管理者のみ
--   新規を当日に絞ると、入力し忘れを本人が片付けられず、
--   管理者が毎日「忘れた人」の代理入力をする運用になって続かない。
-- =============================================================================

-- 本人が未提出の過去日を登録できる日数。
-- 設定にせず固定しているのは、設定項目を増やさないため（必要になれば設定へ出す）。
create or replace function app.performance_submit_window_days()
returns integer language sql immutable as $$ select 3; $$;

create or replace function app.save_performance_day(
  target_day_id    uuid,
  target_member_id uuid,
  target_work_date date,
  target_worked    boolean,
  target_note      text,
  target_entries   jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m          public.organization_members%rowtype;
  day        public.performance_days%rowtype;
  org        uuid;
  actor_id   uuid;
  actor_role app.member_role;
  is_admin   boolean;
  is_self    boolean;
  days_ago   integer;
  entry      jsonb;
  idx        integer := 0;
  v_carrier  public.performance_carriers%rowtype;
  v_site     public.performance_sites%rowtype;
  v_client   public.partners%rowtype;
  n_mnp integer; n_new integer; n_up integer;
  n_card integer; n_denki integer; n_hikari integer;
  created    boolean;
begin
  -- ── 対象のメンバーと組織 ──────────────────────────────────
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
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  is_admin := app.role_rank(actor_role) >= app.role_rank('admin');
  is_self  := (actor_id = target_member_id);

  -- 他人の実績を登録・修正できるのは管理者のみ
  if not is_admin and not is_self then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- ── 日付 ────────────────────────────────────────────────
  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_work_date > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'future_date');
  end if;
  days_ago := app.today_jst() - target_work_date;

  if target_worked is null then
    return jsonb_build_object('ok', false, 'reason', 'worked_required');
  end if;

  -- ── 対象の行（編集か新規か） ───────────────────────────────
  if target_day_id is not null then
    select * into day from public.performance_days
     where id = target_day_id and deleted_at is null
     for update;
    if not found or day.organization_id <> org then
      return jsonb_build_object('ok', false, 'reason', 'day_not_found');
    end if;
    -- 本人・日付は動かせない（別の日にしたいなら新しく作る）
    if day.member_id <> target_member_id or day.work_date <> target_work_date then
      return jsonb_build_object('ok', false, 'reason', 'identity_change_not_allowed');
    end if;
  else
    -- 同じ人・同じ日が既にあるなら、新規ではなくそれを編集する
    select * into day from public.performance_days
     where organization_id = org
       and member_id = target_member_id
       and work_date = target_work_date
       and deleted_at is null
     for update;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'duplicate_day', 'performance_day_id', day.id
      );
    end if;
  end if;

  created := day.id is null;

  -- ── 編集できる期間 ───────────────────────────────────────
  if not is_admin then
    if created then
      -- 新規登録: 3 日以内なら本人が出せる
      if days_ago > app.performance_submit_window_days() then
        return jsonb_build_object('ok', false, 'reason', 'submit_window_closed');
      end if;
    else
      -- 編集: 当日のみ本人が直せる
      if days_ago > 0 then
        return jsonb_build_object('ok', false, 'reason', 'edit_window_closed');
      end if;
    end if;
  end if;

  -- ── 明細の形 ────────────────────────────────────────────
  if target_entries is null or jsonb_typeof(target_entries) <> 'array' then
    return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
  end if;

  if target_worked = false and jsonb_array_length(target_entries) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'entries_without_work');
  end if;

  if jsonb_array_length(target_entries) > 50 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_entries');
  end if;

  -- 先に全件を検査する（途中で失敗して一部だけ保存されるのを避ける）
  for entry in select * from jsonb_array_elements(target_entries) loop
    idx := idx + 1;

    select * into v_carrier from public.performance_carriers
     where id = (entry ->> 'carrier_id')::uuid and organization_id = org;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'carrier_not_found', 'index', idx);
    end if;

    select * into v_site from public.performance_sites
     where id = (entry ->> 'site_id')::uuid
       and organization_id = org
       and deleted_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'site_not_found', 'index', idx);
    end if;

    -- 複合外部キーでも弾かれるが、利用者に直せる理由を返すためここで見る
    if v_site.carrier_id <> v_carrier.id then
      return jsonb_build_object('ok', false, 'reason', 'site_carrier_mismatch', 'index', idx);
    end if;

    select * into v_client from public.partners
     where id = (entry ->> 'client_id')::uuid
       and organization_id = org
       and deleted_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'client_not_found', 'index', idx);
    end if;

    begin
      n_mnp    := coalesce((entry ->> 'mnp')::integer, 0);
      n_new    := coalesce((entry ->> 'new')::integer, 0);
      n_up     := coalesce((entry ->> 'up')::integer, 0);
      n_card   := coalesce((entry ->> 'card')::integer, 0);
      n_denki  := coalesce((entry ->> 'denki')::integer, 0);
      n_hikari := coalesce((entry ->> 'hikari')::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'count_invalid', 'index', idx);
    end;

    if n_mnp    not between 0 and 999 or n_new   not between 0 and 999
    or n_up     not between 0 and 999 or n_card  not between 0 and 999
    or n_denki  not between 0 and 999 or n_hikari not between 0 and 999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'index', idx);
    end if;

    -- そのキャリアで扱わない項目に件数が入っているのは入力ミス
    if (not v_carrier.uses_mnp    and n_mnp    > 0)
    or (not v_carrier.uses_new    and n_new    > 0)
    or (not v_carrier.uses_up     and n_up     > 0)
    or (not v_carrier.uses_card   and n_card   > 0)
    or (not v_carrier.uses_denki  and n_denki  > 0)
    or (not v_carrier.uses_hikari and n_hikari > 0) then
      return jsonb_build_object('ok', false, 'reason', 'item_not_used_by_carrier', 'index', idx);
    end if;
  end loop;

  -- ── 稼働日を作る / 直す ──────────────────────────────────
  if created then
    insert into public.performance_days
      (organization_id, member_id, work_date, worked, note, created_by, updated_by)
    values
      (org, target_member_id, target_work_date, target_worked,
       nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
    returning * into day;
  else
    -- 明細を先に消すのは、worked を false に落とすときにトリガへ掛からないため
    delete from public.performance_entries where performance_day_id = day.id;

    update public.performance_days
       set worked     = target_worked,
           note       = nullif(btrim(coalesce(target_note, '')), ''),
           updated_by = auth.uid()
     where id = day.id
    returning * into day;
  end if;

  -- ── 明細を入れ直す ───────────────────────────────────────
  for entry in select * from jsonb_array_elements(target_entries) loop
    insert into public.performance_entries (
      organization_id, performance_day_id, carrier_id, site_id, client_id,
      mnp_count, new_count, up_count, card_count, denki_count, hikari_count,
      created_by, updated_by
    ) values (
      org, day.id,
      (entry ->> 'carrier_id')::uuid,
      (entry ->> 'site_id')::uuid,
      (entry ->> 'client_id')::uuid,
      coalesce((entry ->> 'mnp')::integer, 0),
      coalesce((entry ->> 'new')::integer, 0),
      coalesce((entry ->> 'up')::integer, 0),
      coalesce((entry ->> 'card')::integer, 0),
      coalesce((entry ->> 'denki')::integer, 0),
      coalesce((entry ->> 'hikari')::integer, 0),
      auth.uid(), auth.uid()
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'performance_day_id', day.id,
    'created', created,
    'entry_count', jsonb_array_length(target_entries)
  );
end;
$$;

comment on function app.save_performance_day is
  '稼働日と実績明細をまとめて保存する。明細は全削除 → 再挿入。編集は当日のみ本人、未提出の過去日の新規登録は 3 日以内なら本人。';

create or replace function public.save_performance_day(
  target_day_id uuid, target_member_id uuid, target_work_date date,
  target_worked boolean, target_note text, target_entries jsonb
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_performance_day(target_day_id, target_member_id, target_work_date,
                                  target_worked, target_note, target_entries);
$$;

revoke execute on function app.save_performance_day(uuid, uuid, date, boolean, text, jsonb)
  from public, anon;
revoke execute on function public.save_performance_day(uuid, uuid, date, boolean, text, jsonb)
  from public, anon;
grant execute on function app.save_performance_day(uuid, uuid, date, boolean, text, jsonb)
  to authenticated;
grant execute on function public.save_performance_day(uuid, uuid, date, boolean, text, jsonb)
  to authenticated;


-- =============================================================================
-- 8. 稼働日の論理削除
-- =============================================================================

create or replace function app.delete_performance_day(target_day_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  day        public.performance_days%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  is_admin   boolean;
begin
  select * into day from public.performance_days
   where id = target_day_id and deleted_at is null
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'day_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(day.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  is_admin := app.role_rank(actor_role) >= app.role_rank('admin');

  -- 本人が消せるのは当日の自分の分だけ。それ以外は管理者。
  if not is_admin then
    if day.member_id <> actor_id then
      return jsonb_build_object('ok', false, 'reason', 'not_own_record');
    end if;
    if day.work_date <> app.today_jst() then
      return jsonb_build_object('ok', false, 'reason', 'edit_window_closed');
    end if;
  end if;

  -- 明細は親とともに残す（行は消さず、一覧から外れる）。
  -- 再登録できるよう、部分一意インデックスは deleted_at is null を条件にしている。
  update public.performance_days
     set deleted_at = now(),
         updated_by = auth.uid()
   where id = day.id;

  return jsonb_build_object('ok', true, 'performance_day_id', day.id);
end;
$$;

comment on function app.delete_performance_day is
  '稼働日を論理削除する。本人は当日の自分の分だけ、管理者は制限なし。同じ日を再登録できる。';

create or replace function public.delete_performance_day(target_day_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.delete_performance_day(target_day_id);
$$;

revoke execute on function app.delete_performance_day(uuid) from public, anon;
revoke execute on function public.delete_performance_day(uuid) from public, anon;
grant execute on function app.delete_performance_day(uuid) to authenticated;
grant execute on function public.delete_performance_day(uuid) to authenticated;


-- =============================================================================
-- 9. 提出設定の保存
--   organization_members を触らないので、owner 限定の境界を越えない。
-- =============================================================================

create or replace function app.set_submission_setting(
  target_member_id   uuid,
  target_is_required boolean,
  target_weekdays    text[],
  target_note        text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m          public.organization_members%rowtype;
  org        uuid;
  actor_id   uuid;
  actor_role app.member_role;
  clean_days text[];
  setting_id uuid;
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

  -- 重複と順序を整える。入力の揺れで制約に掛からないようにする。
  select array_agg(d order by idx) into clean_days
    from (
      select distinct on (w) w as d,
             array_position(array['mon','tue','wed','thu','fri','sat','sun']::text[], w) as idx
        from unnest(coalesce(target_weekdays, '{}'::text[])) as w
       where w = any (array['mon','tue','wed','thu','fri','sat','sun']::text[])
    ) s;

  clean_days := coalesce(clean_days, '{}'::text[]);

  -- 対象にするなら曜日が 1 つ以上必要。外すなら is_required を false にする。
  if target_is_required and array_length(clean_days, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'weekdays_required');
  end if;

  -- 対象外でも曜日は保存しておく（再び対象にしたときに設定が消えないようにする）
  if array_length(clean_days, 1) is null then
    clean_days := '{mon,tue,wed,thu,fri,sat,sun}'::text[];
  end if;

  insert into public.performance_submission_settings
    (organization_id, member_id, is_required, weekdays, note, created_by, updated_by)
  values
    (org, target_member_id, target_is_required, clean_days,
     nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
  on conflict (organization_id, member_id) do update
    set is_required = excluded.is_required,
        weekdays    = excluded.weekdays,
        note        = excluded.note,
        updated_by  = auth.uid()
  returning id into setting_id;

  return jsonb_build_object('ok', true, 'setting_id', setting_id);
end;
$$;

comment on function app.set_submission_setting is
  '実績の提出設定を保存する。admin 以上。organization_members を触らないため owner 限定の境界を越えない。';

create or replace function public.set_submission_setting(
  target_member_id uuid, target_is_required boolean,
  target_weekdays text[], target_note text
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_submission_setting(target_member_id, target_is_required,
                                    target_weekdays, target_note);
$$;

revoke execute on function app.set_submission_setting(uuid, boolean, text[], text)
  from public, anon;
revoke execute on function public.set_submission_setting(uuid, boolean, text[], text)
  from public, anon;
grant execute on function app.set_submission_setting(uuid, boolean, text[], text)
  to authenticated;
grant execute on function public.set_submission_setting(uuid, boolean, text[], text)
  to authenticated;


-- =============================================================================
-- 10. 月次の集計
--
-- 【整数しか返さない】
--   生産性（件数 ÷ 稼働人日）はアプリのドメイン層で表示直前に 1 回だけ割る。
--   SQL で割ると丸めが各所に散り、画面と CSV で値が食い違う。
--
-- 【稼働人日の数え方】
--   worked = true の work_date のユニーク数。
--   1 日に 3 明細あっても 1 日である（明細との left join で行が増えても、
--   count(distinct work_date) なので影響を受けない）。
-- =============================================================================

create view public.v_performance_monthly_by_member
with (security_invoker = true) as
select
  d.organization_id,
  d.member_id,
  extract(year  from d.work_date)::integer as year,
  extract(month from d.work_date)::integer as month,
  count(distinct d.work_date) filter (where d.worked)      as worked_days,
  count(distinct d.work_date)                              as submitted_days,
  coalesce(sum(e.mnp_count),    0)::bigint as mnp_total,
  coalesce(sum(e.new_count),    0)::bigint as new_total,
  coalesce(sum(e.up_count),     0)::bigint as up_total,
  coalesce(sum(e.card_count),   0)::bigint as card_total,
  coalesce(sum(e.denki_count),  0)::bigint as denki_total,
  coalesce(sum(e.hikari_count), 0)::bigint as hikari_total,
  count(e.id)                              as entry_count
from public.performance_days d
left join public.performance_entries e on e.performance_day_id = d.id
where d.deleted_at is null
group by 1, 2, 3, 4;

comment on view public.v_performance_monthly_by_member is
  '社員別の月次集計。件数と稼働人日を整数で返すだけで、生産性（割り算）はアプリ側で計算する。';

grant select on public.v_performance_monthly_by_member to authenticated;
