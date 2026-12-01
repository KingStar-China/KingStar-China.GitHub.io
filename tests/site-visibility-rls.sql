-- Run against a database with an existing administrator. All fixture writes roll back.
begin;
set local statement_timeout = '10s';

do $$
declare
  v_admin_id uuid;
  v_other_id uuid;
  v_id text := 'visibility-test-' || txid_current()::text;
begin
  select user_id into v_admin_id from public.admin_users limit 1;
  if v_admin_id is null then raise exception 'No administrator is available for this test.'; end if;
  perform set_config('request.test_site_id', v_id, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);
  insert into public.public_sites (id, name, url, category, tags, aliases, icon, description, sort_order, created_at, updated_at)
  values (v_id, '测试公共网站', 'https://example.invalid/', '工具', array['a b'], array['alias one'],
          'data:image/x-icon;base64,QQ==', '测试说明', 42, '2020-01-01T00:00:00Z', '2020-01-01T00:00:01Z');
  select user_id into v_other_id from public.user_sites where user_id <> v_admin_id limit 1;
  perform set_config('request.test_has_other', (v_other_id is not null)::text, true);
  if v_other_id is not null then
    insert into public.user_sites (id, user_id, name, url, category, updated_at)
    values (v_id || '-other', v_other_id, '另一账户的测试网站', 'https://example.invalid/', '工具', '2020-01-01T00:00:01Z');
  end if;
end;
$$;

set local role authenticated;

do $$
declare
  v_admin_id uuid := (select auth.uid());
  v_id text := current_setting('request.test_site_id');
  v_updated_at timestamptz;
  v_changed integer;
  v_result jsonb;
  v_site jsonb := jsonb_build_object(
    'name', '测试网站', 'url', 'https://example.invalid/', 'category', '工具',
    'tags', jsonb_build_array('a b'), 'aliases', jsonb_build_array('alias one'),
    'icon', 'data:image/x-icon;base64,QQ==', 'description', '测试说明'
  );
begin
  if current_setting('request.test_has_other') = 'true' then
    if exists (select 1 from public.user_sites where id = v_id || '-other') then
      raise exception 'Admin can read another user''s private site.';
    end if;
    begin
      perform public.move_site_visibility(v_id || '-other', 'private', 'public', '2020-01-01T00:00:01Z'::timestamptz, v_site);
      raise exception 'Admin was allowed to move another user''s private site.';
    exception when serialization_failure then null;
    end;
    if exists (select 1 from public.public_sites where id = v_id || '-other') then
      raise exception 'Another user''s private site became public.';
    end if;
  end if;
  select updated_at into v_updated_at from public.public_sites where id = v_id;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  update public.public_sites set name = '不应成功' where id = v_id;
  get diagnostics v_changed = row_count;
  if v_changed <> 0 then raise exception 'Non-admin modified a public site.'; end if;
  delete from public.public_sites where id = v_id;
  get diagnostics v_changed = row_count;
  if v_changed <> 0 then raise exception 'Non-admin deleted a public site.'; end if;
  begin
    insert into public.public_sites (id, name, url, category)
    values (v_id || '-forbidden', '不应成功', 'https://example.invalid/', '工具');
    raise exception 'Non-admin inserted a public site.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.move_site_visibility(v_id, 'public', 'private', v_updated_at, v_site);
    raise exception 'Non-admin was allowed to change a public site.';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);
  v_result := public.move_site_visibility(v_id, 'public', 'private', v_updated_at, v_site);
  if v_result->>'id' <> v_id or v_result->>'user_id' <> v_admin_id::text
    or (v_result->>'source_public_sort_order')::integer <> 42
    or v_result->>'icon' <> 'data:image/x-icon;base64,QQ=='
    or v_result->'tags' <> jsonb_build_array('a b') then
    raise exception 'Public to private move lost data.';
  end if;
  if exists (select 1 from public.public_sites where id = v_id)
    or not exists (select 1 from public.user_sites where id = v_id and user_id = v_admin_id) then
    raise exception 'Public to private move did not move exactly one record.';
  end if;

  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  if exists (select 1 from public.user_sites where id = v_id) then
    raise exception 'Another user can read a private site.';
  end if;
  update public.user_sites set name = '不应成功' where id = v_id;
  get diagnostics v_changed = row_count;
  if v_changed <> 0 then raise exception 'Another user modified a private site.'; end if;
  begin
    perform public.move_site_visibility(v_id, 'private', 'public', (v_result->>'updated_at')::timestamptz, v_site);
    raise exception 'Non-admin was allowed to change visibility.';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);

  v_result := public.move_site_visibility(v_id, 'private', 'public', (v_result->>'updated_at')::timestamptz, v_site);
  if (v_result->>'sort_order')::integer <> 42
    or (v_result->>'created_at')::timestamptz <> '2020-01-01T00:00:00Z'::timestamptz
    or v_result->>'icon' <> 'data:image/x-icon;base64,QQ=='
    or v_result->'aliases' <> jsonb_build_array('alias one') then
    raise exception 'Private to public move lost data.';
  end if;
  if exists (select 1 from public.user_sites where id = v_id)
    or not exists (select 1 from public.public_sites where id = v_id) then
    raise exception 'Private to public move did not move exactly one record.';
  end if;

  begin
    perform public.move_site_visibility(v_id, 'public', 'private', '2020-01-01T00:00:01Z'::timestamptz, v_site);
    raise exception 'Stale version was allowed to overwrite a site.';
  exception when serialization_failure then null;
  end;
  if not exists (select 1 from public.public_sites where id = v_id) then
    raise exception 'Stale version changed the original site.';
  end if;

  insert into public.user_sites (id, user_id, name, url, category)
  values (v_id, v_admin_id, '占位', 'https://example.invalid/', '工具');
  begin
    perform public.move_site_visibility(v_id, 'public', 'private', (v_result->>'updated_at')::timestamptz, v_site);
    raise exception 'Duplicate destination was allowed.';
  exception when unique_violation then null;
  end;
  if not exists (select 1 from public.public_sites where id = v_id)
    or not exists (select 1 from public.user_sites where id = v_id and name = '占位') then
    raise exception 'Duplicate destination changed the existing records.';
  end if;
end;
$$;

rollback;
