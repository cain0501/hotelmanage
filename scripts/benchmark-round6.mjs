import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(root, 'public');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SAMPLE_COUNT = Math.max(1, Number(process.env.ROUND6_BENCH_SAMPLES || 20));
const WARMUP_COUNT = 2;
const EVIDENCE_DIR = process.env.ROUND6_BENCH_DIR || resolve(root, 'tmp', 'round6-benchmark');
const OUTPUT_PATH = resolve(EVIDENCE_DIR, 'benchmark-round6-raw.json');
const USER_ID = 'f0000000-0000-4000-8000-0000000000f6';
const USER_EMAIL = 'round6-benchmark@example.test';
const FEATURES = [
  'dashboard.view', 'orders.view', 'orders.edit', 'orders.import', 'orders.delete',
  'ledger.view', 'ledger.record', 'ledger.adjust', 'other_income.manage',
  'quality.view', 'ai.use', 'settings.manage', 'travel.raw_price',
];
const TODAY = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
const shiftDay = offset => new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);

function makeOrder(index, userId = USER_ID) {
  const serviceDate = shiftDay((index % 41) - 12);
  const gmv = 800 + (index % 97) * 21.5;
  const cost = 500 + (index % 71) * 13.25;
  const received = index % 4 === 0 ? 0 : index % 4 === 1 ? Math.round(gmv * 0.5 * 100) / 100 : gmv;
  return {
    id: `bench-${String(index).padStart(5, '0')}`, user_id: userId, order_code: `BENCH-${String(index).padStart(5, '0')}`,
    type: index % 7 === 0 ? 'flight' : 'hotel', customer: `合成客户 ${index % 31}`, booker: `合成预订人 ${index % 7}`,
    order_date: shiftDay(-5), service_date: serviceDate, check_out_date: shiftDay(1), location: index % 3 === 0 ? '杭州' : '上海',
    supplier: `合成酒店 ${index % 13}`, product: index % 7 === 0 ? '示例航班' : '示例房型', rooms: 1, nights: 2, tickets: 0,
    confirmation: `CONF-${index}`, gmv, cost, received, payment_status: received === 0 ? 'unpaid' : received < gmv ? 'partial' : 'paid',
    customer_payment_status: received === 0 ? 'unpaid' : received < gmv ? 'partial' : 'paid', supplier_paid: index % 3 === 0 ? cost : 0,
    supplier_payment_status: index % 3 === 0 ? 'paid' : 'unknown', payment_platform: '', settlement_mode: 'agency_pay',
    guest_payment_to: '', commission_platform: '', commission_expected: 0, commission_received: 0, commission_status: 'none',
    direct_cost: 0, commission_received_date: null, channel: null, platform_order_no: '', guest_names: '', guest_count: 0,
    meal_plan: '含双早', upstream_name: '', payment_deadline: null, cancel_policy: 'unknown', free_cancel_until: null,
    invoice_status: index % 5 === 0 ? 'unissued' : 'issued', invoice_company: '', profit_override: null,
    status: index % 19 === 0 ? 'booked' : 'confirmed', issues: [], created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z', version: 0,
  };
}

const iso = (offsetMs = 0) => new Date(Date.UTC(2027, 0, 1) + offsetMs).toISOString();
const CONTEXT = [
  { id: 'bench-short', user_id: USER_ID, title: '短会话 · 基准', summary: '短会话', status: 'active', created_at: iso(0), updated_at: iso(400000) },
  { id: 'bench-long', user_id: USER_ID, title: '长会话 · 150 条', summary: '长会话', status: 'active', created_at: iso(0), updated_at: iso(300000) },
  { id: 'bench-draft', user_id: USER_ID, title: '草稿会话 · 待核对', summary: '订单草稿', status: 'active', created_at: iso(0), updated_at: iso(200000) },
];
const MESSAGES = [];
for (let index = 1; index <= 4; index += 1) {
  MESSAGES.push({ id: `short-msg-${index}`, conversation_id: 'bench-short', user_id: USER_ID, role: index % 2 ? 'user' : 'assistant', content: `短会话消息 ${index}`, metadata: {}, created_at: iso(index * 1000) });
}
for (let index = 1; index <= 150; index += 1) {
  MESSAGES.push({ id: `long-msg-${index}`, conversation_id: 'bench-long', user_id: USER_ID, role: index % 2 ? 'user' : 'assistant', content: `长会话消息 ${index}`, metadata: {}, created_at: iso(index * 1000) });
}
for (let index = 1; index <= 2; index += 1) {
  MESSAGES.push({ id: `draft-msg-${index}`, conversation_id: 'bench-draft', user_id: USER_ID, role: index % 2 ? 'user' : 'assistant', content: `草稿消息 ${index}`, metadata: {}, created_at: iso(index * 1000) });
}
const ASSISTANT_CONTEXTS = [
  { id: 'bench-short', conversation_id: 'bench-short', user_id: USER_ID, context: { date_field: 'orderDate' } },
  { id: 'bench-long', conversation_id: 'bench-long', user_id: USER_ID, context: { date_field: 'orderDate' } },
  { id: 'bench-draft', conversation_id: 'bench-draft', user_id: USER_ID, context: { date_field: 'orderDate' } },
];
const ORDER_DRAFTS = [{
  id: 'bench-draft-row', conversation_id: 'bench-draft', user_id: USER_ID, status: 'pending', source_material_names: [],
  normalized_payload: { intent: 'order', order: { type: 'hotel', supplier: '基准酒店', service_date: '2027-01-02' } },
  updated_at: '2027-01-01T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z',
}];

