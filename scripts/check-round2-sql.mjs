import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationNames = (await readdir(resolve(root, 'supabase/migrations'))).filter(name => name.endsWith('.sql')).sort();
const pendingNames = (await readdir(resolve(root, 'supabase/pending'))).filter(name => name.endsWith('.sql')).sort();
const sqlText = path => readFile(resolve(root, path), 'utf8');

const SUPABASE_STUBS = `
create role anon nologin;
create role authenticated nologin;
create schema if not exists auth;
create schema if not exists storage;
create table if not exists auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid
  language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table if not exists storage.buckets (id text primary key, name text, public boolean);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text,
  name text
);
create or replace function storage.foldername(name text) returns text[]
  language sql immutable
  as $$ select string_to_array(name, '/') $$;
create publication supabase_realtime;
`;

async function newDatabase() {
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  return db;
}

async function applyFile(db, label, path) {
  try {
    await db.exec(await sqlText(path));
  } catch (error) {
    throw new Error(`${label} failed: ${error.message}`);
  }
}

async function grantBaseTablePrivileges(db) {
  // Supabase grants table privileges to authenticated and relies on RLS to gate
  // them. Grant those privileges BEFORE pending SQL so the pending revokes stay
  // effective, matching the deployment order.
  await db.exec(`
    grant usage on schema public to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
    grant usage, select on all sequences in schema public to authenticated;
    grant usage on schema auth to authenticated;
    grant execute on function auth.uid() to authenticated;
  `);
}

async function applyPending(db) {
  for (const name of pendingNames) await applyFile(db, `pending ${name}`, `supabase/pending/${name}`);
}

async function createBlankReadmeDatabase() {
  const db = await newDatabase();
  await applyFile(db, 'README baseline schema', 'supabase-schema.sql');
  await applyFile(db, 'README multi-user migration', 'supabase/migrations/20261021120000_multi_user_access_control.sql');
  for (const name of migrationNames) {
    if (name === '20261021120000_multi_user_access_control.sql') continue;
    await applyFile(db, `local migration ${name}`, `supabase/migrations/${name}`);
  }
  await grantBaseTablePrivileges(db);
  await applyPending(db);
  return db;
}

async function createSimulatedOnlineDatabase() {
  const db = await newDatabase();
  await applyFile(db, 'historical schema fixture', 'tests/sql/fixtures/schema-35eec6b.sql');
  for (const name of migrationNames) await applyFile(db, `live migration ${name}`, `supabase/migrations/${name}`);
  // The three versions missing from online registration have visible local
  // definitions. Verify that their local statements can be replayed safely in
  // an isolated database; this is NOT a deployment plan for production.
  for (const name of [
    '20261113090000_order_intake_fields_and_attachments.sql',
    '20261114110000_channel_batch_replace.sql',
    '20261229130000_travel_raw_price_permission.sql',
  ]) {
    await applyFile(db, `replay check ${name}`, `supabase/migrations/${name}`);
  }
  await grantBaseTablePrivileges(db);
  await applyPending(db);
  return db;
}

const USER_IDS = {
  admin: '00000000-0000-4000-8000-000000000001',
  viewer: '00000000-0000-4000-8000-000000000002',
  editor: '00000000-0000-4000-8000-000000000003',
  finance: '00000000-0000-4000-8000-000000000004',
  aiOnly: '00000000-0000-4000-8000-000000000005',
  other: '00000000-0000-4000-8000-000000000006',
  importer: '00000000-0000-4000-8000-000000000007',
  otherImporter: '00000000-0000-4000-8000-000000000008',
};

const FEATURE_GRANTS = {
  viewer: ['orders.view', 'ledger.view'],
  editor: ['orders.view', 'orders.edit'],
  finance: ['orders.view', 'orders.edit', 'ledger.view', 'ledger.record', 'ledger.adjust', 'ai.use'],
  aiOnly: ['ai.use'],
  other: ['orders.view'],
  importer: ['orders.view', 'orders.edit', 'orders.import', 'orders.delete', 'ledger.view', 'ledger.record', 'ledger.adjust'],
  otherImporter: ['orders.view', 'orders.edit', 'orders.import', 'orders.delete', 'ledger.view', 'ledger.record', 'ledger.adjust'],
};

async function seedUsers(db) {
  for (const [key, id] of Object.entries(USER_IDS)) {
    await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `${key}@synthetic.test`]);
  }
  await db.query(
    `update public.profiles
        set role = 'admin', account_status = 'approved', approved_at = now()
      where user_id = $1`,
    [USER_IDS.admin],
  );
  await db.query(
    `update public.profiles
        set account_status = 'approved', approved_at = now()
      where user_id = any($1::uuid[])`,
    [Object.values(USER_IDS).filter(id => id !== USER_IDS.admin)],
  );
  for (const [key, features] of Object.entries(FEATURE_GRANTS)) {
    for (const feature of features) {
      await db.query(
        `insert into public.user_feature_permissions (user_id, feature_key, enabled)
         values ($1, $2, true)
         on conflict (user_id, feature_key) do update set enabled = true`,
        [USER_IDS[key], feature],
      );
    }
  }
}

async function withUser(db, userId, fn) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
  await db.exec('set role authenticated');
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

