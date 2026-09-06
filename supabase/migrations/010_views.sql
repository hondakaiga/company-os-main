-- =============================================================================
-- 010_views.sql
--   集計ビューと電子帳簿保存法の検索ビュー
--
-- 【ビューと RLS】
--   security_invoker = true を指定することで、ビューを参照したユーザーの権限で
--   下位テーブルの RLS が評価される。指定を忘れるとビュー作成者の権限で
--   評価され、組織分離が壊れる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- v_ebook_documents
--   電子帳簿保存法の検索要件（取引年月日・取引金額・取引先）を
--   発行請求書・受領請求書・経費で横断的に満たす（要件 11-1）。
-- -----------------------------------------------------------------------------

create view public.v_ebook_documents
with (security_invoker = true)
as
  select
    'invoice'::text            as doc_type,
    i.id                       as doc_id,
    i.organization_id,
    i.issue_date               as transaction_date,
    i.total                    as amount,
    i.partner_id,
    coalesce(p.name, i.bill_to_snapshot ->> 'companyName') as partner_name,
    i.invoice_number           as document_number,
    i.pdf_file_id              as file_id,
    i.created_at
  from public.invoices i
  left join public.partners p on p.id = i.partner_id
  where i.status = 'sent'

  union all

  select
    'received_invoice'::text,
    r.id,
    r.organization_id,
    r.issue_date,
    r.amount,
    r.partner_id,
    coalesce(p.name, r.issuer_name_raw),
    r.invoice_number_raw,
    r.file_id,
    r.created_at
  from public.received_invoices r
  left join public.partners p on p.id = r.partner_id

  union all

  select
    'expense'::text,
    e.id,
    e.organization_id,
    coalesce(e.used_on, e.submitted_at::date, e.created_at::date),
    e.amount,
    e.partner_id,
    coalesce(p.name, e.partner_name_raw),
    null::text,
    (select rc.file_id from public.receipts rc where rc.expense_id = e.id order by rc.sort_order limit 1),
    e.created_at
  from public.expenses e
  left join public.partners p on p.id = e.partner_id
  where e.deleted_at is null
    and e.status <> 'draft';

comment on view public.v_ebook_documents is
  '電子帳簿保存法の検索要件（取引年月日・取引金額・取引先）を満たす横断ビュー。'
  ' 検索 UI はこのビュー 1 本を参照する。';

grant select on public.v_ebook_documents to authenticated;

-- -----------------------------------------------------------------------------
-- v_expense_settlement_status
--   経費 1 件ごとの精算状況。ダッシュボードの基礎データ。
-- -----------------------------------------------------------------------------

create view public.v_expense_settlement_status
with (security_invoker = true)
as
  select
    e.organization_id,
    e.id                as expense_id,
    e.payer_member_id,
    e.amount,
    e.status,
    e.payment_method,
    e.used_on,
    e.category_id,
    e.settlement_id,
    -- 精算対象かどうか（個人立替のみ）
    (e.payment_method = 'personal_advance')                          as is_settleable,
    -- 承認待ち
    (e.status = 'submitted')                                          as is_awaiting_approval,
    -- 承認済みだが未返金。本モジュールの中心指標（要件 5-1）。
    (e.payment_method = 'personal_advance'
      and e.status in ('approved', 'awaiting_settlement'))            as is_unsettled,
    -- 要確認フラグ（要件 5-7）
    (e.tax_rate_type = 'unknown')                                     as needs_review_tax_rate,
    (not e.has_receipt)                                               as needs_review_receipt,
    ec.is_unknown                                                     as needs_review_category
  from public.expenses e
  join public.expense_categories ec on ec.id = e.category_id
  where e.deleted_at is null;

grant select on public.v_expense_settlement_status to authenticated;

-- -----------------------------------------------------------------------------
-- v_unsettled_by_member
--   社員別の未精算額（要件 5-6）。管理者も本人もここを見る。
-- -----------------------------------------------------------------------------

create view public.v_unsettled_by_member
with (security_invoker = true)
as
  select
    e.organization_id,
    e.payer_member_id                             as member_id,
    count(*)                                      as expense_count,
    sum(e.amount)                                 as unsettled_amount,
    min(e.used_on)                                as oldest_used_on
  from public.expenses e
  where e.deleted_at is null
    and e.payment_method = 'personal_advance'
    and e.status in ('approved', 'awaiting_settlement')
    and e.payer_member_id is not null
  group by e.organization_id, e.payer_member_id;

comment on view public.v_unsettled_by_member is
  '社員別の未精算額。「承認済みだが未返金」の合計（要件 5-6）。';

grant select on public.v_unsettled_by_member to authenticated;

-- -----------------------------------------------------------------------------
-- v_expense_dashboard
--   管理画面の指標（要件 5-6）を 1 行で返す。
-- -----------------------------------------------------------------------------

create view public.v_expense_dashboard
with (security_invoker = true)
as
  select
    e.organization_id,
    sum(e.amount) filter (
      where e.payment_method = 'personal_advance'
        and date_trunc('month', coalesce(e.used_on, e.created_at::date)) = date_trunc('month', current_date)
    )                                                                    as personal_advance_this_month,
    sum(e.amount) filter (
      where e.payment_method = 'personal_advance'
        and e.status in ('submitted', 'approved', 'awaiting_settlement')
    )                                                                    as unsettled_total,
    sum(e.amount) filter (where e.status = 'submitted')                  as awaiting_approval_total,
    sum(e.amount) filter (
      where e.payment_method = 'personal_advance'
        and e.status in ('approved', 'awaiting_settlement')
    )                                                                    as awaiting_payment_total,
    sum(e.amount) filter (where e.status = 'settled')                    as settled_total,
    count(*) filter (where e.tax_rate_type = 'unknown')                  as review_tax_rate_count,
    count(*) filter (where not e.has_receipt)                            as review_no_receipt_count
  from public.expenses e
  where e.deleted_at is null
  group by e.organization_id;

grant select on public.v_expense_dashboard to authenticated;
