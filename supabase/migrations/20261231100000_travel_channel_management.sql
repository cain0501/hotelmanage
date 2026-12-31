-- Round 7: admin-managed travel price channels.
--
-- Secrets and OAuth tokens are never stored in travel_channel_settings and
-- never returned by an Edge Function. API keys remain in Supabase Secrets;
-- OAuth tokens live in a server-only table below with RLS enabled and no
-- client policies, so only the service-role Edge Function can read them.

create table if not exists public.travel_channel_settings (
  channel_id text primary key check (channel_id ~ '^[a-z][a-z0-9_]*$'),
  -- New rows are created by telemetry/test writes too. Defaulting these to
  -- false means saving telemetry or running a connection test can never
  -- implicitly enable a paid channel or add it to default comparison.
  enabled boolean not null default false,
  is_default boolean not null default false,
  -- Telemetry/test writes also create rows. Only an explicit admin save sets
  -- this marker; without it enabled/is_default are ignored by the server
  -- fallback, preserving "unset" versus "explicitly disabled".
  preference_configured boolean not null default false,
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
  auth_version integer not null default 1 check (auth_version >= 1),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (channel_id in ('flybest'))
);

create table if not exists public.travel_channel_oauth_tokens (
  channel_id text primary key check (channel_id in ('flybest')),
  access_token text not null default '',
  refresh_token text,
  token_type text,
  scope text,
  expires_at timestamptz,
  client_id text,
  redirect_uri text,
  obtained_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Authorization epoch. Connect/re-authorize increments it; disconnect bumps
  -- it and clears the token. Callbacks and refreshes persist only with an
  -- atomic compare-and-set on this version.
  auth_version integer not null default 0 check (auth_version >= 0)
);

-- Idempotent upgrades for a database where the first draft of this migration
-- created the tables without the version columns.
alter table public.travel_channel_oauth_states
  add column if not exists auth_version integer not null default 1 check (auth_version >= 1);
alter table public.travel_channel_oauth_tokens
  add column if not exists auth_version integer not null default 0 check (auth_version >= 0);
alter table public.travel_channel_settings
  add column if not exists preference_configured boolean not null default false;
-- Upgrade path from the first rework: explicit admin saves wrote updated_by,
-- while telemetry/test upserts did not. Preserve those real preferences; rows
-- created only by diagnostics remain "unset" and keep their catalogue default.
update public.travel_channel_settings
  set preference_configured = true
  where updated_by is not null;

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

-- ---------------------------------------------------------------------------
-- Travel history isolation
-- ---------------------------------------------------------------------------
-- Internal travel results contain channel ids, commission, cost, points
-- valuations and supplier notes. They must never be readable after a later
-- permission downgrade, so they are not persisted in assistant history at
-- all. Customer results are kept only when they were rebuilt from the server
-- whitelist and carry no internal keys. Existing rows are rewritten below.

create or replace function public.travel_history_json_has_internal(p_value jsonb, p_depth integer default 0)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  item_key text;
  item_value jsonb;
begin
  if p_value is null or p_depth > 24 then return true; end if;
  if jsonb_typeof(p_value) = 'object' then
    for item_key, item_value in select key, value from jsonb_each(p_value) loop
      if item_key = any (array[
        'channel_id', 'commission', 'commission_amount', 'commissionAmount', 'commission_known',
        'commission_currency', 'commission_rate_percent', 'commission_basis',
        'points_per_night', 'points_total', 'cash_copay', 'award_type', 'cents_per_point',
        'lowest_cash', 'reference_text', 'gross_total', 'net_total', 'net_known', 'price_basis',
        'rawDetails', 'raw_details', 'booking_url', 'bookingUrl', 'mini_program', 'provider',
        'provider_hotel_id', 'providerHotelId', 'latency_ms', 'is_sandbox', 'customer_quotes',
        'supplier_commission', 'profit', 'margin', 'internal_points_value'
      ]) then
        return true;
      end if;
      if public.travel_history_json_has_internal(item_value, p_depth + 1) then return true; end if;
    end loop;
  elsif jsonb_typeof(p_value) = 'array' then
    for item_value in select value from jsonb_array_elements(p_value) loop
      if public.travel_history_json_has_internal(item_value, p_depth + 1) then return true; end if;
    end loop;
  end if;
  return false;
end;
$$;

