import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { saveUserAiKey } from '../supabase/functions/ai-accounting/user-ai-key.ts';
import { makeMcpServer, routerFetch } from './support/mcp-fake.mjs';
import '../public/round8-quote-model.js';

const Round8Model = globalThis.Round8QuoteModel;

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
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  AI_USER_KEY_ENCRYPTION_SECRET: 'round6-user-key-encryption-secret',
  AI_API_KEY: 'test-model-key',
  AI_MODEL: 'controlled-model',
  AI_ALLOWED_HOSTS: 'api.openai.com',
  TRAVEL_PROVIDER: 'rollinggo',
  ROLLINGGO_API_KEY: 'test-travel-key',
  ROLLINGGO_MCP_URL: 'https://mcp.round6.test/mcp',
  TRAVEL_SEARCH_ENABLED: 'true',
  // Round 7 rework 02: Directrate is available to internal roles only; these
  // handler scenarios enable it explicitly and never for a customer.
  DIRECTRATE_API_KEY: 'dr_test_key',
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
  deniedFeatures: [], orders, incomes, assistant_memories: [], rpcCalls: [], writes: [], drafts: [], source: 'live',
  storage: new Map(), buckets: new Set(), userApiKeySeeded: false, lastModelAuthorization: '',
  assistantToolCalls: [],
  travelChannelSettings: [], oauthTokens: [], hotelProfiles: [], ...overrides,
});

