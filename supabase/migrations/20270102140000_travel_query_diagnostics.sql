-- Round 10 P0: isolated query diagnostics and offline replay data.
--
-- Diagnostic detail is service-role only (admin Edge Function enforces the
-- specialized administrator check). No authenticated/anon policy is created,
-- so ordinary users and internal price viewers cannot read or export it.
begin;

create table if not exists public.travel_query_traces (
  trace_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id text,
  run_id text,
  tool_call_id text,
  tool_name text,
  parent_trace_id text,
  entry text not null default 'chat' check (entry in ('chat', 'direct', 'refresh', 'replay', 'legacy')),
  schema_version integer not null default 1,
  status text not null default 'unknown',
  started_at timestamptz not null,
  completed_at timestamptz not null,
  duration_ms integer not null default 0 check (duration_ms >= 0),
  query jsonb not null default '{}'::jsonb,
  permission_snapshot jsonb not null default '{}'::jsonb,
  config_snapshot jsonb not null default '{}'::jsonb,
  decision jsonb not null default '{}'::jsonb,
  result_summary jsonb not null default '{}'::jsonb,
  events jsonb not null default '[]'::jsonb,
  sample_allowed boolean not null default false,
  sample_storage text not null default 'not_permitted_metadata_only',
  samples jsonb,
  retention_until timestamptz not null,
  sample_retention_until timestamptz,
  anomaly boolean not null default false,
  warning jsonb,
  model_referenced_offer_ids jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.travel_trace_channels (
  id bigserial primary key,
  trace_id text not null references public.travel_query_traces(trace_id) on delete cascade,
  user_id uuid not null,
  order_index integer not null default 0,
  channel_id text not null default '',
  channel_label text not null default '',
  role text not null default '',
  status text not null default '',
  message text not null default '',
  retrieved_at timestamptz,
  latency_ms integer,
  error_code text not null default '',
  cache_hit boolean not null default false,
  cache_source_trace_id text not null default '',
  requested boolean not null default false,
  selection text not null default '',
  enabled boolean not null default false,
  state text not null default '',
  retries integer not null default 0,
  upstream_declared_rows integer,
  upstream_received_rows integer,
  upstream_truncated boolean not null default false,
  identity_lookup text not null default '',
  metadata_safe jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.travel_trace_offers (
  id bigserial primary key,
  trace_id text not null references public.travel_query_traces(trace_id) on delete cascade,
  user_id uuid not null,
  order_index integer not null default 0,
  source_row_id text not null default '',
  raw_index integer,
  channel_id text not null default '',
  offer_id text not null default '',
  customer_offer_id text not null default '',
  price_kind text not null default '',
  parse_status text not null default '',
  parse_reasons jsonb not null default '[]'::jsonb,
  field_basis jsonb not null default '{}'::jsonb,
  classification text not null default '',
  visibility_internal boolean not null default false,
  visibility_customer boolean not null default false,
  filter_reasons jsonb not null default '[]'::jsonb,
  group_key text not null default '',
  group_representative boolean not null default false,
  page integer,
  model_referenced boolean not null default false,
  display_status text not null default 'unknown'
    check (display_status in ('unknown', 'rendered', 'not_rendered')),
  currency text not null default '',
  total_price numeric,
  price_per_night numeric,
  tax_included boolean,
  room_name text not null default '',
  rate_plan_name text not null default '',
  meal_plan text not null default '',
  cancellation_summary text not null default '',
  benefits_summary text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.travel_trace_displays (
  id bigserial primary key,
  trace_id text not null references public.travel_query_traces(trace_id) on delete cascade,
  user_id uuid not null,
  source text not null default 'client_receipt',
  rendered_offer_ids jsonb not null default '[]'::jsonb,
  filters jsonb not null default '{}'::jsonb,
  page integer not null default 1,
  collapsed_groups jsonb not null default '[]'::jsonb,
  received_at timestamptz not null default now()
);

create table if not exists public.travel_diagnostic_alerts (
  id bigserial primary key,
  trace_id text,
  user_id uuid,
  kind text not null default 'unknown',
  message text not null default '',
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table if not exists public.travel_replay_samples (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '',
  source_trace_id text,
  sample jsonb not null default '{}'::jsonb,
  permission_confirmed boolean not null default false,
  redaction_reviewed boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days')
);

create index if not exists travel_query_traces_user_time_idx
  on public.travel_query_traces (user_id, started_at desc);
create index if not exists travel_query_traces_completed_idx
  on public.travel_query_traces (completed_at desc);
create index if not exists travel_query_traces_retention_idx
  on public.travel_query_traces (retention_until);
create index if not exists travel_trace_channels_trace_idx
  on public.travel_trace_channels (trace_id, order_index);
create index if not exists travel_trace_offers_trace_idx
  on public.travel_trace_offers (trace_id, order_index);
create index if not exists travel_trace_offers_source_idx
  on public.travel_trace_offers (trace_id, source_row_id);
create index if not exists travel_trace_offers_offer_idx
  on public.travel_trace_offers (offer_id);
create index if not exists travel_trace_displays_trace_idx
  on public.travel_trace_displays (trace_id, received_at desc);
create index if not exists travel_diagnostic_alerts_created_idx
  on public.travel_diagnostic_alerts (created_at desc);

alter table public.travel_query_traces enable row level security;
alter table public.travel_trace_channels enable row level security;
alter table public.travel_trace_offers enable row level security;
alter table public.travel_trace_displays enable row level security;
alter table public.travel_diagnostic_alerts enable row level security;
alter table public.travel_replay_samples enable row level security;

revoke all on public.travel_query_traces from anon, authenticated;
revoke all on public.travel_trace_channels from anon, authenticated;
revoke all on public.travel_trace_offers from anon, authenticated;
revoke all on public.travel_trace_displays from anon, authenticated;
revoke all on public.travel_diagnostic_alerts from anon, authenticated;
revoke all on public.travel_replay_samples from anon, authenticated;
revoke all on sequence public.travel_trace_channels_id_seq from anon, authenticated;
revoke all on sequence public.travel_trace_offers_id_seq from anon, authenticated;
revoke all on sequence public.travel_trace_displays_id_seq from anon, authenticated;
revoke all on sequence public.travel_diagnostic_alerts_id_seq from anon, authenticated;

comment on table public.travel_query_traces is
  'Round 10 service-role-only query trace. Metadata 90 days, samples max 7 days, anomaly 30 days unless supplier authorization requires shorter.';
comment on table public.travel_trace_offers is
  'One row per received supplier quote block with stable source id, parse state, role visibility, filter reasons, page and reference receipt.';
comment on table public.travel_trace_displays is
  'Client render receipts. Absence means display state is unknown, never assumed seen.';
comment on table public.travel_replay_samples is
  'Only reviewed, redacted or synthetic samples with explicit retention permission may be saved here.';

create or replace function public.purge_travel_diagnostics(
  p_metadata_days integer default 90,
  p_sample_days integer default 7,
  p_anomaly_days integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  cleared_samples integer := 0;
  deleted_traces integer := 0;
  deleted_samples integer := 0;
  deleted_displays integer := 0;
begin
  p_metadata_days := greatest(1, least(coalesce(p_metadata_days, 90), 3650));
  p_sample_days := greatest(1, least(coalesce(p_sample_days, 7), p_metadata_days));
  p_anomaly_days := greatest(1, least(coalesce(p_anomaly_days, 30), p_metadata_days));

  update public.travel_query_traces
     set samples = null,
         sample_storage = 'sample_expired',
         sample_retention_until = null,
         updated_at = now()
   where samples is not null
     and (sample_retention_until is null
          or sample_retention_until < now()
          or completed_at < now() - make_interval(days => p_sample_days));
  get diagnostics cleared_samples = row_count;

  delete from public.travel_query_traces
   where retention_until < now()
      or (anomaly and completed_at < now() - make_interval(days => p_anomaly_days))
      or (not anomaly and completed_at < now() - make_interval(days => p_metadata_days));
  get diagnostics deleted_traces = row_count;

  delete from public.travel_trace_displays
   where trace_id not in (select trace_id from public.travel_query_traces);
  get diagnostics deleted_displays = row_count;

  delete from public.travel_replay_samples
   where expires_at < now()
      or created_at < now() - make_interval(days => p_sample_days);
  get diagnostics deleted_samples = row_count;

  return jsonb_build_object(
    'cleared_samples', cleared_samples,
    'deleted_traces', deleted_traces,
    'deleted_displays', deleted_displays,
    'deleted_replay_samples', deleted_samples,
    'metadata_days', p_metadata_days,
    'sample_days', p_sample_days,
    'anomaly_days', p_anomaly_days,
    'ran_at', now()
  );
end;
$$;

revoke all on function public.purge_travel_diagnostics(integer, integer, integer) from public, anon, authenticated;

commit;
