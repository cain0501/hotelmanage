import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import { runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { TravelTraceRecorder, recordTravelDisplayReceipt } from '../supabase/functions/ai-accounting/travel-diagnostics.ts';
import { handleAdminTravelDiagnostics } from '../supabase/functions/admin-travel-diagnostics/handler.ts';
import { makeMcpServer, routerFetch, textPayload } from './support/mcp-fake.mjs';
import { pgliteClient } from './support/pglite-supabase.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = await readFile(resolve(root, 'supabase/pending/20261230130000_hotel_profiles.sql'), 'utf8');
const identityMigration = await readFile(resolve(root, 'supabase/migrations/20270102130000_sabre_identity_persistence.sql'), 'utf8');
const diagnosticsMigration = await readFile(resolve(root, 'supabase/migrations/20270102140000_travel_query_diagnostics.sql'), 'utf8');
const db = new PGlite();

try {
  await db.exec(`
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text);
    create or replace function auth.uid() returns uuid language sql stable as $$ select '30000000-0000-4000-8000-000000000001'::uuid $$;
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$;
    create or replace function public.has_feature(required_feature text) returns boolean
      language sql stable as $$ select true $$;
    create table if not exists public.profiles (
      user_id uuid primary key, email text not null default '', display_name text not null default '',
      role text not null default 'user', account_status text not null default 'approved'
    );
    create table if not exists public.admin_audit_logs (
      id uuid primary key default gen_random_uuid(), actor_user_id uuid not null, target_user_id uuid,
      action text not null, details jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
    );
  `);
  await db.exec(base);
  await db.exec(identityMigration);
  await db.exec(diagnosticsMigration);
  await db.exec(`
    insert into auth.users (id, email) values
      ('30000000-0000-4000-8000-000000000001', 'customer@example.test'),
      ('30000000-0000-4000-8000-000000000002', 'vip@example.test'),
      ('30000000-0000-4000-8000-000000000003', 'admin@example.test');
    insert into public.profiles (user_id, email, display_name, role, account_status) values
      ('30000000-0000-4000-8000-000000000001', 'customer@example.test', '客户', 'vip', 'approved'),
      ('30000000-0000-4000-8000-000000000002', 'vip@example.test', '只有原价权限的内部员工', 'user', 'approved'),
      ('30000000-0000-4000-8000-000000000003', 'admin@example.test', '专项管理员', 'admin', 'approved');
    insert into public.hotel_profiles
      (user_id, match_key, city, hotel_name, hotel_name_en, aliases, chain_code, hotel_code, sabre_code,
       sabre_identity_status, sabre_identity_source, sabre_identity_aid, sabre_verified_at, identity_version)
    values
      ('30000000-0000-4000-8000-000000000001', '["kyoto","park hyatt kyoto"]', 'Kyoto',
       'Park Hyatt Kyoto', 'Park Hyatt Kyoto', array['京都柏悦酒店'], 'HY', '00781', 'HY 00781',
       'verified', 'mytour+flybest_response', 'AI-PARK', now(), 1);
  `);
  const client = pgliteClient(db);
  const customerId = '30000000-0000-4000-8000-000000000001';
  const vipId = '30000000-0000-4000-8000-000000000002';
  const adminId = '30000000-0000-4000-8000-000000000003';
  const ALL = ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator'];
  const envValues = {
    TRAVEL_PROVIDER: 'rollinggo',
    FLYBEST_ACCESS_TOKEN: 'flybest_diag_token',
  };
  const env = name => envValues[name];
  const settingRows = ALL.map(id => ({
    channel_id: id,
    preference_configured: true,
    enabled: id === 'flybest',
    is_default: id === 'flybest',
  }));
  const views = mergeTravelChannelSettings(travelChannelStatuses(env), settingRows, new Date('2027-01-02T00:00:00Z'));
  const ratesText = [
    '1 rates for hotel 00781',
    '',
    '[0] VIRTUOSO',
    '     bookable_now=true',
    '     USD 500 Tax-In · 500/nt · NEGOTIATED partner rate',
    '     room A1K · Deluxe King · bed 1x King Bed',
    '     ✨partner benefits — BREAKFAST FOR 2 · HOTEL 100CR',
  ].join('\n');
  const fly = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: { sabre_hotel_rates_coded: () => textPayload(ratesText) },
  });
  const request = {
    hotelName: '京都柏悦酒店', hotelNameEn: 'Park Hyatt Kyoto', city: 'Kyoto', country: 'JP',
    checkIn: '2027-03-10', checkOut: '2027-03-12', adults: 2, rooms: 1, children: 0, childAges: [],
    currency: 'USD', channels: ['flybest'],
  };
  const traceId = 'trq-diagnostics-live';
  const trace = new TravelTraceRecorder({
    adminClient: client,
    userId: customerId,
    entry: 'direct',
    role: 'vip',
    customerView: false,
    customerPointsView: false,
    permissions: { ai_use: true, travel_raw_price: true },
    conversationId: 'conversation-diagnostics',
    runId: 'run-diagnostics',
    toolName: 'compare_travel_hotels',
    sampleAllowed: true,
    traceId,
    now: () => new Date('2027-01-02T00:00:00Z'),
  });
  const live = await runTravelHotelComparison(request, {
    env,
    rows: settingRows,
    settingsReady: true,
    fetchImpl: fly.fetchImpl,
    confirmedHotelProfiles: [{
      hotelName: 'Park Hyatt Kyoto', hotelNameEn: 'Park Hyatt Kyoto', city: 'Kyoto', aliases: ['京都柏悦酒店'],
      chainCode: 'HY', hotelCode: '00781', sabreCode: 'HY 00781', sabreIdentityStatus: 'verified',
    }],
    trace,
  });
  assert.equal(live.trace_id, traceId);
  assert.equal(live.rows[0].offers.length, 1);
  const traceRow = await db.query(`select * from public.travel_query_traces where trace_id = $1`, [traceId]);
  assert.equal(traceRow.rows.length, 1);
  assert.equal(traceRow.rows[0].permission_snapshot.customer_view, false);
  assert.equal(traceRow.rows[0].sample_storage, 'retained_redacted');
  assert.ok(traceRow.rows[0].config_snapshot.effective_views.length > 0);
  assert.ok(Array.isArray(traceRow.rows[0].events));
  const storedOffers = await db.query(`select * from public.travel_trace_offers where trace_id = $1`, [traceId]);
  assert.equal(storedOffers.rows.length, 1);
  assert.equal(storedOffers.rows[0].parse_status, 'parsed');
  assert.equal(storedOffers.rows[0].visibility_customer, true);
  assert.ok(storedOffers.rows[0].source_row_id);
  assert.equal(storedOffers.rows[0].model_referenced, false);
  assert.equal(storedOffers.rows[0].display_status, 'unknown');
  const storedChannels = await db.query(`select * from public.travel_trace_channels where trace_id = $1`, [traceId]);
  assert.ok(storedChannels.rows.length > 1);
  const flyRow = storedChannels.rows.find(row => row.channel_id === 'flybest');
  assert.equal(flyRow.status, 'ok');
  assert.equal(flyRow.cache_hit, false);
  assert.equal(flyRow.upstream_declared_rows, 1);
  assert.equal(flyRow.upstream_received_rows, 1);
  const toolCallCountBefore = fly.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length;
  assert.equal(toolCallCountBefore, 1);

  // Model citation records concrete offer ids without copying raw supplier text.
  const offerId = live.rows[0].offers[0].offer_id;
  await trace.markModelReferences([offerId]);
  const referenced = await db.query(`select model_referenced from public.travel_trace_offers where trace_id = $1 and offer_id = $2`, [traceId, offerId]);
  assert.equal(referenced.rows[0].model_referenced, true);
  const traceReferenced = await db.query(`select model_referenced_offer_ids from public.travel_query_traces where trace_id = $1`, [traceId]);
  assert.deepEqual(traceReferenced.rows[0].model_referenced_offer_ids, [offerId]);

  // Client receipt is scoped to its owner. A wrong user cannot forge a view.
  const wrongReceipt = await recordTravelDisplayReceipt(client, {
    userId: vipId, traceId, renderedOfferIds: [offerId],
  });
  assert.equal(wrongReceipt.ok, false);
  const receipt = await recordTravelDisplayReceipt(client, {
    userId: customerId,
    traceId,
    renderedOfferIds: [offerId],
    filters: { meal: 'all', freeCancel: false },
    page: 1,
    collapsedGroups: [],
  });
  assert.equal(receipt.ok, true);
  const displayRows = await db.query(`select * from public.travel_trace_displays where trace_id = $1`, [traceId]);
  assert.equal(displayRows.rows.length, 1);
  assert.deepEqual(displayRows.rows[0].rendered_offer_ids, [offerId]);
  const displayOffer = await db.query(`select display_status from public.travel_trace_offers where trace_id = $1 and offer_id = $2`, [traceId, offerId]);
  assert.equal(displayOffer.rows[0].display_status, 'rendered');

  // Without confirmed supplier sample/identity retention, only opaque row
  // states, counts, reasons and references are stored; quote text and codes are not.
  const metadataOnly = new TravelTraceRecorder({
    adminClient: client,
    userId: customerId,
    entry: 'direct',
    role: 'vip',
    customerView: false,
    sampleAllowed: false,
    identityCodesAllowed: false,
    traceId: 'trq-metadata-only',
  });
  const metadataResult = await runTravelHotelComparison(request, {
    env,
    rows: settingRows,
    settingsReady: true,
    fetchImpl: fly.fetchImpl,
    confirmedHotelProfiles: [{
      hotelName: 'Park Hyatt Kyoto', hotelNameEn: 'Park Hyatt Kyoto', city: 'Kyoto', aliases: ['京都柏悦酒店'],
      chainCode: 'HY', hotelCode: '00781', sabreCode: 'HY 00781', sabreIdentityStatus: 'verified',
    }],
    trace: metadataOnly,
  });
  assert.equal(metadataResult.rows[0].status, 'ok');
  const metadataTrace = await db.query(`select samples, sample_storage, sample_allowed, config_snapshot from public.travel_query_traces where trace_id = 'trq-metadata-only'`);
  assert.equal(metadataTrace.rows[0].samples, null);
  assert.equal(metadataTrace.rows[0].sample_allowed, false);
  assert.equal(metadataTrace.rows[0].sample_storage, 'not_permitted_metadata_only');
  assert.equal(metadataTrace.rows[0].config_snapshot.profile_identity.chain_code, '[not_retained]');
  assert.equal(metadataTrace.rows[0].config_snapshot.profile_identity.hotel_code, '[not_retained]');
  const metadataOffer = await db.query(`select parse_status, visibility_internal, room_name, currency, total_price, group_key from public.travel_trace_offers where trace_id = 'trq-metadata-only'`);
  assert.equal(metadataOffer.rows[0].parse_status, 'parsed');
  assert.equal(metadataOffer.rows[0].visibility_internal, true);
  assert.equal(metadataOffer.rows[0].room_name, '');
  assert.equal(metadataOffer.rows[0].currency, '');
  assert.equal(metadataOffer.rows[0].total_price, null);
  assert.equal(metadataOffer.rows[0].group_key, '');

  // A diagnostic storage outage must not block or alter a valid quote.
  const failingTrace = new TravelTraceRecorder({
    adminClient: { from() { throw new Error('simulated diagnostics outage'); } },
    userId: customerId,
    entry: 'direct',
    customerView: false,
    sampleAllowed: false,
    traceId: 'trq-diagnostics-write-failure',
  });
  const quoteWithDiagnosticsOutage = await runTravelHotelComparison(request, {
    env,
    rows: settingRows,
    settingsReady: true,
    fetchImpl: fly.fetchImpl,
    confirmedHotelProfiles: [{
      hotelName: 'Park Hyatt Kyoto', hotelNameEn: 'Park Hyatt Kyoto', city: 'Kyoto', aliases: ['京都柏悦酒店'],
      chainCode: 'HY', hotelCode: '00781', sabreCode: 'HY 00781', sabreIdentityStatus: 'verified',
    }],
    trace: failingTrace,
  });
  assert.equal(quoteWithDiagnosticsOutage.rows[0].status, 'ok');
  assert.equal(quoteWithDiagnosticsOutage.rows[0].offers.length, 1);

  const actor = { id: adminId };
  const adminAudit = () => db.query(`select action, details from public.admin_audit_logs order by created_at desc`);
  const makeUserClient = () => {
    const baseClient = pgliteClient(db);
    return { ...baseClient, auth: { getUser: async () => ({ data: { user: actor }, error: null }) } };
  };
  const deps = {
    env: name => ({
      SUPABASE_URL: 'http://local.test',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'service-key',
      SABRE_IDENTITY_RETENTION_PERMITTED: 'true',
    })[name],
    createClient: (_url, key) => key === 'anon-key' ? makeUserClient() : pgliteClient(db),
    now: () => new Date('2027-01-02T02:00:00Z'),
  };
  const callHandler = async (body, token = 'admin') => {
    const response = await handleAdminTravelDiagnostics(new Request('http://local.test', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), deps);
    return { status: response.status, body: await response.json() };
  };

  // A normal customer and an internal employee with raw-price access are both
  // rejected; diagnostics has a separate specialized-admin boundary.
  actor.id = customerId;
  const customerDenied = await callHandler({ action: 'get_trace', trace_id: traceId });
  assert.equal(customerDenied.status, 403);
  actor.id = vipId;
  const internalDenied = await callHandler({ action: 'get_trace', trace_id: traceId });
  assert.equal(internalDenied.status, 403);
  const deniedHasNoData = JSON.stringify(internalDenied.body);
  assert.equal(deniedHasNoData.includes('Deluxe King'), false);

  actor.id = adminId;
  const listed = await callHandler({ action: 'list_traces', trace_id: traceId });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.data.traces.length, 1);
  assert.equal(listed.body.data.traces[0].trace_id, traceId);
  const filtered = await callHandler({ action: 'list_traces', hotel: 'park hyatt', channel: 'flybest', status: 'completed' });
  assert.ok(filtered.body.data.traces.some(trace => trace.trace_id === traceId));
  const detail = await callHandler({ action: 'get_trace', trace_id: traceId });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.channels.length, storedChannels.rows.length);
  assert.equal(detail.body.data.offers.length, 1);
  assert.equal(detail.body.data.displays.length, 1);
  assert.ok((await adminAudit()).rows.some(row => row.action === 'travel_diagnostics_viewed'));
  const exported = await callHandler({ action: 'export_trace', trace_id: traceId });
  assert.equal(exported.status, 200);
  assert.equal(exported.body.data.trace.trace_id, traceId);
  assert.ok((await adminAudit()).rows.some(row => row.action === 'travel_diagnostics_exported'));

  // Offline replay uses the retained sample and exact effective views. It
  // performs no supplier call, writes no trace/profile and reports field diffs.
  const tracesBefore = (await db.query(`select count(*)::int as n from public.travel_query_traces`)).rows[0].n;
  const profilesBefore = (await db.query(`select count(*)::int as n from public.hotel_profiles`)).rows[0].n;
  const flyCallsBefore = fly.calls.length;
  const replay = await callHandler({ action: 'replay_trace', trace_id: traceId });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.data.replayable, true);
  assert.equal(replay.body.data.limitations.length, 0);
  assert.equal(replay.body.data.result.rows[0].status, 'ok');
  assert.equal(replay.body.data.result.rows[0].offers.length, 1);
  assert.equal(replay.body.data.diff.summary.before_offers, 1);
  assert.equal(replay.body.data.diff.summary.after_offers, 1);
  assert.equal(replay.body.data.diff.summary.added, 0);
  assert.equal(replay.body.data.diff.summary.removed, 0);
  assert.equal(fly.calls.length, flyCallsBefore, 'replay makes zero supplier requests');
  assert.equal((await db.query(`select count(*)::int as n from public.travel_query_traces`)).rows[0].n, tracesBefore, 'replay writes zero new traces');
  assert.equal((await db.query(`select count(*)::int as n from public.hotel_profiles`)).rows[0].n, profilesBefore, 'replay writes zero hotel profiles');
  assert.ok((await adminAudit()).rows.some(row => row.action === 'travel_diagnostics_replayed'));

  // Missing retention permission: metadata remains inspectable but replay is
  // refused (the UI states why it cannot replay).
  await db.query(`
    insert into public.travel_query_traces
      (trace_id, user_id, entry, status, started_at, completed_at, duration_ms, query,
       sample_allowed, sample_storage, samples, retention_until, sample_retention_until)
    values ('trq-no-sample', $1, 'chat', 'completed', now(), now(), 1, '{}'::jsonb,
      false, 'not_permitted_metadata_only', null, now() + interval '90 days', null)
  `, [customerId]);
  const noSampleReplay = await callHandler({ action: 'replay_trace', trace_id: 'trq-no-sample' });
  assert.equal(noSampleReplay.status, 409);
  assert.match(noSampleReplay.body.error, /许可|样本/);

  const identities = await callHandler({ action: 'list_identities', search: 'park hyatt' });
  assert.equal(identities.status, 200);
  assert.equal(identities.body.data.identities.length, 1);
  assert.equal(identities.body.data.identities[0].owner_email, 'customer@example.test');
  assert.equal(identities.body.data.identities[0].sabre_identity_status, 'verified');
  const history = await callHandler({
    action: 'identity_history',
    user_id: customerId,
    match_key: identities.body.data.identities[0].match_key,
  });
  assert.equal(history.status, 200);
  assert.ok(Array.isArray(history.body.data.history));
  const locked = await callHandler({
    action: 'identity_action',
    user_id: customerId,
    match_key: identities.body.data.identities[0].match_key,
    operation: 'lock',
  });
  assert.equal(locked.status, 200);
  assert.equal(locked.body.data.saved, true);

  // Deletion removes associated channel/offer/display rows through the FK.
  const deleted = await callHandler({ action: 'delete_trace', trace_id: traceId });
  assert.equal(deleted.status, 200);
  assert.equal((await db.query(`select count(*)::int as n from public.travel_query_traces where trace_id = $1`, [traceId])).rows[0].n, 0);
  assert.equal((await db.query(`select count(*)::int as n from public.travel_trace_offers where trace_id = $1`, [traceId])).rows[0].n, 0);
  assert.equal((await db.query(`select count(*)::int as n from public.travel_trace_channels where trace_id = $1`, [traceId])).rows[0].n, 0);
  assert.ok((await adminAudit()).rows.some(row => row.action === 'travel_diagnostics_deleted'));

  console.log('Round 10 diagnostics regression passed: batched trace/channel/offer persistence, model references, owner-checked client receipts, specialized-admin access boundary, list/filter/detail/export/delete audit, network-free and write-free offline replay with limitations, and hotel identity admin listing/history/lock');
} finally {
  await db.close();
}
