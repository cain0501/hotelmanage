import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import {
  loadTravelChannelSettings,
  mergeTravelChannelSettings,
  recordTravelChannelObservations,
  testResultRow,
  upsertPreferenceRows,
  validatePreferenceChanges,
} from '../supabase/functions/ai-accounting/travel-channel-settings.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migration = await readFile(resolve(root, 'supabase/migrations/20261231100000_travel_channel_management.sql'), 'utf8');
const env = values => name => values[name];
const now = new Date('2026-12-31T03:00:00.000Z');

const SETTINGS_COLUMNS = new Set([
  'channel_id', 'preference_configured', 'enabled', 'is_default', 'updated_by', 'created_at', 'updated_at',
  'last_test_status', 'last_test_message', 'last_test_latency_ms', 'last_test_at', 'last_success_at',
  'last_query_status', 'last_query_message', 'last_query_latency_ms', 'last_query_at', 'last_query_success_at',
  'quota_remaining', 'quota_total', 'quota_unit', 'quota_note', 'auth_expires_at',
]);

/**
 * Minimal PostgREST-shaped client over PGlite. Upserts use PostgreSQL's real
 * ON CONFLICT DO UPDATE semantics: only the columns present in the payload are
 * written, so the SQL defaults (enabled/is_default/preference_configured=false)
 * apply on INSERT and are never overwritten by telemetry/test writes.
 */
function createClient(db) {
  return {
    from(table) {
      assert.equal(table, 'travel_channel_settings');
      return {
        async select(columns) {
          const list = String(columns).split(',').map(item => item.trim()).filter(Boolean);
          for (const column of list) assert.ok(SETTINGS_COLUMNS.has(column), `unexpected select column ${column}`);
          const result = await db.query(`select ${list.join(', ')} from public.travel_channel_settings order by channel_id`);
          return { data: result.rows, error: null };
        },
        async upsert(rows, options) {
          assert.equal(options?.onConflict, 'channel_id');
          try {
            for (const row of Array.isArray(rows) ? rows : [rows]) {
              const columns = Object.keys(row);
              assert.ok(columns.length > 0);
              for (const column of columns) assert.ok(SETTINGS_COLUMNS.has(column), `unexpected upsert column ${column}`);
              const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
              const updates = columns.filter(column => column !== 'channel_id')
                .map(column => `${column} = excluded.${column}`)
                .join(', ');
              const sql = `insert into public.travel_channel_settings (${columns.join(', ')}) values (${placeholders}) on conflict (channel_id) do update set ${updates}`;
              await db.query(sql, columns.map(column => row[column]));
            }
            return { error: null };
          } catch (error) {
            return { error };
          }
        },
      };
    },
  };
}

