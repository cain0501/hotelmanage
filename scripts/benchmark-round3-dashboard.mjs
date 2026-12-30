import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(root, 'public');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SUPABASE_URL = 'https://onomizgpzhqrmiuqeikf.supabase.co';
const USER_ID = 'f0000000-0000-4000-8000-0000000000b1';
const USER_EMAIL = 'benchmark-461@example.test';
const features = [
  'dashboard.view', 'orders.view', 'orders.edit', 'orders.import', 'orders.delete',
  'ledger.view', 'ledger.record', 'ledger.adjust', 'other_income.manage', 'quality.view', 'ai.use', 'settings.manage',
];
const now = new Date().toISOString();

function makeOrder(index) {
  const month = String(1 + (index % 12)).padStart(2, '0');
  const day = String(1 + (index % 28)).padStart(2, '0');
  const type = index % 7 === 0 ? 'flight' : 'hotel';
  const mode = index % 9 === 0 ? 'guest_pay_commission' : index % 17 === 0 ? 'no_funds' : 'agency_pay';
  const failed = index % 23 === 0 ? 'cancelled' : index % 29 === 0 ? 'refunded' : '';
  const status = failed || (index % 5 === 0 ? 'booked' : 'confirmed');
  const gmv = 800 + (index % 97) * 21.5;
  const cost = index % 11 === 0 ? 0 : Math.round(gmv * 0.62 * 100) / 100;
  const received = mode !== 'agency_pay' ? 0 : index % 4 === 0 ? 0 : index % 4 === 1 ? Math.round(gmv * 0.5 * 100) / 100 : gmv;
  const customerStatus = mode !== 'agency_pay' ? 'not_applicable' : received === 0 ? 'unpaid' : received < gmv ? 'partial' : 'paid';
  const supplierStatus = mode !== 'agency_pay' ? 'not_required' : index % 6 === 0 ? 'paid' : index % 6 === 1 ? 'partial' : 'unknown';
  const supplierPaid = mode !== 'agency_pay' ? 0 : supplierStatus === 'paid' ? cost : supplierStatus === 'partial' ? Math.round(cost * 0.4 * 100) / 100 : 0;
  const commissionExpected = mode === 'guest_pay_commission' ? 60 + (index % 5) * 10 : 0;
  const commissionReceived = mode === 'guest_pay_commission' ? index % 3 === 0 ? commissionExpected : index % 3 === 1 ? Math.round(commissionExpected * 0.5 * 100) / 100 : 0 : 0;
  const commissionStatus = mode !== 'guest_pay_commission' ? 'none' : commissionReceived === 0 ? 'pending' : commissionReceived === commissionExpected ? 'received' : 'partial';
  return {
    id: `HT-BENCH-${String(index).padStart(4, '0')}`,
    user_id: USER_ID,
    order_code: `ORD-BENCH-${String(index).padStart(4, '0')}`,
    type,
    customer: `合成客户 ${index}`,
    booker: `预订人${index % 17}`,
    order_date: `2026-${month}-${day}`,
    service_date: `2026-${month}-${day}`,
    location: `城市${index % 13}`,
    supplier: `酒店/航司${index % 31}`,
    product: type === 'hotel' ? '合成房型' : '合成航班',
    rooms: type === 'hotel' ? 1 + (index % 2) : 0,
    nights: type === 'hotel' ? 1 + (index % 3) : 0,
    tickets: type === 'flight' ? 1 + (index % 2) : 0,
    confirmation: `CONF-${index}`,
    gmv,
    cost: mode === 'agency_pay' ? cost : 0,
    received,
    payment_status: customerStatus,
    customer_payment_status: customerStatus,
    supplier_paid: supplierPaid,
    supplier_payment_status: supplierStatus,
    payment_platform: `平台${index % 5}`,
    settlement_mode: mode,
    guest_payment_to: mode === 'guest_pay_commission' ? '酒店前台' : '',
    commission_platform: mode === 'guest_pay_commission' ? `返佣平台${index % 3}` : '',
    commission_expected: commissionExpected,
    commission_received: commissionReceived,
    commission_status: commissionStatus,
    direct_cost: mode === 'guest_pay_commission' ? (index % 10) * 2 : 0,
    commission_received_date: commissionReceived > 0 ? `2026-${month}-${day}` : null,
    channel: null,
    platform_order_no: '',
    guest_names: '',
    guest_count: 1,
    meal_plan: '',
    check_out_date: null,
    upstream_name: '',
    payment_deadline: null,
    cancel_policy: 'unknown',
    free_cancel_until: null,
    invoice_status: index % 3 === 0 ? 'issued' : 'unissued',
    invoice_company: index % 3 === 0 ? '合成公司' : '',
    profit_override: null,
    status,
    issues: index % 19 === 0 ? ['合成待办'] : [],
    created_at: now,
    updated_at: `2026-12-30T00:00:${String(index % 60).padStart(2, '0')}Z`,
    version: 0,
  };
}

