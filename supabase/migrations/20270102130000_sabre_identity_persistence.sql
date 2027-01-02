-- Round 10 P0: server-verified Sabre hotel identity persistence.
--
-- hotel_profiles remains account-scoped. This migration only adds identity
-- verification metadata, a service-role-only history table and a stronger
-- write guard. It never rewrites an existing code or merges two profiles.
begin;

do $round10_identity$
begin
  if to_regclass('public.hotel_profiles') is not null then
    alter table public.hotel_profiles
      add column if not exists sabre_identity_status text not null default 'unverified',
      add column if not exists sabre_identity_source text not null default '',
      add column if not exists sabre_identity_aid text not null default '',
      add column if not exists sabre_verified_at timestamptz,
      add column if not exists sabre_validation_note text not null default '',
      add column if not exists sabre_manual_lock boolean not null default false,
      add column if not exists identity_version integer not null default 1,
      add column if not exists identity_updated_at timestamptz,
      add column if not exists country_code text not null default '';

    if not exists (
      select 1 from pg_constraint
      where conname = 'hotel_profiles_sabre_identity_status_check'
        and conrelid = 'public.hotel_profiles'::regclass
    ) then
      alter table public.hotel_profiles
        add constraint hotel_profiles_sabre_identity_status_check
        check (sabre_identity_status in ('unverified', 'verified', 'pending_confirmation', 'suspended'));
    end if;

    if not exists (
      select 1 from pg_constraint
      where conname = 'hotel_profiles_sabre_verified_pair_check'
        and conrelid = 'public.hotel_profiles'::regclass
    ) then
      alter table public.hotel_profiles
        add constraint hotel_profiles_sabre_verified_pair_check
        check (sabre_identity_status <> 'verified'
          or (length(btrim(chain_code)) > 0 and length(btrim(hotel_code)) > 0));
    end if;

    if not exists (
      select 1 from pg_constraint
      where conname = 'hotel_profiles_identity_version_check'
        and conrelid = 'public.hotel_profiles'::regclass
    ) then
      alter table public.hotel_profiles
        add constraint hotel_profiles_identity_version_check check (identity_version >= 1);
    end if;

    comment on column public.hotel_profiles.sabre_identity_status is
      'Round 10: unverified / verified / pending_confirmation / suspended. Only the trusted server flow may update it.';
    comment on column public.hotel_profiles.sabre_manual_lock is
      'A manual administrator mapping wins over automatic writes; conflicts are surfaced instead of overwritten.';
    comment on column public.hotel_profiles.identity_version is
      'Optimistic concurrency version for verified identity writes; stale queries cannot overwrite newer manual edits.';

    -- Identity and verification fields stay service-role only. Ordinary
    -- profile fields (cover, aliases, address, etc.) remain editable by the
    -- account owner through the existing row policy.
    create or replace function public.guard_round8_hotel_profile_verification()
    returns trigger
    language plpgsql
    set search_path = public
    as $guard$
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
             or new.profile_verified_at is not null
             or new.sabre_identity_status is distinct from 'unverified'
             or coalesce(new.sabre_identity_source, '') <> ''
             or coalesce(new.sabre_identity_aid, '') <> ''
             or new.sabre_verified_at is not null
             or coalesce(new.sabre_validation_note, '') <> ''
             or new.sabre_manual_lock is true
             or coalesce(new.identity_version, 1) <> 1
             or new.identity_updated_at is not null then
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
             or new.profile_verified_at is distinct from old.profile_verified_at
             or new.sabre_identity_status is distinct from old.sabre_identity_status
             or new.sabre_identity_source is distinct from old.sabre_identity_source
             or new.sabre_identity_aid is distinct from old.sabre_identity_aid
             or new.sabre_verified_at is distinct from old.sabre_verified_at
             or new.sabre_validation_note is distinct from old.sabre_validation_note
             or new.sabre_manual_lock is distinct from old.sabre_manual_lock
             or new.identity_version is distinct from old.identity_version
             or new.identity_updated_at is distinct from old.identity_updated_at
             or new.country_code is distinct from old.country_code then
            raise exception '酒店资格与验证字段仅服务端管理员可写入'
              using errcode = '42501';
          end if;
        end if;
      end if;
      return new;
    end
    $guard$;

    drop trigger if exists round8_hotel_profile_verification_guard on public.hotel_profiles;
    create trigger round8_hotel_profile_verification_guard
      before insert or update on public.hotel_profiles
      for each row execute function public.guard_round8_hotel_profile_verification();
  end if;
end
$round10_identity$;

create table if not exists public.hotel_profile_identity_history (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  match_key text not null,
  channel text not null default 'flybest',
  previous_chain_code text not null default '',
  previous_hotel_code text not null default '',
  previous_sabre_code text not null default '',
  new_chain_code text not null default '',
  new_hotel_code text not null default '',
  new_sabre_code text not null default '',
  new_status text not null default 'unverified',
  change_type text not null default 'identity_change',
  source text not null default '',
  aid text not null default '',
  note text not null default '',
  trace_id text,
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists hotel_profile_identity_history_user_idx
  on public.hotel_profile_identity_history (user_id, changed_at desc);
create index if not exists hotel_profile_identity_history_trace_idx
  on public.hotel_profile_identity_history (trace_id);

alter table public.hotel_profile_identity_history enable row level security;
revoke all on public.hotel_profile_identity_history from anon, authenticated;
revoke all on sequence public.hotel_profile_identity_history_id_seq from anon, authenticated;

comment on table public.hotel_profile_identity_history is
  'Round 10 append-only history for verified hotel identity changes. Service-role/admin endpoints only; clients never read or write it directly.';

commit;