let syntheticSequence = 0;
function testUuid(sequence) {
  return `c0000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
}

function dbOrder(overrides = {}) {
  syntheticSequence += 1;
  const sequence = syntheticSequence;
  return {
    id: testUuid(sequence),
    order_code: `ORD-TEST-${sequence}`,
    type: 'hotel',
    customer: '合成客户',
    booker: '初始预订人',
    order_date: '2026-12-01',
    service_date: '2026-12-02',
    location: '广州',
    supplier: '测试酒店',
    product: '测试房型',
    rooms: 1,
    nights: 1,
    tickets: 0,
    confirmation: `CONF-TEST-${sequence}`,
    gmv: 100,
    cost: 30,
    received: 100,
    payment_status: 'paid',
    customer_payment_status: 'paid',
    supplier_paid: 0,
    supplier_payment_status: 'unknown',
    payment_platform: '',
    settlement_mode: 'agency_pay',
    guest_payment_to: '',
    commission_platform: '',
    commission_expected: 0,
    commission_received: 0,
    commission_status: 'none',
    direct_cost: 0,
    commission_received_date: null,
    channel: null,
    platform_order_no: '',
    guest_names: '',
    guest_count: 0,
    meal_plan: '',
    check_out_date: null,
    upstream_name: '',
    payment_deadline: null,
    cancel_policy: 'unknown',
    free_cancel_until: null,
    invoice_status: 'unissued',
    invoice_company: '',
    profit_override: null,
    status: 'confirmed',
    issues: [],
    ...overrides,
  };
}

async function saveOrderAs(db, userId, order, expectedVersion, requestId, draftId = null, draftChanges = 0, draftFields = [], financialDates = null) {
  const dates = financialDates ?? {
    customer_receipt: '2026-12-29',
    supplier_payment: '2026-12-29',
    commission_receipt: '2026-12-29',
    direct_cost: '2026-12-29',
  };
  return withUser(db, userId, async () => {
    const { rows } = await db.query(
      `select public.save_order_with_ledger(
         $1::jsonb, $2::bigint, $3::text, $4::uuid, $5::integer, $6::jsonb, $7::jsonb
       ) as result`,
      [JSON.stringify(order), expectedVersion, requestId, draftId, draftChanges, JSON.stringify(draftFields), JSON.stringify(dates)],
    );
    return rows[0].result;
  });
}

async function getOrder(db, id) {
  const { rows } = await db.query('select to_jsonb(o) as row from public.orders o where id = $1', [id]);
  return rows[0]?.row || null;
}

async function countRows(db, table, where = '', params = []) {
  const { rows } = await db.query(`select count(*)::integer as n from public.${table} ${where}`, params);
  return rows[0].n;
}

function batchPayload(id, fileName, fingerprint, rowCount) {
  return { id, file_name: fileName, sheet_name: '酒店销售', file_fingerprint: fingerprint, row_count: rowCount, financial_date: '2026-12-29' };
}

function importOrder(id, sourceRow, overrides = {}) {
  return dbOrder({
    id,
    source_row: sourceRow,
    received: 100,
    gmv: 100,
    payment_status: 'paid',
    customer_payment_status: 'paid',
    ...overrides,
  });
}

async function commitBatchAs(db, userId, batch, orders, requestId = batch.id) {
  return withUser(db, userId, async () => {
    const { rows } = await db.query(
      'select public.commit_import_batch($1::jsonb, $2::jsonb, $3::text) as result',
      [JSON.stringify(batch), JSON.stringify(orders), requestId],
    );
    return rows[0].result;
  });
}

async function previewRevertAs(db, userId, batchId) {
  return withUser(db, userId, async () => {
    const { rows } = await db.query('select public.preview_import_batch_revert($1::uuid) as result', [batchId]);
    return rows[0].result;
  });
}

async function revertBatchAs(db, userId, batchId) {
  return withUser(db, userId, async () => {
    const { rows } = await db.query('select public.revert_import_batch($1::uuid) as result', [batchId]);
    return rows[0].result;
  });
}

console.log('--- 04: README initialization and simulated online upgrade ---');
const blankDb = await createBlankReadmeDatabase();
{
  const objects = await blankDb.query(`
    select
      to_regclass('public.order_save_requests')::text as save_requests,
      to_regclass('public.import_batch_items')::text as import_items,
      exists(select 1 from information_schema.columns where table_schema='public' and table_name='orders' and column_name='version') as has_version,
      exists(select 1 from pg_indexes where schemaname='public' and indexname='import_batches_user_active_fingerprint_idx') as has_active_index,
      exists(select 1 from pg_indexes where schemaname='public' and indexname='import_batches_user_fingerprint_idx') as has_old_index
  `);
  assert.equal(objects.rows[0].save_requests, 'order_save_requests');
  assert.equal(objects.rows[0].import_items, 'import_batch_items');
  assert.equal(objects.rows[0].has_version, true);
  assert.equal(objects.rows[0].has_active_index, true);
  assert.equal(objects.rows[0].has_old_index, false, 'the old global fingerprint index must be replaced by an active-only index');
  assert.equal(await countRows(blankDb, 'orders'), 0);
  assert.equal(await countRows(blankDb, 'ledger_transactions'), 0);
  console.log('README blank initialization + pending SQL: OK');
}
await blankDb.close();

assert.deepEqual(
  migrationNames.filter(name => !name.startsWith('202610') && !name.startsWith('2026121612') && !name.startsWith('2026121613') && !name.startsWith('2026121614')),
  [
    '20261113090000_order_intake_fields_and_attachments.sql',
    '20261114110000_channel_batch_replace.sql',
    '20261229130000_travel_raw_price_permission.sql',
    '20261231100000_travel_channel_management.sql',
    '20261231120000_round8_hotel_intelligence.sql',
    '20270101133000_currency_exchange_rates.sql',
    '20270102100000_travel_context_protection.sql',
    '20270102110000_customer_vip_tier.sql',
    '20270102130000_sabre_identity_persistence.sql',
    '20270102140000_travel_query_diagnostics.sql',
  ],
  'the unregistered local migration versions must remain explicit',
);

const db = await createSimulatedOnlineDatabase();
console.log('Simulated online state + 3 replayed unregistered migrations + pending SQL: OK');
await seedUsers(db);

console.log('--- 05: permissions and direct-write guards ---');
{
  const seededLedger = await db.query(
    `insert into public.ledger_transactions (user_id, order_id, kind, amount, occurred_at, note, source)
     values ($1, 'VIEW-ONLY-ORDER', 'customer_receipt', 10, '2026-12-01', 'seed', 'manual')
     returning id`,
    [USER_IDS.viewer],
  );
  const viewerLedgerId = seededLedger.rows[0].id;
  const viewerRows = await withUser(db, USER_IDS.viewer, async () => (await db.query('select id from public.ledger_transactions')).rows.map(row => row.id));
  assert.deepEqual(viewerRows, [viewerLedgerId], 'ledger.view can read only own ledger rows');

  await assert.rejects(
    () => withUser(db, USER_IDS.viewer, () => db.query(
      `insert into public.ledger_transactions (user_id, order_id, kind, amount, occurred_at, note, source)
       values ($1, 'VIEW-ONLY-ORDER', 'customer_receipt', 5, '2026-12-01', 'direct', 'manual')`,
      [USER_IDS.viewer],
    )),
    /row-level security|permission denied/i,
    'read-only ledger permission must not allow direct inserts',
  );
  const directUpdate = await withUser(db, USER_IDS.viewer, () => db.query(
    `update public.ledger_transactions set amount = amount + 1 where id = $1 returning id`,
    [viewerLedgerId],
  ));
  assert.equal(directUpdate.rows.length, 0, 'direct ledger updates must be denied');
  const directDelete = await withUser(db, USER_IDS.viewer, () => db.query(
    'delete from public.ledger_transactions where id = $1 returning id',
    [viewerLedgerId],
  ));
  assert.equal(directDelete.rows.length, 0, 'direct ledger deletes must be denied');

  const editorOrder = dbOrder({
    id: testUuid(3001),
    order_code: 'ORD-EDITOR-1',
    gmv: 100,
    cost: 30,
    received: 0,
    payment_status: 'unpaid',
    customer_payment_status: 'unpaid',
    booker: '初始预订人',
  });
  const createdForEditor = await saveOrderAs(db, USER_IDS.editor, editorOrder, null, 'editor-create-1');
  assert.equal(createdForEditor.status, 'saved');
  assert.equal(createdForEditor.ledger_inserted, 0, 'a zero-cash order needs only orders.edit');
  const editorDirectMeta = await withUser(db, USER_IDS.editor, () => db.query(
    `update public.orders set booker = '人工改名' where id = $1 returning id, version`,
    [editorOrder.id],
  ));
  assert.equal(editorDirectMeta.rows.length, 1, 'orders.edit may still update non-financial fields');
  assert.equal(editorDirectMeta.rows[0].version, 1, 'the version trigger must bump after an ordinary edit');
  await assert.rejects(
    () => withUser(db, USER_IDS.editor, () => db.query(
      `update public.orders
          set received = 50, payment_status = 'partial', customer_payment_status = 'partial'
        where id = $1`,
      [editorOrder.id],
    )),
    /原子财务 RPC|收付款事实/,
    'direct order edits must not change financial fields without the RPC context',
  );
  await assert.rejects(
    () => saveOrderAs(db, USER_IDS.editor, { ...editorOrder, received: 50, payment_status: 'partial', customer_payment_status: 'partial' }, 1, 'editor-finance-1'),
    /ledger\.record/,
    'orders.edit alone must not register a receipt',
  );
  const editorAfterFailures = await getOrder(db, editorOrder.id);
  assert.equal(Number(editorAfterFailures.received), 0);
  assert.equal(editorAfterFailures.version, 1);

  await assert.rejects(
    () => withUser(db, USER_IDS.aiOnly, () => db.query(
      `insert into public.orders (id, user_id, order_code, type, customer, supplier, confirmation, gmv, cost, received)
       values ('AI-DIRECT-ORDER', $1, 'AI-DIRECT-ORDER', 'hotel', '测试', '测试', 'C', 0, 0, 0)`,
      [USER_IDS.aiOnly],
    )),
    /订单必须通过原子财务 RPC 创建或导入|row-level security|permission denied/i,
    'ai.use alone must not directly create orders after the permission tightening',
  );
  await assert.rejects(
    () => withUser(db, USER_IDS.aiOnly, () => db.query(
      `insert into public.other_income (id, user_id, income_date, name, amount)
       values ('AI-DIRECT-INCOME', $1, '2026-12-01', '测试', 10)`,
      [USER_IDS.aiOnly],
    )),
    /row-level security|permission denied/i,
    'ai.use alone must not directly create other income rows',
  );

  const aiOrderId = testUuid(3002);
  await db.query("select set_config('app.finance_write', 'seed-ai-order', false)");
  await db.query(
    `insert into public.orders
       (id, user_id, order_code, type, customer, booker, location, supplier, product, confirmation,
        gmv, cost, received, payment_status, customer_payment_status, status)
     values ($1, $2, 'ORD-AI-1', 'hotel', '合成客户', '人工改名', '广州', '测试酒店', '测试房型', 'CONF-AI-1',
             100, 30, 0, 'unpaid', 'unpaid', 'confirmed')`,
    [aiOrderId, USER_IDS.aiOnly],
  );
  await db.query("select set_config('app.finance_write', '', false)");
  const aiAction = '30000000-0000-4000-8000-000000000001';
  await db.query(
    `insert into public.assistant_pending_actions
       (id, user_id, action_type, affected_record_ids, preview, status, expires_at)
     values ($1, $2, 'batch_replace', $3::jsonb, $4::jsonb, 'pending', now() + interval '1 day')`,
    [
      aiAction,
      USER_IDS.aiOnly,
      JSON.stringify([aiOrderId]),
      JSON.stringify({ target: 'booker', from_value: '人工改名', to_value: 'AI 改名' }),
    ],
  );
  await assert.rejects(
    () => withUser(db, USER_IDS.aiOnly, () => db.query('select public.confirm_assistant_batch_replace($1::uuid)', [aiAction])),
    /Missing AI or order edit permission/,
    'AI confirmation must re-check orders.edit',
  );
  assert.equal(await countRows(db, 'assistant_pending_actions', "where id = $1 and status = 'pending'", [aiAction]), 1);
  await db.query(
    `insert into public.user_feature_permissions (user_id, feature_key, enabled)
     values ($1, 'orders.edit', true)
     on conflict (user_id, feature_key) do update set enabled = true`,
    [USER_IDS.aiOnly],
  );
  const aiConfirmed = await withUser(db, USER_IDS.aiOnly, async () => (await db.query('select public.confirm_assistant_batch_replace($1::uuid) as result', [aiAction])).rows[0].result);
  assert.equal(aiConfirmed.status, 'confirmed');
  assert.equal(aiConfirmed.updated_count, 1);
  assert.equal((await getOrder(db, aiOrderId)).booker, 'AI 改名');

  const deleteAttempt = await withUser(db, USER_IDS.importer, () => db.query(
    'delete from public.orders where id = $1 returning id',
    [editorOrder.id],
  ));
  assert.equal(deleteAttempt.rows.length, 0, 'client-side order deletion must remain closed');
  assert.ok(await getOrder(db, editorOrder.id), 'the order must survive an attempted direct delete');
  const crossAccountRows = await withUser(db, USER_IDS.other, () => db.query(
    'select id from public.orders where id = $1',
    [editorOrder.id],
  ));
  assert.equal(crossAccountRows.rows.length, 0, 'other accounts must not read the order');
  console.log('Permission matrix, RLS and financial-write triggers: OK');
}

console.log('--- 06: atomic order, ledger and AI draft save ---');
{
  const manualOrder = dbOrder({
    id: testUuid(4001),
    order_code: 'ORD-MANUAL-1',
    gmv: 100,
    cost: 30,
    received: 100,
    payment_status: 'paid',
    customer_payment_status: 'paid',
  });
  const firstSave = await saveOrderAs(db, USER_IDS.finance, manualOrder, null, 'req-manual-1');
  assert.equal(firstSave.status, 'saved');
  assert.equal(firstSave.version, 0);
  assert.equal(firstSave.ledger_inserted, 1);
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [manualOrder.id]), 1);
  const retrySave = await saveOrderAs(db, USER_IDS.finance, manualOrder, null, 'req-manual-1');
  assert.deepEqual(retrySave, firstSave, 'a retried request must return the stored result');
  assert.equal(await countRows(db, 'orders', 'where id = $1', [manualOrder.id]), 1);
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [manualOrder.id]), 1);
  await assert.rejects(
    () => saveOrderAs(db, USER_IDS.finance, { ...manualOrder, received: 120, gmv: 120 }, null, 'req-manual-1'),
    /同一请求编号携带了不同内容/,
    'the same request id with different content must conflict',
  );

  const increased = await saveOrderAs(db, USER_IDS.finance, { ...manualOrder, gmv: 150.5, received: 150.5, supplier_paid: 20, supplier_payment_status: 'partial' }, 0, 'req-manual-2');
  assert.equal(increased.version, 1);
  assert.equal(increased.ledger_inserted, 2);
  const ledgerAfterIncrease = (await db.query(
    'select kind, amount, transaction_key from public.ledger_transactions where order_id = $1 order by transaction_key',
    [manualOrder.id],
  )).rows;
  assert.deepEqual(ledgerAfterIncrease.map(row => [row.kind, Number(row.amount)]), [
    ['customer_receipt', 100],
    ['customer_receipt', 50.5],
    ['supplier_payment', -20],
  ]);
  await assert.rejects(
    () => saveOrderAs(db, USER_IDS.finance, { ...manualOrder, gmv: 150.5, received: 150.5, supplier_paid: 20, supplier_payment_status: 'partial' }, 0, 'req-manual-stale'),
    /已被其他设备修改/,
    'a stale order version must not overwrite a newer edit',
  );
  const unchangedVersion = await getOrder(db, manualOrder.id);
  assert.equal(unchangedVersion.version, 1);
  await assert.rejects(
    () => saveOrderAs(db, USER_IDS.finance, { ...manualOrder, gmv: 100, received: 100, supplier_paid: 20, supplier_payment_status: 'partial' }, 1, 'req-manual-reduce'),
    /不能减少已登记的收付款事实/,
    'the RPC must also reject cash fact reductions',
  );
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [manualOrder.id]), 3);

  const directFinanceLedger = withUser(db, USER_IDS.finance, () => db.query(
    `insert into public.ledger_transactions (user_id, order_id, kind, amount, occurred_at, note, source)
     values ($1, $2, 'customer_receipt', 1, '2026-12-01', 'direct', 'manual')`,
    [USER_IDS.finance, manualOrder.id],
  ));
  await assert.rejects(directFinanceLedger, /row-level security|permission denied/i, 'even ledger.record cannot bypass the RPC');

  const draft1 = '20000000-0000-4000-8000-000000000001';
  await db.query(
    `insert into public.order_intake_drafts (id, user_id, status, normalized_payload)
     values ($1, $2, 'pending', '{}'::jsonb)`,
    [draft1, USER_IDS.finance],
  );
  const draftOrder = dbOrder({ id: testUuid(4002), order_code: 'ORD-DRAFT-1' });
  const draftSave = await saveOrderAs(db, USER_IDS.finance, draftOrder, null, 'req-draft-1', draft1, 2, ['gmv', 'received']);
  assert.equal(draftSave.status, 'saved');
  assert.equal(draftSave.draft_applied, true);
  const draftRow = (await db.query(
    'select status, applied_field_changes, applied_changed_fields from public.order_intake_drafts where id = $1',
    [draft1],
  )).rows[0];
  assert.equal(draftRow.status, 'applied');
  assert.equal(draftRow.applied_field_changes, 2);
  assert.deepEqual(draftRow.applied_changed_fields, ['gmv', 'received']);
  const draftRetry = await saveOrderAs(db, USER_IDS.finance, draftOrder, null, 'req-draft-1', draft1, 2, ['gmv', 'received']);
  assert.deepEqual(draftRetry, draftSave);
  assert.equal(await countRows(db, 'orders', 'where id = $1', [draftOrder.id]), 1);
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [draftOrder.id]), 1);

  const draft2 = '20000000-0000-4000-8000-000000000002';
  await db.query(
    `insert into public.order_intake_drafts (id, user_id, status, normalized_payload)
     values ($1, $2, 'pending', '{}'::jsonb)`,
    [draft2, USER_IDS.finance],
  );
  const missingDraftOrder = dbOrder({ id: testUuid(4003), order_code: 'ORD-DRAFT-FAIL' });
  await assert.rejects(
    () => saveOrderAs(db, USER_IDS.finance, missingDraftOrder, null, 'req-draft-fail', '20000000-0000-4000-8000-000000000099', 1, ['gmv']),
    /AI 草稿不存在/,
  );
  assert.equal(await countRows(db, 'orders', 'where id = $1', [missingDraftOrder.id]), 0, 'a draft failure must roll back the order');
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [missingDraftOrder.id]), 0, 'a draft failure must roll back the ledger');
  assert.equal(await countRows(db, 'order_save_requests', "where request_id = 'req-draft-fail'"), 0);
  assert.equal(await countRows(db, 'order_intake_drafts', "where id = $1 and status = 'pending'", [draft2]), 1);

  const draft3 = '20000000-0000-4000-8000-000000000003';
  await db.query(
    `insert into public.order_intake_drafts (id, user_id, status, normalized_payload)
     values ($1, $2, 'pending', '{}'::jsonb)`,
    [draft3, USER_IDS.finance],
  );
  await db.query(
    `insert into public.ledger_transactions (user_id, order_id, kind, amount, occurred_at, note, source, transaction_key)
     values ($1, 'OTHER-ORDER', 'customer_receipt', 999, '2026-12-01', 'conflict seed', 'manual', 'req-ledger-fail:customer_receipt')`,
    [USER_IDS.finance],
  );
  const ledgerFailOrder = dbOrder({ id: testUuid(4004), order_code: 'ORD-LEDGER-FAIL' });
  await assert.rejects(
    () => saveOrderAs(db, USER_IDS.finance, ledgerFailOrder, null, 'req-ledger-fail', draft3, 1, ['gmv']),
    /同一流水操作标识携带不同内容/,
  );
  assert.equal(await countRows(db, 'orders', 'where id = $1', [ledgerFailOrder.id]), 0, 'a ledger failure must roll back the order');
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [ledgerFailOrder.id]), 0);
  assert.equal(await countRows(db, 'order_save_requests', "where request_id = 'req-ledger-fail'"), 0);
  assert.equal(await countRows(db, 'order_intake_drafts', "where id = $1 and status = 'pending'", [draft3]), 1);

  const commissionOrder = dbOrder({
    id: testUuid(4005),
    order_code: 'ORD-COMMISSION-1',
    settlement_mode: 'guest_pay_commission',
    gmv: 500,
    cost: 0,
    received: 0,
    payment_status: 'not_applicable',
    customer_payment_status: 'not_applicable',
    supplier_payment_status: 'not_required',
    commission_expected: 200,
    commission_received: 80,
    commission_status: 'partial',
    direct_cost: 10,
  });
  const commissionSave = await saveOrderAs(db, USER_IDS.finance, commissionOrder, null, 'req-commission-1');
  assert.equal(commissionSave.ledger_inserted, 2);
  const commissionLedger = (await db.query(
    'select kind, amount from public.ledger_transactions where order_id = $1 order by kind',
    [commissionOrder.id],
  )).rows.map(row => [row.kind, Number(row.amount)]);
  assert.deepEqual(commissionLedger, [['commission_receipt', 80], ['direct_cost', -10]]);
  const commissionUpdate = await saveOrderAs(
    db,
    USER_IDS.finance,
    { ...commissionOrder, commission_received: 120, direct_cost: 20 },
    0,
    'req-commission-2',
  );
  assert.equal(commissionUpdate.ledger_inserted, 2);
  assert.equal(commissionUpdate.version, 1);

  const historicalOrder = dbOrder({
    id: testUuid(4010),
    order_code: 'ORD-HISTORY-1',
    order_date: '2025-01-01',
    service_date: '2025-01-05',
    gmv: 100,
    cost: 80,
    received: 0,
    payment_status: 'unpaid',
    customer_payment_status: 'unpaid',
    supplier_paid: 0,
    supplier_payment_status: 'unpaid',
  });
  const historicalCreate = await saveOrderAs(db, USER_IDS.finance, historicalOrder, null, 'req-date-create', null, 0, [], {});
  assert.equal(historicalCreate.ledger_inserted, 0);
  const historicalPaymentOrder = {
    ...historicalOrder,
    received: 40,
    payment_status: 'partial',
    customer_payment_status: 'partial',
    supplier_paid: 20,
    supplier_payment_status: 'partial',
  };
  const historicalDates = { customer_receipt: '2026-12-29', supplier_payment: '2026-12-31' };
  const historicalPayment = await saveOrderAs(db, USER_IDS.finance, historicalPaymentOrder, 0, 'req-date-payment-1', null, 0, [], historicalDates);
  assert.equal(historicalPayment.ledger_inserted, 2);
  const datedRows = (await db.query(
    `select kind, amount, occurred_at::text as occurred
     from public.ledger_transactions where order_id = $1 order by kind`,
    [historicalOrder.id],
  )).rows;
  assert.deepEqual(
    datedRows.map(row => [row.kind, Number(row.amount), row.occurred]),
    [['customer_receipt', 40, '2026-12-29'], ['supplier_payment', -20, '2026-12-31']],
    'ledger dates must come from the explicit cash dates, not the 2025 order date',
  );
  assert.equal((await getOrder(db, historicalOrder.id)).order_date, '2025-01-01', 'the original order date must stay unchanged');
  const historicalRetry = await saveOrderAs(db, USER_IDS.finance, historicalPaymentOrder, 0, 'req-date-payment-1', null, 0, [], historicalDates);
  assert.deepEqual(historicalRetry, historicalPayment, 'retrying the same request must return the original result and dates');
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [historicalOrder.id]), 2);
  await assert.rejects(
    () => saveOrderAs(
      db,
      USER_IDS.finance,
      historicalPaymentOrder,
      0,
      'req-date-payment-1',
      null,
      0,
      [],
      { customer_receipt: '2027-01-01', supplier_payment: '2026-12-31' },
    ),
    /同一请求编号携带了不同内容/,
    'the same request id with a different cash date must conflict',
  );
  const missingDateOrder = dbOrder({
    id: testUuid(4011),
    order_code: 'ORD-NO-DATE-1',
    order_date: '2025-01-01',
    service_date: '2025-01-02',
    gmv: 100,
    received: 10,
    payment_status: 'partial',
    customer_payment_status: 'partial',
  });
  await assert.rejects(
    () => saveOrderAs(db, USER_IDS.finance, missingDateOrder, null, 'req-date-missing', null, 0, [], {}),
    /缺少资金发生日期：customer_receipt/,
    'a financial movement without an explicit cash date must roll back',
  );
  assert.equal(await countRows(db, 'orders', 'where id = $1', [missingDateOrder.id]), 0);
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [missingDateOrder.id]), 0);

  const historicalCommission = dbOrder({
    id: testUuid(4012),
    order_code: 'ORD-HISTORY-COMM-1',
    order_date: '2024-12-31',
    service_date: '2025-01-01',
    settlement_mode: 'guest_pay_commission',
    gmv: 300,
    cost: 0,
    received: 0,
    payment_status: 'not_applicable',
    customer_payment_status: 'not_applicable',
    supplier_payment_status: 'not_required',
    commission_expected: 100,
    commission_received: 30,
    commission_status: 'partial',
    direct_cost: 5,
  });
  const historicalCommissionSave = await saveOrderAs(
    db,
    USER_IDS.finance,
    historicalCommission,
    null,
    'req-date-comm-1',
    null,
    0,
    [],
    { commission_receipt: '2026-12-30', direct_cost: '2026-12-30' },
  );
  assert.equal(historicalCommissionSave.ledger_inserted, 2);
  const historicalCommissionRows = (await db.query(
    `select kind, occurred_at::text as occurred
     from public.ledger_transactions where order_id = $1 order by kind`,
    [historicalCommission.id],
  )).rows;
  assert.deepEqual(
    historicalCommissionRows.map(row => [row.kind, row.occurred]),
    [['commission_receipt', '2026-12-30'], ['direct_cost', '2026-12-30']],
    'commission and direct cost must use their explicit cash dates',
  );

  const invalidFinancialCases = [
    ['unpaid-received', { gmv: 100, received: 40, payment_status: 'unpaid', customer_payment_status: 'unpaid' }, /未收款订单实收金额必须为 0/],
    ['partial-over', { gmv: 100, received: 120, payment_status: 'partial', customer_payment_status: 'partial' }, /部分收款订单实收金额必须大于 0 且小于应收金额/],
    ['partial-full', { gmv: 100, received: 100, payment_status: 'partial', customer_payment_status: 'partial' }, /部分收款订单实收金额必须大于 0 且小于应收金额/],
    ['paid-under', { gmv: 100, received: 40, payment_status: 'paid', customer_payment_status: 'paid' }, /已收款订单实收金额必须等于应收金额/],
    ['unknown-received', { gmv: 100, received: 40, payment_status: 'unknown', customer_payment_status: 'unknown' }, /不适用或待核对的客户收款状态不能填写实收金额/],
    ['supplier-paid-short', { supplier_paid: 20, supplier_payment_status: 'paid' }, /已付款的供应商已付金额必须等于成本金额/],
    ['supplier-partial-zero', { supplier_paid: 0, supplier_payment_status: 'partial' }, /部分付款的供应商已付金额必须大于 0 且小于成本金额/],
    ['supplier-over', { supplier_paid: 120, supplier_payment_status: 'paid' }, /供应商已付金额不能超过成本金额/],
    ['supplier-unpaid-paid', { supplier_paid: 20, supplier_payment_status: 'unpaid' }, /未付款订单的供应商已付金额必须为 0/],
    ['supplier-not-required', { supplier_payment_status: 'not_required' }, /有供应商成本时不能标记为无需付款/],
    ['negative-received', { received: -1, payment_status: 'partial', customer_payment_status: 'partial' }, /不能为负数/],
    ['bad-customer-status', { payment_status: 'mystery', customer_payment_status: 'mystery' }, /无效的客户收款状态/],
    ['bad-supplier-status', { supplier_payment_status: 'mystery' }, /无效的供应商付款状态/],
    ['bad-mode', { settlement_mode: 'mystery' }, /无效的结算模式/],
    ['bad-commission-status', { commission_status: 'mystery' }, /无效的佣金状态/],
    ['no-funds-cost', { settlement_mode: 'no_funds', cost: 10, received: 0, payment_status: 'not_applicable', customer_payment_status: 'not_applicable', supplier_payment_status: 'not_required' }, /当前结算模式的成本金额必须为 0/],
    ['no-funds-commission', { settlement_mode: 'no_funds', cost: 0, received: 0, payment_status: 'not_applicable', customer_payment_status: 'not_applicable', supplier_payment_status: 'not_required', commission_status: 'none', commission_received: 10 }, /无需资金结算模式不能填写返佣或直接费用/],
    ['commission-cost', { settlement_mode: 'guest_pay_commission', cost: 10, received: 0, payment_status: 'not_applicable', customer_payment_status: 'not_applicable', supplier_payment_status: 'not_required', commission_status: 'none' }, /当前结算模式的成本金额必须为 0/],
    ['legacy-status-mismatch', { gmv: 100, received: 100, payment_status: 'paid', customer_payment_status: 'unpaid' }, /旧付款状态与客户收款状态必须一致/],
    ['supplier-unknown-paid', { supplier_paid: 20, supplier_payment_status: 'unknown' }, /待核对的供应商付款状态不能填写已付金额/],
    ['commission-pending-received', { settlement_mode: 'guest_pay_commission', gmv: 300, cost: 0, received: 0, payment_status: 'not_applicable', customer_payment_status: 'not_applicable', supplier_paid: 0, supplier_payment_status: 'not_required', commission_expected: 100, commission_received: 80, commission_status: 'pending', direct_cost: 0 }, /待返佣状态不能填写已收佣金/],
    ['commission-received-zero', { settlement_mode: 'guest_pay_commission', gmv: 300, cost: 0, received: 0, payment_status: 'not_applicable', customer_payment_status: 'not_applicable', supplier_paid: 0, supplier_payment_status: 'not_required', commission_expected: 100, commission_received: 0, commission_status: 'received', direct_cost: 0 }, /已返佣状态要求预计返佣大于 0 且已收佣金等于预计返佣/],
    ['commission-partial-over', { settlement_mode: 'guest_pay_commission', gmv: 300, cost: 0, received: 0, payment_status: 'not_applicable', customer_payment_status: 'not_applicable', supplier_paid: 0, supplier_payment_status: 'not_required', commission_expected: 100, commission_received: 120, commission_status: 'partial', direct_cost: 0 }, /返佣到账金额不能超过预计返佣/],
    ['commission-none-with-expected', { settlement_mode: 'guest_pay_commission', gmv: 300, cost: 0, received: 0, payment_status: 'not_applicable', customer_payment_status: 'not_applicable', supplier_paid: 0, supplier_payment_status: 'not_required', commission_expected: 100, commission_received: 0, commission_status: 'none', direct_cost: 0 }, /无佣金状态不能填写预计返佣或已收佣金/],
  ];
  for (const [index, [label, patch, pattern]] of invalidFinancialCases.entries()) {
    const invalidOrder = dbOrder({
      id: testUuid(9000 + index),
      order_code: `ORD-FIN-${label}`,
      ...patch,
    });
    const requestId = `req-fin-${label}`;
    await assert.rejects(
      () => saveOrderAs(db, USER_IDS.finance, invalidOrder, null, requestId),
      pattern,
      `${label} must be rejected by the database trigger`,
    );
    assert.equal(await countRows(db, 'orders', 'where id = $1', [invalidOrder.id]), 0, `${label} must not leave an order`);
    assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [invalidOrder.id]), 0, `${label} must not leave ledger rows`);
    assert.equal(await countRows(db, 'order_save_requests', 'where request_id = $1', [requestId]), 0, `${label} must not leave a request log`);
  }

  const invalidDraftId = '20000000-0000-4000-8000-000000000004';
  await db.query(
    `insert into public.order_intake_drafts (id, user_id, status, normalized_payload)
     values ($1, $2, 'pending', '{}'::jsonb)`,
    [invalidDraftId, USER_IDS.finance],
  );
  const draftInvalidOrder = dbOrder({
    id: testUuid(9100),
    order_code: 'ORD-FIN-DRAFT',
    gmv: 100,
    received: 40,
    payment_status: 'unpaid',
    customer_payment_status: 'unpaid',
  });
  await assert.rejects(
    () => saveOrderAs(db, USER_IDS.finance, draftInvalidOrder, null, 'req-fin-draft-fail', invalidDraftId, 2, ['gmv', 'received']),
    /未收款订单实收金额必须为 0/,
  );
  assert.equal(await countRows(db, 'orders', 'where id = $1', [draftInvalidOrder.id]), 0);
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [draftInvalidOrder.id]), 0);
  assert.equal(await countRows(db, 'order_save_requests', "where request_id = 'req-fin-draft-fail'"), 0);
  assert.equal(await countRows(db, 'order_intake_drafts', "where id = $1 and status = 'pending'", [invalidDraftId]), 1);

  const validNoFundsOrder = dbOrder({
    id: testUuid(9101),
    order_code: 'ORD-NOFUNDS-OK',
    settlement_mode: 'no_funds',
    gmv: 100,
    cost: 0,
    received: 0,
    payment_status: 'not_applicable',
    customer_payment_status: 'not_applicable',
    supplier_payment_status: 'not_required',
    commission_status: 'none',
    commission_expected: 0,
    commission_received: 0,
    direct_cost: 0,
  });
  const validNoFunds = await saveOrderAs(db, USER_IDS.finance, validNoFundsOrder, null, 'req-fin-nofunds-ok');
  assert.equal(validNoFunds.status, 'saved');
  assert.equal(validNoFunds.ledger_inserted, 0);

  const validSupplierOrder = dbOrder({
    id: testUuid(9102),
    order_code: 'ORD-SUPPLIER-OK',
    gmv: 100,
    cost: 30,
    received: 100,
    supplier_paid: 30,
    supplier_payment_status: 'paid',
  });
  const validSupplier = await saveOrderAs(db, USER_IDS.finance, validSupplierOrder, null, 'req-fin-supplier-ok');
  assert.equal(validSupplier.status, 'saved');
  assert.equal(validSupplier.ledger_inserted, 2);

  const commissionBase = {
    settlement_mode: 'guest_pay_commission', gmv: 300, cost: 0, received: 0,
    payment_status: 'not_applicable', customer_payment_status: 'not_applicable',
    supplier_paid: 0, supplier_payment_status: 'not_required',
    commission_expected: 100, commission_received: 0, commission_status: 'pending', direct_cost: 0,
  };
  const validCommissionPending = dbOrder({
    id: testUuid(9104), order_code: 'ORD-COMM-PENDING-OK', ...commissionBase,
  });
  assert.equal((await saveOrderAs(db, USER_IDS.finance, validCommissionPending, null, 'req-comm-pending-ok')).status, 'saved');
  const validCommissionZeroPending = dbOrder({
    id: testUuid(9105), order_code: 'ORD-COMM-ZERO-PENDING-OK', ...commissionBase,
    commission_expected: 0, commission_received: 0, commission_status: 'pending',
  });
  assert.equal((await saveOrderAs(db, USER_IDS.finance, validCommissionZeroPending, null, 'req-comm-zero-pending-ok')).status, 'saved');
  const validCommissionPartial = dbOrder({
    id: testUuid(9106), order_code: 'ORD-COMM-PARTIAL-OK', ...commissionBase,
    commission_received: 80, commission_status: 'partial',
  });
  const validCommissionPartialResult = await saveOrderAs(db, USER_IDS.finance, validCommissionPartial, null, 'req-comm-partial-ok');
  assert.equal(validCommissionPartialResult.status, 'saved');
  assert.equal(validCommissionPartialResult.ledger_inserted, 1);
  const validCommissionReceived = dbOrder({
    id: testUuid(9107), order_code: 'ORD-COMM-RECEIVED-OK', ...commissionBase,
    commission_received: 100, commission_status: 'received',
  });
  const validCommissionReceivedResult = await saveOrderAs(db, USER_IDS.finance, validCommissionReceived, null, 'req-comm-received-ok');
  assert.equal(validCommissionReceivedResult.status, 'saved');
  assert.equal(validCommissionReceivedResult.ledger_inserted, 1);
  const validCommissionNone = dbOrder({
    id: testUuid(9108), order_code: 'ORD-COMM-NONE-OK', ...commissionBase,
    commission_expected: 0, commission_received: 0, commission_status: 'none',
  });
  assert.equal((await saveOrderAs(db, USER_IDS.finance, validCommissionNone, null, 'req-comm-none-ok')).status, 'saved');

  const updateTarget = dbOrder({
    id: testUuid(9103),
    order_code: 'ORD-FIN-UPDATE',
    gmv: 100,
    cost: 30,
    received: 100,
    payment_status: 'paid',
    customer_payment_status: 'paid',
  });
  await saveOrderAs(db, USER_IDS.finance, updateTarget, null, 'req-fin-update-create');
  await assert.rejects(
    () => saveOrderAs(
      db,
      USER_IDS.finance,
      { ...updateTarget, payment_status: 'unpaid', customer_payment_status: 'unpaid' },
      0,
      'req-fin-update-invalid',
    ),
    /未收款订单实收金额必须为 0/,
  );
  assert.equal((await getOrder(db, updateTarget.id)).version, 0, 'a rejected financial update must roll back the version change');
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [updateTarget.id]), 1);
  assert.equal(await countRows(db, 'order_save_requests', "where request_id = 'req-fin-update-invalid'"), 0);

  const legacyInvalidId = testUuid(9200);
  await db.exec('alter table public.orders disable trigger orders_guard_financial_writes');
  await db.query(
    `insert into public.orders
       (id, user_id, order_code, type, customer, booker, location, supplier, product, confirmation,
        gmv, cost, received, payment_status, customer_payment_status, status)
     values ($1, $2, 'ORD-LEGACY-INVALID', 'hotel', '合成客户', '旧预订人', '广州', '测试酒店', '测试房型', 'CONF-LEGACY',
             100, 80, 40, 'unpaid', 'unpaid', 'confirmed')`,
    [legacyInvalidId, USER_IDS.finance],
  );
  await db.exec('alter table public.orders enable trigger orders_guard_financial_writes');
  const legacyRow = await getOrder(db, legacyInvalidId);
  const legacyNonFinancial = await saveOrderAs(
    db,
    USER_IDS.finance,
    { ...legacyRow, booker: '新预订人' },
    0,
    'req-legacy-nonfinancial',
  );
  assert.equal(legacyNonFinancial.status, 'saved');
  assert.equal((await getOrder(db, legacyInvalidId)).booker, '新预订人', 'historical invalid orders must remain editable for non-financial fields');
  await assert.rejects(
    () => saveOrderAs(
      db,
      USER_IDS.finance,
      { ...legacyRow, booker: '新预订人', received: 50 },
      1,
      'req-legacy-financial',
    ),
    /未收款订单实收金额必须为 0/,
    'a historical invalid order must not receive a new financial change until corrected',
  );
  assert.equal(await countRows(db, 'orders', 'where id = $1 and received = 40', [legacyInvalidId]), 1);
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [legacyInvalidId]), 0);
  assert.equal(await countRows(db, 'order_save_requests', "where request_id = 'req-legacy-financial'"), 0);

  const legacyCommissionId = testUuid(9250);
  await db.exec('alter table public.orders disable trigger orders_guard_financial_writes');
  await db.query(
    `insert into public.orders
       (id, user_id, order_code, type, customer, booker, location, supplier, product, confirmation,
        gmv, cost, received, payment_status, customer_payment_status, supplier_paid, supplier_payment_status,
        settlement_mode, commission_expected, commission_received, commission_status, direct_cost, status)
     values ($1, $2, 'ORD-LEGACY-COMM-ABNORMAL', 'hotel', '合成客户', '旧预订人', '广州', '测试酒店', '测试房型', 'CONF-LEGACY-COMM',
             300, 0, 0, 'not_applicable', 'not_applicable', 0, 'not_required',
             'guest_pay_commission', 100, 80, 'pending', 0, 'confirmed')`,
    [legacyCommissionId, USER_IDS.finance],
  );
  await db.exec('alter table public.orders enable trigger orders_guard_financial_writes');
  const legacyCommission = await getOrder(db, legacyCommissionId);
  assert.equal((await saveOrderAs(
    db,
    USER_IDS.finance,
    { ...legacyCommission, booker: '新预订人' },
    0,
    'req-legacy-comm-nonfinancial',
  )).status, 'saved', 'historical abnormal commission rows must remain editable for non-financial fields');
  await assert.rejects(
    () => saveOrderAs(
      db,
      USER_IDS.finance,
      { ...legacyCommission, booker: '新预订人', commission_received: 90 },
      1,
      'req-legacy-comm-financial',
    ),
    /待返佣状态不能填写已收佣金/,
    'historical abnormal commission rows must not accept a new financial change until corrected',
  );
  assert.equal(await countRows(db, 'orders', 'where id = $1 and commission_received = 80', [legacyCommissionId]), 1);
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [legacyCommissionId]), 0);
  assert.equal(await countRows(db, 'order_save_requests', "where request_id = 'req-legacy-comm-financial'"), 0);

  const badImportBatch = batchPayload('91919191-9191-4919-8919-919191919191', 'supplier-bad.xlsx', 'sha256:file-supplier-bad', 1);
  await assert.rejects(
    () => commitBatchAs(db, USER_IDS.importer, badImportBatch, [
      importOrder(testUuid(9300), 1, { cost: 80, supplier_paid: 120, supplier_payment_status: 'paid' }),
    ]),
    /供应商已付金额不能超过成本金额/,
    'imports must use the same financial consistency trigger',
  );
  assert.equal(await countRows(db, 'import_batches', 'where id = $1', [badImportBatch.id]), 0);
  assert.equal(await countRows(db, 'orders', 'where import_batch_id = $1', [badImportBatch.id]), 0);
  console.log('Atomic manual, commission, draft, retry and rollback scenarios: OK');
}

console.log('--- 07: transactional import, preview/revert and re-import ---');
{
  const batchA = batchPayload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'A.xlsx', 'sha256:file-a', 2);
  const ordersA = [importOrder(testUuid(5001), 1, { order_date: '2025-01-01' }), importOrder(testUuid(5002), 2)];
  const resultA = await commitBatchAs(db, USER_IDS.importer, batchA, ordersA);
  assert.equal(resultA.status, 'committed');
  assert.equal(resultA.order_count, 2);
  assert.equal(resultA.ledger_count, 2);
  assert.equal(await countRows(db, 'orders', 'where import_batch_id = $1', [batchA.id]), 2);
  assert.equal(await countRows(db, 'ledger_transactions', "where source = 'import' and transaction_key like $1", [`import:${batchA.id}:%`]), 2);
  assert.equal(await countRows(db, 'import_batch_items', 'where batch_id = $1', [batchA.id]), 2);
  const importedBatchDate = (await db.query(
    'select financial_date::text as d from public.import_batches where id = $1',
    [batchA.id],
  )).rows[0].d;
  const importedCashDate = (await db.query(
    `select occurred_at::text as occurred from public.ledger_transactions
     where order_id = $1 and kind = 'customer_receipt'`,
    [ordersA[0].id],
  )).rows[0].occurred;
  assert.equal(importedCashDate, importedBatchDate, 'imported receipts must use the explicit batch financial date');
  assert.equal(importedCashDate, '2026-12-29');
  assert.notEqual(importedCashDate, '2025-01-01');
  const snapshotA = await db.query(
    `select id, gmv, received, supplier, confirmation from public.orders where import_batch_id = $1 order by id`,
    [batchA.id],
  );

  const batchB = batchPayload('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'B.xlsx', 'sha256:file-b', 2);
  const ordersB = [importOrder(testUuid(5101), 1), importOrder(testUuid(5102), 2)];
  const resultB = await commitBatchAs(db, USER_IDS.importer, batchB, ordersB);
  assert.equal(resultB.status, 'committed');
  const snapshotAB = await db.query(
    `select id, gmv, received, supplier, confirmation from public.orders where import_batch_id = $1 order by id`,
    [batchA.id],
  );
  assert.deepEqual(snapshotAB.rows, snapshotA.rows, 'importing B must not change A orders');
  const retryB = await commitBatchAs(db, USER_IDS.importer, batchB, ordersB);
  assert.equal(retryB.status, 'already_committed');
  assert.equal(await countRows(db, 'orders', 'where import_batch_id = $1', [batchB.id]), 2);
  await assert.rejects(
    () => commitBatchAs(db, USER_IDS.importer, batchB, [{ ...ordersB[0] }, { ...ordersB[1], received: 90, gmv: 90 }]),
    /同一批次 ID 携带了不同内容/,
  );
  await assert.rejects(
    () => commitBatchAs(db, USER_IDS.importer, batchPayload('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'B-copy.xlsx', 'sha256:file-b', 1), [importOrder(testUuid(5201), 1)]),
    /已有进行中的导入批次/,
    'one active batch per account and file fingerprint',
  );

  const batchOther = batchPayload('ffffffff-ffff-4fff-8fff-ffffffffffff', 'A-other.xlsx', 'sha256:file-a', 2);
  const ordersOther = [importOrder(testUuid(5301), 1), importOrder(testUuid(5302), 2)];
  const resultOther = await commitBatchAs(db, USER_IDS.otherImporter, batchOther, ordersOther);
  assert.equal(resultOther.status, 'committed', 'another account may import the same file independently');
  assert.equal(await countRows(db, 'orders', 'where import_batch_id = $1', [batchA.id]), 2);

  const batchC = batchPayload('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'C.xlsx', 'sha256:file-c', 50);
  const ordersC = Array.from({ length: 50 }, (_, index) => importOrder(testUuid(6000 + index), index + 1));
  ordersC[49] = { ...ordersC[49], received: 50, gmv: 100, payment_status: 'paid', customer_payment_status: 'paid' };
  await assert.rejects(
    () => commitBatchAs(db, USER_IDS.importer, batchC, ordersC),
    /已收款状态与实收金额不一致/,
    'the 50th row payment inconsistency must abort the batch',
  );
  assert.equal(await countRows(db, 'import_batches', 'where id = $1', [batchC.id]), 0, 'no half-created batch may remain');
  assert.equal(await countRows(db, 'orders', 'where import_batch_id = $1', [batchC.id]), 0);
  assert.equal(await countRows(db, 'ledger_transactions', "where source = 'import' and transaction_key like $1", [`import:${batchC.id}:%`]), 0);
  assert.equal(await countRows(db, 'import_batch_items', 'where batch_id = $1', [batchC.id]), 0);
  ordersC[49] = { ...ordersC[49], received: 100, gmv: 100 };
  const resultC = await commitBatchAs(db, USER_IDS.importer, batchC, ordersC);
  assert.equal(resultC.status, 'committed');
  assert.equal(resultC.order_count, 50);
  assert.equal(resultC.ledger_count, 50);

  const previewB = await previewRevertAs(db, USER_IDS.importer, batchB.id);
  assert.equal(previewB.status, 'ok');
  assert.equal(previewB.order_count, 2);
  assert.equal(previewB.ledger_count, 2);
  assert.equal(Number(previewB.total_received), 200);
  const crossAccountPreview = await previewRevertAs(db, USER_IDS.otherImporter, batchA.id);
  assert.equal(crossAccountPreview.status, 'not_found', 'revert preview must scope by the current account');

  const revertB = await revertBatchAs(db, USER_IDS.importer, batchB.id);
  assert.equal(revertB.status, 'reverted');
  assert.equal(revertB.orders_deleted, 2);
  assert.equal(revertB.ledger_deleted, 2);
  assert.equal(await countRows(db, 'orders', 'where import_batch_id = $1', [batchB.id]), 0);
  assert.equal(await countRows(db, 'ledger_transactions', "where source = 'import' and transaction_key like $1", [`import:${batchB.id}:%`]), 0);
  assert.equal(await countRows(db, 'import_batches', "where id = $1 and status = 'reverted'", [batchB.id]), 1);
  assert.equal(await countRows(db, 'import_batch_items', 'where batch_id = $1', [batchB.id]), 2, 'audit snapshots must be retained');
  assert.equal(await countRows(db, 'orders', 'where import_batch_id = $1', [batchA.id]), 2, 'reverting B must not affect A');

  const batchD = batchPayload('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'B-reimport.xlsx', 'sha256:file-b', 2);
  const ordersD = [importOrder(testUuid(7001), 1), importOrder(testUuid(7002), 2)];
  const resultD = await commitBatchAs(db, USER_IDS.importer, batchD, ordersD);
  assert.equal(resultD.status, 'committed', 'after revert the same file may start a new round with a new batch id');
  assert.equal(await countRows(db, 'orders', 'where import_batch_id = $1', [batchD.id]), 2);
  assert.equal(await countRows(db, 'import_batch_items', 'where batch_id = $1', [batchB.id]), 2, 'old round audit history remains');

  const beforeManual = await getOrder(db, ordersD[0].id);
  const manualUpdate = await saveOrderAs(
    db,
    USER_IDS.importer,
    { ...beforeManual, gmv: 120, received: 120 },
    beforeManual.version,
    'req-import-manual-1',
  );
  assert.equal(manualUpdate.status, 'saved');
  const blockedPreview = await previewRevertAs(db, USER_IDS.importer, batchD.id);
  assert.equal(blockedPreview.status, 'blocked');
  assert.ok(blockedPreview.blockers.some(item => item.order_id === ordersD[0].id && item.reasons.includes('order_changed_after_import')));
  assert.ok(blockedPreview.blockers.some(item => item.order_id === ordersD[0].id && item.reasons.includes('ledger_changed_after_import')));
  const blockedRevert = await revertBatchAs(db, USER_IDS.importer, batchD.id);
  assert.equal(blockedRevert.status, 'blocked');
  assert.ok(await getOrder(db, ordersD[0].id), 'a blocked revert must keep the manually changed order');
  assert.equal(await countRows(db, 'ledger_transactions', 'where order_id = $1', [ordersD[0].id]), 2, 'manual ledger rows must survive a blocked revert');

  const beforeLargeOrders = await countRows(db, 'orders');
  const beforeLargeLedger = await countRows(db, 'ledger_transactions');
  const batchLarge = batchPayload('44444444-4444-4444-8444-444444444444', 'large-1000.xlsx', 'sha256:file-large', 1000);
  const largeOrders = Array.from({ length: 1000 }, (_, index) => importOrder(testUuid(8000 + index), index + 1, {
    received: 50,
    gmv: 50,
    payment_status: 'paid',
    customer_payment_status: 'paid',
  }));
  const startedAt = performance.now();
  const largeResult = await commitBatchAs(db, USER_IDS.importer, batchLarge, largeOrders);
  const elapsedMs = Math.round(performance.now() - startedAt);
  assert.equal(largeResult.status, 'committed');
  assert.equal(largeResult.order_count, 1000);
  assert.equal(largeResult.ledger_count, 1000);
  assert.equal(await countRows(db, 'orders'), beforeLargeOrders + 1000);
  assert.equal(await countRows(db, 'ledger_transactions'), beforeLargeLedger + 1000);
  console.log(`Transactional import/revert/re-import scenarios: OK; 1000-row batch used 1 RPC call and ${elapsedMs} ms in PGlite`);
}

await db.close();
console.log('Round 2 isolated SQL behavior tests passed');
