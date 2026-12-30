-- Private, account-scoped confirmed matches. Never persist supplier photo URLs.
begin;
create table public.hotel_profiles (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  match_key text not null check (length(match_key) between 3 and 500),
  city text not null, hotel_name text not null, hotel_name_en text not null default '',
  provider_id text not null default '', address text not null default '', stars text not null default '',
  aliases text[] not null default '{}',
  manual_cover text not null default '' check (manual_cover='' or manual_cover like 'https://%'),
  cover_until date,
  updated_at timestamptz not null default now(),
  primary key (user_id,match_key)
);
alter table public.hotel_profiles enable row level security;
revoke all on public.hotel_profiles from public, anon, authenticated;
grant select,insert,update,delete on public.hotel_profiles to authenticated;
create policy hotel_read on public.hotel_profiles for select to authenticated
 using (user_id=auth.uid() and public.has_feature('orders.view'));
create policy hotel_write on public.hotel_profiles for all to authenticated
 using (user_id=auth.uid() and public.has_feature('orders.view') and public.has_feature('orders.edit'))
 with check (user_id=auth.uid() and public.has_feature('orders.view') and public.has_feature('orders.edit'));
commit;