create or replace function public.assistant_messages_redact_internal_travel()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  travel jsonb;
  entry jsonb;
  safe_customer boolean := true;
begin
  if new.role <> 'assistant' or new.metadata is null or jsonb_typeof(new.metadata) <> 'object' then
    return new;
  end if;
  travel := new.metadata -> 'travel_results';
  if travel is null or jsonb_typeof(travel) <> 'array' then return new; end if;
  for entry in select value from jsonb_array_elements(travel) loop
    if coalesce(entry ->> 'customer_pricing', '') <> 'true'
      or coalesce((entry ->> 'customer_sanitized')::boolean, false) is not true
      or public.travel_history_json_has_internal(entry, 0) then
      safe_customer := false;
    end if;
  end loop;
  if safe_customer then return new; end if;
  new.metadata := jsonb_build_object(
    'travel_history_redacted', true,
    'travel_results', jsonb_build_array(jsonb_build_object(
      'kind', coalesce(travel -> 0 ->> 'kind', 'travel_reference'),
      'redacted', true,
      'note', '含内部旅行价格、佣金或估值的历史结果已隐藏，请按当前账号权限重新查询。'
    ))
  );
  new.content := '此条旅行查询包含仅内部可见的价格、佣金或估值信息，历史记录中已隐藏。请按当前账号权限重新查询。';
  return new;
end;
$$;

drop trigger if exists assistant_messages_redact_internal_travel on public.assistant_messages;
create trigger assistant_messages_redact_internal_travel
before insert or update on public.assistant_messages
for each row execute function public.assistant_messages_redact_internal_travel();

create or replace function public.assistant_tool_calls_redact_travel()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  reference jsonb;
begin
  if new.tool_name not in (
    'search_travel_hotels', 'get_travel_hotel_tags', 'get_travel_hotel_info', 'get_travel_hotel_rates',
    'compare_travel_hotels', 'search_travel_flights', 'search_travel_activities'
  ) then
    return new;
  end if;
  reference := case when jsonb_typeof(new.result) = 'object' then new.result -> 'travel_reference' else null end;
  new.result := jsonb_strip_nulls(jsonb_build_object(
    'travel_reference', jsonb_build_object(
      'kind', case when reference is not null then reference ->> 'kind' else null end,
      'redacted', true,
      'note', '旅行工具记录不保存原始明细，请重新查询。',
      'query', case when new.tool_name = 'search_travel_hotels' and reference is not null then reference -> 'query' else null end,
      'next_page_token', case when new.tool_name = 'search_travel_hotels' and reference is not null then reference -> 'next_page_token' else null end
    )
  ));
  new.error_message := '';
  return new;
end;
$$;

drop trigger if exists assistant_tool_calls_redact_travel on public.assistant_tool_calls;
create trigger assistant_tool_calls_redact_travel
before insert or update on public.assistant_tool_calls
for each row execute function public.assistant_tool_calls_redact_travel();

-- Rewrite already-stored history. Customer-safe rows are left intact; internal
-- rows become the same placeholder used by the trigger.
update public.assistant_messages
  set metadata = metadata
  where role = 'assistant'
    and jsonb_typeof(metadata -> 'travel_results') = 'array'
    and jsonb_array_length(metadata -> 'travel_results') > 0;

update public.assistant_tool_calls
  set result = result
  where tool_name in (
    'search_travel_hotels', 'get_travel_hotel_tags', 'get_travel_hotel_info', 'get_travel_hotel_rates',
    'compare_travel_hotels', 'search_travel_flights', 'search_travel_activities'
  );

-- Old conversation summaries may have memorized internal travel prices.
-- Clear only summaries linked to travel history; normal conversations stay.
update public.assistant_conversations conversation
  set summary = ''
  where exists (
    select 1 from public.assistant_messages message
    where message.conversation_id = conversation.id
      and jsonb_typeof(message.metadata -> 'travel_results') = 'array'
      and jsonb_array_length(message.metadata -> 'travel_results') > 0
  ) or exists (
    select 1 from public.assistant_tool_calls call
    where call.conversation_id = conversation.id
      and call.tool_name in (
        'search_travel_hotels', 'get_travel_hotel_tags', 'get_travel_hotel_info', 'get_travel_hotel_rates',
        'compare_travel_hotels', 'search_travel_flights', 'search_travel_activities'
      )
  );
