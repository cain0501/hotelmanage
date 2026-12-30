import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

/**
 * This regression runs the real supabase/functions/ai-accounting handler in
 * Node. Only three boundaries are replaced:
 *   - supabase-js creates an in-memory authenticated client
 *   - the model HTTP response is a deterministic, controlled stand-in
 *   - RollingGo MCP returns a fixed room-rate fixture over HTTP
 *
 * Routing, permission checks, context verification, tool dispatch, arguments,
 * query result formatting, travel price transformations and the tool loop are
 * all the production modules imported from the Edge Function.
 */
const stubUrl = new URL('./support/supabase-client-stub.mjs', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'https://esm.sh/@supabase/supabase-js@2') return { url: stubUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const env = {
  SUPABASE_URL: 'http://supabase.round6.test',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: '',
  AI_API_KEY: 'test-model-key',
  AI_MODEL: 'controlled-model',
  AI_ALLOWED_HOSTS: 'api.openai.com',
  TRAVEL_PROVIDER: 'rollinggo',
  ROLLINGGO_API_KEY: 'test-travel-key',
  ROLLINGGO_MCP_URL: 'https://mcp.round6.test/mcp',
  TRAVEL_SEARCH_ENABLED: 'true',
};
let handler = null;
globalThis.Deno = {
  env: { get: key => env[key] },
  serve: fn => { handler = fn; return { shutdown() {} }; },
};
await import('../supabase/functions/ai-accounting/index.ts');
assert.equal(typeof handler, 'function', 'the AI Edge Function handler must be captured without binding a port');

const orders = [
  {
    id: 'order-1', user_id: 'user-a', order_code: 'ORD-1', version: 4, type: 'hotel', status: 'confirmed', customer: '合成客户', supplier: '示例酒店',
    product: '双卧套房', confirmation: 'CNF-DUP', order_date: '2027-01-01', service_date: '2027-01-02', rooms: 1, nights: 2,
    gmv: 1500, cost: 1000, received: 1500, supplier_paid: 1000, customer_payment_status: 'paid', supplier_payment_status: 'paid',
  },
  {
    id: 'order-2', user_id: 'user-a', order_code: 'ORD-2', version: 1, type: 'hotel', status: 'confirmed', customer: '合成客户', supplier: '示例酒店',
    product: '双卧套房', confirmation: 'CNF-DUP', order_date: '2027-01-02', service_date: '2027-01-02', rooms: 1, nights: 2,
    gmv: 2500, cost: 1500, received: 2500, supplier_paid: 1500, customer_payment_status: 'paid', supplier_payment_status: 'paid',
  },
  {
    id: 'order-3', user_id: 'user-a', order_code: 'ORD-3', version: 2, type: 'hotel', status: 'confirmed', customer: '上月客户', supplier: '示例酒店',
    product: '大床房', confirmation: 'CNF-OLD', order_date: '2026-12-15', service_date: '2026-12-20', rooms: 1, nights: 1,
    gmv: 1000, cost: 800, received: 1000, supplier_paid: 800, customer_payment_status: 'paid', supplier_payment_status: 'paid',
  },
];
const incomes = [
  { id: 'inc-1', user_id: 'user-a', income_date: '2027-01-02', name: '合成客户尾款', payer: '合成客户', payee: '奢隐', order_id: 'order-1', amount: 800, expense: 0 },
  { id: 'inc-2', user_id: 'user-a', income_date: '2027-01-03', name: '其它收款', payer: '另一客户', payee: '奢隐', order_id: '', amount: 100, expense: 0 },
];

const baseState = (overrides = {}) => ({
  user: { id: 'user-a' }, profile: { user_id: 'user-a', role: 'staff', account_status: 'approved' },
  settings: { user_id: 'user-a', base_url: 'https://api.openai.com/v1', model: 'controlled-model', temperature: 0, enabled: true },
  deniedFeatures: [], orders, incomes, assistant_memories: [], rpcCalls: [], source: 'live', ...overrides,
});

function resolveTable(table, state, query) {
  let rows;
  if (table === 'profiles') rows = [state.profile];
  else if (table === 'ai_settings') rows = [state.settings];
  else if (table === 'orders') rows = state.orders;
  else if (table === 'assistant_memories') rows = state.assistant_memories;
  else rows = [];
  for (const filter of query.filters) {
    rows = rows.filter(row => {
      const value = row?.[filter.column];
      if (filter.op === 'eq') return String(value ?? '') === String(filter.value ?? '');
      if (filter.op === 'gte') return String(value ?? '') >= String(filter.value ?? '');
      if (filter.op === 'lte') return String(value ?? '') <= String(filter.value ?? '');
      return true;
    });
  }
  if (query.mode === 'one') return rows[0] || null;
  return query.limit === null ? rows : rows.slice(0, query.limit);
}

function makeClient(state) {
  return {
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from(table) {
      const query = { mode: 'many', limit: null, filters: [] };
      const chain = {
        select() { return chain; }, eq(column, value) { query.filters.push({ op: 'eq', column, value }); return chain; },
        gte(column, value) { query.filters.push({ op: 'gte', column, value }); return chain; },
        lte(column, value) { query.filters.push({ op: 'lte', column, value }); return chain; },
        order() { return chain; }, limit(value) { query.limit = Number(value); return chain; },
        maybeSingle() { query.mode = 'one'; return chain; }, single() { query.mode = 'one'; return chain; },
        then(resolve, reject) {
          return Promise.resolve().then(() => ({ data: resolveTable(table, state, query), error: null })).then(resolve, reject);
        },
      };
      return chain;
    },
    rpc(name, args) {
      state.rpcCalls.push({ name, args });
      if (name === 'has_feature') {
        return Promise.resolve({ data: !state.deniedFeatures.includes(args.required_feature), error: null });
      }
      if (name === 'ai_order_query') {
        const params = args.p_args || {};
        let rows = state.orders.slice();
        if (params.p_mode === 'detail' && params.search_text) {
          const needle = String(params.search_text).toLowerCase();
          rows = rows.filter(order => [order.order_code, order.id, order.customer, order.supplier, order.product, order.confirmation].some(value => String(value || '').toLowerCase().includes(needle)));
        }
        return Promise.resolve({ data: { rows, matched_count: rows.length, truncated: false, customer_outstanding_total: 0, supplier_outstanding_total: 0, commission_outstanding_total: 0 }, error: null });
      }
      if (name === 'ai_business_summary') {
        const params = args.p_args || {};
        const field = params.date_field === 'service_date' ? 'service_date' : 'order_date';
        const rows = state.orders.filter(order => {
          const value = String(order[field] || '');
          return (!params.start || value >= params.start) && (!params.end || value <= params.end)
            && (!params.type || params.type === 'all' || order.type === params.type);
        });
        const gmv = rows.reduce((sum, order) => sum + Number(order.gmv || 0), 0);
        const cost = rows.reduce((sum, order) => sum + Number(order.cost || 0), 0);
        const profit = rows.reduce((sum, order) => sum + Number(order.gmv || 0) - Number(order.cost || 0), 0);
        const topOrders = rows.slice(0, 5).map(order => ({ id: order.id, order_code: order.order_code, customer: order.customer, service_date: order.service_date, gmv: order.gmv, cost: order.cost }));
        return Promise.resolve({ data: { summary: { orders: rows.length, gmv, cost, profit, received: gmv - cost, room_nights: rows.reduce((sum, order) => sum + Number(order.rooms || 1) * Number(order.nights || 1), 0) }, ranking: [], topOrders }, error: null });
      }
      if (name === 'ai_income_query') {
        const params = args.p_args || {};
        let rows = state.incomes.slice();
        if (params.search_text) {
          const needle = String(params.search_text).toLowerCase();
          rows = rows.filter(row => [row.name, row.payer, row.payee, row.order_id].some(value => String(value || '').toLowerCase().includes(needle)));
        }
        if (params.start) rows = rows.filter(row => String(row.income_date) >= params.start);
        if (params.end) rows = rows.filter(row => String(row.income_date) <= params.end);
        const incomeTotal = rows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
        const expenseTotal = rows.reduce((sum, row) => sum + Number(row.expense || 0), 0);
        return Promise.resolve({ data: { rows, matched_count: rows.length, income_total: incomeTotal, expense_total: expenseTotal, net_total: incomeTotal - expenseTotal, truncated: false }, error: null });
      }
      throw new Error(`Unexpected RPC in round-6 harness: ${name}`);
    },
  };
}

const mcpFixture = {
  success: true, hotelId: 900001, name: '示例酒店', bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=900001',
  roomRatePlans: [{
    ratePlanId: 'RP-D1', roomNameCn: '双卧套房', ratePlanName: '含双早', bedTypeDescription: '2 张双人床', mealTypeStr: '含双早',
    cancelPolicy: '不可取消', currency: 'CNY', averagePrice: 1000, isOnRequest: false, roomInfo: { size: '88', maxOccupancy: 4 },
  }],
};

let currentRun = null;
const jsonResponse = (payload, status = 200, headers = {}) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } });
globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  if (url === 'https://api.openai.com/v1/chat/completions') {
    const payload = JSON.parse(String(options.body || '{}'));
    currentRun.state.modelRequests.push(payload);
    const toolMessages = (payload.messages || []).filter(message => message.role === 'tool');
    const needsToolCall = currentRun.toolCalls?.length && !toolMessages.length;
    const content = needsToolCall ? null : JSON.stringify({
      answer: currentRun.finalFromTools ? currentRun.finalFromTools(toolMessages) : (currentRun.finalAnswer || '已完成只读查询。'),
      needs_clarification: false, unsupported: false,
    });
    const message = needsToolCall
      ? { role: 'assistant', content: null, tool_calls: currentRun.toolCalls.map((call, index) => ({ id: `call-${index + 1}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }
      : { role: 'assistant', content };
    return jsonResponse({ choices: [{ message }] });
  }
  if (url === env.ROLLINGGO_MCP_URL) {
    const payload = JSON.parse(String(options.body || '{}'));
    currentRun.state.mcpCalls.push(payload);
    if (payload.method === 'initialize') return jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }, 200, { 'mcp-session-id': 'round6-session' });
    if (payload.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (payload.method === 'tools/call') {
      assert.equal(payload.params?.name, 'getHotelDetail', 'the rate lookup must use the real getHotelDetail MCP tool');
      return jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { structuredContent: mcpFixture } });
    }
    throw new Error(`Unexpected MCP method: ${payload.method}`);
  }
  throw new Error(`Unexpected network call in round-6 handler regression: ${url}`);
};

async function runScenario({ state, body, toolCalls = [], finalFromTools, finalAnswer }) {
  state.modelRequests = []; state.mcpCalls = [];
  globalThis.__round6CreateSupabaseClient = () => makeClient(state);
  currentRun = { state, toolCalls, finalFromTools, finalAnswer };
  const response = await handler(new Request('http://localhost/functions/v1/ai-accounting', {
    method: 'POST', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  return { response, body: await response.json(), state };
}

const baseBody = (text, businessContext, extra = {}) => ({
  mode: 'chat', text, conversation_id: 'conv-round6', history: [], context_state: {}, conversation_summary: '', message_count: 0,
  business_context: businessContext, ...extra,
});
const parseLastUser = request => JSON.parse(request.messages.find(message => message.role === 'user').content);
const toolNames = request => (request.tools || []).map(tool => tool.function?.name).filter(Boolean);
const toolPayloads = messages => messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
const resultText = (...parts) => parts.join('');

const cases = [];

// 1. Order detail: the verified selected order becomes the tool argument, the
// real query result keeps its id/order code, and profit reaches the model.
{
  const state = baseState();
  const context = { view: 'orders', selected_order: { id: 'order-1', order_code: 'ORD-1', version: 4 } };
  const result = await runScenario({
    state, body: baseBody('这笔订单的利润是多少？', context),
    toolCalls: [{ name: 'get_order_detail', arguments: { search_text: 'ORD-1', include_related_income: true } }],
    finalFromTools: tools => { const payloads = toolPayloads(tools); assert.ok(payloads[0]?.query_result, JSON.stringify(payloads)); const order = payloads[0].query_result.orders[0]; return resultText('订单 ', order.order_code, ' 利润 ', order.profit, ' 元'); },
  });
  const request = state.modelRequests[0];
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.ok(toolNames(request).includes('get_order_detail'));
  assert.ok(!toolNames(request).includes('draft_accounting'));
  const verified = parseLastUser(request).verified_business_context;
  assert.equal(verified.accepted, true);
  assert.equal(verified.context.selected_order.id, 'order-1');
  const order = result.body.data.query_results[0].orders[0];
  assert.equal(order.id, 'order-1');
  assert.equal(order.order_code, 'ORD-1');
  assert.equal(order.profit, 500);
  assert.deepEqual(result.body.tool_calls.map(call => call.name), ['get_order_detail']);
  assert.equal(result.body.tool_calls[0].arguments.include_related_income, true);
  const rpc = state.rpcCalls.find(call => call.name === 'ai_order_query');
  assert.equal(rpc.args.p_mode, 'detail');
  assert.equal(rpc.args.p_args.search_text, 'ORD-1');
  assert.match(result.body.data.answer, /500/);
  assert.ok(result.state.modelRequests.at(-1).messages.some(message => message.role === 'tool'), 'the controlled model must receive the actual tool result');
  cases.push({ name: '订单详情利润', tool: 'get_order_detail', drillId: order.id });
}

// 2. Filtered duplicate check: the filter context is verified, then passed
// through the real duplicate tool and its grouping/result drill-down ids.
{
  const state = baseState();
  const context = { view: 'orders', filters: { search: '合成', type: 'hotel', status: 'confirmed' } };
  const args = { search_text: '合成', type: 'hotel', status: 'confirmed', date_field: 'order_date', start: '', end: '' };
  const result = await runScenario({
    state, body: baseBody('帮我查一下筛选结果里的重复订单', context),
    toolCalls: [{ name: 'find_duplicate_orders', arguments: args }],
    finalFromTools: tools => { const q = toolPayloads(tools)[0].query_result; return resultText('发现 ', q.groups.length, ' 组疑似重复订单'); },
  });
  const request = state.modelRequests[0];
  assert.ok(toolNames(request).includes('find_duplicate_orders'));
  assert.ok(!toolNames(request).includes('draft_accounting'));
  assert.deepEqual(parseLastUser(request).verified_business_context.context.filters, context.filters);
  const resultBody = result.body.data.query_results[0];
  assert.equal(resultBody.kind, 'duplicate_orders');
  assert.equal(resultBody.groups.length, 2, 'the same pair is reported once by confirmation and once by matching details');
  for (const group of resultBody.groups) assert.deepEqual(group.orders.map(order => order.id).sort(), ['order-1', 'order-2']);
  assert.equal(result.body.tool_calls[0].arguments.search_text, '合成');
  const rpc = state.rpcCalls.find(call => call.name === 'ai_order_query');
  assert.equal(rpc.args.p_mode, 'duplicates');
  assert.equal(rpc.args.p_args.search_text, '合成');
  assert.match(result.body.data.answer, /2 组/);
  cases.push({ name: '筛选结果查重', tool: 'find_duplicate_orders', drillId: resultBody.groups[0].orders[0].id });
}

// 3. Report comparison: the controlled model asks for the previous and current
// months in two real summarize_business calls, then compares the returned data.
{
  const state = baseState();
  const context = { view: 'dashboard', period: { start: '2027-01-01', end: '2027-01-31', month: '2027-01' }, date_field: 'orderDate' };
  const result = await runScenario({
    state, body: baseBody('这个月 GMV 环比怎么样？', context),
    toolCalls: [
      { name: 'summarize_business', arguments: { date_field: 'order_date', start: '2026-12-01', end: '2026-12-31' } },
      { name: 'summarize_business', arguments: { date_field: 'order_date', start: '2027-01-01', end: '2027-01-31' } },
    ],
    finalFromTools: tools => {
      const summaries = toolPayloads(tools).map(payload => payload.analysis.summary);
      const previous = summaries[0].gmv, current = summaries[1].gmv;
      return resultText('本月 GMV ', current, '，上月 ', previous, '，环比 ', ((current - previous) / previous * 100).toFixed(1), '%');
    },
  });
  const request = state.modelRequests[0];
  assert.ok(toolNames(request).includes('summarize_business'));
  const verifiedPeriod = parseLastUser(request).verified_business_context.context.period;
  assert.equal(verifiedPeriod.start, '2027-01-01');
  assert.equal(verifiedPeriod.end, '2027-01-31');
  assert.equal(verifiedPeriod.month, '2027-01');
  const summaryCalls = state.rpcCalls.filter(call => call.name === 'ai_business_summary');
  assert.equal(summaryCalls.length, 2);
  assert.deepEqual(summaryCalls.map(call => [call.args.p_args.start, call.args.p_args.end]), [['2026-12-01', '2026-12-31'], ['2027-01-01', '2027-01-31']]);
  assert.deepEqual(result.body.tool_calls.map(call => call.name), ['summarize_business', 'summarize_business']);
  assert.match(result.body.data.answer, /本月 GMV 4000，上月 1000，环比 300\.0%/);
  assert.equal(result.state.modelRequests.at(-1).messages.filter(message => message.role === 'tool').length, 2, 'both real summaries must be returned to the model');
  assert.deepEqual(result.body.data.analysis.summary.gmv, 4000);
  cases.push({ name: '报表环比', tool: 'summarize_business', drillId: 'analysis.summary.gmv' });
}

// 4. Hotel library rate lookup: travels through the real customer price
// transform and provider adapter, and verifies child ages on the MCP request.
{
  const state = baseState({ deniedFeatures: ['travel.raw_price'] });
  const context = { view: 'hotels', filters: { search: '示例酒店' } };
  const result = await runScenario({
    state, body: baseBody('查一下示例酒店 2027-03-11 的房型价格，1 间，2 位成人，带 1 位 5 岁儿童', context),
    toolCalls: [{ name: 'get_travel_hotel_rates', arguments: { hotel_id: '900001', check_in: '2027-03-11', check_out: '2027-03-12', rooms: 1, guests: 2, children: 1, child_ages: [5] } }],
    finalFromTools: tools => { const rate = toolPayloads(tools)[0].travel_reference.rates[0]; return resultText('参考价 ', rate.average_price, '，价格性质 ', rate.price_nature); },
  });
  const request = state.modelRequests[0];
  assert.ok(toolNames(request).includes('get_travel_hotel_rates'));
  assert.ok(!toolNames(request).includes('draft_accounting'));
  assert.deepEqual(parseLastUser(request).verified_business_context.context.filters, context.filters);
  const travel = result.body.data.travel_results[0];
  assert.equal(travel.customer_pricing, true);
  assert.equal(travel.rates[0].average_price, 1070, 'the ordinary account sees the real 7% customer reference');
  assert.equal(travel.rates[0].price_nature, 'customer_reference');
  assert.equal(travel.rates[0].cost_basis_available, false);
  assert.equal(travel.rates[0].inventory_status, 'unknown');
  const call = state.mcpCalls.find(payload => payload.method === 'tools/call');
  assert.equal(call.params.name, 'getHotelDetail');
  assert.equal(call.params.arguments.hotelId, 900001);
  assert.deepEqual(call.params.arguments.dateParam, { checkInDate: '2027-03-11', checkOutDate: '2027-03-12' });
  assert.equal(call.params.arguments.occupancyParam.roomCount, 1);
  assert.equal(call.params.arguments.occupancyParam.adultCount, 2);
  assert.equal(call.params.arguments.occupancyParam.childCount, 1);
  assert.deepEqual(call.params.arguments.occupancyParam.childAges, [5]);
  assert.match(result.body.data.answer, /1070/);
  const sanitizedModelTool = result.state.modelRequests.at(-1).messages.find(message => message.role === 'tool').content;
  assert.doesNotMatch(sanitizedModelTool, /booking_url|bookingUrl|D1\/\//, 'the model must receive sanitized travel facts');
  cases.push({ name: '资料库查房价', tool: 'get_travel_hotel_rates', drillId: 'travel_results.rates.rate_plan_id' });
}

// 5. Ledger receipt check: verified keyword/date filters reach search_other_income
// and the returned record keeps its linked order id for drill-down.
{
  const state = baseState();
  const context = { view: 'ledger', filters: { keyword: '合成客户', link: 'order', start: '2027-01-01', end: '2027-01-31' } };
  const args = { search_text: '合成客户', start: '2027-01-01', end: '2027-01-31' };
  const result = await runScenario({
    state, body: baseBody('查一下这些流水的收款记录', context),
    toolCalls: [{ name: 'search_other_income', arguments: args }],
    finalFromTools: tools => { const q = toolPayloads(tools)[0].query_result; return resultText('核对 ', q.records.length, ' 笔收款，关联订单 ', q.records[0].order_id); },
  });
  const request = state.modelRequests[0];
  assert.ok(toolNames(request).includes('search_other_income'));
  assert.deepEqual(parseLastUser(request).verified_business_context.context.filters, context.filters);
  const records = result.body.data.query_results[0].records;
  assert.equal(records.length, 1);
  assert.equal(records[0].id, 'inc-1');
  assert.equal(records[0].order_id, 'order-1');
  assert.equal(records[0].net, 800);
  const rpc = state.rpcCalls.find(call => call.name === 'ai_income_query');
  assert.equal(rpc.args.p_args.search_text, '合成客户');
  assert.equal(rpc.args.p_args.start, '2027-01-01');
  assert.equal(rpc.args.p_args.end, '2027-01-31');
  assert.match(result.body.data.answer, /1 笔/);
  cases.push({ name: '流水核对收款', tool: 'search_other_income', drillId: records[0].order_id });
}

// 6. Calendar: the verified selected date drives a service-date report; the
// returned topOrders keeps ids that the UI can use to open those orders.
{
  const state = baseState();
  const context = { view: 'calendar', selected_date: '2027-01-02' };
  const args = { date_field: 'service_date', start: '2027-01-02', end: '2027-01-02' };
  const result = await runScenario({
    state, body: baseBody('查一下明天入住的订单', context),
    toolCalls: [{ name: 'summarize_business', arguments: args }],
    finalFromTools: tools => { const analysis = toolPayloads(tools)[0].analysis; return resultText('明日入住订单 ', analysis.topOrders.length, ' 笔，首单 ', analysis.topOrders[0].id); },
  });
  const request = state.modelRequests[0];
  assert.ok(toolNames(request).includes('summarize_business'));
  assert.equal(parseLastUser(request).verified_business_context.context.selected_date, '2027-01-02');
  const rpc = state.rpcCalls.find(call => call.name === 'ai_business_summary');
  assert.equal(rpc.args.p_args.date_field, 'service_date');
  assert.equal(rpc.args.p_args.start, '2027-01-02');
  assert.equal(rpc.args.p_args.end, '2027-01-02');
  assert.equal(result.body.data.analysis.summary.orders, 2);
  assert.deepEqual(result.body.data.analysis.topOrders.map(order => order.id).sort(), ['order-1', 'order-2']);
  assert.match(result.body.data.answer, /2 笔/);
  cases.push({ name: '日历整理明日入住', tool: 'summarize_business', drillId: result.body.data.analysis.topOrders[0].id });
}

// Rejected contexts: both stale versions and missing permissions must reach the
// model as accepted=false and produce no tool call or data access.
for (const rejection of [
  { label: 'expired version', context: { view: 'orders', selected_order: { id: 'order-1', order_code: 'ORD-1', version: 3 } }, denied: [], reason: 'selected_order_version_mismatch' },
  { label: 'permission denied', context: { view: 'dashboard', period: { start: '2027-01-01', end: '2027-01-31', month: '2027-01' }, date_field: 'orderDate' }, denied: ['dashboard.view'], reason: 'permission_denied' },
]) {
  const state = baseState({ deniedFeatures: rejection.denied });
  const result = await runScenario({ state, body: baseBody('沿用刚才的页面数据回答', rejection.context), toolCalls: [], finalAnswer: '当前上下文无法确认，请重新打开对应页面或对象。' });
  assert.equal(result.response.status, 200);
  const request = state.modelRequests[0];
  assert.equal(parseLastUser(request).verified_business_context.accepted, false, rejection.label);
  assert.equal(parseLastUser(request).verified_business_context.reason, rejection.reason);
  assert.equal(parseLastUser(request).verified_business_context.context, null);
  assert.match(request.messages[0].content, /服务端无法确认用户当前的业务上下文/);
  assert.deepEqual(result.body.tool_calls, [], `${rejection.label} must not call a tool`);
  assert.equal(state.rpcCalls.some(call => call.name !== 'has_feature'), false, `${rejection.label} must not run a data query`);
  assert.match(result.body.data.answer, /上下文/);
}

assert.equal(cases.length, 6);
console.log(`Round 6 real-handler controlled-model regression passed: ${cases.map(entry => `${entry.name}[${entry.tool} -> ${entry.drillId}]`).join('; ')}; stale/permission contexts rejected without tool calls`);
