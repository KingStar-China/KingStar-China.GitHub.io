begin;

-- One row makes reordering and edits an atomic update. Only administrators may update it.
create table if not exists public.search_engine_settings (
  id text primary key check (id = 'main'),
  revision bigint not null default 1 check (revision > 0),
  engines jsonb not null check (
    jsonb_typeof(engines) = 'array' and jsonb_array_length(engines) between 1 and 99
  )
);

insert into public.search_engine_settings (id, engines) values ('main', $engines$
[
  {"id":"yuanbao","label":"元宝搜索","priority":1,"placeholder":"用元宝搜索网页和资料","urlTemplate":"https://so.qq.com/isearch?query={query}&quick=1"},
  {"id":"engine-1774502120450","label":"搜狗","priority":2,"placeholder":"用搜狗搜索“微信公众号”","urlTemplate":"https://weixin.sogou.com/weixin?type=2&s_from=input&query={query}"},
  {"id":"baidu","label":"百度","priority":3,"placeholder":"用百度搜索网页、中文内容和资讯","urlTemplate":"https://www.baidu.com/s?wd={query}"},
  {"id":"google","label":"Google","priority":4,"placeholder":"用 Google 搜索全球网页和资料","urlTemplate":"https://www.google.com/search?q={query}"},
  {"id":"engine-1776480273264","label":"Yandex","priority":5,"placeholder":"Yandex：俄罗斯第一","urlTemplate":"https://yandex.com/search?text={query}"},
  {"id":"engine-1776479358594","label":"雅虎","priority":6,"placeholder":"Yahoo：曾经我们是世界第一","urlTemplate":"https://search.yahoo.com/search?p={query}"},
  {"id":"bing","label":"Bing","priority":7,"placeholder":"用 Bing 搜索网页、图片和问答","urlTemplate":"https://www.bing.com/search?q={query}"},
  {"id":"engine-1776479643699","label":"Naver","priority":8,"placeholder":"韩国第一","urlTemplate":"https://search.naver.com/search.naver?&query={query}"}
]
$engines$::jsonb) on conflict (id) do nothing;

alter table public.search_engine_settings enable row level security;
revoke all on table public.search_engine_settings from public, anon, authenticated;
grant select on table public.search_engine_settings to anon, authenticated;
grant update (engines, revision) on table public.search_engine_settings to authenticated;

drop policy if exists "read search engine settings" on public.search_engine_settings;
create policy "read search engine settings" on public.search_engine_settings
for select to anon, authenticated using (true);

drop policy if exists "update search engine settings as admin" on public.search_engine_settings;
create policy "update search engine settings as admin" on public.search_engine_settings
for update to authenticated
using (exists (select 1 from public.admin_users where user_id = (select auth.uid())))
with check (exists (select 1 from public.admin_users where user_id = (select auth.uid())));

commit;