function resolveTable(table, state, query) {
  let rows;
  if (table === 'profiles') rows = [state.profile];
  else if (table === 'ai_settings') rows = [state.settings];
  else if (table === 'orders') rows = state.orders;
  else if (table === 'assistant_memories') rows = state.assistant_memories;
  else if (table === 'order_intake_drafts') rows = state.drafts;
  else if (table === 'travel_channel_settings') rows = state.travelChannelSettings;
  else if (table === 'travel_channel_oauth_tokens') rows = state.oauthTokens;
  else if (table === 'travel_channel_oauth_states') rows = [];
  else if (table === 'hotel_profiles') rows = state.hotelProfiles;
  else if (table === 'assistant_tool_calls') rows = state.assistantToolCalls;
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

function makeStorage(state) {
  return {
    async getBucket(name) {
      return state.buckets.has(name)
        ? { data: { id: name }, error: null }
        : { data: null, error: { statusCode: '404', message: 'Bucket not found' } };
    },
    async createBucket(name) {
      state.buckets.add(name);
      return { data: { id: name }, error: null };
    },
    from(name) {
      return {
        async upload(path, body) {
          const text = typeof body === 'string' ? body : await body.text();
          state.storage.set(path, text);
          return { data: { path }, error: null };
        },
        async download(path) {
          const text = state.storage.get(path);
          if (text === undefined) return { data: null, error: { statusCode: '404', message: 'Object not found' } };
          return { data: { text: async () => text }, error: null };
        },
        async remove(paths) {
          for (const path of paths) state.storage.delete(path);
          return { data: [], error: null };
        },
      };
    },
  };
}

function makeClient(state) {
  return {
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from(table) {
      const query = { mode: 'many', limit: null, filters: [], operation: 'select', payload: null };
      const chain = {
        select() { return chain; }, eq(column, value) { query.filters.push({ op: 'eq', column, value }); return chain; },
        gte(column, value) { query.filters.push({ op: 'gte', column, value }); return chain; },
        lte(column, value) { query.filters.push({ op: 'lte', column, value }); return chain; },
        order() { return chain; }, limit(value) { query.limit = Number(value); return chain; },
        maybeSingle() { query.mode = 'one'; return chain; }, single() { query.mode = 'one'; return chain; },
        insert(payload) { query.operation = 'insert'; query.payload = payload; return chain; },
        update(payload) { query.operation = 'update'; query.payload = payload; return chain; },
        upsert(payload, options) { query.operation = 'upsert'; query.payload = payload; query.options = options || {}; return chain; },
        delete() { query.operation = 'delete'; return chain; },
        then(resolve, reject) {
          return Promise.resolve().then(() => {
            if (query.operation === 'insert') {
              const row = { id: `mock-draft-${state.writes.length + 1}`, ...(query.payload || {}) };
              state.writes.push({ table, operation: 'insert', status: row.status || '', payload: query.payload });
              if (table === 'order_intake_drafts') state.drafts.push(row);
              if (table === 'assistant_tool_calls') {
                state.assistantToolCalls.push({
                  id: row.id,
                  user_id: row.user_id,
                  conversation_id: row.conversation_id,
                  tool_name: row.tool_name,
                  arguments: row.arguments,
                  result: row.result,
                  status: row.status,
                  error_message: row.error_message || '',
                  created_at: new Date(Date.now() + state.assistantToolCalls.length).toISOString(),
                });
              }
              return { data: query.mode === 'one' ? row : null, error: null };
            }
            if (query.operation === 'update') {
              state.writes.push({ table, operation: 'update', status: query.payload?.status || '', payload: query.payload, filters: query.filters.map(filter => ({ ...filter })) });
              let updated = null;
              if (table === 'order_intake_drafts') {
                updated = state.drafts.find(row => query.filters.every(filter => filter.op !== 'eq' || String(row[filter.column] ?? '') === String(filter.value ?? ''))) || null;
                if (updated) Object.assign(updated, query.payload);
              }
              return { data: query.mode === 'one' ? updated : null, error: null };
            }
            if (query.operation === 'upsert') {
              state.writes.push({ table, operation: 'upsert', payload: query.payload, options: query.options });
              const rows = Array.isArray(query.payload) ? query.payload : [query.payload];
              if (table === 'travel_channel_settings') {
                for (const row of rows) {
                  const existing = state.travelChannelSettings.find(item => item.channel_id === row.channel_id);
                  if (existing) Object.assign(existing, row);
                  else state.travelChannelSettings.push({ enabled: false, is_default: false, preference_configured: false, ...row });
                }
              }
              return { data: null, error: null };
            }
            if (query.operation === 'delete') {
              state.writes.push({ table, operation: 'delete', filters: query.filters.map(filter => ({ ...filter })) });
              if (table === 'travel_channel_oauth_tokens') {
                state.oauthTokens = state.oauthTokens.filter(row => !query.filters.every(filter => filter.op !== 'eq' || String(row[filter.column] ?? '') === String(filter.value ?? '')));
              }
              return { data: null, error: null };
            }
            return { data: resolveTable(table, state, query), error: null };
          }).then(resolve, reject);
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
        if (args.p_mode === 'detail' && params.search_text) {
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
    storage: makeStorage(state),
  };
}

const mcpFixture = {
  success: true, hotelId: 900001, name: '示例酒店', bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=900001',
  roomRatePlans: [{
    ratePlanId: 'RP-D1', roomNameCn: '双卧套房', ratePlanName: '含双早', bedTypeDescription: '2 张双人床', mealTypeStr: '含双早',
    cancelPolicy: '不可取消', currency: 'CNY', averagePrice: 1000, isOnRequest: false, roomInfo: { size: '88', maxOccupancy: 4 },
  }],
};
const unsafeLegacyRateFixture = {
  success: true, hotelId: 900001, name: '示例酒店', bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=900001',
  roomRatePlans: [{
    ratePlanId: 'RP-UNSAFE', roomNameCn: 'Deluxe Room - Commission 10%', ratePlanName: 'RollingGo B2B',
    bedTypeDescription: 'King - Net Rate', mealTypeStr: 'Breakfast - Commission 10%',
    cancelPolicy: 'Free cancellation; FlyBest rate', currency: 'CNY', averagePrice: 1000, isOnRequest: false,
    roomInfo: { size: '88', maxOccupancy: 2 },
  }],
};

// Round 7 rework 02 fixtures. The FlyBest OAuth token is supplied by the
// database stub, not by an environment variable.
let flybestStructuredRates = null;
const flybestMcp = makeMcpServer({
  url: 'https://ai.flybest.org/mcp',
  handlers: {
    sabre_hotel_rates_coded: () => ({
      rates: flybestStructuredRates || [{
        room_name: 'Deluxe Room - Commission 10%', rate_name: 'Virtuoso', total_price: '¥3,000', currency: 'CNY',
        breakfast_included: true, refundable: true,
        cancellation_policy: '不可取消；佣金 300',
        commission: { amount: 300, currency: 'CNY', rate: 10, basis: 'room_total' },
        perks: ['每日早餐', 'USD 100 酒店消费额度', '佣金 300'],
      }],
    }),
  },
});
const mytourMcp = makeMcpServer({
  url: 'https://mytour.travel/mcp',
  handlers: {
    find_hotel: (args) => {
      const query = String(args?.q || args?.query || '');
      if (/unknown hotel|不存在酒店/i.test(query)) return { count: 0, candidates: [] };
      if (/sheraton|喜来登/i.test(query)) {
        return { count: 1, candidates: [{ aid: 'AI-SH', name: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', gds: { sabre: 'SX 122333' } }] };
      }
      return { count: 1, candidates: [{ aid: 'AI-1', name: 'Rosewood Guangzhou', city: 'Guangzhou', gds: { sabre: 'RW 324222' } }] };
    },
  },
});
let directrateAwardPoints = 56000;
let directrateAwardSequence = null;
const directrateMcp = makeMcpServer({
  url: 'https://api.directrate.dev/mcp',
  requiredHeaders: { 'x-api-key': 'dr_test_key' },
  handlers: {
    hotels: (args) => {
      const query = String(args?.q || '');
      if (/marriott|万豪/i.test(query)) return { homes: [], hotels: [{ code: 'GZ-MH', name: 'Guangzhou Marriott Hotel Tianhe', city: 'Guangzhou' }] };
      if (/sheraton|喜来登/i.test(query)) return { homes: [], hotels: [{ code: 'GZ-SH', name: 'Sheraton Guangzhou Hotel', city: 'Guangzhou' }] };
      return { homes: [], hotels: [{ code: 'GZ001', name: 'Rosewood Guangzhou', city: 'Guangzhou' }] };
    },
    award: (args) => {
      const points = Array.isArray(directrateAwardSequence) && directrateAwardSequence.length
        ? directrateAwardSequence.shift()
        : directrateAwardPoints;
      return {
        chain: 'marriott',
        hotel: {
          code: args.hotel_code || 'GZ001',
          name: args.hotel_code === 'GZ-SH'
            ? 'Sheraton Guangzhou Hotel'
            : args.hotel_code === 'GZ-MH' ? 'Guangzhou Marriott Hotel Tianhe' : 'Rosewood Guangzhou',
          brand: args.hotel_code === 'GZ-SH'
            ? 'Sheraton'
            : args.hotel_code === 'GZ-MH' ? 'Marriott' : 'Rosewood',
          currency: 'CNY',
        },
        checkin: '2027-03-15', los: 1, occupancy: args.occupancy, status: 'available',
        award_rates: [{
          room_code: 'DLX', room_name: 'Deluxe King', rate_name: 'Free Night', award_type: 'standard',
          points_per_night: points, points_total: points, cash_copay: 0, taxes_fees: null, currency: 'CNY', rooms_left: 2,
        }],
        cash_comparison: { lowest_cash: 479, lowest_cash_after_tax: 569.54, member_rate: 479, currency: 'CNY', fx_to_usd: 1 },
        cpp: 1.02, lowest_points: points, credits_charged: 1, shopped_at: '2027-03-01T03:00:00Z',
      };
    },
  },
});
let trivagoTransientFailures = 0;
const trivagoMcp = makeMcpServer({
  url: 'https://mcp.trivago.com/mcp',
  handlers: {
    'trivago-accommodation-search': (args) => {
      if (trivagoTransientFailures > 0) {
        trivagoTransientFailures -= 1;
        throw new Error('synthetic timeout');
      }
      const sheraton = /sheraton|喜来登/i.test(String(args?.query || ''));
      return {
        accommodations: [{
          accommodation_id: sheraton ? '200-1' : '100-1',
          accommodation_name: sheraton ? 'Sheraton Guangzhou Hotel' : 'Rosewood Guangzhou',
          country_city: 'Guangzhou, China',
          deals: [{
            advertiser: 'Trip.com',
            price_per_night: sheraton ? '¥800' : '¥1,000',
            price_per_stay: sheraton ? '¥1,600' : '¥2,000',
            currency: 'CNY',
            deal_url: 'https://www.trivago.com/deal/example',
            price_attributes: [{ id: 'breakfastIncluded', name: 'Breakfast included' }],
          }],
        }],
      };
    },
  },
});
const kiwiMcp = makeMcpServer({
  url: 'https://mcp.kiwi.com',
  sse: true,
  handlers: {
    'search-flight': (args) => {
      assert.equal(args.flyFrom, 'PVG');
      assert.equal(args.flyTo, 'NRT');
      assert.equal(args.departureDate, '16/03/2027');
      assert.equal(args.adults, 1);
      assert.equal(args.children, 0);
      assert.equal(args.currency, 'CNY');
      assert.equal(args.locale, 'en');
      return {
        currency: 'CNY', resultsCount: 1, searchTimeMs: 10, error: null,
        itineraries: [{
          id: 'flight-1', tripType: 'oneway', price: 2680, priceFormatted: '2,680 CNY',
          totalDurationSeconds: 11400, bookingUrl: 'https://www.kiwi.com/booking/flight-1',
          baggage: { personalItem: 0, cabinBag: 1, checkedBag: 1 },
          outbound: {
            from: 'PVG', to: 'NRT', departureTime: '2027-03-16T09:00:00', arrivalTime: '2027-03-16T12:10:00',
            stops: 0, route: ['PVG', 'NRT'], cabinClass: 'Economy',
            segments: [{ from: 'PVG', to: 'NRT', carrier: 'MU', carrierName: 'China Eastern', flightNumber: 'MU523', cabinClass: 'Economy' }],
          },
          inbound: null,
        }],
      };
    },
  },
});
const travelFixtureFetch = routerFetch([flybestMcp, mytourMcp, directrateMcp, trivagoMcp, kiwiMcp]);
const supplierToolCalls = () => [flybestMcp, mytourMcp, directrateMcp, trivagoMcp, kiwiMcp]
  .flatMap(server => server.calls)
  .filter(call => call.method === 'tools/call').length;
const recentTravelContext = (result, conversationId = 'conv-round6') => {
  const latest = [...(result.body.data?.travel_results || [])].reverse().find(item => item?.kind === 'hotel_channel_comparison');
  if (!latest) return null;
  const context = Round8Model.buildRecentTravelContext(latest);
  if (context) context.conversation_id = conversationId;
  return context;
};

let currentRun = null;
let currentNetworkUrls = [];
const jsonResponse = (payload, status = 200, headers = {}) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } });
globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  currentNetworkUrls.push(url);
  if (url === 'https://api.openai.com/v1/chat/completions') {
    currentRun.state.lastModelAuthorization = options.headers?.Authorization || options.headers?.authorization || '';
    const payload = JSON.parse(String(options.body || '{}'));
    currentRun.state.modelRequests.push(payload);
    if (Array.isArray(currentRun.failModelCalls) && currentRun.failModelCalls.includes(currentRun.state.modelRequests.length)) {
      return jsonResponse({ error: { message: 'synthetic model timeout' } }, 504);
    }
    if (String(payload.messages?.[0]?.content || '').includes('材料建单强制规则')) {
      return jsonResponse({ choices: [{ message: { role: 'assistant', content: JSON.stringify(currentRun.materialFallbackDraft || {}) } }] });
    }
    const toolMessages = (payload.messages || []).filter(message => message.role === 'tool');
    // A controlled model may answer in several tool rounds. Each entry in
    // toolCallRounds is emitted only after the previous round's tool result is
    // in the message history, so the server loop itself is exercised.
    let nextToolCalls = null;
    if (Array.isArray(currentRun.toolCallRounds)) {
      let consumed = 0;
      for (const round of currentRun.toolCallRounds) {
        if (toolMessages.length === consumed) { nextToolCalls = round; break; }
        consumed += round.length;
      }
    } else if (currentRun.toolCalls?.length && !toolMessages.length) {
      nextToolCalls = currentRun.toolCalls;
    }
    const finalCandidate = nextToolCalls
      ? null
      : (currentRun.finalFromTools ? currentRun.finalFromTools(toolMessages) : (currentRun.finalAnswer || '已完成只读查询。'));
    const content = nextToolCalls ? null : typeof finalCandidate === 'object' && finalCandidate !== null
      ? JSON.stringify({ needs_clarification: false, unsupported: false, ...finalCandidate })
      : JSON.stringify({ answer: finalCandidate, needs_clarification: false, unsupported: false });
    const message = nextToolCalls
      ? { role: 'assistant', content: null, tool_calls: nextToolCalls.map((call, index) => ({ id: `call-${toolMessages.length + index + 1}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }
      : { role: 'assistant', content };
    return jsonResponse({ choices: [{ message }] });
  }
  if (url === env.ROLLINGGO_MCP_URL) {
    const payload = JSON.parse(String(options.body || '{}'));
    currentRun.state.mcpCalls.push(payload);
    if (payload.method === 'initialize') return jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }, 200, { 'mcp-session-id': 'round6-session' });
    if (payload.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (payload.method === 'tools/call') {
      if (currentRun.mcpAuthDenied) {
        return jsonResponse({ error: 'upstream authorization rejected' }, 401);
      }
      if (payload.params?.name === 'searchHotels') {
        if (currentRun.rollinggoSearch) {
          const place = String(payload.params?.arguments?.place || '');
          const hotels = typeof currentRun.rollinggoSearch === 'function'
            ? currentRun.rollinggoSearch(place)
            : currentRun.rollinggoSearch;
          return jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { structuredContent: { hotels } } });
        }
        return jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { structuredContent: { hotels: [{
          hotelId: '900001', name: 'Rosewood Guangzhou', nameEn: 'Rosewood Guangzhou',
          address: 'Guangzhou', areaCode: 'CN', cityName: 'Guangzhou', starRating: 5,
          price: { hasPrice: true, lowestPrice: 1800, currency: 'CNY' },
        }] } } });
      }
      assert.equal(payload.params?.name, 'getHotelDetail', 'the rate lookup must use the real getHotelDetail MCP tool');
      if (currentRun.mcpError) {
        return jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { isError: true, content: [{ type: 'text', text: currentRun.mcpError }] } });
      }
      return jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { structuredContent: currentRun.rollinggoFixture || mcpFixture } });
    }
    throw new Error(`Unexpected MCP method: ${payload.method}`);
  }
  if (url === flybestMcp.url || url === mytourMcp.url || url === directrateMcp.url || url === trivagoMcp.url || url === kiwiMcp.url) {
    return travelFixtureFetch(input, options);
  }
  throw new Error(`Unexpected network call in round-6 handler regression: ${url}`);
};

async function runScenario({ state, body, toolCalls = [], toolCallRounds = null, finalFromTools, finalAnswer, materialFallbackDraft = null, seedUserKey = true, mcpError = null, rollinggoFixture = null, rollinggoSearch = null, mcpAuthDenied = false, failModelCalls = [] }) {
  state.modelRequests = []; state.mcpCalls = []; state.lastModelAuthorization = '';
  globalThis.__round6CreateSupabaseClient = () => makeClient(state);
  if (seedUserKey && !state.userApiKeySeeded) {
    await saveUserAiKey({ storage: makeStorage(state) }, state.user.id, 'test-user-key', env.AI_USER_KEY_ENCRYPTION_SECRET);
    state.userApiKeySeeded = true;
  }
  currentNetworkUrls = [];
  currentRun = { state, toolCalls, toolCallRounds, finalFromTools, finalAnswer, materialFallbackDraft, mcpError, rollinggoFixture, rollinggoSearch, mcpAuthDenied, failModelCalls };
  const response = await handler(new Request('http://localhost/functions/v1/ai-accounting', {
    method: 'POST', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  return { response, body: await response.json(), state };
}

async function invokeHandler(state, body) {
  globalThis.__round6CreateSupabaseClient = () => makeClient(state);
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
const routingSheet = `入住酒店：示例府邸
预定日期：2026年12月29日
入住日期：2027年1月4日
离店日期：2027年1月10日
入住房型：开放式江景公寓
间数：3
餐型：单早
入住人：甲、乙、丙
取消政策：不可取消
GMV / 售价：24300
成本金额：22667
供应商 / 平台已付金额：22667
客户已收金额：24300
结算模式：我方代付
开票状态：未开票`;
const draftOrderArgs = {
  intent: 'order',
  order: {
    type: 'hotel', customer: '合成客户', supplier: '示例府邸', location: '杭州', product: '露台江景公寓', service_date: '2027-01-04',
    check_out_date: '2027-01-10', rooms: 3, nights: 6, gmv: 24300, cost: 22667, guest_names: '甲、乙、丙',
  },
};
// Independent fixed table of the historical material read-only phrasings.
const ESTABLISHED_READ_ONLY_PHRASES = [
  '只读', '仅分析', '只分析', '只做分析',
  '先不建单', '不要建单', '不用建单', '别建单',
  '不要生成草稿', '别生成草稿', '不生成草稿', '先不要生成草稿', '暂不生成草稿',
  '先不录入', '不要录入', '先不要录入',
  '暂不保存', '先不保存', '不用保存', '不要保存',
  '仅识别', '只识别', '只核对', '仅核对', '只查重', '仅查重', '先查重',
];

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
  assert.equal(result.state.lastModelAuthorization, 'Bearer test-user-key', 'a normal user must use their own saved API Key instead of the global key');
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
  assert.equal(travel.channel_id, undefined, 'ordinary users must not see the internal channel id on the legacy entry');
  assert.equal(travel.channel_label, '奢隐', 'ordinary users must see the new public channel name on the legacy entry');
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

// Rejected selected-order contexts must enforce the rejection on the server
// even when the controlled model insists on the stale object. These probes use
// non-empty tool calls so they exercise the dispatch boundary, not only the
// initial verified-context prompt.
for (const probe of [
  {
    label: 'stale selected-order version', denied: [], context: { view: 'orders', selected_order: { id: 'order-1', order_code: 'ORD-1', version: 3 } },
    reason: 'selected_order_version_mismatch', args: { search_text: 'ORD-1', include_related_income: true },
  },
  {
    label: 'selected order no longer exists', denied: [], context: { view: 'orders', selected_order: { id: 'order-404', order_code: 'ORD-404', version: 1 } },
    reason: 'selected_order_not_found_or_forbidden', args: { search_text: 'ORD-404', include_related_income: true },
  },
  {
    label: 'selected order permission denied', denied: ['orders.view'], context: { view: 'orders', selected_order: { id: 'order-1', order_code: 'ORD-1', version: 4 } },
    reason: 'permission_denied', args: { search_text: 'ORD-1', include_related_income: true },
  },
]) {
  const state = baseState({ deniedFeatures: probe.denied });
  const result = await runScenario({
    state, body: baseBody('这笔订单的利润是多少？', probe.context),
    toolCalls: [{ name: 'get_order_detail', arguments: probe.args }], finalAnswer: '选中的订单上下文已失效，请重新打开订单后再查。',
  });
  const request = state.modelRequests[0];
  const verified = parseLastUser(request).verified_business_context;
  assert.equal(verified.accepted, false, probe.label);
  assert.equal(verified.reason, probe.reason, probe.label);
  assert.equal(verified.guard, undefined, 'server-only rejected-object guard metadata must not reach the model');
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['get_order_detail', 'failed']], `${probe.label} must fail the stale tool call`);
  assert.equal(state.rpcCalls.some(call => ['ai_order_query', 'ai_income_query'].includes(call.name)), false, `${probe.label} must not run order or related-income queries`);
  assert.deepEqual(result.body.data.query_results, [], `${probe.label} must not return order details`);
  const toolMessage = state.modelRequests.at(-1).messages.find(message => message.role === 'tool');
  assert.match(toolMessage.content, /重新打开|重新选择|已失效/, `${probe.label} must tell the model to refresh/re-select`);
}

// The same stale selected-order context must not block an independently and
// explicitly named other order. A page-level rejection with no selected object
// must also leave unrelated allowed queries available.
{
  const state = baseState();
  const result = await runScenario({
    state, body: baseBody('不要用这笔，改查订单 ORD-2 的利润', { view: 'orders', selected_order: { id: 'order-1', order_code: 'ORD-1', version: 3 } }),
    toolCalls: [{ name: 'get_order_detail', arguments: { search_text: 'ORD-2', include_related_income: false } }],
    finalFromTools: tools => `订单 ORD-2 利润 ${toolPayloads(tools)[0].query_result.orders[0].profit}`,
  });
  assert.equal(result.body.tool_calls[0]?.status, 'completed', 'an explicitly named other order may be queried when orders.view is allowed');
  assert.equal(result.body.data.query_results[0].orders[0].id, 'order-2');
  assert.equal(state.rpcCalls.find(call => call.name === 'ai_order_query').args.p_args.search_text, 'ORD-2');
  assert.match(result.body.data.answer, /1000/);
}
{
  const state = baseState({ deniedFeatures: ['dashboard.view'] });
  const result = await runScenario({
    state, body: baseBody('另外单独查订单 ORD-2 的利润', { view: 'dashboard', period: { start: '2027-01-01', end: '2027-01-31', month: '2027-01' }, date_field: 'orderDate' }),
    toolCalls: [{ name: 'get_order_detail', arguments: { search_text: 'ORD-2', include_related_income: false } }],
    finalFromTools: tools => `订单 ORD-2 利润 ${toolPayloads(tools)[0].query_result.orders[0].profit}`,
  });
  assert.equal(result.body.tool_calls[0]?.status, 'completed', 'an unrelated rejected page hint must not block an allowed independent order query');
  assert.equal(result.body.data.query_results[0].orders[0].id, 'order-2');
  assert.equal(state.rpcCalls.some(call => call.name === 'ai_order_query'), true);
}

// Route-priority requests execute through the real handler. Explicit new-order
// instructions must reach draft_accounting even with a GMV pointer; a genuine
// profit question keeps the query tool alongside intake. Duplicate-only or
// "check first, do not enter" requests must reject a model's attempted draft.
{
  const state = baseState();
  const result = await runScenario({
    state, body: baseBody(`新增订单，GMV 见下方\n${routingSheet}`, null, { conversation_id: null }),
    toolCalls: [{ name: 'draft_accounting', arguments: draftOrderArgs }],
    finalFromTools: tools => { const draft = toolPayloads(tools).find(payload => payload.draft)?.draft; return `已生成草稿，GMV ${draft?.order?.gmv}`; },
  });
  const request = state.modelRequests[0];
  assert.ok(toolNames(request).includes('draft_accounting'), 'explicit new order with GMV pointer must expose draft_accounting to the model');
  assert.equal(result.body.tool_calls[0]?.status, 'completed', 'the explicit new-order draft tool must actually execute');
  assert.equal(result.body.data.draft?.order?.gmv, 24300);
  assert.match(result.body.data.answer, /已生成订单草稿/);
}
{
  const state = baseState();
  const result = await runScenario({
    state, body: baseBody(`新增订单，帮我算一下利润\n${routingSheet}`, null, { conversation_id: null }),
    toolCalls: [
      { name: 'draft_accounting', arguments: draftOrderArgs },
      { name: 'summarize_business', arguments: { date_field: 'order_date', start: '2027-01-01', end: '2027-01-31' } },
    ],
    finalFromTools: tools => { const draft = toolPayloads(tools).find(payload => payload.draft)?.draft; return `新增草稿利润 ${Number(draft?.order?.gmv) - Number(draft?.order?.cost)}`; },
  });
  const request = state.modelRequests[0];
  assert.ok(toolNames(request).includes('draft_accounting'));
  assert.ok(toolNames(request).includes('summarize_business'));
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['draft_accounting', 'completed'], ['summarize_business', 'completed']]);
  assert.equal(result.body.data.draft?.order?.gmv, 24300);
  assert.equal(result.body.data.draft?.order?.cost, 22667);
  assert.equal(result.body.data.analysis.summary.gmv, 4000);
  assert.match(result.body.data.answer, /已生成订单草稿/);
}
for (const prefix of ['新增前先查重，不要录入', '这单录过吗']) {
  const state = baseState();
  const result = await runScenario({
    state, body: baseBody(`${prefix}\n${routingSheet}`, null, { conversation_id: null }),
    toolCalls: [{ name: 'draft_accounting', arguments: draftOrderArgs }],
    finalAnswer: '当前只应查询查重结果，不能生成草稿。',
  });
  const request = state.modelRequests[0];
  assert.ok(toolNames(request).includes('find_duplicate_orders'), `${prefix} must expose the duplicate-query tool`);
  assert.equal(toolNames(request).includes('draft_accounting'), false, `${prefix} must not expose draft_accounting`);
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['draft_accounting', 'failed']], `${prefix} must reject a model's attempted draft call`);
  assert.equal(result.body.data.draft, null);
  assert.equal(state.rpcCalls.some(call => call.name === 'ai_order_query'), false, 'a rejected draft call must not run duplicate/order data queries');
}

// Explicit refusal must survive all four layers: route selection, tool
// dispatch, automatic text/material fallback, and draft persistence. Both
// placements and both model behaviours are exercised through the real handler.
{
  const failures = [];
  const check = (condition, label) => { if (!condition) failures.push(label); };
  // Independent fixed table: do not derive these from the implementation regex.
  const establishedReadOnly = ESTABLISHED_READ_ONLY_PHRASES;
  assert.equal(establishedReadOnly.length, 27, 'the fixed historical read-only table must keep all 27 literal phrasings');
  const rows = [
    ...establishedReadOnly.map(text => ({ text, allowDraft: false, queryTool: 'find_duplicate_orders' })),
    { text: '只核对，先不要录入', allowDraft: false, queryTool: 'find_duplicate_orders' },
    { text: '新增订单前先查重', allowDraft: false, queryTool: 'find_duplicate_orders' },
    { text: '新增前先查重，不要录入', allowDraft: false, queryTool: 'find_duplicate_orders' },
    { text: '这单录过吗', allowDraft: false, queryTool: 'find_duplicate_orders' },
    { text: '新增订单，GMV 见下方', allowDraft: true, queryTool: null },
    { text: '', allowDraft: true, queryTool: null },
  ];
  for (const row of rows) {
    for (const placement of ['prefix', 'suffix']) {
      for (const modelMode of ['no-tool', 'propose-draft']) {
        const text = placement === 'prefix' ? `${row.text}\n${routingSheet}` : `${routingSheet}\n${row.text}`;
        const label = `${placement} "${row.text}" / ${modelMode}`;
        const state = baseState();
        const result = await runScenario({
          state,
          body: baseBody(text, null),
          toolCalls: modelMode === 'propose-draft' ? [{ name: 'draft_accounting', arguments: draftOrderArgs }] : [],
          finalAnswer: '收到，暂不生成草稿。',
        });
        const names = toolNames(state.modelRequests[0]);
        const draftWrites = state.writes.filter(write => write.table === 'order_intake_drafts');
        const pendingInsert = draftWrites.some(write => write.operation === 'insert' && write.status === 'pending');
        if (row.allowDraft) {
          check(Boolean(result.body.data.draft), `${label}: explicit new order must still generate a draft`);
          check(pendingInsert, `${label}: explicit new order must persist one pending draft`);
          check(!state.writes.some(write => ['orders', 'ledger_transactions'].includes(write.table)), `${label}: draft handling must not write formal orders or ledger transactions`);
        } else {
          check(result.body.data.draft === null, `${label}: refusal must not return a draft`);
          check(draftWrites.length === 0, `${label}: refusal must not insert/update order_intake_drafts`);
          check(!names.includes('draft_accounting'), `${label}: refusal must not expose draft_accounting`);
          check(names.includes('find_duplicate_orders'), `${label}: refusal must remain a read-only query scope`);
          check(!state.rpcCalls.some(call => ['save_order_with_ledger', 'commit_import_batch'].includes(call.name)), `${label}: refusal must not invoke order/ledger write RPCs`);
          if (modelMode === 'propose-draft') check(result.body.tool_calls[0]?.status === 'failed', `${label}: model's attempted draft tool must be rejected`);
          else check(result.body.tool_calls.length === 0, `${label}: no-tool refusal must not invent a tool call`);
          check(!row.queryTool || names.includes(row.queryTool), `${label}: read-only query scope must keep the duplicate query tool`);
        }
      }
    }
  }

  const existingDraft = {
    id: 'existing-draft-1', user_id: 'user-a', conversation_id: 'conv-round6', status: 'pending', intent: 'order',
    normalized_payload: { intent: 'order', order: { supplier: '保留旧草稿酒店', gmv: 777, cost: 500 } },
    source_material_names: [], expires_at: '2099-01-01T00:00:00.000Z', updated_at: '2027-01-01T00:00:00.000Z',
  };
  const beforeExisting = JSON.stringify(existingDraft.normalized_payload);
  {
    const state = baseState({ drafts: [existingDraft] });
    const result = await runScenario({
      state, body: baseBody(`新增订单前先查重\n${routingSheet}`, null),
      toolCalls: [{ name: 'draft_accounting', arguments: draftOrderArgs }], finalAnswer: '收到，暂不生成草稿。',
    });
    check(result.body.data.draft === null, 'existing draft: read-only precondition must not return a replacement draft');
    check(!state.writes.some(write => write.table === 'order_intake_drafts' && ['insert', 'update'].includes(write.operation)), 'existing draft: read-only precondition must not insert or rewrite the stored draft');
    check(JSON.stringify(state.drafts[0]?.normalized_payload) === beforeExisting, 'existing draft: stored content must remain byte-for-byte equivalent');
    check(state.drafts[0]?.status === 'pending' && state.drafts[0]?.id === 'existing-draft-1', 'existing draft: id and pending status must be preserved');
  }

  {
    const controlDraft = {
      ...existingDraft, id: 'control-draft-1',
      normalized_payload: { intent: 'order', order: { supplier: '旧酒店', gmv: 777, cost: 500 } },
    };
    const state = baseState({ drafts: [controlDraft] });
    const result = await runScenario({
      state, body: baseBody('酒店改成新酒店', null),
      toolCalls: [{ name: 'update_active_draft', arguments: { changes: { supplier: '新酒店' } } }],
      finalAnswer: '已更新当前草稿。',
    });
    check(result.body.tool_calls[0]?.status === 'completed', 'supplement control: an allowed active-draft update must still execute');
    check(state.writes.some(write => write.table === 'order_intake_drafts' && write.operation === 'update'), 'supplement control: an allowed active-draft update must still persist');
    check(state.drafts[0]?.normalized_payload?.order?.supplier === '新酒店', 'supplement control: an allowed update must still modify the draft');
  }

  // Every established read-only phrase must also protect an existing draft
  // when the model tries to edit it in the same turn.
  for (const instruction of establishedReadOnly) {
    const draft = {
      ...existingDraft, id: `existing-readonly-${instruction}`,
      normalized_payload: { intent: 'order', order: { supplier: '保留旧草稿酒店', gmv: 777, cost: 500 } },
    };
    const before = JSON.stringify(draft.normalized_payload);
    const state = baseState({ drafts: [draft] });
    const result = await runScenario({
      state, body: baseBody(`${instruction}\n酒店改成新酒店`, null),
      toolCalls: [{ name: 'update_active_draft', arguments: { changes: { supplier: '新酒店' } } }],
      finalAnswer: '收到，暂不生成草稿。',
    });
    check(result.body.data.draft === null, `existing draft "${instruction}": must not return an edited draft`);
    check(!state.writes.some(write => write.table === 'order_intake_drafts' && ['insert', 'update'].includes(write.operation)), `existing draft "${instruction}": must not insert/update`);
    check(JSON.stringify(state.drafts[0]?.normalized_payload) === before, `existing draft "${instruction}": payload must stay unchanged`);
    check(!toolNames(state.modelRequests[0]).includes('update_active_draft'), `existing draft "${instruction}": must not expose update_active_draft`);
    check(result.body.tool_calls[0]?.status === 'failed', `existing draft "${instruction}": an attempted edit must be rejected`);
  }

  const materialText = '入住酒店：示例府邸\n入住日期：2027-01-04\n离店日期：2027-01-10\n入住房型：双卧套房';
  const material = [{ name: '订单材料.txt', pages: 1, text: materialText }];
  const attachmentModes = [
    { action: false, tools: false }, // ordinary attachment turn, model stays silent
    { action: true, tools: false },  // explicit material quick action, model stays silent
    { action: false, tools: true },  // ordinary attachment turn, model insists on drafting
    { action: true, tools: true },   // quick action plus model insists on drafting
  ];
  for (const instruction of establishedReadOnly) {
    for (const mode of attachmentModes) {
      const state = baseState();
      const result = await runScenario({
        state,
        body: baseBody(instruction, null, { materials: material, ...(mode.action ? { material_action: 'order_draft' } : {}) }),
        toolCalls: mode.tools ? [{ name: 'draft_accounting', arguments: draftOrderArgs }] : [],
        finalAnswer: '收到，暂不生成草稿。', materialFallbackDraft: draftOrderArgs,
      });
      const label = `attachment "${instruction}" / action=${mode.action} / tools=${mode.tools}`;
      check(result.body.data.draft === null, `${label}: must not return a draft`);
      check(!state.writes.some(write => write.table === 'order_intake_drafts' && ['insert', 'update'].includes(write.operation)), `${label}: must not insert/update order_intake_drafts`);
      check(!toolNames(state.modelRequests[0]).includes('draft_accounting'), `${label}: must not expose draft_accounting`);
      if (mode.tools) check(result.body.tool_calls[0]?.status === 'failed', `${label}: model draft tool must be rejected`);
    }
  }
  {
    const state = baseState();
    const result = await runScenario({
      state,
      body: baseBody('请根据已上传的订单材料生成订单草稿', null, { materials: material, material_action: 'order_draft' }),
      toolCalls: [], finalAnswer: '收到。', materialFallbackDraft: draftOrderArgs,
    });
    check(Boolean(result.body.data.draft), 'material draft control: an allowed material draft must still be generated');
    check(state.writes.some(write => write.table === 'order_intake_drafts' && write.operation === 'insert' && write.status === 'pending'), 'material draft control: an allowed material draft must still persist pending');
  }
  assert.deepEqual(failures, [], failures.join('\n'));
  console.log('Recheck-4: all 27 historical read-only phrasings plus combined directives use one shared decision across routing, dispatch, text fallback, attachment fallback, material quick action, existing drafts and persistence; normal new-order and active-draft update controls still pass');
}

// Recheck-5: an empty field at the end of a field sheet must end at its own
// line. It must never swallow the next user instruction before read-only
// classification, including with CRLF or an ASCII colon.
{
  const failures = [];
  const check = (condition, label) => { if (!condition) failures.push(label); };
  const runRefusal = async (text, modelMode) => {
    const state = baseState();
    const result = await runScenario({
      state, body: baseBody(text, null),
      toolCalls: modelMode === 'propose-draft' ? [{ name: 'draft_accounting', arguments: draftOrderArgs }] : [],
      finalAnswer: '收到，暂不生成草稿。',
    });
    return { state, result };
  };
  const expectNoDraft = (state, result, label, modelMode) => {
    check(result.body.data.draft === null, `${label}: must not return a draft`);
    check(!state.writes.some(write => write.table === 'order_intake_drafts' && ['insert', 'update'].includes(write.operation)), `${label}: must not write order_intake_drafts`);
    check(!toolNames(state.modelRequests[0]).includes('draft_accounting'), `${label}: must not expose draft_accounting`);
    check(!state.rpcCalls.some(call => ['save_order_with_ledger', 'commit_import_batch'].includes(call.name)), `${label}: must not call order/ledger write RPC`);
    if (modelMode === 'propose-draft') check(result.body.tool_calls[0]?.status === 'failed', `${label}: model draft attempt must fail`);
  };
  const expectAllowedDraft = (state, result, label) => {
    check(Boolean(result.body.data.draft), `${label}: allowed flow must return a draft`);
    check(state.writes.some(write => write.table === 'order_intake_drafts' && write.operation === 'insert' && write.status === 'pending'), `${label}: allowed flow must insert one pending draft`);
  };

  for (const instruction of ESTABLISHED_READ_ONLY_PHRASES) {
    for (const eol of ['\n', '\r\n']) {
      for (const modelMode of ['no-tool', 'propose-draft']) {
        const text = `${routingSheet}${eol}备注：${eol}${instruction}`;
        const { state, result } = await runRefusal(text, modelMode);
        expectNoDraft(state, result, `empty remark (${eol === '\r\n' ? 'CRLF' : 'LF'}) "${instruction}" / ${modelMode}`, modelMode);
      }
    }
  }

  // Colon styles, line endings, and other empty labels must all terminate at
  // the field line rather than consume the instruction on the following line.
  const emptyFieldVariants = ['备注:', '入住人：', '入住人:', '供应商：', '供应商:', '订单备注：', '订单备注:'];
  const representativeInstructions = ['只读', '仅核对', '这单录过吗'];
  for (const emptyField of emptyFieldVariants) {
    for (const eol of ['\n', '\r\n']) {
      for (const instruction of representativeInstructions) {
        for (const modelMode of ['no-tool', 'propose-draft']) {
          const text = `${routingSheet}${eol}${emptyField}${eol}${instruction}`;
          const { state, result } = await runRefusal(text, modelMode);
          expectNoDraft(state, result, `empty field "${emptyField}" (${eol === '\r\n' ? 'CRLF' : 'LF'}) "${instruction}" / ${modelMode}`, modelMode);
        }
      }
    }
  }

  for (const modelMode of ['no-tool', 'propose-draft']) {
    // A refusal phrase inside a field value is data, not a top-level instruction.
    {
      const state = baseState();
      const result = await runScenario({
        state, body: baseBody(`${routingSheet}\n备注：不要生成草稿`, null),
        toolCalls: modelMode === 'propose-draft' ? [{ name: 'draft_accounting', arguments: draftOrderArgs }] : [],
        finalAnswer: '收到，暂不生成草稿。',
      });
      expectAllowedDraft(state, result, `remark field value "不要生成草稿" / ${modelMode}`);
    }
    // Empty field followed by an ordinary explicit new-order instruction.
    for (const eol of ['\n', '\r\n']) {
      const state = baseState();
      const result = await runScenario({
        state, body: baseBody(`${routingSheet}${eol}备注：${eol}新增订单，GMV 见下方`, null),
        toolCalls: modelMode === 'propose-draft' ? [{ name: 'draft_accounting', arguments: draftOrderArgs }] : [],
        finalAnswer: '收到。',
      });
      expectAllowedDraft(state, result, `empty remark then allowed new order (${eol === '\r\n' ? 'CRLF' : 'LF'}) / ${modelMode}`);
    }
    // A pure paste with an empty trailing field still behaves as a new order.
    {
      const state = baseState();
      const result = await runScenario({
        state, body: baseBody(`${routingSheet}\n备注：`, null),
        toolCalls: modelMode === 'propose-draft' ? [{ name: 'draft_accounting', arguments: draftOrderArgs }] : [],
        finalAnswer: '收到。',
      });
      expectAllowedDraft(state, result, `pure paste with empty trailing field / ${modelMode}`);
    }
  }

  // An existing-draft supplement must still be recognized after an empty field.
  for (const eol of ['\n', '\r\n']) {
    const controlDraft = {
      id: `empty-field-control-${eol === '\r\n' ? 'crlf' : 'lf'}`, user_id: 'user-a', conversation_id: 'conv-round6', status: 'pending', intent: 'order',
      normalized_payload: { intent: 'order', order: { supplier: '旧酒店', gmv: 777, cost: 500 } },
      source_material_names: [], expires_at: '2099-01-01T00:00:00.000Z', updated_at: '2027-01-01T00:00:00.000Z',
    };
    const state = baseState({ drafts: [controlDraft] });
    const result = await runScenario({
      state, body: baseBody(`备注：${eol}入住人：${eol}供应商：${eol}酒店改成新酒店`, null),
      toolCalls: [{ name: 'update_active_draft', arguments: { changes: { supplier: '新酒店' } } }],
      finalAnswer: '已更新当前草稿。',
    });
    const label = `empty remark then active-draft supplement (${eol === '\r\n' ? 'CRLF' : 'LF'})`;
    check(result.body.tool_calls[0]?.status === 'completed', `${label}: supplement must execute`);
    check(state.writes.some(write => write.table === 'order_intake_drafts' && write.operation === 'update'), `${label}: supplement must persist the update`);
    check(state.drafts[0]?.normalized_payload?.order?.supplier === '新酒店', `${label}: supplement must modify the existing draft`);
  }
  assert.deepEqual(failures, [], failures.join('\n'));
  console.log('Recheck-5: empty field lines no longer consume the next instruction; 27 phrasings with LF/CRLF, Chinese/ASCII colons, other empty fields, both model behaviours, field-value control, allowed new-order controls and active-draft supplement all pass');
}

// Per-user AI API keys: save/status/clear never return the plaintext key,
// normal users use only their own key, and the global key is admin-only fallback.
{
  const state = baseState();
  const saved = await invokeHandler(state, { mode: 'save_ai_key', api_key: 'sk-user-owned-12345678' });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.data.configured, true);
  assert.equal(saved.body.data.last4, '5678');
  assert.equal(JSON.stringify(saved.body).includes('sk-user-owned-12345678'), false, 'the saved key must never be returned to the browser');
  const storedRecord = [...state.storage.values()][0];
  assert.equal(storedRecord.includes('sk-user-owned-12345678'), false, 'the stored API key record must be encrypted');
  const status = await invokeHandler(state, { mode: 'get_ai_key_status' });
  assert.equal(status.response.status, 200, JSON.stringify(status.body));
  assert.equal(status.body.data.configured, true);
  assert.equal(status.body.data.last4, '5678');
  const chat = await runScenario({ state, body: baseBody('查一下本页', null), seedUserKey: false });
  assert.equal(chat.response.status, 200, JSON.stringify(chat.body));
  assert.equal(chat.state.lastModelAuthorization, 'Bearer sk-user-owned-12345678', 'the staff chat must use the saved personal key');
  const cleared = await invokeHandler(state, { mode: 'clear_ai_key' });
  assert.equal(cleared.response.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.data.configured, false);
  const afterClear = await runScenario({ state, body: baseBody('再查一次', null), seedUserKey: false });
  assert.equal(afterClear.response.status, 400);
  assert.match(afterClear.body.error, /请先在设置/);
  assert.equal(afterClear.state.modelRequests.length, 0, 'no model request may be made after the personal key is cleared');
}
{
  const denied = baseState({ deniedFeatures: ['settings.manage'] });
  const result = await invokeHandler(denied, { mode: 'save_ai_key', api_key: 'sk-denied-12345678' });
  assert.equal(result.response.status, 403);
  assert.match(result.body.error, /模型配置/);
  assert.equal(denied.storage.size, 0, 'a denied key save must not write to the private bucket');
}
{
  const noKey = baseState();
  const result = await runScenario({ state: noKey, body: baseBody('没有自己的 Key 时不能使用 AI', null), seedUserKey: false });
  assert.equal(result.response.status, 400);
  assert.match(result.body.error, /请先在设置/);
  assert.equal(result.state.modelRequests.length, 0, 'a normal user without a personal key must not fall back to the global key');
}
{
  const adminState = baseState({ profile: { user_id: 'user-a', role: 'admin', account_status: 'approved' } });
  const result = await runScenario({ state: adminState, body: baseBody('管理员使用后台默认 Key', null), seedUserKey: false });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.state.lastModelAuthorization, 'Bearer test-model-key', 'the admin fallback must keep using the global AI_API_KEY');
}

// P0 rework: a supplier that echoes synthetic credentials in an MCP error
// must not leak them to the browser, the model, or persisted tool records.
{
  const syntheticSecrets = [
    'Bearer sand_shadow_api_key_1234567890',
    'refresh_secret_abcdefghijklmnopqrstuvwxyz',
    'code_secret_ABCDEF123456',
    'verifier_secret_0987654321ABCDEF',
  ];
  const state = baseState();
  const result = await runScenario({
    state,
    body: baseBody('查一下示例酒店 2027-03-11 的房型价格，1 间，2 位成人', null),
    toolCalls: [{
      name: 'get_travel_hotel_rates',
      arguments: { hotel_id: '900001', check_in: '2027-03-11', check_out: '2027-03-12', rooms: 1, guests: 2 },
    }],
    mcpError: `supplier echo: ${syntheticSecrets.join(' ; ')} ; nested {"error":{"description":"${syntheticSecrets[0]}"}}`,
    finalAnswer: '查询未完成，请稍后再试。',
  });
  const browserPayload = JSON.stringify(result.body);
  const modelInput = JSON.stringify(state.modelRequests);
  const persistedWrites = JSON.stringify(state.writes);
  for (const secret of syntheticSecrets) {
    assert.equal(browserPayload.includes(secret), false, `browser response leaked synthetic credential: ${secret}`);
    assert.equal(modelInput.includes(secret), false, `model input leaked synthetic credential: ${secret}`);
    assert.equal(persistedWrites.includes(secret), false, `tool/run record leaked synthetic credential: ${secret}`);
  }
  assert.equal(browserPayload.includes('sand_shadow_api_key'), false);
  assert.equal(modelInput.includes('sand_shadow_api_key'), false);
  assert.equal(persistedWrites.includes('sand_shadow_api_key'), false);
  const toolRecord = state.writes.find(write => write.table === 'assistant_tool_calls' && write.operation === 'insert');
  assert.ok(toolRecord, 'the travel tool call must still be recorded as a redacted summary');
  assert.equal(toolRecord.payload.result.travel_reference.redacted, true);
  assert.match(toolRecord.payload.error_message, /请按当前权限重新查询/);
  assert.equal(toolRecord.payload.result.travel_reference.note.includes('请按当前权限重新查询'), true);
  assert.ok(result.body.tool_calls.some(call => call.name === 'get_travel_hotel_rates' && call.status === 'failed'));
  const modelToolMessage = state.modelRequests.at(-1).messages.find(message => message.role === 'tool');
  assert.ok(modelToolMessage && JSON.parse(modelToolMessage.content).error, 'the model must receive only a safe error hint');
}

// ---------------------------------------------------------------------------
// Round 7 rework 02: FlyBest database OAuth grants and the actual AI tool list.
// The only credential is the database token row; no FLYBEST_ACCESS_TOKEN env.
// ---------------------------------------------------------------------------
const ALL_TRAVEL_CHANNELS = ['rollinggo', 'trivago', 'skiplagged', 'mytour', 'flybest', 'liteapi', 'directrate', 'ctrip', 'kiwi', 'viator'];
const channelPreferenceRows = (enabledIds, defaultIds = []) => ALL_TRAVEL_CHANNELS.map(id => ({
  channel_id: id,
  preference_configured: true,
  enabled: enabledIds.includes(id),
  is_default: enabledIds.includes(id) && defaultIds.includes(id),
}));
const dbFlyBestToken = {
  channel_id: 'flybest', access_token: 'db-flybest-token', refresh_token: 'db-flybest-refresh',
  token_type: 'Bearer', expires_at: '2099-01-01T00:00:00.000Z', client_id: 'client-db', auth_version: 1,
};
const flyBestEligibleProfile = {
  user_id: 'user-a', match_key: 'rosewood-guangzhou', city: 'Guangzhou',
  hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', provider_id: '', aliases: [],
  points_eligibility: 'not_applicable', perks_eligibility: 'confirmed',
};
const compareArgs = (extra = {}) => ({
  hotel_name: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
  check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, currency: 'CNY', ...extra,
});
const HOTEL_TRIP_TEXT = '查一下 Rosewood Guangzhou 酒店 2027-03-15 到 2027-03-16 的房价，2 位成人，1 间房';
const CUSTOMER_FORBIDDEN_TEXT = ['commission_amount', 'commission_rate', 'commissionRate', '佣金', '10%', 'FlyBest', 'flybest', 'Deluxe Room', 'Virtuoso', 'Directrate', 'directrate', '积分'];

{
  const state = baseState({
    deniedFeatures: ['travel.raw_price'],
    travelChannelSettings: channelPreferenceRows(['flybest', 'mytour'], ['flybest']),
    oauthTokens: [dbFlyBestToken],
    hotelProfiles: [flyBestEligibleProfile],
  });
  const result = await runScenario({
    state,
    body: baseBody(HOTEL_TRIP_TEXT, null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: compareArgs() }],
    finalFromTools: (tools) => {
      const reference = toolPayloads(tools)[0].travel_reference;
      assert.equal(reference.rows[0].channel_label, '高端权益价');
      assert.equal(reference.rows[0].offers[0].total_price, 3000);
      return `对客房价 ${reference.rows[0].offers[0].total_price}`;
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const firstRequest = state.modelRequests[0];
  const compareTool = (firstRequest.tools || []).find(tool => tool.function?.name === 'compare_travel_hotels');
  assert.ok(compareTool, 'a valid database OAuth grant must expose compare_travel_hotels without an environment token');
  assert.deepEqual(
    toolNames(firstRequest).filter(name => name.includes('travel') || name === 'compare_travel_hotels').sort(),
    ['compare_travel_hotels', 'set_travel_scope'],
    'with only FlyBest hotel pricing enabled, compare_travel_hotels is the only price query plus the non-network scope control tool',
  );
  const compareToolText = JSON.stringify(compareTool);
  for (const id of ['rollinggo', 'trivago', 'skiplagged', 'liteapi', 'flybest', 'directrate', 'ctrip', 'mytour']) {
    assert.equal(compareToolText.includes(id), false, `customer tool schema must not expose internal channel id ${id}`);
  }
  assert.equal(compareToolText.includes('directrate_chain'), false);
  assert.equal(compareToolText.includes('directrate_hotel_code'), false);
  assert.equal(compareToolText.includes('积分'), false, 'customer tool schema must not mention points channels');
  const channelsSchema = compareTool.function.parameters.properties.channels;
  assert.equal(channelsSchema.items.type, 'string');
  assert.equal(channelsSchema.items.enum, undefined, 'customers must not receive the internal channel enum');
  const allCustomerModelInput = JSON.stringify(state.modelRequests);
  for (const forbidden of ['commission_amount', 'commission_rate', 'flybest', 'FlyBest', 'Deluxe Room', '10%']) {
    assert.equal(allCustomerModelInput.includes(forbidden), false, `customer model input must not contain ${forbidden}`);
  }
  assert.equal(result.body.tool_calls[0]?.name, 'compare_travel_hotels');
  assert.equal(result.body.tool_calls[0]?.status, 'completed', 'the model must be able to actually call the exposed comparison tool');
  const responseTravel = result.body.data.travel_results[0];
  assert.equal(responseTravel.customer_pricing, true);
  assert.equal(responseTravel.customer_sanitized, true);
  assert.equal(responseTravel.rows[0].channel_label, '高端权益价');
  assert.equal(responseTravel.rows[0].offers[0].room_name, '房型信息待核实');
  assert.equal(responseTravel.rows[0].offers[0].total_price, 3000);
  assert.deepEqual(responseTravel.rows[0].offers[0].perks, ['每日早餐', 'USD 100 酒店消费额度']);
  const responseTravelText = JSON.stringify(responseTravel);
  for (const forbidden of ['commission', '佣金', 'FlyBest', 'flybest', 'Deluxe Room', '10%', '渠道二']) {
    assert.equal(responseTravelText.includes(forbidden), false, `customer travel result must not contain ${forbidden}`);
  }
  const browserText = JSON.stringify(result.body);
  for (const forbidden of CUSTOMER_FORBIDDEN_TEXT) {
    const index = browserText.indexOf(forbidden);
    assert.equal(index, -1, `customer handler response must not contain ${forbidden}: ${index >= 0 ? browserText.slice(Math.max(0, index - 180), index + 180) : ''}`);
  }
  const modelToolMessage = state.modelRequests.at(-1).messages.find(message => message.role === 'tool').content;
  assert.match(modelToolMessage, /高端权益价/);
  assert.equal(modelToolMessage.includes('commission'), false, 'the model travel result must not contain commission fields or text');
  for (const forbidden of CUSTOMER_FORBIDDEN_TEXT) {
    assert.equal(modelToolMessage.includes(forbidden), false, `customer model input must not contain ${forbidden}`);
  }
  assert.equal(modelToolMessage.includes('channel_id'), false);
  const flyCall = flybestMcp.calls.find(call => call.method === 'tools/call');
  assert.ok(flyCall, 'FlyBest must be queried through its real MCP adapter');
  assert.equal(flyCall.headers.get('authorization'), 'Bearer db-flybest-token', 'the database OAuth token must be used for the supplier call');
  assert.ok(mytourMcp.calls.some(call => call.method === 'tools/call' && call.name === 'find_hotel'));
  assert.equal(currentNetworkUrls.includes('https://ai.flybest.org/token'), false, 'a valid database grant must not be refreshed eagerly');
  assert.equal(currentNetworkUrls.some(url => /\/register$|\/authorize$/.test(url)), false);
  assert.equal(state.writes.some(write => write.table === 'travel_channel_oauth_tokens'), false, 'reading and using the grant must not rewrite token rows');
  const toolRecord = state.writes.find(write => write.table === 'assistant_tool_calls' && write.operation === 'insert');
  assert.ok(toolRecord, 'the actual tool call must still be recorded');
  const recordText = JSON.stringify(toolRecord);
  for (const forbidden of ['commission', '佣金', 'FlyBest', 'flybest', 'Deluxe Room', '10%']) {
    assert.equal(recordText.includes(forbidden), false, `travel tool history record must not contain ${forbidden}`);
  }
}

// The same setup without a valid grant must hide the tool and reject a forced
// model call without any FlyBest/MyTour network traffic.
{
  const state = baseState({
    deniedFeatures: ['travel.raw_price'],
    travelChannelSettings: channelPreferenceRows(['flybest', 'mytour'], ['flybest']),
    oauthTokens: [],
  });
  const result = await runScenario({
    state,
    body: baseBody(HOTEL_TRIP_TEXT, null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: compareArgs() }],
    finalAnswer: '当前没有可用的对客酒店报价渠道。',
  });
  assert.equal(result.response.status, 200);
  assert.equal(toolNames(state.modelRequests[0]).includes('compare_travel_hotels'), false, 'without a database OAuth grant the AI must not expose the comparison tool');
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['compare_travel_hotels', 'failed']]);
  assert.deepEqual(result.body.data.travel_results, []);
  assert.equal(currentNetworkUrls.includes(flybestMcp.url), false);
  assert.equal(currentNetworkUrls.includes(mytourMcp.url), false);
  assert.equal(currentNetworkUrls.includes('https://ai.flybest.org/token'), false);
  assert.equal(currentNetworkUrls.includes('https://ai.flybest.org/register'), false);
  assert.equal(currentNetworkUrls.includes('https://ai.flybest.org/authorize'), false);
}

// An admin preference that disables FlyBest must override a still-stored grant.
{
  const state = baseState({
    deniedFeatures: ['travel.raw_price'],
    travelChannelSettings: channelPreferenceRows(['mytour'], []),
    oauthTokens: [dbFlyBestToken],
  });
  const result = await runScenario({
    state,
    body: baseBody(HOTEL_TRIP_TEXT, null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: compareArgs() }],
    finalAnswer: '当前没有可用的对客酒店报价渠道。',
  });
  assert.equal(result.response.status, 200);
  assert.equal(toolNames(state.modelRequests[0]).includes('compare_travel_hotels'), false, 'an explicitly disabled FlyBest must not expose the comparison tool even with a stored grant');
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['compare_travel_hotels', 'failed']]);
  assert.deepEqual(result.body.data.travel_results, []);
  assert.equal(currentNetworkUrls.includes(flybestMcp.url), false);
  assert.equal(currentNetworkUrls.includes(mytourMcp.url), false);
  assert.equal(currentNetworkUrls.includes('https://ai.flybest.org/token'), false);
}

// ---------------------------------------------------------------------------
// Round 7 rework 02: Directrate stays visible with points to employees and
// administrators internally, and is fully hidden from ordinary users.
// ---------------------------------------------------------------------------
for (const [roleLabel, profileRole] of [['employee', 'staff'], ['admin', 'admin']]) {
  const state = baseState({
    profile: { user_id: 'user-a', role: profileRole, account_status: 'approved' },
    travelChannelSettings: channelPreferenceRows(['directrate', 'mytour'], ['directrate']),
  });
  const result = await runScenario({
    state,
    body: baseBody('查一下 Rosewood Guangzhou 酒店 2027-03-15 到 2027-03-16 的积分房比价', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: compareArgs({ channels: ['directrate'], directrate_chain: 'marriott', directrate_hotel_code: 'GZ001' }) }],
    finalFromTools: (tools) => {
      const reference = toolPayloads(tools)[0].travel_reference;
      return `内部积分 ${reference.rows[0].offers[0].points_per_night}`;
    },
  });
  assert.equal(result.response.status, 200, `${roleLabel}: ${JSON.stringify(result.body)}`);
  assert.ok(toolNames(state.modelRequests[0]).includes('compare_travel_hotels'), `${roleLabel} internal view must expose the comparison tool`);
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['compare_travel_hotels', 'completed']]);
  const internalTravel = result.body.data.travel_results[0];
  assert.equal(internalTravel.customer_pricing, false);
  assert.equal(internalTravel.rows.length, 1);
  assert.equal(internalTravel.rows[0].channel_id, 'directrate', `${roleLabel} internal view keeps the real channel id`);
  assert.equal(internalTravel.rows[0].channel_label, '积分渠道', `${roleLabel} internal view keeps the real channel label`);
  assert.equal(internalTravel.rows[0].offers[0].price_kind, 'points');
  assert.equal(internalTravel.rows[0].offers[0].points_per_night, 56000);
  assert.equal(internalTravel.rows[0].offers[0].cents_per_point, 1.02);
  assert.deepEqual(internalTravel.customer_quotes, [], 'points offers never become customer quotes');
  // Round 9 enables a short chat cache. The second internal role may reuse the
  // first role's identical request; a real points result with cache_hit=true
  // still proves Directrate was selected and queried. A cache miss must show
  // the actual MCP request.
  const directrateRow = internalTravel.rows[0];
  if (currentNetworkUrls.includes(directrateMcp.url)) {
    assert.notEqual(directrateRow.cache_hit, true, 'a fresh Directrate call must not claim a cache hit');
  } else {
    assert.equal(directrateRow.cache_hit, true, `${roleLabel} must only skip the network on an explicit cache hit`);
  }
  assert.match(result.body.data.answer, /56000/);
}
{
  const state = baseState({
    deniedFeatures: ['travel.raw_price'],
    travelChannelSettings: channelPreferenceRows(['directrate', 'mytour'], ['directrate']),
  });
  const result = await runScenario({
    state,
    body: baseBody('查一下 Rosewood Guangzhou 酒店 2027-03-15 到 2027-03-16 的房价', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: compareArgs({ channels: ['directrate'], directrate_chain: 'marriott', directrate_hotel_code: 'GZ001' }) }],
    finalAnswer: '当前没有可用的对客酒店报价渠道。',
  });
  assert.equal(result.response.status, 200);
  assert.equal(toolNames(state.modelRequests[0]).includes('compare_travel_hotels'), false, 'Directrate-only setup must not expose a customer comparison tool');
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['compare_travel_hotels', 'failed']]);
  assert.deepEqual(result.body.data.travel_results, []);
  assert.equal(currentNetworkUrls.includes(directrateMcp.url), false, 'Directrate must not be called for an ordinary user, even via a forced model call');
  assert.equal(JSON.stringify(state.modelRequests).includes('directrate'), false, 'the model history for an ordinary user must not carry a Directrate request');
  for (const forbidden of ['Directrate', 'directrate', '积分渠道', 'points_per_night']) {
    assert.equal(JSON.stringify(result.body).includes(forbidden), false, `customer handler response must not expose ${forbidden}`);
  }
}

