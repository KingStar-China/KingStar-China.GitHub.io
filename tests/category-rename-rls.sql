-- Synthetic rows only; the entire test is rolled back.
begin;
set local statement_timeout = '15s';

do $$
declare
  v_admin uuid;
  v_other uuid;
  v_id text := 'category-rename-test-' || txid_current()::text;
begin
  select user_id into v_admin from public.admin_users limit 1;
  if v_admin is null then raise exception 'No administrator is available for this test.'; end if;
  select s.user_id into v_other from public.user_sites as s
  where s.user_id <> v_admin and not exists (select 1 from public.admin_users as a where a.user_id = s.user_id)
  limit 1;
  perform set_config('request.rename_id', v_id, true);
  perform set_config('request.rename_other', coalesce(v_other::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  insert into public.public_sites (id, name, url, category, tags, aliases, icon, description, sort_order, created_at, updated_at)
  values
    (v_id || '-p1', '测试公共一', 'https://example.invalid/', v_id, array['a b'], array['alias one'], 'icon/test.ico', '说明', 42, '2020-01-01T00:00:00Z', '2020-01-02T00:00:00Z'),
    (v_id || '-p2', '测试公共二', 'https://example.invalid/', v_id, '{}', '{}', '', '', 7, '2020-01-03T00:00:00Z', '2020-01-04T00:00:00Z'),
    (v_id || '-target', '已有分类的网站', 'https://example.invalid/', v_id || '-target', '{}', '{}', '', '', 0, '2020-01-01T00:00:00Z', '2020-01-02T00:00:00Z');
  insert into public.user_sites (id, user_id, name, url, category, updated_at)
  values (v_id || '-admin', v_admin, '管理员私密', 'https://example.invalid/', v_id, '2020-01-05T00:00:00Z');
  if v_other is not null then
    insert into public.user_sites (id, user_id, name, url, category, updated_at)
    values
      (v_id || '-other1', v_other, '其他用户私密一', 'https://example.invalid/', v_id, '2020-01-06T00:00:00Z'),
      (v_id || '-other2', v_other, '其他用户私密二', 'https://example.invalid/', v_id, '2020-01-07T00:00:00Z');
  end if;
end;
$$;

set local role authenticated;
do $$
declare
  v_admin uuid := (select auth.uid());
  v_other text := current_setting('request.rename_other');
  v_id text := current_setting('request.rename_id');
  v_expected jsonb;
  v_result jsonb;
begin
  if has_function_privilege('anon', 'public.rename_site_category(text,text,jsonb)', 'execute') then
    raise exception 'Anonymous users can rename categories.';
  end if;
  select jsonb_agg(item order by item->>'source', item->>'id') into v_expected from (
    select jsonb_build_object('source', 'public', 'id', id, 'updated_at', updated_at) as item
    from public.public_sites where category = v_id
    union all
    select jsonb_build_object('source', 'private', 'id', id, 'updated_at', updated_at) as item
    from public.user_sites where category = v_id
  ) as expected;

  begin
    perform public.rename_site_category(v_id, v_id || '-target', v_expected - 1);
    raise exception 'An incomplete category was accepted.';
  exception when serialization_failure then null;
  end;
  begin
    perform public.rename_site_category(v_id, v_id || '-target', v_expected || jsonb_build_array(v_expected->0));
    raise exception 'Duplicate expected sites were accepted.';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.rename_site_category(v_id, v_id || '-target', jsonb_set(v_expected, '{2,updated_at}', '"2000-01-01T00:00:00Z"'));
    raise exception 'A stale category was accepted.';
  exception when serialization_failure then null;
  end;
  if (select count(*) from public.public_sites where category = v_id) <> 2
    or (select count(*) from public.user_sites where category = v_id) <> 1 then
    raise exception 'A failed rename changed part of the category.';
  end if;

  v_result := public.rename_site_category(v_id, v_id || '-target', v_expected);
  if jsonb_array_length(v_result) <> 3
    or (select count(*) from public.public_sites where category = v_id || '-target') <> 3
    or not exists (select 1 from public.user_sites where id = v_id || '-admin' and category = v_id || '-target') then
    raise exception 'Admin rename did not merge the entire category.';
  end if;
  if not exists (select 1 from public.public_sites where id = v_id || '-p1' and category = v_id || '-target'
    and sort_order = 42 and created_at = '2020-01-01T00:00:00Z'::timestamptz
    and icon = 'icon/test.ico' and tags = array['a b'] and aliases = array['alias one']) then
    raise exception 'Renaming lost site metadata.';
  end if;

  if v_other <> '' then
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    if (select count(*) from public.user_sites where category = v_id) <> 2 then
      raise exception 'Admin rename modified another user''s private category.';
    end if;
    begin
      perform public.rename_site_category(v_id, v_id || '-target', v_expected);
      raise exception 'Non-admin was allowed to rename public sites.';
    exception when insufficient_privilege then null;
    end;
    select jsonb_agg(jsonb_build_object('source', 'private', 'id', id, 'updated_at', updated_at) order by id) into v_expected
    from public.user_sites where category = v_id;
    v_result := public.rename_site_category(v_id, v_id || '-personal', v_expected);
    if jsonb_array_length(v_result) <> 2 or (select count(*) from public.user_sites where category = v_id || '-personal') <> 2
      or (select count(*) from public.public_sites where category = v_id || '-target') <> 3 then
      raise exception 'Ordinary user rename affected other users or public sites.';
    end if;
    select jsonb_agg(jsonb_build_object('source', 'private', 'id', id, 'updated_at', updated_at) order by id) into v_expected
    from public.user_sites where category = v_id || '-personal';
    v_result := public.rename_site_category(v_id || '-personal', v_id || '-target', v_expected);
    if jsonb_array_length(v_result) <> 2 or (select count(*) from public.user_sites where category = v_id || '-target') <> 2 then
      raise exception 'Ordinary user could not merge into an existing category.';
    end if;
  end if;
end;
$$;

rollback;
