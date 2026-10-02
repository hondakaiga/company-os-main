-- =============================================================================
-- 017_received_invoice_dismiss.sql
--   受領請求書を「対象外」にできるようにする。
--
-- 【なぜ必要か】
--   メール転送で受け取る仕組みでは、受信アドレスに届いたメールが
--   すべて 1 件として登録される（請求書以外の連絡・広告メールも含む）。
--   これは「請求書を取りこぼさない」ための意図的な設計で、
--   AI に請求書かどうかを判定させて自動で捨てる作りにはしていない。
--   誤って本物の請求書を捨てると、支払いが落ちて取引先に迷惑がかかる。
--
--   そのため、取り込みは広く受け、**人が 1 クリックで一覧から外す**形にする。
--
-- 【消さずに残す】
--   行は削除しない（要件・コーディング規約）。dismissed_at を入れるだけにし、
--   「なぜ請求書でないと判断したか」を dismiss_reason に残す。
--   後から見た人が確かめられ、間違えたら戻せる。
--
-- 【外せるのは未確認のものだけ】
--   確認済・支払済は会計上の記録なので、対象外にはできない。
--   必要なら「確認を取り消す」で未確認に戻してから外す。
-- =============================================================================

alter table public.received_invoices
  add column if not exists dismissed_at   timestamptz,
  add column if not exists dismissed_by   uuid references public.organization_members (id),
  add column if not exists dismiss_reason text;

comment on column public.received_invoices.dismissed_at is
  '請求書ではないと判断して一覧から外した日時。削除はしない（記録を残す）。';

comment on column public.received_invoices.dismiss_reason is
  '対象外にした理由。後から見た人が判断を確かめられるように必須とする。';

-- 一覧は「対象外でないもの」を受領日の新しい順に出す
create index if not exists received_invoices_active_idx
  on public.received_invoices (organization_id, received_at desc)
  where dismissed_at is null;

-- -----------------------------------------------------------------------------
-- 状態の見張りに「対象外」の規則を足す
--   1. 外せるのは未確認のものだけ
--   2. 理由が空なら外せない
--   3. 対象外のまま確認済・支払済にはできない
--   4. 戻すときは理由と実行者を消す
-- -----------------------------------------------------------------------------

create or replace function app.guard_received_invoice()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid;
begin
  if new.organization_id is distinct from old.organization_id
     or new.source      is distinct from old.source
     or new.file_id     is distinct from old.file_id
     or new.raw_email   is distinct from old.raw_email
     or new.received_at is distinct from old.received_at
     or new.sender_email is distinct from old.sender_email
     or new.inbound_email_id is distinct from old.inbound_email_id
     or new.inbound_attachment_key is distinct from old.inbound_attachment_key then
    raise exception '受領請求書の受信記録と原本は変更できません';
  end if;

  if old.status = 'paid' then
    if new.status <> 'paid'
       or (to_jsonb(new) - array['note', 'updated_at', 'updated_by'])
          is distinct from (to_jsonb(old) - array['note', 'updated_at', 'updated_by']) then
      raise exception '支払済の受領請求書は変更できません（備考のみ変更できます）';
    end if;
    new.updated_by := auth.uid();
    return new;
  end if;

  -- ── 対象外（請求書ではないメール）──────────────────────────
  --   メール転送では、請求書以外のメールも 1 件として登録される（取りこぼさないため）。
  --   それを一覧から外せるようにする。行は消さず、理由を残して戻せるようにする。
  if new.dismissed_at is distinct from old.dismissed_at then
    if new.dismissed_at is not null then
      -- 未確認のものだけを外せる。確認済・支払済は会計上の記録なので外させない
      if old.status <> 'unconfirmed' or new.status <> 'unconfirmed' then
        raise exception '確認済・支払済の受領請求書は対象外にできません。先に確認を取り消してください';
      end if;
      -- 「なぜ請求書でないと判断したか」が残らないと、後から見た人が確かめられない
      if coalesce(btrim(new.dismiss_reason), '') = '' then
        raise exception '対象外にする理由を入力してください';
      end if;
      select member_id into actor_id from app.current_member(new.organization_id);
      new.dismissed_by := actor_id;
      new.dismissed_at := now();
    else
      new.dismissed_by   := null;
      new.dismiss_reason := null;
    end if;
  end if;

  -- 対象外のまま確認済・支払済にはできない（先に戻してから確認する）
  if new.dismissed_at is not null and new.status <> 'unconfirmed' then
    raise exception '対象外の受領請求書は確認済にできません。「対象外から戻す」を押してから確認してください';
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'unconfirmed' and new.status = 'confirmed') or
      (old.status = 'confirmed'   and new.status = 'paid') or
      (old.status = 'confirmed'   and new.status = 'unconfirmed')
    ) then
      raise exception '受領請求書の状態を % から % には変更できません', old.status, new.status;
    end if;
  end if;

  -- 確認済のまま内容を変えることはできない（確認した内容と記録が食い違う）
  if old.status = 'confirmed' and new.status in ('confirmed', 'paid')
     and (new.partner_id         is distinct from old.partner_id
       or new.amount             is distinct from old.amount
       or new.issue_date         is distinct from old.issue_date
       or new.due_date           is distinct from old.due_date
       or new.invoice_number_raw is distinct from old.invoice_number_raw
       or new.issuer_name_raw    is distinct from old.issuer_name_raw) then
    raise exception '確認済の内容は変更できません。「確認を取り消す」で未確認に戻してから修正してください';
  end if;

  if new.status = 'confirmed' and old.status = 'unconfirmed' then
    if new.amount is null or new.amount <= 0 or new.due_date is null then
      raise exception '金額と支払期日を入力してから確認済にしてください';
    end if;
    select member_id into actor_id from app.current_member(new.organization_id);
    new.confirmed_by := actor_id;
    new.confirmed_at := now();
  elsif new.status = 'unconfirmed' then
    new.confirmed_by := null;
    new.confirmed_at := null;
  elsif new.status = 'confirmed' then
    new.confirmed_by := old.confirmed_by;
    new.confirmed_at := old.confirmed_at;
  elsif new.status = 'paid' then
    if new.paid_on is null then
      raise exception '支払日を入力してください';
    end if;
    new.confirmed_by := old.confirmed_by;
    new.confirmed_at := old.confirmed_at;
  end if;

  if new.status <> 'paid' then
    new.paid_on := null;
    new.payment_method := null;
  end if;

  new.updated_by := auth.uid();
  return new;
end;
$$;