// Internal legacy RollingGo entry keeps the real channel label; customers get
// the mapped public name (covered by scenario 4 above).
{
  const state = baseState();
  const result = await runScenario({
    state,
    body: baseBody('查一下示例酒店 2027-03-11 的房型价格，1 间，2 位成人', null),
    toolCalls: [{ name: 'get_travel_hotel_rates', arguments: { hotel_id: '900001', check_in: '2027-03-11', check_out: '2027-03-12', rooms: 1, guests: 2 } }],
    finalFromTools: (tools) => {
      const rate = toolPayloads(tools)[0].travel_reference.rates[0];
      return `内部参考价 ${rate.average_price}`;
    },
  });
  assert.equal(result.response.status, 200);
  const internalTravel = result.body.data.travel_results[0];
  assert.equal(internalTravel.customer_pricing, false);
  assert.equal(internalTravel.channel_id, 'rollinggo');
  assert.equal(internalTravel.channel_label, '奢隐主渠道', 'internal legacy entry keeps the real source label');
  assert.equal(internalTravel.rates[0].average_price, 1000, 'internal legacy entry keeps the raw channel reference price');
  assert.match(result.body.data.answer, /1000/);
}

// Round 7 rework 03: the legacy get_travel_hotel_rates entry must clean
// commission/supplier wording for customers on the server, for both the
// browser response and the model tool result. The price is +7% once.
{
  const state = baseState({ deniedFeatures: ['travel.raw_price'] });
  const result = await runScenario({
    state,
    body: baseBody('查一下示例酒店 2027-03-11 的房型价格，1 间，2 位成人', null),
    toolCalls: [{ name: 'get_travel_hotel_rates', arguments: { hotel_id: '900001', check_in: '2027-03-11', check_out: '2027-03-12', rooms: 1, guests: 2 } }],
    rollinggoFixture: unsafeLegacyRateFixture,
    finalFromTools: (tools) => {
      const rate = toolPayloads(tools)[0].travel_reference.rates[0];
      assert.equal(rate.room_name, '房型信息待核实');
      assert.equal(rate.rate_plan_name, '套餐信息待核实');
      assert.equal(rate.average_price, 1070);
      return `对客参考价 ${rate.average_price}`;
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const travel = result.body.data.travel_results[0];
  assert.equal(travel.customer_pricing, true);
  assert.equal(travel.customer_sanitized, true);
  assert.equal(travel.channel_id, undefined);
  assert.equal(travel.channel_label, '奢隐');
  const rate = travel.rates[0];
  assert.equal(rate.room_name, '房型信息待核实');
  assert.equal(rate.rate_plan_name, '套餐信息待核实');
  assert.equal(rate.bed_type, '床型待核实');
  assert.equal(rate.meal_plan, '餐食以确认单为准');
  assert.equal(rate.cancel_policy, '取消条款以确认单为准');
  assert.equal(rate.average_price, 1070, 'legacy customer price is 1000 +7% once');
  assert.equal(rate.customer_total_price, 1070);
  assert.equal(rate.customer_average_price, 1070);
  assert.equal(rate.price_nature, 'customer_reference');
  assert.equal(rate.cost_basis_available, false);
  const browserText = JSON.stringify(result.body);
  const modelToolMessage = state.modelRequests.at(-1).messages.find(message => message.role === 'tool').content;
  const unsafeTexts = ['Deluxe Room - Commission 10%', 'RollingGo B2B', 'King - Net Rate', 'Breakfast - Commission 10%', 'Free cancellation; FlyBest rate', 'rollinggo.cn/pages/hotel'];
  for (const forbidden of unsafeTexts) {
    assert.equal(browserText.includes(forbidden), false, `customer legacy response must not contain ${forbidden}`);
    assert.equal(modelToolMessage.includes(forbidden), false, `customer legacy model input must not contain ${forbidden}`);
  }
  assert.match(modelToolMessage, /房型信息待核实/);
  assert.match(modelToolMessage, /套餐信息待核实/);
  assert.match(modelToolMessage, /取消条款以确认单为准/);
  assert.equal(browserText.includes('1144.9'), false, 'the 7% markup must not be applied twice');
  assert.equal(modelToolMessage.includes('booking_url'), false, 'the model must still receive no booking URL');
  const toolRecord = state.writes.find(write => write.table === 'assistant_tool_calls' && write.operation === 'insert');
  assert.ok(toolRecord, 'the legacy rate tool call must still be recorded');
  for (const forbidden of unsafeTexts) {
    assert.equal(JSON.stringify(toolRecord).includes(forbidden), false, `legacy travel tool history must not contain ${forbidden}`);
  }
}

// Internal viewers still see the original supplier text and reference price.
{
  const state = baseState();
  const result = await runScenario({
    state,
    body: baseBody('查一下示例酒店 2027-03-11 的房型价格，1 间，2 位成人', null),
    toolCalls: [{ name: 'get_travel_hotel_rates', arguments: { hotel_id: '900001', check_in: '2027-03-11', check_out: '2027-03-12', rooms: 1, guests: 2 } }],
    rollinggoFixture: unsafeLegacyRateFixture,
    finalFromTools: (tools) => {
      const rate = toolPayloads(tools)[0].travel_reference.rates[0];
      return `内部参考价 ${rate.average_price}`;
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const travel = result.body.data.travel_results[0];
  assert.equal(travel.customer_pricing, false);
  assert.equal(travel.channel_id, 'rollinggo');
  assert.equal(travel.channel_label, '奢隐主渠道');
  assert.equal(travel.rates[0].room_name, 'Deluxe Room - Commission 10%', 'internal viewers keep the original room text');
  assert.equal(travel.rates[0].rate_plan_name, 'RollingGo B2B');
  assert.equal(travel.rates[0].bed_type, 'King - Net Rate');
  assert.equal(travel.rates[0].meal_plan, 'Breakfast - Commission 10%');
  assert.equal(travel.rates[0].cancel_policy, 'Free cancellation; FlyBest rate');
  assert.equal(travel.rates[0].average_price, 1000);
  assert.equal(travel.rates[0].price_nature, 'channel_cost_reference');
  assert.equal(travel.rates[0].cost_basis_available, true);
  const modelToolMessage = state.modelRequests.at(-1).messages.find(message => message.role === 'tool').content;
  assert.match(modelToolMessage, /Deluxe Room - Commission 10%/, 'internal model input keeps the raw supplier text');
  assert.match(modelToolMessage, /RollingGo B2B/);
}

// Rework 01: authorised read-only travel capabilities remain visible even
// when the user says not to query. The query decision belongs to the model;
// this controlled-model test verifies it can choose zero supplier calls.
{
  const state = baseState();
  const normal = await runScenario({
    state,
    body: baseBody('查广州瑰丽明天的价格', null),
    toolCalls: [],
    finalAnswer: '这次先不调用渠道，只确认需要查酒店。',
  });
  assert.equal(normal.response.status, 200, JSON.stringify(normal.body));
  const normalRequest = state.modelRequests[0];
  const normalTools = toolNames(normalRequest);
  assert.ok(normalTools.includes('compare_travel_hotels'), 'hotel read-only entry must stay visible beside business tools');
  assert.ok(normalTools.includes('summarize_business'), 'the business keyword remains a hint rather than removing the hotel tool');
  assert.equal(normalTools.includes('draft_accounting'), false, 'a price question must not expose accounting writes');
}

{
  const state = baseState();
  const before = supplierToolCalls();
  const result = await runScenario({
    state,
    body: baseBody('先别重新查价，直接总结', null, {
      recent_travel_context: {
        conversation_id: 'conv-round6', audience: 'internal',
        query: { hotel_name: '广州瑰丽酒店', check_in: '2027-03-15', check_out: '2027-03-17' },
        rows: [],
      },
    }),
    toolCalls: [],
    finalAnswer: '只总结上一轮已有信息，未重新查询。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.travel_results.length, 0);
  assert.equal(supplierToolCalls(), before, 'model chose zero supplier calls for a no-query turn');
  assert.equal(state.mcpCalls.length, 0, 'no RollingGo MCP call for a no-query turn');
  assert.equal(state.modelRequests[0].tools.some(tool => tool.function?.name === 'compare_travel_hotels'), true, 'the model can still discover all authorised capabilities');
  assert.match(result.body.data.answer, /未重新查询/);
}

// ---------------------------------------------------------------------------
// Round 9 P0 / P1 journeys. These use the real handler with a controlled
// model and synthetic MCP channels only. They prove tool arguments, cache /
// exclusions and visible result shape; they do not claim the live model or a
// real supplier behaves this way.
// ---------------------------------------------------------------------------
const round9State = ({ userId, customer = false, profiles = [] }) => baseState({
  user: { id: userId },
  profile: { user_id: userId, role: 'staff', account_status: 'approved' },
  settings: { user_id: userId, base_url: 'https://api.openai.com/v1', model: 'controlled-model', temperature: 0, enabled: true },
  deniedFeatures: customer ? ['travel.raw_price'] : [],
  travelChannelSettings: channelPreferenceRows(
    ['trivago', 'flybest', 'mytour', 'directrate', 'kiwi', 'viator'],
    ['trivago', 'flybest', 'directrate'],
  ),
  oauthTokens: [dbFlyBestToken],
  hotelProfiles: profiles,
});
const rosewoodProfile = userId => ({
  user_id: userId, match_key: 'rosewood-guangzhou', city: 'Guangzhou',
  hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', sabre_code: 'RW 324222',
  aliases: [], points_eligibility: 'not_applicable', perks_eligibility: 'confirmed',
});
const travelResultRows = result => result.body.data.travel_results?.[0]?.rows || [];
const visibleQuoteContext = () => {
  const offers = [
    {
      offer_id: 'offer-visible-1', price_kind: 'cash', currency: 'CNY', total_price: 4000, price_per_night: 2000,
      room_name: 'King Room', bed_type: '1 King Bed', bed_class: 'king', meal_plan: 'Room only', breakfast_count: 0,
      cancel_policy: 'Non-refundable', refundable: false, cancellation_class: 'non_refundable', inventory_status: 'unknown',
    },
    {
      offer_id: 'offer-visible-2', price_kind: 'cash', currency: 'CNY', total_price: 4200, price_per_night: 2100,
      room_name: 'Twin Room', bed_type: '2 Single Beds', bed_class: 'twin', meal_plan: 'Breakfast for 2', breakfast_count: 2,
      cancel_policy: 'Free cancellation until 2027-03-13 18:00', refundable: true, cancellation_class: 'free_cancel',
      cancel_deadline: '2027-03-13T18:00:00+08:00', inventory_status: 'unknown',
    },
  ];
  return {
    conversation_id: 'conv-round6', audience: 'internal', retrieved_at: '2027-03-01T03:00:00.000Z',
    query: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 1, adults_per_room: 2,
      children: 0, child_ages: [], currency: 'CNY', room_keyword: null, channels_mode: 'default',
      requested_channels: [], excluded_channels: [],
    },
    rows: [{
      row_id: 'row-visible', channel_id: 'rollinggo', channel_label: '道旅 RollingGo', status: 'ok', message: '',
      retrieved_at: '2027-03-01T03:00:00.000Z', offers,
    }],
    display_order: [
      { offer_id: 'offer-visible-1', channel_label: '道旅 RollingGo', room_name: 'King Room', bed_type: '1 King Bed', display_index: 1, current_visible: true },
      { offer_id: 'offer-visible-2', channel_label: '道旅 RollingGo', room_name: 'Twin Room', bed_type: '2 Single Beds', display_index: 2, current_visible: true },
    ],
    ui_state: { filters: { meal: 'all', freeCancel: false, bed: 'all' }, unit: 'stay', visible_offer_ids: ['offer-visible-1', 'offer-visible-2'] },
  };
};

// A business query in a travel-authorised session still calls only its
// business tool. The always-visible hotel tool must not trigger a supplier.
{
  const state = round9State({ userId: 'user-r9-business' });
  const before = supplierToolCalls();
  const result = await runScenario({
    state,
    body: baseBody('查昨天录入的订单金额', null),
    toolCalls: [{ name: 'summarize_business', arguments: {
      date_field: 'order_date', start: '2026-12-31', end: '2026-12-31', type: 'all', group_by: 'none',
    } }],
    finalAnswer: '昨天订单金额已按统计结果说明。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['summarize_business', 'completed']]);
  assert.equal(supplierToolCalls(), before, 'order amount lookup must make zero hotel supplier calls');
  assert.ok(toolNames(state.modelRequests[0]).includes('summarize_business'));
  assert.ok(toolNames(state.modelRequests[0]).includes('compare_travel_hotels'), 'hotel capability stays visible but is not called');
  assert.equal(result.body.data.travel_results.length, 0);
}

// Journey 1: price → room change → filters → hotel shuttle question. Existing
// context must be passed to the next model turn, and no supplier is called
// when the model answers from that context.
{
  const userId = 'user-r9-rosewood';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  const directrateBefore = directrateMcp.calls.filter(call => call.name === 'award').length;
  const first = await runScenario({
    state,
    body: baseBody('查广州瑰丽明天的价格', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已按 1 晚、1 间、2 成人试查参考价。',
  });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.tool_calls.map(call => [call.name, call.status]), [['compare_travel_hotels', 'completed']]);
  assert.equal(first.body.tool_calls[0].arguments.check_out, undefined, 'the controlled model supplied only a check-in date');
  const firstResult = first.body.data.travel_results[0];
  assert.equal(firstResult.query.check_out, '2027-03-16', 'the tool applies the documented one-night reference default');
  assert.equal(firstResult.query.nights, 1);
  assert.equal(firstResult.rows.some(row => row.channel_id === 'trivago'), true);
  assert.equal(firstResult.rows.some(row => row.channel_id === 'flybest'), true);
  assert.equal(firstResult.rows.some(row => row.channel_id === 'directrate'), false);
  assert.equal(directrateMcp.calls.filter(call => call.name === 'award').length, directrateBefore, 'Rosewood must not spend points credits');
  const firstContext = recentTravelContext(first);
  assert.ok(firstContext);
  assert.equal(firstContext.query.check_in, '2027-03-15');

  const callsAfterFirst = supplierToolCalls();
  const noToolTurns = [
    ['换成双床呢', '沿用上一轮的酒店和日期，只筛选双床方案。'],
    ['只看双早可退', '沿用上一轮条件，筛选双早且可取消的方案。'],
    ['含往返接送吗', '当前报价没有接送信息，无法确认含接送，也没有查询机票。'],
  ];
  for (const [question, answer] of noToolTurns) {
    const next = await runScenario({
      state,
      body: baseBody(question, null, { recent_travel_context: firstContext }),
      toolCalls: [],
      finalAnswer: answer,
    });
    assert.equal(next.response.status, 200, JSON.stringify(next.body));
    assert.equal(supplierToolCalls(), callsAfterFirst, `${question} must not spend a supplier call when answered from visible context`);
    const modelInput = parseLastUser(state.modelRequests[0]);
    assert.equal(modelInput.recent_travel_context.query.hotel_name, 'Rosewood Guangzhou');
    assert.equal(modelInput.recent_travel_context.query.check_in, '2027-03-15');
    assert.ok(modelInput.recent_travel_context.rows.some(row => row.offers.length), 'the next model turn receives the visible offers');
    const visibleTools = toolNames(state.modelRequests[0]);
    assert.ok(visibleTools.includes('compare_travel_hotels'));
    assert.equal(visibleTools.includes('search_travel_flights'), true, 'flight capability stays discoverable; the model chose not to call it');
    assert.equal(visibleTools.includes('search_travel_activities'), true);
  }
}

// Journey 2: read-only price request, channel-only follow-up, then refresh.
// The follow-up reuses the two-minute chat cache; an explicit refresh bypasses
// only the targeted FlyBest entry.
{
  const userId = 'user-r9-flybest';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  const flyCalls = () => flybestMcp.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length;
  const trivagoCalls = () => trivagoMcp.calls.filter(call => call.name === 'trivago-accommodation-search').length;
  const first = await runScenario({
    state,
    body: baseBody('广州瑰丽 2027-03-15 到 2027-03-17，两人，只查价不要保存', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已查到参考报价。',
  });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.draft, null, '只查价不要保存 must not produce a draft');
  assert.equal(toolNames(state.modelRequests[0]).includes('draft_accounting'), false, 'do-not-save turns must not expose accounting writes');
  assert.equal(state.writes.some(write => write.table === 'order_intake_drafts'), false);
  const firstFlyCalls = flyCalls();
  const firstTrivagoCalls = trivagoCalls();
  assert.ok(firstFlyCalls >= 1, 'the first default comparison queries FlyBest');
  assert.ok(firstTrivagoCalls >= 1, 'the first default comparison queries Trivago');
  const firstContext = recentTravelContext(first);
  assert.ok(firstContext);

  const onlyFlyBest = await runScenario({
    state,
    body: baseBody('只查 FlyBest', null, { recent_travel_context: firstContext }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1, channels: ['flybest'],
    } }],
    finalAnswer: '只保留 FlyBest 的参考报价。',
  });
  assert.equal(onlyFlyBest.response.status, 200, JSON.stringify(onlyFlyBest.body));
  assert.equal(flyCalls(), firstFlyCalls, 'the identical FlyBest sub-request reuses the short chat cache');
  assert.equal(trivagoCalls(), firstTrivagoCalls, 'only FlyBest was named');
  const onlyResult = onlyFlyBest.body.data.travel_results[0];
  assert.deepEqual(onlyResult.rows.map(row => row.channel_id), ['flybest']);
  assert.equal(onlyResult.query.requested_channels.includes('flybest'), true);
  assert.equal(onlyResult.rows[0].cache_hit, true);
  const onlyContext = recentTravelContext(onlyFlyBest);

  const refreshed = await runScenario({
    state,
    body: baseBody('刷新这家', null, { recent_travel_context: onlyContext }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1, channels: ['flybest'], refresh_channels: ['flybest'],
    } }],
    finalAnswer: '已按要求刷新 FlyBest 最新价。',
  });
  assert.equal(refreshed.response.status, 200, JSON.stringify(refreshed.body));
  assert.equal(flyCalls(), firstFlyCalls + 1, 'refresh must bypass the targeted FlyBest cache entry');
  assert.equal(trivagoCalls(), firstTrivagoCalls, 'refresh-only target must not query Trivago');
  const refreshedResult = refreshed.body.data.travel_results[0];
  assert.deepEqual(refreshedResult.rows.map(row => row.channel_id), ['flybest']);
  assert.equal(refreshedResult.rows[0].cache_hit, false);
  assert.equal(refreshedResult.query.check_in, '2027-03-15');
  assert.equal(refreshedResult.query.check_out, '2027-03-17');
  assert.equal(refreshedResult.query.adults_per_room, 2);
}

// Journey 3: Sheraton (brand evidence only) → Rosewood → Sheraton. Internal
// turns add Marriott points only for the Sheraton; switching away clears it and
// switching back may reuse the correct cache entry. A customer rerun never
// calls Directrate and never receives internal points fields.
{
  const userId = 'user-r9-sheraton';
  const state = round9State({ userId });
  const awardCalls = () => directrateMcp.calls.filter(call => call.name === 'award').length;
  const hotelsCalls = () => directrateMcp.calls.filter(call => call.name === 'hotels').length;
  const awardBefore = awardCalls();
  const hotelsBefore = hotelsCalls();
  const sheraton = await runScenario({
    state,
    body: baseBody('广州粤海喜来登住一晚', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已按 1 晚查询，内部可用积分房。',
  });
  assert.equal(sheraton.response.status, 200, JSON.stringify(sheraton.body));
  const sheratonResult = sheraton.body.data.travel_results[0];
  assert.equal(sheratonResult.query.directrate_chain, 'marriott', 'brand evidence fills the missing group internally');
  assert.equal(sheratonResult.query.check_out, '2027-03-16');
  assert.ok(sheratonResult.planning.selected.some(item => item.channel_id === 'directrate'));
  const sheratonPoints = sheratonResult.rows.find(row => row.channel_id === 'directrate');
  assert.ok(sheratonPoints, 'Sheraton must return an internal points row');
  assert.equal(sheratonPoints.offers[0].points_per_night, 56000);
  assert.ok(awardCalls() > awardBefore, 'Directrate award is queried once for the first Sheraton request');
  assert.ok(hotelsCalls() > hotelsBefore, 'Directrate code resolution runs through its hotels tool');
  const awardAfterSheraton = awardCalls();
  const sheratonContext = recentTravelContext(sheraton);

  const rosewood = await runScenario({
    state,
    body: baseBody('同一天换广州瑰丽', null, { recent_travel_context: sheratonContext }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州瑰丽酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1,
      // Simulate a model that still echoes last turn's old English name and hidden identifiers.
      directrate_chain: 'marriott', directrate_hotel_code: 'GZ-SH',
    } }],
    finalAnswer: '已切换到广州瑰丽。',
  });
  assert.equal(rosewood.response.status, 200, JSON.stringify(rosewood.body));
  const rosewoodResult = rosewood.body.data.travel_results[0];
  assert.equal(rosewoodResult.query.hotel_name, '广州瑰丽酒店');
  assert.equal(rosewoodResult.query.hotel_name_en, undefined, 'the old Sheraton English alias must be removed before identity lookup');
  assert.equal(rosewood.body.tool_calls[0].arguments.hotel_name_en, undefined, 'stale old-hotel alias is stripped before execution');
  assert.equal(rosewoodResult.query.directrate_chain, undefined, 'the old Sheraton group must not leak into Rosewood');
  assert.equal(rosewood.body.tool_calls[0].arguments.directrate_chain, undefined, 'stale hidden group hint is stripped before execution');
  assert.equal(rosewood.body.tool_calls[0].arguments.directrate_hotel_code, undefined, 'old hotel code is never reused for a different hotel');
  assert.equal(rosewoodResult.planning.selected.some(item => item.channel_id === 'directrate'), false);
  assert.equal(rosewoodResult.rows.some(row => row.channel_id === 'directrate'), false);
  const awardAfterRosewood = awardCalls();
  assert.equal(awardAfterRosewood, awardAfterSheraton, 'Rosewood must not call Directrate award');
  const rosewoodContext = recentTravelContext(rosewood);

  const back = await runScenario({
    state,
    body: baseBody('再换回喜来登', null, { recent_travel_context: rosewoodContext }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已换回喜来登。',
  });
  assert.equal(back.response.status, 200, JSON.stringify(back.body));
  const backResult = back.body.data.travel_results[0];
  assert.equal(backResult.query.hotel_name, '广州粤海喜来登酒店');
  assert.equal(backResult.planning.selected.some(item => item.channel_id === 'directrate'), true);
  assert.equal(backResult.rows.find(row => row.channel_id === 'directrate')?.offers[0].points_per_night, 56000);
  if (awardCalls() === awardAfterRosewood) {
    assert.equal(backResult.rows.find(row => row.channel_id === 'directrate')?.cache_hit, true, 'a reused Sheraton points row must be an explicit cache hit');
  }

  const customerId = 'user-r9-sheraton-customer';
  const customerState = round9State({ userId: customerId, customer: true });
  const customerAwardBefore = awardCalls();
  const customerHotelsBefore = hotelsCalls();
  const customer = await runScenario({
    state: customerState,
    body: baseBody('广州粤海喜来登住一晚', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Sheraton Guangzhou Hotel', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1,
      directrate_chain: 'marriott', directrate_hotel_code: 'GZ-SH',
    } }],
    finalAnswer: '已返回当前可见的对客参考报价。',
  });
  assert.equal(customer.response.status, 200, JSON.stringify(customer.body));
  assert.equal(awardCalls(), customerAwardBefore, 'customer rerun must never call Directrate award');
  assert.equal(hotelsCalls(), customerHotelsBefore, 'customer rerun must never call Directrate code resolution');
  assert.equal(customer.body.data.travel_results[0].customer_pricing, true);
  assert.equal(customer.body.data.travel_results[0].rows.some(row => row.channel_id === 'directrate'), false);
  assert.equal(customer.body.data.travel_results[0].rows.some(row => row.offers.some(offer => offer.price_kind === 'points')), false);
  assert.equal(JSON.stringify(customer.body.data).includes('directrate'), false);
  assert.equal(JSON.stringify(customerState.modelRequests).includes('directrate'), false);
}

// Journey 4: one cash channel times out while FlyBest succeeds. Retrying only
// the failed channel does not repeat the successful FlyBest request.
{
  const userId = 'user-r9-timeout';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  const flyCalls = () => flybestMcp.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length;
  const trivagoCalls = () => trivagoMcp.calls.filter(call => call.name === 'trivago-accommodation-search').length;
  const flyBefore = flyCalls();
  const trivagoBefore = trivagoCalls();
  trivagoTransientFailures = 1;
  const first = await runScenario({
    state,
    body: baseBody('广州瑰丽 2027-03-15 住一晚，两成人', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['trivago', 'flybest'],
    } }],
    finalAnswer: 'Trivago 暂时失败，FlyBest 报价仍然保留。',
  });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  const firstRows = first.body.data.travel_results[0].rows;
  const failed = firstRows.find(row => row.channel_id === 'trivago');
  const surviving = firstRows.find(row => row.channel_id === 'flybest');
  assert.ok(failed, 'the failed channel keeps a visible row');
  assert.equal(failed.status, 'error');
  assert.equal(failed.offers.length, 0);
  assert.ok(surviving?.offers.length, 'the other cash/perks channel result survives');
  assert.equal(flyCalls(), flyBefore + 1, 'FlyBest is queried once in the first parallel pass');
  assert.equal(trivagoCalls(), trivagoBefore + 1, 'the timed-out Trivago attempt is counted');
  const failedContext = recentTravelContext(first);

  const retry = await runScenario({
    state,
    body: baseBody('重试 Trivago', null, { recent_travel_context: failedContext }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      channels: ['trivago'], refresh_channels: ['trivago'],
    } }],
    finalAnswer: '只重试 Trivago，其他渠道没有重复查询。',
  });
  assert.equal(retry.response.status, 200, JSON.stringify(retry.body));
  const retryRows = retry.body.data.travel_results[0].rows;
  assert.deepEqual(retryRows.map(row => row.channel_id), ['trivago']);
  assert.equal(retryRows[0].status, 'ok');
  assert.ok(retryRows[0].offers.length, 'the retry returns a real refreshed row');
  assert.equal(retryRows[0].cache_hit, false);
  assert.equal(trivagoCalls(), trivagoBefore + 2, 'the retry hits Trivago once more');
  assert.equal(flyCalls(), flyBefore + 1, 'the already successful FlyBest is not queried again');
}

