/**
 * Round 9 rework 03 UI regression and before/after screenshot capture.
 *
 * The real public/index.html, app.js and stylesheets are loaded from the local
 * server. Only Supabase auth/data, the AI chat endpoint and the clock are
 * in-memory test doubles. All hotel/search data below is synthetic; the one
 * local hotel image is a repository fixture, not a supplier call. No real
 * customer data, supplier, OAuth or model quota is used.
 *
 * Usage:
 *   node scripts/check-round9-rework03-browser.mjs --mode=before
 *   node scripts/check-round9-rework03-browser.mjs --mode=after
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(root, 'public');
const mode = process.argv.includes('--mode=before') ? 'before' : 'after';
const after = mode === 'after';
const outputDir = resolve(root, 'output/round9-rework03-ui', mode);
const edgePath = process.env.ROUND8_EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const FIXED_NOW = '2027-01-01T10:20:00.000Z';
const USER_ID = 'f9000000-0000-4000-8000-000000000001';
const USER_EMAIL = 'round9-rework03-ui@example.test';
const BASE_MSG_TIME = Date.parse(FIXED_NOW);
const iso = offsetSeconds => new Date(BASE_MSG_TIME + offsetSeconds * 1000).toISOString();
const INTERNAL_FEATURES = ['dashboard.view', 'orders.view', 'orders.edit', 'ai.use', 'travel.raw_price'];
const AI_SETTINGS = { user_id: USER_ID, provider: 'openai-compatible', base_url: 'https://api.example.test/v1', model: 'test-model', temperature: 0.1, enabled: true };
const HOTEL_IMAGE_URL = 'https://image-cdn.rollinggo.cn/test/hotel-1000541.jpg';
const BROKEN_IMAGE_URL = 'https://image-cdn.rollinggo.cn/test/does-not-exist.jpg';
const LONG_HOTEL = 'Rosewood Guangzhou 广州瑰丽酒店 · Grand Deluxe Two-Bedroom Residence with City View and Private Terrace';

await mkdir(outputDir, { recursive: true });
const hotelImageBytes = await readFile(resolve(publicDir, 'assets/dusk/hotels/hotel-1000541.jpg'));

function installFakeClock(fixedIso) {
  const fixed = Date.parse(fixedIso);
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(fixed); else super(...args); }
    static now() { return fixed; }
  }
  window.Date = FixedDate;
}

// Deterministic in-page Supabase stand-in copied from the established Round 8
// browser harness; it returns only the tables needed by the workbench.
function installFakeBackend(config) {
  const state = {
    orders: [], incomes: [], ledger: [],
    conversations: config.conversations || [], messages: config.messages || [], contexts: [],
    drafts: [], profile: config.profile, features: config.features || [],
    aiSettings: config.aiSettings || null,
    counts: {},
  };
  window.__bench = state;
  const rowsFor = table => {
    if (table === 'orders') return state.orders;
    if (table === 'other_income') return state.incomes;
    if (table === 'ledger_transactions') return state.ledger;
    if (table === 'profiles') return state.profile ? [state.profile] : [];
    if (table === 'user_feature_permissions') return state.features.map(feature_key => ({ user_id: config.userId, feature_key, enabled: true }));
    if (table === 'assistant_conversations') return state.conversations;
    if (table === 'assistant_messages') return state.messages;
    if (table === 'assistant_context') return state.contexts;
    if (table === 'order_intake_drafts') return state.drafts;
    if (table === 'ai_settings') return state.aiSettings ? [state.aiSettings] : [];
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
        if (table === 'assistant_messages') state.messages = state.messages.filter(row => !remove.has(row));
        if (table === 'assistant_context') state.contexts = state.contexts.filter(row => !remove.has(row));
        if (table === 'order_intake_drafts') state.drafts = state.drafts.filter(row => !remove.has(row));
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
  const session = { access_token: 'round9-rework03-test-token', refresh_token: 'round9-rework03-test-refresh', expires_at: 9999999999, user: { id: config.userId, email: config.email, aud: 'authenticated', role: 'authenticated' } };
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => ({ error: null }) },
    from: table => query(table),
    functions: { invoke: async () => ({ data: { hotels: [] }, error: null }) },
    channel: () => { const channel = { on() { return channel; }, subscribe() { return channel; } }; return channel; },
    removeChannel: async () => ({ error: null }),
  }) };
}

function installChatTestNetwork() {
  const state = window.__r9Net = { chatCalls: [] };
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function (input, init = {}) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!url.includes('/functions/v1/ai-accounting')) return originalFetch(input, init);
    let body = {};
    try { body = JSON.parse(String(init?.body || '{}')); } catch {}
    if (body.mode === 'chat') {
      state.chatCalls.push(body);
      if (state.holdReply) {
        await new Promise((resolve, reject) => {
          state.release = resolve;
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        });
      }
      return new Response(JSON.stringify({ data: { answer: '已收到，本页只使用脱敏夹具。' }, tool_calls: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: 'Unsupported mode' }), { status: 400, headers: { 'content-type': 'application/json' } });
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

function conversation(id, title, offset, summary = '酒店查价与推荐') {
  return { id, user_id: USER_ID, title, summary, status: 'active', created_at: iso(0), updated_at: iso(offset) };
}
function message(id, conversationId, role, content, metadata, offset) {
  return { id, conversation_id: conversationId, user_id: USER_ID, role, content, metadata: metadata || {}, created_at: iso(offset) };
}
function appConfig({ messages = [], conversations, features = INTERNAL_FEATURES, aiSettings = AI_SETTINGS }) {
  return {
    userId: USER_ID, email: USER_EMAIL, features, orders: [], incomes: [], ledger: [],
    conversations, messages, aiSettings,
    profile: {
      user_id: USER_ID, email: USER_EMAIL, display_name: '合成测试账号',
      role: 'user', account_status: 'approved',
      approved_at: '2026-01-01T00:00:00.000Z', approved_by: null, rejected_reason: '',
      created_at: '2026-01-01T00:00:00.000Z', updated_at: FIXED_NOW,
    },
  };
}

const browser = await chromium.launch({ executablePath: edgePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const results = [];

async function openApp(options) {
  const { viewport, messages = [], conversations, hasTouch = false } = options;
  const context = await browser.newContext({
    viewport, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    hasTouch, isMobile: hasTouch, deviceScaleFactor: 1,
  });
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (url.includes('/vendor/supabase/supabase-js.min.js')) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    if (url.startsWith(baseUrl)) return route.continue();
    if (url === HOTEL_IMAGE_URL) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: hotelImageBytes });
    if (url === BROKEN_IMAGE_URL) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing synthetic image' });
    return route.abort();
  });
  await context.addInitScript(installFakeClock, FIXED_NOW);
  await context.addInitScript(installFakeBackend, appConfig({ messages, conversations, features: INTERNAL_FEATURES, aiSettings: AI_SETTINGS }));
  await context.addInitScript(installChatTestNetwork);
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => performance.getEntriesByName('r6:full-ready').length > 0, null, { timeout: 30000 });
  await page.evaluate(() => { if (typeof activeView !== 'undefined' && activeView !== 'ai') showView('ai'); });
  await page.waitForFunction(() => document.getElementById('aiView')?.classList.contains('active'));
  await page.waitForTimeout(180);
  return { context, page, pageErrors };
}

function syntheticHotel(index, options = {}) {
  const noImage = options.noImage === true;
  const noPrice = options.noPrice === true;
  const noLink = options.noLink === true;
  const longName = options.longName === true;
  const brokenImage = options.brokenImage === true;
  const name = longName
    ? LONG_HOTEL
    : `合成酒店 ${index} · Rosewood Guangzhou 广州瑰丽酒店`;
  return {
    hotel_id: `synthetic-hotel-${index}`,
    name,
    city: '广州',
    address: '广州市天河区珠江新城 · 合成测试地址',
    star_rating: 5,
    tags: ['奢华', '亲子', 'SPA', '室内泳池'],
    reference_price: noPrice ? { hasPrice: false } : { hasPrice: true, amount: 1800 + index * 120, currency: 'CNY' },
    booking_url: noLink ? undefined : `https://rollinggo.cn/pages/hotel/detail/index?hotelId=${900000 + index}`,
    image_url: noImage ? undefined : brokenImage ? BROKEN_IMAGE_URL : HOTEL_IMAGE_URL,
  };
}

function searchMetadata(hotels, options = {}) {
  const results = [{
    kind: 'hotel_reference_search',
    channel_id: 'rollinggo',
    channel_label: '奢隐',
    live: true,
    retrieved_at: '2027-01-01T10:18:00.000Z',
    query: { destination: '广州', check_in: '2027-03-15', check_out: '2027-03-17', guests: 2, rooms: 1 },
    hotels,
    booking_disabled: false,
  }];
  if (options.target) {
    results.push({
      kind: 'hotel_rate_plans',
      hotel_id: options.target.hotel_id,
      hotel_name: options.target.name,
      channel_label: '奢隐',
      live: true,
      retrieved_at: '2027-01-01T10:18:00.000Z',
      check_in: '2027-03-15',
      check_out: '2027-03-17',
      query: { check_in: '2027-03-15', check_out: '2027-03-17', guests: 2, rooms: 1 },
      rates: [],
    });
  }
  return { travel_results: results };
}

async function shot(page, name) {
  await page.waitForTimeout(150);
  const path = resolve(outputDir, `${name}.png`);
  await page.screenshot({ path });
  return name;
}

async function bringBoardIntoView(page) {
  const board = page.locator('.assistant-travel .travel-board-search').first();
  await board.waitFor({ state: 'visible', timeout: 10000 });
  await page.evaluate(() => {
    const target = document.querySelector('.assistant-travel .travel-board-search');
    target?.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  await page.waitForTimeout(180);
}

async function assertNoRootOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  assert.ok(metrics.scrollWidth <= metrics.innerWidth + 1, `${label}: no root horizontal overflow ${JSON.stringify(metrics)}`);
}

function overlaps(a, b) {
  return a && b && !(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5);
}

async function hotelScenario({ name, viewport, hotels, target, hasTouch = false, setup }) {
  const convId = `conv-${name}`;
  const conversations = [conversation(convId, `酒店推荐 · ${name}`, 120)];
  const messages = [
    message(`${name}-user`, convId, 'user', '帮我看看这些酒店的参考价，重点看亲子权益。', {}, 60),
    message(`${name}-assistant`, convId, 'assistant', '这里有三家可以优先比较。', searchMetadata(hotels, { target }), 90),
  ];
  const app = await openApp({ viewport, conversations, messages, hasTouch });
  const { page } = app;
  try {
    await bringBoardIntoView(page);
    const facts = await page.evaluate(() => {
      const scroll = document.querySelector('.assistant-travel .travel-board-search .travel-scroll');
      const cards = [...document.querySelectorAll('.assistant-travel .travel-board-search .travel-card')];
      const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        scroll: rect(scroll),
        cards: cards.map(card => ({
          rect: rect(card),
          media: card.querySelector('.travel-media') ? { display: getComputedStyle(card.querySelector('.travel-media')).display, ...rect(card.querySelector('.travel-media')) } : null,
          title: { text: card.querySelector('h4')?.textContent || '', ...rect(card.querySelector('h4')), lineClamp: getComputedStyle(card.querySelector('h4') || card).webkitLineClamp },
          price: card.querySelector('.travel-price-row') ? rect(card.querySelector('.travel-price-row')) : null,
          action: card.querySelector('.travel-book-btn') ? rect(card.querySelector('.travel-book-btn')) : null,
          brokenImage: Boolean(card.querySelector('.travel-media img')) && card.querySelector('.travel-media img').naturalWidth === 0,
          fallbackVisible: Boolean(card.querySelector('.travel-media-fallback')) && getComputedStyle(card.querySelector('.travel-media-fallback')).display !== 'none',
        })),
        root: { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth },
      };
    });
    if (setup) await setup(page, facts);
    if (after) {
      await assertNoRootOverflow(page, name);
      assert.ok(facts.cards.length > 0, `${name}: hotel cards are rendered`);
      const renderedCount = facts.cards.length;
      if (target) assert.equal(renderedCount, 1, `${name}: filtering down to one visible hotel keeps one card`);
      if (renderedCount === 1) {
        assert.ok(facts.cards[0].rect.width >= facts.scroll.width - 12, `${name}: a single card fills the available content width (${facts.cards[0].rect.width}/${facts.scroll.width})`);
        if (viewport.width >= 768) assert.ok(facts.cards[0].rect.height < 520, `${name}: a single card remains a compact horizontal card`);
      }
      if (renderedCount === 2) {
        assert.ok(Math.abs(facts.cards[0].rect.width - facts.cards[1].rect.width) <= 2, `${name}: two cards are equal width`);
        if (viewport.width >= 600) {
          assert.ok(Math.abs(facts.cards[0].rect.top - facts.cards[1].rect.top) <= 2, `${name}: two cards sit side by side`);
        } else {
          assert.ok(facts.cards[1].rect.top > facts.cards[0].rect.bottom, `${name}: narrow two-card lists stack without squeezing`);
        }
      }
      if (renderedCount >= 3 && viewport.width >= 1366) {
        assert.ok(Math.abs(facts.cards[0].rect.top - facts.cards[1].rect.top) <= 2, `${name}: wide screens use multiple columns for three or more cards`);
      }
      if (name.includes('no-image')) {
        assert.equal(facts.cards.every(card => card.media === null), true, `${name}: no-image cards do not reserve an empty media block`);
      } else {
        assert.equal(facts.cards.every(card => Boolean(card.action)), true, `${name}: every actionable hotel keeps its booking action`);
      }
      if (name.includes('broken-image')) {
        assert.equal(facts.cards.every(card => card.fallbackVisible), true, `${name}: a failed cover falls back without blocking the card or its action`);
      }
      for (const [index, card] of facts.cards.entries()) {
        assert.ok(card.rect.left >= -1 && card.rect.right <= facts.viewport.width + 1, `${name}: card ${index + 1} stays inside the viewport`);
        assert.ok(card.title.bottom <= (card.price?.top ?? card.rect.bottom) + 1, `${name}: card ${index + 1} title does not overlap the price area`);
        assert.equal(card.title.lineClamp === 'unset' || card.title.lineClamp === 'none' || card.title.lineClamp === '', true, `${name}: hotel name is not truncated with a hover-only clamp`);
        if (card.price && card.action) assert.equal(overlaps(card.price, card.action), false, `${name}: card ${index + 1} price and action do not overlap`);
        if (card.media && renderedCount === 1 && viewport.width >= 768) {
          assert.ok(card.media.right - card.media.left <= card.rect.width * 0.42, `${name}: image does not become a giant cover (${card.media.right - card.media.left}/${card.rect.width})`);
        }
      }
    }
    const file = await shot(page, name);
    results.push({ name, mode, file, facts });
  } finally {
    await app.context.close();
  }
}

async function conversationFixture({ name, viewport, hasTouch = false, totalConversations = 1, longTitle = false, process = false }) {
  const mainId = `conv-main-${name}`;
  const title = longTitle
    ? '广州瑰丽酒店与上海外滩酒店 2027 年 3 月亲子出行比价、权益核对与后续预订沟通记录（超长标题）'
    : 'AI 会话与酒店推荐';
  const conversations = [conversation(mainId, title, 500)];
  for (let index = 1; index < totalConversations; index += 1) {
    const labels = ['周末亲子酒店比价', '上海外滩酒店候选', 'FlyBest 权益价格核对', '机票与酒店混合需求', '只查公开现金价', '上个月出差住宿'];
    conversations.push(conversation(`conv-other-${index}`, `${labels[index % labels.length]} ${index}`, 400 - index * 20, '历史会话摘要'));
  }
  const messages = [
    message(`${name}-user`, mainId, 'user', '帮我看一下广州这几家酒店的推荐。', {}, 80),
  ];
  if (process) {
    messages.push(message(`${name}-assistant`, mainId, 'assistant', '综合退改、早餐和预算，更建议优先看带双早且可免费取消的方案；最后一家本店权益价仍待确认。', {
      process: {
        status: 'done',
        elapsed_ms: 48230,
        steps: [
          { label: '理解问题', status: 'done' },
          { label: '查询公开住宿价与亲子权益渠道', status: 'done' },
          { label: '核对酒店身份和退改条件', status: 'done' },
          { label: '整理结果', status: 'done' },
        ],
      },
    }, 120));
  } else {
    messages.push(message(`${name}-assistant`, mainId, 'assistant', '已整理好，可以继续看历史会话。', {
      process: {
        status: 'done',
        elapsed_ms: 23400,
        steps: [
          { label: '理解问题', status: 'done' },
          { label: '读取会话摘要', status: 'done' },
          { label: '整理结果', status: 'done' },
        ],
      },
    }, 120));
  }
  // The destination conversation permits a real switch test with loadable data.
  if (totalConversations > 1) {
    messages.push(message(`other-user-${name}`, 'conv-other-1', 'user', '查一下上海外滩的酒店', {}, 30));
    messages.push(message(`other-assistant-${name}`, 'conv-other-1', 'assistant', '已切换到第二个会话，可以继续补充要求。', {}, 40));
  }
  return { conversations, messages, mainId, title };
}

async function conversationScenario({ name, viewport, hasTouch = false, totalConversations = 1, longTitle = false, process = false, openHistory = false, verify = null }) {
  const { conversations, messages, title } = await conversationFixture({ name, viewport, hasTouch, totalConversations, longTitle, process });
  const app = await openApp({ viewport, conversations, messages, hasTouch });
  const { page } = app;
  try {
    await page.evaluate(() => document.querySelector('.assistant-message.assistant')?.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await page.waitForTimeout(120);
    if (openHistory) {
      if (hasTouch) await page.locator('#toggleAssistantHistory').tap();
      else await page.locator('#toggleAssistantHistory').click();
      await page.waitForTimeout(220);
    }
    if (after) {
      await assertNoRootOverflow(page, name);
      if (longTitle) {
        const titleMetrics = await page.evaluate(() => {
          const title = document.querySelector('.assistant-process-summary');
          const status = title?.querySelector('.assistant-process-status');
          const actions = title?.querySelector('.assistant-process-actions');
          const chevron = title?.querySelector('.assistant-process-chevron');
          const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
          const viewTitle = document.getElementById('viewTitle');
          return {
            process: title ? rect(title) : null,
            status: status ? rect(status) : null,
            actions: actions ? rect(actions) : null,
            chevron: chevron ? rect(chevron) : null,
            titleOverflow: viewTitle ? viewTitle.scrollWidth > viewTitle.clientWidth + 1 : false,
          };
        });
        if (titleMetrics.status && titleMetrics.chevron) {
          assert.ok(Math.abs(titleMetrics.status.top - titleMetrics.chevron.top) <= 4, `${name}: process status and more control stay on the same row`);
          assert.equal(overlaps(titleMetrics.status, titleMetrics.chevron), false, `${name}: process status and more control do not overlap`);
          if (titleMetrics.actions) assert.equal(overlaps(titleMetrics.actions, titleMetrics.chevron), false, `${name}: process summary does not cover the more control`);
        }
      }
      if (openHistory) {
        const history = page.locator('#assistantHistoryDrawer');
        await history.waitFor({ state: 'visible' });
        const box = await history.boundingBox();
        assert.ok(box && box.x >= -1 && box.x + box.width <= viewport.width + 1, `${name}: history drawer stays within the viewport`);
        assert.ok(box.height >= 280, `${name}: history drawer shows a usable list`);
        const chatBefore = await page.locator('#aiParseButton').boundingBox();
        assert.ok(chatBefore && chatBefore.y + chatBefore.height <= viewport.height + 1, `${name}: send stays inside the viewport while history is open`);
      }
    }
    const file = await shot(page, name);
    results.push({ name, mode, file });
    if (verify) await verify(page, { title, viewport });
  } finally {
    await app.context.close();
  }
}

// Desktop / tablet hotel recommendation scenarios.
// Hold the answer so the processing state cannot disappear before measurement.
async function composerScenario(viewport) {
  const { page, context, pageErrors } = await openApp({
    viewport, conversations: [conversation('conv-compose', '输入框', 10)],
  });
  try {
    const height = async () => (await page.locator('#aiEntryBody').boundingBox()).height;
    const initial = await height();
    await page.evaluate(() => { window.__r9Net.holdReply = true; });
    await page.fill('#aiAccountingText', '酒店：纽约测试酒店\n日期：1 月 11 日至 14 日\n入住人数：2 人');
    await page.click('#aiParseButton');
    await page.waitForSelector('#aiStopButton:visible');
    const pending = await height();
    const sendWhileBusy = await page.isVisible('#aiParseButton');
    await page.click('#aiStopButton');
    await page.waitForSelector('#aiRetryButton:visible');
    const stopped = await height();
    assert.ok(await page.isVisible('#aiParseButton'));
    await page.click('#aiRetryButton');
    await page.waitForFunction(() => window.__r9Net.chatCalls.length === 2);
    const retrying = await height();
    await page.evaluate(() => window.__r9Net.release());
    await page.waitForSelector('#aiParseButton:enabled');
    const done = await height();
    console.log(viewport.width, { initial, pending, stopped, retrying, done });
    assert.deepEqual([pending, stopped, retrying, done], Array(4).fill(initial));
    assert.equal(sendWhileBusy, false);
    assert.equal(await page.isVisible('#aiRetryButton'), false);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
}

if (after) {
  await composerScenario({width:1440,height:900});
  await composerScenario({width:360,height:640});
}

await hotelScenario({ name: 'desktop-1366-single', viewport: { width: 1366, height: 825 }, hotels: [syntheticHotel(1)] });
await hotelScenario({ name: 'desktop-1440-two', viewport: { width: 1440, height: 1000 }, hotels: [syntheticHotel(1), syntheticHotel(2)] });
await hotelScenario({ name: 'desktop-1440-many', viewport: { width: 1440, height: 1000 }, hotels: [syntheticHotel(1), syntheticHotel(2), syntheticHotel(3), syntheticHotel(4), syntheticHotel(5, { brokenImage: true })] });
await hotelScenario({ name: 'desktop-1366-filtered-single', viewport: { width: 1366, height: 825 }, hotels: [syntheticHotel(1), syntheticHotel(2), syntheticHotel(3)], target: syntheticHotel(2) });
await hotelScenario({ name: 'desktop-1366-no-image', viewport: { width: 1366, height: 825 }, hotels: [syntheticHotel(1, { noImage: true, noPrice: true, noLink: true, longName: true })] });
await hotelScenario({ name: 'desktop-1366-broken-image', viewport: { width: 1366, height: 825 }, hotels: [syntheticHotel(1, { brokenImage: true })] });
await hotelScenario({ name: 'tablet-768-two', viewport: { width: 768, height: 1024 }, hotels: [syntheticHotel(1), syntheticHotel(2)] });

// Phone hotel scenarios.
await hotelScenario({ name: 'mobile-390-single', viewport: { width: 390, height: 825 }, hotels: [syntheticHotel(1)], hasTouch: true });
await hotelScenario({ name: 'mobile-390-two', viewport: { width: 390, height: 825 }, hotels: [syntheticHotel(1), syntheticHotel(2)], hasTouch: true });
await hotelScenario({ name: 'mobile-360-many', viewport: { width: 360, height: 740 }, hotels: [syntheticHotel(1), syntheticHotel(2), syntheticHotel(3), syntheticHotel(4), syntheticHotel(5)], hasTouch: true });

// Conversation title, process row, drawer open/close and a long list switch.
await conversationScenario({ name: 'mobile-390-long-title', viewport: { width: 390, height: 825 }, hasTouch: true, totalConversations: 14, longTitle: true, process: true });
const drawerClosed = await conversationScenario({
  name: 'mobile-390-history-closed',
  viewport: { width: 390, height: 825 },
  hasTouch: true,
  totalConversations: 22,
  longTitle: true,
  process: true,
});
await conversationScenario({
  name: 'mobile-390-history-open',
  viewport: { width: 390, height: 825 },
  hasTouch: true,
  totalConversations: 22,
  longTitle: true,
  process: true,
  openHistory: true,
  verify: async (page, { viewport }) => {
    if (!after) return;
    const before = await page.evaluate(() => {
      const input = document.getElementById('aiAccountingText');
      const send = document.getElementById('aiParseButton');
      return input && send ? { inputTop: input.getBoundingClientRect().top, sendBottom: send.getBoundingClientRect().bottom } : null;
    });
    const close = page.locator('#closeAssistantHistory');
    await close.waitFor({ state: 'visible' });
    await close.click();
    await page.waitForTimeout(180);
    const afterClose = await page.evaluate(() => {
      const input = document.getElementById('aiAccountingText');
      const send = document.getElementById('aiParseButton');
      return input && send ? { inputTop: input.getBoundingClientRect().top, sendBottom: send.getBoundingClientRect().bottom } : null;
    });
    const drawerHidden = await page.locator('#assistantHistoryDrawer').evaluate(element => {
      const media = window.matchMedia('(max-width: 950px)').matches;
      return !media || getComputedStyle(element).display === 'none' || element.getBoundingClientRect().height === 0;
    });
    assert.equal(drawerHidden, true, 'the mobile history drawer can be closed');
    assert.ok(afterClose && afterClose.sendBottom <= viewport.height + 1, 'the send button remains reachable after closing');
    if (before) assert.ok(Math.abs(afterClose.sendBottom - before.sendBottom) <= 3, 'opening/closing history does not push the chat input or send button out of place');
    assert.equal(await page.evaluate(() => document.activeElement?.id || ''), 'toggleAssistantHistory', 'closing history returns focus to the entry control');
    await page.screenshot({ path: resolve(outputDir, 'mobile-390-history-closed-after-close.png') });
    results.push({ name: 'mobile-390-history-closed-after-close', mode, file: 'mobile-390-history-closed-after-close.png' });
  },
});
await conversationScenario({
  name: 'mobile-360-history-open',
  viewport: { width: 360, height: 740 },
  hasTouch: true,
  totalConversations: 22,
  longTitle: true,
  process: true,
  openHistory: true,
});
await conversationScenario({
  name: 'mobile-390-history-keyboard',
  viewport: { width: 390, height: 825 },
  hasTouch: true,
  totalConversations: 18,
  longTitle: true,
  process: true,
  verify: async page => {
    if (!after) return;
    const toggle = page.locator('#toggleAssistantHistory');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await page.locator('#assistantHistoryDrawer').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(180);
    const state = await page.evaluate(() => ({
      open: typeof assistantHistoryOpen !== 'undefined' ? assistantHistoryOpen : null,
      display: getComputedStyle(document.getElementById('assistantHistoryDrawer')).display,
      focus: document.activeElement?.id || '',
    }));
    assert.equal(state.open, false, 'Escape closes the history overlay');
    assert.equal(state.focus, 'toggleAssistantHistory', 'Escape restores focus to the history entry control');
  },
});

// Touch open/select/close on the phone drawer. A non-current conversation
// loads, the drawer closes and the composer/send controls stay reachable.
await conversationScenario({
  name: 'mobile-390-history-touch-select',
  viewport: { width: 390, height: 825 },
  hasTouch: true,
  totalConversations: 20,
  longTitle: true,
  process: true,
  verify: async (page, { viewport }) => {
    if (!after) return;
    await page.locator('#toggleAssistantHistory').tap();
    await page.locator('#assistantHistoryDrawer').waitFor({ state: 'visible' });
    const target = page.locator('[data-open-assistant-conversation]').nth(1);
    await target.scrollIntoViewIfNeeded();
    await target.tap();
    await page.waitForFunction(() => {
      const current = assistantConversations.find(item => item.id === assistantConversationId);
      return current && /上海外滩酒店候选/.test(String(current.title || ''))
        && document.getElementById('assistantConversation')?.innerText.includes('已切换到第二个会话');
    }, null, { timeout: 10000 });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('assistantHistoryDrawer')).display === 'none' || document.getElementById('assistantHistoryDrawer').getBoundingClientRect().height === 0, null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(220);
    const state = await page.evaluate(() => {
      const send = document.getElementById('aiParseButton');
      const input = document.getElementById('aiAccountingText');
      const conv = assistantConversations.find(item => item.id === assistantConversationId);
      return {
        open: assistantHistoryOpen,
        sendBottom: send?.getBoundingClientRect().bottom ?? Infinity,
        inputTop: input?.getBoundingClientRect().top ?? Infinity,
        title: conv?.title || '',
        focus: document.activeElement?.id || '',
      };
    });
    assert.equal(state.open, false, 'selecting a conversation closes the phone drawer');
    assert.ok(state.sendBottom <= viewport.height + 1, 'send remains visible after switching');
    assert.match(state.title, /上海外滩酒店候选/);
    assert.equal(state.focus, 'aiAccountingText', 'selecting a conversation returns focus to the chat composer');
    results.push({ name: 'mobile-390-history-touch-select-state', mode, file: '', state });
  },
});

await browser.close();
await new Promise(done => server.close(done));
await writeFile(resolve(outputDir, 'round9-rework03-browser-results.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  mode,
  viewportScenarios: results.map(item => item.name),
  source: 'Real public/index.html, app.js and stylesheets; local static server; in-memory Supabase/chat/clock doubles; synthetic hotel and conversation fixtures only.',
  note: after ? 'After-mode assertions cover layout, overflow, interactions and keyboard/touch paths.' : 'Before-mode captures intentionally do not assert the new expected layout.',
  results,
}, null, 2));
console.log(`Round 9 rework03 browser (${mode}) passed: ${results.length} screenshot/scenario records in ${outputDir}`);
