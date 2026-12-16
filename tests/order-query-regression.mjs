import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  callBusinessSummary,
  callIncomeQuery,
  callOrderQuery,
  normalizeQueryDate,
} from '../supabase/functions/ai-accounting/order-query.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const functionSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');
const queryModuleSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/order-query.ts'), 'utf8');
const migrationSource = await readFile(resolve(root, 'supabase/migrations/20261216130000_ai_order_query_rpc.sql'), 'utf8');

function fakeClient(result = { data: null, error: null }) {
  const calls = [];
  return {
    calls,
    client: {
      rpc: async (name, parameters) => {
        calls.push({ name, parameters });
        return result;
      },
    },
  };
}

assert.equal(normalizeQueryDate('2026-11-01', 'start'), '2026-11-01');
assert.equal(normalizeQueryDate('2026-11-01T00:00:00.000Z', 'start'), '2026-11-01', 'model-provided ISO datetime must be reduced to a stable date');
assert.equal(normalizeQueryDate('', 'start'), '');
assert.throws(() => normalizeQueryDate('2026/11/01', 'start'), /YYYY-MM-DD/);
assert.throws(() => normalizeQueryDate('2026-02-30', 'start'), /有效日期/);

{
  const { client, calls } = fakeClient({
    data: { matched_count: 2, customer_outstanding_total: 120.5, truncated: false, rows: [{ id: 'o1' }] },
    error: null,
  });
  const result = await callOrderQuery(client, 'unpaid_orders', {
    date_field: 'service_date', start: '2026-11-01', end: '2026-11-30', type: 'hotel',
    location: '厦门', supplier: 'W 酒店', booker: '张三', search_text: 'S-1',
    include_no_invoice: true, limit: 50,
  }, 100);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'ai_order_query');
  assert.equal(calls[0].parameters.p_mode, 'unpaid_orders');
  assert.deepEqual(calls[0].parameters.p_args, {
    date_field: 'service_date', start: '2026-11-01', end: '2026-11-30', type: 'hotel',
    location: '厦门', supplier: 'W 酒店', booker: '张三', search_text: 'S-1',
    include_failed: false, include_no_invoice: true, limit: 100,
  });
  assert.equal(result.matched_count, 2);
  assert.equal(result.rows[0].id, 'o1');
  assert.equal(result.customer_outstanding_total, 120.5);
}

{
  const { client, calls } = fakeClient({ data: { rows: [] }, error: null });
  const result = await callOrderQuery(client, 'detail', { search_text: 'C-001' });
  assert.equal(calls[0].parameters.p_mode, 'detail');
  assert.equal(calls[0].parameters.p_args.search_text, 'C-001');
  assert.equal(calls[0].parameters.p_args.type, 'all', 'detail must not apply an unintended type filter');
  assert.equal(calls[0].parameters.p_args.limit, 20, 'detail must use the safe default page size');
  assert.deepEqual(result.rows, []);
  assert.equal(result.matched_count, undefined, 'missing scalar fields must stay absent rather than become fake counts');
}

await assert.rejects(
  () => callOrderQuery(fakeClient().client, 'unpaid_orders', { start: 'bad-date' }),
  /YYYY-MM-DD/,
  'invalid dates must fail before calling the RPC',
);

{
  const { client, calls } = fakeClient({
    data: { summary: { orders: 3, gmv: 100 }, ranking: [{ name: '厦门', profit: 10 }], topOrders: [{ code: 'O-1' }] },
    error: null,
  });
  const result = await callBusinessSummary(client, {
    date_field: 'order_date', start: '2026-11-01', end: '2026-11-30', type: 'flight',
    location: '厦门', supplier: '厦航', booker: '张三', group_by: 'payment_platform', include_failed: true,
  });
  assert.equal(calls[0].name, 'ai_business_summary');
  assert.deepEqual(calls[0].parameters.p_args, {
    date_field: 'order_date', start: '2026-11-01', end: '2026-11-30', type: 'flight',
    location: '厦门', supplier: '厦航', booker: '张三', group_by: 'payment_platform', include_failed: true,
  });
  assert.equal(result.summary.orders, 3);
  assert.equal(result.ranking[0].name, '厦门');
  assert.equal(result.topOrders[0].code, 'O-1');

  const fallback = await callBusinessSummary(fakeClient().client, { type: 'unknown', group_by: 'unknown' });
  assert.equal(fallback.summary.orders, undefined);
  const fallbackCall = fakeClient({ data: {}, error: null });
  await callBusinessSummary(fallbackCall.client, { type: 'unknown', group_by: 'unknown' });
  assert.equal(fallbackCall.calls[0].parameters.p_args.type, 'all');
  assert.equal(fallbackCall.calls[0].parameters.p_args.group_by, 'none');
}