// Rework 01 P1: quote-to-draft uses the stable offer id from the actual
// visible order. It creates only a reviewable draft (no sale/amount fields)
// and never silently overwrites an existing active draft.
{
  const userId = 'user-r9-quote-draft';
  const state = round9State({ userId });
  const before = supplierToolCalls();
  const result = await runScenario({
    state,
    body: baseBody('把刚才第二个方案做成草稿', null, { recent_travel_context: visibleQuoteContext() }),
    toolCalls: [{ name: 'draft_order_from_visible_quote', arguments: { offer_id: 'offer-visible-2' } }],
    finalAnswer: '已按当前可见的第二个方案生成待核对草稿。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['draft_order_from_visible_quote', 'completed']]);
  assert.equal(supplierToolCalls(), before, 'quote-to-draft must not spend a supplier call');
  const draft = result.body.data.draft;
  assert.ok(draft, 'quote-to-draft returns a draft');
  assert.equal(draft.order.product, 'Twin Room', 'the second actual visible offer is prefilled');
  assert.equal(draft.order.service_date, '2027-03-15');
  assert.equal(draft.order.check_out_date, '2027-03-17');
  assert.equal(draft.order.rooms, 1);
  assert.equal(draft.order.nights, 2);
  assert.equal(draft.order.meal_plan, 'Breakfast for 2');
  assert.equal(draft.order.cancel_policy, 'refundable');
  for (const forbidden of ['customer', 'booker', 'gmv', 'cost', 'received', 'customer_payment_status', 'supplier_payment_status', 'payment_platform', 'commission_expected']) {
    assert.equal(Object.prototype.hasOwnProperty.call(draft.order, forbidden), false, `quote draft must not invent ${forbidden}`);
  }
  assert.match(draft.notes.join(' '), /offer-visible-2/);
  assert.match(draft.notes.join(' '), /不是成交价、GMV/);
  assert.equal(state.writes.some(write => write.table === 'orders'), false, 'draft creation never writes orders');
  assert.ok(state.drafts.some(item => item.normalized_payload?.order?.product === 'Twin Room'), 'the draft is pending review, not a saved order');
}

// Rework 01: local exclusions are expressed by the model and enforced by the
// planner. Flight capability remains visible when the user explicitly excludes
// flights; a zero-call hotel turn must not hit the Kiwi endpoint.
{
  const state = round9State({ userId: 'user-r9-local-exclude' });
  const awardBefore = directrateMcp.calls.filter(call => call.name === 'award').length;
  const result = await runScenario({
    state,
    body: baseBody('不用查积分，只查广州粤海喜来登现金价', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1, exclude_channels: ['directrate'],
    } }],
    finalAnswer: '只查现金渠道，未使用积分渠道。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const rows = travelResultRows(result);
  assert.equal(rows.some(row => row.channel_id === 'directrate'), false);
  assert.ok(rows.some(row => row.channel_id === 'trivago'));
  assert.ok(rows.some(row => row.channel_id === 'flybest'));
  assert.equal(directrateMcp.calls.filter(call => call.name === 'award').length, awardBefore, 'excluded points channel must make zero Directrate calls');

  const flightState = round9State({ userId: 'user-r9-no-flight' });
  const flightResult = await runScenario({
    state: flightState,
    body: baseBody('别查机票，帮我看看广州瑰丽明天多少钱', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1,
    } }],
    finalAnswer: '只查询酒店报价，未查询机票。',
  });
  assert.equal(flightResult.response.status, 200, JSON.stringify(flightResult.body));
  assert.ok(toolNames(flightState.modelRequests[0]).includes('search_travel_flights'), 'flight capability is still discoverable');
  assert.equal(currentNetworkUrls.some(url => url.includes('mcp.kiwi.com')), false, 'no flight endpoint request for a hotel-only local exclusion');
  assert.ok(travelResultRows(flightResult).length > 0);
}

