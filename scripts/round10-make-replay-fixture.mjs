#!/usr/bin/env node
/**
 * Regenerate the fully synthetic Round 10 replay fixture. No supplier, model,
 * customer data, credentials or network are used.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import { buildInternalHotelOffer } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { flyBestOffersFromText } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import { safeAdapterSample } from '../supabase/functions/ai-accounting/travel-diagnostics.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const text = [
  '1 rates for hotel 00123',
  '',
  '[0] VIRTUOSO',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     USD 500 Tax-In · 500/nt · NEGOTIATED partner rate',
  '     room A1K · Deluxe King · bed 1x King Bed',
  '     desc DELUXE KING ROOM · CITY VIEW',
  '     tax breakdown: VAT USD 20.00',
  '     ✨partner benefits — included ONLY on this negotiated row: BREAKFAST FOR 2 · HOTEL 100CR',
].join('\n');
const nights = 2;
const parsed = flyBestOffersFromText(text, nights, 'USD', 'Synthetic Grand Hotel');
const adapter = {
  channelId: 'flybest',
  status: 'ok',
  offers: parsed.offers,
  retrievedAt: '2027-01-02T00:00:00.000Z',
  latencyMs: 12,
  metadata: {
    parse_mode: 'text_rates',
    declared_rows: parsed.declaredRows,
    received_rows: parsed.receivedRows,
    missing_rows: parsed.missingRows,
    advisor_rates: parsed.advisorRates,
    public_rates: parsed.publicRates,
  },
};
const ALL = ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator'];
const env = name => ({ TRAVEL_PROVIDER: 'rollinggo', FLYBEST_ACCESS_TOKEN: 'synthetic-only' })[name];
const rows = ALL.map(id => ({
  channel_id: id, preference_configured: true, enabled: id === 'flybest', is_default: id === 'flybest',
}));
const views = mergeTravelChannelSettings(travelChannelStatuses(env), rows, new Date('2027-01-02T00:00:00Z'));
const internal = buildInternalHotelOffer(parsed.offers[0], 'flybest', nights, 1, '权益价渠道二', 'fixture');
const trace = {
  trace_id: 'trq-synthetic-round10-0001',
  user_id: 'f0000000-0000-4000-8000-000000000010',
  conversation_id: 'synthetic-conversation',
  run_id: null,
  tool_name: 'compare_travel_hotels',
  entry: 'direct',
  schema_version: 1,
  status: 'completed',
  started_at: '2027-01-02T00:00:00.000Z',
  completed_at: '2027-01-02T00:00:00.012Z',
  duration_ms: 12,
  query: {
    hotel_name: 'Synthetic Grand Hotel', hotel_name_en: 'Synthetic Grand Hotel', city: 'Testville', country: 'JP',
    check_in: '2027-03-10', check_out: '2027-03-12', nights, rooms: 1, adults_per_room: 2,
    children: 0, child_ages: [], currency: 'USD', channels_mode: 'requested',
    requested_channels: ['flybest'], room_keyword: null,
  },
  permission_snapshot: {
    role: 'internal', customer_view: false, customer_points_view: false,
    travel_raw_price: true, admin_diagnostics: true,
  },
  config_snapshot: {
    settings_ready: true,
    channels: views.map(view => ({
      id: view.id, label: view.label, enabled: view.enabled, state: view.state,
      is_default: view.isDefault, is_helper: view.isHelper, available: view.available,
    })),
    effective_views: views,
    currency_rates: null,
    mytour_helper_available: false,
    profile_identity: {
      chain_code: 'ZZ', hotel_code: '00123', sabre_state: 'valid',
      identity_status: 'verified', source: 'synthetic_fixture',
    },
  },
  decision: {
    channels_mode: 'requested',
    requested_channels: ['flybest'],
    effective_selected_channels: [{ channel_id: 'flybest', role: 'benefits', selection: 'explicit_request' }],
    helpers: [],
    skipped: [],
    identity_match_source: 'confirmed_hotel_profile',
  },
  result_summary: {
    row_summaries: [{
      row_id: 'row_synthetic_flybest',
      channel_id: 'flybest',
      channel_label: '权益价渠道二',
      status: 'ok',
      message: '',
      retrieved_at: '2027-01-02T00:00:00.000Z',
      offer_count: 1,
      match_summary: {
        total_offers: 1, matched_offers: 1, returned_offers: 1, room_type_count: 1,
        matched_room_type_count: 1, returned_room_count: 1, truncated: false,
        page_size: 20, first_page_visible: 1,
      },
    }],
  },
  events: [],
  sample_allowed: true,
  sample_storage: 'retained_redacted',
  samples: { flybest: safeAdapterSample(adapter) },
  retention_until: '2027-04-02T00:00:00.000Z',
  sample_retention_until: '2027-01-09T00:00:00.000Z',
  anomaly: false,
  warning: null,
};
const channels = [{
  trace_id: trace.trace_id,
  channel_id: 'flybest',
  channel_label: '权益价渠道二',
  role: 'benefits',
  status: 'ok',
  message: '',
  retrieved_at: '2027-01-02T00:00:00.000Z',
  latency_ms: 12,
  error_code: '',
  cache_hit: false,
  cache_source_trace_id: '',
  requested: true,
  selection: 'explicit_request',
  enabled: true,
  state: 'available',
  retries: 0,
  upstream_declared_rows: 1,
  upstream_received_rows: 1,
  upstream_truncated: false,
  identity_lookup: 'profile+flybest_response',
  metadata_safe: {},
}];
const offers = internal ? [{
  trace_id: trace.trace_id,
  order_index: 0,
  source_row_id: internal.source_row_id,
  raw_index: internal.raw_index,
  channel_id: 'flybest',
  offer_id: internal.offer_id,
  customer_offer_id: internal.offer_id,
  price_kind: internal.price_kind,
  parse_status: internal.parse_status || 'parsed',
  parse_reasons: internal.parse_reasons || [],
  field_basis: parsed.offers[0].fieldBasis || {},
  classification: 'advisor_perks',
  visibility_internal: true,
  visibility_customer: true,
  filter_reasons: [],
  group_key: 'perks|Deluxe King|VIRTUOSO',
  group_representative: true,
  page: 1,
  model_referenced: false,
  display_status: 'unknown',
  currency: internal.currency,
  total_price: internal.total_price,
  price_per_night: internal.price_per_night,
  tax_included: internal.tax_included,
  room_name: internal.room_name,
  rate_plan_name: internal.rate_plan_name,
  meal_plan: internal.meal_plan,
  cancellation_summary: internal.cancel_policy || '',
  benefits_summary: (internal.perks || []).join('、'),
}] : [];
const output = {
  data: {
    trace,
    channels,
    offers,
    displays: [],
    alerts: [],
    retention: { metadata_until: trace.retention_until, sample_until: trace.sample_retention_until, sample_storage: trace.sample_storage },
    generatedAt: '2027-01-02T00:00:00.012Z',
  },
};
const target = resolve(root, 'tests/fixtures/round10/replay-trace-export.json');
await mkdir(dirname(target), { recursive: true });
await writeFile(target, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
console.log(`Wrote synthetic replay fixture: ${target}`);
