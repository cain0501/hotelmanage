import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const oldMigration = await readFile(resolve(root, 'supabase/migrations/20261231100000_travel_channel_management.sql'), 'utf8');
const newMigration = await readFile(resolve(root, 'supabase/migrations/20270102100000_travel_context_protection.sql'), 'utf8');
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
  // Install the previous trigger first, exactly as an already-migrated
  // environment would have it.
  await db.exec(oldMigration);

  // This row is deliberately inserted before the new migration. The new
  // migration must not rewrite existing history.
  await db.exec(`
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      'assistant',
      '新迁移之前已存在的受保护追问答复',
      '{"travel_context_protected":true,"travel_results":[]}'::jsonb
    );
  `);

  await db.exec(newMigration);
  await db.exec(newMigration); // idempotent trigger/function replacement

  const existing = await db.query(`
    select content, metadata from public.assistant_messages
    where id = '11111111-1111-4111-8111-111111111111'
  `);
  assert.equal(existing.rows[0].content, '新迁移之前已存在的受保护追问答复', 'the new migration must not rewrite existing rows');
  assert.equal(existing.rows[0].metadata.travel_context_protected, true, 'existing metadata must remain byte-for-byte');
  assert.equal(existing.rows[0].metadata.travel_history_redacted, undefined, 'old rows must not gain a redaction marker from the migration');

  // A no-tool follow-up that used internal travel context must now redact on
  // insert even though it has no travel_results.
  await db.query(`
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      '33333333-3333-4333-8333-333333333333',
      '22222222-2222-4222-8222-222222222222',
      'assistant',
      '不要重查，刚刚要多少积分：56000 分，佣金 300',
      '{"intent":"travel","travel_context_protected":true,"chat_route":{"intents":[],"tools":[]}}'::jsonb
    )
  `);
  const protectedRow = await db.query(`
    select content, metadata from public.assistant_messages
    where id = '33333333-3333-4333-8333-333333333333'
  `);
  assert.equal(protectedRow.rows[0].metadata.travel_history_redacted, true, 'a protected no-tool reply must be redacted');
  assert.equal(protectedRow.rows[0].metadata.travel_context_protected, true, 'the protection marker must be retained');
  assert.equal(protectedRow.rows[0].metadata.travel_results[0].redacted, true, 'the placeholder must use the existing redacted shape');
  assert.match(protectedRow.rows[0].content, /已隐藏/, 'the answer content must be replaced');
  assert.equal(JSON.stringify(protectedRow.rows[0]).includes('56000'), false, 'internal points must not persist');
  assert.equal(JSON.stringify(protectedRow.rows[0]).includes('佣金'), false, 'internal commission wording must not persist');
  assert.equal(JSON.stringify(protectedRow.rows[0]).includes('chat_route'), false, 'protected metadata must not preserve extra model fields');

  // An existing internal travel result row (without the new marker) must
  // still be redacted by the previous path.
  await db.query(`
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values (
      '44444444-4444-4444-8444-444444444444',
      '22222222-2222-4222-8222-222222222222',
      'assistant',
      '内部旅行结果：56000 分，佣金 300',
      '{"travel_results":[{"kind":"hotel_channel_comparison","customer_pricing":false,"rows":[{"offers":[{"commission_amount":300,"points_per_night":56000}]}]}]}'::jsonb
    )
  `);
  const internalRow = await db.query(`
    select content, metadata from public.assistant_messages
    where id = '44444444-4444-4444-8444-444444444444'
  `);
  assert.equal(internalRow.rows[0].metadata.travel_history_redacted, true, 'internal travel results keep the old redaction path');
  assert.equal(JSON.stringify(internalRow.rows[0]).includes('56000'), false);

  // Customer-safe quote history and ordinary unrelated replies stay usable.
  await db.query(`
    insert into public.assistant_messages (id, conversation_id, role, content, metadata)
    values
      (
        '55555555-5555-4555-8555-555555555555',
        '22222222-2222-4222-8222-222222222222',
        'assistant',
        '对客参考价 CNY 1000',
        '{"travel_results":[{"kind":"hotel_channel_comparison","customer_pricing":true,"customer_sanitized":true,"rows":[{"channel_label":"海外公开价","offers":[{"price_per_night":1000,"currency":"CNY"}]}]}]}'::jsonb
      ),
      (
        '66666666-6666-4666-8666-666666666666',
        '22222222-2222-4222-8222-222222222222',
        'assistant',
        '普通聊天回答',
        '{"intent":"general_assistance","travel_results":[]}'::jsonb
      )
  `);
  const customerRow = await db.query(`
    select content, metadata from public.assistant_messages
    where id = '55555555-5555-4555-8555-555555555555'
  `);
  assert.equal(customerRow.rows[0].metadata.travel_history_redacted, undefined, 'customer-safe history must remain readable');
  assert.equal(customerRow.rows[0].content, '对客参考价 CNY 1000');
  const ordinaryRow = await db.query(`
    select content, metadata from public.assistant_messages
    where id = '66666666-6666-4666-8666-666666666666'
  `);
  assert.deepEqual(ordinaryRow.rows[0].metadata, { intent: 'general_assistance', travel_results: [] });
  assert.equal(ordinaryRow.rows[0].content, '普通聊天回答');

  console.log('Round 9 rework02 isolated PGlite trigger test passed: protected no-tool replies redact on insert, existing rows are not rewritten, and customer-safe/ordinary history remains intact.');
} finally {
  await db.close();
}