{
  const userId = 'user-r9-quote-draft-active';
  const state = round9State({ userId });
  state.drafts = [{
    id: 'draft-existing', user_id: userId, conversation_id: 'conv-round6', status: 'pending', intent: 'order',
    normalized_payload: { intent: 'order', order: { type: 'hotel', supplier: '旧草稿', product: '旧房型' } },
    source_material_names: [], expires_at: '2099-01-01T00:00:00.000Z', updated_at: '2027-01-01T00:00:00.000Z',
  }];
  const result = await runScenario({
    state,
    body: baseBody('把刚才第二个方案做成草稿', null, { recent_travel_context: visibleQuoteContext() }),
    toolCalls: [{ name: 'draft_order_from_visible_quote', arguments: { offer_id: 'offer-visible-2' } }],
    finalFromTools: tools => {
      const payload = toolPayloads(tools)[0];
      assert.match(payload.error, /已有待确认订单草稿|静默覆盖/);
      return '当前已有待确认草稿，请确认是更新当前草稿还是新建另一单。';
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['draft_order_from_visible_quote', 'failed']]);
  assert.equal(state.drafts[0].normalized_payload.order.product, '旧房型', 'existing active draft must not be overwritten silently');
}

// Rework 01: within the same hotel group the brand hint may be reused, but the
// previous hotel's points code must be dropped and the new hotel must be
// resolved from its own name. Legitimate bilingual aliases of the same hotel
// keep their verified identity instead of being treated as a switch.
{
  const userId = 'user-r9-same-group';
  const state = round9State({ userId });
  const awardCalls = () => directrateMcp.calls.filter(call => call.name === 'award');
  const sheraton = await runScenario({
    state,
    body: baseBody('广州粤海喜来登住一晚', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已查询喜来登参考价。',
  });
  assert.equal(sheraton.response.status, 200, JSON.stringify(sheraton.body));
  const sheratonResult = sheraton.body.data.travel_results[0];
  assert.equal(sheratonResult.query.directrate_hotel_code, 'GZ-SH', 'the verified code belongs to the Sheraton');
  const sheratonContext = recentTravelContext(sheraton);

  // Legitimate alias swap for the same hotel: Chinese/English roles change,
  // but both names were already aliases of this hotel.
  const beforeAliasAwards = awardCalls().length;
  const aliasSwap = await runScenario({
    state,
    body: baseBody('查一下 Sheraton Guangzhou Hotel 明天', null, { recent_travel_context: sheratonContext }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Sheraton Guangzhou Hotel', hotel_name_en: '广州粤海喜来登酒店', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      directrate_chain: 'marriott', directrate_hotel_code: 'GZ-SH',
    } }],
    finalAnswer: '已沿用同一家酒店的合法中英文别名。',
  });
  assert.equal(aliasSwap.response.status, 200, JSON.stringify(aliasSwap.body));
  assert.equal(aliasSwap.body.tool_calls[0].arguments.hotel_name_en, '广州粤海喜来登酒店', 'a legitimate bilingual alias is preserved');
  assert.equal(aliasSwap.body.tool_calls[0].arguments.directrate_hotel_code, 'GZ-SH', 'a verified code is reusable for the same hotel');
  const aliasResult = aliasSwap.body.data.travel_results[0];
  assert.equal(aliasResult.query.hotel_name_en, '广州粤海喜来登酒店');
  assert.equal(aliasResult.query.directrate_hotel_code, 'GZ-SH');
  assert.equal(aliasResult.rows.some(row => row.channel_id === 'directrate'), true);
  assert.ok(awardCalls().length >= beforeAliasAwards, 'same-hotel alias swap may reuse the points cache');

  // Same group, different hotel: keep marriott as brand evidence, drop GZ-SH,
  // and make Directrate resolve and price the Marriott Tianhe instead.
  const beforeSwitchCalls = directrateMcp.calls.length;
  const marriott = await runScenario({
    state,
    body: baseBody('换广州正佳广场万豪', null, { recent_travel_context: recentTravelContext(aliasSwap) }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州正佳广场万豪酒店', hotel_name_en: 'Guangzhou Marriott Hotel Tianhe', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      directrate_chain: 'marriott', directrate_hotel_code: 'GZ-SH',
    } }],
    finalAnswer: '已换成同集团另一家酒店，未沿用旧酒店代码。',
  });
  assert.equal(marriott.response.status, 200, JSON.stringify(marriott.body));
  const marriottResult = marriott.body.data.travel_results[0];
  assert.equal(marriottResult.query.hotel_name, '广州正佳广场万豪酒店');
  assert.equal(marriottResult.query.directrate_hotel_code, 'GZ-MH', 'the new hotel is resolved from its own name');
  assert.equal(marriott.body.tool_calls[0].arguments.directrate_hotel_code, undefined, 'the old code is stripped before execution');
  assert.equal(marriott.body.tool_calls[0].arguments.directrate_chain, 'marriott', 'brand evidence that still matches remains usable');
  assert.equal(marriottResult.query.directrate_chain, 'marriott');
  const marriottAward = directrateMcp.calls.slice(beforeSwitchCalls).filter(call => call.name === 'award');
  assert.ok(marriottAward.length > 0, 'the new hotel gets its own points query');
  assert.ok(marriottAward.every(call => call.args?.hotel_code === 'GZ-MH'), 'no award request may borrow the old hotel code');
  assert.ok(marriottResult.rows.some(row => row.channel_id === 'directrate'), 'the Marriott Tianhe points row is returned');
}

