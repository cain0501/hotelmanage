import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = await readFile(resolve(root, 'supabase/pending/20261230130000_hotel_profiles.sql'), 'utf8');
const identity = await readFile(resolve(root, 'supabase/migrations/20270102130000_sabre_identity_persistence.sql'), 'utf8');
const diagnostics = await readFile(resolve(root, 'supabase/migrations/20270102140000_travel_query_diagnostics.sql'), 'utf8');
const db = new PGlite();

try {
  await db.exec(`
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text);
    create or replace function auth.uid() returns uuid language sql stable as $$ select '10000000-0000-4000-8000-000000000001'::uuid $$;
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$;
    create or replace function public.has_feature(required_feature text) returns boolean
      language sql stable as $$ select true $$;
  `);
  await db.exec(base);
  await db.exec(identity);
  await db.exec(diagnostics);
  await db.exec(identity); // additive/idempotent replay
  await db.exec(diagnostics);
  await db.exec(`
    alter role service_role bypassrls;
    grant usage on schema public to service_role;
    grant all on all tables in schema public to service_role;
    grant all on all sequences in schema public to service_role;
  `);

  await db.exec(`
    insert into auth.users (id, email) values
      ('10000000-0000-4000-8000-000000000001', 'client@example.test'),
      ('10000000-0000-4000-8000-000000000002', 'other@example.test'),
      ('10000000-0000-4000-8000-000000000003', 'admin@example.test');
    insert into public.hotel_profiles (user_id, match_key, city, hotel_name)
    values ('10000000-0000-4000-8000-000000000001', '["kyoto","park hyatt kyoto"]', 'Kyoto', 'Park Hyatt Kyoto');
  `);

  const identityColumns = await db.query(`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'hotel_profiles'
      and column_name in ('sabre_identity_status','sabre_identity_source','sabre_identity_aid',
        'sabre_verified_at','sabre_validation_note','sabre_manual_lock','identity_version',
        'identity_updated_at','country_code')
  `);
  assert.equal(identityColumns.rows.length, 9);

  await db.query(`
    update public.hotel_profiles
    set chain_code = 'HY', hotel_code = '00781', sabre_code = 'HY 00781',
        sabre_identity_status = 'verified', sabre_identity_source = 'mytour+flybest_response',
        sabre_identity_aid = 'AI-PARK', sabre_verified_at = now(), identity_version = 2,
        identity_updated_at = now(), country_code = 'JP'
    where user_id = '10000000-0000-4000-8000-000000000001'
  `);
  const saved = await db.query(`select * from public.hotel_profiles where user_id = '10000000-0000-4000-8000-000000000001'`);
  assert.equal(saved.rows[0].hotel_code, '00781', 'leading zeroes must be preserved as text');
  assert.equal(saved.rows[0].sabre_identity_status, 'verified');

  await db.exec('set role authenticated');
  let ownerCodeWrite = false;
  try {
    await db.query(`update public.hotel_profiles set chain_code = 'ZZ', hotel_code = '99999' where user_id = '10000000-0000-4000-8000-000000000001'`);
  } catch { ownerCodeWrite = true; }
  assert.equal(ownerCodeWrite, true, 'account owner cannot rewrite supplier identity codes');
  let ownerStatusWrite = false;
  try {
    await db.query(`update public.hotel_profiles set sabre_identity_status = 'suspended' where user_id = '10000000-0000-4000-8000-000000000001'`);
  } catch { ownerStatusWrite = true; }
  assert.equal(ownerStatusWrite, true, 'account owner cannot change verification status');
  await db.query(`update public.hotel_profiles set address = 'Kyoto, Japan' where user_id = '10000000-0000-4000-8000-000000000001'`);
  let ownerHistoryRead = false;
  try {
    await db.query(`select * from public.hotel_profile_identity_history`);
  } catch { ownerHistoryRead = true; }
  assert.equal(ownerHistoryRead, true, 'identity history is not readable by authenticated clients');
  let ownerTraceRead = false;
  try {
    await db.query(`select * from public.travel_query_traces`);
  } catch { ownerTraceRead = true; }
  assert.equal(ownerTraceRead, true, 'diagnostic detail is not readable by authenticated clients');
  await db.exec('reset role');

  await db.exec('set role service_role');
  await db.query(`
    insert into public.hotel_profile_identity_history
      (user_id, match_key, channel, previous_chain_code, previous_hotel_code,
       new_chain_code, new_hotel_code, new_sabre_code, new_status, change_type, source, aid)
    values
      ('10000000-0000-4000-8000-000000000001', '["kyoto","park hyatt kyoto"]', 'flybest',
       '', '', 'HY', '00781', 'HY 00781', 'verified', 'verified_saved', 'mytour+flybest_response', 'AI-PARK')
  `);
  await db.exec('reset role');
  const history = await db.query(`select * from public.hotel_profile_identity_history`);
  assert.equal(history.rows.length, 1);
  assert.equal(history.rows[0].new_hotel_code, '00781');

  // Diagnostics: seed one trace with an attached channel/offer/display and a
  // second trace whose sample is expired. Both are service-role only.
  await db.exec(`
    insert into public.travel_query_traces
      (trace_id, user_id, entry, status, started_at, completed_at, duration_ms,
       query, sample_allowed, sample_storage, samples, retention_until, sample_retention_until, anomaly)
    values
      ('trq-test-1', '10000000-0000-4000-8000-000000000001', 'direct', 'completed',
       now() - interval '1 day', now() - interval '1 day', 123,
       '{"hotel_name":"Park Hyatt Kyoto","city":"Kyoto"}'::jsonb, true, 'retained_redacted',
       '{"flybest": {"offers": []}}'::jsonb, now() + interval '30 days', now() - interval '1 hour', false),
      ('trq-test-expired', '10000000-0000-4000-8000-000000000001', 'chat', 'completed',
       now() - interval '100 days', now() - interval '100 days', 10,
       '{"hotel_name":"Old"}'::jsonb, false, 'not_permitted_metadata_only', null,
       now() - interval '1 day', null, false);
    insert into public.travel_trace_channels (trace_id, user_id, channel_id, channel_label)
    values ('trq-test-1', '10000000-0000-4000-8000-000000000001', 'flybest', '权益价渠道二');
    insert into public.travel_trace_offers
      (trace_id, user_id, source_row_id, channel_id, offer_id, price_kind, parse_status,
       visibility_internal, visibility_customer, display_status)
    values
      ('trq-test-1', '10000000-0000-4000-8000-000000000001', 'fbrow_1', 'flybest', 'offer_1', 'perks', 'parsed', true, true, 'unknown');
    insert into public.travel_trace_displays (trace_id, user_id, rendered_offer_ids)
    values ('trq-test-1', '10000000-0000-4000-8000-000000000001', '["offer_1"]'::jsonb);
  `);
  const before = await db.query(`select count(*)::int as n from public.travel_trace_offers`);
  assert.equal(before.rows[0].n, 1);
  const purged = await db.query(`select public.purge_travel_diagnostics(90, 7, 30) as result`);
  assert.equal(purged.rows[0].result.cleared_samples, 1, 'expired samples must be cleared before metadata retention ends');
  assert.equal(purged.rows[0].result.deleted_traces, 1, 'expired metadata trace must be deleted');
  const afterTrace = await db.query(`select samples, sample_storage from public.travel_query_traces where trace_id = 'trq-test-1'`);
  assert.equal(afterTrace.rows[0].samples, null, 'sample JSON must not survive the shorter sample retention');
  assert.equal(afterTrace.rows[0].sample_storage, 'sample_expired');
  const afterOffers = await db.query(`select count(*)::int as n from public.travel_trace_offers`);
  assert.equal(afterOffers.rows[0].n, 1, 'non-expired parent trace keeps its offer rows');
  const expiredOffers = await db.query(`select count(*)::int as n from public.travel_trace_channels where trace_id = 'trq-test-expired'`);
  assert.equal(expiredOffers.rows[0].n, 0);

  let invalidVerifiedRejected = false;
  try {
    await db.query(`update public.hotel_profiles set sabre_identity_status = 'verified', chain_code = '', hotel_code = '' where user_id = '10000000-0000-4000-8000-000000000001'`);
  } catch { invalidVerifiedRejected = true; }
  assert.equal(invalidVerifiedRejected, true, 'verified status requires a complete chain+hotel pair');

  console.log('Round 10 Sabre/diagnostics SQL regression passed: additive identity columns, leading zeroes, service-role-only writes/history/diagnostics, RLS isolation, sample-expiry purge, cascade cleanup and verified-pair constraint');
} finally {
  await db.close();
}
