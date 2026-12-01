begin;

-- Move one confirmed category as a single transaction under the caller's RLS.
create or replace function public.move_category_site_visibility(
  p_category text,
  p_to_visibility text,
  p_expected_sites jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_source text;
  v_expected jsonb;
  v_site jsonb;
  v_result jsonb := '[]'::jsonb;
  v_count integer;
  v_expected_count integer;
begin
  if v_user_id is null or not exists (
    select 1 from public.admin_users where user_id = v_user_id
  ) then
    raise exception '只有管理员可以更改网站可见范围。' using errcode = '42501';
  end if;
  if p_category is null or btrim(p_category) = ''
    or p_to_visibility is null or p_to_visibility not in ('public', 'private')
    or jsonb_typeof(p_expected_sites) is distinct from 'array' then
    raise exception '分类或网站列表无效，请刷新后重试。' using errcode = '22023';
  end if;
  v_expected_count := jsonb_array_length(p_expected_sites);
  if v_expected_count = 0 or exists (
    select 1 from jsonb_array_elements(p_expected_sites) as e(item)
    where jsonb_typeof(item) is distinct from 'object'
      or jsonb_typeof(item->'id') is distinct from 'string'
      or btrim(item->>'id') = ''
      or jsonb_typeof(item->'updated_at') is distinct from 'string'
      or btrim(item->>'updated_at') = ''
  ) then
    raise exception '网站列表无效，请刷新后重试。' using errcode = '22023';
  end if;
  select count(distinct item->>'id') into v_count
  from jsonb_array_elements(p_expected_sites) as e(item);
  if v_count <> v_expected_count then
    raise exception '网站列表有重复项目，请刷新后重试。' using errcode = '22023';
  end if;

  v_source := case when p_to_visibility = 'public' then 'private' else 'public' end;
  if v_source = 'public' then
    select count(*) into v_count from public.public_sites where category = p_category;
  else
    select count(*) into v_count from public.user_sites where category = p_category and user_id = v_user_id;
  end if;
  if v_count <> v_expected_count then
    raise exception '分类中的网站已变化，请刷新后重试。' using errcode = '40001';
  end if;

  -- Consistent ordering avoids locking the same rows in different orders.
  for v_expected in
    select item from jsonb_array_elements(p_expected_sites) as e(item) order by item->>'id'
  loop
    v_site := null;
    if v_source = 'public' then
      select to_jsonb(s) into v_site from public.public_sites as s
      where s.id = v_expected->>'id' and s.category = p_category
        and s.updated_at = (v_expected->>'updated_at')::timestamptz
      for update;
    else
      select to_jsonb(s) into v_site from public.user_sites as s
      where s.id = v_expected->>'id' and s.category = p_category and s.user_id = v_user_id
        and s.updated_at = (v_expected->>'updated_at')::timestamptz
      for update;
    end if;
    if v_site is null then
      raise exception '分类中的网站已变化，请刷新后重试。' using errcode = '40001';
    end if;
    v_result := v_result || jsonb_build_array(public.move_site_visibility(
      v_site->>'id', v_source, p_to_visibility, (v_site->>'updated_at')::timestamptz, v_site
    ));
  end loop;

  if v_source = 'public' then
    select count(*) into v_count from public.public_sites where category = p_category;
  else
    select count(*) into v_count from public.user_sites where category = p_category and user_id = v_user_id;
  end if;
  if v_count <> 0 then
    raise exception '分类中的网站已变化，请刷新后重试。' using errcode = '40001';
  end if;
  return v_result;
end;
$$;

revoke all on function public.move_category_site_visibility(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.move_category_site_visibility(text, text, jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