function configFor({ orderCount, delayMs = 0, delayTables = [] }) {
  return {
    userId: USER_ID, email: USER_EMAIL, features: FEATURES, delayMs, delayTables,
    profile: { user_id: USER_ID, email: USER_EMAIL, display_name: '合成基准账号', role: 'user', account_status: 'approved', approved_at: '2026-01-01T00:00:00.000Z', approved_by: null, rejected_reason: '', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' },
    orders: Array.from({ length: orderCount }, (_, index) => makeOrder(index + 1)), incomes: [], ledger: [],
    conversations: CONTEXT, messages: MESSAGES, contexts: ASSISTANT_CONTEXTS, drafts: ORDER_DRAFTS,
  };
}

// This runs inside the page before any app script. It is a deterministic,
// in-memory Supabase stand-in: no external network, credentials, or paid calls.
function installFakeBackend(config) {
  const state = {
    orders: config.orders || [], incomes: config.incomes || [], ledger: config.ledger || [],
    conversations: config.conversations || [], messages: config.messages || [], contexts: config.contexts || [],
    drafts: config.drafts || [], profile: config.profile, features: config.features || [],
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
    if (['assistant_knowledge', 'assistant_memories', 'ai_settings', 'quality_issue_actions', 'hotel_profiles', 'assistant_runs', 'assistant_tool_calls'].includes(table)) return [];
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
  const session = { access_token: 'benchmark-token', refresh_token: 'benchmark-refresh', expires_at: 9999999999, user: { id: config.userId, email: config.email, aud: 'authenticated', role: 'authenticated' } };
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => ({ error: null }) },
    from: table => query(table),
    functions: { invoke: async () => ({ data: { hotels: [] }, error: null }) },
    channel: () => { const channel = { on() { return channel; }, subscribe() { return channel; } }; return channel; },
    removeChannel: async () => ({ error: null }),
  }) };
}

const median = values => { if (!values.length) return null; const sorted = values.slice().sort((a, b) => a - b); const middle = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };
const percentile = (values, p) => { const sorted = values.filter(Number.isFinite).sort((a, b) => a - b); if (!sorted.length) return null; const rank = Math.ceil(p * sorted.length) - 1; return sorted[Math.max(0, Math.min(sorted.length - 1, rank))]; };
const round = value => value === null || value === undefined ? null : Math.round(value * 10) / 10;
const summarize = (samples, keys) => Object.fromEntries(keys.map(key => {
  const values = samples.map(sample => sample[key]).filter(Number.isFinite);
  if (!values.length) return [key, { medianMs: null, p95Ms: null, minMs: null, maxMs: null, sampleCount: 0 }];
  return [key, { medianMs: round(median(values)), p95Ms: round(percentile(values, 0.95)), minMs: round(Math.min(...values)), maxMs: round(Math.max(...values)), sampleCount: values.length }];
}));

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const file = resolve(publicDir, relative);
    if (!file.startsWith(publicDir)) { response.writeHead(403); response.end(); return; }
    const body = await readFile(file);
    response.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream' }); response.end(body);
  } catch { response.writeHead(404); response.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

async function openBenchmarkPage(browser, config, viewport) {
  const context = await browser.newContext({ viewport });
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (url.includes('/vendor/supabase/supabase-js.min.js')) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    if (url.startsWith(baseUrl)) return route.continue();
    return route.abort();
  });
  await context.addInitScript(installFakeBackend, config);
  const page = await context.newPage();
  if (process.env.ROUND6_BENCH_DEBUG === '1') {
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) console.error(`[page:${message.type()}] ${message.text()}`); });
    page.on('pageerror', error => console.error(`[pageerror] ${error.message}`));
  }
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => performance.getEntriesByName('r6:full-ready').length > 0, null, { timeout: 30000 });
  await page.waitForTimeout(50);
  return { context, page };
}

