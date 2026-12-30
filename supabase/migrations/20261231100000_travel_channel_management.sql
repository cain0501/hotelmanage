-- Round 7: admin-managed travel price channels.
--
-- Secrets and OAuth tokens are never stored in travel_channel_settings and
-- never returned by an Edge Function. API keys remain in Supabase Secrets;
-- OAuth tokens live in a server-only table below with RLS enabled and no
-- client policies, so only the service-role Edge Function can read them.

create table if not exists public.travel_channel_settings (
  channel_id text primary key check (channel_id ~ '^[a-z][a-z0-9_]*$'),
  enabled boolean not null default true,
  is_default boolean not null default true,
  last_test_status text not null default 'never' check (last_test_status in ('never', 'success', 'failed')),
  last_test_message text not null default '',
  last_test_latency_ms integer check (last_test_latency_ms is null or last_test_latency_ms >= 0),
  last_test_at timestamptz,
  last_success_at timestamptz,
  last_query_status text not null default 'never' check (last_query_status in ('never', 'success', 'failed')),
  last_query_message text not null default '',
  last_query_latency_ms integer check (last_query_latency_ms is null or last_query_latency_ms >= 0),
  last_query_at timestamptz,
  last_query_success_at timestamptz,
  quota_remaining numeric,
  quota_total numeric,
  quota_unit text,
  quota_note text,
  auth_expires_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint travel_channel_default_requires_enabled check (not is_default or enabled)
);

create table if not exists public.travel_channel_oauth_states (
  state text primary key,
  channel_id text not null,
  actor_user_id uuid not null references auth.users(id) on delete cascade,
  code_verifier text not null,
  client_id text not null,
  redirect_uri text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (channel_id in ('flybest'))
);

create table if not exists public.travel_channel_oauth_tokens (
  channel_id text primary key check (channel_id in ('flybest')),
  access_token text not null,
  refresh_token text,
  token_type text,
  scope text,
  expires_at timestamptz,
  client_id text,
  redirect_uri text,
  obtained_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.travel_channel_set_updated_at()
returns trigger language plpgsql security invoker set search_path = public
as $$ begin new.updated_at = now(); return new; end; $$;

drop trigger if exists travel_channel_settings_set_updated_at on public.travel_channel_settings;
create trigger travel_channel_settings_set_updated_at
before update on public.travel_channel_settings
for each row execute function public.travel_channel_set_updated_at();

drop trigger if exists travel_channel_oauth_tokens_set_updated_at on public.travel_channel_oauth_tokens;
create trigger travel_channel_oauth_tokens_set_updated_at
before update on public.travel_channel_oauth_tokens
for each row execute function public.travel_channel_set_updated_at();

alter table public.travel_channel_settings enable row level security;
alter table public.travel_channel_oauth_states enable row level security;
alter table public.travel_channel_oauth_tokens enable row level security;

drop policy if exists travel_channel_settings_admin on public.travel_channel_settings;
create policy travel_channel_settings_admin on public.travel_channel_settings
for all to authenticated
using (public.is_current_user_admin())
with check (public.is_current_user_admin());

-- OAuth state and tokens have RLS enabled and intentionally no policies, and
-- are not granted to anon/authenticated. Only service-role Edge Functions may
-- read or write them.
revoke all on public.travel_channel_oauth_states from anon, authenticated;
revoke all on public.travel_channel_oauth_tokens from anon, authenticated;

comment on table public.travel_channel_settings is
  'Admin UI preferences and latest safe connection-test metadata for travel price channels. Never stores credentials.';
comment on table public.travel_channel_oauth_tokens is
  'Server-only OAuth tokens (currently FlyBest). RLS enabled with no client policies; service-role access only.';
