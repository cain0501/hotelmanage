import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import {
  planHotelComparisonChannels,
  runTravelHotelComparison,
  sabreCodesForProfile,
  sabreResolutionForProfile,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import {
  applySabreIdentityEvent,
  adminUpdateSabreIdentity,
  loadHotelIdentityRows,
} from '../supabase/functions/ai-accounting/travel-sabre-store.ts';
import {
  buildVerifiedFlyBestIdentity,
  isExplicitInvalidSabreError,
  planSabreIdentityWrite,
  resolveSabreCodes,
} from '../supabase/functions/ai-accounting/travel-sabre-identity.ts';
import { queryFlyBestHotel } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import { replayTravelComparison, safeAdapterSample, TravelTraceRecorder } from '../supabase/functions/ai-accounting/travel-diagnostics.ts';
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
    create or replace function auth.uid() returns uuid language sql stable as $$ select '20000000-0000-4000-8000-000000000001'::uuid $$;
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$;
    create or replace function public.has_feature(required_feature text) returns boolean
      language sql stable as $$ select true $$;
  `);
  await db.exec(base);
  await db.exec(identityMigration);
  await db.exec(diagnosticsMigration);
  await db.exec(`
    insert into auth.users (id, email) values
      ('20000000-0000-4000-8000-000000000001', 'client1@example.test'),
      ('20000000-0000-4000-8000-000000000002', 'client2@example.test'),
      ('20000000-0000-4000-8000-000000000003', 'manual@example.test'),
      ('20000000-0000-4000-8000-000000000004', 'concurrent@example.test'),
      ('20000000-0000-4000-8000-000000000005', 'org-a@example.test'),
      ('20000000-0000-4000-8000-000000000006', 'org-b@example.test'),
      ('20000000-0000-4000-8000-000000000007', 'failure@example.test');
  `);
  const client = pgliteClient(db);
  const U1 = '20000000-0000-4000-8000-000000000001';
  const U2 = '20000000-0000-4000-8000-000000000002';
  const U3 = '20000000-0000-4000-8000-000000000003';
  const U4 = '20000000-0000-4000-8000-000000000004';
  const U5 = '20000000-0000-4000-8000-000000000005';
  const U6 = '20000000-0000-4000-8000-000000000006';
  const U7 = '20000000-0000-4000-8000-000000000007';
  const ALL = ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator'];
  const env = values => name => values[name];
  const baseEnv = env({
    TRAVEL_PROVIDER: 'rollinggo',
    FLYBEST_ACCESS_TOKEN: 'flybest_identity_token',
  });
  const settingRows = ({ mytour = true } = {}) => ALL.map(id => ({
    channel_id: id,
    preference_configured: true,
    enabled: id === 'flybest' || (id === 'mytour' && mytour),
    is_default: id === 'flybest' || (id === 'mytour' && mytour),
  }));
  const views = options => mergeTravelChannelSettings(
    travelChannelStatuses(baseEnv),
    settingRows(options),
    new Date('2027-01-02T00:00:00Z'),
  );
  const ratesText = (code, amount = '1,000.00') => [
    `1 rates for hotel ${code}`,
    "quote currency = USD",
    '',
    '[0] VIRTUOSO',
    '     bookable_now=true · charge_at_booking=unknown · cancel_now=free until 2027-03-01T10:00:00+00:00',
    `     USD ${amount} tax-in (ApproxTotalPrice, fee-inclusive) · ${amount}/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-03-01T10:00:00+00:00`,
    '     room A1K · Deluxe King · bed 1x King Bed',
    '     desc DELUXE KING ROOM',
    '     ✨partner benefits — included ONLY on this negotiated row: BREAKFAST FOR 2 · HOTEL 100CR',
  ].join('\n');
  const request = (overrides = {}) => ({
    hotelName: '京都柏悦酒店', hotelNameEn: 'Park Hyatt Kyoto', city: 'Kyoto', country: 'JP',
    checkIn: '2027-03-10', checkOut: '2027-03-12', adults: 2, rooms: 1, children: 0, childAges: [],
    currency: 'USD', channels: ['flybest'], ...overrides,
  });
  const profileRowToConfirmed = row => ({
    matchKey: row.matchKey,
    city: row.city,
    hotelName: row.hotelName,
    hotelNameEn: row.hotelNameEn,
    aliases: row.aliases,
    providerId: row.providerId,
    chainCode: row.chainCode,
    hotelCode: row.hotelCode,
    sabreCode: row.sabreCode,
    sabreIdentityStatus: row.sabreIdentityStatus,
    sabreIdentitySource: row.sabreIdentitySource,
    sabreIdentityAid: row.sabreIdentityAid,
    sabreVerifiedAt: row.sabreVerifiedAt,
    sabreManualLock: row.sabreManualLock,
    identityVersion: row.identityVersion,
  });
  const identityEvent = (overrides = {}) => ({
    kind: 'verified',
    identity: buildVerifiedFlyBestIdentity({
      chainCode: 'MC', hotelCode: '01234', aid: 'AI-CONCURRENT', source: 'mytour+flybest_response',
      candidateCount: 1, uniqueCandidate: true, candidateName: 'Concurrent Test Hotel',
      candidateCity: 'Testville', candidateCountry: 'JP', responseHotelCode: '01234',
      verifiedAt: '2027-01-02T00:00:00.000Z',
    }),
    query: { hotelName: 'Concurrent Test Hotel', city: 'Testville', country: 'JP' },
    occurredAt: '2027-01-02T00:00:00.000Z',
    ...overrides,
  });

  // Identity parsing: explicit fields, combined code, leading zeroes and
  // conflicts must never be turned into a guessed paid lookup.
  assert.deepEqual(sabreCodesForProfile({ chainCode: 'HY', hotelCode: '00781' }), { chainCode: 'HY', hotelCode: '00781' });
  assert.deepEqual(sabreCodesForProfile({ sabreCode: 'HY 00781' }), { chainCode: 'HY', hotelCode: '00781' });
  assert.deepEqual(sabreCodesForProfile({ sabreCode: 'ＨＹ　００７８１' }), { chainCode: 'HY', hotelCode: '00781' });
  assert.equal(resolveSabreCodes({ chainCode: 'HY', hotelCode: '00781', sabreCode: 'HY 00782' }).state, 'conflict');
  assert.deepEqual(sabreCodesForProfile({ chainCode: 'HY', hotelCode: '00781', sabreCode: 'HY 00782' }), {}, 'conflicting fields are not used automatically');
  assert.deepEqual(sabreCodesForProfile({ sabreCode: 'ambiguous' }), {});
  assert.equal(sabreResolutionForProfile({ chainCode: 'HY', hotelCode: '00781', sabreIdentityStatus: 'suspended' }).state, 'invalid');
  assert.equal(isExplicitInvalidSabreError('Invalid hotel code'), true);
  assert.equal(isExplicitInvalidSabreError('No rates for hotel; sold out'), false, 'no rooms is not an invalid code');
  assert.equal(isExplicitInvalidSabreError('rate limit exceeded'), false);
  assert.equal(isExplicitInvalidSabreError('authorization expired'), false);

  // Manual conflict policy: do not overwrite a manual mapping; do not merge
  // same-name hotels from different cities/branches.
  {
    const manual = [{
      matchKey: '["kyoto","park hyatt kyoto"]', city: 'Kyoto', hotelName: 'Park Hyatt Kyoto',
      chainCode: 'HY', hotelCode: '00781', sabreIdentityStatus: 'verified', sabreManualLock: true, identityVersion: 3,
    }];
    const candidate = {
      identity: buildVerifiedFlyBestIdentity({
        chainCode: 'HY', hotelCode: '00999', source: 'mytour+flybest_response', candidateCount: 1,
        candidateName: 'Park Hyatt Kyoto', candidateCity: 'Kyoto', responseHotelCode: '00999',
        verifiedAt: '2027-01-02T00:00:00.000Z',
      }),
      hotelName: 'Park Hyatt Kyoto', city: 'Kyoto',
    };
    const locked = planSabreIdentityWrite(manual, candidate);
    assert.equal(locked.action, 'mark_pending');
    assert.equal(locked.reason, 'manual_identity_conflict');
    assert.equal(locked.patch.chain_code, undefined, 'manual conflict never changes the stored pair');
    const differentCity = planSabreIdentityWrite([{
      matchKey: '["osaka","park hyatt osaka"]', city: 'Osaka', hotelName: 'Park Hyatt Kyoto', hotelNameEn: 'Park Hyatt Osaka',
    }], candidate);
    assert.equal(differentCity.action, 'create', 'same name in another city creates a separate minimal record');
    assert.notEqual(differentCity.canonicalMatchKey, '["osaka","park hyatt osaka"]');
  }

  // First live query: unique MyTour candidate, FlyBest response header verifies
  // the exact pair, then the service writes the minimal profile automatically.
  let mytourCalls = 0;
  let flyCalls = 0;
  const mytour1 = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: {
      find_hotel: () => {
        mytourCalls += 1;
        return { count: 1, candidates: [{ aid: 'AI-PARK', name: 'Park Hyatt Kyoto', city: 'Kyoto', country: 'JP', gds: { sabre: 'HY 00781' } }] };
      },
    },
  });
  const fly1 = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    requiredHeaders: { authorization: 'Bearer flybest_identity_token' },
    handlers: {
      sabre_hotel_rates_coded: args => {
        flyCalls += 1;
        assert.equal(args.chain_code, 'HY');
        assert.equal(args.hotel_code, '00781');
        return textPayload(ratesText('00781'));
      },
    },
  });
  const writes = [];
  const firstTrace = new TravelTraceRecorder({
    adminClient: client,
    userId: U1,
    entry: 'chat',
    role: 'internal',
    customerView: false,
    sampleAllowed: true,
    traceId: 'trq-round10-first',
    now: () => new Date('2027-01-02T00:00:00Z'),
  });
  const first = await runTravelHotelComparison(request(), {
    env: baseEnv,
    rows: settingRows(),
    settingsReady: true,
    fetchImpl: routerFetch([mytour1, fly1]),
    confirmedHotelProfiles: [],
    trace: firstTrace,
    onSabreIdentity: async event => {
      const result = await applySabreIdentityEvent(client, {
        userId: U1, event, retentionPermitted: true, traceId: 'trq-round10-first',
      });
      writes.push(result);
    },
  });
  assert.equal(first.rows[0].status, 'ok');
  assert.equal(flyCalls, 1);
  assert.equal(mytourCalls, 1, 'the first lookup resolves identity once');
  assert.ok(first.trace_id, 'result exposes a safe query number');
  const stored = (await loadHotelIdentityRows(client, U1))[0];
  assert.equal(stored.chainCode, 'HY');
  assert.equal(stored.hotelCode, '00781', 'leading zeroes survive persistence');
  assert.equal(stored.sabreCode, 'HY 00781');
  assert.equal(stored.sabreIdentityAid, 'AI-PARK');
  assert.equal(stored.sabreIdentityStatus, 'verified');
  assert.equal(stored.sabreIdentitySource, 'mytour+flybest_response');
  assert.ok(stored.sabreVerifiedAt);
  assert.equal(writes[0].saved, true);
  assert.equal(writes[0].action, 'create');
  const traceAfterFirst = await db.query(`select * from public.travel_query_traces where trace_id = 'trq-round10-first'`);
  assert.equal(traceAfterFirst.rows.length, 1);
  assert.ok(traceAfterFirst.rows[0].samples, 'permitted sample is retained and marked');
  assert.equal(traceAfterFirst.rows[0].sample_allowed, true);
  const traceOffers = await db.query(`select count(*)::int as n from public.travel_trace_offers where trace_id = 'trq-round10-first'`);
  assert.equal(traceOffers.rows[0].n, 1);
  const traceChannels = await db.query(`select count(*)::int as n from public.travel_trace_channels where trace_id = 'trq-round10-first'`);
  assert.ok(traceChannels.rows[0].n >= 2, 'selected, helper and skipped channels are recorded separately');
  const traceChannelRows = await db.query(`select channel_id, role, status, message, selection from public.travel_trace_channels where trace_id = 'trq-round10-first'`);
  assert.ok(traceChannelRows.rows.some(row => row.channel_id === 'flybest' && row.status === 'ok'));
  assert.ok(traceChannelRows.rows.some(row => row.channel_id === 'mytour' && row.selection === 'helper_needed'));

  // New session, new date, confirmed alias: reload the persistent profile and
  // query FlyBest directly. MyTour must not be called again.
  const profiles = (await loadHotelIdentityRows(client, U1)).map(profileRowToConfirmed);
  const plan = planHotelComparisonChannels(views(), request({ checkIn: '2027-04-01', checkOut: '2027-04-03' }), {
    profile: profiles[0],
  }).plan;
  assert.deepEqual(plan.helpers.map(view => view.id), [], 'verified codes avoid the MyTour helper');
  let mytourSecond = 0;
  let flySecond = 0;
  const mytour2 = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: { find_hotel: () => { mytourSecond += 1; return { count: 0, candidates: [] }; } },
  });
  const fly2 = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    requiredHeaders: { authorization: 'Bearer flybest_identity_token' },
    handlers: {
      sabre_hotel_rates_coded: args => {
        flySecond += 1;
        assert.equal(args.hotel_code, '00781');
        return textPayload(ratesText('00781', '1,050.00'));
      },
    },
  });
  const secondWrites = [];
  const second = await runTravelHotelComparison(request({
    hotelName: 'Park Hyatt Kyoto', hotelNameEn: '京都柏悦酒店',
    checkIn: '2027-04-01', checkOut: '2027-04-03',
  }), {
    env: baseEnv,
    rows: settingRows(),
    settingsReady: true,
    fetchImpl: routerFetch([mytour2, fly2]),
    confirmedHotelProfiles: profiles,
    onSabreIdentity: async event => {
      secondWrites.push(await applySabreIdentityEvent(client, {
        userId: U1, event, retentionPermitted: true, traceId: 'trq-round10-second',
      }));
    },
  });
  assert.equal(second.rows[0].status, 'ok');
  assert.equal(mytourSecond, 0, 'second query must not call MyTour');
  assert.equal(flySecond, 1, 'second query makes exactly one fresh FlyBest price lookup');
  assert.equal(second.rows[0].offers[0].total_price, 1050);
  assert.equal(secondWrites[0].saved, false, 'same verified pair is idempotent');
  const profilesCount = await db.query(`select count(*)::int as n from public.hotel_profiles where user_id = $1`, [U1]);
  assert.equal(profilesCount.rows[0].n, 1, 'reuse does not create a duplicate profile');

  // A valid combined sabre_code works even when MyTour is disabled and the
  // split chain/hotel columns are empty.
  await db.query(`
    insert into public.hotel_profiles (user_id, match_key, city, hotel_name, sabre_code)
    values ($1, '["kyoto","combined only"]', 'Kyoto', 'Combined Only Hotel', 'HY 00781')
  `, [U2]);
  const combinedProfile = (await loadHotelIdentityRows(client, U2)).map(profileRowToConfirmed);
  const combinedPlan = planHotelComparisonChannels(views({ mytour: false }), request({
    hotelName: 'Combined Only Hotel', hotelNameEn: 'Combined Only Hotel', checkIn: '2027-05-01', checkOut: '2027-05-02',
  }), { profile: combinedProfile[0] }).plan;
  assert.equal(combinedPlan.helpers.length, 0);
  assert.ok(combinedPlan.selected.some(item => item.view.id === 'flybest'));
  let combinedMy = 0;
  let combinedFly = 0;
  const mytourOff = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: { find_hotel: () => { combinedMy += 1; return { count: 0, candidates: [] }; } },
  });
  const flyCombined = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: args => {
        combinedFly += 1;
        assert.equal(args.hotel_code, '00781');
        return textPayload(ratesText('00781'));
      },
    },
  });
  const combinedResult = await runTravelHotelComparison(request({
    hotelName: 'Combined Only Hotel', hotelNameEn: 'Combined Only Hotel', checkIn: '2027-05-01', checkOut: '2027-05-02',
  }), {
    env: baseEnv,
    rows: settingRows({ mytour: false }),
    settingsReady: true,
    fetchImpl: routerFetch([mytourOff, flyCombined]),
    confirmedHotelProfiles: combinedProfile,
    onSabreIdentity: async event => {
      await applySabreIdentityEvent(client, { userId: U2, event, retentionPermitted: true, traceId: 'trq-combined' });
    },
  });
  assert.equal(combinedResult.rows[0].status, 'ok');
  assert.equal(combinedMy, 0);
  assert.equal(combinedFly, 1);
  const combinedStored = (await loadHotelIdentityRows(client, U2))[0];
  assert.equal(combinedStored.chainCode, 'HY');
  assert.equal(combinedStored.hotelCode, '00781');
  assert.equal(combinedStored.sabreIdentityStatus, 'verified');

  // No rooms is not an invalid code: the pair stays verified and no MyTour
  // recovery is attempted.
  let noRoomMy = 0;
  const flyNoRoom = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => textPayload('0 rates for hotel 00781\nSabre returned no priced rate rows'),
    },
  });
  const noRoomMyServer = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: { find_hotel: () => { noRoomMy += 1; return { count: 0, candidates: [] }; } },
  });
  const noRoomWrites = [];
  const noRoom = await runTravelHotelComparison(request({ checkIn: '2027-06-01', checkOut: '2027-06-02' }), {
    env: baseEnv,
    rows: settingRows(),
    settingsReady: true,
    fetchImpl: routerFetch([noRoomMyServer, flyNoRoom]),
    confirmedHotelProfiles: (await loadHotelIdentityRows(client, U1)).map(profileRowToConfirmed),
    onSabreIdentity: async event => {
      noRoomWrites.push(await applySabreIdentityEvent(client, { userId: U1, event, retentionPermitted: true }));
    },
  });
  assert.equal(noRoom.rows[0].status, 'not_found');
  assert.equal(noRoomMy, 0, 'no rooms does not trigger code recovery');
  assert.equal((await loadHotelIdentityRows(client, U1))[0].sabreIdentityStatus, 'verified');
  assert.equal((await loadHotelIdentityRows(client, U1))[0].hotelCode, '00781');

  // Explicit invalid code: exactly one recovery lookup + one verified FlyBest
  // call, then the new verified pair replaces the old mapping with history.
  let recoveryMy = 0;
  let recoveryFly = 0;
  const recoveryMyServer = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: {
      find_hotel: () => {
        recoveryMy += 1;
        return { count: 1, candidates: [{ aid: 'AI-NEW', name: 'Park Hyatt Kyoto', city: 'Kyoto', country: 'JP', gds: { sabre: 'HY 00999' } }] };
      },
    },
  });
  const recoveryFlyServer = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: args => {
        recoveryFly += 1;
        if (args.hotel_code === '00781') {
          return { __mcpResult: { isError: true, content: [{ type: 'text', text: 'Invalid hotel code' }] } };
        }
        assert.equal(args.hotel_code, '00999');
        return textPayload(ratesText('00999'));
      },
    },
  });
  const recoveryWrites = [];
  const recovered = await runTravelHotelComparison(request({ checkIn: '2027-07-01', checkOut: '2027-07-02' }), {
    env: baseEnv,
    rows: settingRows(),
    settingsReady: true,
    fetchImpl: routerFetch([recoveryMyServer, recoveryFlyServer]),
    confirmedHotelProfiles: (await loadHotelIdentityRows(client, U1)).map(profileRowToConfirmed),
    onSabreIdentity: async event => {
      recoveryWrites.push(await applySabreIdentityEvent(client, { userId: U1, event, retentionPermitted: true }));
    },
  });
  assert.equal(recovered.rows[0].status, 'ok');
  assert.equal(recoveryMy, 1, 'one controlled recovery lookup');
  assert.equal(recoveryFly, 2, 'old code attempt + one verified retry');
  const recoveredRow = (await loadHotelIdentityRows(client, U1))[0];
  assert.equal(recoveredRow.hotelCode, '00999');
  assert.equal(recoveredRow.sabreIdentityAid, 'AI-NEW');
  const recoveryHistory = await db.query(`
    select change_type, new_hotel_code, new_status from public.hotel_profile_identity_history
    where user_id = $1 order by created_at desc, id desc limit 1
  `, [U1]);
  assert.equal(recoveryHistory.rows[0].change_type, 'recovered_after_invalid');
  assert.equal(recoveryHistory.rows[0].new_hotel_code, '00999');

  // Recovery still failing: one lookup, no charging retry loop, old mapping is
  // suspended with its original code retained for administrator review.
  await db.query(`
    update public.hotel_profiles
    set hotel_code = '00781', sabre_code = 'HY 00781', sabre_identity_aid = 'AI-PARK',
        sabre_identity_status = 'verified', identity_version = identity_version + 1
    where user_id = $1
  `, [U1]);
  let failedMy = 0;
  let failedFly = 0;
  const failedMyServer = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: { find_hotel: () => { failedMy += 1; return { count: 0, candidates: [] }; } },
  });
  const failedFlyServer = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => {
        failedFly += 1;
        return { __mcpResult: { isError: true, content: [{ type: 'text', text: 'Invalid hotel code' }] } };
      },
    },
  });
  const failed = await runTravelHotelComparison(request({ checkIn: '2027-08-01', checkOut: '2027-08-02' }), {
    env: baseEnv,
    rows: settingRows(),
    settingsReady: true,
    fetchImpl: routerFetch([failedMyServer, failedFlyServer]),
    confirmedHotelProfiles: (await loadHotelIdentityRows(client, U1)).map(profileRowToConfirmed),
    onSabreIdentity: async event => {
      await applySabreIdentityEvent(client, { userId: U1, event, retentionPermitted: true });
    },
  });
  assert.equal(failed.rows[0].status, 'error');
  assert.equal(failedMy, 1, 'failed recovery performs at most one lookup');
  assert.equal(failedFly, 1, 'no repeated FlyBest identity retry after lookup failure');
  const suspended = (await loadHotelIdentityRows(client, U1))[0];
  assert.equal(suspended.sabreIdentityStatus, 'suspended');
  assert.equal(suspended.hotelCode, '00781', 'the old code is kept with reason instead of silently deleted');
  assert.match(suspended.sabreValidationNote || '', /invalid|explicit/i);

  // Manual lock: an otherwise valid verified recovery may not overwrite it.
  await db.query(`
    insert into public.hotel_profiles
      (user_id, match_key, city, hotel_name, chain_code, hotel_code, sabre_code,
       sabre_identity_status, sabre_identity_source, sabre_manual_lock, identity_version, sabre_verified_at)
    values ($1, '["kyoto","locked hotel"]', 'Kyoto', 'Locked Hotel', 'HY', '00781', 'HY 00781',
      'verified', 'admin_confirmed', true, 1, now())
  `, [U3]);
  const lockMy = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: { find_hotel: () => ({ count: 1, candidates: [{ aid: 'AI-NEW', name: 'Locked Hotel', city: 'Kyoto', gds: { sabre: 'HY 00999' } }] }) },
  });
  const lockFly = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: args => args.hotel_code === '00781'
        ? { __mcpResult: { isError: true, content: [{ type: 'text', text: 'Invalid hotel code' }] } }
        : textPayload(ratesText('00999')),
    },
  });
  const lockWrites = [];
  await runTravelHotelComparison(request({
    hotelName: 'Locked Hotel', hotelNameEn: 'Locked Hotel', checkIn: '2027-09-01', checkOut: '2027-09-02',
  }), {
    env: baseEnv,
    rows: settingRows(),
    settingsReady: true,
    fetchImpl: routerFetch([lockMy, lockFly]),
    confirmedHotelProfiles: (await loadHotelIdentityRows(client, U3)).map(profileRowToConfirmed),
    onSabreIdentity: async event => {
      lockWrites.push(await applySabreIdentityEvent(client, { userId: U3, event, retentionPermitted: true }));
    },
  });
  const lockedRow = (await loadHotelIdentityRows(client, U3))[0];
  assert.equal(lockedRow.hotelCode, '00781', 'manual lock keeps the confirmed pair');
  assert.equal(lockedRow.sabreManualLock, true);
  assert.equal(lockedRow.sabreIdentityStatus, 'pending_confirmation');
  assert.equal(lockWrites[0].reason, 'manual_identity_conflict');

  // Concurrency: two first-time requests for the same verified hotel must not
  // create two profile rows; one adopts the row inserted by the other.
  {
    const result = await Promise.all([
      applySabreIdentityEvent(client, { userId: U4, event: identityEvent(), retentionPermitted: true }),
      applySabreIdentityEvent(client, { userId: U4, event: identityEvent(), retentionPermitted: true }),
    ]);
    assert.equal(result.every(item => item.ok), true);
    const count = await db.query(`select count(*)::int as n from public.hotel_profiles where user_id = $1`, [U4]);
    assert.equal(count.rows[0].n, 1, 'concurrent first lookups create one canonical profile');
    const row = (await loadHotelIdentityRows(client, U4))[0];
    assert.equal(row.hotelCode, '01234');
  }

  // Account isolation: the same hotel verified in two accounts remains two
  // separate account-scoped profiles; no cross-account reuse occurs.
  await Promise.all([
    applySabreIdentityEvent(client, { userId: U5, event: identityEvent(), retentionPermitted: true }),
    applySabreIdentityEvent(client, { userId: U6, event: identityEvent(), retentionPermitted: true }),
  ]);
  assert.equal((await loadHotelIdentityRows(client, U5)).length, 1);
  assert.equal((await loadHotelIdentityRows(client, U6)).length, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.hotel_profiles where user_id = $1`, [U5])).rows[0].n, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.hotel_profiles where user_id = $1`, [U6])).rows[0].n, 1);

  // Permission gate: without confirmed retention no identity is written.
  const blocked = await applySabreIdentityEvent(client, {
    userId: U7, event: identityEvent(), retentionPermitted: false,
  });
  assert.equal(blocked.saved, false);
  assert.equal(blocked.reason, 'retention_permission_not_confirmed');
  assert.equal((await loadHotelIdentityRows(client, U7)).length, 0);

  // Persistence failure must not break a valid quote.
  let failureFly = 0;
  const failureFlyServer = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => {
        failureFly += 1;
        return textPayload(ratesText('00781'));
      },
    },
  });
  const quoteDespiteFailure = await runTravelHotelComparison(request({
    hotelName: 'Failure Hotel', hotelNameEn: 'Failure Hotel', checkIn: '2027-10-01', checkOut: '2027-10-02',
  }), {
    env: baseEnv,
    rows: settingRows(),
    settingsReady: true,
    fetchImpl: routerFetch([lockMy, failureFlyServer]),
    confirmedHotelProfiles: [{
      hotelName: 'Failure Hotel', city: 'Kyoto', chainCode: 'HY', hotelCode: '00781', sabreCode: 'HY 00781',
      sabreIdentityStatus: 'verified', sabreIdentitySource: 'mytour+flybest_response',
    }],
    onSabreIdentity: async () => { throw new Error('simulated persistence outage'); },
  });
  assert.equal(quoteDespiteFailure.rows[0].status, 'ok');
  assert.equal(failureFly, 1);
  assert.equal(quoteDespiteFailure.rows[0].offers.length, 1);

  // Administrator manual operations are versioned and auditable through history.
  const adminLock = await adminUpdateSabreIdentity(client, {
    actorId: U5, userId: U4, matchKey: (await loadHotelIdentityRows(client, U4))[0].matchKey,
    action: 'lock', note: 'verified by owner',
  });
  assert.equal(adminLock.saved, true);
  assert.equal((await loadHotelIdentityRows(client, U4))[0].sabreManualLock, true);
  const adminUnbind = await adminUpdateSabreIdentity(client, {
    actorId: U5, userId: U4, matchKey: (await loadHotelIdentityRows(client, U4))[0].matchKey,
    action: 'unbind', note: 'license review',
  });
  assert.equal(adminUnbind.saved, true);
  const unbound = (await loadHotelIdentityRows(client, U4))[0];
  assert.equal(unbound.hotelCode, '');
  assert.equal(unbound.sabreIdentityStatus, 'unverified');
  const adminCorrect = await adminUpdateSabreIdentity(client, {
    actorId: U5, userId: U4, matchKey: unbound.matchKey, action: 'correct',
    chainCode: 'MC', hotelCode: '00123', note: 'manual correction',
  });
  assert.equal(adminCorrect.saved, true);
  assert.equal((await loadHotelIdentityRows(client, U4))[0].hotelCode, '00123');
  const historyCount = await db.query(`select count(*)::int as n from public.hotel_profile_identity_history where user_id = $1`, [U4]);
  assert.ok(historyCount.rows[0].n >= 3);

  // Offline replay: use the retained adapter sample, fixed time and saved
  // effective views. No network, no cache, and no profile write occurs.
  const sampleResult = await queryFlyBestHotel({
    hotelName: 'Park Hyatt Kyoto', hotelNameAliases: [], city: 'Kyoto', country: 'JP',
    checkIn: '2027-03-10', checkOut: '2027-03-12', adults: 2, rooms: 1, currency: 'USD',
    chainCode: 'HY', hotelCode: '00781', allowMytour: false,
  }, { accessToken: 'flybest_identity_token', fetchImpl: fly1.fetchImpl });
  assert.equal(sampleResult.status, 'ok');
  const sample = { flybest: safeAdapterSample(sampleResult) };
  const replayViews = views();
  const beforeProfiles = (await db.query(`select count(*)::int as n from public.hotel_profiles`)).rows[0].n;
  const replay1 = await replayTravelComparison({
    query: request({ channels: ['flybest'] }),
    customerView: false,
    views: replayViews,
    samples: sample,
    fixedNow: new Date('2027-01-02T00:00:00Z'),
    traceId: 'trq-replay-zero-write',
  });
  const replay2 = await replayTravelComparison({
    query: request({ channels: ['flybest'] }),
    customerView: false,
    views: replayViews,
    samples: sample,
    fixedNow: new Date('2027-01-02T00:00:00Z'),
    traceId: 'trq-replay-zero-write',
  });
  assert.equal(replay1.result.rows[0].status, 'ok');
  assert.equal(replay1.result.rows[0].offers.length, 1);
  assert.equal(JSON.stringify(replay1.result.rows), JSON.stringify(replay2.result.rows), 'same sample replay is deterministic');
  assert.equal((await db.query(`select count(*)::int as n from public.hotel_profiles`)).rows[0].n, beforeProfiles, 'replay writes zero hotel profiles');
  assert.equal((await db.query(`select count(*)::int as n from public.travel_query_traces where trace_id = 'trq-replay-zero-write'`)).rows[0].n, 0, 'replay does not write a live trace');

  console.log('Round 10 Sabre identity regression passed: unified combined-code resolution, unique verification, first-save/cross-session reuse, combined-code with MyTour off, no-room preservation, single controlled invalid recovery, manual lock protection, idempotent concurrency, account isolation, retention gate, persistence failure tolerance, admin corrections/history, and deterministic zero-write offline replay');
} finally {
  await db.close();
}
