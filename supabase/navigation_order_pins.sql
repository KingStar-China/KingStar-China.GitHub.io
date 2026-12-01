begin;

-- Global pins are visible only while their public site/category still exists.
-- Personal pins are visible only to their owner and may reference only private sites.
create table if not exists public.navigation_order_pins (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('global', 'personal')),
  owner_id uuid references auth.users(id) on delete cascade,
  item_type text not null check (item_type in ('site', 'category')),
  item_key text not null check (btrim(item_key) <> ''),
  pinned_at timestamptz not null default clock_timestamp(),
  check ((scope = 'global' and owner_id is null) or (scope = 'personal' and owner_id is not null))
);

create unique index if not exists navigation_order_pins_global_unique
  on public.navigation_order_pins (item_type, item_key) where scope = 'global';
create unique index if not exists navigation_order_pins_personal_unique
  on public.navigation_order_pins (owner_id, item_type, item_key) where scope = 'personal';
create index if not exists navigation_order_pins_scope_owner_time
  on public.navigation_order_pins (scope, owner_id, pinned_at desc);

alter table public.navigation_order_pins enable row level security;

drop policy if exists "read global navigation order pins" on public.navigation_order_pins;
create policy "read global navigation order pins" on public.navigation_order_pins
for select to anon, authenticated
using (
  scope = 'global' and (
    (item_type = 'site' and exists (select 1 from public.public_sites where id = item_key))
    or (item_type = 'category' and exists (select 1 from public.public_sites where category = item_key))
  )
);

drop policy if exists "read own navigation order pins" on public.navigation_order_pins;
create policy "read own navigation order pins" on public.navigation_order_pins
for select to authenticated
using (scope = 'personal' and owner_id = (select auth.uid()));

drop policy if exists "insert permitted navigation order pins" on public.navigation_order_pins;
create policy "insert permitted navigation order pins" on public.navigation_order_pins
for insert to authenticated
with check (
  (scope = 'global' and owner_id is null
    and exists (select 1 from public.admin_users where user_id = (select auth.uid()))
    and ((item_type = 'site' and exists (select 1 from public.public_sites where id = item_key))
      or (item_type = 'category' and exists (select 1 from public.public_sites where category = item_key))))
  or (scope = 'personal' and owner_id = (select auth.uid())
    and ((item_type = 'site' and exists (select 1 from public.user_sites where id = item_key and user_id = (select auth.uid())))
      or (item_type = 'category' and exists (select 1 from public.user_sites where category = item_key and user_id = (select auth.uid())))))
);

drop policy if exists "update permitted navigation order pins" on public.navigation_order_pins;
create policy "update permitted navigation order pins" on public.navigation_order_pins
for update to authenticated
using (
  (scope = 'global' and owner_id is null and exists (select 1 from public.admin_users where user_id = (select auth.uid())))
  or (scope = 'personal' and owner_id = (select auth.uid()))
)
with check (
  (scope = 'global' and owner_id is null
    and exists (select 1 from public.admin_users where user_id = (select auth.uid()))
    and ((item_type = 'site' and exists (select 1 from public.public_sites where id = item_key))
      or (item_type = 'category' and exists (select 1 from public.public_sites where category = item_key))))
  or (scope = 'personal' and owner_id = (select auth.uid())
    and ((item_type = 'site' and exists (select 1 from public.user_sites where id = item_key and user_id = (select auth.uid())))
      or (item_type = 'category' and exists (select 1 from public.user_sites where category = item_key and user_id = (select auth.uid())))))
);

drop policy if exists "delete permitted navigation order pins" on public.navigation_order_pins;
create policy "delete permitted navigation order pins" on public.navigation_order_pins
for delete to authenticated
using (
  (scope = 'global' and owner_id is null and exists (select 1 from public.admin_users where user_id = (select auth.uid())))
  or (scope = 'personal' and owner_id = (select auth.uid()))
);

revoke all on table public.navigation_order_pins from public, anon, authenticated;
grant select on table public.navigation_order_pins to anon, authenticated;
grant insert, update, delete on table public.navigation_order_pins to authenticated;

create or replace function public.promote_navigation_item(p_scope text, p_item_type text, p_item_key text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_result jsonb;
begin
  if v_user_id is null then raise exception '请先登录。' using errcode = '42501'; end if;
  if p_scope is null or p_scope not in ('global', 'personal')
    or p_item_type is null or p_item_type not in ('site', 'category')
    or p_item_key is null or btrim(p_item_key) = '' then
    raise exception '网站或分类无效，请刷新后重试。' using errcode = '22023';
  end if;
  if p_scope = 'global' then
    if not exists (select 1 from public.admin_users where user_id = v_user_id) then
      raise exception '只有管理员可以调整公共排序。' using errcode = '42501';
    end if;
    if not ((p_item_type = 'site' and exists (select 1 from public.public_sites where id = p_item_key))
      or (p_item_type = 'category' and exists (select 1 from public.public_sites where category = p_item_key))) then
      raise exception '公共网站或分类不存在，请刷新后重试。' using errcode = '22023';
    end if;
    insert into public.navigation_order_pins as pin (scope, item_type, item_key, pinned_at)
    values ('global', p_item_type, p_item_key, clock_timestamp())
    on conflict (item_type, item_key) where scope = 'global'
    do update set pinned_at = greatest(clock_timestamp(), pin.pinned_at + interval '1 microsecond')
    returning to_jsonb(pin) into v_result;
  else
    if not ((p_item_type = 'site' and exists (select 1 from public.user_sites where user_id = v_user_id and id = p_item_key))
      or (p_item_type = 'category' and exists (select 1 from public.user_sites where user_id = v_user_id and category = p_item_key))) then
      raise exception '私密网站或分类不存在，请刷新后重试。' using errcode = '22023';
    end if;
    insert into public.navigation_order_pins as pin (scope, owner_id, item_type, item_key, pinned_at)
    values ('personal', v_user_id, p_item_type, p_item_key, clock_timestamp())
    on conflict (owner_id, item_type, item_key) where scope = 'personal'
    do update set pinned_at = greatest(clock_timestamp(), pin.pinned_at + interval '1 microsecond')
    returning to_jsonb(pin) into v_result;
  end if;
  return v_result;
end;
$$;

revoke all on function public.promote_navigation_item(text, text, text) from public, anon, authenticated;
grant execute on function public.promote_navigation_item(text, text, text) to authenticated;
notify pgrst, 'reload schema';
commit;