const orders = Array.from({ length: 461 }, (_, index) => makeOrder(index + 1));
const otherIncome = Array.from({ length: 38 }, (_, index) => ({
  id: `OI-BENCH-${String(index + 1).padStart(4, '0')}`,
  user_id: USER_ID,
  income_date: `2026-${String(1 + (index % 12)).padStart(2, '0')}-${String(1 + (index % 28)).padStart(2, '0')}`,
  name: `合成其它收入 ${index + 1}`,
  payer: '合成付款方',
  payee: '合成收款方',
  order_id: index % 2 === 0 ? orders[index]?.id || '' : '',
  amount: 100 + index * 7.5,
  expense: index % 4 === 0 ? 20 + index : 0,
  created_at: now,
  updated_at: now,
}));
const ledger = Array.from({ length: 520 }, (_, index) => ({
  id: `BENCH-LEDGER-${String(index + 1).padStart(5, '0')}`,
  user_id: USER_ID,
  order_id: orders[index % orders.length].id,
  kind: ['customer_receipt', 'supplier_payment', 'commission_receipt', 'direct_cost'][index % 4],
  amount: index % 2 === 0 ? 100 + index : -(100 + index),
  occurred_at: `2026-${String(1 + (index % 12)).padStart(2, '0')}-${String(1 + (index % 28)).padStart(2, '0')}`,
  note: '合成流水',
  source: 'manual',
  created_at: now,
}));
const state = { orders, ledger, otherIncome };

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  'access-control-expose-headers': 'content-range',
};
const jsonHeaders = { ...CORS, 'content-type': 'application/json' };
const fulfillJson = (route, body, status = 200) => route.fulfill({
  status, headers: jsonHeaders, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const postgrestError = (route, message, code = 'PGRST000', status = 400) => fulfillJson(route, { code, message, details: null, hint: null }, status);

function filterRows(table, searchParams) {
  let rows;
  if (table === 'orders') rows = state.orders;
  else if (table === 'other_income') rows = state.otherIncome;
  else if (table === 'ledger_transactions') rows = state.ledger;
  else if (table === 'profiles') rows = [{ user_id: USER_ID, email: USER_EMAIL, display_name: '461 基准账号', role: 'user', account_status: 'approved', approved_at: now, approved_by: null, rejected_reason: '', created_at: now, updated_at: now }];
  else if (table === 'user_feature_permissions') rows = features.map(feature_key => ({ user_id: USER_ID, feature_key, enabled: true }));
  else rows = [];
  rows = rows.filter(row => !('user_id' in row) || String(row.user_id) === USER_ID);
  for (const [key, value] of searchParams.entries()) {
    if (['select', 'order', 'limit', 'offset'].includes(key)) continue;
    if (value.startsWith('eq.')) rows = rows.filter(row => String(row[key] ?? '') === value.slice(3));
    else if (value.startsWith('gt.')) rows = rows.filter(row => String(row[key] ?? '') > value.slice(3));
  }
  const orderSpecs = searchParams.getAll('order').flatMap(value => value.split(',')).map(value => {
    const [column, direction = 'asc'] = value.split('.');
    return { column, ascending: direction !== 'desc' };
  }).filter(spec => spec.column);
  if (orderSpecs.length) {
    rows = rows.slice().sort((left, right) => {
      for (const spec of orderSpecs) {
        const a = String(left[spec.column] ?? '');
        const b = String(right[spec.column] ?? '');
        if (a === b) continue;
        return (a < b ? -1 : 1) * (spec.ascending ? 1 : -1);
      }
      return 0;
    });
  }
  return rows;
}

async function mockSupabase(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() === 'OPTIONS') {
    return route.fulfill({
      status: 204,
      headers: { ...CORS, 'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*' },
      body: '',
    });
  }
  if (url.pathname === '/auth/v1/token') {
    return fulfillJson(route, {
      access_token: 'benchmark-token', token_type: 'bearer', expires_in: 2592000,
      expires_at: Math.floor(Date.now() / 1000) + 2592000, refresh_token: 'benchmark-refresh',
      user: { id: USER_ID, email: USER_EMAIL, aud: 'authenticated', role: 'authenticated' },
    });
  }
  if (url.pathname === '/auth/v1/user') return fulfillJson(route, { id: USER_ID, email: USER_EMAIL, aud: 'authenticated', role: 'authenticated' });
  if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: CORS, body: '' });
  if (url.pathname.startsWith('/rest/v1/rpc/')) {
    const name = url.pathname.split('/').pop();
    if (name === 'has_feature') return fulfillJson(route, true);
    return postgrestError(route, `Unsupported benchmark RPC: ${name}`, 'PGRST202', 404);
  }
  if (url.pathname.startsWith('/rest/v1/')) {
    const table = url.pathname.slice('/rest/v1/'.length);
    if (['assistant_conversations', 'assistant_messages', 'assistant_context', 'assistant_runs', 'assistant_tool_calls', 'assistant_pending_actions', 'assistant_knowledge', 'assistant_memories', 'order_intake_drafts', 'ai_settings'].includes(table)) {
      return postgrestError(route, `Could not find table ${table}`, 'PGRST205', 404);
    }
    if (request.method() !== 'GET') return postgrestError(route, 'benchmark mock is read-only', '42501', 403);
    const matching = filterRows(table, url.searchParams);
    const total = matching.length;
    const offset = Number(url.searchParams.get('offset') || 0);
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : total;
    const rows = matching.slice(offset, offset + Math.max(0, limit));
    const contentRange = rows.length ? `${offset}-${offset + rows.length - 1}/${total}` : `*/${total}`;
    const accept = String(request.headers().accept || '');
    const body = accept.includes('application/vnd.pgrst.object+json') ? rows[0] || null : rows;
    return route.fulfill({ status: 200, headers: { ...jsonHeaders, 'content-range': contentRange }, body: JSON.stringify(body) });
  }
  return postgrestError(route, `Unsupported benchmark request: ${url.pathname}`, 'PGRST000', 404);
}

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const filePath = resolve(publicDir, relative);
    if (!filePath.startsWith(publicDir)) throw new Error('invalid path');
    const content = await readFile(filePath);
    response.writeHead(200, { 'content-type': mime[extname(filePath)] || 'application/octet-stream', 'cache-control': 'no-store' });
    response.end(content);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
  }
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: edgePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
await context.route('**/*', async route => {
  const url = route.request().url();
  if (url.startsWith(baseUrl)) return route.continue();
  if (url.startsWith(SUPABASE_URL)) return mockSupabase(route);
  return route.abort();
});
if (typeof context.routeWebSocket === 'function') {
  await context.routeWebSocket(/\/realtime\/v1\/websocket/, webSocket => { webSocket.onMessage(() => {}); });
}
const page = await context.newPage();
const dialogs = [];
page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.accept(); });
const waitUntil = async (predicate, timeout = 20000, label = 'condition') => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await new Promise(resolveTimer => setTimeout(resolveTimer, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
await page.fill('#authEmail', USER_EMAIL);
await page.fill('#authPassword', 'benchmark-password');
await page.click('#authSubmit');
await waitUntil(async () => ((await page.locator('#currentUserEmail').textContent()) || '').includes(USER_EMAIL), 20000, 'benchmark login');
await waitUntil(async () => ((await page.locator('#cloudStatus').textContent()) || '').includes('云端数据'), 30000, 'benchmark cloud data');
await page.click('[data-view="dashboard"]');
await waitUntil(async () => await page.evaluate(() => Boolean(window.echarts)), 20000, 'benchmark ECharts');

const counts = await page.evaluate(() => ({
  orders: orders.length,
  otherIncomes: otherIncomes.length,
  ledger: ledgerTransactions.length,
  echarts: Boolean(window.echarts),
}));
const measurements = await page.evaluate(() => {
  const measure = fn => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  };
  const oldDuplicatePath = [];
  const newChartOnlyPath = [];
  const singleDashboard = [];
  const viewSwitch = [];
  const warmup = () => { measure(() => { renderDashboard(); renderDashboardCharts(); }); };
  warmup();
  warmup();
  for (let index = 0; index < 7; index += 1) {
    oldDuplicatePath.push(measure(() => { renderDashboard(); renderDashboard(); }));
    newChartOnlyPath.push(measure(() => { renderDashboard(); renderDashboardCharts(); }));
    singleDashboard.push(measure(() => renderDashboard()));
  }
  showView('orders');
  for (let index = 0; index < 7; index += 1) {
    viewRender.invalidate();
    viewSwitch.push(measure(() => showView('dashboard')));
    showView('orders');
  }
  return { oldDuplicatePath, newChartOnlyPath, singleDashboard, viewSwitch };
});

const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const range = values => `${Math.min(...values).toFixed(1)}–${Math.max(...values).toFixed(1)}`;
console.log(`Synthetic dataset: ${counts.orders} orders, ${counts.otherIncomes} other income rows, ${counts.ledger} ledger rows; ECharts=${counts.echarts}`);
console.log(`Old callback path (renderDashboard + full renderDashboard): ${range(measurements.oldDuplicatePath)} ms, median ${median(measurements.oldDuplicatePath).toFixed(1)} ms`);
console.log(`New callback path (renderDashboard + renderDashboardCharts): ${range(measurements.newChartOnlyPath)} ms, median ${median(measurements.newChartOnlyPath).toFixed(1)} ms`);
console.log(`Single renderDashboard: ${range(measurements.singleDashboard)} ms, median ${median(measurements.singleDashboard).toFixed(1)} ms`);
console.log(`Orders -> dashboard view switch (one render): ${range(measurements.viewSwitch)} ms, median ${median(measurements.viewSwitch).toFixed(1)} ms`);
console.log('All timings are synchronous JavaScript/DOM time in headless Edge with a mocked backend; they exclude real network latency.');
await browser.close();
await new Promise(resolveClose => server.close(resolveClose));
