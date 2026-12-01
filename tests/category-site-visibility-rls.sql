-- Synthetic rows only; the entire test is rolled back.
begin;
set local statement_timeout = '15s';

do $$
declare
  v_admin uuid;
  v_other uuid;
  v_id text := 'category-visibility-test-' || txid_current()::text;
begin
  select user_id into v_admin from public.admin_users limit 1;
  if v_admin is null then raise exception 'No administrator is available for this test.'; end if;
  select s.user_id into v_other from public.user_sites as s
  where s.user_id <> v_admin and not exists (select 1 from public.admin_users as a where a.user_id = s.user_id)
  limit 1;
  perform set_config('request.test_category_id', v_id, true);
  perform set_config('request.test_has_other', (v_other is not null)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  insert into public.public_sites (id, name, url, category, tags, aliases, icon, description, sort_order, created_at, updated_at)
  values
    (v_id || '-p1', '测试公共一', 'https://example.invalid/', v_id, array['a b'], array['alias one'], 'icon/test.ico', '说明', 42, '2020-01-01T00:00:00Z', '2020-01-02T00:00:00Z'),
    (v_id || '-p2', '测试公共二', 'https://example.invalid/', v_id, array['two'], array['alias two'], '', '说明二', 7, '2020-01-03T00:00:00Z', '2020-01-04T00:00:00Z'),
    (v_id || '-outside', '其他分类', 'https://example.invalid/', v_id || '-outside', '{}', '{}', '', '', 0, '2020-01-01T00:00:00Z', '2020-01-02T00:00:00Z');
  insert into public.user_sites (id, user_id, name, url, category, updated_at)
  values
    (v_id || '-u1', v_admin, '测试私密一', 'https://example.invalid/', v_id, '2020-01-05T00:00:00Z'),
    (v_id || '-u2', v_admin, '测试私密二', 'https://example.invalid/', v_id, '2020-01-06T00:00:00Z');
  if v_other is not null then
    insert into public.user_sites (id, user_id, name, url, category, updated_at)
    values (v_id || '-other', v_other, '其他用户私密网站', 'https://example.invalid/', v_id, '2020-01-07T00:00:00Z');
  end if;
end;
$$;

set local role authenticated;

do $$
declare
  v_admin uuid := (select auth.uid());
  v_id text := current_setting('request.test_category_id');
  v_expected jsonb;
  v_result jsonb;
begin
  if has_function_privilege('anon', 'public.move_category_site_visibility(text,text,jsonb)', 'execute') then
    raise exception 'Anonymous users can execute the category function.';
  end if;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  begin
    perform public.move_category_site_visibility(v_id, 'private', '[]'::jsonb);
    raise exception 'Non-admin was allowed to change a category.';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  select jsonb_agg(jsonb_build_object('id', id, 'updated_at', updated_at) order by id) into v_expected
  from public.public_sites where category = v_id;
  begin
    perform public.move_category_site_visibility(v_id, 'private', v_expected - 1);
    raise exception 'An incomplete category was accepted.';
  exception when serialization_failure then null;
  end;
  begin
    perform public.move_category_site_visibility(v_id, 'private', v_expected || jsonb_build_array(v_expected->0));
    raise exception 'Duplicate expected sites were accepted.';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.move_category_site_visibility(v_id, 'private', jsonb_set(v_expected, '{1,updated_at}', '"2000-01-01T00:00:00Z"'));
    raise exception 'A stale category was accepted.';
  exception when serialization_failure then null;
  end;
  if (select count(*) from public.public_sites where category = v_id) <> 2
    or (select count(*) from public.user_sites where category = v_id) <> 2 then
    raise exception 'A failed batch changed part of the category.';
  end if;

  -- The second row collides after the first has moved; both moves must roll back.
  insert into public.user_sites (id, user_id, name, url, category)
  values (v_id || '-p2', v_admin, '占位', 'https://example.invalid/', v_id || '-outside');
  begin
    perform public.move_category_site_visibility(v_id, 'private', v_expected);
    raise exception 'A duplicate destination was accepted.';
  exception when unique_violation then null;
  end;
  if (select count(*) from public.public_sites where category = v_id) <> 2
    or exists (select 1 from public.user_sites where id = v_id || '-p1') then
    raise exception 'A destination conflict caused a partial move.';
  end if;
  delete from public.user_sites where id = v_id || '-p2';

  v_result := public.move_category_site_visibility(v_id, 'private', v_expected);
  if jsonb_array_length(v_result) <> 2 or exists (select 1 from public.public_sites where category = v_id)
    or (select count(*) from public.user_sites where category = v_id) <> 4 then
    raise exception 'Public-to-private batch was incomplete.';
  end if;
  if not exists (select 1 from public.user_sites where id = v_id || '-p1' and source_public_sort_order = 42
    and created_at = '2020-01-01T00:00:00Z'::timestamptz and icon = 'icon/test.ico'
    and tags = array['a b'] and aliases = array['alias one']) then
    raise exception 'Public-to-private batch lost metadata.';
  end if;

  select jsonb_agg(jsonb_build_object('id', id, 'updated_at', updated_at) order by id) into v_expected
  from public.user_sites where category = v_id;
  v_result := public.move_category_site_visibility(v_id, 'public', v_expected);
  if jsonb_array_length(v_result) <> 4 or exists (select 1 from public.user_sites where category = v_id)
    or (select count(*) from public.public_sites where category = v_id) <> 4 then
    raise exception 'Private-to-public batch was incomplete.';
  end if;
  if not exists (select 1 from public.public_sites where id = v_id || '-p1' and sort_order = 42
    and created_at = '2020-01-01T00:00:00Z'::timestamptz and tags = array['a b'] and aliases = array['alias one'])
    or not exists (select 1 from public.public_sites where id = v_id || '-outside' and category = v_id || '-outside') then
    raise exception 'Private-to-public batch lost metadata or affected another category.';
  end if;
  if current_setting('request.test_has_other') = 'true' then
    begin
      perform public.move_category_site_visibility(v_id, 'public', jsonb_build_array(
        jsonb_build_object('id', v_id || '-other', 'updated_at', '2020-01-07T00:00:00Z')));
      raise exception 'Admin was allowed to publish another user''s private site.';
    exception when serialization_failure then null;
    end;
  end if;
end;
$$;

reset role;
do $$
declare v_id text := current_setting('request.test_category_id');
begin
  if current_setting('request.test_has_other') = 'true' and (
    not exists (select 1 from public.user_sites where id = v_id || '-other')
    or exists (select 1 from public.public_sites where id = v_id || '-other')
  ) then raise exception 'Another user''s private site was changed.'; end if;
end;
$$;

rollback;
