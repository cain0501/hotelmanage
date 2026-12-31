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
  end if;
end
$round8$;

commit;
