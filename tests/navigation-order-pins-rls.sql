-- Synthetic rows and pins only; everything is rolled back.
begin;
set local statement_timeout = '15s';

do $$
declare
  v_admin uuid;
  v_other uuid;
  v_id text := 'navigation-pin-test-' || txid_current()::text;
begin
  select user_id into v_admin from public.admin_users limit 1;
  select s.user_id into v_other from public.user_sites as s
  where s.user_id <> v_admin and not exists (select 1 from public.admin_users as a where a.user_id = s.user_id)
  limit 1;
  if v_admin is null or v_other is null then raise exception 'An administrator and an ordinary account are required.'; end if;
  perform set_config('request.pin_test_id', v_id, true);
  perform set_config('request.pin_test_admin', v_admin::text, true);
  perform set_config('request.pin_test_other', v_other::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  insert into public.public_sites (id, name, url, category)
  values
    (v_id || '-a', '测试公共 A', 'https://example.invalid/', v_id || '-public-a'),
    (v_id || '-b', '测试公共 B', 'https://example.invalid/', v_id || '-public-b');
  insert into public.user_sites (id, user_id, name, url, category)
  values
    (v_id || '-admin', v_admin, '管理员私密', 'https://example.invalid/', v_id || '-private-admin'),
    (v_id || '-other', v_other, '普通用户私密', 'https://example.invalid/', v_id || '-private-other');
end;
$$;

set local role authenticated;
do $$
declare
  v_admin uuid := current_setting('request.pin_test_admin')::uuid;
  v_other uuid := current_setting('request.pin_test_other')::uuid;
  v_id text := current_setting('request.pin_test_id');
  v_a timestamptz;
  v_b timestamptz;
  v_count integer;
begin
  if has_function_privilege('anon', 'public.promote_navigation_item(text,text,text)', 'execute') then
    raise exception 'Anonymous users can promote items.';
  end if;
  perform public.promote_navigation_item('global', 'site', v_id || '-a');
  perform public.promote_navigation_item('global', 'site', v_id || '-b');
  select pinned_at into v_a from public.navigation_order_pins where scope = 'global' and item_type = 'site' and item_key = v_id || '-a';
  select pinned_at into v_b from public.navigation_order_pins where scope = 'global' and item_type = 'site' and item_key = v_id || '-b';
  if v_b <= v_a then raise exception 'Later site pin did not move to the front.'; end if;
  perform public.promote_navigation_item('global', 'site', v_id || '-a');
  select pinned_at into v_a from public.navigation_order_pins where scope = 'global' and item_type = 'site' and item_key = v_id || '-a';
  if v_a <= v_b then raise exception 'Repinning a site did not move it back to the front.'; end if;

  perform public.promote_navigation_item('global', 'category', v_id || '-public-a');
  perform public.promote_navigation_item('global', 'category', v_id || '-public-b');
  select pinned_at into v_a from public.navigation_order_pins where scope = 'global' and item_type = 'category' and item_key = v_id || '-public-a';
  select pinned_at into v_b from public.navigation_order_pins where scope = 'global' and item_type = 'category' and item_key = v_id || '-public-b';
  if v_b <= v_a then raise exception 'Later category pin did not move to the front.'; end if;
  perform public.promote_navigation_item('global', 'category', v_id || '-public-a');
  select pinned_at into v_a from public.navigation_order_pins where scope = 'global' and item_type = 'category' and item_key = v_id || '-public-a';
  if v_a <= v_b then raise exception 'Repinning a category did not move it back to the front.'; end if;

  perform public.promote_navigation_item('personal', 'site', v_id || '-admin');
  perform public.promote_navigation_item('personal', 'category', v_id || '-private-admin');
  begin
    perform public.promote_navigation_item('global', 'category', v_id || '-private-admin');
    raise exception 'A private category was allowed as a global pin.';
  exception when invalid_parameter_value then null;
  end;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  if exists (select 1 from public.navigation_order_pins where item_key in (v_id || '-admin', v_id || '-private-admin')) then
    raise exception 'An ordinary user can read another user''s private pins.';
  end if;
  begin
    perform public.promote_navigation_item('global', 'site', v_id || '-a');
    raise exception 'An ordinary user changed the global order.';
  exception when insufficient_privilege then null;
  end;
  update public.navigation_order_pins set pinned_at = clock_timestamp() where scope = 'global' and item_key = v_id || '-a';
  get diagnostics v_count = row_count;
  if v_count <> 0 then raise exception 'An ordinary user directly updated a global pin.'; end if;
  delete from public.navigation_order_pins where scope = 'global' and item_key = v_id || '-a';
  get diagnostics v_count = row_count;
  if v_count <> 0 then raise exception 'An ordinary user directly deleted a global pin.'; end if;
  begin
    insert into public.navigation_order_pins (scope, item_type, item_key)
    values ('global', 'site', v_id || '-a');
    raise exception 'An ordinary user directly inserted a global pin.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.promote_navigation_item('personal', 'site', v_id || '-admin');
    raise exception 'An ordinary user pinned another user''s private site.';
  exception when invalid_parameter_value then null;
  end;
  perform public.promote_navigation_item('personal', 'site', v_id || '-other');
  perform public.promote_navigation_item('personal', 'category', v_id || '-private-other');
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  if exists (select 1 from public.navigation_order_pins where item_key in (v_id || '-other', v_id || '-private-other')) then
    raise exception 'Admin can read another user''s private pins.';
  end if;
end;
$$;

set local role anon;
do $$
declare v_id text := current_setting('request.pin_test_id');
begin
  if (select count(*) from public.navigation_order_pins where item_key like v_id || '%') <> 4 then
    raise exception 'Anonymous visibility does not match global public pins.';
  end if;
end;
$$;

reset role;
delete from public.public_sites where id in (current_setting('request.pin_test_id') || '-a', current_setting('request.pin_test_id') || '-b');
set local role anon;
do $$
declare v_id text := current_setting('request.pin_test_id');
begin
  if exists (select 1 from public.navigation_order_pins where item_key like v_id || '%') then
    raise exception 'An orphaned or private pin was exposed to anonymous users.';
  end if;
end;
$$;

rollback;
