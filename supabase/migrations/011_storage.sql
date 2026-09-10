-- =============================================================================
-- 011_storage.sql
--   領収書・請求書 PDF を保存する非公開バケットと、そのアクセス制御
--
-- 【素の PostgreSQL では何もしない】
--   storage スキーマは Supabase が提供するものなので、
--   ローカル検証用の素の PostgreSQL には存在しない。
--   スキーマが無い場合はスキップし、マイグレーション全体が失敗しないようにする。
--
-- 【権限不足でも全体を止めない】
--   storage.objects は supabase_storage_admin が所有しており、
--   Supabase のプラン・世代によっては SQL から DDL を実行できないことがある。
--   その場合はここで止めずに警告を出し、管理画面から設定してもらう。
--   バケットの設定は後からでも変えられるが、
--   マイグレーション全体が中断すると他のテーブルまで作られないため。
--
-- 【パスの先頭が organization_id である前提】
--   保存パスは organization_id/... の形になっている
--   （src/modules/files/supabase-storage.ts の buildStoragePath）。
--   ポリシーはこの第 1 セグメントを見て組織を判定する。
-- =============================================================================

do $$
declare
  failed text[] := '{}';
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'storage スキーマがないため 011_storage.sql をスキップします（Supabase 以外の環境）';
    return;
  end if;

  -- ── 非公開バケット ────────────────────────────────────────
  --   public = false。閲覧は署名付き URL 経由のみ（要件 10-6）。
  begin
    execute $sql$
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
            allowed_mime_types = excluded.allowed_mime_types
    $sql$;
    raise notice 'ok  documents バケット（非公開・25MB 上限）';
  exception when others then
    failed := failed || 'バケットの作成'::text;
    raise notice 'NG  バケットの作成に失敗: %', sqlerrm;
  end;

  -- ── 閲覧: 自分の組織のファイルだけ ────────────────────────
  begin
    execute $sql$drop policy if exists documents_select on storage.objects$sql$;
    execute $sql$
      create policy documents_select on storage.objects
        for select to authenticated
        using (
          bucket_id = 'documents'
          and (select app.is_member(((storage.foldername(name))[1])::uuid))
        )
    $sql$;
    raise notice 'ok  閲覧ポリシー（自組織のファイルのみ）';
  exception when others then
    failed := failed || '閲覧ポリシー'::text;
    raise notice 'NG  閲覧ポリシーの作成に失敗: %', sqlerrm;
  end;

  -- ── 追加: 自分の組織にだけ置ける ──────────────────────────
  begin
    execute $sql$drop policy if exists documents_insert on storage.objects$sql$;
    execute $sql$
      create policy documents_insert on storage.objects
        for insert to authenticated
        with check (
          bucket_id = 'documents'
          and (select app.has_role(((storage.foldername(name))[1])::uuid, 'member'))
        )
    $sql$;
    raise notice 'ok  追加ポリシー（自組織のみ）';
  exception when others then
    failed := failed || '追加ポリシー'::text;
    raise notice 'NG  追加ポリシーの作成に失敗: %', sqlerrm;
  end;

  -- ── 差し替えと削除を禁止する ──────────────────────────────
  --   UPDATE / DELETE のポリシーは作らない。そのうえで権限自体を剥奪する。
  --   原本の差し替えと削除を防ぐため（電子帳簿保存法・要件 11-2）。
  begin
    execute $sql$revoke update, delete on storage.objects from authenticated, anon$sql$;
    raise notice 'ok  原本の差し替え・削除を禁止';
  exception when others then
    failed := failed || '差し替え・削除の禁止'::text;
    raise notice 'NG  差し替え・削除の禁止に失敗: %', sqlerrm;
  end;

  if array_length(failed, 1) is null then
    raise notice '=== ストレージの設定が完了しました ===';
  else
    raise warning
      '=== ストレージの設定が一部できませんでした: % ===',
      array_to_string(failed, ' / ');
    raise warning
      '他のテーブルは作られています。上記は管理画面の Storage から設定してください。';
  end if;
end
$$;
