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
  chain_code text not null default '',
  hotel_code text not null default '',
  sabre_code text not null default '',
  directrate_hotel_code text not null default '',
  loyalty_program text not null default '',
  points_eligibility text not null default 'unknown'
    check (points_eligibility in ('confirmed', 'not_applicable', 'unknown'))
    check (points_eligibility <> 'confirmed' or eligibility_verified_at is not null),
  perks_eligibility text not null default 'unknown'
    check (perks_eligibility in ('confirmed', 'not_applicable', 'unknown'))
    check (perks_eligibility <> 'confirmed' or eligibility_verified_at is not null),
  eligibility_verified_at timestamptz,
  profile_verified_at timestamptz,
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

-- Keep the fresh-database definition in sync with the Round 8 additive
-- migration. Eligibility/identity fields gate paid supplier calls and may only
-- be written by service-role admin code/back-office SQL, never by the account
-- owner through REST.
create or replace function public.guard_round8_hotel_profile_verification()
returns trigger
language plpgsql
set search_path = public
as $round8fn$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      if coalesce(new.chain_code, '') <> ''
         or coalesce(new.hotel_code, '') <> ''
         or coalesce(new.sabre_code, '') <> ''
         or coalesce(new.directrate_hotel_code, '') <> ''
         or coalesce(new.loyalty_program, '') <> ''
         or new.points_eligibility is distinct from 'unknown'
         or new.perks_eligibility is distinct from 'unknown'
         or new.eligibility_verified_at is not null
         or new.profile_verified_at is not null then
        raise exception '酒店资格与验证字段仅服务端管理员可写入'
          using errcode = '42501';
      end if;
    elsif tg_op = 'UPDATE' then
      if new.chain_code is distinct from old.chain_code
         or new.hotel_code is distinct from old.hotel_code
         or new.sabre_code is distinct from old.sabre_code
         or new.directrate_hotel_code is distinct from old.directrate_hotel_code
         or new.loyalty_program is distinct from old.loyalty_program
         or new.points_eligibility is distinct from old.points_eligibility
         or new.perks_eligibility is distinct from old.perks_eligibility
         or new.eligibility_verified_at is distinct from old.eligibility_verified_at
         or new.profile_verified_at is distinct from old.profile_verified_at then
        raise exception '酒店资格与验证字段仅服务端管理员可写入'
          using errcode = '42501';
      end if;
    end if;
  end if;
  return new;
end
$round8fn$;

drop trigger if exists round8_hotel_profile_verification_guard on public.hotel_profiles;
create trigger round8_hotel_profile_verification_guard
  before insert or update on public.hotel_profiles
  for each row execute function public.guard_round8_hotel_profile_verification();
commit;