async function readMarks(page) {
  return page.evaluate(() => {
    const marks = {};
    for (const entry of performance.getEntriesByType('mark')) if (entry.name.startsWith('r6:')) marks[entry.name] = entry.startTime;
    return { marks, counts: { ...(window.__bench?.counts || {}) }, now: performance.now() };
  });
}

const browser = await chromium.launch({ executablePath: edgePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const startedAt = Date.now();
const result = {
  generatedAt: new Date().toISOString(),
  method: 'Fixed Edge, fake local Supabase client in the page, no external network, fake Beijing calendar date, each sample starts before a real click and ends after double requestAnimationFrame and a visible target assertion; cold first-entry samples use a fresh page navigation.',
  sampleCount: SAMPLE_COUNT, warmupCount: WARMUP_COUNT, viewports: { desktop: { width: 1366, height: 900 }, mobile: { width: 390, height: 844 } },
  thresholds: { selectedDrawP95Ms: 50, cacheHitMessageP95Ms: 100 },
  firstEntry: {}, conversations: {},
};
try {
  const firstEntryConfigs = [
    { name: 'desktop-empty', viewport: { width: 1366, height: 900 }, orderCount: 0 },
    { name: 'desktop-small', viewport: { width: 1366, height: 900 }, orderCount: 20 },
    { name: 'desktop-1201', viewport: { width: 1366, height: 900 }, orderCount: 1201 },
    { name: 'desktop-1201-slow', viewport: { width: 1366, height: 900 }, orderCount: 1201, delayMs: 80, delayTables: ['orders', 'other_income', 'ledger_transactions'] },
    { name: 'mobile-empty', viewport: { width: 390, height: 844 }, orderCount: 0 },
    { name: 'mobile-small', viewport: { width: 390, height: 844 }, orderCount: 20 },
    { name: 'mobile-1201', viewport: { width: 390, height: 844 }, orderCount: 1201 },
    { name: 'mobile-1201-slow', viewport: { width: 390, height: 844 }, orderCount: 1201, delayMs: 80, delayTables: ['orders', 'other_income', 'ledger_transactions'] },
  ];
  for (const config of firstEntryConfigs) {
    const { context, page } = await openBenchmarkPage(browser, configFor(config), config.viewport);
    try {
      const samples = [];
      for (let index = 0; index < SAMPLE_COUNT; index += 1) {
        if (index > 0) {
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.waitForFunction(() => performance.getEntriesByName('r6:full-ready').length > 0, null, { timeout: 30000 });
          await page.waitForTimeout(50);
        }
        const reading = await readMarks(page);
        const marks = reading.marks;
        samples.push({
          identityStartMs: marks['r6:identity-start'] ?? null,
          identityReadyMs: marks['r6:identity-ready'] ?? null,
          firstDataMs: marks['r6:first-data'] ?? null,
          summaryReadyMs: marks['r6:summary-ready'] ?? null,
          fullReadyMs: marks['r6:full-ready'] ?? null,
          identityDurationMs: marks['r6:identity-ready'] !== undefined && marks['r6:identity-start'] !== undefined ? marks['r6:identity-ready'] - marks['r6:identity-start'] : null,
          counts: reading.counts,
        });
      }
      const summary = summarize(samples, ['identityStartMs', 'identityReadyMs', 'identityDurationMs', 'firstDataMs', 'summaryReadyMs', 'fullReadyMs']);
      const counts = samples[0]?.counts || {};
      result.firstEntry[config.name] = {
        config, cold: samples[0], samples, summary,
        medianSummary: summary.summaryReadyMs, p95Summary: summary.summaryReadyMs?.p95Ms,
        requestCountsFirstSample: counts, requestTotalFirstSample: Object.values(counts).reduce((sum, value) => sum + value, 0),
      };
      console.log(`[first-entry] ${config.name}: n=${SAMPLE_COUNT} identity=${summary.identityReadyMs.medianMs}/${summary.identityReadyMs.p95Ms}ms firstData=${summary.firstDataMs.medianMs}/${summary.firstDataMs.p95Ms}ms summary=${summary.summaryReadyMs.medianMs}/${summary.summaryReadyMs.p95Ms}ms full=${summary.fullReadyMs.medianMs}/${summary.fullReadyMs.p95Ms}ms requests=${Object.values(counts).reduce((sum, value) => sum + value, 0)}`);
    } finally { await context.close(); }
  }

  const conversationConfigs = [
    { name: 'desktop-short-cache', viewport: { width: 1366, height: 900 }, target: 'bench-short', other: 'bench-long', marker: '短会话消息 4', title: '短会话 · 基准', mode: 'cache' },
    { name: 'desktop-long-cache', viewport: { width: 1366, height: 900 }, target: 'bench-long', other: 'bench-short', marker: '长会话消息 150', title: '长会话 · 150 条', mode: 'cache' },
    { name: 'desktop-cache-slow', viewport: { width: 1366, height: 900 }, target: 'bench-long', other: 'bench-short', marker: '长会话消息 150', title: '长会话 · 150 条', mode: 'cache' },
    { name: 'desktop-uncached-slow', viewport: { width: 1366, height: 900 }, target: 'bench-draft', other: 'bench-short', marker: '草稿消息 2', title: '草稿会话 · 待核对', mode: 'uncached' },
    { name: 'mobile-short-cache', viewport: { width: 390, height: 844 }, target: 'bench-short', other: 'bench-long', marker: '短会话消息 4', title: '短会话 · 基准', mode: 'cache' },
    { name: 'mobile-long-cache', viewport: { width: 390, height: 844 }, target: 'bench-long', other: 'bench-short', marker: '长会话消息 150', title: '长会话 · 150 条', mode: 'cache' },
    { name: 'mobile-cache-slow', viewport: { width: 390, height: 844 }, target: 'bench-long', other: 'bench-short', marker: '长会话消息 150', title: '长会话 · 150 条', mode: 'cache' },
    { name: 'mobile-uncached-slow', viewport: { width: 390, height: 844 }, target: 'bench-draft', other: 'bench-short', marker: '草稿消息 2', title: '草稿会话 · 待核对', mode: 'uncached' },
  ];
  for (const config of conversationConfigs) {
    const delayMs = config.mode === 'cache' && config.name.endsWith('cache-slow') ? 150 : config.mode === 'uncached' ? 150 : 0;
    const { context, page } = await openBenchmarkPage(browser, configFor({ orderCount: 20, delayMs, delayTables: ['assistant_messages'] }), config.viewport);
    try {
      await page.evaluate(() => showView('ai'));
      try {
        await page.waitForFunction(() => document.getElementById('assistantConversation')?.innerText.includes('短会话消息 4'), null, { timeout: 15000 });
      } catch (error) {
        if (process.env.ROUND6_BENCH_DEBUG === '1') {
          console.error('conversation debug', JSON.stringify(await page.evaluate(() => ({
            counts: window.__bench?.counts, conversationId: assistantConversationId,
            conversations: assistantConversations, messages: assistantMessages.length,
            workspace: assistantWorkspaceAvailable, text: document.getElementById('assistantConversation')?.innerText.slice(0, 500),
          }))));
        }
        throw error;
      }
      const prepare = async () => page.evaluate(async ({ other }) => { if (assistantConversationId !== other) await switchAssistantConversation(other); }, { other: config.other });
      await page.evaluate(async ({ target, other, mode }) => {
        // Warm both conversations for cache groups; keep the target uncached for cold groups.
        if (assistantConversationId !== 'bench-long') await switchAssistantConversation('bench-long');
        await switchAssistantConversation('bench-short');
        if (mode === 'uncached') assistantConversationCache.delete(assistantCacheKey(currentUser.id, target));
        if (assistantConversationId !== other) await switchAssistantConversation(other);
      }, config);
      const requestProbe = await page.evaluate(async ({ target, other, mode }) => {
        if (assistantConversationId !== other) await switchAssistantConversation(other);
        const before = { ...window.__bench.counts };
        if (mode === 'uncached') assistantConversationCache.delete(assistantCacheKey(currentUser.id, target));
        await switchAssistantConversation(target);
        const after = { ...window.__bench.counts };
        return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].map(key => [key, (after[key] || 0) - (before[key] || 0)]));
      }, config);
      const samples = [];
      for (let warmup = 0; warmup < WARMUP_COUNT; warmup += 1) {
        await prepare();
        await page.evaluate(async ({ target, other, marker, mode }) => {
          if (assistantConversationId !== other) await switchAssistantConversation(other);
          if (mode === 'uncached') assistantConversationCache.delete(assistantCacheKey(currentUser.id, target));
          const button = document.querySelector(`[data-open-assistant-conversation="${target}"]`); button.click();
          for (let i = 0; i < 200; i += 1) { if (document.getElementById('assistantConversation')?.innerText.includes(marker)) break; await new Promise(resolve => requestAnimationFrame(resolve)); }
        }, config);
      }
      for (let index = 0; index < SAMPLE_COUNT; index += 1) {
        await prepare();
        const sample = await page.evaluate(async ({ target, other, marker, title, mode }) => {
          if (assistantConversationId !== other) await switchAssistantConversation(other);
          if (mode === 'uncached') assistantConversationCache.delete(assistantCacheKey(currentUser.id, target));
          const button = document.querySelector(`[data-open-assistant-conversation="${target}"]`);
          if (!button) throw new Error(`conversation button missing: ${target}`);
          const start = performance.now();
          button.click();
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const selectedMs = performance.now() - start;
          const selectedOk = assistantConversationId === target && document.getElementById('viewTitle')?.textContent === title;
          const hasMarker = () => document.getElementById('assistantConversation')?.innerText.includes(marker);
          let messageMs = hasMarker() ? performance.now() - start : null;
          for (let i = 0; i < 600 && messageMs === null; i += 1) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            if (hasMarker()) messageMs = performance.now() - start;
          }
          let draftMs = null;
          const draftUsable = () => target !== 'bench-draft' || Boolean(aiDraft && aiDraft.id === 'bench-draft-row' && !document.getElementById('aiDraftPanel')?.hidden);
          if (target === 'bench-draft') {
            if (draftUsable()) draftMs = performance.now() - start;
            for (let i = 0; i < 600 && draftMs === null; i += 1) { await new Promise(resolve => requestAnimationFrame(resolve)); if (draftUsable()) draftMs = performance.now() - start; }
          }
          return { selectedMs, selectedOk, messageMs, draftMs, counts: { ...window.__bench.counts } };
        }, config);
        if (!sample.selectedOk) throw new Error(`${config.name}: selection/title mismatch`);
        if (sample.messageMs === null) throw new Error(`${config.name}: correct message marker not visible`);
        if (config.target === 'bench-draft' && sample.draftMs === null) throw new Error(`${config.name}: draft not usable`);
        samples.push(sample);
      }
      const summary = summarize(samples, ['selectedMs', 'messageMs', 'draftMs']);
      const group = { config, mode: config.mode, delayMs, requestProbe, samples, summary };
      result.conversations[config.name] = group;
      console.log(`[conversation] ${config.name}: n=${SAMPLE_COUNT} selected=${summary.selectedMs.medianMs}/${summary.selectedMs.p95Ms}ms message=${summary.messageMs.medianMs}/${summary.messageMs.p95Ms}ms${summary.draftMs ? ` draft=${summary.draftMs.medianMs}/${summary.draftMs.p95Ms}ms` : ''} requests=${JSON.stringify(requestProbe)}`);
      if (config.mode === 'cache') {
        if (delayMs === 0 || config.name.endsWith('cache-slow')) {
          if (summary.selectedMs.p95Ms > 50) throw new Error(`${config.name}: selected-state p95 ${summary.selectedMs.p95Ms}ms exceeds 50ms`);
          if (summary.messageMs.p95Ms > 100) throw new Error(`${config.name}: cache-hit message p95 ${summary.messageMs.p95Ms}ms exceeds 100ms`);
        }
      }
    } finally { await context.close(); }
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
result.durationMs = Date.now() - startedAt;
await mkdir(EVIDENCE_DIR, { recursive: true });
await writeFile(OUTPUT_PATH, JSON.stringify(result, null, 2));
console.log(`\nRaw results written to ${OUTPUT_PATH}`);
