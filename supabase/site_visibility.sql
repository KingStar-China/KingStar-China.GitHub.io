begin;

-- Retain the original public sort order if a site is later made public again.
alter table public.user_sites add column if not exists source_public_sort_order integer;

create or replace function public.move_site_visibility(
  p_site_id text,
  p_from_visibility text,
  p_to_visibility text,
  p_expected_updated_at timestamptz,
  p_site jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_public public.public_sites%rowtype;
  v_private public.user_sites%rowtype;
  v_result jsonb;
  v_tags text[];
  v_aliases text[];
  v_deleted integer;
begin
  -- SECURITY INVOKER keeps both tables' RLS in force. The extra check limits
  -- visibility changes to administrators, including private-to-public moves.
  if v_user_id is null or not exists (
    select 1 from public.admin_users where user_id = v_user_id
  ) then
    raise exception '只有管理员可以更改网站可见范围。' using errcode = '42501';
  end if;
  if p_site_id is null or p_site_id = '' or p_expected_updated_at is null
    or p_from_visibility is null or p_to_visibility is null
    or (p_from_visibility, p_to_visibility) not in (('public', 'private'), ('private', 'public')) then
    raise exception '网站或可见范围无效，请刷新后重试。' using errcode = '22023';
  end if;
  if jsonb_typeof(p_site) is distinct from 'object'
    or jsonb_typeof(p_site->'name') is distinct from 'string'
    or jsonb_typeof(p_site->'url') is distinct from 'string'
    or jsonb_typeof(p_site->'category') is distinct from 'string'
    or jsonb_typeof(p_site->'icon') is distinct from 'string'
    or jsonb_typeof(p_site->'description') is distinct from 'string'
    or jsonb_typeof(p_site->'tags') is distinct from 'array'
    or jsonb_typeof(p_site->'aliases') is distinct from 'array'
    or btrim(p_site->>'name') = '' or btrim(p_site->>'url') = '' or btrim(p_site->>'category') = '' then
    raise exception '网站内容格式无效。' using errcode = '22023';
  end if;

  select coalesce(array_agg(value order by ordinality), array[]::text[]) into v_tags
  from jsonb_array_elements_text(p_site->'tags') with ordinality as t(value, ordinality);
  select coalesce(array_agg(value order by ordinality), array[]::text[]) into v_aliases
  from jsonb_array_elements_text(p_site->'aliases') with ordinality as t(value, ordinality);

  if p_from_visibility = 'public' then
    select * into v_public from public.public_sites
    where id = p_site_id and updated_at = p_expected_updated_at for update;
    if not found then
      raise exception '网站已被修改或删除，请刷新后重试。' using errcode = '40001';
    end if;
    insert into public.user_sites as target
      (id, user_id, name, url, category, tags, aliases, icon, description, created_at, updated_at, source_public_sort_order)
    values
      (v_public.id, v_user_id, p_site->>'name', p_site->>'url', p_site->>'category', v_tags, v_aliases,
       p_site->>'icon', p_site->>'description', v_public.created_at, clock_timestamp(), v_public.sort_order)
    returning to_jsonb(target) into v_result;
    delete from public.public_sites where id = v_public.id;
    get diagnostics v_deleted = row_count;
  else
    select * into v_private from public.user_sites
    where id = p_site_id and user_id = v_user_id and updated_at = p_expected_updated_at for update;
    if not found then
      raise exception '网站已被修改或删除，请刷新后重试。' using errcode = '40001';
    end if;
    insert into public.public_sites as target
      (id, name, url, category, tags, aliases, icon, description, sort_order, created_at, updated_at)
    values
      (v_private.id, p_site->>'name', p_site->>'url', p_site->>'category', v_tags, v_aliases,
       p_site->>'icon', p_site->>'description', coalesce(v_private.source_public_sort_order, 0),
       v_private.created_at, clock_timestamp())
    returning to_jsonb(target) into v_result;
    delete from public.user_sites where id = v_private.id and user_id = v_user_id;
    get diagnostics v_deleted = row_count;
  end if;

  if v_deleted <> 1 then
    raise exception '无法移动原网站，请检查权限后重试。' using errcode = '42501';
  end if;

  return v_result;
end;
$$;

revoke all on function public.move_site_visibility(text, text, text, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.move_site_visibility(text, text, text, timestamptz, jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