// Rework 01: actionable errors let a controlled model correct the parameters
// and still reach the right hotel and valid rate options — not merely retry.
{
  const state = round9State({ userId: 'user-r9-place-correct' });
  state.travelChannelSettings = channelPreferenceRows(
    ['rollinggo', 'trivago', 'flybest', 'mytour', 'directrate', 'kiwi', 'viator'],
    ['rollinggo', 'trivago', 'flybest', 'directrate'],
  );
  const result = await runScenario({
    state,
    body: baseBody('帮我查广州瑰丽明天的价格', null),
    toolCallRounds: [
      [{ name: 'search_travel_hotels', arguments: {
        destination: 'Guangzhou', place_type: 'City', check_in: '2027-03-15', check_out: '2027-03-16', guests: 2, rooms: 1,
      } }],
      [{ name: 'search_travel_hotels', arguments: {
        destination: 'Rosewood Guangzhou', place_type: '酒店', check_in: '2027-03-15', check_out: '2027-03-16', guests: 2, rooms: 1,
      } }],
      [{ name: 'get_travel_hotel_rates', arguments: {
        hotel_id: '900001', check_in: '2027-03-15', check_out: '2027-03-16', rooms: 1, guests: 2,
      } }],
    ],
    finalFromTools: tools => {
      const payloads = toolPayloads(tools);
      assert.equal(payloads.length, 3);
      assert.match(payloads[0].error, /不支持的地点类型/);
      assert.match(payloads[0].error, /城市/);
      assert.match(payloads[0].error, /酒店/);
      assert.match(payloads[0].error, /destination/);
      const search = payloads[1].travel_reference;
      assert.equal(search.hotels[0].name, 'Rosewood Guangzhou');
      assert.equal(search.query.place_type, '酒店');
      const rates = payloads[2].travel_reference;
      assert.ok(rates.rates.length > 0, JSON.stringify(payloads[2]));
      return '已按正确地点类型重查，并取得瑰丽参考房价。';
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [
    ['search_travel_hotels', 'failed'],
    ['search_travel_hotels', 'completed'],
    ['get_travel_hotel_rates', 'completed'],
  ]);
  assert.ok(state.mcpCalls.some(call => call.params?.name === 'searchHotels'), 'the corrected search reached the hotel search tool');
  assert.ok(state.mcpCalls.some(call => call.params?.name === 'getHotelDetail'), 'the corrected hotel id reached the rate tool');
}

{
  const userId = 'user-r9-flybest-correct';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  const result = await runScenario({
    state,
    body: baseBody('只查 FlyBest 的瑰丽房价', null),
    toolCallRounds: [
      [{ name: 'compare_travel_hotels', arguments: {
        channels: ['flybest'], check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: 'Unknown Hotel Guangzhou', city: 'Guangzhou', country: 'CN',
        channels: ['flybest'], check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
        channels: ['flybest'], check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      } }],
    ],
    finalFromTools: tools => {
      const payloads = toolPayloads(tools);
      assert.equal(payloads.length, 3);
      assert.match(payloads[0].error, /请提供具体酒店名称/);
      assert.match(JSON.stringify(payloads[1]), /SVAMI|未解析|未找到|查不到/, 'the missing identifier error must be actionable');
      const flyRow = payloads[2].travel_reference.rows.find(row => row.channel_id === 'flybest');
      assert.ok(flyRow, JSON.stringify(payloads[2]));
      assert.equal(flyRow.status, 'ok');
      assert.ok(flyRow.offers.length > 0, 'the corrected hotel returns a valid FlyBest offer');
      return '已补充并修正酒店标识，取得瑰丽的 FlyBest 参考报价。';
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => call.name), [
    'compare_travel_hotels', 'compare_travel_hotels', 'compare_travel_hotels',
  ]);
  const finalResult = result.body.data.travel_results.at(-1);
  assert.equal(finalResult.query.hotel_name, 'Rosewood Guangzhou');
  assert.deepEqual(finalResult.rows.map(row => row.channel_id), ['flybest']);
  assert.equal(finalResult.rows[0].status, 'ok');
  assert.ok(finalResult.rows[0].offers.length > 0);
}

// Rework 01: the flight capability is not hidden when the user phrases the
// request conversationally. The model resolves the city pair to IATA codes,
// calls the flight tool, and receives the airline itinerary from the mock
// provider without querying any hotel or activity channel.
{
  const state = round9State({ userId: 'user-r9-flight' });
  const hotelCallsBefore = [flybestMcp, trivagoMcp, directrateMcp].reduce((count, server) => count + server.calls.length, 0);
  const result = await runScenario({
    state,
    body: baseBody('从上海直飞东京明天多少钱', null),
    toolCalls: [{ name: 'search_travel_flights', arguments: {
      origin: 'PVG', destination: 'NRT', departure_date: '2027-03-16', adults: 1, channels: ['kiwi'],
    } }],
    finalFromTools: tools => {
      const reference = toolPayloads(tools)[0].travel_reference;
      assert.equal(reference.kind, 'flight_channel_comparison');
      assert.equal(reference.rows[0].itineraries[0].flight_numbers[0], 'MU523');
      return '已查到上海直飞东京的参考机票价。';
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [['search_travel_flights', 'completed']]);
  assert.ok(toolNames(state.modelRequests[0]).includes('search_travel_flights'), 'flight capability is discoverable from the sentence');
  const flightResult = result.body.data.travel_results[0];
  assert.equal(flightResult.kind, 'flight_channel_comparison');
  assert.equal(flightResult.rows[0].channel_id, 'kiwi');
  assert.equal(flightResult.rows[0].status, 'ok');
  assert.equal(flightResult.rows[0].itineraries[0].price, 2680);
  assert.deepEqual(flightResult.rows[0].itineraries[0].flight_numbers, ['MU523']);
  assert.equal(kiwiMcp.calls.filter(call => call.name === 'search-flight').length, 1, 'the flight request reaches the mock provider once');
  assert.equal([flybestMcp, trivagoMcp, directrateMcp].reduce((count, server) => count + server.calls.length, 0), hotelCallsBefore, 'a flight-only turn does not call hotel channels');
}

// Rework 02 P0-1: a model that invents facts after a trusted points result
// must not be able to turn them into the final answer.
{
  const state = round9State({ userId: 'user-r9-fact-injection' });
  const result = await runScenario({
    state,
    body: baseBody('查一下瑰丽积分房', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      channels: ['directrate'], directrate_chain: 'marriott', directrate_hotel_code: 'GZ001',
    } }],
    finalAnswer: '瑰丽这家每晚 1 元，含早可退，全程只要 2 分。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const answer = result.body.data.answer;
  assert.match(answer, /56000/, 'the server must state the trusted points total');
  assert.doesNotMatch(answer, /1 元|含早|可退|2 分/, 'invented price, meal, cancellation or points claims must be replaced');
  assert.equal(result.body.data.travel_results[0].rows[0].offers[0].points_per_night, 56000, 'the valid structured result stays intact');
}

// Rework 02 P0-1: wrong currency, and nightly/total swapped, cannot survive.
{
  const userId = 'user-r9-fact-currency';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  const result = await runScenario({
    state,
    body: baseBody('查广州瑰丽 2027-03-15 到 2027-03-17 的价格', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1,
    } }],
    finalAnswer: '瑰丽每晚 USD 2000，全程 CNY 1000，含早可退。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const answer = result.body.data.answer;
  assert.match(answer, /每晚 CNY 1000/, JSON.stringify(answer));
  assert.match(answer, /全程 CNY 2000/, JSON.stringify(answer));
  assert.match(answer, /每晚 CNY 1500/, JSON.stringify(answer));
  assert.match(answer, /全程 CNY 3000/, JSON.stringify(answer));
  assert.match(answer, /权益：每日早餐、USD 100 酒店消费额度/, 'a verified USD consumer credit is a benefit, not the room currency');
  assert.doesNotMatch(answer, /每晚 USD|USD 2000|每晚 CNY 2000|全程 CNY 1000|含早可退/, 'currency, nightly and total must come from the matching offer');
}

// Rework 02 P0-1: two plans of the same channel must keep their own meal,
// cancellation and commission facts. The model cites both but writes a mixed
// conclusion; the server renders each plan's own fields.
{
  const userId = 'user-r9-fact-mixed';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  const original = flybestStructuredRates;
  flybestStructuredRates = [
    {
      room_name: 'Garden Twin', rate_name: 'Virtuoso', total_price: '¥2,000', currency: 'CNY',
      breakfast_included: true, refundable: true, cancellation_policy: '免费取消', pretax_room_total: 2000,
    },
    {
      room_name: 'King City', rate_name: 'STARS', total_price: '¥3,000', currency: 'CNY',
      breakfast_included: false, refundable: false, cancellation_policy: '不可取消', pretax_room_total: 2500,
    },
  ];
  let result;
  try {
    result = await runScenario({
      state,
      body: baseBody('只查 FlyBest 的瑰丽两个方案', null),
      toolCalls: [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1, channels: ['flybest'],
      } }],
      finalFromTools: tools => {
        const reference = toolPayloads(tools)[0].travel_reference;
        const offers = reference.rows[0].offers;
        assert.equal(offers.length, 2);
        return {
          answer: 'FlyBest 双早可退，两个方案佣金都是 200 元。',
          travel_refs: offers.map(offer => ({ fact_ref: offer.fact_ref })),
        };
      },
    });
  } finally {
    flybestStructuredRates = original;
  }
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const answer = result.body.data.answer;
  const lines = answer.split('\n');
  const twin = lines.find(line => line.includes('Garden Twin'));
  const king = lines.find(line => line.includes('King City'));
  assert.ok(twin, JSON.stringify(answer));
  assert.ok(king, JSON.stringify(answer));
  assert.match(twin, /含早餐/, JSON.stringify(twin));
  assert.match(twin, /可免费取消/, JSON.stringify(twin));
  assert.match(twin, /预计佣金 CNY 160/, JSON.stringify(twin));
  assert.doesNotMatch(twin, /预计佣金 CNY 200|不可退/, JSON.stringify(twin));
  assert.match(king, /餐食未标明/, JSON.stringify(king));
  assert.match(king, /不可退/, JSON.stringify(king));
  assert.match(king, /预计佣金 CNY 200/, JSON.stringify(king));
  assert.doesNotMatch(king, /含早餐|可免费取消|预计佣金 CNY 160/, JSON.stringify(king));
  assert.doesNotMatch(answer, /双早可退|佣金都是 200 元/, JSON.stringify(answer));
}

// Rework 02 P0-1: an unknown/expired fact reference must not be accepted;
// the server falls back to the current valid offers without re-querying.
{
  const userId = 'user-r9-fact-invalid';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  let callsBeforeFinal = null;
  const result = await runScenario({
    state,
    body: baseBody('查广州瑰丽 2027-03-15 到 2027-03-17 的价格', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1,
    } }],
    finalFromTools: () => {
      callsBeforeFinal = supplierToolCalls();
      return {
        answer: '错误：瑰丽每晚只要 1 元，含早可退。',
        travel_refs: [{ fact_ref: 'B9.R9.O9' }],
      };
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const answer = result.body.data.answer;
  assert.match(answer, /每晚 CNY 1000/, JSON.stringify(answer));
  assert.doesNotMatch(answer, /1 元|含早可退|B9\.R9/, JSON.stringify(answer));
  assert.equal(supplierToolCalls(), callsBeforeFinal, 'invalid citations must not trigger an extra supplier request');
}

// Rework 02 P0-1: after a refreshed batch, a citation to the superseded old
// row is rejected. The answer must use the new 60000-point row, not 56000.
{
  const userId = 'user-r9-fact-superseded';
  const state = round9State({ userId });
  const originalSequence = directrateAwardSequence;
  directrateAwardSequence = [56000, 60000];
  let result;
  try {
    result = await runScenario({
      state,
      body: baseBody('查瑰丽积分房并刷新一次', null),
      toolCallRounds: [
        [{ name: 'compare_travel_hotels', arguments: {
          hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
          check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
          channels: ['directrate'], directrate_chain: 'marriott', directrate_hotel_code: 'GZ001',
        } }],
        [{ name: 'compare_travel_hotels', arguments: {
          hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
          check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
          channels: ['directrate'], refresh_channels: ['directrate'],
          directrate_chain: 'marriott', directrate_hotel_code: 'GZ001',
        } }],
      ],
      finalFromTools: tools => {
        const payloads = toolPayloads(tools);
        const oldOffer = payloads[0].travel_reference.rows[0].offers[0];
        const newOffer = payloads[1].travel_reference.rows[0].offers[0];
        assert.equal(oldOffer.points_per_night, 56000);
        assert.equal(newOffer.points_per_night, 60000);
        assert.notEqual(oldOffer.fact_ref, newOffer.fact_ref);
        return {
          answer: '旧的 56000 分仍然有效。',
          travel_refs: [{ fact_ref: oldOffer.fact_ref }],
        };
      },
    });
  } finally {
    directrateAwardSequence = originalSequence;
  }
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const answer = result.body.data.answer;
  assert.match(answer, /60000/, JSON.stringify(answer));
  assert.doesNotMatch(answer, /56000/, 'a superseded fact_ref must not be quoted as current');
}

// Rework 02 P0-1: customer view cannot be made to reveal internal commission
// or points through the model's prose.
{
  const userId = 'user-r9-fact-customer';
  const state = round9State({ userId, customer: true, profiles: [rosewoodProfile(userId)] });
  const result = await runScenario({
    state,
    body: baseBody('查广州瑰丽 2027-03-15 到 2027-03-17 的对客价格', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1,
    } }],
    finalAnswer: '内部佣金 300 元，积分 56000 分，真实渠道 FlyBest，每晚只要 1 元。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.travel_results[0].customer_pricing, true);
  const answer = result.body.data.answer;
  assert.match(answer, /每晚 CNY 1000/, JSON.stringify(answer));
  assert.doesNotMatch(answer, /佣金|积分|FlyBest|Trivago|directrate|每晚只要 1 元/i, JSON.stringify(answer));
  const serialized = JSON.stringify(result.body);
  for (const forbidden of ['佣金', 'points_per_night', 'directrate', 'FlyBest', 'Trivago', 'RollingGo']) {
    assert.equal(serialized.includes(forbidden), false, `customer response must not expose ${forbidden}`);
  }
}

// Rework 02 P0-1: a no-tool follow-up using recent context must not repeat
// invented prices or points. The server rebuilds a context-grounded summary.
{
  const userId = 'user-r9-fact-context';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  const previous = await runScenario({
    state,
    body: baseBody('查广州瑰丽 2027-03-15 到 2027-03-17 的价格', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已查询。',
  });
  const context = recentTravelContext(previous);
  assert.ok(context);
  const before = supplierToolCalls();
  const followUp = await runScenario({
    state,
    body: baseBody('刚刚瑰丽含早吗，每晚多少？', null, { recent_travel_context: context }),
    toolCalls: [],
    finalAnswer: '瑰丽含早可退，每晚 1 元，全程 2 分。',
  });
  assert.equal(followUp.response.status, 200, JSON.stringify(followUp.body));
  assert.equal(supplierToolCalls(), before, 'a contextual follow-up must make zero supplier calls');
  const answer = followUp.body.data.answer;
  assert.match(answer, /未经服务端重新核实/, JSON.stringify(answer));
  assert.match(answer, /未重新查询/, JSON.stringify(answer));
  assert.match(answer, /每晚 CNY 1000|含早餐/, JSON.stringify(answer));
  assert.doesNotMatch(answer, /1 元|全程 2 分|含早可退/, JSON.stringify(answer));
  assert.deepEqual(followUp.body.data.travel_results, []);

  // General chat and order figures must not be mistaken for travel quotes.
  const general = await runScenario({
    state,
    body: baseBody('订单 S12345 利润 500 元，入住 2 人，对吗？', null, { recent_travel_context: context }),
    toolCalls: [],
    finalAnswer: '订单 S12345 利润 500 元，入住 2 人。',
  });
  assert.equal(general.response.status, 200, JSON.stringify(general.body));
  assert.equal(general.body.data.answer, '订单 S12345 利润 500 元，入住 2 人。', 'order numbers, dates, headcounts and general figures must pass through unchanged');
  assert.equal(supplierToolCalls(), before, 'the general contextual answer made zero supplier calls');
  assert.equal(general.body.data.travel_context_protected, true, 'the internal context still protects the message even when its prose is not replaced');
}

// Rework 02 P0-2: an internal no-tool follow-up inherits protected history
// even though travel_results is empty, and must not create a rolling summary.
{
  const userId = 'user-r9-protected-followup';
  const state = round9State({ userId });
  const first = await runScenario({
    state,
    body: baseBody('广州粤海喜来登住一晚', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已查询喜来登积分房。',
  });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.travel_context_protected, true, 'an internal travel tool result is protected');
  const context = recentTravelContext(first);
  assert.ok(context);
  assert.ok(context.rows.some(row => (row.offers || []).some(offer => offer.points_per_night === 56000)));

  const before = supplierToolCalls();
  const followUp = await runScenario({
    state,
    body: baseBody('不要重查，刚刚要多少积分', null, {
      recent_travel_context: context,
      message_count: 8,
      conversation_summary: '旧摘要可能包含内部信息',
    }),
    toolCalls: [],
    finalAnswer: '刚刚是 56000 分。',
  });
  assert.equal(followUp.response.status, 200, JSON.stringify(followUp.body));
  assert.equal(supplierToolCalls(), before, 'the no-tool follow-up must not call a supplier');
  assert.deepEqual(followUp.body.data.travel_results, []);
  assert.equal(followUp.body.data.travel_context_protected, true, 'restricted context protection must survive with no travel_results');
  assert.equal(followUp.body.data.conversation_summary, '', 'protected answers must not enter the reusable summary');
  assert.equal(state.modelRequests.length, 1, 'the protected turn must not invoke the summary model');
  assert.ok(
    state.writes.some(write => write.table === 'assistant_conversations' && write.operation === 'update' && write.payload?.summary === ''),
    'an existing rolling summary is cleared when the turn uses restricted travel context',
  );
  assert.match(String(followUp.body.data.answer || ''), /56000/, JSON.stringify(followUp.body.data.answer));

  const secondFollowUp = await runScenario({
    state,
    body: baseBody('那早餐呢？', null, {
      recent_travel_context: context,
      message_count: 9,
    }),
    toolCalls: [],
    finalAnswer: '含早可退。',
  });
  assert.equal(secondFollowUp.response.status, 200, JSON.stringify(secondFollowUp.body));
  assert.equal(secondFollowUp.body.data.travel_context_protected, true, 'derived follow-ups continue to inherit protection');
  assert.equal(supplierToolCalls(), before, 'the second follow-up also makes zero supplier calls');
}

// Rework 02 P0-2 controls: customer-safe quotes and unrelated chat are not
// marked protected; a customer's own follow-up stays usable.
{
  const userId = 'user-r9-protected-customer-control';
  const state = round9State({ userId, customer: true, profiles: [rosewoodProfile(userId)] });
  const first = await runScenario({
    state,
    body: baseBody('查广州瑰丽 2027-03-15 到 2027-03-17 的对客价格', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已查询。',
  });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.travel_context_protected, false, 'customer-safe prices are not restricted history');
  const context = recentTravelContext(first);
  assert.ok(context);
  assert.equal(context.audience, 'customer');
  const followUp = await runScenario({
    state,
    body: baseBody('刚刚含早吗？', null, { recent_travel_context: context }),
    toolCalls: [],
    finalAnswer: '刚刚的对客报价含早餐。',
  });
  assert.equal(followUp.response.status, 200, JSON.stringify(followUp.body));
  assert.equal(followUp.body.data.travel_context_protected, false, 'customer-safe follow-ups remain ordinary history');
  assert.match(String(followUp.body.data.answer || ''), /含早餐|CNY/, JSON.stringify(followUp.body.data.answer));

  const chat = await runScenario({
    state,
    body: baseBody('你好', null),
    toolCalls: [],
    finalAnswer: '你好，有什么可以帮你？',
  });
  assert.equal(chat.response.status, 200, JSON.stringify(chat.body));
  assert.equal(chat.body.data.travel_context_protected, false, 'unrelated chat is not travel-restricted');
}

// Rework 02 P1: the first explicit exclusion is inherited by the rest of the
// task. A later call that omits it cannot re-query Directrate; a later cash
// supplement still works.
{
  const userId = 'user-r9-scope-exclude';
  const state = round9State({ userId });
  const awardCalls = () => directrateMcp.calls.filter(call => call.name === 'award').length;
  const hotelsCalls = () => directrateMcp.calls.filter(call => call.name === 'hotels').length;
  const awardBefore = awardCalls();
  const hotelsBefore = hotelsCalls();
  const result = await runScenario({
    state,
    body: baseBody('只查喜来登现金价', null),
    toolCallRounds: [
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, exclude_channels: ['directrate'],
      } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['directrate'],
      } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['trivago'],
      } }],
    ],
    finalFromTools: tools => {
      const payloads = toolPayloads(tools);
      assert.equal(payloads.length, 3);
      assert.match(payloads[1].error, /排除|范围/, 'the scope-rejected points supplement must return an actionable error');
      const cashSupplement = payloads[2].travel_reference;
      assert.ok(cashSupplement.rows.some(row => row.channel_id === 'trivago'), 'the allowed cash supplement still runs');
      return '已只查现金渠道，范围外的积分补查被拒绝。';
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [
    ['compare_travel_hotels', 'completed'],
    ['compare_travel_hotels', 'failed'],
    ['compare_travel_hotels', 'completed'],
  ]);
  assert.equal(awardCalls(), awardBefore, 'no Directrate award call after the first exclusion');
  assert.equal(hotelsCalls(), hotelsBefore, 'no Directrate identity call after the first exclusion');
  const allRows = result.body.data.travel_results.flatMap(item => item.rows || []);
  assert.equal(allRows.some(row => row.channel_id === 'directrate'), false, 'no result row may re-introduce the excluded points channel');
  assert.ok(allRows.some(row => row.channel_id === 'trivago'), 'cash channel results remain available');
  assert.ok(allRows.some(row => row.channel_id === 'flybest'));

  const persisted = await runScenario({
    state,
    body: baseBody('再补查一下积分', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['directrate'],
    } }],
    finalFromTools: tools => {
      assert.match(toolPayloads(tools)[0].error, /排除|范围/);
      return '该渠道仍在本任务的排除范围内。';
    },
  });
  assert.equal(persisted.response.status, 200, JSON.stringify(persisted.body));
  assert.deepEqual(persisted.body.tool_calls.map(call => [call.name, call.status]), [['compare_travel_hotels', 'failed']]);
  assert.equal(awardCalls(), awardBefore, 'the exclusion persists across turns from the recorded compare history');
  assert.equal(hotelsCalls(), hotelsBefore);
}

