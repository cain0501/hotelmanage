/**
 * Round 8 browser regression for the AI hotel-quote board.
 *
 * The real public/index.html, app.js and all stylesheets are loaded from the
 * local server. Only Supabase auth/data, the ai-accounting fetch and the
 * clock are deterministic test doubles. The eight protocol fixtures in
 * tests/fixtures/round8 are replayed with request/conversation ids bound to
 * the current test request; the points fixture carries the 2027-01-01 agreed
 * Marriott benchmark of 410. No real supplier or customer data is used and no
 * paid call is made.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(root, 'public');
const fixtureDir = resolve(root, 'tests/fixtures/round8');
const outputDir = resolve(root, 'output/round8-ui');
const edgePath = process.env.ROUND8_EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const FIXED_NOW = '2026-12-31T15:20:00.000Z'; // Beijing 23:20, the same day as the fixtures
const USER_ID = 'f8000000-0000-4000-8000-000000000001';
const USER_EMAIL = 'round8-ui@example.test';
const BASE_MSG_TIME = Date.parse('2026-12-31T15:00:00.000Z');
const iso = offsetSeconds => new Date(BASE_MSG_TIME + offsetSeconds * 1000).toISOString();
const INTERNAL_FEATURES = ['dashboard.view', 'orders.view', 'orders.edit', 'ai.use', 'travel.raw_price'];
const CUSTOMER_FEATURES = ['dashboard.view', 'orders.view', 'ai.use'];
const AI_SETTINGS = { user_id: USER_ID, provider: 'openai-compatible', base_url: 'https://api.example.test/v1', model: 'test-model', temperature: 0.1, enabled: true };

await mkdir(outputDir, { recursive: true });

function installFakeClock(fixedIso) {
  const fixed = Date.parse(fixedIso);
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(fixed); else super(...args); }
    static now() { return fixed; }
  }
  window.Date = FixedDate;
}

// Deterministic in-page Supabase stand-in. It returns only the tables the
// workbench needs for boot; no network, token or external resource is used.
function installFakeBackend(config) {
  const state = {
    orders: config.orders || [], incomes: config.incomes || [], ledger: config.ledger || [],
    conversations: config.conversations || [], messages: config.messages || [], contexts: config.contexts || [],
    drafts: config.drafts || [], profile: config.profile, features: config.features || [],
    aiSettings: config.aiSettings || null,
    counts: {}, delayMs: Number(config.delayMs || 0), delayTables: config.delayTables || [],
  };
  window.__bench = state;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rowsFor = table => {
    if (table === 'orders') return state.orders;
    if (table === 'other_income') return state.incomes;
    if (table === 'ledger_transactions') return state.ledger;
    if (table === 'profiles') return state.profile ? [state.profile] : [];
    if (table === 'user_feature_permissions') return state.features.map(feature_key => ({ user_id: config.userId, feature_key, enabled: true }));
    if (table === 'assistant_conversations') return state.conversations;
    if (table === 'assistant_messages') return state.messages;
    if (table === 'assistant_context') return state.contexts;
    if (table === 'assistant_pending_actions') return [];
    if (table === 'order_intake_drafts') return state.drafts;
    if (table === 'ai_settings') return state.aiSettings ? [state.aiSettings] : [];
    if (['assistant_knowledge', 'assistant_memories', 'quality_issue_actions', 'hotel_profiles', 'assistant_runs', 'assistant_tool_calls'].includes(table)) return [];
    return [];
  };
  function query(table) {
    let filters = [], orderSpecs = [], limitN = null, rangeArg = null, countExact = false, operation = 'select', payload = null;
    const builder = {};
    const chain = () => builder;
    builder.select = (_select, options) => { if (options?.count === 'exact') countExact = true; return chain(); };
    builder.eq = (column, value) => { filters.push(row => String(row?.[column] ?? '') === String(value)); return chain(); };
    builder.neq = (column, value) => { filters.push(row => String(row?.[column] ?? '') !== String(value)); return chain(); };
    builder.gt = (column, value) => { filters.push(row => String(row?.[column] ?? '') > String(value)); return chain(); };
    builder.gte = (column, value) => { filters.push(row => String(row?.[column] ?? '') >= String(value)); return chain(); };
    builder.lt = (column, value) => { filters.push(row => String(row?.[column] ?? '') < String(value)); return chain(); };
    builder.lte = (column, value) => { filters.push(row => String(row?.[column] ?? '') <= String(value)); return chain(); };
    builder.in = (column, values) => { const set = new Set((values || []).map(String)); filters.push(row => set.has(String(row?.[column] ?? ''))); return chain(); };
    builder.order = (column, options = {}) => { orderSpecs.push({ column, ascending: options.ascending !== false }); return chain(); };
    builder.limit = count => { limitN = Number(count); return chain(); };
    builder.range = (from, to) => { rangeArg = [Number(from), Number(to)]; return chain(); };
    builder.insert = value => { operation = 'insert'; payload = value; return chain(); };
    builder.update = value => { operation = 'update'; payload = value; return chain(); };
    builder.delete = () => { operation = 'delete'; return chain(); };
    builder.upsert = value => { operation = 'upsert'; payload = value; return chain(); };
    const apply = () => {
      let rows = rowsFor(table).filter(row => filters.every(filter => filter(row)));
      if (orderSpecs.length) {
        rows = rows.slice().sort((left, right) => {
          for (const spec of orderSpecs) {
            const a = left?.[spec.column], b = right?.[spec.column];
            if (String(a ?? '') === String(b ?? '')) continue;
            const direction = String(a ?? '') < String(b ?? '') ? -1 : 1;
            return spec.ascending ? direction : -direction;
          }
          return String(left?.id ?? '').localeCompare(String(right?.id ?? ''));
        });
      }
      const total = rows.length;
      if (rangeArg) rows = rows.slice(rangeArg[0], rangeArg[1] + 1);
      if (limitN !== null) rows = rows.slice(0, limitN);
      return { rows, total };
    };
    builder.execute = async () => {
      state.counts[table] = (state.counts[table] || 0) + 1;
      if (state.delayMs && state.delayTables.includes(table)) await sleep(state.delayMs);
      if (operation === 'insert') {
        const inserted = (Array.isArray(payload) ? payload : [payload]).filter(Boolean);
        if (table === 'assistant_messages') state.messages.push(...inserted);
        else if (table === 'assistant_conversations') state.conversations.push(...inserted);
        else if (table === 'assistant_context') state.contexts.push(...inserted);
        else if (table === 'order_intake_drafts') state.drafts.push(...inserted);
        return { data: inserted, error: null };
      }
      if (operation === 'update') {
        const { rows } = apply();
        for (const row of rows) Object.assign(row, payload || {});
        if (table === 'assistant_conversations') state.conversations = state.conversations.map(row => rows.includes(row) ? Object.assign({}, row, payload || {}) : row);
        return { data: null, error: null };
      }
      if (operation === 'delete') {
        const { rows } = apply();
        const remove = new Set(rows);
        for (const target of ['assistant_messages', 'assistant_context', 'order_intake_drafts']) {
          if (table === target) state[target === 'assistant_messages' ? 'messages' : target === 'assistant_context' ? 'contexts' : 'drafts'] = state[target === 'assistant_messages' ? 'messages' : target === 'assistant_context' ? 'contexts' : 'drafts'].filter(row => !remove.has(row));
        }
        return { data: null, error: null };
      }
      if (operation === 'upsert') {
        const incoming = Array.isArray(payload) ? payload : [payload];
        if (table === 'assistant_context') {
          for (const row of incoming) {
            const index = state.contexts.findIndex(item => item.conversation_id === row.conversation_id);
            if (index >= 0) state.contexts[index] = { ...state.contexts[index], ...row }; else state.contexts.push(row);
          }
        }
        return { data: incoming, error: null };
      }
      const { rows, total } = apply();
      return { data: rows, count: countExact ? total : null, error: null };
    };
    builder.maybeSingle = async () => { const result = await builder.execute(); return { data: result.data?.[0] || null, error: null, count: result.count }; };
    builder.single = async () => { const result = await builder.execute(); return { data: result.data?.[0] || null, error: null, count: result.count }; };
    builder.then = (resolvePromise, rejectPromise) => builder.execute().then(resolvePromise, rejectPromise);
    return builder;
  }
  const session = { access_token: 'round8-test-token', refresh_token: 'round8-test-refresh', expires_at: 9999999999, user: { id: config.userId, email: config.email, aud: 'authenticated', role: 'authenticated' } };
  const diagTraceList = [{
    trace_id: 'trq-ui-round10-0001', user_id: config.userId, conversation_id: 'conv-diag', entry: 'direct',
    status: 'completed', started_at: '2027-01-02T00:00:00.000Z', completed_at: '2027-01-02T00:00:00.123Z',
    duration_ms: 123, query: { hotel_name: 'Synthetic Grand Hotel', city: 'Testville', check_in: '2027-03-10', check_out: '2027-03-12' },
    permission_snapshot: { role: 'admin', customer_view: false }, decision: { identity_match_source: 'confirmed_hotel_profile' },
    result_summary: { row_summaries: [{ channel_id: 'flybest', channel_label: '权益价渠道二', status: 'ok', offer_count: 1 }], offer_sources: 1 },
    anomaly: true, sample_allowed: true, sample_storage: 'retained_redacted', tool_name: 'compare_travel_hotels',
  }];
  const diagOffers = [{
    trace_id: 'trq-ui-round10-0001', channel_id: 'flybest', channel_label: '权益价渠道二',
    source_row_id: 'fbrow_fixture_0001', raw_index: 0, offer_id: 'offer_fixture_0001', customer_offer_id: 'offer_fixture_0001',
    price_kind: 'perks', parse_status: 'parsed', parse_reasons: [], field_basis: { amount: 'priceLine', taxBasis: 'priceLine' },
    classification: 'advisor_perks', visibility_internal: true, visibility_customer: true, filter_reasons: [],
    group_key: 'perks|Deluxe King|VIRTUOSO', group_representative: true, page: 1, model_referenced: true,
    display_status: 'unknown', currency: 'USD', total_price: 500, price_per_night: 250, tax_included: true,
    room_name: 'Deluxe King', rate_plan_name: 'VIRTUOSO', meal_plan: '含早', cancellation_summary: '取消条款未注明',
    benefits_summary: '每日双人早餐、$100 消费额度',
  }];
  const diagTrace = {
    ...diagTraceList[0],
    retention_until: '2027-04-02T00:00:00.000Z', sample_retention_until: '2027-01-09T00:00:00.000Z',
    parent_trace_id: null, model_referenced_offer_ids: ['offer_fixture_0001'],
    events: [{ at: '2027-01-02T00:00:00.010Z', kind: 'model_tool_call', payload: { tool_name: 'compare_travel_hotels' } }],
  };
  const diagChannels = [{
    trace_id: 'trq-ui-round10-0001', channel_id: 'flybest', channel_label: '权益价渠道二', role: 'benefits',
    status: 'ok', message: '', cache_hit: false, requested: true, latency_ms: 123,
    upstream_declared_rows: 1, upstream_received_rows: 1, upstream_truncated: false, identity_lookup: 'profile+flybest_response',
  }];
  const diagIdentity = [{
    user_id: config.userId, match_key: '["testville","synthetic grand hotel"]', city: 'Testville',
    hotel_name: 'Synthetic Grand Hotel', hotel_name_en: 'Synthetic Grand Hotel', owner_email: config.email,
    chain_code: 'ZZ', hotel_code: '00123', sabre_code: 'ZZ 00123', directrate_hotel_code: '', loyalty_program: '',
    provider_id: 'synthetic-provider', points_eligibility: 'unknown', perks_eligibility: 'confirmed',
    sabre_identity_status: 'verified', sabre_identity_source: 'mytour+flybest_response', sabre_identity_aid: 'AI-SYNTH',
    sabre_verified_at: '2027-01-02T00:00:00.000Z', sabre_validation_note: '', sabre_manual_lock: false, identity_version: 1,
  }];
  const diagReplayResult = {
    kind: 'hotel_channel_comparison', customer_pricing: false, read_only: true,
    query: { hotel_name: 'Synthetic Grand Hotel', city: 'Testville', check_in: '2027-03-10', check_out: '2027-03-12' },
    retrieved_at: '2027-01-02T00:00:00.000Z', notes: [], comparable_groups: [], reference_groups: [],
    rows: [{ row_id: 'row_fixture', channel_id: 'flybest', channel_label: '权益价渠道二', status: 'ok', retrieved_at: '2027-01-02T00:00:00.000Z', offers: [{ offer_id: 'offer_fixture_0001', source_row_id: 'fbrow_fixture_0001', price_kind: 'perks', currency: 'USD', total_price: 500, room_name: 'Deluxe King' }] }],
  };
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => ({ error: null }) },
    from: table => query(table),
    functions: { invoke: async (name, options = {}) => {
      if (name !== 'admin-travel-diagnostics') return { data: { hotels: [] }, error: null };
      const body = options.body || {};
      const payload = (() => {
        if (body.action === 'list_traces') return { traces: diagTraceList, total: 1, limit: 100, offset: 0, generatedAt: '2027-01-02T00:00:00.000Z' };
        if (body.action === 'get_trace' || body.action === 'export_trace') return { trace: diagTrace, channels: diagChannels, offers: diagOffers, displays: [], alerts: [], retention: { metadata_until: diagTrace.retention_until, sample_until: diagTrace.sample_retention_until, sample_storage: diagTrace.sample_storage }, generatedAt: '2027-01-02T00:00:00.000Z' };
        if (body.action === 'list_identities') return { identities: diagIdentity, retentionPermissionConfigured: true };
        if (body.action === 'identity_history') return { history: [{ changed_at: '2027-01-02T00:00:00.000Z', change_type: 'verified_saved', previous_chain_code: '', previous_hotel_code: '', new_chain_code: 'ZZ', new_hotel_code: '00123', new_status: 'verified', source: 'mytour+flybest_response', note: '', trace_id: 'trq-ui-round10-0001' }] };
        if (body.action === 'replay_trace') return { trace_id: 'trq-ui-round10-0001', replayable: true, fixed_at: '2027-01-02T00:00:00.123Z', result: diagReplayResult, diff: { summary: { added: 0, removed: 0, changed: 0, before_rows: 1, after_rows: 1, before_offers: 1, after_offers: 1 }, channel_differences: [] }, limitations: [], original_available: true, note: '离线重放未发送供应商/模型请求，未写订单、渠道统计、缓存或酒店身份资料。' };
        if (body.action === 'identity_action') return { saved: true, action: `admin_${body.operation || 'lock'}`, reason: `admin_${body.operation || 'lock'}` };
        if (body.action === 'save_replay_sample') return { id: 'sample-fixture' };
        if (body.action === 'cleanup') return { cleared_samples: 0, deleted_traces: 0 };
        return { trace_id: body.trace_id || '', deleted: true };
      })();
      return { data: { data: payload }, error: null };
    } },
    channel: () => { const channel = { on() { return channel; }, subscribe() { return channel; } }; return channel; },
    removeChannel: async () => ({ error: null }),
  }) };
}

// Only /functions/v1/ai-accounting is intercepted. The UI itself uses the
// real fetch, ReadableStream reader and TextDecoder path.
function installQuoteTestNetwork() {
  const state = window.__r8Net = { calls: [], chatCalls: [], nextId: 0, travelBehavior: 'stream', chatAnswer: '已切换为对话查价（测试桩）。', chatTravelResults: null, chatTravelContextProtected: false };
  const encoder = new TextEncoder();
  const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function (input, init = {}) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!url.includes('/functions/v1/ai-accounting')) return originalFetch(input, init);
    let body = {};
    try { body = JSON.parse(String(init?.body || '{}')); } catch {}
    const call = { id: ++state.nextId, mode: body.mode || '', body, at: performance.now(), aborted: false, arrivedAt: null, pushes: 0 };
    state.calls.push(call);
    if (body.mode === 'travel_quote') {
      if (state.travelBehavior === 'unsupported') return json({ error: 'Unsupported mode: travel_quote' }, 404);
      if (state.travelBehavior === 'legacy_text_error') return json({ error: '请输入 1 到 2000 字的内容' }, 400);
      if (state.travelBehavior === 'server_error') return json({ error: '查价服务暂时不可用，请稍后重试。' }, 503);
      let controllerRef = null;
      const stream = new ReadableStream({
        start(controller) {
          controllerRef = controller;
          call.pushBytes = bytes => {
            if (call.arrivedAt === null) call.arrivedAt = performance.now();
            call.pushes += 1;
            controller.enqueue(bytes);
          };
          call.pushText = text => call.pushBytes(encoder.encode(String(text)));
          call.close = () => { try { controller.close(); } catch {} };
          call.fail = error => { try { controller.error(error); } catch {} };
        },
      });
      const signal = init && init.signal;
      if (signal) signal.addEventListener('abort', () => {
        call.aborted = true;
        call.abortedAt = performance.now();
        try { controllerRef.error(new DOMException('Aborted', 'AbortError')); } catch {}
      }, { once: true });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
    }
    if (body.mode === 'chat') {
      state.chatCalls.push({ ...body, at: performance.now() });
      return json({
        data: {
          answer: state.chatAnswer,
          ...(state.chatTravelResults ? { travel_results: state.chatTravelResults } : {}),
          ...(state.chatTravelContextProtected ? { travel_context_protected: true } : {}),
        },
        tool_calls: [],
      }, 200);
    }
    return json({ error: 'Unsupported mode' }, 400);
  };
}

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const file = resolve(publicDir, relative);
    if (!file.startsWith(publicDir)) throw new Error('invalid path');
    const body = await readFile(file);
    response.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    response.end(body);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found');
  }
});
await new Promise(listen => server.listen(0, '127.0.0.1', listen));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

const fixtures = {};
for (const name of ['guangzhou-rosewood', 'points-hotel', 'multiroom-children', 'timeout-mixed']) {
  for (const audience of ['internal', 'customer']) {
    const key = `${name}-${audience}`;
    const parsed = JSON.parse(await readFile(resolve(fixtureDir, `events-${key}.json`), 'utf8'));
    parsed.result = parsed.events.at(-1).result;
    fixtures[key] = parsed;
  }
}

function conversation(id, title, offset) {
  return { id, user_id: USER_ID, title, summary: '酒店查价', status: 'active', created_at: iso(0), updated_at: iso(offset) };
}
function message(id, conversationId, role, content, metadata, offset) {
  return { id, conversation_id: conversationId, user_id: USER_ID, role, content, metadata: metadata || {}, created_at: iso(offset) };
}
function appConfig({ features, messages = [], conversations, aiSettings = null, profileRole }) {
  return {
    userId: USER_ID, email: USER_EMAIL, features, orders: [], incomes: [], ledger: [],
    conversations, messages, contexts: [], drafts: [], aiSettings,
    profile: {
      user_id: USER_ID, email: USER_EMAIL, display_name: '合成测试账号',
      role: profileRole || (features.includes('settings.manage') ? 'admin' : 'user'), account_status: 'approved',
      approved_at: '2026-01-01T00:00:00.000Z', approved_by: null, rejected_reason: '',
      created_at: '2026-01-01T00:00:00.000Z', updated_at: FIXED_NOW,
    },
  };
}

const browser = await chromium.launch({ executablePath: edgePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const timing = {};
const extraShots = [];

async function openApp(options) {
  const {
    viewport, features, messages = [], conversations, aiSettings = null,
    imageFailures = [], reducedMotion = 'no-preference', profileRole,
  } = options;
  const context = await browser.newContext({ viewport, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion });
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (url.includes('/vendor/supabase/supabase-js.min.js')) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    if (url.startsWith(baseUrl)) return route.continue();
    if (imageFailures.some(prefix => url.startsWith(prefix))) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing test image' });
    return route.abort();
  });
  await context.addInitScript(installFakeClock, FIXED_NOW);
  await context.addInitScript(installFakeBackend, appConfig({ features, messages, conversations, aiSettings, profileRole }));
  await context.addInitScript(installQuoteTestNetwork);
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  try {
    await page.waitForFunction(() => performance.getEntriesByName('r6:full-ready').length > 0, null, { timeout: 30000 });
  } catch {
    throw new Error(`App boot did not complete. pageErrors=${pageErrors.join(' | ')} console=${consoleErrors.join(' | ')}`);
  }
  await page.evaluate(() => { if (typeof activeView !== 'undefined' && activeView !== 'ai') showView('ai'); });
  await page.waitForFunction(() => document.getElementById('aiView')?.classList.contains('active'));
  await page.waitForTimeout(120);
  return { context, page, pageErrors, consoleErrors };
}

function assertNoPageErrors(app, label) {
  assert.deepEqual(app.pageErrors, [], `${label}: no page exceptions: ${app.pageErrors.join(' | ')}`);
  const unexpected = app.consoleErrors.filter(text => !/Failed to load resource|Content Security Policy directive|frame-ancestors/i.test(text));
  assert.deepEqual(unexpected, [], `${label}: no unexpected console errors: ${unexpected.join(' | ')}`);
}

const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
const roundMs = value => Math.round(value * 10) / 10;
async function textOf(page, selector) {
  return normalize(await page.locator(selector).first().innerText());
}
async function shot(page, name) {
  await page.waitForTimeout(120);
  await page.screenshot({ path: resolve(outputDir, name) });
  extraShots.push(name);
}
async function scrollPanelTo(page, selector, block = 'start') {
  await page.locator(selector).first().evaluate((element, position) => {
    element.scrollIntoView({ block: position, behavior: 'instant' });
  }, block);
  await page.waitForTimeout(80);
}
async function panelTop(page) {
  await page.evaluate(() => { const panel = document.getElementById('assistantConversation'); if (panel) panel.scrollTop = 0; });
  await page.waitForTimeout(80);
}
async function panelBottom(page) {
  await page.evaluate(() => {
    const panel = document.getElementById('assistantConversation');
    if (!panel) return;
    const previous = panel.style.scrollBehavior;
    panel.style.scrollBehavior = 'auto';
    panel.scrollTop = panel.scrollHeight;
    panel.style.scrollBehavior = previous;
  });
  await page.waitForTimeout(80);
}

function eventsFor(fixture, requestId, conversationId, customerPricing = false) {
  return fixture.events.map(event => ({
    ...event, request_id: requestId, conversation_id: conversationId,
    customer_pricing: typeof event.customer_pricing === 'boolean' ? event.customer_pricing : customerPricing,
  }));
}
const rawSse = events => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
async function pushRaw(page, callId, text) {
  return page.evaluate(({ id, value }) => {
    const call = window.__r8Net.calls.find(item => item.id === id);
    if (!call || !call.pushText) throw new Error(`Missing live test stream ${id}`);
    const at = performance.now();
    call.pushText(value);
    return at;
  }, { id: callId, value: text });
}
async function pushRawSplit(page, callId, text) {
  const bytes = Buffer.from(text, 'utf8');
  let split = bytes.findIndex(byte => byte >= 0xE4 && byte <= 0xE9);
  split = split >= 0 ? split + 1 : Math.floor(bytes.length / 2);
  return page.evaluate(({ id, value, splitAt }) => {
    const call = window.__r8Net.calls.find(item => item.id === id);
    if (!call || !call.pushBytes) throw new Error(`Missing live test stream ${id}`);
    const encoded = new TextEncoder().encode(value);
    const at = performance.now();
    call.pushBytes(encoded.slice(0, splitAt));
    call.pushBytes(encoded.slice(splitAt));
    return at;
  }, { id: callId, value: text, splitAt: split });
}
async function waitForTravelCalls(page, count) {
  await page.waitForFunction(n => window.__r8Net.calls.filter(call => call.mode === 'travel_quote').length >= n, count);
  return page.evaluate(() => window.__r8Net.calls.filter(call => call.mode === 'travel_quote').length);
}
async function closeLiveCall(page, callId) {
  await page.evaluate(id => {
    const call = window.__r8Net.calls.find(item => item.id === id);
    if (!call || !call.close) throw new Error(`Missing live test stream ${id}`);
    call.close();
  }, callId);
}
async function callIdByRequest(page, requestId) {
  return page.evaluate(id => {
    const call = window.__r8Net.calls.find(item => item.body && item.body.request_id === id);
    return call ? call.id : 0;
  }, requestId);
}
async function directQuoteCallIds(page) {
  return page.evaluate(() => window.__r8Net.calls.filter(call => call.mode === 'travel_quote').map(call => ({ id: call.id, requestId: call.body.request_id, conversationId: call.body.conversation_id })));
}

function directQuoteMetadata(fixture, requestId) {
  return {
    direct_travel_quote: true,
    travel_results: [fixture.result],
    round8_query: { request_id: requestId, conversation_id: 'conv-r8', elapsed_ms: fixture.events.at(-1).elapsed_ms, source: 'form' },
  };
}

async function scenarioInternalDesktop() {
  const fixture = fixtures['guangzhou-rosewood-internal'];
  const convId = 'conv-r8';
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '广州瑰丽查价', 30)],
    messages: [
      message('m-user', convId, 'user', '查一下 2027-03-15 至 2027-03-17 的广州瑰丽', {}, 10),
      message('m-quote', convId, 'assistant', '酒店查价结果', directQuoteMetadata(fixture, 'r8-guangzhou-rosewood'), 20),
    ],
  });
  const { page } = app;
  try {
    await page.waitForSelector('.r8-quote-board');
    await page.waitForFunction(() => document.querySelectorAll('.r8-rate-row').length === 6);

    const metaTexts = (await page.locator('.assistant-message-meta small').allInnerTexts()).map(normalize);
    assert.equal(metaTexts.length, 2);
    assert.ok(metaTexts.some(text => text.startsWith('酒店查价')), 'direct quote message meta must say 酒店查价');
    assert.ok(metaTexts.some(text => text.startsWith('你')), 'user message meta must stay');
    assert.equal(await page.locator('.assistant-message .assistant-md').filter({ hasText: '酒店查价结果' }).count(), 0, 'direct quote must not duplicate its payload as body text');

    await page.waitForFunction(() => document.querySelector('.r8-quote-board') && document.querySelectorAll('.r8-rate-row').length === 6);
    assert.equal(await page.locator('.r8-quote-board.is-internal').count(), 1);
    assert.equal(await page.locator('.r8-select-button').count(), 6);
    assert.equal(await page.locator('.r8-rate-table').count(), 4, 'one table per channel');
    assert.match(await textOf(page, '.r8-result-meta'), /4 个渠道 · 6 个方案 · 4 个房型/);
    assert.equal(await page.locator('.r8-more-button').count(), 0, 'old card-only duplicate control is gone');
    assert.equal(await page.locator('.r8-room-group').count(), 0, 'old room-card groups are gone');
    assert.equal(await page.locator('.r8-other-rooms').count(), 0, 'Guangzhou has a single room group');
    assert.equal(await page.locator('.r8-points-panel').count(), 0, 'Guangzhou must not show an empty award panel');
    assert.equal(await page.locator('.r8-badge-strict').count(), 0, 'no strict comparable group means no lowest badge');
    assert.match(await textOf(page, '.r8-quote-board'), /参考比较/);
    assert.match(await textOf(page, '.r8-quote-board'), /内部参考/);
    assert.equal(await page.locator('#aiAccountingText').count(), 1);
    assert.equal(await page.locator('#assistantMaterialFiles').count(), 1);
    assert.equal(await page.locator('#aiParseButton').count(), 1);
    assert.equal(await page.locator('#round8QuoteEntry').isVisible(), true);
    assert.equal(await page.locator('[data-r8-open-quote]').isDisabled(), true, 'preview starts disabled without a selection');
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'loading a saved card must not call any backend');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'desktop page must not scroll horizontally');

    await panelTop(page);
    await shot(page, '01-desktop-internal-top.png');

    // Filters are local only. A no-breakfast filter should leave the one Room-only offer.
    await page.locator('[data-r8-meal="none"]').click();
    assert.match(await textOf(page, '.r8-result-meta'), /筛选结果/);
    const noneBreakfastTexts = (await page.locator('.r8-rate-row .r8-rate-meal').allInnerTexts()).map(normalize);
    assert.ok(noneBreakfastTexts.length >= 1);
    assert.ok(noneBreakfastTexts.every(text => text === '无早'));
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'breakfast filter must not fetch');

    // Unknown vs zero breakfast: the filter only matches breakfast_count === 0/2,
    // never an offer with a null count.
    const breakfastCounts = await page.evaluate(() => [...document.querySelectorAll('.r8-rate-row')].map(offer => offer.querySelector('.r8-rate-meal')?.textContent.trim()));
    assert.ok(breakfastCounts.every(text => text === '无早'));
    await page.locator('.r8-controls [data-r8-cancel-free]').click();
    assert.ok(await page.locator('.r8-empty-filter').isVisible(), 'no-breakfast + free-cancel should produce the filter empty state');
    assert.match(await textOf(page, '.r8-empty-filter'), /这些条件下暂时没有方案/);
    assert.match(await textOf(page, '.r8-empty-filter'), /筛选不会发起新的查价/);
    await page.locator('.r8-empty-filter [data-r8-clear-filters]').click();
    assert.equal(await page.locator('.r8-rate-row').count(), 6);

    // Per-night / whole-stay only switches the local presentation.
    await page.locator('[data-r8-unit="stay"]').click();
    assert.equal(await page.locator('.r8-rate-total.is-primary').count(), 6);
    assert.equal(await page.locator('.r8-rate-avg.is-primary').count(), 0);
    assert.match(await textOf(page, '.r8-rate-row .r8-rate-total.is-primary'), /¥4,100/);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'unit switch must not fetch');
    await page.locator('[data-r8-unit="night"]').click();
    assert.equal(await page.locator('.r8-rate-avg.is-primary').count(), 6);
    assert.match(await textOf(page, '.r8-rate-row .r8-rate-avg.is-primary'), /¥2,050/);

    // Selecting binds the server quote reference, not a price computed locally.
    await page.locator('.r8-rate-row .r8-select-button').first().click();
    assert.equal(await page.locator('.r8-rate-row.is-selected').count(), 1);
    assert.equal(await page.locator('.r8-selection.has-selection').count(), 1);
    assert.match(await textOf(page, '.r8-selection'), /已选方案/);
    assert.match(await textOf(page, '.r8-selection'), /对客 ¥4,387/);
    assert.equal(await page.locator('[data-r8-open-quote]').isEnabled(), true);
    assert.equal(await page.evaluate(() => travelCompareSelection.size), 1);
    const selectedKey = await page.evaluate(() => [...travelCompareSelection.keys()][0]);
    assert.match(selectedKey, /^r8\|/);
    const selectedEntry = await page.evaluate(() => [...travelCompareSelection.values()][0]);
    assert.equal(selectedEntry.account_id, USER_ID);
    assert.equal(selectedEntry.conversation_id, convId);
    assert.equal(selectedEntry.price_locked, true);
    assert.equal(selectedEntry.customer_total_price, 4387);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'selection must not fetch');

    // A repeated activation of the same control must not duplicate the selection.
    await page.evaluate(() => {
      document.querySelector('.r8-rate-row .r8-select-button').click();
      document.querySelector('.r8-rate-row .r8-select-button').click();
    });
    assert.equal(await page.evaluate(() => travelCompareSelection.size), 1);
    assert.equal(await page.locator('.r8-rate-row.is-selected').count(), 1);

    await scrollPanelTo(page, '.r8-selection', 'center');
    await shot(page, '02-desktop-internal-selected.png');

    // Filtering away the selected offer keeps the choice and explains it.
    await page.locator('[data-r8-meal="double"]').click();
    assert.ok(await page.locator('.r8-selection-hidden').isVisible());
    assert.match(await textOf(page, '.r8-selection-hidden'), /选择仍然保留/);
    assert.equal(await page.locator('.r8-rate-row.is-selected').count(), 0);
    assert.equal(await page.evaluate(() => travelCompareSelection.size), 1);
    assert.equal(await page.locator('[data-r8-open-quote]').isEnabled(), true);
    await page.locator('.r8-selection-hidden [data-r8-clear-filters]').click();
    assert.equal(await page.locator('.r8-rate-row.is-selected').count(), 1);

    // Benefits and internal commission are in the row details, not the customer view.
    const benefitsRow = page.locator('.r8-rate-row').filter({ hasText: 'FlyBest' }).first();
    assert.match(normalize(await benefitsRow.innerText()), /含早 \+ ¥100/, 'perk summary is visible in the table row');
    assert.equal(normalize(await benefitsRow.innerText()).includes('预计佣金'), false, 'commission stays in the inline detail');
    assert.equal(await benefitsRow.locator('.r8-badge-soft').count(), 0, 'the duplicate 权益价 badge is suppressed');
    await benefitsRow.locator('[data-r8-rate-details]').click();
    const benefitsPanel = page.locator('.r8-rate-panel').filter({ hasText: 'FlyBest' }).first();
    await benefitsPanel.waitFor();
    const benefitsText = normalize(await benefitsPanel.innerText());
    assert.match(benefitsText, /权益/);
    assert.match(benefitsText, /每日双早/);
    assert.match(benefitsText, /酒店消费额度 CNY 100/);
    assert.match(benefitsText, /预计佣金 ¥312/);
    assert.match(benefitsText, /8%/);
    assert.match(benefitsText, /不是平台承诺或已到账/);
    assert.equal(benefitsText.includes('9%'), false, 'FlyBest must only ever show the backend 8% estimate');
    const commissionPriceBlock = benefitsPanel.locator('.r8-rate-detail-block').filter({ has: page.locator('.r8-rate-commission') });
    assert.match(normalize(await commissionPriceBlock.innerText()), /全程总价/, 'commission must sit inside the price block below its price rows');
    await scrollPanelTo(page, '.r8-rate-panel:has(.r8-rate-commission)', 'center');
    await shot(page, '03-desktop-benefits-expanded.png');

    // Reference groups stay visibly non-strict and never receive a lowest badge.
    await page.locator('.r8-reference-toggle').click();
    await page.waitForFunction(() => !document.querySelector('.r8-reference-body')?.hidden);
    const referenceText = normalize(await page.locator('.r8-reference-body').innerText());
    assert.match(referenceText, /参考比较 · 非严格最低价/);
    assert.match(referenceText, /不是全网最低价/);
    assert.equal(await page.locator('.r8-reference-body .r8-badge-strict').count(), 0);
    assert.equal((await page.locator('.r8-reference-body').innerText()).includes('组内最低'), false);

    // Existing travelQuoteDialog is reused for the selected server quote.
    await scrollPanelTo(page, '.r8-selection', 'end');
    const scrollBefore = await page.evaluate(() => document.getElementById('assistantConversation').scrollTop);
    await page.locator('[data-r8-open-quote]').click();
    await page.waitForSelector('#travelQuoteDialog[open]');
    const dialogText = normalize(await page.locator('#travelQuoteDialog').innerText());
    assert.match(dialogText, /客户报价预览/);
    assert.match(dialogText, /Rosewood Guangzhou/);
    assert.match(dialogText, /Deluxe King Room/);
    assert.match(dialogText, /对客总价/);
    assert.match(dialogText, /4,387/);
    assert.equal(await page.locator('#travelQuotePrice').inputValue(), '4387');
    assert.equal(await page.locator('#travelQuotePrice').isDisabled(), true, 'server-priced quote must be locked');
    for (const forbidden of ['佣金', '内部', '积分', '税前', 'Directrate', 'Trivago', 'RollingGo', '渠道参考价']) {
      assert.equal(dialogText.includes(forbidden), false, `customer quote preview must not contain ${forbidden}`);
    }
    const quoteCopy = await page.evaluate(async () => {
      window.__r9QuoteCopy = '';
      const original = copyAssistantText;
      copyAssistantText = async text => {
        window.__r9QuoteCopy = String(text);
        return true;
      };
      document.querySelector('[data-copy-travel-quote]')?.click();
      await new Promise(resolve => setTimeout(resolve, 30));
      copyAssistantText = original;
      return window.__r9QuoteCopy;
    });
    assert.match(quoteCopy, /Rosewood Guangzhou/);
    assert.match(quoteCopy, /对客总价：¥4,387/, 'the copied quote must use the server-priced customer total');
    for (const forbidden of ['佣金', '内部', '积分', '税前', 'Directrate', 'Trivago', 'RollingGo']) {
      assert.equal(quoteCopy.includes(forbidden), false, `copied customer quote must not contain ${forbidden}`);
    }
    await shot(page, '04-desktop-customer-quote-preview.png');
    await page.locator('#travelQuoteDialog [data-close="travelQuoteDialog"]').click();
    await page.waitForFunction(() => !document.getElementById('travelQuoteDialog')?.open);
    const scrollAfter = await page.evaluate(() => document.getElementById('assistantConversation').scrollTop);
    assert.ok(Math.abs(scrollAfter - scrollBefore) <= 2, 'closing the preview keeps the conversation scroll position');
    assert.equal(await page.locator('.r8-rate-row.is-selected').count(), 1);
    assert.equal(await page.evaluate(() => travelCompareSelection.size), 1);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'previewing must not make a supplier call');

    // Revoking the internal price permission clears live/card data, selection and dialog.
    await page.locator('[data-r8-open-quote]').click();
    await page.waitForSelector('#travelQuoteDialog[open]');
    await page.evaluate(() => {
      currentFeatures.delete('travel.raw_price');
      applyFeatureVisibility();
    });
    await page.waitForFunction(() => !document.querySelector('.r8-quote-board'));
    assert.equal(await page.locator('#travelQuoteDialog').evaluate(element => element.open), false, 'revocation closes an open quote dialog');
    assert.equal(await page.evaluate(() => [...travelCompareSelection.keys()].filter(key => key.startsWith('r8|')).length), 0);
    assert.equal(await page.locator('.assistant-message.assistant').count(), 0, 'internal message must not remain in the DOM after revocation');
    assert.equal((await page.locator('#assistantConversation').innerText()).includes('内部收益参考'), false);

    await page.evaluate(() => {
      currentFeatures.add('travel.raw_price');
      applyFeatureVisibility();
      renderAssistantConversation();
    });
    await page.waitForSelector('.r8-quote-board');
    assert.equal(await page.locator('.r8-rate-row.is-selected').count(), 0, 'revoked selection stays cleared after permission returns');

    // Session reset must drop hidden DOM as well as maps (logout/account switch).
    await page.locator('.r8-rate-row .r8-select-button').first().click();
    assert.equal(await page.evaluate(() => travelCompareSelection.size), 1);
    await page.evaluate(() => clearSessionScopedState());
    assert.equal(await page.evaluate(() => [...travelCompareSelection.keys()].filter(key => key.startsWith('r8|')).length), 0);
    assert.equal(await page.locator('.r8-quote-board').count(), 0, 'sign-out clears rendered quote DOM');
    assert.equal(await page.locator('#travelQuoteDialog').evaluate(element => element.open), false);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'internal desktop');
}

async function scenarioCustomerAndLegacy() {
  const customerFixture = fixtures['guangzhou-rosewood-customer'];
  const internalFixture = fixtures['guangzhou-rosewood-internal'];
  const convId = 'conv-customer';
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: CUSTOMER_FEATURES,
    conversations: [conversation(convId, '对客查价', 30)],
    messages: [
      message('cust-user', convId, 'user', '请查广州瑰丽 3 月 15 日到 17 日', {}, 10),
      message('cust-quote', convId, 'assistant', '酒店查价结果', directQuoteMetadata(customerFixture, 'r8-customer-view'), 20),
    ],
  });
  const { page } = app;
  try {
    await page.waitForSelector('.r8-quote-board.is-customer');
    await page.waitForFunction(() => document.querySelectorAll('.r8-rate-row').length >= 3);
    assert.equal(await page.evaluate(() => canFeature('travel.raw_price')), false);
    assert.equal(await page.locator('[data-r8-select-offer]').count(), 0, 'customer view never exposes internal selection');
    assert.equal(await page.locator('[data-r8-open-quote]').count(), 0);
    assert.equal(await page.locator('.r8-points-panel').count(), 0);
    assert.equal(await page.locator('.r8-internal-block').count(), 0);
    assert.equal(await page.locator('.r8-rate-internal').count(), 0, 'customer rows never render the internal block');
    assert.equal(await page.locator('.r8-rate-commission').count(), 0, 'customer rows never render the internal commission block');
    assert.equal(await page.locator('.r8-controls').count(), 1, 'customer can still filter local offers');
    assert.match(await textOf(page, '.r8-customer-note'), /参考价，不锁价、不预订/);
    const customerBoard = normalize(await page.locator('.r8-quote-board').innerText());
    for (const forbidden of ['佣金', '返佣', '税前', '积分', '内部', 'Directrate', 'Trivago', 'Skiplagged', 'RollingGo', 'FlyBest', '渠道参考价', '沙盒', '预计佣金']) {
      assert.equal(customerBoard.includes(forbidden), false, `customer board must not contain ${forbidden}`);
    }
    const customerHtml = await page.locator('.r8-quote-board').evaluate(element => element.outerHTML);
    for (const forbidden of ['commission_estimate', 'channel_id', 'price_basis', 'is_sandbox', 'latency_ms', 'planning', 'customer_quotes', 'points_']) {
      assert.equal(customerHtml.includes(forbidden), false, `customer DOM must not carry ${forbidden}`);
    }
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0);
    await panelTop(page);
    await shot(page, '05-desktop-customer-view.png');

    // Even if a historical internal result is handed to the renderer while the
    // account has lost raw-price permission, it must not paint hotel/channel data.
    const blockedResult = await page.evaluate(internal => {
      const html = window.Round8QuoteUI.renderHotelResults([internal], { messageId: 'blocked-test' });
      const host = document.createElement('div');
      host.id = 'blocked-test-host';
      host.innerHTML = html;
      document.body.appendChild(host);
      const result = { text: host.innerText, html: host.innerHTML, hasBoard: Boolean(host.querySelector('.r8-quote-board')), hotelShown: host.innerText.includes('Rosewood') };
      host.remove();
      return result;
    }, internalFixture.result);
    assert.equal(blockedResult.hasBoard, false, 'internal result must not render as a board without raw permission');
    assert.equal(blockedResult.hotelShown, false);
    assert.match(blockedResult.text, /内部报价已隐藏/);
    assert.match(blockedResult.text, /已不具备原价查看权限/);
    assert.equal(await page.evaluate(internal => assistantMessageHiddenFromTravelPricing({ role: 'assistant', metadata: { travel_results: [internal] } }), internalFixture.result), true);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'customer view');

  // A legacy customer-safe comparison object has no round-8 row/offer ids and
  // must still be rendered by the old travel-channels renderer.
  const legacy = JSON.parse(JSON.stringify(internalFixture.result));
  for (const row of legacy.rows) {
    delete row.row_id;
    for (const offer of row.offers || []) delete offer.offer_id;
  }
  delete legacy.reference_groups;
  const legacyConv = 'conv-legacy';
  const legacyApp = await openApp({
    viewport: { width: 1366, height: 900 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(legacyConv, '历史查价结果', 30)],
    messages: [
      message('legacy-user', legacyConv, 'user', '帮我比较酒店', {}, 10),
      message('legacy-quote', legacyConv, 'assistant', '旧版比较结果', { travel_results: [legacy] }, 20),
    ],
  });
  try {
    const legacyPage = legacyApp.page;
    await legacyPage.waitForSelector('.travel-compare-board');
    assert.equal(await legacyPage.locator('.r8-quote-board').count(), 0, 'legacy result must not use the round8 board');
    assert.match(await textOf(legacyPage, '.travel-compare-board'), /Rosewood|广州瑰丽|Deluxe/);
    assert.equal(await legacyPage.evaluate(() => window.__r8Net.calls.length), 0, 'opening legacy history must not requery');
  } finally {
    await legacyApp.context.close();
  }
  assertNoPageErrors(legacyApp, 'legacy history');
}

async function scenarioTabletMultiroom() {
  const fixture = JSON.parse(JSON.stringify(fixtures['multiroom-children-internal']));
  const result = fixture.result;
  const longHotel = 'Rosewood Guangzhou 广州瑰丽酒店 · Grand Deluxe Two-Bedroom Residence with City View';
  result.query.hotel_name = longHotel;
  if (result.planning?.hotel) result.planning.hotel.name = longHotel;
  const longRoom = '豪华双卧套房 · Grand Two-Bedroom Deluxe Suite with City View and Private Terrace';
  for (const row of result.rows) {
    for (const offer of row.offers || []) {
      offer.room_name = longRoom;
      offer.bed_class = 'two_bedroom';
      offer.bed_type = '2 King Beds · 双卧双大床';
    }
  }
  const brokenImage = 'https://image-cdn.rollinggo.cn/round8-broken-cover.jpg';
  result.hotel_image_url = brokenImage;
  const convId = 'conv-tablet';
  const app = await openApp({
    viewport: { width: 820, height: 1100 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '多房含儿童', 30)],
    messages: [
      message('tablet-user', convId, 'user', '两大一小？两间房，带两位儿童，5 月 1 日到 3 日', {}, 10),
      message('tablet-quote', convId, 'assistant', '酒店查价结果', directQuoteMetadata(fixture, 'r8-tablet-multiroom'), 20),
    ],
    imageFailures: [brokenImage],
  });
  const { page } = app;
  try {
    await page.waitForSelector('.r8-quote-board');
    await page.waitForSelector('.r8-hotel-photo.is-broken', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('.r8-rate-row').length >= 3);
    const stayText = normalize(await textOf(page, '.r8-stay-line'));
    assert.match(stayText, /5月1日/);
    assert.match(stayText, /5月3日/);
    assert.match(stayText, /2 晚 · 2 间/);
    assert.match(stayText, /每间 2 位成人 · 2 位儿童（8、10 岁）/);
    assert.match(await textOf(page, '.r8-hero'), /Rosewood Guangzhou 广州瑰丽酒店 · Grand Deluxe Two-Bedroom Residence/);
    assert.match(await textOf(page, '.r8-rate-room-name'), /豪华双卧套房 · Grand Two-Bedroom Deluxe Suite/);
    assert.equal(await page.locator('.r8-hotel-photo.is-broken').count(), 1, '404 cover must fall back, not remove the photo slot');
    assert.match(await textOf(page, '.r8-hotel-photo'), /酒店封面待确认/);
    const layout = await page.evaluate(() => {
      const board = document.querySelector('.r8-quote-board').getBoundingClientRect();
      const name = document.querySelector('.r8-hotel-name').getBoundingClientRect();
      const room = document.querySelector('.r8-rate-room-name').getBoundingClientRect();
      const hero = document.querySelector('.r8-hero').getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
        nameRight: name.right, nameHeight: name.height, roomRight: room.right,
        boardRight: board.right, heroRight: hero.right, boardWidth: board.width,
        viewportRight: window.innerWidth,
      };
    });
    assert.ok(layout.scrollWidth <= layout.innerWidth + 1, 'tablet page must not scroll horizontally');
    assert.ok(layout.nameRight <= layout.boardRight + 1, 'long hotel name stays inside the board');
    assert.ok(layout.nameHeight >= 40, 'the bilingual hotel name wraps instead of being clipped');
    assert.ok(layout.roomRight <= layout.boardRight + 1, `long bilingual room name stays inside the room group: ${JSON.stringify(layout)}`);
    assert.ok(layout.heroRight <= layout.viewportRight + 1);
    assert.ok(layout.boardWidth >= 700, 'the tablet card should use the available conversation width');
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0);
    await panelTop(page);
    await shot(page, '06-tablet-multiroom-long-name.png');
    await scrollPanelTo(page, '.r8-rate-row', 'start');
    await shot(page, '07-tablet-multiroom-offers.png');
    await page.locator('.r8-plan-notes > summary').click();
    const planText = normalize(await page.locator('.r8-plan-notes').innerText());
    assert.match(planText, /查询范围与跳过说明/);
    assert.match(planText, /FlyBest 当前不支持携带儿童或多间房，未查询权益价/);
    assert.match(planText, /携程问道默认不自动补查/);
    assert.match(planText, /酒店资料已确认不适用积分兑换/);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'tablet multi-room');
}

async function scenarioMobilePoints() {
  const fixture = fixtures['points-hotel-internal'];
  const convId = 'conv-mobile';
  const app = await openApp({
    viewport: { width: 390, height: 844 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '积分与现金', 30)],
    messages: [
      message('mobile-user', convId, 'user', '请查瑞吉 4 月 10 日到 12 日，两晚，积分也看一下', {}, 10),
      message('mobile-quote', convId, 'assistant', '酒店查价结果', directQuoteMetadata(fixture, 'r8-mobile-points'), 20),
    ],
  });
  const { page } = app;
  try {
    await page.waitForSelector('.r8-quote-board');
    await page.waitForFunction(() => document.querySelectorAll('.r8-rate-row').length >= 5);
    const boardText = normalize(await textOf(page, '.r8-quote-board'));
    assert.match(boardText, /The St\. Regis Guangzhou/);
    assert.match(boardText, /内部参考/);
    assert.match(boardText, /4月10日/);
    assert.match(boardText, /4月12日/);
    assert.equal(await page.locator('.r8-select-button').count(), 4, 'the four cash offers are selectable');
    const pointsRow = page.locator('.r8-rate-row[data-r8-offer-id="offer_e8931f0186437ad4"]');
    assert.equal(await pointsRow.count(), 1, 'the award offer now lives in the Directrate table');
    assert.match(normalize(await pointsRow.innerText()), /Deluxe King Room/);
    assert.match(normalize(await pointsRow.innerText()), /26,750 分\/晚/);
    assert.match(normalize(await pointsRow.innerText()), /53,500 分/);
    assert.equal(await pointsRow.locator('.r8-select-button').count(), 0, 'points cannot be selected for a cash customer quote');
    assert.equal(await page.locator('.r8-rate-row .r8-badge-strict').count(), 0, 'points and ungrouped cash offers have no lowest badge');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'mobile page must not scroll horizontally');
    await scrollPanelTo(page, '.r8-quote-board', 'start');
    await shot(page, '08-mobile-points-top.png');

    await pointsRow.locator('[data-r8-rate-details]').click();
    const pointsPanel = page.locator('.r8-rate-panel').filter({ hasText: '积分参考' }).first();
    await pointsPanel.waitFor();
    const pointsText = normalize(await pointsPanel.innerText());
    assert.match(pointsText, /积分参考/);
    assert.match(pointsText, /53,500 分/);
    assert.match(pointsText, /26,750 分\/晚/);
    assert.match(pointsText, /¥332/);
    assert.match(pointsText, /¥410/);
    assert.match(pointsText, /万豪/);
    assert.match(pointsText, /同条件现金对比/);
    assert.match(pointsText, /¥1,776.2/);
    assert.match(pointsText, /本次兑换价值低于服务端参考基准/);
    assert.doesNotMatch(pointsText, /¥2,193.5|¥417.3|1\.23 倍|同条件现金更划算/, 'the browser must not re-derive a benchmark-based estimate or verdict');
    assert.match(pointsText, /积分计划/);
    assert.match(pointsText, /现金补款/);
    assert.match(pointsText, /额外费用/);
    assert.match(pointsText, /不进入客户报价/);
    await scrollPanelTo(page, '.r8-rate-panel', 'start');
    await shot(page, '09-mobile-points-panel.png');
    await scrollPanelTo(page, '.r8-rate-conclusion', 'center');
    await shot(page, '09b-mobile-points-verdict.png');
    await page.locator('.r8-rate-panel .r8-rate-panel-close').first().click();

    const offerCountBeforeFilter = await page.locator('.r8-rate-row').count();
    await page.locator('[data-r8-meal="double"]').click();
    await page.locator('[data-r8-unit="stay"]').click();
    assert.equal(await page.locator('.r8-chip[data-r8-meal="double"].is-active').count(), 1);
    assert.equal(await page.locator('.r8-chip[data-r8-meal="double"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.r8-unit-button[data-r8-unit="stay"].is-active').count(), 1);
    assert.equal(await page.locator('.r8-rate-total.is-primary').count(), await page.locator('.r8-rate-row').count());
    assert.equal(await page.locator('.r8-rate-avg.is-primary').count(), 0);
    assert.match(await textOf(page, '.r8-result-meta'), /筛选结果/);
    assert.ok(await page.locator('.r8-rate-row').count() <= offerCountBeforeFilter);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'mobile filters and unit switch must not fetch');
    await scrollPanelTo(page, '.r8-controls', 'start');
    await shot(page, '10-mobile-filter-stay.png');
    await scrollPanelTo(page, '.r8-rate-row', 'start');
    assert.match(await textOf(page, '.r8-rate-row .r8-rate-total.is-primary'), /¥1,900/);
    await shot(page, '10b-mobile-stay-price.png');

    await page.locator('.r8-rate-row .r8-select-button').first().click();
    assert.equal(await page.locator('.r8-rate-row.is-selected').count(), 1);
    assert.equal(await page.locator('.r8-selection.has-selection').count(), 1);
    assert.match(await textOf(page, '.r8-selection'), /已选方案/);
    assert.match(await textOf(page, '.r8-selection'), /对客 ¥/);
    assert.equal(await page.locator('[data-r8-open-quote]').isEnabled(), true);
    assert.equal(await page.evaluate(() => travelCompareSelection.size), 1);
    await scrollPanelTo(page, '.r8-selection', 'center');
    await shot(page, '11-mobile-selected.png');
    await scrollPanelTo(page, '.r8-rate-row.is-selected', 'start');
    await shot(page, '11b-mobile-selected-offer.png');
    // No page-level horizontal scrolling after the selection state is added.
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    const mobileTapSizes = await page.evaluate(() => ['[data-r8-meal="double"]', '.r8-select-button', '[data-r8-open-quote]'].map(selector => {
      const element = document.querySelector(selector);
      const rect = element?.getBoundingClientRect();
      return { selector, height: rect ? Math.round(rect.height) : 0 };
    }));
    for (const item of mobileTapSizes) assert.ok(item.height >= 42, `${item.selector} touch target should be at least ~44px, got ${item.height}`);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'mobile points');
}

async function scenarioVipCustomerPoints() {
  const base = fixtures['points-hotel-customer'];
  const internal = fixtures['points-hotel-internal'];
  const sourceRow = internal.result.rows.find(row => row.channel_id === 'directrate');
  assert.ok(sourceRow, 'internal points fixture must have a Directrate row');
  const safeOffers = sourceRow.offers.map(offer => ({
    offer_id: offer.offer_id,
    price_kind: 'points',
    currency: offer.currency,
    room_name: offer.room_name,
    bed_type: offer.bed_type,
    bed_class: offer.bed_class,
    meal_plan: offer.meal_plan,
    breakfast_count: offer.breakfast_count,
    cancel_policy: offer.cancel_policy,
    refundable: offer.refundable,
    cancellation_class: offer.cancellation_class,
    points_per_night: offer.points_per_night,
    points_total: offer.points_total,
    cash_copay: offer.cash_copay,
    cash_fees: offer.points_fees,
    points_program: offer.points_program,
    tax_included: offer.tax_included,
    inventory_status: offer.inventory_status,
    inventory_remaining: offer.inventory_remaining,
    is_on_request: offer.is_on_request,
    hotel_name: offer.hotel_name,
    price_note: '积分房库存、房型和取消条款以酒店集团确认为准；仅展示积分及可能的现金补款。',
    is_customer_price: true,
  }));
  const vipFixture = {
    ...base,
    result: {
      ...base.result,
      rows: [
        ...base.result.rows.map(row => row.channel_label === '高端权益价'
          ? {
              ...row,
              offers: row.offers.map(offer => offer.price_kind === 'perks'
                ? {
                    ...offer,
                    commission_estimate: 136,
                    commission_estimate_percent: 8,
                    commission_estimate_currency: 'CNY',
                    commission_pretax_total: 1700,
                    commission_estimate_note: '预计佣金按全程税前房费 CNY 1,700 × 8% 预估，不是平台承诺或已到账。',
                  }
                : offer),
            }
          : row),
        {
          row_id: 'row_vip_points',
          channel_label: '积分兑换',
          status: 'ok',
          message: '',
          retrieved_at: sourceRow.retrieved_at,
          offers: safeOffers,
          match_summary: sourceRow.match_summary,
        },
      ],
    },
  };
  const convId = 'conv-vip-points';
  const metadata = directQuoteMetadata(vipFixture, 'r8-vip-points');
  metadata.round8_query.conversation_id = convId;
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: CUSTOMER_FEATURES,
    profileRole: 'vip',
    conversations: [conversation(convId, 'VIP 积分查价', 30)],
    messages: [
      message('vip-user', convId, 'user', '请查瑞吉 4 月 10 日到 12 日，积分也看一下', {}, 10),
      message('vip-quote', convId, 'assistant', '酒店查价结果', metadata, 20),
    ],
  });
  const { page } = app;
  try {
    await page.waitForSelector('.r8-quote-board.is-customer');
    await page.waitForFunction(() => document.querySelectorAll('.r8-rate-row').length >= 5);
    assert.equal(await page.evaluate(() => currentProfile?.role), 'vip');
    assert.equal(await page.locator('[data-r8-select-offer]').count(), 0, 'VIP customer points remain read-only');
    assert.equal(await page.locator('[data-r8-open-quote]').count(), 0);
    const pointsRow = page.locator('.r8-rate-row').filter({ hasText: '积分兑换' }).first();
    assert.equal(await pointsRow.count(), 1, 'VIP customer must see the points row');
    const rowText = normalize(await pointsRow.innerText());
    assert.match(rowText, /Deluxe King Room/);
    assert.match(rowText, /26,750 分\/晚/);
    assert.match(rowText, /53,500 分/);
    assert.equal(rowText.includes('Directrate'), false);
    assert.equal(rowText.includes('commission'), false);

    await pointsRow.click();
    const panel = page.locator('.r8-rate-panel').first();
    await panel.waitFor();
    const panelText = normalize(await panel.innerText());
    assert.match(panelText, /积分兑换/);
    assert.match(panelText, /每晚积分/);
    assert.match(panelText, /全程积分/);
    assert.match(panelText, /积分计划/);
    assert.match(panelText, /万豪/);
    assert.match(panelText, /现金补款/);
    for (const forbidden of ['本次兑换价值', '每万分', '参考基准', '同条件现金', '积分估值', '仅内部', '不进入客户报价', 'Directrate', '积分渠道', '佣金']) {
      assert.equal(panelText.includes(forbidden), false, `VIP customer panel must not contain ${forbidden}`);
    }
    assert.equal(await page.locator('.r8-rate-commission').count(), 0);
    assert.equal(await page.locator('.r8-rate-internal').count(), 0);
    const boardHtml = await page.locator('.r8-quote-board').evaluate(element => element.innerHTML);
    for (const forbidden of ['points_value', 'lowest_cash', 'cents_per_point', 'commission_amount', 'channel_id', 'price_basis', 'directrate']) {
      assert.equal(boardHtml.includes(forbidden), false, `VIP customer DOM must not contain ${forbidden}`);
    }
    await scrollPanelTo(page, '.r8-rate-panel', 'start');
    await shot(page, '17-vip-customer-points.png');

    await page.locator('.r8-rate-panel .r8-rate-panel-close').first().click();
    const flyBestRow = page.locator('.r8-rate-row').filter({ hasText: '高端权益价' }).first();
    await flyBestRow.click();
    const commissionPanel = page.locator('.r8-rate-panel').filter({ hasText: '预计佣金' }).first();
    await commissionPanel.waitFor();
    const commissionText = normalize(await commissionPanel.innerText());
    assert.match(commissionText, /预计佣金/);
    assert.match(commissionText, /¥136/);
    assert.match(commissionText, /8%/);
    assert.match(commissionText, /不是平台承诺或已到账/);
    assert.equal(commissionText.includes('内部收益参考'), false);
    assert.equal(commissionText.includes('不进入客户报价'), false);
    assert.equal(await page.locator('.r8-rate-commission').count(), 1);
    await scrollPanelTo(page, '.r8-rate-commission', 'center');
    await shot(page, '18-vip-customer-flybest-commission.png');

    // A downgrade keeps the old history stored, but the browser immediately
    // re-renders it without points or the VIP-only commission estimate.
    await page.evaluate(() => {
      currentProfile = { ...currentProfile, role: 'user' };
      syncCustomerPointsAccess(currentProfile);
      renderAssistantConversation();
    });
    await page.waitForFunction(() => {
      const text = document.getElementById('assistantConversation')?.innerText || '';
      return !text.includes('积分兑换') && !text.includes('预计佣金');
    });
    assert.equal(await page.locator('.r8-rate-row').filter({ hasText: '积分兑换' }).count(), 0);
    assert.equal(await page.locator('.r8-rate-commission').count(), 0, 'ordinary history must not keep the VIP-only FlyBest commission estimate');
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'VIP view and downgrade must not make extra supplier calls');
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'VIP customer points');
}

async function scenarioMobile360Live() {
  const fixture = fixtures['timeout-mixed-internal'];
  const convId = 'conv-live';
  const app = await openApp({
    viewport: { width: 360, height: 800 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '实时查价', 30)],
    messages: [],
  });
  const { page } = app;
  try {
    assert.equal(await page.locator('.assistant-message.empty').count(), 1);
    await page.locator('#round8QuoteEntry').click();
    await page.waitForSelector('#round8QuoteSheet:not([hidden])');
    assert.equal(normalize(await page.locator('#round8QuoteSheetTitle').innerText()), '酒店查价');
    assert.equal(await page.locator('#round8QuoteCurrency').inputValue(), 'CNY', 'currency must never default silently to an unknown code');
    assert.equal(await page.locator('#round8QuoteCity').getAttribute('type'), 'hidden', 'city is an internal value, not a user field');
    assert.equal(await page.locator('#round8QuoteCity').isVisible(), false);
    assert.equal(await page.locator('#round8QuoteCity').getAttribute('required'), null, 'city must never be required from the user');
    await page.fill('#round8QuoteHotel', 'Rosewood Guangzhou');
    // Simulate a city already resolved by AI/refresh so this scenario can keep
    // exercising the direct travel_quote SSE path.
    await page.evaluate(() => { document.getElementById('round8QuoteCity').value = 'Guangzhou'; });
    await page.fill('#round8QuoteCheckIn', '2027-06-01');
    // Submit with the checkout missing: the sheet stays open and marks the field.
    await page.locator('#round8QuoteFormSubmit').click();
    assert.match(await textOf(page, '#round8QuoteFormStatus'), /请选择离店日期/);
    assert.equal(await page.locator('#round8QuoteSheet').evaluate(element => element.hidden), false);
    assert.equal(await page.locator('#round8QuoteCheckOut').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'invalid form must not call the server');

    await page.fill('#round8QuoteCheckOut', '2027-06-03');
    await page.fill('#round8QuoteRooms', '1');
    await page.fill('#round8QuoteAdults', '2');
    await page.fill('#round8QuoteChildren', '0');
    await page.fill('#round8QuoteChildAges', '');
    await page.fill('#round8QuoteRoomKeyword', '');
    // Two submit events in one JS turn emulate Enter + double click.
    await page.evaluate(() => {
      const form = document.getElementById('round8QuoteForm');
      form.requestSubmit();
      form.requestSubmit();
    });
    await waitForTravelCalls(page, 1);
    await page.waitForFunction(() => document.getElementById('round8QuoteSheet').hidden);
    await page.waitForTimeout(180);
    const afterSubmit = await directQuoteCallIds(page);
    assert.equal(afterSubmit.length, 1, 'double submit must create only one paid-style query request');
    const firstCall = afterSubmit[0];
    const callId = firstCall.id;
    const requestId = firstCall.requestId;
    assert.equal(firstCall.conversationId, convId);
    const submittedBody = await page.evaluate(id => window.__r8Net.calls.find(call => call.id === id).body, callId);
    assert.equal(submittedBody.mode, 'travel_quote');
    assert.equal(submittedBody.conversation_id, convId);
    assert.equal(submittedBody.query.hotel_name, 'Rosewood Guangzhou');
    assert.equal(submittedBody.query.city, 'Guangzhou');
    assert.equal(submittedBody.query.check_in, '2027-06-01');
    assert.equal(submittedBody.query.check_out, '2027-06-03');
    assert.deepEqual([submittedBody.query.rooms, submittedBody.query.adults, submittedBody.query.children, submittedBody.query.currency], [1, 2, 0, 'CNY']);
    assert.equal(submittedBody.query.channels, undefined, 'the form must not preselect/request all channels');
    await page.waitForSelector('.r8-live-message .r8-progress');
    assert.equal(await page.locator('.assistant-message.empty').count(), 0);
    await panelBottom(page);

    const events = eventsFor(fixture, requestId, convId);
    // CRLF + heartbeat + a UTF-8 character split across two network chunks.
    const startedRaw = `: keepalive\r\n\r\n${`data: ${JSON.stringify(events[0])}\r\n\r\n`}`;
    await pushRawSplit(page, callId, startedRaw);
    await page.waitForSelector('.r8-live-message .r8-hero');

    // A different request or a different conversation is refused even if its
    // sequence number is higher and the frame is well-formed.
    const wrongRequest = { ...events[4], seq: 99, request_id: 'other-request' };
    const wrongConversation = { ...events[4], seq: 98, conversation_id: 'other-conversation' };
    await pushRaw(page, callId, rawSse([wrongRequest, wrongConversation]));
    await page.waitForTimeout(120);
    assert.equal(await page.locator('.r8-live-message .r8-rate-row').count(), 0, 'wrong-request / wrong-conversation frames must not add offers');
    assert.match(await textOf(page, '.r8-live-message .r8-progress'), /正在查询酒店报价/);

    const fetchStartedAt = await page.evaluate(id => window.__r8Net.calls.find(call => call.id === id).at, callId);
    const firstPushAt = await pushRaw(page, callId, rawSse(events.slice(1, 5)));
    await page.waitForSelector('.r8-live-message .r8-rate-row .r8-select-button');
    const firstInteractiveAt = await page.evaluate(() => performance.now());
    assert.equal(await page.locator('.r8-live-message .r8-rate-row').count(), 1);
    assert.match(await textOf(page, '.r8-live-message .r8-progress'), /已返回 1 家/);
    assert.match(await textOf(page, '.r8-live-message .r8-progress'), /另有 2 家查询中/);
    timing.firstRow = {
      simulatedFetchToFirstResultMs: roundMs(firstPushAt - fetchStartedAt),
      firstResultArrivalToSelectableMs: roundMs(firstInteractiveAt - firstPushAt),
    };
    await scrollPanelTo(page, '.r8-live-message .r8-rate-row', 'start');
    await shot(page, '12-mobile360-first-result.png');
    // Select from the first arrived row before the other channels return.
    await page.locator('.r8-live-message .r8-select-button').first().click();
    assert.equal(await page.locator('.r8-live-message .r8-rate-row.is-selected').count(), 1);
    assert.match(await textOf(page, '.r8-live-message .r8-selection'), /等待完整报价核对/);
    assert.match(await textOf(page, '.r8-live-message .r8-selection'), /服务端客户报价尚未到达/);
    assert.equal(await page.evaluate(() => travelCompareSelection.size), 0, 'a partial row is selected provisionally until the server snapshot confirms the quote');
    assert.match(await page.evaluate(() => document.activeElement?.getAttribute?.('data-r8-focus') || ''), /^select:/, 'focus stays on the selected row control during partial updates');
    await scrollPanelTo(page, '.r8-live-message .r8-selection', 'center');
    await shot(page, '12b-mobile360-first-selected.png');
    const duplicated = events[4];
    await pushRaw(page, callId, rawSse([duplicated]));
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.r8-live-message .r8-rate-row').count(), 1, 'duplicate seq must not add or replace a row');
    assert.match(await textOf(page, '.r8-live-message .r8-progress'), /已返回 1 家/);

    const finalPushAt = await pushRaw(page, callId, rawSse(events.slice(5)));
    await closeLiveCall(page, callId);
    await page.waitForFunction(() => !document.querySelector('.r8-live-message') && document.querySelectorAll('.assistant-message .r8-quote-board').length === 1);
    const finalRenderedAt = await page.evaluate(() => performance.now());
    assert.equal(timing.firstRow.simulatedFetchToFirstResultMs, roundMs(firstPushAt - fetchStartedAt));
    timing.finalResult = { finalResultArrivalToSavedCardMs: roundMs(finalRenderedAt - finalPushAt) };
    await page.waitForFunction(() => (document.activeElement?.getAttribute?.('data-r8-focus') || '').startsWith('select:'), null, { timeout: 3000 });
    assert.equal(await page.locator('.assistant-message .r8-rate-row.is-selected').count(), 1, 'the provisional selection survives the final snapshot');
    assert.equal(await page.evaluate(() => travelCompareSelection.size), 1);
    const confirmedSelection = await page.evaluate(() => [...travelCompareSelection.values()][0]);
    assert.equal(confirmedSelection.conversation_id, convId);
    assert.equal(confirmedSelection.price_locked, true);
    assert.equal(confirmedSelection.r8OfferId, events[4].row.offers[0].offer_id);
    assert.equal(await page.locator('.assistant-message .r8-rate-row').count(), 2);
    assert.equal(await page.locator('.assistant-message .r8-failure-row').count(), 1, 'the failed channel must be a visible row and not hide the two successful rows');
    assert.match(await textOf(page, '.assistant-message .r8-failure-row'), /公开住宿价渠道二/);
    assert.equal(await page.locator('.assistant-message .r8-progress').count(), 0, 'the saved final card need not keep a live progress bar');
    assert.equal(await page.locator('.assistant-message .r8-incomplete').count(), 0);
    assert.equal((await directQuoteCallIds(page)).length, 1, 'completion must not automatically retry');
    const finalMeta = normalize(await page.locator('.assistant-message.assistant .assistant-message-meta small').innerText());
    assert.match(finalMeta, /酒店查价/);
    await scrollPanelTo(page, '.assistant-message .r8-rate-row', 'start');
    await shot(page, '13-mobile360-final-result.png');
    // The selection made on the first arrived row can be turned into the customer preview after completion.
    await page.locator('.assistant-message [data-r8-open-quote]').click();
    await page.waitForSelector('#travelQuoteDialog[open]');
    const firstQuoteText = normalize(await page.locator('#travelQuoteDialog').innerText());
    assert.match(firstQuoteText, /客户报价预览/);
    assert.match(firstQuoteText, /Rosewood Guangzhou/);
    assert.match(firstQuoteText, /对客总价/);
    assert.equal(await page.locator('#travelQuotePrice').inputValue(), String(confirmedSelection.customer_total_price));
    for (const forbidden of ['佣金', '内部', '积分', '税前', 'Directrate', 'Trivago', 'RollingGo']) {
      assert.equal(firstQuoteText.includes(forbidden), false, `customer preview from the live selection must not contain ${forbidden}`);
    }
    await shot(page, '13b-mobile360-customer-preview.png');
    await page.locator('#travelQuoteDialog [data-close="travelQuoteDialog"]').click();
    await page.waitForFunction(() => !document.getElementById('travelQuoteDialog')?.open);
    assert.equal(await page.locator('.assistant-message .r8-rate-row.is-selected').count(), 1, 'closing the preview keeps the provisional-then-confirmed selection');

    // Actual timeout: retain the safe first row and mark the result incomplete.
    await page.evaluate(() => { window.__round8QuoteTimeoutMs = 900; });
    await panelBottom(page);
    const timeoutQuery = {
      hotel_name: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-06-01', check_out: '2027-06-03', adults: 2, rooms: 1,
      children: 0, child_ages: [], currency: 'CNY',
    };
    await page.evaluate(({ query, conversationId, requestId }) => {
      window.Round8QuoteEntry.startDirectQuote({
        query, userText: '请查 Rosewood Guangzhou 2027-06-01 至 2027-06-03',
        conversationId, userId: currentUser.id, epoch: sessionEpoch, requestId, source: 'timeout-test',
      }).catch(() => {});
    }, { query: timeoutQuery, conversationId: convId, requestId: 'r8-timeout-ui' });
    await page.waitForFunction(() => window.__r8Net.calls.some(call => call.body?.request_id === 'r8-timeout-ui'));
    const timeoutCallId = await callIdByRequest(page, 'r8-timeout-ui');
    const timeoutEvents = eventsFor(fixture, 'r8-timeout-ui', convId);
    await pushRaw(page, timeoutCallId, rawSse(timeoutEvents.slice(0, 5)));
    await page.waitForSelector('.r8-live-message .r8-rate-row');
    await page.waitForSelector('.r8-live-message .r8-incomplete', { timeout: 6000 });
    const incompleteText = normalize(await textOf(page, '.r8-live-message .r8-progress'));
    assert.match(incompleteText, /结果不完整/);
    assert.match(incompleteText, /查询超时/);
    assert.match(incompleteText, /请重新查询/);
    assert.equal(await page.locator('.r8-live-message .r8-rate-row').count(), 1, 'the safely returned row must survive a timeout');
    assert.match(await textOf(page, '#aiAccountingStatus'), /查询超时/);
    const timeoutCall = await page.evaluate(id => {
      const call = window.__r8Net.calls.find(item => item.id === id);
      return { aborted: call.aborted, count: window.__r8Net.calls.filter(item => item.mode === 'travel_quote').length };
    }, timeoutCallId);
    assert.equal(timeoutCall.aborted, true);
    assert.equal(timeoutCall.count, 2, 'a timeout must not start a second query automatically');
    await scrollPanelTo(page, '.r8-live-message .r8-quote-board', 'start');
    await shot(page, '14-mobile360-timeout-incomplete.png');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, '360px page must not scroll horizontally');
    timing.timeout = { abortedAfterMs: roundMs(await page.evaluate(id => {
      const call = window.__r8Net.calls.find(item => item.id === id);
      return call.abortedAt - call.at;
    }, timeoutCallId)) };
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'mobile 360 live');
}

async function scenarioCustomerAllFixtures() {
  const names = ['guangzhou-rosewood-customer', 'points-hotel-customer', 'multiroom-children-customer', 'timeout-mixed-customer'];
  const convId = 'conv-customer-all';
  const messages = [message('call-user', convId, 'user', '把四种对客场景都列出来', {}, 5)];
  names.forEach((name, index) => {
    messages.push(message(`all-${index}`, convId, 'assistant', '', { travel_results: [fixtures[name].result] }, 10 + index));
  });
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: CUSTOMER_FEATURES,
    conversations: [conversation(convId, '四种对客场景', 30)],
    messages,
  });
  const { page } = app;
  try {
    await page.waitForFunction(() => document.querySelectorAll('.r8-quote-board.is-customer').length === 4);
    assert.equal(await page.locator('.r8-quote-board.is-internal').count(), 0);
    assert.equal(await page.locator('[data-r8-select-offer]').count(), 0);
    assert.equal(await page.locator('[data-r8-open-quote]').count(), 0);
    assert.equal(await page.locator('.r8-points-panel').count(), 0, 'none of the four customer fixtures may show award points');
    assert.equal(await page.locator('.r8-plan-notes').count(), 0, 'customer view must not expose internal skipped-channel planning');
    assert.equal(await page.locator('.r8-internal-block').count(), 0);
    assert.equal(await page.locator('.r8-select-button').count(), 0);
    assert.ok(await page.locator('.r8-failure-row').count() >= 1, 'the timeout customer fixture exposes its safe unavailable row');
    assert.match(await textOf(page, '.r8-quote-board'), /This|St\.|Rosewood/);
    const allText = normalize(await page.locator('#assistantConversation').innerText());
    for (const forbidden of ['佣金', '返佣', '税前', '积分参考', 'Directrate', 'Trivago', 'Skiplagged', 'RollingGo', 'FlyBest', '渠道参考价', '沙盒', '预计佣金', '供应商', '内部参考']) {
      assert.equal(allText.includes(forbidden), false, `customer fixture text must not contain ${forbidden}`);
    }
    const combinedHtml = await page.locator('#assistantConversation').evaluate(element => element.innerHTML);
    for (const forbidden of ['commission_estimate', 'channel_id', 'price_basis', 'is_sandbox', 'latency_ms', 'customer_quotes', 'points_value']) {
      assert.equal(combinedHtml.includes(forbidden), false, `customer fixture DOM must not contain ${forbidden}`);
    }
    const metaTexts = (await page.locator('.assistant-message.assistant .assistant-message-meta small').allInnerTexts()).map(normalize);
    assert.equal(metaTexts.length, 4);
    assert.ok(metaTexts.every(text => text.startsWith('AI')), 'model-path round8 results stay AI messages');
    const multiroomBoard = page.locator('.r8-quote-board').filter({ hasText: '5月1日' });
    assert.match(normalize(await multiroomBoard.innerText()), /2 间/);
    assert.match(normalize(await multiroomBoard.innerText()), /2 位儿童（8、10 岁）/);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'replaying all four customer fixtures must not call the backend');
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'all customer fixtures');
}

async function scenarioMultiHotel() {
  const resultA = JSON.parse(JSON.stringify(fixtures['guangzhou-rosewood-internal'].result));
  const resultB = JSON.parse(JSON.stringify(fixtures['points-hotel-internal'].result));
  resultB.query.hotel_name = resultA.query.hotel_name;
  if (resultB.planning?.hotel) {
    resultB.planning.hotel.name = resultA.query.hotel_name;
    resultB.planning.hotel.provider_hotel_id = 'rgz-002';
    resultB.planning.hotel.hotel_code = '54321';
  }
  const convId = 'conv-multi-hotel';
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '同名酒店', 30)],
    messages: [
      message('multi-user', convId, 'user', '查一下这两家同名酒店', {}, 10),
      message('multi-quote', convId, 'assistant', '查询到两家同名酒店', { travel_results: [resultA, resultB] }, 20),
    ],
  });
  const { page } = app;
  try {
    await page.waitForSelector('.r8-candidates');
    assert.equal(await page.locator('.r8-candidate').count(), 2);
    assert.equal(await page.locator('.r8-quote-board').count(), 0, 'no hotel is charged or expanded before the user selects a candidate');
    assert.match(await textOf(page, '.r8-candidate-hint'), /请选择一家酒店查看报价/);
    const candidateText = normalize(await page.locator('.r8-candidates').innerText());
    assert.match(candidateText, /同名候选 1/);
    assert.match(candidateText, /同名候选 2/);
    assert.match(candidateText, /2 家候选/);
    assert.match(normalize(await page.locator('.assistant-message-meta small').last().innerText()), /^AI/);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0);

    await page.locator('.r8-candidate').nth(1).click();
    await page.waitForSelector('.r8-quote-board');
    assert.equal(await page.locator('.r8-quote-board').count(), 1, 'only the chosen hotel is expanded');
    assert.equal(await page.locator('.r8-quote-board .r8-rate-row[data-r8-offer-id="offer_e8931f0186437ad4"]').count(), 1, 'the second same-name hotel is identifiable by its own points row');
    assert.equal(await page.locator('.r8-candidate.is-selected').count(), 1);
    assert.match(normalize(await page.locator('.r8-candidate.is-selected').innerText()), /已展开报价/);
    assert.match(normalize(await page.locator('.r8-quote-board').getAttribute('aria-label')), /同名|Rosewood/);

    await page.locator('.r8-candidate').first().click();
    await page.waitForFunction(() => !document.querySelector('.r8-quote-board .r8-rate-row[data-r8-offer-id="offer_e8931f0186437ad4"]'));
    assert.equal(await page.locator('.r8-quote-board').count(), 1);
    assert.equal(await page.locator('.r8-rate-row').count(), 6);
    assert.equal(await page.locator('.r8-candidate.is-selected').count(), 1);
    assert.match(normalize(await page.locator('.r8-candidate.is-selected').innerText()), /同名候选 1|已展开报价/);
    await scrollPanelTo(page, '.r8-candidates', 'start');
    await shot(page, '15-desktop-multi-hotel-candidate.png');
    // Re-render (e.g. a feedback click) keeps the same chosen hotel, not the first one.
    await page.evaluate(() => renderAssistantConversation());
    await page.waitForSelector('.r8-quote-board');
    assert.equal(await page.locator('.r8-quote-board').count(), 1);
    assert.equal(await page.locator('.r8-points-panel').count(), 0);
    assert.equal(await page.locator('.r8-candidate.is-selected').count(), 1);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'multi-hotel candidates');
}

async function scenarioSyntheticEdges() {
  const base = fixtures['guangzhou-rosewood-internal'].result;
  const pointsBase = fixtures['points-hotel-internal'].result;
  const strict = JSON.parse(JSON.stringify(pointsBase));
  const strictOffers = strict.rows.flatMap(row => row.offers || []).filter(offer => offer.price_kind !== 'points');
  const lowestStrict = strictOffers[0];
  const otherStrict = strictOffers[1];
  strict.comparable_groups = [{
    is_reference: false, not_strict_lowest: false, currency: 'CNY',
    basis: '同房型、同餐食、同取消条件（合成严格组）',
    lowest_price_per_night: Math.min(lowestStrict.price_per_room_per_night ?? lowestStrict.price_per_night, otherStrict.price_per_room_per_night ?? otherStrict.price_per_night),
    lowest_total_price: Math.min(lowestStrict.total_price, otherStrict.total_price),
    offers: [
      { offer_id: lowestStrict.offer_id, channel_label: '合成渠道一', total_price: lowestStrict.total_price, price_per_night: lowestStrict.price_per_room_per_night ?? lowestStrict.price_per_night, currency: 'CNY', room_name: lowestStrict.room_name, meal_plan: lowestStrict.meal_plan, cancel_policy: lowestStrict.cancel_policy },
      { offer_id: otherStrict.offer_id, channel_label: '合成渠道二', total_price: otherStrict.total_price, price_per_night: otherStrict.price_per_room_per_night ?? otherStrict.price_per_night, currency: 'CNY', room_name: otherStrict.room_name, meal_plan: otherStrict.meal_plan, cancel_policy: otherStrict.cancel_policy },
    ],
  }];

  const commissionBase = JSON.parse(JSON.stringify(base));
  const flyOffer = commissionBase.rows.flatMap(row => row.offers || []).find(offer => offer.offer_id === 'offer_c3be4e96702cd4cc');
  assert.ok(flyOffer, 'fixture FlyBest offer exists');
  const noPretax = JSON.parse(JSON.stringify(commissionBase));
  const noPretaxOffer = noPretax.rows.flatMap(row => row.offers || []).find(offer => offer.offer_id === flyOffer.offer_id);
  delete noPretaxOffer.commission_estimate;
  delete noPretaxOffer.commission_estimate_note;
  delete noPretaxOffer.commission_pretax_total;
  noPretaxOffer.commission_estimate_percent = 8;
  noPretaxOffer.tax_included = true;
  const explicitZero = JSON.parse(JSON.stringify(commissionBase));
  const zeroOffer = explicitZero.rows.flatMap(row => row.offers || []).find(offer => offer.offer_id === flyOffer.offer_id);
  zeroOffer.commission_estimate = 0;
  zeroOffer.commission_estimate_percent = 8;
  delete zeroOffer.commission_estimate_note;
  delete zeroOffer.commission_pretax_total;
  zeroOffer.tax_included = true;

  const failure = JSON.parse(JSON.stringify(base));
  failure.rows = ['not_found', 'needs_input', 'unavailable', 'disabled', 'error'].map((status, index) => ({
    row_id: `row_fail_${index}`, channel_label: `合成渠道 ${index + 1}`, status, message: '',
    retrieved_at: '2027-01-01T00:00:00.000Z', offers: [],
  }));
  failure.comparable_groups = [];
  failure.reference_groups = [];
  failure.customer_quotes = [];
  failure.notes = [];

  const single = JSON.parse(JSON.stringify(base));
  single.rows = [{ ...base.rows[0], offers: [base.rows[0].offers[0]] }];
  single.comparable_groups = [];
  single.reference_groups = [];
  const sandbox = JSON.parse(JSON.stringify(base));
  const sandboxOffer = sandbox.rows[0].offers[0];
  sandboxOffer.is_sandbox = true;
  sandboxOffer.offer_id = 'offer_sandbox_round8';
  sandbox.customer_quotes = (sandbox.customer_quotes || []).map(quote => quote.offer_id === base.rows[0].offers[0].offer_id ? { ...quote, offer_id: sandboxOffer.offer_id } : quote);

  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: INTERNAL_FEATURES,
    conversations: [conversation('conv-edges', '边界场景', 30)],
    messages: [],
  });
  const { page } = app;
  try {
    const inspect = (result, hostId, options = {}) => page.evaluate(({ result, hostId, options }) => {
      const host = document.createElement('div');
      host.id = hostId;
      host.innerHTML = window.Round8QuoteUI.renderHotelResults([result], { messageId: hostId });
      document.body.appendChild(host);
      const targetRow = options.openOfferId
        ? host.querySelector(`.r8-rate-row[data-r8-offer-id="${options.openOfferId}"]`)
        : host.querySelector('.r8-rate-row');
      targetRow?.querySelector('[data-r8-rate-details]')?.click();
      const firstOffer = host.querySelector('.r8-rate-row');
      const openedPanel = host.querySelector('.r8-rate-panel');
      const perkOverflow = [...host.querySelectorAll('.r8-rate-detail-block')].some(block => {
        const blockRect = block.getBoundingClientRect();
        return [...block.querySelectorAll('.r8-perk')].some(perk => {
          const perkRect = perk.getBoundingClientRect();
          return perkRect.right > blockRect.right + 1 || perkRect.left < blockRect.left - 1;
        });
      });
      const out = {
        text: host.innerText,
        offers: host.querySelectorAll('.r8-rate-row').length,
        strictGroups: host.querySelectorAll('.r8-strict-groups').length,
        strictBadges: host.querySelectorAll('.r8-strict-groups .r8-badge-strict').length,
        strictMainBadges: host.querySelectorAll('.r8-rate-row.is-strict-lowest').length,
        referenceGroups: host.querySelectorAll('.r8-reference').length,
        referenceStrictBadges: host.querySelectorAll('.r8-reference .r8-badge-strict').length,
        referenceBadges: host.querySelectorAll('.r8-reference .r8-badge-reference').length,
        commissionBlock: host.querySelector('.r8-rate-commission')?.textContent?.trim() || '',
        perkOverflow,
        firstDetailText: openedPanel?.innerText || '',
        firstOfferText: firstOffer?.innerText || '',
        firstPerksBlock: openedPanel?.querySelectorAll('.r8-perk').length ?? 0,
        failures: host.querySelectorAll('.r8-failure-row').length,
        emptyStates: host.querySelectorAll('.r8-empty-state').length,
        otherRooms: host.querySelectorAll('.r8-other-rooms').length,
        moreButtons: host.querySelectorAll('.r8-rate-more').length,
        roomCount: host.querySelector('.r8-rate-block-count')?.textContent?.trim() || '',
        rateBlocks: host.querySelectorAll('.r8-rate-block').length,
        pointsPanels: host.querySelectorAll('.r8-points-panel').length,
        pointsRows: host.querySelectorAll('.r8-rate-row.is-points').length,
      };
      host.remove();
      return out;
    }, { result, hostId, options });

    const strictInfo = await inspect(strict, 'strict-host');
    assert.equal(strictInfo.strictGroups, 1);
    assert.ok(strictInfo.strictBadges >= 1, 'strict group gets its own lowest badge');
    assert.ok(strictInfo.strictMainBadges >= 1, 'the matching main offer carries the strict-lowest marker');
    assert.equal(strictInfo.referenceGroups, 1);
    assert.equal(strictInfo.referenceBadges >= 1, true);
    assert.equal(strictInfo.referenceStrictBadges, 0, 'reference groups never use the strict badge');
    assert.match(strictInfo.text, /可直接比较的条件组/);
    assert.match(strictInfo.text, /严格可比/);
    assert.match(strictInfo.text, /组内最低/);
    assert.match(strictInfo.text, /参考比较/);
    assert.match(strictInfo.text, /不是严格最低价/);

    const noPretaxInfo = await inspect(noPretax, 'no-pretax-host', { openOfferId: 'offer_c3be4e96702cd4cc' });
    assert.match(noPretaxInfo.commissionBlock, /预计佣金\s*待核/);
    assert.match(noPretaxInfo.commissionBlock, /按税前房费 × 8% 预估，待核税前房费/);
    assert.equal(/3,900|312/.test(noPretaxInfo.commissionBlock), false, 'tax-inclusive total must not be multiplied as pretax basis');
    const zeroInfo = await inspect(explicitZero, 'zero-commission-host', { openOfferId: 'offer_c3be4e96702cd4cc' });
    assert.match(zeroInfo.commissionBlock, /预计佣金\s*¥0/, 'an explicit zero commission stays zero instead of being hidden or guessed');
    assert.equal(zeroInfo.commissionBlock.includes('待核税前房费'), true);

    const usdSingle = JSON.parse(JSON.stringify(single));
    for (const row of usdSingle.rows) {
      for (const offer of row.offers || []) {
        offer.currency = 'USD';
        offer.price_per_night = 100;
        offer.price_per_room_per_night = 100;
        offer.price_all_rooms_per_night = 100;
        offer.total_price = 200;
        offer.exchange_rate_to_cny = 6.6763;
        offer.price_per_night_cny = 667.63;
        offer.total_price_cny = 1335.26;
        offer.price_per_room_per_night_cny = 667.63;
        offer.price_all_rooms_per_night_cny = 667.63;
      }
    }
    usdSingle.currency_conversion = {
      base_currency: 'CNY', rates: { CNY: 1, USD: 6.6763 },
      source_updated_at: '2027-01-01T00:00:00.000Z',
      note: '人民币金额按系统设置汇率折算，仅供参考。',
    };
    const usdInfo = await inspect(usdSingle, 'usd-cny-host');
    assert.match(usdInfo.text, /US\$100/, 'supplier currency stays visible');
    assert.match(usdInfo.text, /US\$200/, 'supplier total stays visible');
    assert.match(usdInfo.text, /≈ ¥667\.63/, 'nightly CNY reference is rendered');
    assert.match(usdInfo.text, /≈ ¥1,335\.26/, 'total CNY reference is rendered');
    assert.match(usdInfo.text, /系统汇率/, 'the applied exchange rate is visible in the plan detail');

    const longPerk = JSON.parse(JSON.stringify(single));
    const longPerkOffer = longPerk.rows[0].offers[0];
    longPerkOffer.perks = [
      ...(Array.isArray(longPerkOffer.perks) ? longPerkOffer.perks : []),
      'GRAND PREMIER ROOM-1KING-CITYVIEW- TV OVER TUB-HIGH FLOOR-480SQFT 45SQM LARGEST ROOMS IN THE HOTEL-OVERSIZED WINDOWS 5TH AVE OR 55TH ST VIEWS-STATE OF THE ART IN-ROOM TECHNOLOGY-COMP INTL CALLS-PRINTER- LCD HDTV-SEP BATH SHOWER-MAX OCCUPANCY 3',
    ];
    const longPerkInfo = await inspect(longPerk, 'long-perk-host');
    assert.equal(longPerkInfo.perkOverflow, false, 'a long perk must wrap inside its column rather than overlap the price and cancel columns');

    const failureInfo = await inspect(failure, 'failure-host');
    assert.equal(failureInfo.offers, 0);
    assert.equal(failureInfo.failures, 5);
    assert.equal(failureInfo.emptyStates, 1);
    assert.match(failureInfo.text, /本次没有成功返回报价/);
    assert.match(failureInfo.text, /不代表该酒店无房或售罄/);
    assert.match(failureInfo.text, /补充酒店、日期或入住条件后可重新查询/);
    assert.match(failureInfo.text, /未匹配/);
    assert.match(failureInfo.text, /缺条件/);
    assert.match(failureInfo.text, /不可用/);
    assert.match(failureInfo.text, /已停用/);
    assert.match(failureInfo.text, /查询失败/);
    assert.match(failureInfo.text, /0 家渠道有报价/);
    assert.equal(failureInfo.text.includes('5 家渠道有报价'), false, 'failed channels must not be counted as having quotes');
    assert.equal(failureInfo.pointsPanels, 0);

    const singleInfo = await inspect(single, 'single-host');
    assert.equal(singleInfo.offers, 1);
    assert.equal(singleInfo.rateBlocks, 1);
    assert.equal(singleInfo.moreButtons, 0);
    assert.equal(singleInfo.roomCount, '1 个房型 · 1 个方案');
    assert.match(singleInfo.firstDetailText, /税费未标明/);
    assert.match(singleInfo.firstDetailText, /库存未确认/);
    const baseInfo = await inspect(base, 'base-perks-host');
    assert.equal(baseInfo.firstPerksBlock, 0, 'offers without returned perks must not show a generic perks list');
    assert.equal(/酒店消费额度|延迟退房/.test(baseInfo.firstOfferText), false);
    assert.match(baseInfo.firstOfferText, /无早/);
    assert.match(baseInfo.firstOfferText, /不可退/);
    assert.equal(baseInfo.pointsPanels, 0);
    const keywordMiss = JSON.parse(JSON.stringify(base));
    keywordMiss.query.room_keyword = '双卧';
    const keywordMissInfo = await inspect(keywordMiss, 'keyword-miss-host');
    assert.match(keywordMissInfo.text, /未找到与“双卧”匹配的房型/);
    assert.match(keywordMissInfo.text, /以下是其他房型/);
    assert.match(keywordMissInfo.text, /不能视为指定房型报价/);
    const keywordHit = JSON.parse(JSON.stringify(base));
    keywordHit.query.room_keyword = '大床';
    const keywordHitInfo = await inspect(keywordHit, 'keyword-hit-host');
    assert.equal(keywordHitInfo.text.includes('以下是其他房型'), false, 'a matched bed keyword does not raise the fallback notice');
    assert.match(keywordHitInfo.text, /房型关键词：大床/);
    const summaryKeywordMiss = JSON.parse(JSON.stringify(base));
    summaryKeywordMiss.query.room_keyword = 'King';
    summaryKeywordMiss.rows[0].match_summary = {
      ...(summaryKeywordMiss.rows[0].match_summary || {}),
      keyword_matched: false, fallback_used: true,
    };
    const summaryKeywordInfo = await inspect(summaryKeywordMiss, 'summary-keyword-miss-host');
    assert.match(summaryKeywordInfo.text, /未找到与“King”匹配的房型/, 'backend match_summary fallback is authoritative even when a room name happens to contain the text');
    const upstreamTruncated = JSON.parse(JSON.stringify(base));
    upstreamTruncated.rows[0].match_summary = {
      ...(upstreamTruncated.rows[0].match_summary || {}),
      upstream_truncated: true,
    };
    const upstreamTruncatedInfo = await inspect(upstreamTruncated, 'upstream-truncated-host');
    assert.match(upstreamTruncatedInfo.text, /供应商提示其返回方案已截断/);
    assert.equal(upstreamTruncatedInfo.moreButtons, baseInfo.moreButtons, 'a truncation notice must not add fake expand buttons');

    const sandboxInfo = await page.evaluate(result => {
      const host = document.createElement('div');
      host.id = 'sandbox-host';
      host.innerHTML = window.Round8QuoteUI.renderHotelResults([result], { messageId: 'sandbox-host' });
      document.body.appendChild(host);
      const offer = host.querySelector('[data-r8-offer-id="offer_sandbox_round8"]');
      const beforeText = offer?.innerText || '';
      offer?.querySelector('.r8-select-button')?.click();
      const out = {
        beforeText,
        notice: host.querySelector('.r8-selection-notice')?.textContent?.trim() || '',
        selectedInMap: travelCompareSelection.size,
        selectedOffers: host.querySelectorAll('.r8-rate-row.is-selected').length,
        previewDisabled: Boolean(host.querySelector('[data-r8-open-quote]')?.disabled),
      };
      host.remove();
      return out;
    }, sandbox);
    assert.match(sandboxInfo.beforeText, /沙盒价 · 不可报价/);
    assert.match(sandboxInfo.notice, /沙盒价格不能生成客户报价/);
    assert.equal(sandboxInfo.selectedInMap, 0);
    assert.equal(sandboxInfo.selectedOffers, 0);
    assert.equal(sandboxInfo.previewDisabled, true);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'synthetic edge cases');
}

async function scenarioCityInferenceThroughAi() {
  const convId = 'conv-city-ai';
  const app = await openApp({
    viewport: { width: 700, height: 900 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '城市识别', 30)],
    messages: [],
    aiSettings: AI_SETTINGS,
  });
  const { page } = app;
  try {
    await page.locator('#round8QuoteEntry').click();
    await page.waitForSelector('#round8QuoteSheet:not([hidden])');
    assert.equal(await page.locator('#round8QuoteCity').getAttribute('type'), 'hidden');
    assert.equal(await page.locator('#round8QuoteCity').isVisible(), false, 'the user must not be asked to fill city');
    assert.equal(await page.locator('#round8QuoteCity').getAttribute('required'), null);
    await page.fill('#round8QuoteHotel', '广州瑰丽');
    await page.fill('#round8QuoteCheckIn', '2027-06-01');
    await page.fill('#round8QuoteCheckOut', '2027-06-03');
    await page.locator('#round8QuoteFormSubmit').click();
    await page.waitForFunction(() => window.__r8Net.chatCalls.length === 1);
    await page.waitForFunction(() => document.getElementById('aiAccountingStatus')?.textContent.includes('回答完成'));
    const modes = await page.evaluate(() => window.__r8Net.calls.map(call => call.mode));
    assert.deepEqual(modes, ['chat'], 'a new search without city must let the AI resolve hotel/city, not call travel_quote with a blank city');
    const chatCall = await page.evaluate(() => window.__r8Net.chatCalls[0]);
    assert.match(chatCall.text, /广州瑰丽/);
    assert.match(chatCall.text, /2027-06-01/);
    assert.match(chatCall.text, /2027-06-03/);
    assert.equal(await page.locator('.assistant-message.user').count(), 1, 'form-to-AI handoff saves the natural-language request once');
    assert.equal(await page.locator('.assistant-message.assistant').count(), 1);
    assert.equal(await page.locator('#round8QuoteSheet').evaluate(element => element.hidden), true);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'city inference through AI');
}

async function scenarioConcurrencyAndFallback() {
  const queryA = {
    hotel_name: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
    check_in: '2027-03-15', check_out: '2027-03-17', adults: 2, rooms: 1,
    children: 0, child_ages: [], currency: 'CNY',
  };
  const queryB = {
    hotel_name: 'The St. Regis Guangzhou', city: 'Guangzhou', country: 'CN',
    check_in: '2027-04-10', check_out: '2027-04-12', adults: 2, rooms: 1,
    children: 0, child_ages: [], currency: 'CNY',
  };
  const convId = 'conv-ab';
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '并发查价', 30)],
    messages: [],
  });
  const { page } = app;
  try {
    assert.equal(await page.locator('.assistant-message.empty').count(), 1);
    await page.evaluate(({ queryA, queryB, conversationId }) => {
      window.Round8QuoteEntry.startDirectQuote({
        query: queryA, userText: '查 A 酒店', conversationId, userId: currentUser.id, epoch: sessionEpoch,
        requestId: 'r8-concurrency-a', source: 'concurrency-test',
      }).catch(() => {});
      window.Round8QuoteEntry.startDirectQuote({
        query: queryB, userText: '查 B 酒店', conversationId, userId: currentUser.id, epoch: sessionEpoch,
        requestId: 'r8-concurrency-b', source: 'concurrency-test',
      }).catch(() => {});
    }, { queryA, queryB, conversationId: convId });
    await page.waitForFunction(() => ['r8-concurrency-a', 'r8-concurrency-b'].every(id => window.__r8Net.calls.some(call => call.body?.request_id === id)));
    const callA = await callIdByRequest(page, 'r8-concurrency-a');
    const callB = await callIdByRequest(page, 'r8-concurrency-b');
    const eventsA = eventsFor(fixtures['guangzhou-rosewood-internal'], 'r8-concurrency-a', convId);
    const eventsB = eventsFor(fixtures['points-hotel-internal'], 'r8-concurrency-b', convId);
    await pushRaw(page, callA, rawSse([eventsA[0]]));
    await pushRaw(page, callB, rawSse([eventsB[0]]));
    await page.waitForFunction(() => document.querySelectorAll('.r8-live-message').length === 2);
    await pushRaw(page, callA, rawSse(eventsA.slice(1, 6)));
    await pushRaw(page, callB, rawSse(eventsB.slice(1, 7)));
    await page.waitForFunction(() => document.querySelectorAll('.r8-live-message .r8-rate-row').length >= 2);
    const liveScopes = await page.locator('.r8-live-message .r8-quote-board').evaluateAll(boards => boards.map(board => board.dataset.r8Board));
    assert.ok(liveScopes.some(scope => scope.includes('r8-concurrency-a')));
    assert.ok(liveScopes.some(scope => scope.includes('r8-concurrency-b')));
    assert.equal(await page.locator('.r8-live-message').count(), 2, 'A and B keep independent live cards');

    // B completes first, then A's late events must only touch A's card.
    await pushRaw(page, callB, rawSse(eventsB.slice(7)));
    await closeLiveCall(page, callB);
    await page.waitForSelector('.assistant-message .r8-quote-board');
    await page.waitForTimeout(120);
    const boardAfterB = normalize(await page.locator('.assistant-message .r8-quote-board').innerText());
    assert.match(boardAfterB, /The St\. Regis Guangzhou/);
    assert.match(boardAfterB, /Directrate/);
    assert.match(boardAfterB, /53,500 分/);
    assert.equal(boardAfterB.includes('Rosewood'), false, 'B final snapshot must not include A');
    const liveAfterB = await page.locator('.r8-live-message').count();
    assert.equal(liveAfterB <= 1, true, 'B saved reply replaces only its live card (A may need repaint)');
    await pushRaw(page, callA, rawSse(eventsA.slice(6)));
    await closeLiveCall(page, callA);
    await page.waitForFunction(() => document.querySelectorAll('.assistant-message .r8-quote-board').length === 2 && document.querySelectorAll('.r8-live-message').length === 0);
    const savedBoards = page.locator('.assistant-message .r8-quote-board');
    const savedLabels = await savedBoards.evaluateAll(boards => boards.map(board => board.getAttribute('aria-label')));
    const savedA = savedBoards.nth(savedLabels.findIndex(label => label.includes('Rosewood Guangzhou')));
    const savedB = savedBoards.nth(savedLabels.findIndex(label => label.includes('The St. Regis Guangzhou')));
    assert.equal(await savedA.count(), 1);
    assert.equal(await savedB.count(), 1);
    assert.equal(await savedA.locator('.r8-rate-row').count(), 6);
    assert.equal(await savedB.locator('.r8-rate-row').count(), 5);
    assert.equal(await savedA.locator('.r8-points-panel').count(), 0);
    assert.equal(await savedB.locator('.r8-points-panel').count(), 0);
    assert.equal(await savedB.locator('.r8-rate-row.is-points').count(), 1);
    assert.equal((await savedA.innerText()).includes('积分参考'), false);
    assert.equal((await savedB.innerText()).includes('Rosewood'), false, 'late A result must not bleed into B');
    assert.equal(await page.evaluate(() => window.__r8Net.calls.filter(call => call.mode === 'travel_quote').length), 2);
    assert.equal(await page.evaluate(() => window.__r8Net.chatCalls.length), 0);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'A/B concurrency');

  // Conversation switch must stop the live request and clear its DOM.
  const switchA = 'conv-switch-a';
  const switchB = 'conv-switch-b';
  const switchApp = await openApp({
    viewport: { width: 1280, height: 900 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(switchA, '切换前会话', 50), conversation(switchB, '切换后会话', 40)],
    messages: [message('switch-b-message', switchB, 'assistant', '切换后会话的旧消息', {}, 50)],
  });
  try {
    const switchPage = switchApp.page;
    assert.equal(await switchPage.evaluate(() => assistantConversationId), switchA);
    await switchPage.evaluate(({ query, conversationId }) => {
      window.Round8QuoteEntry.startDirectQuote({
        query, userText: '切换测试查价', conversationId, userId: currentUser.id, epoch: sessionEpoch,
        requestId: 'r8-switch-live', source: 'switch-test',
      }).catch(() => {});
    }, { query: queryA, conversationId: switchA });
    await switchPage.waitForFunction(() => window.__r8Net.calls.some(call => call.body?.request_id === 'r8-switch-live'));
    const switchCall = await callIdByRequest(switchPage, 'r8-switch-live');
    const switchEvents = eventsFor(fixtures['guangzhou-rosewood-internal'], 'r8-switch-live', switchA);
    await pushRaw(switchPage, switchCall, rawSse(switchEvents.slice(0, 6)));
    await switchPage.waitForSelector('.r8-live-message .r8-rate-row');
    await switchPage.evaluate(async id => { await switchAssistantConversation(id); }, switchB);
    await switchPage.waitForFunction(id => typeof assistantConversationId !== 'undefined' && assistantConversationId === id, switchB);
    await switchPage.waitForFunction(() => document.querySelector('.assistant-message')?.innerText.includes('切换后会话的旧消息'));
    assert.equal(await switchPage.locator('.r8-live-message').count(), 0, 'conversation switch removes the old live card');
    assert.equal(await switchPage.locator('.r8-quote-board').count(), 0, 'the previous request must not paint into the new conversation');
    assert.equal(await switchPage.evaluate(() => {
      const call = window.__r8Net.calls.find(item => item.body?.request_id === 'r8-switch-live');
      return Boolean(call?.aborted);
    }), true, 'conversation switch aborts the old request');
    assert.equal(await switchPage.evaluate(() => [...travelCompareSelection.keys()].filter(key => key.startsWith('r8|')).length), 0);
    assert.equal(await switchPage.evaluate(() => window.__r8Net.chatCalls.length), 0);
  } finally {
    await switchApp.context.close();
  }
  assertNoPageErrors(switchApp, 'conversation switch');

  // Unsupported direct-quote mode falls back to the existing AI chat path.
  const fallbackConv = 'conv-fallback';
  const fallbackApp = await openApp({
    viewport: { width: 1280, height: 900 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(fallbackConv, '回退查价', 30)],
    messages: [],
    aiSettings: AI_SETTINGS,
  });
  try {
    const fallbackPage = fallbackApp.page;
    await fallbackPage.evaluate(() => { window.__r8Net.travelBehavior = 'unsupported'; });
    await fallbackPage.evaluate(({ query, conversationId }) => {
      window.Round8QuoteEntry.startDirectQuote({
        query, userText: '请查广州瑰丽 2027-03-15 至 2027-03-17', conversationId,
        userId: currentUser.id, epoch: sessionEpoch, requestId: 'r8-fallback', source: 'fallback-test',
      }).catch(() => {});
    }, { query: queryA, conversationId: fallbackConv });
    await fallbackPage.waitForFunction(() => window.__r8Net.chatCalls.length === 1);
    await fallbackPage.waitForFunction(() => document.querySelector('.assistant-message.assistant')?.innerText.includes('已切换为对话查价（测试桩）'));
    await fallbackPage.waitForFunction(() => document.getElementById('aiAccountingStatus')?.textContent.includes('回答完成'));
    const fallbackCalls = await fallbackPage.evaluate(() => window.__r8Net.calls.map(call => ({ mode: call.mode, id: call.id })));
    assert.deepEqual(fallbackCalls.map(call => call.mode), ['travel_quote', 'chat']);
    const chatCall = await fallbackPage.evaluate(() => window.__r8Net.chatCalls[0]);
    assert.equal(chatCall.text, '请查广州瑰丽 2027-03-15 至 2027-03-17');
    assert.equal(chatCall.conversation_id, fallbackConv);
    assert.equal(await fallbackPage.locator('.r8-live-message').count(), 0, 'fallback must remove the unsupported live card');
    assert.equal(await fallbackPage.locator('.assistant-message.user').count(), 1, 'fallback must not duplicate the saved user message');
    assert.equal(await fallbackPage.locator('.assistant-message.assistant').count(), 1);
    assert.equal(await fallbackPage.locator('.r8-quote-board').count(), 0);

    // A still-old production function does not know travel_quote and validates
    // the absent `text` field. That exact legacy 400 must also fall back
    // instead of showing "请输入 1 到 2000 字的内容" as a pricing error.
    await fallbackPage.evaluate(() => { window.__r8Net.travelBehavior = 'legacy_text_error'; });
    await fallbackPage.evaluate(({ query, conversationId }) => {
      window.Round8QuoteEntry.startDirectQuote({
        query, userText: '请查旧后端接口', conversationId, userId: currentUser.id, epoch: sessionEpoch,
        requestId: 'r8-legacy-backend', source: 'legacy-backend-test',
      }).catch(() => {});
    }, { query: queryA, conversationId: fallbackConv });
    await fallbackPage.waitForFunction(() => window.__r8Net.chatCalls.length === 2);
    await fallbackPage.waitForFunction(() => document.querySelectorAll('.assistant-message.assistant').length === 2);
    assert.equal(await fallbackPage.locator('.r8-live-message').count(), 0, 'legacy 400 fallback removes the live card');
    assert.equal(await fallbackPage.locator('.assistant-message.user').count(), 2, 'legacy fallback must not duplicate the user message');
    assert.equal(await fallbackPage.evaluate(() => window.__r8Net.calls.map(call => call.mode).join(',')), 'travel_quote,chat,travel_quote,chat');
    assert.equal(await fallbackPage.locator('.assistant-message.assistant').last().innerText().then(text => text.includes('查价未完成')), false);

    // A real server failure is shown as an error reply and is not retried.
    await fallbackPage.evaluate(() => { window.__r8Net.travelBehavior = 'server_error'; });
    await fallbackPage.evaluate(({ query, conversationId }) => {
      window.Round8QuoteEntry.startDirectQuote({
        query, userText: '请查第二遍', conversationId, userId: currentUser.id, epoch: sessionEpoch,
        requestId: 'r8-server-error', source: 'error-test',
      }).catch(() => {});
    }, { query: queryA, conversationId: fallbackConv });
    await fallbackPage.waitForFunction(() => document.querySelectorAll('.assistant-message.assistant').length === 3 && document.querySelector('.assistant-message.assistant:last-of-type')?.innerText.includes('查价未完成'));
    assert.match(normalize(await fallbackPage.locator('.assistant-message.assistant').last().innerText()), /查价服务暂时不可用/);
    assert.match(await textOf(fallbackPage, '#aiAccountingStatus'), /查价服务暂时不可用/);
    assert.equal(await fallbackPage.locator('.r8-live-message').count(), 0);
    await fallbackPage.waitForTimeout(150);
    const finalCalls = await fallbackPage.evaluate(() => window.__r8Net.calls.map(call => call.mode));
    assert.deepEqual(finalCalls, ['travel_quote', 'chat', 'travel_quote', 'chat', 'travel_quote']);
    assert.equal(await fallbackPage.evaluate(() => window.__r8Net.chatCalls.length), 2);
  } finally {
    await fallbackApp.context.close();
  }
  assertNoPageErrors(fallbackApp, 'fallback and error');
}

async function scenarioPriceTableOfferPaging() {
  const result = JSON.parse(JSON.stringify(fixtures['guangzhou-rosewood-internal'].result));
  const section = result.rows.find(row => row.channel_id === 'rollinggo');
  assert.ok(section, 'rollinggo fixture row exists');
  const [baseOfferA, baseOfferB] = section.offers;
  const makeOffer = (id, roomName, bedClass, bedType, perNight) => ({
    ...baseOfferA,
    offer_id: `offer_rate_paging_${id}`,
    room_name: roomName,
    bed_class: bedClass,
    bed_type: bedType,
    price_per_room_per_night: perNight,
    price_per_night: perNight,
    total_price: perNight * 2,
    price_all_rooms_per_night: perNight,
    breakfast_count: 0,
    meal_plan: 'Room only',
    cancellation_class: 'non_refundable',
    cancel_policy: 'Non-refundable',
    refundable: false,
    perks: [],
  });
  const extraGardenOffers = Array.from({ length: 17 }, (_, index) =>
    makeOffer(`garden_extra_${index}`, 'Garden Suite', 'king', '1 King Bed', 2700 + index));
  section.offers = [
    baseOfferA,
    baseOfferB,
    makeOffer('premier', 'Premier King Room', 'king', '1 King Bed', 2200),
    makeOffer('twin', 'Deluxe Twin Room', 'twin', '2 Twin Beds', 2250),
    makeOffer('exec_king', 'Executive King Room', 'king', '1 King Bed', 2400),
    makeOffer('exec_twin', 'Executive Twin Room', 'twin', '2 Twin Beds', 2450),
    makeOffer('garden_a', 'Garden Suite', 'king', '1 King Bed', 2600),
    makeOffer('garden_b', 'Garden Suite', 'king', '1 King Bed', 2650),
    ...extraGardenOffers,
  ];
  section.offers[1] = { ...baseOfferB, room_name: baseOfferA.room_name, bed_class: baseOfferA.bed_class, bed_type: baseOfferA.bed_type };
  section.match_summary = {
    ...(section.match_summary || {}),
    total_offers: 25, matched_offers: 25, returned_offers: 25,
    room_type_count: 6, matched_room_type_count: 6, returned_room_count: 6,
    truncated: false,
  };
  result.comparable_groups = [];
  result.reference_groups = [];
  result.notes = [];
  const convId = 'conv-rate-paging';
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '多房型价格表', 30)],
    messages: [
      message('rooms-user', convId, 'user', '请查多房型价格表', {}, 10),
      message('rooms-quote', convId, 'assistant', '酒店查价结果', { travel_results: [result] }, 20),
    ],
  });
  const { page } = app;
  try {
    await page.waitForSelector('.r8-quote-board');
    const block = page.locator('.r8-rate-block[aria-label="道旅 RollingGo 报价"]');
    await page.waitForFunction(() => {
      const rolling = document.querySelector('.r8-rate-block[aria-label="道旅 RollingGo 报价"]');
      return rolling && rolling.querySelectorAll('.r8-rate-row').length === 5;
    });
    assert.match(await textOf(page, '.r8-result-meta'), /4 个渠道 · 29 个方案 · 9 个房型/);
    const more = block.locator('.r8-rate-more');
    assert.equal(await more.count(), 1);
    assert.match(normalize(await more.innerText()), /展开其余 20 个方案/);
    assert.match(normalize(await more.innerText()), /当前共 25 个方案 · 6 个房型 · 已展示 5 个 · 每次加载 20 个/);
    assert.equal(await block.locator('.r8-rate-row').count(), 5, 'RollingGo shows five offers by default');
    assert.equal(await block.locator('.r8-rate-row').filter({ hasText: 'Garden Suite' }).count(), 0, 'offers beyond the first five are not rendered before expansion');
    assert.equal(await block.locator('.r8-rate-row').filter({ hasText: 'Executive King Room' }).count(), 1, 'the fifth offer is visible by default');

    await scrollPanelTo(page, '.r8-rate-meta', 'start');
    await shot(page, '16-desktop-rate-table-room-paging.png');

    await more.click();
    await page.waitForFunction(() => {
      const rolling = document.querySelector('.r8-rate-block[aria-label="道旅 RollingGo 报价"]');
      return rolling && rolling.querySelectorAll('.r8-rate-row').length === 20;
    });
    assert.equal(await block.locator('.r8-rate-row').count(), 20, 'the first page shows twenty offers');
    assert.equal(await block.locator('.r8-rate-row').filter({ hasText: 'Garden Suite' }).count() > 0, true, 'expanding reveals the first full page');
    assert.equal(await block.locator('[data-r8-offer-id="offer_rate_paging_garden_extra_16"]').count(), 0, 'offers beyond the first page stay behind “load more”');
    assert.match(normalize(await block.locator('.r8-rate-more').innerText()), /加载更多方案（剩余 5 个）/);
    assert.equal(await block.locator('.r8-rate-more').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'expanding offers never calls the backend');
    await scrollPanelTo(page, '.r8-rate-meta', 'start');
    await shot(page, '16b-desktop-rate-table-room-paging-expanded.png');
    await block.locator('.r8-rate-more').click();
    await page.waitForFunction(() => {
      const rolling = document.querySelector('.r8-rate-block[aria-label="道旅 RollingGo 报价"]');
      return rolling && rolling.querySelectorAll('.r8-rate-row').length === 25;
    });
    assert.equal(await block.locator('[data-r8-offer-id="offer_rate_paging_garden_extra_16"]').count(), 1, 'the later page is reachable without a permanent cap');
    assert.match(normalize(await block.locator('.r8-rate-more').innerText()), /收起其余方案/);
    assert.equal(await page.evaluate(() => window.__r8Net.calls.length), 0, 'loading later offers never calls the backend');
    await shot(page, '16c-desktop-rate-table-room-paging-loaded-all.png');
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'price table offer paging');
}

async function scenarioSingleChannelRefresh() {
  const fixture = fixtures['guangzhou-rosewood-internal'];
  const result = JSON.parse(JSON.stringify(fixture.result));
  result.rows = result.rows.filter(row => ['rollinggo', 'trivago'].includes(row.channel_id));
  result.comparable_groups = [];
  result.reference_groups = [];
  result.notes = [];
  result.planning = {
    ...result.planning,
    selected: (result.planning?.selected || []).filter(item => ['rollinggo', 'trivago'].includes(item.channel_id)),
    cache: { hits: [], misses: ['rollinggo', 'trivago'] },
  };
  const rollinggo = result.rows.find(row => row.channel_id === 'rollinggo');
  const trivago = result.rows.find(row => row.channel_id === 'trivago');
  const trivagoRetrieved = trivago.retrieved_at;
  const convId = 'conv-r9-refresh';
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '单渠道刷新', 30)],
    messages: [
      message('refresh-user', convId, 'user', '查广州瑰丽 2027-03-15 至 2027-03-17 的报价', {}, 10),
      message('refresh-quote', convId, 'assistant', '酒店查价结果', { travel_results: [result] }, 20),
    ],
  });
  const { page } = app;
  const openChannelRefresh = async () => {
    const row = page.locator('.r8-rate-row').filter({ hasText: 'Deluxe King Room' }).first();
    await row.locator('[data-r8-rate-details]').click();
    const button = page.locator('.r8-rate-panel [data-r8-retry-channel="rollinggo"]').first();
    await button.waitFor();
    page.once('dialog', dialog => dialog.accept());
    await button.click();
  };
  try {
    await page.waitForSelector('.r8-quote-board');
    await page.waitForFunction(() => document.querySelectorAll('.r8-rate-row').length >= 3);

    await openChannelRefresh();
    await waitForTravelCalls(page, 1);
    const callId = await page.evaluate(() => window.__r8Net.calls.find(call => call.mode === 'travel_quote').id);
    const body = await page.evaluate(id => window.__r8Net.calls.find(call => call.id === id).body, callId);
    assert.deepEqual(body.refresh_channels, ['rollinggo'], 'single-channel refresh explicitly bypasses only that channel cache');
    assert.deepEqual(body.query.channels, ['rollinggo']);
    assert.equal(body.query.hotel_name, 'Rosewood Guangzhou');
    assert.equal(body.query.check_in, '2027-03-15');
    assert.equal(body.query.check_out, '2027-03-17');

    const newRow = JSON.parse(JSON.stringify(rollinggo));
    newRow.row_id = 'row_refresh_new';
    newRow.retrieved_at = '2027-01-01T00:00:05.000Z';
    newRow.cache_hit = false;
    newRow.offers = newRow.offers.map((offer, index) => ({
      ...offer,
      offer_id: `offer_refresh_${index}`,
      total_price: Number(offer.total_price) + 100,
      price_per_night: Number(offer.price_per_night) + 50,
    }));
    const refreshed = JSON.parse(JSON.stringify(result));
    refreshed.rows = [newRow];
    refreshed.retrieved_at = newRow.retrieved_at;
    refreshed.query = { ...result.query, channels_mode: 'requested', requested_channels: ['rollinggo'] };
    refreshed.planning = {
      ...result.planning,
      mode: 'requested', requested_channels: ['rollinggo'],
      selected: (result.planning.selected || []).filter(item => item.channel_id === 'rollinggo'),
      cache: { hits: [], misses: ['rollinggo'] },
    };
    const queryStarted = {
      ...fixture.events[0],
      request_id: body.request_id, conversation_id: body.conversation_id, seq: 1,
      query: refreshed.query, plan: refreshed.planning,
    };
    const startedBase = fixture.events.find(event => event.type === 'channel_started' && event.channel_id === 'rollinggo');
    const resultBase = fixture.events.find(event => event.type === 'channel_result' && event.row?.channel_id === 'rollinggo');
    const events = [
      queryStarted,
      { ...startedBase, request_id: body.request_id, conversation_id: body.conversation_id, seq: 2, row_id: newRow.row_id, channel_label: newRow.channel_label },
      { ...resultBase, request_id: body.request_id, conversation_id: body.conversation_id, seq: 3, row_id: newRow.row_id, row: newRow },
      { ...fixture.events.at(-1), request_id: body.request_id, conversation_id: body.conversation_id, seq: 4, elapsed_ms: 5, result: refreshed },
    ];
    await pushRaw(page, callId, rawSse(events));
    await closeLiveCall(page, callId);
    const afterSuccess = await page.waitForFunction(() => {
      const message = window.__bench.messages.find(item => item.id === 'refresh-quote');
      const merged = message?.metadata?.travel_results?.[0];
      const target = merged?.rows?.find(row => row.channel_id === 'rollinggo');
      return target?.retrieved_at === '2027-01-01T00:00:05.000Z' ? merged : null;
    }).then(handle => handle.jsonValue());
    assert.equal(afterSuccess.rows.find(row => row.channel_id === 'rollinggo').offers[0].total_price, 4200);
    assert.equal(afterSuccess.rows.find(row => row.channel_id === 'trivago').retrieved_at, trivagoRetrieved, 'other channel timestamps are not rewritten');
    await page.waitForFunction(() => document.querySelector('.r8-rate-groups')?.textContent.includes('4,200'));
    assert.equal((await textOf(page, '.r8-rate-groups')).includes('旧价'), false, 'a successful refresh is not marked stale');

    await page.evaluate(() => { window.__r8Net.travelBehavior = 'server_error'; });
    await openChannelRefresh();
    await waitForTravelCalls(page, 2);
    const afterFailure = await page.waitForFunction(() => {
      const message = window.__bench.messages.find(item => item.id === 'refresh-quote');
      const merged = message?.metadata?.travel_results?.[0];
      const target = merged?.rows?.find(row => row.channel_id === 'rollinggo');
      return target?.stale === true ? merged : null;
    }).then(handle => handle.jsonValue());
    const staleTarget = afterFailure.rows.find(row => row.channel_id === 'rollinggo');
    assert.equal(staleTarget.retrieved_at, '2027-01-01T00:00:05.000Z', 'failed refresh keeps the old timestamp');
    assert.equal(staleTarget.offers[0].total_price, 4200, 'failed refresh keeps the old price');
    assert.equal(afterFailure.rows.find(row => row.channel_id === 'trivago').retrieved_at, trivagoRetrieved);
    assert.match(normalize(await page.locator('.r8-rate-groups').innerText()), /旧价/);
    assert.match(normalize(await page.locator('.r8-rate-groups').innerText()), /4,200/);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'single-channel refresh');
}

async function scenarioConversationTravelContext() {
  const result = JSON.parse(JSON.stringify(fixtures['guangzhou-rosewood-internal'].result));
  result.rows = result.rows.filter(row => ['rollinggo', 'trivago'].includes(row.channel_id));
  result.comparable_groups = [];
  result.reference_groups = [];
  const convA = 'conv-r9-context-a';
  const convB = 'conv-r9-context-b';
  const app = await openApp({
    viewport: { width: 1280, height: 900 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convA, '带报价的会话', 40), conversation(convB, '另一个会话', 30)],
    messages: [
      message('ctx-a-user', convA, 'user', '查广州瑰丽 2027-03-15 至 2027-03-17 的报价', {}, 10),
      message('ctx-a-quote', convA, 'assistant', '酒店查价结果', { travel_results: [result] }, 20),
      message('ctx-b-user', convB, 'user', '查昨天录入的订单金额', {}, 25),
    ],
    aiSettings: AI_SETTINGS,
  });
  const { page } = app;
  const switchTo = async id => {
    await page.evaluate(async conversationId => { await switchAssistantConversation(conversationId); }, id);
    await page.waitForTimeout(120);
  };
  const send = async text => {
    await page.evaluate(async question => { await runAssistantChat(question, ''); }, text);
  };
  try {
    await switchTo(convA);
    await send('换成双床呢');
    await page.waitForFunction(() => window.__r8Net.chatCalls.length === 1);
    const first = await page.evaluate(() => window.__r8Net.chatCalls[0]);
    assert.equal(first.recent_travel_context?.query?.hotel_name, 'Rosewood Guangzhou', 'same-conversation follow-up receives its visible travel context');
    assert.equal(first.recent_travel_context?.conversation_id, convA);
    assert.ok(first.recent_travel_context?.rows?.some(row => row.offers.length));

    await switchTo(convB);
    await send('查昨天录入的订单金额');
    await page.waitForFunction(() => window.__r8Net.chatCalls.length === 2);
    const second = await page.evaluate(() => window.__r8Net.chatCalls[1]);
    assert.equal(second.recent_travel_context, undefined, 'another conversation must not inherit the first conversation travel context');

    await switchTo(convA);
    await send('刷新这家');
    await page.waitForFunction(() => window.__r8Net.chatCalls.length === 3);
    const third = await page.evaluate(() => window.__r8Net.chatCalls[2]);
    assert.equal(third.recent_travel_context?.query?.hotel_name, 'Rosewood Guangzhou', 'returning to the first conversation restores its scoped context');
    assert.equal(third.recent_travel_context?.conversation_id, convA);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'conversation travel context isolation');
}

async function scenarioVisibleTravelContext() {
  const result = JSON.parse(JSON.stringify(fixtures['guangzhou-rosewood-internal'].result));
  const section = result.rows.find(row => row.channel_id === 'rollinggo');
  const base = section.offers[0];
  const makeOffer = (id, roomName, breakfast, amount) => ({
    ...base,
    offer_id: `offer_visible_${id}`,
    room_name: roomName,
    bed_class: 'king',
    bed_type: '1 King Bed',
    price_per_room_per_night: amount,
    price_per_night: amount,
    total_price: amount * 2,
    price_all_rooms_per_night: amount,
    breakfast_count: breakfast,
    meal_plan: breakfast ? 'Breakfast for 2' : 'Room only',
    cancellation_class: breakfast ? 'free_cancel' : 'non_refundable',
    cancel_policy: breakfast ? 'Free cancellation until 2027-03-13 18:00' : 'Non-refundable',
    refundable: Boolean(breakfast),
    perks: [],
  });
  section.offers = [
    makeOffer('a', 'Breakfast Room One', 2, 2100),
    makeOffer('b', 'Breakfast Room Two', 2, 2200),
    makeOffer('c', 'Breakfast Room Three', 2, 2300),
    makeOffer('d', 'Breakfast Room Four', 2, 2400),
    makeOffer('e', 'Breakfast Room Five', 2, 2500),
    makeOffer('f', 'Breakfast Room Six', 2, 2600),
    makeOffer('g', 'Breakfast Room Seven', 2, 2700),
    makeOffer('h', 'Room Only One', 0, 2000),
    makeOffer('i', 'Room Only Two', 0, 2050),
  ];
  section.match_summary = {
    ...(section.match_summary || {}),
    total_offers: section.offers.length, matched_offers: section.offers.length,
    returned_offers: section.offers.length, room_type_count: section.offers.length, matched_room_type_count: section.offers.length,
    returned_room_count: section.offers.length, truncated: false,
  };
  result.rows = [section];
  result.comparable_groups = [];
  result.reference_groups = [];
  result.notes = [];
  const convId = 'conv-r9-visible-offers';
  const app = await openApp({
    viewport: { width: 1440, height: 1000 },
    features: INTERNAL_FEATURES,
    conversations: [conversation(convId, '可见方案顺序', 30)],
    messages: [
      message('visible-user', convId, 'user', '查广州瑰丽 2027-03-15 至 2027-03-17 的报价', {}, 10),
      message('visible-quote', convId, 'assistant', '酒店查价结果', { travel_results: [result] }, 20),
    ],
    aiSettings: AI_SETTINGS,
  });
  const { page } = app;
  const visibleIds = () => page.$$eval('.r8-rate-row[data-r8-offer-id]', rows => rows.map(row => row.getAttribute('data-r8-offer-id')));
  try {
    await page.waitForSelector('.r8-quote-board');
    await page.waitForFunction(() => document.querySelectorAll('.r8-rate-row').length === 5);
    await page.locator('[data-r8-meal="double"]').click();
    await page.waitForFunction(() => document.querySelector('.r8-chip[data-r8-meal="double"]')?.classList.contains('is-active') === true);
    const filteredIds = await visibleIds();
    assert.equal(filteredIds.length, 5, 'only the first five filtered offers are rendered before expansion');
    await page.evaluate(async () => { await runAssistantChat('把刚才第二个方案做成草稿', ''); });
    await page.waitForFunction(() => window.__r8Net.chatCalls.length === 1);
    const firstContext = await page.evaluate(() => window.__r8Net.chatCalls[0].recent_travel_context);
    assert.deepEqual(firstContext.display_order.map(item => item.offer_id), filteredIds, 'the model receives the actual filtered and rendered offer order');
    assert.equal(firstContext.ui_state.filters.meal, 'double');
    assert.equal(firstContext.display_order.length, 5, 'filtered-out and unexpanded offers are absent from the visible order');
    assert.deepEqual(firstContext.ui_state.visible_offer_ids, filteredIds);
    assert.equal(firstContext.display_order[1].current_visible, true);

    await page.locator('.r8-rate-more').first().click();
    await page.waitForFunction(() => document.querySelectorAll('.r8-rate-row').length === 7);
    const expandedIds = await visibleIds();
    assert.equal(expandedIds.length, 7, 'expanding the offer pager reveals the remaining double-breakfast offers');
    await page.evaluate(async () => { await runAssistantChat('第二个方案', ''); });
    await page.waitForFunction(() => window.__r8Net.chatCalls.length === 2);
    const expandedContext = await page.evaluate(() => window.__r8Net.chatCalls[1].recent_travel_context);
    assert.deepEqual(expandedContext.display_order.map(item => item.offer_id), expandedIds, 'the model sees the expanded visible order after the user expands');
    assert.equal(expandedContext.ui_state.filters.meal, 'double');
    assert.equal(expandedContext.ui_state.visible_offer_ids.length, 7);
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'visible travel offer context');
}

async function scenarioProtectedTravelHistory() {
  const convId = 'conv-r9-protected';
  const conversationRow = conversation(convId, '受保护上下文', 30);
  conversationRow.summary = '旧摘要：内部积分 56000 分';
  const app = await openApp({
    viewport: { width: 1280, height: 900 },
    features: INTERNAL_FEATURES,
    conversations: [conversationRow],
    messages: [
      message('protected-question', convId, 'user', '不要重查，刚刚要多少积分', {}, 10),
      message(
        'protected-answer',
        convId,
        'assistant',
        '刚刚的积分是 56000 分，佣金 300 元。',
        { travel_context_protected: true, travel_results: [], intent: 'general_assistance' },
        20,
      ),
    ],
    aiSettings: AI_SETTINGS,
  });
  const { page } = app;
  try {
    await page.waitForFunction(() => document.getElementById('assistantConversation')?.innerText.includes('56000'));
    assert.equal(
      await page.evaluate(() => assistantMessageHiddenFromTravelPricing({ role: 'assistant', metadata: { travel_context_protected: true, travel_results: [] } })),
      false,
      'internal raw-price account may view its own protected reply on the current page',
    );
    const contextBefore = await page.evaluate(() => assistantModelContext());
    assert.equal(contextBefore.conversation_summary, '', 'a protected reply suppresses the reusable summary');
    assert.equal(
      contextBefore.history.some(entry => String(entry.content || '').includes('56000')),
      false,
      'a protected no-tool reply must not enter ordinary model history',
    );
    assert.equal(contextBefore.history.some(entry => String(entry.content || '').includes('佣金 300')), false);
    const copied = await page.evaluate(async () => {
      window.__r9Copied = '';
      const original = copyAssistantText;
      copyAssistantText = async text => {
        window.__r9Copied = String(text);
        return true;
      };
      document.querySelector('.assistant-message.assistant [data-copy-assistant-message]')?.click();
      await new Promise(resolve => setTimeout(resolve, 30));
      copyAssistantText = original;
      return window.__r9Copied;
    });
    assert.match(copied, /56000/, 'copy uses the validated assistant reply content');
    // Round-trip a protected no-tool server reply through the real chat
    // handler and verify the payload the client actually persists. The next
    // request must also carry neither the protected history nor a reusable
    // summary, even though the browser still holds both in memory.
    await page.evaluate(async () => {
      window.__r8Net.chatAnswer = '再确认一次：56000 分。';
      window.__r8Net.chatTravelContextProtected = true;
      await runAssistantChat('再确认一次', '');
    });
    const protectedSave = await page.evaluate(() => {
      const request = window.__r8Net.chatCalls[window.__r8Net.chatCalls.length - 1];
      const saved = window.__bench.messages.filter(item => item.role === 'assistant').at(-1);
      return {
        requestSummary: request?.conversation_summary,
        requestHistory: request?.history || [],
        savedContent: saved?.content,
        savedMetadata: saved?.metadata || null,
        localSummary: assistantConversations.find(item => item.id === 'conv-r9-protected')?.summary,
      };
    });
    assert.equal(protectedSave.requestSummary, '', 'the follow-up model request must not receive a reusable summary');
    assert.equal(
      protectedSave.requestHistory.some(entry => String(entry.content || '').includes('56000')),
      false,
      'the follow-up model request must not receive protected history',
    );
    assert.equal(protectedSave.savedContent, '再确认一次：56000 分。');
    assert.equal(protectedSave.savedMetadata?.travel_context_protected, true, 'the protected server marker must be persisted in assistant_messages.metadata');
    assert.equal('travel_results' in protectedSave.savedMetadata, false, 'a protected no-tool reply persists no empty travel_results key');
    assert.equal(protectedSave.localSummary, '', 'the protected server response clears the client-side reusable summary');

    // Same-page permission revocation must hide the protected reply and keep
    // it out of history/summary even though the browser still holds the array.
    await page.evaluate(() => {
      currentFeatures.delete('travel.raw_price');
      applyFeatureVisibility();
      renderAssistantConversation();
    });
    await page.waitForFunction(() => !document.getElementById('assistantConversation')?.innerText.includes('56000'));
    const contextAfter = await page.evaluate(() => assistantModelContext());
    assert.equal(contextAfter.history.some(entry => String(entry.content || '').includes('56000')), false);
    assert.equal(contextAfter.conversation_summary, '');
    assert.equal(
      await page.evaluate(() => assistantMessageHiddenFromTravelPricing({ role: 'assistant', metadata: { travel_context_protected: true, travel_results: [] } })),
      true,
      'a downgraded account must hide protected no-tool replies',
    );

    await page.evaluate(() => {
      currentFeatures.add('travel.raw_price');
      applyFeatureVisibility();
      renderAssistantConversation();
    });
    await page.waitForFunction(() => document.getElementById('assistantConversation')?.innerText.includes('56000'));
    await page.evaluate(() => clearSessionScopedState());
    await page.waitForFunction(() => !document.getElementById('assistantConversation')?.innerText.includes('56000'));
    assert.equal(await page.evaluate(() => assistantMessages.length), 0, 'session reset drops protected same-page messages');
    assert.equal(await page.evaluate(() => assistantTravelContextCache.size), 0, 'session reset drops travel context cache');
  } finally {
    await app.context.close();
  }
  assertNoPageErrors(app, 'protected travel history');
}

async function scenarioRound10Diagnostics() {
  for (const viewport of [
    { name: 'desktop', width: 1440, height: 1000 },
    { name: 'mobile', width: 390, height: 825 },
  ]) {
    const app = await openApp({
      viewport: { width: viewport.width, height: viewport.height },
      features: INTERNAL_FEATURES,
      profileRole: 'admin',
      conversations: [],
      messages: [],
    });
    try {
      const { page } = app;
      assert.equal(await page.evaluate(() => document.querySelector('[data-view="travelDiagnostics"]')?.hidden === false), true, 'the admin menu exposes AI 查询诊断');
      await page.evaluate(() => showView('travelDiagnostics'));
      await page.waitForFunction(() => document.querySelectorAll('.td-trace-row').length === 1);
      assert.equal(await page.locator('#travelDiagnosticsView').isVisible(), true);
      await page.locator('[data-td-open]').first().click();
      await page.waitForFunction(() => document.querySelector('.td-offer-scroll tbody')?.innerText.includes('fbrow_fixture_0001'));
      const detail = normalize(await page.locator('#tdDetail').innerText());
      assert.match(detail, /Deluxe King/);
      assert.match(detail, /未知（无回执）/, 'server-sent rows without a client receipt are labelled unknown');
      assert.match(detail, /已引用/, 'model citation state is visible');
      assert.match(detail, /字段依据/);
      assert.match(normalize(await page.locator('#tdIdentityList').innerText()), /Synthetic Grand Hotel/);
      assert.match(normalize(await page.locator('#tdIdentityList').innerText()), /verified/);
      await page.locator('#tdReplay').click();
      await page.waitForSelector('.td-replay');
      const replayText = normalize(await page.locator('.td-replay').innerText());
      assert.match(replayText, /离线重放/);
      assert.match(replayText, /before_offers 1/);
      assert.match(replayText, /after_offers 1/);
      const overflow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
      assert.equal(overflow.scroll <= overflow.width + 1, true, `${viewport.name}: diagnostics view has no horizontal root overflow`);
      await mkdir(resolve(root, 'output/round10'), { recursive: true });
      await page.waitForTimeout(120);
      await page.screenshot({ path: resolve(root, `output/round10/diagnostics-${viewport.name}.png`) });
    } finally {
      await app.context.close();
    }
    assertNoPageErrors(app, `round 10 diagnostics ${viewport.name}`);
  }
}

async function runRound8BrowserSuite() {
  await scenarioInternalDesktop();
  console.log('[round8-ui] internal desktop scenario passed');
  await scenarioCustomerAndLegacy();
  console.log('[round8-ui] customer isolation and legacy history scenario passed');
  await scenarioTabletMultiroom();
  console.log('[round8-ui] tablet multi-room / long-name / broken-cover scenario passed');
  await scenarioMobilePoints();
  console.log('[round8-ui] mobile points/filter/selection scenario passed');
  await scenarioVipCustomerPoints();
  console.log('[round8-ui] VIP customer points are safe and disappear on downgrade');
  await scenarioMobile360Live();
  console.log('[round8-ui] 360px direct-quote form / stream / timeout scenario passed');
  await scenarioCityInferenceThroughAi();
  console.log('[round8-ui] natural-language hotel search routes through AI for city/hotel resolution without a visible city field');
  await scenarioCustomerAllFixtures();
  console.log('[round8-ui] all four customer fixtures scenario passed');
  await scenarioMultiHotel();
  console.log('[round8-ui] same-name multi-hotel candidate scenario passed');
  await scenarioSyntheticEdges();
  console.log('[round8-ui] strict/reference, commission, sandbox, failure and single-offer edge cases passed');
  await scenarioPriceTableOfferPaging();
  console.log('[round8-ui] price table offer paging shows five offers per channel by default, expands to a 20-offer page and loads the remaining rows on demand');
  await scenarioSingleChannelRefresh();
  console.log('[round8-ui] single-channel refresh updates only the target and keeps stale results on failure');
  await scenarioConversationTravelContext();
  console.log('[round8-ui] travel follow-up context stays scoped across conversation switches');
  await scenarioVisibleTravelContext();
  console.log('[round8-ui] model context follows actual filtered and expanded visible offers');
  await scenarioProtectedTravelHistory();
  console.log('[round8-ui] protected no-tool replies stay out of model history/summary and hide on downgrade');
  await scenarioConcurrencyAndFallback();
  console.log('[round8-ui] A/B concurrency, conversation switch, unsupported-mode fallback and server-error scenario passed');
  await scenarioRound10Diagnostics();
  console.log('[round10-ui] admin diagnostics desktop/mobile timeline, row provenance and offline replay scenario passed');
}

let exitCode = 0;
try {
  await runRound8BrowserSuite();
  await writeFile(resolve(outputDir, 'round8-browser-results.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    branch: process.env.ROUND8_BRANCH || 'round8-ui',
    fixtures: {
      directory: 'tests/fixtures/round8',
      files: Object.keys(fixtures).length,
      names: Object.keys(fixtures).sort(),
      note: 'Eight protocol fixtures replayed with request_id/conversation_id bound to the current test request; the points fixture uses the 2027-01-01 agreed Marriott benchmark of 410; no supplier call.',
    },
    method: 'Headless Microsoft Edge via playwright-core against the real public/index.html, app.js and stylesheets. Supabase client, ai-accounting fetch stream and browser clock are deterministic in-page test doubles. Timestamps are performance.now() around a stream enqueue and the first DOM state that makes the row selectable / final card visible; Playwright polling and page round-trips are included, so these are upper-bound UI latency samples on a local synthetic network.',
    clock: FIXED_NOW,
    timing,
    screenshots: extraShots,
    networkAssertions: [
      'filters and per-night / whole-stay switches: zero ai-accounting calls',
      'saved-card and customer-view rendering: zero ai-accounting calls',
      'direct-quote double submit: exactly one travel_quote request',
      'A/B overlap: two requests, B final does not contain A, late A preserves B',
      'timeout: no automatic retry; previous safe row retained and marked incomplete',
      'unsupported direct-quote mode: travel_quote 404 followed by one chat request, no duplicate user message',
      'legacy backend 400 text validation is treated as unsupported mode and falls back once without duplicating the user message',
      'new form search without a resolved city is routed to the AI chat once; the city field is hidden and never required',
      'server error: one travel_quote request, error reply, no retry',
    ],
  }, null, 2));
} catch (error) {
  exitCode = 1;
  console.error(error && error.stack || error);
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
if (exitCode) process.exit(exitCode);
console.log('Round 8 browser: model/customer/multi-room/points/stream/timeout/revocation regressions passed');
