-- Verify visibility changes and category renames preserve pin order; rollback all fixtures.
begin;
set local statement_timeout = '15s';

do $$
declare
  v_admin uuid;
  v_other uuid;
  v_id text := 'navigation-pin-integration-test-' || txid_current()::text;
begin
  select user_id into v_admin from public.admin_users limit 1;
  select s.user_id into v_other from public.user_sites as s
  where s.user_id <> v_admin and not exists (select 1 from public.admin_users as a where a.user_id = s.user_id)
  limit 1;
  if v_admin is null or v_other is null then raise exception 'An administrator and an ordinary account are required.'; end if;
  perform set_config('request.pin_integration_id', v_id, true);
  perform set_config('request.pin_integration_admin', v_admin::text, true);
  perform set_config('request.pin_integration_other', v_other::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  insert into public.public_sites (id, name, url, category)
  values
    (v_id || '-a', '测试公共 A', 'https://example.invalid/', v_id || '-old'),
    (v_id || '-b', '测试公共 B', 'https://example.invalid/', v_id || '-old'),
    (v_id || '-target', '目标公共', 'https://example.invalid/', v_id || '-target');
  insert into public.user_sites (id, user_id, name, url, category)
  values
    (v_id || '-admin', v_admin, '管理员私密', 'https://example.invalid/', v_id || '-old'),
    (v_id || '-target-private', v_admin, '目标私密', 'https://example.invalid/', v_id || '-target'),
    (v_id || '-other', v_other, '其他用户私密', 'https://example.invalid/', v_id || '-old');
end;
$$;

set local role authenticated;
do $$
declare
  v_admin uuid := current_setting('request.pin_integration_admin')::uuid;
  v_other uuid := current_setting('request.pin_integration_other')::uuid;
  v_id text := current_setting('request.pin_integration_id');
  v_site jsonb;
  v_result jsonb;
  v_expected jsonb;
  v_site_time timestamptz;
  v_category_time timestamptz;
  v_target_global timestamptz;
  v_target_personal timestamptz;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  perform public.promote_navigation_item('personal', 'category', v_id || '-old');
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  v_result := public.promote_navigation_item('global', 'site', v_id || '-a');
  v_site_time := (v_result->>'pinned_at')::timestamptz;
  v_result := public.promote_navigation_item('global', 'category', v_id || '-old');
  v_category_time := (v_result->>'pinned_at')::timestamptz;
  select to_jsonb(s) into v_site from public.public_sites s where id = v_id || '-a';
  perform public.move_site_visibility(v_id || '-a', 'public', 'private', (v_site->>'updated_at')::timestamptz, v_site);
  if not exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_admin
    and item_type = 'site' and item_key = v_id || '-a' and pinned_at = v_site_time) then
    raise exception 'Public-to-private move lost the site pin.';
  end if;
  if exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_admin
    and item_type = 'category' and item_key = v_id || '-old') then
    raise exception 'A mixed category was copied to personal order too early.';
  end if;
  select to_jsonb(s) into v_site from public.public_sites s where id = v_id || '-b';
  perform public.move_site_visibility(v_id || '-b', 'public', 'private', (v_site->>'updated_at')::timestamptz, v_site);
  if not exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_admin
    and item_type = 'category' and item_key = v_id || '-old' and pinned_at = v_category_time) then
    raise exception 'Making the whole category private lost its order.';
  end if;

  v_result := public.promote_navigation_item('personal', 'site', v_id || '-a');
  v_site_time := (v_result->>'pinned_at')::timestamptz;
  v_result := public.promote_navigation_item('personal', 'category', v_id || '-old');
  v_category_time := (v_result->>'pinned_at')::timestamptz;
  select to_jsonb(s) into v_site from public.user_sites s where id = v_id || '-a';
  perform public.move_site_visibility(v_id || '-a', 'private', 'public', (v_site->>'updated_at')::timestamptz, v_site);
  if not exists (select 1 from public.navigation_order_pins where scope = 'global' and item_type = 'site'
    and item_key = v_id || '-a' and pinned_at = v_site_time)
    or not exists (select 1 from public.navigation_order_pins where scope = 'global' and item_type = 'category'
    and item_key = v_id || '-old' and pinned_at = v_category_time) then
    raise exception 'Private-to-public move lost the latest pin order.';
  end if;

  v_result := public.promote_navigation_item('global', 'category', v_id || '-target');
  v_target_global := (v_result->>'pinned_at')::timestamptz;
  v_result := public.promote_navigation_item('personal', 'category', v_id || '-target');
  v_target_personal := (v_result->>'pinned_at')::timestamptz;
  select jsonb_agg(item order by item->>'source', item->>'id') into v_expected from (
    select jsonb_build_object('source', 'public', 'id', id, 'updated_at', updated_at) as item from public.public_sites where category = v_id || '-old'
    union all
    select jsonb_build_object('source', 'private', 'id', id, 'updated_at', updated_at) as item from public.user_sites where category = v_id || '-old'
  ) as expected;
  begin
    perform public.rename_site_category(v_id || '-old', v_id || '-target', jsonb_set(v_expected, '{2,updated_at}', '"2000-01-01T00:00:00Z"'));
    raise exception 'A stale category rename was accepted.';
  exception when serialization_failure then null;
  end;
  if not exists (select 1 from public.navigation_order_pins where scope = 'global' and item_type = 'category' and item_key = v_id || '-old')
    or not exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_admin and item_type = 'category' and item_key = v_id || '-old') then
    raise exception 'Failed rename did not restore the original order pins.';
  end if;
  perform public.rename_site_category(v_id || '-old', v_id || '-target', v_expected);
  if not exists (select 1 from public.navigation_order_pins where scope = 'global' and item_type = 'category'
    and item_key = v_id || '-target' and pinned_at = v_target_global)
    or not exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_admin and item_type = 'category'
    and item_key = v_id || '-target' and pinned_at = v_target_personal) then
    raise exception 'Renaming into a pinned category lost the newer order.';
  end if;
  if exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_admin
    and item_type = 'category' and item_key = v_id || '-old') then
    raise exception 'The old personal category pin was not removed.';
  end if;

  select jsonb_agg(jsonb_build_object('id', id, 'updated_at', updated_at) order by id) into v_expected
  from public.public_sites where category = v_id || '-target';
  perform public.move_category_site_visibility(v_id || '-target', 'private', v_expected);
  if not exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_admin
    and item_type = 'category' and item_key = v_id || '-target' and pinned_at = v_target_personal)
    or not exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_admin
    and item_type = 'site' and item_key = v_id || '-a' and pinned_at = v_site_time) then
    raise exception 'Making the whole category private lost the latest pins.';
  end if;
  select jsonb_agg(jsonb_build_object('id', id, 'updated_at', updated_at) order by id) into v_expected
  from public.user_sites where category = v_id || '-target';
  perform public.move_category_site_visibility(v_id || '-target', 'public', v_expected);
  if not exists (select 1 from public.navigation_order_pins where scope = 'global' and item_type = 'category'
    and item_key = v_id || '-target' and pinned_at = v_target_personal)
    or not exists (select 1 from public.navigation_order_pins where scope = 'global' and item_type = 'site'
    and item_key = v_id || '-a' and pinned_at = v_site_time) then
    raise exception 'Making the whole category public lost the latest pins.';
  end if;
  insert into public.public_sites (id, name, url, category)
  values (v_id || '-newest', '最近置顶分类', 'https://example.invalid/', v_id || '-newest-category');
  v_result := public.promote_navigation_item('global', 'category', v_id || '-newest-category');
  v_category_time := (v_result->>'pinned_at')::timestamptz;
  select jsonb_agg(jsonb_build_object('source', 'public', 'id', id, 'updated_at', updated_at) order by id) into v_expected
  from public.public_sites where category = v_id || '-newest-category';
  perform public.rename_site_category(v_id || '-newest-category', v_id || '-target', v_expected);
  if not exists (select 1 from public.navigation_order_pins where scope = 'global' and item_type = 'category'
    and item_key = v_id || '-target' and pinned_at = v_category_time) then
    raise exception 'Merging a newer pinned category did not keep its order.';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  if not exists (select 1 from public.navigation_order_pins where scope = 'personal' and owner_id = v_other
    and item_type = 'category' and item_key = v_id || '-old')
    or not exists (select 1 from public.user_sites where id = v_id || '-other' and category = v_id || '-old') then
    raise exception 'The rename changed another user''s private category or pin.';
  end if;
end;
$$;

rollback;