// Rework 02 P1: an exploratory first `channels: [A]` choice is not a user
// prohibition on other channels. Only an explicit scope declaration is.
{
  const userId = 'user-r9-scope-exploratory';
  const state = round9State({ userId, profiles: [rosewoodProfile(userId)] });
  const result = await runScenario({
    state,
    body: baseBody('查广州瑰丽的价格', null),
    toolCallRounds: [
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['trivago'],
      } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['flybest'],
      } }],
    ],
    finalAnswer: '已补充对比 FlyBest。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => call.status), ['completed', 'completed'], 'a later different channel is not blocked by an exploratory first choice');
  const results = result.body.data.travel_results;
  assert.equal(results[0].rows.some(row => row.channel_id === 'trivago'), true);
  assert.equal(results[1].rows.some(row => row.channel_id === 'flybest'), true);
}

// Rework 02 P1: explicit only-channel scope persists across turns, restricts
// a batch/all request, and can be cleared when the user changes their mind.
{
  const userId = 'user-r9-scope-only';
  const state = round9State({ userId });
  const awardCalls = () => directrateMcp.calls.filter(call => call.name === 'award').length;
  const trivagoCalls = () => trivagoMcp.calls.filter(call => call.name === 'trivago-accommodation-search').length;
  const flybestCalls = () => flybestMcp.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length;
  const scopedArgs = (extra = {}) => ({
    hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
    check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, ...extra,
  });
  const trivagoBefore = trivagoCalls();
  const awardBefore = awardCalls();
  const first = await runScenario({
    state,
    body: baseBody('只查 FlyBest 的喜来登', null),
    toolCallRounds: [
      [{ name: 'set_travel_scope', arguments: { service: 'hotel', mode: 'only', channels: ['flybest'] } }],
      [{ name: 'compare_travel_hotels', arguments: scopedArgs({ channels: ['all'] }) }],
    ],
    finalFromTools: tools => {
      const payloads = toolPayloads(tools);
      assert.deepEqual(payloads[0].travel_scope.services.hotel.only_channels, ['flybest']);
      return '已按任务范围只查 FlyBest。';
    },
  });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.tool_calls.map(call => [call.name, call.status]), [
    ['set_travel_scope', 'completed'],
    ['compare_travel_hotels', 'completed'],
  ]);
  assert.deepEqual(travelResultRows(first).map(row => row.channel_id), ['flybest'], 'channels:["all"] is narrowed to the confirmed only-channel scope');
  assert.equal(trivagoCalls(), trivagoBefore, 'only FlyBest must not query Trivago');
  assert.equal(awardCalls(), awardBefore, 'only FlyBest must not query Directrate');
  assert.ok(flybestCalls() > 0);

  const second = await runScenario({
    state,
    body: baseBody('再查一次', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: scopedArgs({ channels: ['all'] }) }],
    finalAnswer: '已继续按已确认范围查询。',
  });
  assert.equal(second.response.status, 200, JSON.stringify(second.body));
  assert.deepEqual(travelResultRows(second).map(row => row.channel_id), ['flybest'], 'the scope is loaded from the saved tool-call state on the next turn');
  assert.equal(trivagoCalls(), trivagoBefore, 'a later turn cannot silently widen the only-channel scope');
  assert.equal(awardCalls(), awardBefore);

  const trivagoBeforeChange = trivagoCalls();
  const changed = await runScenario({
    state,
    body: baseBody('现在也看看海外公开价', null),
    toolCallRounds: [
      [{ name: 'set_travel_scope', arguments: { service: 'hotel', mode: 'all' } }],
      [{ name: 'compare_travel_hotels', arguments: scopedArgs({ channels: ['trivago'] }) }],
    ],
    finalAnswer: '已按更新后的范围查询海外公开价。',
  });
  assert.equal(changed.response.status, 200, JSON.stringify(changed.body));
  assert.deepEqual(travelResultRows(changed).map(row => row.channel_id), ['trivago']);
  assert.ok(trivagoCalls() > trivagoBeforeChange, 'explicitly clearing the scope allows the requested channel again');

  // Another conversation and another account must not inherit this scope.
  await runScenario({
    state,
    body: baseBody('这个会话只查 FlyBest', null),
    toolCalls: [{ name: 'set_travel_scope', arguments: { service: 'hotel', mode: 'only', channels: ['flybest'] } }],
    finalAnswer: '已记录本会话范围。',
  });
  const otherConversation = await runScenario({
    state,
    body: baseBody('查瑰丽', null, { conversation_id: 'conv-other-scope' }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['trivago'],
    } }],
    finalAnswer: '已查询。',
  });
  assert.equal(otherConversation.response.status, 200, JSON.stringify(otherConversation.body));
  assert.equal(otherConversation.body.tool_calls[0].status, 'completed', 'scope must not leak into another conversation');
  assert.equal(travelResultRows(otherConversation)[0].channel_id, 'trivago');
  const otherState = round9State({ userId: 'user-r9-scope-other-account' });
  otherState.assistantToolCalls = state.assistantToolCalls;
  const otherAccount = await runScenario({
    state: otherState,
    body: baseBody('查瑰丽', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['trivago'],
    } }],
    finalAnswer: '已查询。',
  });
  assert.equal(otherAccount.response.status, 200, JSON.stringify(otherAccount.body));
  assert.equal(otherAccount.body.tool_calls[0].status, 'completed', 'scope must not leak to another account sharing the conversation id');
  assert.equal(travelResultRows(otherAccount)[0].channel_id, 'trivago');
}

// Rework 02 P1: an explicitly excluded identity helper is not called by the
// FlyBest composite adapter either; only-channel scope still allows the
// helper when the user has not excluded it (covered by the FlyBest-only test).
{
  const userId = 'user-r9-scope-helper';
  const state = round9State({ userId });
  const mytourCalls = () => mytourMcp.calls.filter(call => call.name === 'find_hotel').length;
  const before = mytourCalls();
  const result = await runScenario({
    state,
    body: baseBody('这个任务别用身份解析辅助查号', null),
    toolCallRounds: [
      [{ name: 'set_travel_scope', arguments: { service: 'hotel', mode: 'exclude', channels: ['mytour'] } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['flybest'],
      } }],
    ],
    finalFromTools: tools => {
      const payloads = toolPayloads(tools);
      const flyBest = payloads[1].travel_reference.rows.find(row => row.channel_id === 'flybest');
      assert.ok(flyBest, JSON.stringify(payloads[1]));
      assert.notEqual(flyBest.status, 'ok', 'FlyBest must not claim a price when its identity helper is excluded');
      assert.match(String(flyBest.message || ''), /身份|辅助|未查询|停用/);
      return '已按范围停用身份辅助查号。';
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(mytourCalls(), before, 'the excluded identity helper receives zero requests');
}

// Rework 02 P1: stop persists, blocks even a forced later provider call, and
// can be explicitly resumed. Supplier requests stay at zero while stopped.
{
  const userId = 'user-r9-scope-stop';
  const state = round9State({ userId });
  const before = supplierToolCalls();
  const stopArgs = {
    hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
    check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['all'],
  };
  const stopped = await runScenario({
    state,
    body: baseBody('先别查了，停止查询', null),
    toolCallRounds: [
      [{ name: 'set_travel_scope', arguments: { service: 'all', mode: 'stop' } }],
      [{ name: 'compare_travel_hotels', arguments: stopArgs }],
    ],
    finalFromTools: tools => {
      const payloads = toolPayloads(tools);
      assert.equal(payloads[0].travel_scope.stop_queries, true);
      assert.match(payloads[1].error, /停止|范围/);
      return '已停止查询，未启动新的供应商请求。';
    },
  });
  assert.equal(stopped.response.status, 200, JSON.stringify(stopped.body));
  assert.deepEqual(stopped.body.tool_calls.map(call => [call.name, call.status]), [
    ['set_travel_scope', 'completed'],
    ['compare_travel_hotels', 'failed'],
  ]);
  assert.equal(supplierToolCalls(), before, 'a forced comparison after stop must make zero simulated supplier requests');

  const retry = await runScenario({
    state,
    body: baseBody('再试一次', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: stopArgs }],
    finalAnswer: '仍在停止状态，没有查询。',
  });
  assert.equal(retry.response.status, 200, JSON.stringify(retry.body));
  assert.deepEqual(retry.body.tool_calls.map(call => [call.name, call.status]), [['compare_travel_hotels', 'failed']]);
  assert.equal(supplierToolCalls(), before, 'a retry while stopped must also make zero supplier requests');

  const resumed = await runScenario({
    state,
    body: baseBody('继续查吧', null),
    toolCallRounds: [
      [{ name: 'set_travel_scope', arguments: { service: 'all', mode: 'resume' } }],
      [{ name: 'compare_travel_hotels', arguments: stopArgs }],
    ],
    finalAnswer: '已恢复查询。',
  });
  assert.equal(resumed.response.status, 200, JSON.stringify(resumed.body));
  assert.equal(resumed.body.tool_calls[1].status, 'completed', 'resume explicitly allows new travel queries again');
  assert.ok(supplierToolCalls() > before, 'resuming makes the supplier request possible again');
}

// Rework 02 P1: customer scope uses customer-facing channel names and never
// persists or returns internal channel ids.
{
  const userId = 'user-r9-scope-customer';
  const state = round9State({ userId, customer: true, profiles: [rosewoodProfile(userId)] });
  const result = await runScenario({
    state,
    body: baseBody('只查高端权益价的瑰丽', null),
    toolCallRounds: [
      [{ name: 'set_travel_scope', arguments: { service: 'hotel', mode: 'only', channels: ['高端权益价'] } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['all'],
      } }],
    ],
    finalFromTools: tools => {
      const payloads = toolPayloads(tools);
      const scopeText = JSON.stringify(payloads[0]);
      assert.match(scopeText, /高端权益价/, 'customer scope result must use the customer channel name');
      for (const forbidden of ['flybest', 'directrate', 'trivago', 'mytour']) {
        assert.equal(scopeText.includes(forbidden), false, `customer scope result must not expose ${forbidden}`);
      }
      return '已按对客范围只查高端权益价。';
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const rows = travelResultRows(result);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].channel_label, '高端权益价');
  for (const forbidden of ['flybest', 'directrate', 'trivago', 'mytour', 'channel_id']) {
    assert.equal(JSON.stringify(result.body).includes(forbidden), false, `customer response must not expose ${forbidden}`);
  }
}

// Rework 02 P1: direct quote/refresh also inherits the same confirmed task
// scope. A disallowed refresh is rejected before any provider call; an allowed
// batch refresh is narrowed to FlyBest and never touches Trivago or Directrate.
{
  const userId = 'user-r9-scope-quote';
  const state = round9State({ userId });
  const conversationId = 'conv-quote-scope';
  await runScenario({
    state,
    body: baseBody('这个会话只查 FlyBest', null, { conversation_id: conversationId }),
    toolCalls: [{ name: 'set_travel_scope', arguments: { service: 'hotel', mode: 'only', channels: ['flybest'] } }],
    finalAnswer: '已记录本会话范围。',
  });
  const suppliersBefore = supplierToolCalls();
  const flyCalls = () => flybestMcp.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length;
  const trivagoCalls = () => trivagoMcp.calls.filter(call => call.name === 'trivago-accommodation-search').length;
  const awardCalls = () => directrateMcp.calls.filter(call => call.name === 'award').length;
  const quoteBody = (extra = {}) => ({
    mode: 'travel_quote', request_id: `rq-scope-${Math.random().toString(16).slice(2)}`, conversation_id: conversationId,
    query: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      ...(extra.query || {}),
    },
    ...(extra.refresh_channels ? { refresh_channels: extra.refresh_channels } : {}),
  });
  const invokeQuote = async (body) => {
    globalThis.__round6CreateSupabaseClient = () => makeClient(state);
    return handler(new Request('http://localhost/functions/v1/ai-accounting', {
      method: 'POST', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
  };
  const denied = await invokeQuote(quoteBody({ query: { channels: ['trivago'] }, refresh_channels: ['trivago'] }));
  assert.equal(denied.status, 400, 'a direct refresh outside the confirmed scope must be rejected');
  const deniedBody = await denied.json();
  assert.match(deniedBody.error, /只允许|范围/, JSON.stringify(deniedBody));
  assert.equal(supplierToolCalls(), suppliersBefore, 'a rejected direct quote/refresh makes zero supplier requests');

  const flyBefore = flyCalls();
  const trivagoBefore = trivagoCalls();
  const awardBefore = awardCalls();
  const allowedResponse = await invokeQuote(quoteBody({ refresh_channels: ['all'] }));
  assert.equal(allowedResponse.status, 200);
  assert.match(allowedResponse.headers.get('content-type') || '', /text\/event-stream/);
  const sse = await allowedResponse.text();
  const events = sse.split(/\r?\n\r?\n/).map(block => block.split(/\r?\n/).find(line => line.startsWith('data:')))
    .filter(Boolean).map(line => JSON.parse(line.slice(5).trim()));
  const completed = events.find(event => event.type === 'query_completed');
  assert.ok(completed, 'the direct quote stream must include its terminal result');
  assert.deepEqual(completed.result.rows.map(row => row.channel_id), ['flybest'], 'refresh all is narrowed to the confirmed FlyBest-only scope');
  assert.equal(completed.result.query.channels_mode, 'requested');
  assert.deepEqual(completed.result.query.requested_channels, ['flybest']);
  assert.equal(flyCalls(), flyBefore + 1, 'the allowed FlyBest request runs once');
  assert.equal(trivagoCalls(), trivagoBefore, 'the allowed refresh does not query Trivago');
  assert.equal(awardCalls(), awardBefore, 'the allowed refresh does not query Directrate');
}

// Rework 03 P0-1: same-name hotels in two cities keep a real clarification and
// candidate list. Once the user picks a city, the candidate filter is applied
// before the provider hotel ID is selected.
{
  const userId = 'user-r9-r03-same-name';
  const state = round9State({ userId });
  state.travelChannelSettings = channelPreferenceRows(
    ['rollinggo', 'trivago', 'flybest', 'mytour', 'directrate'],
    ['rollinggo'],
  );
  const candidates = () => ([
    { hotelId: 'gz-1', name: '瑰丽酒店', nameEn: 'Rosewood Guangzhou', city: 'Guangzhou', cityName: 'Guangzhou', address: '广州珠江新城', areaCode: 'CN', starRating: 5 },
    { hotelId: 'sh-1', name: '瑰丽酒店', nameEn: 'Rosewood Shanghai', city: 'Shanghai', cityName: 'Shanghai', address: '上海外滩', areaCode: 'CN', starRating: 5 },
  ]);
  const search = await runScenario({
    state,
    body: baseBody('瑰丽酒店在哪个城市？', null),
    rollinggoSearch: candidates,
    toolCalls: [{ name: 'search_travel_hotels', arguments: {
      destination: '瑰丽酒店', place_type: '酒店', check_in: '2027-03-15', check_out: '2027-03-17', guests: 2, rooms: 1,
    } }],
    finalFromTools: tools => {
      const reference = toolPayloads(tools)[0].travel_reference;
      assert.equal(reference.hotels.length, 2);
      return {
        answer: '请告诉我选哪个城市，我再继续查询。',
        needs_clarification: true,
        clarification: { field: 'city', candidate_refs: reference.hotels.map(hotel => hotel.fact_ref) },
        travel_refs: [],
        unresolved: ['酒店身份待确认'],
      };
    },
  });
  assert.equal(search.response.status, 200, JSON.stringify(search.body));
  assert.equal(search.body.data.needs_clarification, true, 'the clarification marker survives a quote result');
  assert.equal(search.body.data.clarification.field, 'city');
  assert.equal(search.body.data.clarification.candidate_refs.length, 2);
  assert.match(search.body.data.answer, /需要确认城市后再继续/);
  assert.match(search.body.data.answer, /瑰丽酒店（广州珠江新城）/);
  assert.match(search.body.data.answer, /瑰丽酒店（上海外滩）/);
  assert.match(search.body.data.answer, /酒店身份待确认/);
  assert.doesNotMatch(search.body.data.answer, /已选瑰丽酒店/);

  const mcpBefore = state.mcpCalls.length;
  const selected = await runScenario({
    state,
    body: baseBody('选广州那一家', null),
    rollinggoSearch: candidates,
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '瑰丽酒店', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1, channels: ['rollinggo'],
    } }],
    finalAnswer: '已按广州那家继续查询。',
  });
  assert.equal(selected.response.status, 200, JSON.stringify(selected.body));
  assert.equal(travelResultRows(selected)[0].status, 'ok');
  const detail = state.mcpCalls.slice(mcpBefore).reverse().find(call => call.params?.name === 'getHotelDetail');
  const detailArgs = detail?.params?.arguments || {};
  assert.equal(detailArgs.hotelId ?? detailArgs.name, 'gz-1', 'city selection must not merge the Shanghai branch');
}

// Rework 03 P0-1: even when the same turn declares a scope, searches knowledge
// and reads an order, an old internal quote cannot be echoed as current fact.
{
  const userId = 'user-r9-r03-old-context-tools';
  const state = round9State({ userId });
  const previous = await runScenario({
    state,
    body: baseBody('查广州粤海喜来登酒店 2027-03-15 到 2027-03-17 的价格', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1,
    } }],
    finalAnswer: '已查询。',
  });
  const context = recentTravelContext(previous);
  assert.ok(context);
  const before = supplierToolCalls();
  const followUp = await runScenario({
    state,
    body: baseBody('不要重查，刚刚要多少积分？', null, { recent_travel_context: context }),
    toolCalls: [
      { name: 'set_travel_scope', arguments: { service: 'all', mode: 'stop' } },
      { name: 'search_knowledge', arguments: { query: '酒店入住政策' } },
      { name: 'get_order_detail', arguments: { search_text: 'ORD-1' } },
    ],
    finalAnswer: '瑰丽含早可退，每晚 1 元，全程 2 分。',
  });
  assert.equal(followUp.response.status, 200, JSON.stringify(followUp.body));
  assert.equal(supplierToolCalls(), before, 'scope, knowledge and business tools must not trigger a supplier re-query');
  assert.deepEqual(followUp.body.data.travel_results, []);
  assert.equal(followUp.body.data.travel_context_protected, true);
  const answer = followUp.body.data.answer;
  assert.match(answer, /未经服务端重新核实/);
  assert.match(answer, /未重新查询/);
  assert.match(answer, /56000/, 'the context-grounded answer still describes the old points result');
  assert.doesNotMatch(answer, /每晚 1 元|全程 2 分|含早可退/);
  assert.deepEqual(followUp.body.tool_calls.map(call => [call.name, call.status]), [
    ['set_travel_scope', 'completed'],
    ['search_knowledge', 'completed'],
    ['get_order_detail', 'completed'],
  ]);
}

