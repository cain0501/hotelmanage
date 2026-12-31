-- Round 8: account-scoped hotel identity/eligibility fields used by the
-- on-demand travel planner. Additive and nullable/defaulted only; no existing
-- profile, order, message or history row is rewritten.
begin;

-- hotel_profiles is an account-scoped private table introduced by an earlier
-- migration proposal. The production project already has it; a fresh local
-- README-style database may apply those proposals later. Keep this migration
-- additive and safe to replay, but do not create or alter a missing table.
do $round8$
begin
  if to_regclass('public.hotel_profiles') is not null then
    alter table public.hotel_profiles
      add column if not exists chain_code text not null default '',
      add column if not exists hotel_code text not null default '',
      add column if not exists sabre_code text not null default '',
      add column if not exists directrate_hotel_code text not null default '',
      add column if not exists loyalty_program text not null default '',
      add column if not exists points_eligibility text not null default 'unknown'
        check (points_eligibility in ('confirmed', 'not_applicable', 'unknown')),
      add column if not exists perks_eligibility text not null default 'unknown'
        check (perks_eligibility in ('confirmed', 'not_applicable', 'unknown')),
      add column if not exists eligibility_verified_at timestamptz,
      add column if not exists profile_verified_at timestamptz;

    comment on column public.hotel_profiles.points_eligibility is
      'Round 8: confirmed / not_applicable / unknown; only confirmed may trigger an automatic Directrate points lookup.';
    comment on column public.hotel_profiles.perks_eligibility is
      'Round 8: confirmed / not_applicable / unknown; only confirmed may trigger an automatic FlyBest benefits lookup.';

    -- A confirmed eligibility is only trusted when the reviewer also recorded
    -- when it was verified. These constraints are additive for new rows; the
    -- columns did not exist before this migration, so no historical row fails.
    if not exists (
      select 1 from pg_constraint
      where conname = 'hotel_profiles_round8_points_verified'
        and conrelid = 'public.hotel_profiles'::regclass
    ) then
      alter table public.hotel_profiles
        add constraint hotel_profiles_round8_points_verified
        check (points_eligibility <> 'confirmed' or eligibility_verified_at is not null);
    end if;
    if not exists (
      select 1 from pg_constraint
      where conname = 'hotel_profiles_round8_perks_verified'
        and conrelid = 'public.hotel_profiles'::regclass
    ) then
      alter table public.hotel_profiles
        add constraint hotel_profiles_round8_perks_verified
        check (perks_eligibility <> 'confirmed' or eligibility_verified_at is not null);
    end if;

    -- The profile table is private but account-scoped and writable by its
    -- owner through the REST API. Eligibility and supplier identity codes gate
    -- paid supplier calls, so an authenticated client may keep normal profile
    -- fields but must never change these new verification fields. Service-role
    -- admin functions/back-office SQL remain the only writers. Unchanged values
    -- are allowed, so an ordinary read-modify-write of existing profile fields
    -- continues to work.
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
  end if;
end
$round8$;

commit;
