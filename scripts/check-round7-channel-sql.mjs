import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sql = await readFile(resolve(root, 'supabase/migrations/20261231100000_travel_channel_management.sql'), 'utf8');
const db = new PGlite();
try {
  await db.exec('create schema if not exists auth;');
  await db.exec('create table if not exists auth.users (id uuid primary key);');
  await db.exec('create role anon;');
  await db.exec('create role authenticated;');
  await db.exec('create or replace function public.is_current_user_admin() returns boolean language sql stable as $$ select false $$;');
  await db.exec(sql);

  const tables = await db.query(`
    select tablename, rowsecurity
    from pg_tables
    where schemaname = 'public' and tablename like 'travel_channel%'
    order by tablename
  `);
  assert.deepEqual(tables.rows.map(row => row.tablename), [
    'travel_channel_oauth_states',
    'travel_channel_oauth_tokens',
    'travel_channel_settings',
  ]);
  assert.equal(tables.rows.every(row => row.rowsecurity === true), true, 'all travel channel tables must enable RLS');

  const policies = await db.query(`
    select tablename, policyname, cmd, qual, with_check
    from pg_policies
    where tablename like 'travel_channel%'
    order by tablename, policyname
  `);
  assert.deepEqual(policies.rows.map(row => row.tablename), ['travel_channel_settings'], 'OAuth state/token tables must have no client policies');
  assert.equal(policies.rows[0].policyname, 'travel_channel_settings_admin');
  assert.match(policies.rows[0].qual || '', /is_current_user_admin\(\)/);
  assert.match(policies.rows[0].with_check || '', /is_current_user_admin\(\)/);

  const tokenPrivilege = await db.query(`
    select has_table_privilege('authenticated', 'public.travel_channel_oauth_tokens', 'select') as client_can_read_tokens,
           has_table_privilege('anon', 'public.travel_channel_oauth_states', 'select') as anon_can_read_states
  `);
  assert.equal(tokenPrivilege.rows[0].client_can_read_tokens, false, 'authenticated clients must not read OAuth tokens');
  assert.equal(tokenPrivilege.rows[0].anon_can_read_states, false, 'anonymous clients must not read OAuth states');

  const prefs = await db.query(`
    select column_name, column_default
    from information_schema.columns
    where table_name = 'travel_channel_settings'
      and column_name in ('is_default', 'last_query_success_at', 'last_query_latency_ms', 'last_test_status', 'auth_expires_at')
    order by column_name
  `);
  const defaults = Object.fromEntries(prefs.rows.map(row => [row.column_name, row.column_default]));
  assert.equal(defaults.is_default, 'true', 'a new channel row participates by default');
  assert.equal(Object.hasOwn(defaults, 'last_query_success_at'), true);
  assert.equal(Object.hasOwn(defaults, 'last_query_latency_ms'), true);
  assert.equal(Object.hasOwn(defaults, 'last_test_status'), true);
  assert.equal(Object.hasOwn(defaults, 'auth_expires_at'), true);

  await db.exec(`insert into public.travel_channel_settings (channel_id, enabled, is_default) values ('trivago', false, false);`);
  const inserted = await db.query(`select channel_id, enabled, is_default, last_test_status, last_query_status from public.travel_channel_settings where channel_id='trivago'`);
  assert.equal(inserted.rows[0].enabled, false);
  assert.equal(inserted.rows[0].last_test_status, 'never');
  assert.equal(inserted.rows[0].last_query_status, 'never');
  await assert.rejects(
    () => db.exec(`insert into public.travel_channel_settings (channel_id, enabled, is_default) values ('tripdeals', false, true);`),
    /travel_channel_default_requires_enabled/,
    'a disabled channel must not be able to remain a default comparison channel',
  );

  await db.exec(`update public.travel_channel_settings set last_query_status='success', last_query_latency_ms=12, last_query_at=now(), last_query_success_at=now() where channel_id='trivago';`);
  const updated = await db.query(`select last_query_status, last_query_latency_ms, last_query_success_at is not null as has_success from public.travel_channel_settings where channel_id='trivago'`);
  assert.equal(updated.rows[0].last_query_status, 'success');
  assert.equal(updated.rows[0].last_query_latency_ms, 12);
  assert.equal(updated.rows[0].has_success, true);
  await db.exec(`insert into public.travel_channel_oauth_tokens (channel_id, access_token, refresh_token) values ('flybest', 'synthetic-token', 'synthetic-refresh');`);
  const token = await db.query(`select channel_id, access_token is not null as has_access, updated_at is not null as has_updated from public.travel_channel_oauth_tokens where channel_id='flybest'`);
  assert.equal(token.rows[0].channel_id, 'flybest');
  assert.equal(token.rows[0].has_access, true);
  assert.equal(token.rows[0].has_updated, true);

  console.log('Round 7 travel channel SQL behavior passed on isolated PGlite schema (RLS, no client OAuth policies, preference constraint, query telemetry and defaults)');
} finally {
  await db.close();
}