// Rework 03 P0-2: an identical successful tool call without any intervening
// state change converges to an error and does not pay for a second provider call.
{
  const state = round9State({ userId: 'user-r9-r03-duplicate' });
  const args = {
    hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
    check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
  };
  const result = await runScenario({
    state,
    body: baseBody('查瑰丽价格', null),
    toolCalls: [
      { name: 'compare_travel_hotels', arguments: args },
      { name: 'compare_travel_hotels', arguments: args },
    ],
    finalFromTools: tools => {
      const payloads = toolPayloads(tools);
      assert.match(payloads[1].error, /相同参数|不要重复调用/);
      return '第一次查询结果已经足够，没有重复发起。';
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.tool_calls.map(call => [call.name, call.status]), [
    ['compare_travel_hotels', 'completed'],
    ['compare_travel_hotels', 'failed'],
  ]);
  assert.equal(state.writes.filter(write => write.table === 'assistant_tool_calls').length, 2, 'the duplicate attempt is recorded but not executed as a provider call');
}

// Rework 03 P0-2: a model/transport timeout after a successful provider round
// still returns the valid result through the safe partial finalization path.
{
  const state = round9State({ userId: 'user-r9-r03-model-timeout' });
  const result = await runScenario({
    state,
    body: baseBody('查瑰丽明天的价格', null),
    failModelCalls: [2, 3],
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
    } }],
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.incomplete, true);
  assert.equal(result.body.data.travel_results.length, 1, 'a later model timeout must not discard the successful quote');
  assert.match(result.body.data.answer, /权益价渠道二|公开住宿价渠道一/);
  assert.match(result.body.data.answer, /本轮未能完成最终整理/);
  assert.equal(state.modelRequests.length, 3, 'the initial call, the failed continuation and one failed finalization attempt');
  assert.equal(result.body.tool_calls.length, 1);
  assert.ok(state.writes.some(write => write.table === 'assistant_runs' && write.operation === 'update' && write.payload?.current_step === 'completed_partial'));
}

// Rework 03 P0-2: after the last tool-capable round the model gets one reserved
// no-tool finalization call. If it still tries to call tools, the accumulated
// quote is returned through the safe fallback instead of HTTP 502.
{
  const userId = 'user-r9-r03-loop-still-calls';
  const state = round9State({ userId });
  const result = await runScenario({
    state,
    body: baseBody('查瑰丽明天价格', null),
    toolCallRounds: [
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      } }],
      [{ name: 'get_order_detail', arguments: { search_text: 'ORD-1' } }],
      [{ name: 'search_knowledge', arguments: { query: '酒店入住政策' } }],
      [{ name: 'get_active_draft', arguments: {} }],
      [{ name: 'search_knowledge', arguments: { query: '会员权益说明' } }],
      [{ name: 'search_knowledge', arguments: { query: '这一步不应执行' } }],
    ],
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.incomplete, true);
  assert.equal(result.body.data.travel_results.length, 1, 'the already-obtained quote is not discarded');
  assert.equal(travelResultRows(result).some(row => (row.offers || []).length > 0), true);
  assert.match(result.body.data.answer, /本轮未能完成最终整理/);
  assert.match(result.body.data.answer, /权益价渠道二/);
  assert.equal(state.modelRequests.length, 6, 'five tool-capable calls plus one reserved finalization, never an unbounded loop');
  assert.equal(Array.isArray(state.modelRequests[5].tools), false, 'the reserved call has no tools');
  assert.equal(result.body.tool_calls.length, 5, 'the sixth attempted tool call is not executed');
  assert.equal(result.body.tool_calls.some(call => call.arguments?.query === '这一步不应执行'), false);
  assert.equal(state.writes.filter(write => write.table === 'assistant_tool_calls').length, 5);
  assert.ok(state.writes.some(write => write.table === 'assistant_runs' && write.operation === 'update' && write.payload?.current_step === 'completed_partial'));
}

// Rework 03 P0-2: a price found in the last executable tool round survives the
// forced finalization and is answerable normally (not marked partial).
{
  const userId = 'user-r9-r03-loop-last-round';
  const state = round9State({ userId });
  const result = await runScenario({
    state,
    body: baseBody('查瑰丽明天价格，再从订单核对一下', null),
    toolCallRounds: [
      [{ name: 'get_order_detail', arguments: { search_text: 'ORD-1' } }],
      [{ name: 'search_knowledge', arguments: { query: '入住与退房政策' } }],
      [{ name: 'get_active_draft', arguments: {} }],
      [{ name: 'get_order_detail', arguments: { search_text: 'ORD-2' } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1,
      } }],
    ],
    finalFromTools: tools => {
      const reference = toolPayloads(tools).at(-1).travel_reference;
      const offer = reference.rows.find(row => row.channel_id === 'flybest')?.offers?.[0] || reference.rows[0].offers[0];
      return {
        answer: '最后一步已经拿到报价，可以重点看退改更灵活的一项。',
        travel_refs: [{ fact_ref: offer.fact_ref }],
      };
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.incomplete, undefined, 'a successful reserved finalization is not partial');
  assert.match(result.body.data.answer, /权益价渠道二|公开住宿价渠道一/);
  assert.match(result.body.data.answer, /CNY/);
  assert.equal(state.modelRequests.length, 6);
  assert.equal(result.body.tool_calls.length, 5);
  assert.ok(state.writes.some(write => write.table === 'assistant_runs' && write.operation === 'update' && write.payload?.current_step === 'completed'));
}

// Rework 03 P0-2: all-empty results and an upstream auth rejection end with an
// explicit failure status, never a fabricated "success" or a valid-looking price.
{
  const userId = 'user-r9-r03-loop-empty';
  const state = round9State({ userId });
  state.travelChannelSettings = channelPreferenceRows(
    ['rollinggo', 'trivago', 'flybest', 'mytour', 'directrate'],
    ['rollinggo'],
  );
  const empty = await runScenario({
    state,
    body: baseBody('查瑰丽明天价格', null),
    rollinggoSearch: () => [],
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['rollinggo'],
    } }],
    finalAnswer: '没有查到可用报价。',
  });
  assert.equal(empty.response.status, 200, JSON.stringify(empty.body));
  assert.equal(travelResultRows(empty)[0].status, 'not_found');
  assert.match(empty.body.data.answer, /本次没有取得可用报价/);
  assert.match(empty.body.data.answer, /未匹配到目标酒店/);
  assert.doesNotMatch(empty.body.data.answer, /CNY \d/);

  const authState = round9State({ userId: 'user-r9-r03-loop-auth' });
  authState.travelChannelSettings = channelPreferenceRows(
    ['rollinggo', 'trivago', 'flybest', 'mytour', 'directrate'],
    ['rollinggo'],
  );
  const denied = await runScenario({
    state: authState,
    body: baseBody('查瑰丽明天价格', null),
    mcpAuthDenied: true,
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['rollinggo'],
    } }],
    finalAnswer: '渠道授权失败，请管理员检查授权后再试。',
  });
  assert.equal(denied.response.status, 200, JSON.stringify(denied.body));
  assert.equal(travelResultRows(denied)[0].status, 'error');
  assert.equal(travelResultRows(denied)[0].offers.length, 0);
  assert.match(denied.body.data.answer, /本次没有取得可用报价/);
  assert.match(denied.body.data.answer, /授权暂不可用/);
  assert.match(denied.body.data.answer, /可单独重试该渠道/);
  assert.doesNotMatch(denied.body.data.answer, /已查询到|已成功查询/);
}

// Rework 03 P1: let the model discover draft capability from a visible quote
// without adding a verb list. Translation/consultation stays zero-write and an
// explicit refusal removes the write capability entirely.
{
  const userId = 'user-r9-r03-draft-context';
  const state = round9State({ userId });
  const result = await runScenario({
    state,
    body: baseBody('第二个也弄一份，可以吗？', null, { recent_travel_context: visibleQuoteContext() }),
    toolCalls: [],
    finalAnswer: '我先确认一下你的需求，还没有写入草稿。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.ok(toolNames(state.modelRequests[0]).includes('draft_order_from_visible_quote'), 'visible quote context exposes the prefill capability without matching a verb list');
  assert.equal(state.writes.some(write => write.table === 'order_intake_drafts'), false);
  assert.equal(result.body.data.draft, null);

  const translation = await runScenario({
    state,
    body: baseBody('把第二个翻译成英文，只要翻译。', null, { recent_travel_context: visibleQuoteContext() }),
    toolCalls: [],
    finalAnswer: 'Twin Room with breakfast for two and free cancellation.',
  });
  assert.equal(translation.response.status, 200, JSON.stringify(translation.body));
  assert.ok(toolNames(state.modelRequests[0]).includes('draft_order_from_visible_quote'), 'the model decides whether to call the available draft tool');
  assert.equal(state.writes.some(write => write.table === 'order_intake_drafts'), false, 'translation is zero-write');

  const refused = await runScenario({
    state,
    body: baseBody('先不要建单，只翻译第二个。', null, { recent_travel_context: visibleQuoteContext() }),
    toolCalls: [],
    finalAnswer: '好的，只翻译，不建单。',
  });
  assert.equal(refused.response.status, 200, JSON.stringify(refused.body));
  assert.equal(toolNames(state.modelRequests[0]).includes('draft_order_from_visible_quote'), false, 'explicit no-draft decision removes the write capability');
  assert.equal(state.writes.some(write => write.table === 'order_intake_drafts'), false);
  assert.equal(refused.body.data.draft, null);

  const explicit = await runScenario({
    state,
    body: baseBody('第二个也弄一份，可以吗？', null, { recent_travel_context: visibleQuoteContext() }),
    toolCalls: [{ name: 'draft_order_from_visible_quote', arguments: { offer_id: 'offer-visible-2' } }],
    finalAnswer: '已生成待确认草稿，请核对后手动保存。',
  });
  assert.equal(explicit.response.status, 200, JSON.stringify(explicit.body));
  const draftWrites = state.writes.filter(write => write.table === 'order_intake_drafts' && write.operation === 'insert');
  assert.equal(draftWrites.length, 1, 'the explicit request saves one pending draft, not a formal order');
  assert.equal(explicit.body.data.draft.order.product, 'Twin Room');
  assert.equal(explicit.body.data.draft.order.rooms, 1);
  assert.equal(explicit.body.data.draft.order.guest_count, 2);
  assert.equal(explicit.body.data.draft.notes.join(' ').includes('offer-visible-2'), true);
  assert.equal(state.writes.some(write => write.table === 'orders'), false);
}

// Rework 03 P1: a previous points-only task keeps its scope and re-resolves
// the new hotel's own code when the user switches to another same-chain hotel.
{
  const userId = 'user-r9-r03-points-new-hotel';
  const state = round9State({ userId });
  const trade = args => baseBody(args.text, null, args.extra || {});
  const first = await runScenario({
    state,
    body: trade({ text: '这个任务只看我的兑换房，先查瑰丽' }),
    toolCallRounds: [
      [{ name: 'set_travel_scope', arguments: { service: 'hotel', mode: 'only', channels: ['directrate'] } }],
      [{ name: 'compare_travel_hotels', arguments: {
        hotel_name: '广州瑰丽酒店', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
        check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['all'],
        directrate_chain: 'marriott', directrate_hotel_code: 'GZ001',
      } }],
    ],
    finalAnswer: '已按兑换范围查询瑰丽。',
  });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  assert.deepEqual(travelResultRows(first).map(row => row.channel_id), ['directrate']);
  const context = recentTravelContext(first);
  assert.ok(context);
  const trivagoBefore = trivagoMcp.calls.filter(call => call.name === 'trivago-accommodation-search').length;
  const flyBefore = flybestMcp.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length;
  const detailBefore = directrateMcp.calls.length;
  const second = await runScenario({
    state,
    body: trade({ text: '换同集团的广州正佳广场万豪，继续兑换', extra: { recent_travel_context: context } }),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州正佳广场万豪酒店', hotel_name_en: 'Guangzhou Marriott Hotel Tianhe', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['all'],
      directrate_chain: 'marriott', directrate_hotel_code: 'GZ001',
    } }],
    finalAnswer: '继续按兑换范围查询万豪。',
  });
  assert.equal(second.response.status, 200, JSON.stringify(second.body));
  assert.deepEqual(travelResultRows(second).map(row => row.channel_id), ['directrate'], 'cash and perks channels stay excluded after the hotel switch');
  assert.equal(second.body.tool_calls[0].arguments.directrate_hotel_code, undefined, 'the old hotel code is removed before resolution');
  assert.equal(second.body.data.travel_results[0].query.directrate_hotel_code, 'GZ-MH', 'the new hotel gets its own resolved code');
  assert.equal(trivagoMcp.calls.filter(call => call.name === 'trivago-accommodation-search').length, trivagoBefore);
  assert.equal(flybestMcp.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length, flyBefore);
  assert.ok(directrateMcp.calls.slice(detailBefore).filter(call => call.name === 'award').every(call => call.args?.hotel_code === 'GZ-MH'));
}

// Rework 03 P1: a customer who only asks for invisible points gets the public
// capability explanation and zero supplier calls; the model never sees an
// internal channel id to substitute with cash or hidden channels. The internal
// cash+points positive case is retained beside it.
{
  const userId = 'user-r9-r03-customer-points';
  const state = round9State({ userId, customer: true });
  const before = supplierToolCalls();
  const result = await runScenario({
    state,
    body: baseBody('只看积分兑换的瑰丽房价', null),
    toolCalls: [],
    finalAnswer: {
      answer: '当前对客视图无法提供积分兑换报价。可以改查已列出的公开现金价，需要我查吗？',
      needs_clarification: true,
    },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(supplierToolCalls(), before, 'the unavailable product request makes zero provider calls');
  assert.deepEqual(result.body.data.travel_results, []);
  assert.equal(result.body.data.needs_clarification, true);
  assert.match(result.body.data.answer, /无法提供积分兑换报价/);
  const requestData = parseLastUser(state.modelRequests[0]);
  const capabilities = JSON.stringify(requestData.travel_capabilities);
  assert.ok(capabilities.includes('高端权益价') || capabilities.includes('海外公开价'), 'the customer model receives public channel names');
  for (const internal of ['directrate', 'flybest', 'trivago', 'mytour', 'rollinggo']) {
    assert.equal(capabilities.includes(internal), false, `customer capabilities must not leak ${internal}`);
    assert.equal(JSON.stringify(result.body).includes(internal), false, `customer response must not leak ${internal}`);
  }
  assert.ok(toolNames(state.modelRequests[0]).includes('compare_travel_hotels'), 'cash is available but the model chose not to call it');

  const internal = round9State({ userId: 'user-r9-r03-internal-points-cash' });
  const internalResult = await runScenario({
    state: internal,
    body: baseBody('同时查喜来登现金和积分', null),
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '广州粤海喜来登酒店', hotel_name_en: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['all'],
    } }],
    finalAnswer: '已同时查询现金和积分渠道。',
  });
  assert.equal(internalResult.response.status, 200, JSON.stringify(internalResult.body));
  const rowIds = travelResultRows(internalResult).map(row => row.channel_id);
  assert.ok(rowIds.includes('directrate') && rowIds.some(id => ['trivago', 'flybest'].includes(id)), 'internal cash and points queries still work together');
  const internalCapabilities = parseLastUser(internal.modelRequests[0]).travel_capabilities;
  const flybestCapability = internalCapabilities.channels.find(channel => channel.channel_id === 'flybest');
  assert.equal(flybestCapability?.name, '权益价渠道二');
  assert.equal(flybestCapability?.customer_name, '高端权益价');
  assert.ok(flybestCapability?.services.includes('hotel'));
  assert.ok(flybestCapability?.products.includes('权益价'));
}

// Rework 03 P1: RollingGo actually searches with the model's English alias and
// keeps same-name candidates in different cities separate. A second search is
// made only when the first alias misses.
{
  const userId = 'user-r9-r03-rollinggo-alias';
  const state = round9State({ userId });
  state.travelChannelSettings = channelPreferenceRows(
    ['rollinggo', 'trivago', 'flybest', 'mytour', 'directrate'],
    ['rollinggo'],
  );
  state.mcpCalls = [];
  const hotels = [
    { hotelId: 'gz-1', name: '瑰丽酒店', nameEn: 'Rosewood Guangzhou', city: 'Guangzhou', cityName: 'Guangzhou', address: '广州珠江新城', areaCode: 'CN', starRating: 5 },
    { hotelId: 'sh-1', name: '瑰丽酒店', nameEn: 'Rosewood Shanghai', city: 'Shanghai', cityName: 'Shanghai', address: '上海外滩', areaCode: 'CN', starRating: 5 },
  ];
  const before = state.mcpCalls.length;
  const result = await runScenario({
    state,
    body: baseBody('查瑰丽广州那家的价格', null),
    rollinggoSearch: () => hotels,
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '瑰丽酒店', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['rollinggo'],
    } }],
    finalAnswer: '已查询瑰丽广州那家。',
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(travelResultRows(result)[0].status, 'ok');
  const searchCalls = state.mcpCalls.slice(before).filter(call => call.params?.name === 'searchHotels');
  assert.equal(searchCalls.length, 1, 'a supplied English alias is used on the first request, not repeated with the Chinese name');
  assert.equal(searchCalls[0].params.arguments.place, 'Rosewood Guangzhou');
  const detail = state.mcpCalls.slice(before).reverse().find(call => call.params?.name === 'getHotelDetail');
  const detailArgs = detail?.params?.arguments || {};
  assert.equal(detailArgs.hotelId ?? detailArgs.name, 'gz-1');

  const retryState = round9State({ userId: 'user-r9-r03-rollinggo-alias-retry' });
  retryState.travelChannelSettings = channelPreferenceRows(
    ['rollinggo', 'trivago', 'flybest', 'mytour', 'directrate'],
    ['rollinggo'],
  );
  retryState.mcpCalls = [];
  const retryBefore = retryState.mcpCalls.length;
  const retry = await runScenario({
    state: retryState,
    body: baseBody('查瑰丽价格', null),
    rollinggoSearch: place => place === '瑰丽酒店' ? [hotels[0]] : [],
    toolCalls: [{ name: 'compare_travel_hotels', arguments: {
      hotel_name: '瑰丽酒店', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-16', adults: 2, rooms: 1, channels: ['rollinggo'],
    } }],
    finalAnswer: '已改用中文名重查并找到酒店。',
  });
  assert.equal(retry.response.status, 200, JSON.stringify(retry.body));
  assert.equal(travelResultRows(retry)[0].status, 'ok');
  const retrySearch = retryState.mcpCalls.slice(retryBefore).filter(call => call.params?.name === 'searchHotels');
  assert.deepEqual(retrySearch.map(call => call.params.arguments.place), ['Rosewood Guangzhou', '瑰丽酒店'], 'the alternate name is tried only after a miss');
}

assert.equal(cases.length, 6);
console.log(`Round 6 real-handler controlled-model regression passed: ${cases.map(entry => `${entry.name}[${entry.tool} -> ${entry.drillId}]`).join('; ')}; stale/missing/permission rejected objects blocked under forced model calls; explicitly named other orders and unrelated page hints remain queryable; explicit new orders invoke draft_accounting, mixed profit keeps both tools, and duplicate/no-intake requests reject attempted drafts`);
