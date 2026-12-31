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
    insert into public.assistant_conversations (id, summary)
    values ('11111111-1111-4111-8111-111111111111', '旧摘要：内部价 1000，佣金 300');
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      '22222222-2222-4222-8222-222222222222',
      '11111111-1111-4111-8111-111111111111',
      'assistant',
      '旧内部旅行回答：采购价 1000，佣金 300，测试凭据 sand_legacy_secret',
      '{"travel_results":[{"kind":"hotel_channel_comparison","customer_pricing":false,"rows":[{"channel_id":"liteapi","offers":[{"commission_amount":300,"gross_total":1100,"net_total":1000}]}]}]}'::jsonb
    );
    insert into public.assistant_tool_calls (id, conversation_id, tool_name, result, error_message)
    values (
      '33333333-3333-4333-8333-333333333333',
      '11111111-1111-4111-8111-111111111111',
      'compare_travel_hotels',
      '{"travel_reference":{"kind":"hotel_channel_comparison","rows":[{"channel_id":"liteapi","offers":[{"commission_amount":300,"total_price":1000}]}]}}'::jsonb,
      'Bearer sand_legacy_secret refresh_legacy_secret'
    );
    -- Ordinary conversations must survive the migration untouched.
    insert into public.assistant_conversations (id, summary)
    values
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '普通会话摘要 keep'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '空数组会话摘要 keep'),
      ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '仅旅行工具摘要'),
      ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '普通记账摘要 keep');
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      'a1111111-1111-4111-8111-111111111111',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'assistant',
      '普通回答，没有旅行内容',
      '{"intent":"general_assistance","query_results":[]}'::jsonb
    );
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      'b1111111-1111-4111-8111-111111111111',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'assistant',
      '普通记账回答，没有旅行内容',
      '{"intent":"business_query","travel_results":[]}'::jsonb
    );
    insert into public.assistant_tool_calls (id, conversation_id, tool_name, result, error_message)
    values (
      'c1111111-1111-4111-8111-111111111111',
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      'search_travel_hotels',
      '{"travel_reference":{"kind":"hotel_reference_search","hotels":[{"hotel_id":"h1","commission_amount":300}]}}'::jsonb,
      ''
    );
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      'd1111111-1111-4111-8111-111111111111',
      'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      'assistant',
      '普通记账回答',
      '{"intent":"business_query","travel_results":[]}'::jsonb
    );
  `);
  await db.exec(sql);

  // Legacy rows rewritten by the migration.
  const legacyMessage = await db.query(`
    select content, metadata
    from public.assistant_messages
    where id = '22222222-2222-4222-8222-222222222222'
  `);
  assert.equal(legacyMessage.rows[0].metadata.travel_history_redacted, true, 'the migration must rewrite legacy internal travel history');
  assert.equal(legacyMessage.rows[0].metadata.travel_results[0].redacted, true);
  assert.equal(JSON.stringify(legacyMessage.rows[0]).includes('commission_amount'), false);
  assert.equal(JSON.stringify(legacyMessage.rows[0]).includes('sand_legacy_secret'), false);
  assert.match(legacyMessage.rows[0].content, /已隐藏/);
  const legacyTool = await db.query(`
    select result, error_message from public.assistant_tool_calls where id = '33333333-3333-4333-8333-333333333333'
  `);
  assert.equal(legacyTool.rows[0].result.travel_reference.redacted, true);
  assert.equal(legacyTool.rows[0].error_message, '');
  assert.equal(JSON.stringify(legacyTool.rows[0]).includes('sand_legacy_secret'), false);
  const legacySummary = await db.query(`select summary from public.assistant_conversations where id = '11111111-1111-4111-8111-111111111111'`);
  assert.equal(legacySummary.rows[0].summary, '', 'old travel conversation summary must be cleared');

  // Empty arrays and missing keys are not travel history: summaries and
  // metadata must survive byte-for-byte (the trigger must not rewrite them).
  const ordinaryMissingKey = await db.query(`select summary from public.assistant_conversations where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`);
  assert.equal(ordinaryMissingKey.rows[0].summary, '普通会话摘要 keep', 'a conversation without travel results must keep its summary');
  const ordinaryMissingKeyMessage = await db.query(`select metadata from public.assistant_messages where id = 'a1111111-1111-4111-8111-111111111111'`);
  assert.deepEqual(ordinaryMissingKeyMessage.rows[0].metadata, { intent: 'general_assistance', query_results: [] });
  const ordinaryEmptyArray = await db.query(`select summary from public.assistant_conversations where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'`);
  assert.equal(ordinaryEmptyArray.rows[0].summary, '空数组会话摘要 keep', 'an empty travel_results array must not clear an ordinary conversation summary');
  const ordinaryEmptyArrayMessage = await db.query(`select metadata from public.assistant_messages where id = 'b1111111-1111-4111-8111-111111111111'`);
  assert.deepEqual(ordinaryEmptyArrayMessage.rows[0].metadata, { intent: 'business_query', travel_results: [] }, 'an empty travel_results array must not be rewritten');
  const ordinaryAccounting = await db.query(`select summary from public.assistant_conversations where id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'`);
  assert.equal(ordinaryAccounting.rows[0].summary, '普通记账摘要 keep');
  const toolOnlyTravel = await db.query(`select summary from public.assistant_conversations where id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'`);
  assert.equal(toolOnlyTravel.rows[0].summary, '', 'a conversation with actual travel tool calls must still be cleared');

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
      and column_name in ('enabled', 'is_default', 'preference_configured', 'last_query_success_at', 'last_query_latency_ms', 'last_test_status', 'auth_expires_at')
    order by column_name
  `);
  const defaults = Object.fromEntries(prefs.rows.map(row => [row.column_name, row.column_default]));
  assert.equal(defaults.enabled, 'false', 'a new channel row must default disabled');
  assert.equal(defaults.is_default, 'false', 'a new channel row must not participate by default');
  assert.equal(defaults.preference_configured, 'false', 'telemetry/test-created rows must not look like explicit admin preferences');
  assert.equal(Object.hasOwn(defaults, 'last_query_success_at'), true);
  assert.equal(Object.hasOwn(defaults, 'last_query_latency_ms'), true);
  assert.equal(Object.hasOwn(defaults, 'last_test_status'), true);
  assert.equal(Object.hasOwn(defaults, 'auth_expires_at'), true);

  await db.exec(`insert into public.travel_channel_settings (channel_id, enabled, is_default) values ('trivago', false, false);`);
  const inserted = await db.query(`select channel_id, enabled, is_default, last_test_status, last_query_status from public.travel_channel_settings where channel_id='trivago'`);
  assert.equal(inserted.rows[0].enabled, false);
  assert.equal(inserted.rows[0].last_test_status, 'never');
  assert.equal(inserted.rows[0].last_query_status, 'never');
  await db.exec(`insert into public.travel_channel_settings (channel_id) values ('kiwi');`);
  const defaulted = await db.query(`select enabled, is_default, preference_configured from public.travel_channel_settings where channel_id='kiwi'`);
  assert.equal(defaulted.rows[0].enabled, false, 'telemetry/test-created row defaults to disabled');
  assert.equal(defaulted.rows[0].is_default, false);
  assert.equal(defaulted.rows[0].preference_configured, false, 'a telemetry-created row must not be treated as an explicit admin preference');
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
  const token = await db.query(`select channel_id, access_token is not null as has_access, updated_at is not null as has_updated, auth_version from public.travel_channel_oauth_tokens where channel_id='flybest'`);
  assert.equal(token.rows[0].channel_id, 'flybest');
  assert.equal(token.rows[0].has_access, true);
  assert.equal(token.rows[0].has_updated, true);
  assert.equal(token.rows[0].auth_version, 0, 'OAuth token row starts at epoch 0 until a callback saves the grant');
  const versionColumns = await db.query(`
    select table_name, column_name, column_default
    from information_schema.columns
    where column_name = 'auth_version' and table_name in ('travel_channel_oauth_states', 'travel_channel_oauth_tokens')
    order by table_name
  `);
  assert.deepEqual(versionColumns.rows.map(row => row.table_name), ['travel_channel_oauth_states', 'travel_channel_oauth_tokens']);

  // New history writes: internal and marked-unsafe customer rows are redacted.
  await db.exec(`
    insert into public.assistant_conversations (id, summary) values ('44444444-4444-4444-8444-444444444444', '内部摘要 1000');
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      '55555555-5555-4555-8555-555555555555', '44444444-4444-4444-8444-444444444444', 'assistant',
      '内部佣金 300 与采购价 1000',
      '{"travel_results":[{"kind":"hotel_channel_comparison","customer_pricing":false,"rows":[{"channel_id":"liteapi","offers":[{"commission_amount":300,"net_total":1000}]}]}]}'::jsonb
    );
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      '66666666-6666-4666-8666-666666666666', '44444444-4444-4444-8444-444444444444', 'assistant',
      '客户报价 1000', '{"travel_results":[{"kind":"hotel_channel_comparison","customer_pricing":true,"customer_sanitized":true,"rows":[{"channel_label":"公开住宿价渠道一","offers":[{"price_kind":"cash","currency":"CNY","price_per_night":1000,"total_price":2000}]}]}]}'::jsonb
    );
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      '77777777-7777-4777-8777-777777777777', '44444444-4444-4444-8444-444444444444', 'assistant',
      '带佣金的对客结果', '{"travel_results":[{"kind":"hotel_channel_comparison","customer_pricing":true,"customer_sanitized":true,"rows":[{"offers":[{"commission_amount":300}]}]}]}'::jsonb
    );
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      '88888888-8888-4888-8888-888888888888', '44444444-4444-4444-8444-444444444444', 'assistant',
      '未标记的对客结果', '{"travel_results":[{"kind":"hotel_channel_comparison","customer_pricing":true,"rows":[{"offers":[{"price_kind":"cash","total_price":2000}]}]}]}'::jsonb
    );
    insert into public.assistant_tool_calls (id, conversation_id, tool_name, result, error_message)
    values (
      '99999999-9999-4999-8999-999999999999', '44444444-4444-4444-8444-444444444444', 'search_travel_hotels',
      '{"travel_reference":{"kind":"hotel_reference_search","query":{"destination":"广州"},"next_page_token":"page-2","hotels":[{"hotel_id":"h1","reference_price":{"amount":1000,"message":"sand_new_secret"}}]}}'::jsonb,
      'Bearer sand_new_secret'
    );
  `);
  const newInternal = await db.query(`select content, metadata from public.assistant_messages where id = '55555555-5555-4555-8555-555555555555'`);
  assert.equal(newInternal.rows[0].metadata.travel_history_redacted, true);
  assert.match(newInternal.rows[0].content, /已隐藏/);
  assert.equal(JSON.stringify(newInternal.rows[0]).includes('commission_amount'), false);
  const safeCustomer = await db.query(`select content, metadata from public.assistant_messages where id = '66666666-6666-4666-8666-666666666666'`);
  assert.equal(safeCustomer.rows[0].content, '客户报价 1000', 'server-rebuilt customer results remain replayable');
  assert.equal(safeCustomer.rows[0].metadata.travel_history_redacted, undefined);
  const unsafeCustomer = await db.query(`select metadata from public.assistant_messages where id = '77777777-7777-4777-8777-777777777777'`);
  assert.equal(unsafeCustomer.rows[0].metadata.travel_history_redacted, true, 'customer flag without sanitization or with forbidden keys must be redacted');
  const unmarkedCustomer = await db.query(`select metadata from public.assistant_messages where id = '88888888-8888-4888-8888-888888888888'`);
  assert.equal(unmarkedCustomer.rows[0].metadata.travel_history_redacted, true);
  const newTool = await db.query(`select result, error_message from public.assistant_tool_calls where id = '99999999-9999-4999-8999-999999999999'`);
  assert.equal(newTool.rows[0].result.travel_reference.redacted, true);
  assert.equal(newTool.rows[0].result.travel_reference.query.destination, '广州', 'pagination query state may be kept');
  assert.equal(newTool.rows[0].result.travel_reference.next_page_token, 'page-2', 'pagination token may be kept');
  assert.equal(JSON.stringify(newTool.rows[0]).includes('sand_new_secret'), false);
  assert.equal(JSON.stringify(newTool.rows[0]).includes('hotels'), false);
  assert.equal(newTool.rows[0].error_message, '');

  // Re-running the migration on an already-upgraded database must be a no-op
  // for ordinary history and must keep redacted placeholders stable.
  // It also completes the upgrade from the first rework: rows saved by an
  // admin carry updated_by and must retain their explicit preference, while
  // telemetry/test-created rows stay "unset".
  await db.exec(`
    insert into auth.users (id)
    values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
    on conflict (id) do nothing;
    insert into public.travel_channel_settings (channel_id, enabled, is_default, updated_by)
    values ('legacy_admin_channel', false, false, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
    insert into public.travel_channel_settings (channel_id)
    values ('legacy_telemetry_channel');
  `);
  const beforeRerunInternal = await db.query(`select content, metadata from public.assistant_messages where id = '22222222-2222-4222-8222-222222222222'`);
  await db.exec(sql);
  const afterRerunInternal = await db.query(`select content, metadata from public.assistant_messages where id = '22222222-2222-4222-8222-222222222222'`);
  assert.deepEqual(afterRerunInternal.rows[0], beforeRerunInternal.rows[0], 'redacted placeholders must stay stable when the migration is re-run');
  const rerunEmptyArray = await db.query(`select metadata from public.assistant_messages where id = 'b1111111-1111-4111-8111-111111111111'`);
  assert.deepEqual(rerunEmptyArray.rows[0].metadata, { intent: 'business_query', travel_results: [] }, 're-running the migration must not rewrite ordinary empty-array messages');
  const rerunSummaries = await db.query(`
    select id, summary from public.assistant_conversations
    where id in (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    )
    order by id
  `);
  assert.deepEqual(rerunSummaries.rows.map(row => row.summary), ['普通会话摘要 keep', '空数组会话摘要 keep', '普通记账摘要 keep']);
  const preferenceBackfill = await db.query(`
    select channel_id, preference_configured
    from public.travel_channel_settings
    where channel_id in ('legacy_admin_channel', 'legacy_telemetry_channel')
    order by channel_id
  `);
  assert.deepEqual(preferenceBackfill.rows, [
    { channel_id: 'legacy_admin_channel', preference_configured: true },
    { channel_id: 'legacy_telemetry_channel', preference_configured: false },
  ], 'upgrade must preserve admin-saved preferences and leave diagnostics-created rows unset');

  console.log('Round 7 travel channel SQL behavior passed on isolated PGlite schema (RLS, no client OAuth policies, OAuth version columns, false-by-default preferences, query telemetry, history redaction and legacy rewrite)');
} finally {
  await db.close();
}
