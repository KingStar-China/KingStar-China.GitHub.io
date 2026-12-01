begin;

-- Rename all sites in one category while preserving each caller's RLS scope.
create or replace function public.rename_site_category(
  p_category text,
  p_new_category text,
  p_expected_sites jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_is_admin boolean;
  v_expected jsonb;
  v_site jsonb;
  v_result jsonb := '[]'::jsonb;
  v_count integer;
  v_public_count integer;
  v_private_count integer;
  v_expected_count integer;
  v_has_order_pins boolean := to_regclass('public.navigation_order_pins') is not null;
  v_global_pin timestamptz;
  v_personal_pin timestamptz;
begin
  if v_user_id is null then
    raise exception '请先登录。' using errcode = '42501';
  end if;
  select exists (select 1 from public.admin_users where user_id = v_user_id) into v_is_admin;
  if p_category is null or btrim(p_category) = '' or p_new_category is null
    or btrim(p_new_category) = '' or p_new_category <> btrim(p_new_category)
    or p_category = p_new_category or jsonb_typeof(p_expected_sites) is distinct from 'array' then
    raise exception '分类名称或网站列表无效，请刷新后重试。' using errcode = '22023';
  end if;
  v_expected_count := jsonb_array_length(p_expected_sites);
  if v_expected_count = 0 or exists (
    select 1 from jsonb_array_elements(p_expected_sites) as e(item)
    where jsonb_typeof(item) is distinct from 'object'
      or jsonb_typeof(item->'id') is distinct from 'string' or btrim(item->>'id') = ''
      or jsonb_typeof(item->'updated_at') is distinct from 'string' or btrim(item->>'updated_at') = ''
      or jsonb_typeof(item->'source') is distinct from 'string' or item->>'source' not in ('public', 'private')
  ) then
    raise exception '网站列表无效，请刷新后重试。' using errcode = '22023';
  end if;
  select count(distinct (item->>'source', item->>'id')),
         count(*) filter (where item->>'source' = 'public'),
         count(*) filter (where item->>'source' = 'private')
  into v_count, v_public_count, v_private_count
  from jsonb_array_elements(p_expected_sites) as e(item);
  if v_count <> v_expected_count then
    raise exception '网站列表有重复项目，请刷新后重试。' using errcode = '22023';
  end if;
  if not v_is_admin and v_public_count <> 0 then
    raise exception '只有管理员可以修改公共网站的分类。' using errcode = '42501';
  end if;

  select count(*) into v_count from public.user_sites where user_id = v_user_id and category = p_category;
  if v_count <> v_private_count then
    raise exception '分类中的网站已变化，请刷新后重试。' using errcode = '40001';
  end if;
  if v_is_admin then
    select count(*) into v_count from public.public_sites where category = p_category;
    if v_count <> v_public_count then
      raise exception '分类中的网站已变化，请刷新后重试。' using errcode = '40001';
    end if;
  end if;

  -- Move the caller's category order in the same transaction as the rename.
  if v_has_order_pins then
    if v_is_admin then
      select pinned_at into v_global_pin from public.navigation_order_pins
      where scope = 'global' and item_type = 'category' and item_key = p_category for update;
      if v_global_pin is not null then
        delete from public.navigation_order_pins where scope = 'global' and item_type = 'category' and item_key = p_category;
      end if;
    end if;
    select pinned_at into v_personal_pin from public.navigation_order_pins
    where scope = 'personal' and owner_id = v_user_id and item_type = 'category' and item_key = p_category for update;
    if v_personal_pin is not null then
      delete from public.navigation_order_pins
      where scope = 'personal' and owner_id = v_user_id and item_type = 'category' and item_key = p_category;
    end if;
  end if;

  for v_expected in
    select item from jsonb_array_elements(p_expected_sites) as e(item) order by item->>'source', item->>'id'
  loop
    v_site := null;
    if v_expected->>'source' = 'public' then
      update public.public_sites as s set category = p_new_category, updated_at = clock_timestamp()
      where s.id = v_expected->>'id' and s.category = p_category
        and s.updated_at = (v_expected->>'updated_at')::timestamptz
      returning to_jsonb(s) into v_site;
    else
      update public.user_sites as s set category = p_new_category, updated_at = clock_timestamp()
      where s.id = v_expected->>'id' and s.user_id = v_user_id and s.category = p_category
        and s.updated_at = (v_expected->>'updated_at')::timestamptz
      returning to_jsonb(s) into v_site;
    end if;
    if v_site is null then
      raise exception '分类中的网站已变化，请刷新后重试。' using errcode = '40001';
    end if;
    v_result := v_result || jsonb_build_array(jsonb_build_object('source', v_expected->>'source', 'site', v_site));
  end loop;

  select count(*) into v_count from public.user_sites where user_id = v_user_id and category = p_category;
  if v_count <> 0 then
    raise exception '分类中的网站已变化，请刷新后重试。' using errcode = '40001';
  end if;
  if v_is_admin then
    select count(*) into v_count from public.public_sites where category = p_category;
    if v_count <> 0 then
      raise exception '分类中的网站已变化，请刷新后重试。' using errcode = '40001';
    end if;
  end if;
  if v_has_order_pins and v_global_pin is not null
    and exists (select 1 from public.public_sites where category = p_new_category) then
    insert into public.navigation_order_pins as pin (scope, item_type, item_key, pinned_at)
    values ('global', 'category', p_new_category, v_global_pin)
    on conflict (item_type, item_key) where scope = 'global'
    do update set pinned_at = greatest(pin.pinned_at, excluded.pinned_at);
  end if;
  if v_has_order_pins and v_personal_pin is not null
    and exists (select 1 from public.user_sites where user_id = v_user_id and category = p_new_category) then
    insert into public.navigation_order_pins as pin (scope, owner_id, item_type, item_key, pinned_at)
    values ('personal', v_user_id, 'category', p_new_category, v_personal_pin)
    on conflict (owner_id, item_type, item_key) where scope = 'personal'
    do update set pinned_at = greatest(pin.pinned_at, excluded.pinned_at);
  end if;
  return v_result;
end;
$$;

revoke all on function public.rename_site_category(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.rename_site_category(text, text, jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
