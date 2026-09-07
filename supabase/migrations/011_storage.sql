-- =============================================================================
-- 011_storage.sql
--   領収書・請求書 PDF を保存する非公開バケットと、そのアクセス制御
--
-- 【素の PostgreSQL では何もしない】
--   storage スキーマは Supabase が提供するものなので、
--   ローカル検証用の素の PostgreSQL には存在しない。
--   スキーマが無い場合はスキップし、マイグレーション全体が失敗しないようにする。
--
-- 【パスの先頭が organization_id である前提】
--   保存パスは organization_id/... の形になっている
--   （src/modules/files/supabase-storage.ts の buildStoragePath）。
--   ポリシーはこの第 1 セグメントを見て組織を判定する。
-- =============================================================================

do $$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'storage スキーマがないため 011_storage.sql をスキップします（Supabase 以外の環境）';
    return;
  end if;

  -- ── 非公開バケット ────────────────────────────────────────
  --   public = false。閲覧は署名付き URL 経由のみ（要件 10-6）。
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values (
    'documents',
    'documents',
    false,
    26214400,  -- 25MB。src/modules/files/inspect.ts の MAX_UPLOAD_BYTES と揃える
    array['image/jpeg', 'image/png', 'image/webp', 'image/tiff', 'application/pdf']
  )
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  -- ── アクセス制御 ──────────────────────────────────────────
  execute $policy$
    drop policy if exists documents_select on storage.objects;
    create policy documents_select on storage.objects
      for select to authenticated
      using (
        bucket_id = 'documents'
        and (select app.is_member(((storage.foldername(name))[1])::uuid))
      );
  $policy$;

  execute $policy$
    drop policy if exists documents_insert on storage.objects;
    create policy documents_insert on storage.objects
      for insert to authenticated
      with check (
        bucket_id = 'documents'
        and (select app.has_role(((storage.foldername(name))[1])::uuid, 'member'))
      );
  $policy$;

  -- UPDATE / DELETE のポリシーは作らない。
  -- 原本の差し替えと削除を禁止するため（電子帳簿保存法・要件 11-2）。
  execute $policy$
    revoke update, delete on storage.objects from authenticated, anon;
  $policy$;

  raise notice 'documents バケットとアクセス制御を設定しました';
end
$$;
