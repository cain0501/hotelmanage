import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyBusinessContext } from '../supabase/functions/ai-accounting/business-context.ts';
import { rejectedBusinessContextBlocksToolCall } from '../supabase/functions/ai-accounting/business-context-guard.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const indexSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');
assert.match(indexSource, /verifyBusinessContext\(\{/, 'the server must verify business context instead of trusting the prompt hint');
assert.match(indexSource, /verified_business_context: modelBusinessContext/, 'the model must receive only the server-verified context object');
assert.match(indexSource, /const \{ guard: rejectedContextGuard, \.\.\.modelBusinessContext \} = verifiedBusinessContext;/, 'the server must keep rejected-object guard metadata out of model input');
assert.match(indexSource, /rejectedBusinessContextBlocksToolCall\(\{/, 'rejected selected-order calls must be blocked at dispatch, not only by prompt text');
assert.match(indexSource, /required_feature: feature/, 'business context permission checks must use the existing feature RPC');
assert.doesNotMatch(indexSource, /business_context: body\?\.business_context \|\| null/, 'raw browser context must not be passed as model fact');
assert.match(indexSource, /服务端无法确认用户当前的业务上下文/, 'rejected context must instruct the model not to reuse stale objects');

const userOrders = [{
  id: 'order-1', user_id: 'user-a', order_code: 'ORD-1', version: 4, type: 'hotel', status: 'confirmed',
  order_date: '2027-01-01', service_date: '2027-01-04', updated_at: '2027-01-01T00:00:00Z',
}, {
  id: 'order-b', user_id: 'user-b', order_code: 'ORD-B', version: 1, type: 'hotel', status: 'confirmed',
  order_date: '2027-01-01', service_date: '2027-01-04', updated_at: '2027-01-01T00:00:00Z',
}];
function makeClient(orders = userOrders) {
  const lookups = [];
  return {
    lookups,
    from: table => {
      const query = { table, filters: [], selectText: '' };
      const chain = {
        select(text) { query.selectText = text; return chain; }, eq(column, value) { query.filters.push([column, value]); return chain; },
        maybeSingle() {
          lookups.push({ table, filters: query.filters, select: query.selectText });
          if (table !== 'orders') return Promise.resolve({ data: null, error: null });
          const row = orders.find(item => query.filters.every(([column, value]) => String(item[column]) === String(value)));
          return Promise.resolve({ data: row || null, error: null });
        },
      };
      return chain;
    },
  };
}
const allowAll = async () => true;
const denyAll = async () => false;

{
  const client = makeClient();
  const result = await verifyBusinessContext({
    client, userId: 'user-a', hasFeature: allowAll,
    raw: { view: 'orders', filters: { search: 'ORD', type: 'hotel', status: 'unpaid', evil: { nested: true } }, selected_order: { id: 'order-1', order_code: 'ORD-1', version: 4, amount: 999999 } },
  });
  assert.equal(result.accepted, true);
  assert.equal(result.context.selected_order.id, 'order-1');
  assert.equal(result.context.selected_order.version, 4);
  assert.equal(result.context.selected_order.order_code, 'ORD-1');
  assert.deepEqual(result.context.filters, { search: 'ORD', type: 'hotel', status: 'unpaid' }, 'only primitive allowlisted filters may pass');
  assert.deepEqual(client.lookups[0].filters, [['id', 'order-1'], ['user_id', 'user-a']], 'the selected order must be looked up by id and the authenticated user id');
}
{
  const client = makeClient();
  const stale = await verifyBusinessContext({ client, userId: 'user-a', hasFeature: allowAll, raw: { view: 'orders', selected_order: { id: 'order-1', order_code: 'ORD-1', version: 3 } } });
  assert.equal(stale.accepted, false);
  assert.equal(stale.reason, 'selected_order_version_mismatch');
  assert.equal(stale.context, null);
  assert.deepEqual(stale.guard, { kind: 'selected_order', id: 'order-1', order_code: 'ORD-1', reason: 'selected_order_version_mismatch', order_access_allowed: true });
  const foreign = await verifyBusinessContext({ client, userId: 'user-a', hasFeature: allowAll, raw: { view: 'orders', selected_order: { id: 'order-b', order_code: 'ORD-B', version: 1 } } });
  assert.equal(foreign.accepted, false);
  assert.equal(foreign.reason, 'selected_order_not_found_or_forbidden');
  assert.equal(foreign.context, null);
  assert.equal(foreign.guard?.id, 'order-b');
  assert.equal(foreign.guard?.order_access_allowed, true);
}
{
  const client = makeClient();
  const denied = await verifyBusinessContext({ client, userId: 'user-a', hasFeature: denyAll, raw: { view: 'orders', selected_order: { id: 'order-1', version: 4 } } });
  assert.equal(denied.accepted, false);
  assert.equal(denied.reason, 'permission_denied');
  assert.equal(denied.context, null);
  assert.equal(denied.guard?.order_access_allowed, false, 'permission-denied selected orders must record that order access is not allowed');
  assert.equal(client.lookups.length, 0, 'a denied request must not look up order data');
  const ledger = await verifyBusinessContext({ client, userId: 'user-a', hasFeature: async feature => feature !== 'ledger.view', raw: { view: 'ledger', filters: { keyword: 'room' } } });
  assert.equal(ledger.accepted, false);
  assert.equal(ledger.reason, 'permission_denied');
  const canceled = await verifyBusinessContext({ client, userId: 'user-a', hasFeature: allowAll, raw: null });
  assert.deepEqual(canceled, { provided: false, accepted: false, reason: 'not_provided', context: null });
  const dashboard = await verifyBusinessContext({ client, userId: 'user-a', hasFeature: async feature => feature === 'dashboard.view', raw: { view: 'dashboard', period: { start: '2027-01-01', end: '2027-01-31', month: '2027-01' }, date_field: 'orderDate' } });
  assert.equal(dashboard.accepted, true);
  assert.equal(dashboard.context.period.month, '2027-01');
  assert.equal(dashboard.context.date_field, 'orderDate');
  assert.equal(dashboard.guard, undefined, 'an accepted or page-only context must not carry a rejected-object guard');
}
{
  // Six business scenarios resolved by the server-side verifier. The model still
  // decides tool calls at runtime; these cases prove each visible context is
  // permission- and ownership-checked before it can reach that model.
  const scenarios = [
    ['order detail profit', { view: 'orders', selected_order: { id: 'order-1', order_code: 'ORD-1', version: 4 } }],
    ['filtered duplicate check', { view: 'orders', filters: { search: '示例', type: 'hotel', status: 'confirmed' } }],
    ['dashboard month comparison', { view: 'dashboard', period: { start: '2027-01-01', end: '2027-01-31', month: '2027-01' }, date_field: 'orderDate' }],
    ['hotel library rate lookup', { view: 'hotels', filters: { search: '示例酒店' } }],
    ['ledger receipt check', { view: 'ledger', filters: { keyword: '合成客户', link: 'order', start: '2027-01-01', end: '2027-01-31' } }],
    ['calendar tomorrow', { view: 'calendar', selected_date: '2027-01-02' }],
  ];
  for (const [label, raw] of scenarios) {
    const result = await verifyBusinessContext({ client: makeClient(), userId: 'user-a', hasFeature: allowAll, raw });
    assert.equal(result.accepted, true, `${label} must be accepted only after server verification`);
    assert.equal(result.context.view, raw.view);
    if (raw.filters) assert.deepEqual(result.context.filters, raw.filters, `${label} filters must survive sanitization`);
    if (raw.period) assert.equal(result.context.period.start, '2027-01-01');
    if (raw.selected_date) assert.equal(result.context.selected_date, '2027-01-02');
    if (raw.selected_order) assert.equal(result.context.selected_order.version, 4);
  }
}

{
  const guard = { kind: 'selected_order', id: 'order-1', order_code: 'ORD-1', reason: 'selected_order_version_mismatch', order_access_allowed: true };
  const blocked = (toolName, args, userText, override = {}) => rejectedBusinessContextBlocksToolCall({ guard: { ...guard, ...override }, toolName, args, userText });
  assert.equal(blocked('get_order_detail', { search_text: 'ORD-1' }, '这笔订单的利润是多少？'), true, 'a deictic request must not query the stale selected order');
  assert.equal(blocked('get_order_detail', { search_text: 'ORD-1' }, '帮我查一下 ORD-1'), true, 'the rejected order code in tool arguments must be blocked even without a deictic phrase');
  assert.equal(blocked('draft_data_change', { search_text: 'ORD-1', target: 'status', to_value: 'cancelled' }, '改一下这笔'), true, 'a write preview tied to the rejected order must be blocked');
  assert.equal(blocked('draft_accounting', { order: { supplier: '旧单' } }, '把这笔重新新增'), true, 'a new draft that still depends on the rejected selected order must be blocked');
  assert.equal(blocked('get_order_detail', { search_text: 'ORD-2' }, '不要用这笔，改查订单 ORD-2 的利润'), false, 'an explicitly named different order remains queryable');
  assert.equal(blocked('get_order_detail', { search_text: 'ORD-2' }, '查订单 ORD-2 的利润'), false, 'an unrelated explicit order is not tied to the rejected selection');
  assert.equal(blocked('get_order_detail', { search_text: 'ORD-10' }, '查订单 ORD-10 的利润'), false, 'a similarly prefixed different order code is not mistaken for the rejected order');
  assert.equal(blocked('summarize_business', { start: '2027-01-01', end: '2027-01-31' }, '查一下本月利润'), false, 'an unrelated aggregate query must not be blocked by an invalid page hint');
  assert.equal(blocked('get_order_detail', { search_text: 'ORD-2' }, '查订单 ORD-2 的利润', { order_access_allowed: false }), true, 'without orders.view even a named other order cannot be queried');
  assert.equal(blocked('draft_accounting', { order: { supplier: '新单' } }, '新增订单，GMV 见下方', { order_access_allowed: false }), false, 'an explicit new-order draft is not a read of the rejected order');
  assert.equal(blocked('search_travel_hotels', { destination: '杭州' }, '这笔订单的利润是多少？'), false, 'a travel tool is outside the order-object guard');
  assert.equal(rejectedBusinessContextBlocksToolCall({ guard: null, toolName: 'get_order_detail', args: { search_text: 'ORD-1' }, userText: '这笔' }), false, 'without a rejected selected object no object guard applies');
}
console.log('Round 6 server business context ownership, version, permission and cancellation regression tests passed');