const db = new PGlite();
try {
  await db.exec('create schema if not exists auth;');
  await db.exec('create table if not exists auth.users (id uuid primary key);');
  await db.exec('create role anon;');
  await db.exec('create role authenticated;');
  await db.exec('create or replace function public.is_current_user_admin() returns boolean language sql stable as $$ select false $$;');
  await db.exec(`
    create table if not exists public.assistant_conversations (
      id uuid primary key,
      summary text not null default ''
    );
    create table if not exists public.assistant_messages (
      id uuid primary key,
      conversation_id uuid,
      role text not null default 'assistant',
      content text not null default '',
      metadata jsonb not null default '{}'::jsonb
    );
    create table if not exists public.assistant_tool_calls (
      id uuid primary key,
      conversation_id uuid,
      tool_name text not null,
      result jsonb not null default '{}'::jsonb,
      error_message text not null default ''
    );
  `);
  await db.exec(migration);
  await db.exec(`insert into auth.users (id) values ('aaaaaaaa-0000-4000-8000-000000000001') on conflict (id) do nothing;`);

  const client = createClient(db);
  const statuses = travelChannelStatuses(env({
    TRAVEL_PROVIDER: 'rollinggo',
    ROLLINGGO_API_KEY: 'synthetic-rollinggo-key',
    TRAVEL_SEARCH_ENABLED: 'true',
    LITEAPI_API_KEY: 'sand_synthetic-key',
    DIRECTRATE_API_KEY: 'synthetic-direct-key',
    CTRIP_WENDAO_TOKEN: 'synthetic-ctrip-token',
  }), { authorized: { flybest: true } });
  const merge = rows => new Map(mergeTravelChannelSettings(statuses, rows, now).map(view => [view.id, view]));

  // Empty preference table: the configured free/default channels participate
  // by default; every billing-clearance channel stays off.
  const emptyLoaded = await loadTravelChannelSettings(client);
  assert.equal(emptyLoaded.schemaReady, true);
  assert.deepEqual(emptyLoaded.rows, []);
  const initial = merge(emptyLoaded.rows);
  assert.equal(initial.get('rollinggo').enabled, true, 'configured RollingGo participates without an explicit row');
  assert.equal(initial.get('rollinggo').isDefault, true);
  assert.equal(initial.get('trivago').enabled, true, 'keyless Trivago participates without an explicit row');
  assert.equal(initial.get('trivago').isDefault, true);
  for (const id of ['liteapi', 'directrate', 'ctrip', 'flybest']) {
    assert.equal(initial.get(id).enabled, false, `${id} must stay off without an admin preference`);
    assert.equal(initial.get(id).isDefault, false, `${id} must not join default comparison without an admin preference`);
  }

  // First real telemetry insert (no preference row existed). SQL must fill
  // enabled/is_default/preference_configured=false, and the next read must
  // NOT interpret that row as an explicit admin disable.
  const firstObservation = await recordTravelChannelObservations(client, [
    { channelId: 'rollinggo', status: 'success', latencyMs: 42, checkedAt: '2026-12-31T04:00:00.000Z' },
    { channelId: 'trivago', status: 'success', latencyMs: 17, checkedAt: '2026-12-31T04:00:00.000Z' },
    { channelId: 'liteapi', status: 'failed', latencyMs: 900, checkedAt: '2026-12-31T04:00:00.000Z', message: 'UPSTREAM_TIMEOUT' },
    { channelId: 'flybest', status: 'success', latencyMs: 120, checkedAt: '2026-12-31T04:00:00.000Z' },
  ]);
  assert.equal(firstObservation, true, 'the real telemetry helper must persist on first insert');
  const afterFirst = await db.query(`
    select channel_id, preference_configured, enabled, is_default, last_query_status, last_query_latency_ms
    from public.travel_channel_settings order by channel_id
  `);
  const firstRows = new Map(afterFirst.rows.map(row => [row.channel_id, row]));
  for (const id of ['rollinggo', 'trivago', 'liteapi', 'flybest']) {
    assert.equal(firstRows.get(id).preference_configured, false, `${id}: telemetry insert must not claim an admin preference`);
    assert.equal(firstRows.get(id).enabled, false, `${id}: SQL default enabled stays false`);
    assert.equal(firstRows.get(id).is_default, false);
  }
  assert.equal(firstRows.get('rollinggo').last_query_status, 'success');
  assert.equal(firstRows.get('rollinggo').last_query_latency_ms, 42);
  assert.equal(firstRows.get('liteapi').last_query_status, 'failed');

  const afterFirstLoaded = await loadTravelChannelSettings(client);
  assert.equal(afterFirstLoaded.schemaReady, true);
  assert.equal(afterFirstLoaded.rows.length, 4);
  assert.equal(afterFirstLoaded.rows.every(row => row.preference_configured === false), true);
  const afterFirstMerge = merge(afterFirstLoaded.rows);
  assert.equal(afterFirstMerge.get('rollinggo').enabled, true, 'telemetry row must not disable RollingGo');
  assert.equal(afterFirstMerge.get('rollinggo').isDefault, true);
  assert.equal(afterFirstMerge.get('trivago').enabled, true, 'telemetry row must not disable Trivago');
  assert.equal(afterFirstMerge.get('trivago').isDefault, true);
  for (const id of ['liteapi', 'flybest']) {
    assert.equal(afterFirstMerge.get(id).enabled, false, `${id} stays off after telemetry`);
    assert.equal(afterFirstMerge.get(id).isDefault, false);
  }

  // Second consecutive query (UPDATE path of the upsert) keeps the same state.
  const secondObservation = await recordTravelChannelObservations(client, [
    { channelId: 'rollinggo', status: 'failed', latencyMs: 60, checkedAt: '2026-12-31T05:00:00.000Z', message: 'RATE_LIMITED' },
    { channelId: 'trivago', status: 'success', latencyMs: 11, checkedAt: '2026-12-31T05:00:00.000Z' },
  ]);
  assert.equal(secondObservation, true);
  const afterSecond = merge((await loadTravelChannelSettings(client)).rows);
  assert.equal(afterSecond.get('rollinggo').enabled, true, 'a second query must not disable RollingGo either');
  assert.equal(afterSecond.get('rollinggo').isDefault, true);
  assert.equal(afterSecond.get('trivago').enabled, true);
  assert.equal(afterSecond.get('trivago').isDefault, true);
  const secondRow = await db.query(`select last_query_status, last_query_latency_ms, preference_configured from public.travel_channel_settings where channel_id='rollinggo'`);
  assert.equal(secondRow.rows[0].last_query_status, 'failed');
  assert.equal(secondRow.rows[0].last_query_latency_ms, 60);
  assert.equal(secondRow.rows[0].preference_configured, false);

  // Connection tests use the same partial-column write and must not touch
  // admin preferences either.
  const testRow = testResultRow({ channelId: 'trivago', ok: true, message: 'ok', latencyMs: 23.4, checkedAt: '2026-12-31T05:10:00.000Z' });
  assert.equal('preference_configured' in testRow, false, 'testResultRow must not carry a preference marker');
  const testWrite = await client.from('travel_channel_settings').upsert([testRow], { onConflict: 'channel_id' });
  assert.equal(testWrite.error, null);
  const afterTest = await db.query(`select preference_configured, enabled, is_default, last_test_status, last_query_status from public.travel_channel_settings where channel_id='trivago'`);
  assert.equal(afterTest.rows[0].preference_configured, false);
  assert.equal(afterTest.rows[0].last_test_status, 'success');
  assert.equal(afterTest.rows[0].last_query_status, 'success', 'connection test must keep query telemetry intact');
  const afterTestMerge = merge((await loadTravelChannelSettings(client)).rows);
  assert.equal(afterTestMerge.get('trivago').enabled, true, 'a connection test must not disable Trivago');
  assert.equal(afterTestMerge.get('trivago').connection, 'connected');
  // A brand-new channel whose first row comes from a connection test stays off
  // when the catalogue default is off.
  const liteTest = testResultRow({ channelId: 'ctrip', ok: false, message: 'timeout', latencyMs: 1000, checkedAt: '2026-12-31T05:20:00.000Z' });
  await client.from('travel_channel_settings').upsert([liteTest], { onConflict: 'channel_id' });
  const ctripRow = await db.query(`select preference_configured, enabled, is_default, last_test_status from public.travel_channel_settings where channel_id='ctrip'`);
  assert.equal(ctripRow.rows[0].preference_configured, false);
  assert.equal(ctripRow.rows[0].enabled, false);
  assert.equal(ctripRow.rows[0].is_default, false);
  assert.equal(merge((await loadTravelChannelSettings(client)).rows).get('ctrip').enabled, false);

  // Explicit admin disable is persisted with the marker and survives later
  // telemetry/test writes.
  const currentRows = (await loadTravelChannelSettings(client)).rows;
  const currentViews = mergeTravelChannelSettings(statuses, currentRows, now);
  const validated = validatePreferenceChanges([{ id: 'trivago', enabled: false, isDefault: false }], currentViews);
  assert.equal(validated.ok, true);
  if (validated.ok) {
    const rows = upsertPreferenceRows(currentRows, validated.changes, 'aaaaaaaa-0000-4000-8000-000000000001', now.toISOString());
    assert.equal(rows.length, 1);
    assert.equal(rows[0].preference_configured, true, 'only an explicit admin save writes the preference marker');
    assert.equal(rows[0].enabled, false);
    assert.equal(rows[0].is_default, false);
    const saved = await client.from('travel_channel_settings').upsert(rows, { onConflict: 'channel_id' });
    assert.equal(saved.error, null);
  }
  const explicitOff = merge((await loadTravelChannelSettings(client)).rows);
  assert.equal(explicitOff.get('trivago').enabled, false, 'an explicit admin disable must win');
  assert.equal(explicitOff.get('trivago').isDefault, false);
  assert.equal(explicitOff.get('trivago').state, 'disabled');
  assert.equal(explicitOff.get('trivago').connection, 'disabled');
  assert.equal(explicitOff.get('rollinggo').enabled, true, 'other channels are unaffected');
  await recordTravelChannelObservations(client, [
    { channelId: 'trivago', status: 'success', latencyMs: 9, checkedAt: '2026-12-31T06:00:00.000Z' },
  ]);
  await client.from('travel_channel_settings').upsert([
    testResultRow({ channelId: 'trivago', ok: true, message: 'ok', latencyMs: 5, checkedAt: '2026-12-31T06:05:00.000Z' }),
  ], { onConflict: 'channel_id' });
  const explicitOffLater = merge((await loadTravelChannelSettings(client)).rows).get('trivago');
  assert.equal(explicitOffLater.enabled, false, 'telemetry/test writes after an explicit disable must not re-enable the channel');
  assert.equal(explicitOffLater.isDefault, false);
  assert.equal(explicitOffLater.state, 'disabled');
  assert.equal(explicitOffLater.connection, 'disabled', 'an explicit disable is not masked by later test results');
  assert.equal(explicitOffLater.lastTest.status, 'success', 'diagnostics still update while the explicit disable remains');

  // An explicit admin enable of a paid channel also keeps its marker through
  // telemetry writes; it never becomes default without being asked to.
  const validatedOn = validatePreferenceChanges([{ id: 'liteapi', enabled: true, isDefault: false }], mergeTravelChannelSettings(statuses, (await loadTravelChannelSettings(client)).rows, now));
  assert.equal(validatedOn.ok, true, 'an available paid channel may be explicitly enabled');
  if (validatedOn.ok) {
    const rows = upsertPreferenceRows((await loadTravelChannelSettings(client)).rows, validatedOn.changes, 'aaaaaaaa-0000-4000-8000-000000000001', now.toISOString());
    await client.from('travel_channel_settings').upsert(rows, { onConflict: 'channel_id' });
  }
  await recordTravelChannelObservations(client, [
    { channelId: 'liteapi', status: 'success', latencyMs: 200, checkedAt: '2026-12-31T06:10:00.000Z' },
  ]);
  const explicitOnLater = merge((await loadTravelChannelSettings(client)).rows).get('liteapi');
  assert.equal(explicitOnLater.enabled, true, 'explicit enable survives later telemetry');
  assert.equal(explicitOnLater.isDefault, false, 'explicit enable without default intent stays out of default comparison');

  // Concurrent saving: an admin preference upsert and a telemetry upsert race
  // on rows that do not exist yet. Whichever lands first, the final row must
  // keep the admin's explicit values and the telemetry diagnostics.
  await db.exec(`delete from public.travel_channel_settings where channel_id in ('directrate', 'ctrip');`);
  const concurrentAdmin = upsertPreferenceRows([], [
    { id: 'directrate', enabled: false, isDefault: false },
    { id: 'ctrip', enabled: true, isDefault: false },
  ], 'aaaaaaaa-0000-4000-8000-000000000001', now.toISOString());
  const concurrentTelemetry = [
    { channel_id: 'directrate', last_query_status: 'success', last_query_message: '', last_query_latency_ms: 15, last_query_at: '2026-12-31T06:20:00.000Z', last_query_success_at: '2026-12-31T06:20:00.000Z' },
    { channel_id: 'ctrip', last_query_status: 'failed', last_query_message: 'UPSTREAM_TIMEOUT', last_query_latency_ms: 800, last_query_at: '2026-12-31T06:20:00.000Z' },
  ];
  const [adminWrite, telemetryWrite] = await Promise.all([
    client.from('travel_channel_settings').upsert(concurrentAdmin, { onConflict: 'channel_id' }),
    client.from('travel_channel_settings').upsert(concurrentTelemetry, { onConflict: 'channel_id' }),
  ]);
  assert.equal(adminWrite.error, null);
  assert.equal(telemetryWrite.error, null);
  const concurrentRows = new Map((await db.query(`
    select channel_id, preference_configured, enabled, is_default, last_query_status
    from public.travel_channel_settings where channel_id in ('directrate', 'ctrip')
  `)).rows.map(row => [row.channel_id, row]));
  assert.equal(concurrentRows.get('directrate').preference_configured, true, 'concurrent telemetry must not erase the explicit preference marker');
  assert.equal(concurrentRows.get('directrate').enabled, false);
  assert.equal(concurrentRows.get('ctrip').preference_configured, true);
  assert.equal(concurrentRows.get('ctrip').enabled, true, 'concurrent telemetry must not disable an explicit admin enable');
  assert.equal(concurrentRows.get('ctrip').is_default, false);
  assert.equal(concurrentRows.get('ctrip').last_query_status, 'failed');
  const concurrentMerge = merge((await loadTravelChannelSettings(client)).rows);
  assert.equal(concurrentMerge.get('directrate').enabled, false, 'Directrate remains disabled by explicit admin choice');
  assert.equal(concurrentMerge.get('ctrip').enabled, true);
  assert.equal(concurrentMerge.get('ctrip').isDefault, false);

  // Telemetry-created paid rows never become enabled/default no matter how
  // many times they are written.
  await db.exec(`delete from public.travel_channel_settings where channel_id in ('flybest', 'liteapi');`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await recordTravelChannelObservations(client, [
      { channelId: 'flybest', status: 'success', latencyMs: 30, checkedAt: `2026-12-31T07:0${attempt}:00.000Z` },
      { channelId: 'liteapi', status: 'success', latencyMs: 30, checkedAt: `2026-12-31T07:0${attempt}:00.000Z` },
    ]);
  }
  const paidMerge = merge((await loadTravelChannelSettings(client)).rows);
  for (const id of ['flybest', 'liteapi']) {
    assert.equal(paidMerge.get(id).enabled, false, `${id} must remain off after repeated telemetry-created rows`);
    assert.equal(paidMerge.get(id).isDefault, false);
  }

  console.log('Round 7 rework 02 preferences behavior passed on PGlite (unset vs explicit, first telemetry insert, repeated queries, connection tests, admin disable/enable, concurrent saves, paid channels default off)');
} finally {
  await db.close();
}