{
  const { client, calls } = fakeClient({
    data: { matched_count: 1, income_total: 50, expense_total: 20, net_total: 30, rows: [{ id: 'i1' }] },
    error: null,
  });
  const result = await callIncomeQuery(client, {
    start: '2026-11-01', end: '2026-11-30', search_text: '发票', kind: 'expense',
    related_ids: ['order-1', 'order-2'], limit: 10,
  }, 500);
  assert.equal(calls[0].name, 'ai_income_query');
  assert.deepEqual(calls[0].parameters.p_args, {
    start: '2026-11-01', end: '2026-11-30', search_text: '发票', kind: 'expense',
    related_ids: ['order-1', 'order-2'], limit: 500,
  });
  assert.equal(result.net_total, 30);
  assert.equal(result.rows[0].id, 'i1');
}

await assert.rejects(
  () => callIncomeQuery(fakeClient({ data: null, error: new Error('rpc failed') }).client, { start: '', end: '' }),
  /rpc failed/,
  'RPC failures must propagate to the tool error handler',
);

assert.match(functionSource, /from '\.\/order-query\.ts'/, 'the AI function must use the order-query module');
assert.match(functionSource, /callOrderQuery\(client, 'detail'/, 'order detail must use the detail RPC mode');
assert.match(functionSource, /callOrderQuery\(client, 'unpaid_orders'/, 'unpaid queries must use the unpaid RPC mode');
assert.match(functionSource, /callOrderQuery\(client, 'supplier_payables'/, 'payable queries must use the payable RPC mode');
assert.match(functionSource, /callOrderQuery\(client, 'commission_outstanding'/, 'commission queries must use the commission RPC mode');
assert.match(functionSource, /callOrderQuery\(client, 'invoice_issues'/, 'invoice queries must use the invoice RPC mode');
assert.match(functionSource, /callOrderQuery\(client, 'duplicates'/, 'duplicate searches must use the RPC');
assert.match(functionSource, /callIncomeQuery\(client, args, queryLimit\(args\)\)/, 'other income queries must use the income RPC');
assert.match(functionSource, /callBusinessSummary\(client, args\)/, 'business summaries must use the summary RPC');
assert.doesNotMatch(functionSource, /loadOrderQueryRows|matchesOrderQuery/, 'the old whole-table query helpers must be removed');

assert.match(queryModuleSource, /client\.rpc\('ai_order_query'/, 'the helper must call the order RPC');
assert.match(queryModuleSource, /client\.rpc\('ai_business_summary'/, 'the helper must call the summary RPC');
assert.match(queryModuleSource, /client\.rpc\('ai_income_query'/, 'the helper must call the income RPC');

assert.match(migrationSource, /create or replace view public\.ai_orders/, 'the migration must create the enriched view');
assert.match(migrationSource, /with \(security_invoker = true\) as/, 'the view must execute as the caller so RLS applies');
assert.match(migrationSource, /create or replace function public\.ai_order_query/, 'the migration must create the order RPC');
assert.match(migrationSource, /create or replace function public\.ai_business_summary/, 'the migration must create the summary RPC');
assert.match(migrationSource, /create or replace function public\.ai_income_query/, 'the migration must create the income RPC');
assert.doesNotMatch(migrationSource, /security definer/i, 'query objects must not bypass RLS');
assert.match(migrationSource, /revoke all on public\.ai_orders from public, anon;/, 'the view must not be granted to anonymous callers');
assert.match(migrationSource, /grant select on public\.ai_orders to authenticated;/, 'authenticated users must be able to query the view');
assert.match(migrationSource, /grant execute on function public\.ai_order_query\(text, jsonb\) to authenticated;/, 'order RPC must be executable by authenticated users');
assert.match(migrationSource, /grant execute on function public\.ai_business_summary\(jsonb\) to authenticated;/, 'summary RPC must be executable by authenticated users');
assert.match(migrationSource, /grant execute on function public\.ai_income_query\(jsonb\) to authenticated;/, 'income RPC must be executable by authenticated users');
assert.match(migrationSource, /orders_user_type_order_date_idx/, 'the migration must add the type/date index');
assert.match(migrationSource, /orders_user_type_service_date_idx/, 'the migration must add the type/service-date index');
assert.match(migrationSource, /orders_user_settlement_mode_idx/, 'the migration must add the settlement-mode index');
assert.match(migrationSource, /orders_user_invoice_status_idx/, 'the migration must add the invoice-status index');

console.log('Order query regression contract tests passed');
