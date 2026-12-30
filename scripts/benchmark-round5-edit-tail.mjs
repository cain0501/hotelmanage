import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(root, 'public');
const beforeAppArg = process.argv.slice(2).find(arg => arg.startsWith('--before-app='));
const beforeAppPath = beforeAppArg
  ? resolve(beforeAppArg.slice('--before-app='.length))
  : resolve('E:/hotelmanage-round5-backup-20261230-133944/files/public/app.js');
const beforeAppBytes = await readFile(beforeAppPath);
const beforeAppHash = createHash('sha256').update(beforeAppBytes).digest('hex');
const currentAppBytes = await readFile(resolve(publicDir, 'app.js'));
const currentAppHash = createHash('sha256').update(currentAppBytes).digest('hex');
const EXPECTED_BEFORE_APP_SHA256 = '795a7c1a7b776498822478f31bd60e1862e4552fbcb4ce6b444e73d82c066289';
if (beforeAppHash !== EXPECTED_BEFORE_APP_SHA256) {
  throw new Error(`Round-5 baseline app.js checksum mismatch: ${beforeAppHash}`);
}
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SUPABASE_URL = 'https://onomizgpzhqrmiuqeikf.supabase.co';
const USER_ID = 'f0000000-0000-4000-8000-0000000000f5';
const USER_EMAIL = 'round5-benchmark@example.test';
const FAKE_NOW_MS = Date.parse('2026-12-31T15:59:00.000Z'); // 2026-12-31 23:59 Asia/Shanghai
const FIXTURE_TIME = '2026-12-30T00:00:00.000Z';
const WARMUP_COUNT = 2;
const SAMPLE_COUNT = 20;
const SAVE_REQUEST_DELAY_MS = 60;
const features = [
  'dashboard.view', 'orders.view', 'orders.edit', 'orders.import', 'orders.delete',
  'ledger.view', 'ledger.record', 'ledger.adjust', 'other_income.manage', 'quality.view', 'ai.use', 'settings.manage',
];
const configs = [
  { name: 'desktop-461', width: 1366, height: 850, orderCount: 461, mobile: false },
  { name: 'desktop-1201', width: 1366, height: 850, orderCount: 1201, mobile: false },
  { name: 'mobile-461', width: 390, height: 850, orderCount: 461, mobile: true },
  { name: 'mobile-1201', width: 390, height: 850, orderCount: 1201, mobile: true },
];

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
    id: `HT-R5-${String(index).padStart(5, '0')}`,
    user_id: USER_ID,
    order_code: `ORD-R5-${String(index).padStart(5, '0')}`,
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
    confirmation: `CONF-R5-${index}`,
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
    cancel_policy: index % 4 === 0 ? 'non_refundable' : 'unknown',
    free_cancel_until: null,
    invoice_status: index % 3 === 0 ? 'issued' : 'unissued',
    invoice_company: index % 3 === 0 ? '合成公司' : '',
    profit_override: null,
    status,
    issues: index % 19 === 0 ? ['合成待办'] : [],
    created_at: FIXTURE_TIME,
    updated_at: `2026-12-30T00:00:${String(index % 60).padStart(2, '0')}Z`,
    version: 0,
  };
}

function makeDataset(orderCount) {
  const orders = Array.from({ length: orderCount }, (_, index) => makeOrder(index + 1));
  const otherIncome = Array.from({ length: 38 }, (_, index) => ({
    id: `OI-R5-${String(index + 1).padStart(4, '0')}`,
    user_id: USER_ID,
    income_date: `2026-${String(1 + (index % 12)).padStart(2, '0')}-${String(1 + (index % 28)).padStart(2, '0')}`,
    name: `合成其它收入 ${index + 1}`,
    payer: '合成付款方',
    payee: '合成收款方',
    order_id: index % 2 === 0 ? orders[index % orders.length]?.id || '' : '',
    amount: 100 + index * 7.5,
    expense: index % 4 === 0 ? 20 + index : 0,
    created_at: FIXTURE_TIME,
    updated_at: FIXTURE_TIME,
  }));
  const ledger = Array.from({ length: 520 }, (_, index) => ({
    id: `R5-LEDGER-${String(index + 1).padStart(5, '0')}`,
    user_id: USER_ID,
    order_id: orders[index % orders.length].id,
    kind: ['customer_receipt', 'supplier_payment', 'commission_receipt', 'direct_cost'][index % 4],
    amount: index % 2 === 0 ? 100 + index : -(100 + index),
    occurred_at: `2026-${String(1 + (index % 12)).padStart(2, '0')}-${String(1 + (index % 28)).padStart(2, '0')}`,
    note: '合成流水',
    source: 'manual',
    created_at: FIXTURE_TIME,
  }));
  return { orders, otherIncome, ledger };
}

function expectedOrderUi(order) {
  return {
    ...order,
    orderCode: order.order_code,
    orderDate: order.order_date,
    serviceDate: order.service_date,
    paymentStatus: order.payment_status,
    customerPaymentStatus: order.customer_payment_status || order.payment_status || 'unknown',
    supplierPaymentStatus: order.supplier_payment_status || 'unknown',
    supplierPaid: Number(order.supplier_paid || 0),
    invoiceStatus: order.invoice_status || 'unissued',
    invoiceCompany: order.invoice_company || '',
    platformOrderNo: order.platform_order_no || '',
    settlementMode: order.settlement_mode || 'agency_pay',
  };
}
function expectedCustomerPaymentStatus(order) {
  if (order.settlementMode === 'guest_pay_commission' || order.settlementMode === 'no_funds') return 'not_applicable';
  return order.customerPaymentStatus || order.paymentStatus || 'unknown';
}
function expectedSupplierPaymentStatus(order) {
  if (order.settlementMode === 'guest_pay_commission' || order.settlementMode === 'no_funds') return 'not_required';
  return order.supplierPaymentStatus || 'unknown';
}
function expectedInvoiceStatus(order) {
  if (order.invoiceStatus === 'issued' && /无发票/.test(order.invoiceCompany || '')) return 'no_invoice';
  return order.invoiceStatus || (order.invoiceCompany ? 'issued' : 'unissued');
}
function expectedFilteredOrders(uiOrders, { type = 'all', status = 'all', payment = 'all', supplier = 'all', invoice = 'all', search = '', location = '', supplierText = '' } = {}) {
  const term = search.toLowerCase();
  return uiOrders.filter(order => {
    const customerStatus = expectedCustomerPaymentStatus(order);
    const supplierStatus = expectedSupplierPaymentStatus(order);
    const haystack = `${order.orderCode} ${order.id} ${order.confirmation || ''} ${order.platformOrderNo || ''} ${order.customer || ''} ${order.booker || ''} ${order.supplier || ''} ${order.product || ''} ${order.location || ''}`.toLowerCase();
    return (type === 'all' || order.type === type)
      && (status === 'all' || order.status === status)
      && (payment === 'all' || customerStatus === payment)
      && (supplier === 'all' || supplierStatus === supplier)
      && (invoice === 'all' || expectedInvoiceStatus(order) === invoice)
      && haystack.includes(term)
      && String(order.location || '').toLowerCase().includes(location.toLowerCase())
      && String(order.supplier || '').toLowerCase().includes(supplierText.toLowerCase());
  });
}
function expectedSorted(uiOrders, dateField = 'orderDate') {
  return uiOrders.slice().sort((a, b) => String(b[dateField] || b.orderDate || b.serviceDate || '').localeCompare(String(a[dateField] || a.orderDate || a.serviceDate || '')));
}
function expectedDashboard(uiOrders, otherIncome) {
  const inWindow = date => date >= '2026-12-01' && date <= '2026-12-31';
  const active = uiOrders.filter(order => !['cancelled', 'refunded'].includes(String(order.status || '')) && inWindow(String(order.orderDate || '')));
  const incomes = otherIncome.filter(item => inWindow(String(item.income_date || '')));
  const orderProfit = active.reduce((sum, order) => {
    if (order.settlementMode === 'guest_pay_commission') return sum + Number(order.commission_received || 0) - Number(order.direct_cost || 0);
    return sum + Number(order.gmv || 0) - Number(order.cost || 0);
  }, 0);
  const otherNet = incomes.reduce((sum, item) => sum + Number(item.amount || 0) - Number(item.expense || 0), 0);
  const compact = value => `¥${Math.round(value).toLocaleString('zh-CN')}`;
  return {
    heroGmv: compact(orderProfit + otherNet),
    heroMeta: `订单业务利润 ${compact(orderProfit)} · 其它收入净额 ${compact(otherNet)} · ${active.length} 笔订单 / ${incomes.length} 笔其它收入`,
    hotelOrders: String(active.filter(order => order.type === 'hotel').length),
    activeOrders: active.length,
  };
}

let state = null;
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
  else if (table === 'profiles') rows = [{
    user_id: USER_ID, email: USER_EMAIL, display_name: '第五轮性能基准账号', role: 'user', account_status: 'approved',
    approved_at: FIXTURE_TIME, approved_by: null, rejected_reason: '', created_at: FIXTURE_TIME, updated_at: FIXTURE_TIME,
  }];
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

function saveOrderForBenchmark(body) {
  const incoming = body.p_order || {};
  const index = state.orders.findIndex(order => order.id === incoming.id && String(order.user_id) === String(USER_ID));
  const existing = index >= 0 ? state.orders[index] : null;
  if (existing && Number(body.p_expected_version) !== Number(existing.version)) {
    return { error: ['40001', '订单已被其他设备修改，请刷新后重试', 400] };
  }
  if (!existing && body.p_expected_version !== null && body.p_expected_version !== undefined) {
    return { error: ['40001', '订单不存在或已被删除，请刷新后重试', 400] };
  }
  const next = {
    ...(existing || makeOrder(state.orders.length + 1)),
    ...incoming,
    user_id: USER_ID,
    id: incoming.id,
    version: existing ? Number(existing.version) + 1 : 0,
    updated_at: new Date(FAKE_NOW_MS).toISOString(),
  };
  if (index >= 0) state.orders[index] = next;
  else state.orders.push(next);
  return { result: { status: 'saved', order_id: incoming.id, version: next.version, ledger_inserted: 0, ledger_reused: 0, draft_applied: false } };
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
      access_token: 'round5-benchmark-token', token_type: 'bearer', expires_in: 2592000,
      expires_at: Math.floor(FAKE_NOW_MS / 1000) + 2592000, refresh_token: 'round5-benchmark-refresh',
      user: { id: USER_ID, email: USER_EMAIL, aud: 'authenticated', role: 'authenticated' },
    });
  }
  if (url.pathname === '/auth/v1/user') return fulfillJson(route, { id: USER_ID, email: USER_EMAIL, aud: 'authenticated', role: 'authenticated' });
  if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: CORS, body: '' });
  if (url.pathname.startsWith('/rest/v1/rpc/')) {
    const name = url.pathname.split('/').pop();
    const body = request.postData() ? JSON.parse(request.postData()) : {};
    if (name === 'has_feature') return fulfillJson(route, true);
    if (name === 'save_order_with_ledger') {
      state.saveCalls.push(JSON.parse(JSON.stringify(body)));
      if (state.saveDelayMs > 0) await new Promise(resolveDelay => setTimeout(resolveDelay, state.saveDelayMs));
      const outcome = saveOrderForBenchmark(body);
      if (outcome.error) return postgrestError(route, outcome.error[1], outcome.error[0], outcome.error[2]);
      return fulfillJson(route, outcome.result);
    }
    return postgrestError(route, `Unsupported benchmark RPC: ${name}`, 'PGRST202', 404);
  }
  if (url.pathname.startsWith('/rest/v1/')) {
    const table = url.pathname.slice('/rest/v1/'.length);
    if (['assistant_conversations', 'assistant_messages', 'assistant_context', 'assistant_runs', 'assistant_tool_calls', 'assistant_pending_actions', 'assistant_knowledge', 'assistant_memories', 'order_intake_drafts', 'ai_settings'].includes(table)) {
      return postgrestError(route, `Could not find table ${table}`, 'PGRST205', 404);
    }
    if (request.method() !== 'GET') return postgrestError(route, 'benchmark mock only accepts save RPC writes', '42501', 403);
    const matching = filterRows(table, url.searchParams);
    const total = matching.length;
    const offset = Number(url.searchParams.get('offset') || 0);
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : total;
    const rows = matching.slice(offset, offset + Math.max(0, limit));
    const contentRange = rows.length ? `${offset}-${offset + rows.length - 1}/${total}` : `*/${total}`;
    const accept = String(request.headers().accept || '');
    const isObject = accept.includes('application/vnd.pgrst.object+json');
    const payload = isObject ? rows[0] || null : rows;
    return route.fulfill({
      status: 200,
      headers: { ...jsonHeaders, ...(isObject ? {} : { 'content-range': contentRange }) },
      body: JSON.stringify(payload),
    });
  }
  return postgrestError(route, `Unsupported benchmark request: ${url.pathname}`, 'PGRST000', 404);
}

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const requestVariant = /(?:^|;\s*)round5_edit_variant=([^;]+)/.exec(String(request.headers.cookie || ''))?.[1] || '';
    const useBefore = requestVariant === 'before' && relative === 'app.js';
    const filePath = useBefore ? beforeAppPath : resolve(publicDir, relative);
    if (!useBefore && !filePath.startsWith(publicDir)) throw new Error('invalid path');
    const content = useBefore ? beforeAppBytes : await readFile(filePath);
    response.writeHead(200, { 'content-type': mime[extname(filePath)] || 'application/octet-stream', 'cache-control': 'no-store' });
    response.end(content);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
  }
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const percentile = (values, p) => {
  const sorted = values.slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
};
const round = value => value === null || value === undefined ? null : Math.round(value * 10) / 10;
const waitUntilNode = async (predicate, timeout = 20000, label = 'condition') => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await new Promise(resolveTimer => setTimeout(resolveTimer, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
};
const waitDashboardFinal = (page, expected, timeout = 20000) => page.evaluate(({ expected: target, timeout: limit }) => new Promise((resolve, reject) => {
  const started = performance.now();
  let stable = 0;
  const tick = () => {
    const ok = byId('heroGmv').textContent.trim() === target.heroGmv
      && byId('hotelOrders').textContent.trim() === target.hotelOrders
      && byId('heroMeta').textContent.trim() === target.heroMeta;
    stable = ok ? stable + 1 : 0;
    if (stable >= 8) { resolve(true); return; }
    if (performance.now() - started > limit) { reject(new Error('dashboard counters did not settle')); return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}), { expected, timeout });

const installRuntime = () => {
  const visible = element => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const pickVisible = selector => Array.from(document.querySelectorAll(selector)).find(visible) || null;
  const frame = () => new Promise(resolveFrame => requestAnimationFrame(resolveFrame));
  const settle = async () => { await frame(); await frame(); };
  const closeDialogs = () => { document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()); };
  const firstVisibleId = mobile => {
    const selector = mobile ? '#mobileOrderList [data-detail]' : '#orderTable tr[data-detail]';
    return document.querySelector(selector)?.dataset.detail || null;
  };
  const orderCardText = (mobile, id) => {
    const selector = mobile ? `#mobileOrderList [data-detail="${id}"]` : `#orderTable tr[data-detail="${id}"]`;
    return document.querySelector(selector)?.innerText || '';
  };
  const rowCount = mobile => document.querySelectorAll(mobile ? '#mobileOrderList [data-detail]' : '#orderTable tr[data-detail]').length;
  const countText = () => byId('orderCountLabel')?.textContent || '';
  const countNumber = () => Number((countText().match(/共\s*(\d+)\s*笔订单/) || [])[1] || -1);
  const waitFor = async (predicate, timeout = 12000, label = 'page condition') => {
    const started = performance.now();
    while (performance.now() - started < timeout) {
      if (predicate()) return true;
      await frame();
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const measure = ({ trigger, verify, checkpoints = [], timeout = 15000, stableFrames = 1, requireFalseThenTrue = false }) => new Promise((resolveMeasure, rejectMeasure) => {
    const started = performance.now();
    const marks = {};
    let finished = false;
    let sawFalse = !requireFalseThenTrue;
    let stableCount = 0;
    const observe = () => {
      for (const checkpoint of checkpoints) {
        if (marks[checkpoint.name] === undefined && checkpoint.test()) marks[checkpoint.name] = performance.now() - started;
      }
    };
    const fail = error => { if (!finished) { finished = true; rejectMeasure(error); } };
    const finish = info => {
      if (finished) return;
      finished = true;
      const doneAt = performance.now();
      resolveMeasure({
        ms: doneAt - started,
        checkpoints: marks,
        info: info === true ? null : info,
      });
    };
    const check = () => {
      if (finished) return;
      try {
        observe();
        const ok = verify();
        if (!ok) {
          sawFalse = true;
          stableCount = 0;
        } else if (sawFalse) {
          stableCount += 1;
          if (stableCount >= stableFrames) {
            requestAnimationFrame(() => requestAnimationFrame(() => finish(ok)));
            return;
          }
        }
      } catch (error) { fail(error); return; }
      if (performance.now() - started > timeout) { fail(new Error('benchmark action timeout')); return; }
      requestAnimationFrame(check);
    };
    try {
      trigger();
      check();
    } catch (error) { fail(error); }
  });
  const snapshotCounts = () => ({
    dom: { ...window.__benchRenderCounts },
    scheduler: { ...viewRender.state().renderCounts },
  });
  const diffCounts = (before, after) => ({
    domOrders: (after.dom.orders || 0) - (before.dom.orders || 0),
    domDashboard: (after.dom.dashboard || 0) - (before.dom.dashboard || 0),
    schedulerOrders: (after.scheduler.orders || 0) - (before.scheduler.orders || 0),
    schedulerDashboard: (after.scheduler.dashboard || 0) - (before.scheduler.dashboard || 0),
  });
  const clickNav = async view => {
    const button = pickVisible(`[data-view="${view}"]`);
    if (!button) throw new Error(`visible nav not found: ${view}`);
    button.click();
    await settle();
  };
  const ensureFiltersOpen = () => {
    const panel = byId('ordersFilters');
    if (panel?.classList.contains('is-collapsed')) {
      pickVisible('[data-toggle-filter-panel="ordersFilters"]')?.click();
    }
  };
  const resetOrders = async mobile => {
    closeDialogs();
    if (activeView !== 'orders') await clickNav('orders');
    ensureFiltersOpen();
    byId('clearFilters').click();
    await settle();
    if (getComputedStyle(byId('ordersView')).display === 'none') throw new Error('orders view not visible after reset');
  };
  const setInput = (id, value, eventType = 'input') => {
    const element = byId(id);
    element.value = value;
    element.dispatchEvent(new InputEvent(eventType, { bubbles: true, data: value, inputType: 'insertText' }));
  };
  const setSelect = (id, value, eventType = 'change') => {
    const element = byId(id);
    element.value = value;
    element.dispatchEvent(new Event(eventType, { bubbles: true }));
  };
  const applyCombination = async args => {
    ensureFiltersOpen();
    setSelect('typeSelect', 'hotel');
    setSelect('statusFilter', 'confirmed');
    setSelect('paymentFilter', 'paid');
    setSelect('invoiceFilter', 'issued');
    setInput('locationFilter', args.location);
    byId('applyFilters').click();
    await settle();
  };
  const openDetailFor = async (mobile, id) => {
    const rootSelector = mobile ? '#mobileOrderList' : '#orderTable';
    const button = pickVisible(`${rootSelector} [data-open-order="${id}"]`);
    if (!button) throw new Error(`open-order button not found: ${id}`);
    button.click();
    await waitFor(() => byId('detailDialog').open && byId('detailContent').textContent.includes(id), 12000, 'detail dialog');
  };
  const openEditFor = async id => {
    const button = byId('editOrder');
    if (!button) throw new Error('editOrder button missing');
    button.click();
    await waitFor(() => byId('orderDialog').open && byId('orderForm').dataset.editId === id, 12000, 'edit dialog');
  };
  const prepareFilteredPage2 = async (mobile, args) => {
    await resetOrders(mobile);
    setSelect('statusFilter', args.status);
    byId('applyFilters').click();
    await settle();
    const next = byId('orderPagination').querySelector('[data-order-page="2"]');
    if (!next) throw new Error('second page button missing');
    next.click();
    await settle();
    await openDetailFor(mobile, args.targetId);
    await openEditFor(args.targetId);
  };
  const visualReady = () => activeView === 'orders' && byId('ordersView').classList.contains('active');
  const scenario = {
    async 'view-orders-to-dashboard'(args) {
      closeDialogs();
      if (activeView !== 'orders') await clickNav('orders');
      viewRender.renderIfStale('orders');
      viewRender.invalidate();
      const before = snapshotCounts();
      const finalKpis = () => byId('heroGmv').textContent.trim() === args.expectedHeroGmv
        && byId('hotelOrders').textContent.trim() === args.expectedHotelOrders
        && byId('heroMeta').textContent.trim() === args.expectedHeroMeta;
      const result = await measure({
        trigger: () => pickVisible('[data-view="dashboard"]').click(),
        checkpoints: [
          { name: 'chartReady', test: () => Boolean(globalThis.echarts?.getInstanceByDom(byId('trendChart')) && byId('trendChart').querySelector('canvas')) },
        ],
        verify: () => activeView === 'dashboard' && byId('dashboardView').classList.contains('active') && finalKpis() && Boolean(globalThis.echarts?.getInstanceByDom(byId('trendChart')) && byId('trendChart').querySelector('canvas')),
        stableFrames: 2,
        requireFalseThenTrue: true,
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'view-dashboard-to-orders'(args) {
      closeDialogs();
      if (activeView !== 'dashboard') await clickNav('dashboard');
      viewRender.renderIfStale('dashboard');
      viewRender.invalidate();
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => pickVisible('[data-view="orders"]').click(),
        timeout: 15000,
        verify: () => visualReady() && countNumber() === args.expectedCount && firstVisibleId(args.mobile) === args.expectedFirstId && rowCount(args.mobile) > 0,
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'view-revisit-same-data'(args) {
      closeDialogs();
      if (activeView !== 'dashboard') await clickNav('dashboard');
      viewRender.renderIfStale('dashboard');
      if (activeView !== 'orders') await clickNav('orders');
      viewRender.renderIfStale('orders');
      const before = snapshotCounts();
      const finalKpis = () => byId('heroGmv').textContent.trim() === args.expectedHeroGmv
        && byId('hotelOrders').textContent.trim() === args.expectedHotelOrders
        && byId('heroMeta').textContent.trim() === args.expectedHeroMeta;
      const result = await measure({
        trigger: () => pickVisible('[data-view="dashboard"]').click(),
        checkpoints: [
          { name: 'chartReady', test: () => Boolean(globalThis.echarts?.getInstanceByDom(byId('trendChart')) && byId('trendChart').querySelector('canvas')) },
        ],
        verify: () => activeView === 'dashboard' && finalKpis() && Boolean(globalThis.echarts?.getInstanceByDom(byId('trendChart')) && byId('trendChart').querySelector('canvas')),
        stableFrames: 2,
        requireFalseThenTrue: true,
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'search-keyword'(args) {
      await resetOrders(args.mobile);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => setInput('orderSearch', args.query),
        verify: () => countNumber() === args.expectedCount && firstVisibleId(args.mobile) === args.expectedFirstId && rowCount(args.mobile) === Math.min(50, args.expectedCount),
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'filter-combination'(args) {
      await resetOrders(args.mobile);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => {
          ensureFiltersOpen();
          setSelect('typeSelect', 'hotel');
          setSelect('statusFilter', 'confirmed');
          setSelect('paymentFilter', 'paid');
          setSelect('invoiceFilter', 'issued');
          setInput('locationFilter', args.location);
          byId('applyFilters').click();
        },
        verify: () => countNumber() === args.expectedCount && firstVisibleId(args.mobile) === args.expectedFirstId && rowCount(args.mobile) === Math.min(50, args.expectedCount),
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'filter-reset'(args) {
      await resetOrders(args.mobile);
      await applyCombination(args);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => byId('clearFilters').click(),
        verify: () => countNumber() === args.expectedCount && firstVisibleId(args.mobile) === args.expectedFirstId && rowCount(args.mobile) > 0,
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'filter-empty'(args) {
      await resetOrders(args.mobile);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => setInput('orderSearch', args.query),
        verify: () => countNumber() === 0 && firstVisibleId(args.mobile) === null && rowCount(args.mobile) === 0,
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'pagination-next'(args) {
      await resetOrders(args.mobile);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => {
          const next = pickVisible('#orderPagination [data-order-page="2"]');
          if (!next) throw new Error('next page button missing');
          next.click();
        },
        verify: () => firstVisibleId(args.mobile) === args.expectedFirstId && countText().includes(`显示 51-100`) && byId('orderPagination').textContent.includes('第 2 /') && rowCount(args.mobile) === 50,
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'search-rapid-input'(args) {
      await resetOrders(args.mobile);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => {
          for (const value of args.values) setInput('orderSearch', value);
        },
        verify: () => countNumber() === args.expectedCount && firstVisibleId(args.mobile) === args.expectedFirstId && byId('orderSearch').value === args.values.at(-1) && rowCount(args.mobile) === Math.min(50, args.expectedCount),
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'detail-open'(args) {
      await resetOrders(args.mobile);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => {
          const root = args.mobile ? '#mobileOrderList' : '#orderTable';
          const button = pickVisible(`${root} [data-open-order="${args.targetId}"]`);
          if (!button) throw new Error('visible open-order button missing');
          button.click();
        },
        verify: () => byId('detailDialog').open && byId('detailContent').textContent.includes(args.targetId) && byId('detailContent').textContent.includes(args.customer),
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'edit-open'(args) {
      await resetOrders(args.mobile);
      await openDetailFor(args.mobile, args.targetId);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => {
          const edit = byId('editOrder');
          if (!edit) throw new Error('edit button missing');
          edit.click();
        },
        verify: () => byId('orderDialog').open && !byId('detailDialog').open && byId('orderForm').dataset.editId === args.targetId && byId('customer').value === args.customer && byId('formHeading').textContent === '编辑订单',
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'dialog-close-preserves-list'(args) {
      await prepareFilteredPage2(args.mobile, args);
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => {
          const cancel = pickVisible('#orderDialog .modal-actions [data-close="orderDialog"]');
          if (!cancel) throw new Error('dialog close button missing');
          cancel.click();
        },
        verify: () => !byId('orderDialog').open && visualReady() && byId('statusFilter').value === args.status && countNumber() === args.expectedCount && firstVisibleId(args.mobile) === args.targetId && countText().includes('显示 51-100') && byId('orderPagination').textContent.includes('第 2 /'),
      });
      return { ...result, counts: diffCounts(before, snapshotCounts()) };
    },
    async 'save-and-return'(args) {
      await resetOrders(args.mobile);
      await openDetailFor(args.mobile, args.targetId);
      await openEditFor(args.targetId);
      setInput('booker', args.newBooker);
      const before = snapshotCounts();
      const originalRpc = supabaseClient.rpc;
      let rpcResolvedAt = null;
      supabaseClient.rpc = async function wrappedRpc(name, ...rest) {
        const result = await originalRpc.call(this, name, ...rest);
        if (name === 'save_order_with_ledger') rpcResolvedAt = performance.now();
        return result;
      };
      try {
        return await new Promise((resolveSave, rejectSave) => {
          const started = performance.now();
          let feedbackAt = null;
          let finished = false;
          const fail = error => { if (!finished) { finished = true; supabaseClient.rpc = originalRpc; rejectSave(error); } };
          const finish = info => {
            if (finished) return;
            finished = true;
            const doneAt = performance.now();
            supabaseClient.rpc = originalRpc;
            resolveSave({
              ms: doneAt - started,
              checkpoints: {},
              info,
              counts: diffCounts(before, snapshotCounts()),
            });
          };
          const check = () => {
            if (finished) return;
            try {
              const saved = orders.find(order => order.id === args.targetId);
              const ok = !byId('orderDialog').open && byId('detailDialog').open && Boolean(saved)
                && saved.booker === args.newBooker && byId('detailContent').textContent.includes(args.newBooker)
                && countNumber() === args.expectedCount;
              if (ok && rpcResolvedAt !== null) {
                requestAnimationFrame(() => requestAnimationFrame(() => {
                  const doneAt = performance.now();
                  finish({
                    clickFeedbackMs: feedbackAt === null ? null : feedbackAt - started,
                    rpcResolvedMs: rpcResolvedAt - started,
                    responseToUiMs: doneAt - rpcResolvedAt,
                    totalMs: doneAt - started,
                    savedBooker: saved.booker,
                    saveCallsInPageRpc: 1,
                  });
                }));
                return;
              }
            } catch (error) { fail(error); return; }
            if (performance.now() - started > 15000) { fail(new Error('save benchmark timeout')); return; }
            requestAnimationFrame(check);
          };
          try {
            const button = byId('formSubmit');
            button.click();
            feedbackAt = performance.now();
            if (!button.disabled || !button.textContent.includes('保存中')) throw new Error('save click feedback was not shown synchronously');
            check();
          } catch (error) { fail(error); }
        });
      } finally {
        supabaseClient.rpc = originalRpc;
      }
    },
    async 'realtime-visible-orders'(args) {
      await resetOrders(args.mobile);
      window.__benchWrites.reset();
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => {
          for (const customer of args.customers) window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: { ...args.rawOrder, customer } });
        },
        verify: () => {
          const order = orders.find(item => item.id === args.rawOrder.id);
          return order?.customer === args.customers.at(-1)
            && orderCardText(args.mobile, args.rawOrder.id).includes(args.customers.at(-1));
        },
        timeout: 15000,
      });
      await settle();
      return {
        ...result,
        info: {
          memoryCustomer: orders.find(item => item.id === args.rawOrder.id)?.customer,
          visibleText: orderCardText(args.mobile, args.rawOrder.id),
        },
        counts: diffCounts(before, snapshotCounts()),
        writes: window.__benchWrites.snapshot(),
      };
    },
    async 'realtime-hidden-orders'(args) {
      closeDialogs();
      if (activeView !== 'dashboard') await clickNav('dashboard');
      viewRender.renderIfStale('dashboard');
      window.__benchWrites.reset();
      const before = snapshotCounts();
      const result = await measure({
        trigger: () => {
          for (const customer of args.customers) window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: { ...args.rawOrder, customer } });
        },
        verify: () => {
          const order = orders.find(item => item.id === args.rawOrder.id);
          return order?.customer === args.customers.at(-1)
            && (viewRender.state().renderCounts.dashboard || 0) > (before.scheduler.dashboard || 0)
            && window.__benchWrites.snapshot().orders === 1;
        },
        timeout: 15000,
      });
      await settle();
      const burstCounts = diffCounts(before, snapshotCounts());
      const burstWrites = window.__benchWrites.snapshot();
      const switchBefore = snapshotCounts();
      const switchResult = await measure({
        trigger: () => pickVisible('[data-view="orders"]').click(),
        verify: () => visualReady() && orderCardText(args.mobile, args.rawOrder.id).includes(args.customers.at(-1)) && firstVisibleId(args.mobile) !== null,
      });
      return {
        ...result,
        info: { hiddenSwitchMs: switchResult.ms, hiddenSwitchCounts: diffCounts(switchBefore, snapshotCounts()) },
        counts: burstCounts,
        writes: burstWrites,
      };
    },
  };
  window.__bench = {
    visible, pickVisible, frame, settle, closeDialogs, firstVisibleId, orderCardText, rowCount, countText, countNumber,
    waitFor, measure, snapshotCounts, diffCounts, clickNav, ensureFiltersOpen, resetOrders, setInput, setSelect,
    applyCombination, openDetailFor, openEditFor, prepareFilteredPage2, scenario, ordersVisible: visualReady,
  };
};

const config = { name: 'mobile-1201', width: 390, height: 850, orderCount: 1201, mobile: true };
const dataset = makeDataset(config.orderCount);
state = {
  orders: structuredClone(dataset.orders),
  otherIncome: structuredClone(dataset.otherIncome),
  ledger: structuredClone(dataset.ledger),
  saveCalls: [],
  saveDelayMs: SAVE_REQUEST_DELAY_MS,
};
const uiOrders = dataset.orders.map(expectedOrderUi);
const allSorted = expectedSorted(uiOrders);
const dashboardExpected = expectedDashboard(uiOrders, dataset.otherIncome);
const target = allSorted[0];
const actionArgs = { targetId: target.id, customer: target.customer };

const tailMetricKeys = [
  'TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration',
  'LayoutCount', 'RecalcStyleCount', 'JSHeapUsedSize', 'Documents', 'Nodes',
];
const getPerformanceMetrics = async cdp => {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(metrics.filter(metric => tailMetricKeys.includes(metric.name)).map(metric => [metric.name, metric.value]));
};
const metricDiff = (before, after) => {
  const diff = {};
  for (const key of tailMetricKeys) diff[key] = (after[key] || 0) - (before[key] || 0);
  return {
    taskMs: diff.TaskDuration * 1000,
    scriptMs: diff.ScriptDuration * 1000,
    layoutMs: diff.LayoutDuration * 1000,
    styleMs: diff.RecalcStyleDuration * 1000,
    otherTaskMs: (diff.TaskDuration - diff.ScriptDuration - diff.LayoutDuration - diff.RecalcStyleDuration) * 1000,
    layoutCount: diff.LayoutCount,
    styleCount: diff.RecalcStyleCount,
    heapDeltaBytes: diff.JSHeapUsedSize,
    nodeDelta: diff.Nodes,
    documentDelta: diff.Documents,
  };
};

const setupVariantPage = async (browser, variant) => {
  const context = await browser.newContext({ viewport: { width: config.width, height: config.height }, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'round5_edit_variant', value: variant, url: baseUrl }]);
  await context.addInitScript(fixedNowMs => {
    const RealDate = Date;
    class FixedDate extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fixedNowMs])); }
      static now() { return fixedNowMs; }
    }
    globalThis.Date = FixedDate;
  }, FAKE_NOW_MS);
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
  const externalRequests = [];
  page.on('request', request => {
    const url = request.url();
    if (!url.startsWith(baseUrl) && !url.startsWith(SUPABASE_URL) && !url.startsWith('data:')) externalRequests.push(url);
  });
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.fill('#authEmail', USER_EMAIL);
  await page.fill('#authPassword', 'round5-benchmark-password');
  await page.click('#authSubmit');
  await waitUntilNode(async () => ((await page.locator('#currentUserEmail').textContent()) || '').includes(USER_EMAIL), 20000, `${variant} benchmark login`);
  await waitUntilNode(async () => ((await page.locator('#cloudStatus').textContent()) || '').includes('云端数据'), 30000, `${variant} benchmark cloud data`);
  await page.click('[data-view="dashboard"]');
  await waitUntilNode(async () => await page.evaluate(() => Boolean(globalThis.echarts) && byId('heroGmv').textContent.trim() !== '¥0'), 30000, `${variant} initial dashboard`);
  await page.evaluate(installRuntime);
  await waitDashboardFinal(page, dashboardExpected, 30000);
  const loafSupported = await page.evaluate(() => {
    window.__r503Loaf = [];
    const supported = (PerformanceObserver.supportedEntryTypes || []).includes('long-animation-frame');
    if (supported) {
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          window.__r503Loaf.push({
            startTime: entry.startTime,
            duration: entry.duration,
            blockingDuration: entry.blockingDuration || 0,
            renderStart: entry.renderStart,
            styleAndLayoutStart: entry.styleAndLayoutStart,
            scripts: (entry.scripts || []).map(script => ({
              startTime: script.startTime,
              duration: script.duration,
              invoker: script.invoker || '',
              sourceURL: script.sourceURL || '',
              sourceFunctionName: script.sourceFunctionName || '',
            })),
          });
        }
      });
      observer.observe({ type: 'long-animation-frame', buffered: false });
      window.__r503LoafObserver = observer;
    }
    return supported;
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  return { context, page, cdp, variant, externalRequests, loafSupported };
};

const prepareEditPage = variantPage => variantPage.page.evaluate(async args => {
  await window.__bench.resetOrders(args.mobile);
  await window.__bench.openDetailFor(args.mobile, args.targetId);
}, { mobile: config.mobile, targetId: target.id });

const readEditProbe = variantPage => variantPage.page.evaluate(({ targetId, customer }) => new Promise((resolve, reject) => {
  const startedAt = performance.now();
  const edit = byId('editOrder');
  if (!edit) { reject(new Error('editOrder button missing')); return; }
  const dispatchStart = performance.now();
  edit.click();
  const dispatchMs = performance.now() - dispatchStart;
  const verifyReady = () => byId('orderDialog').open && !byId('detailDialog').open
    && byId('orderForm').dataset.editId === targetId
    && byId('customer').value === customer
    && byId('formHeading').textContent === '编辑订单';
  if (!verifyReady()) { reject(new Error('edit dialog was not ready synchronously after click')); return; }
  const dialogMs = performance.now() - startedAt;
  requestAnimationFrame(() => {
    const raf1Ms = performance.now() - startedAt;
    requestAnimationFrame(async () => {
      const doneAt = performance.now();
      const ms = doneAt - startedAt;
      await new Promise(resolveTimer => setTimeout(resolveTimer, 0));
      const longAnimationFrames = (window.__r503Loaf || [])
        .filter(entry => entry.startTime >= startedAt - 1)
        .map(entry => ({
          atMs: entry.startTime - startedAt,
          durationMs: entry.duration,
          blockingMs: entry.blockingDuration,
          renderStartMs: entry.renderStart >= 0 ? entry.renderStart - startedAt : null,
          styleLayoutStartMs: entry.styleAndLayoutStart >= 0 ? entry.styleAndLayoutStart - startedAt : null,
          scriptMs: (entry.scripts || []).reduce((sum, script) => sum + Number(script.duration || 0), 0),
          scripts: (entry.scripts || []).slice(0, 8).map(script => ({
            atMs: script.startTime - startedAt,
            durationMs: script.duration,
            invoker: script.invoker,
            sourceURL: script.sourceURL,
            sourceFunctionName: script.sourceFunctionName,
          })),
        }));
      resolve({
        ms,
        checkpoints: { dialogMs, raf1Ms, raf2Ms: ms },
        info: {
          dispatchMs,
          dialogMs,
          raf1WaitMs: raf1Ms - dialogMs,
          frameGapMs: ms - raf1Ms,
          longAnimationFrames,
        },
      });
    });
  });
}), actionArgs);

const runEditSample = async (variantPage, withMetrics) => {
  await prepareEditPage(variantPage);
  const before = withMetrics ? await getPerformanceMetrics(variantPage.cdp) : null;
  const action = await readEditProbe(variantPage);
  const after = withMetrics ? await getPerformanceMetrics(variantPage.cdp) : null;
  return { ...action, cdp: withMetrics ? metricDiff(before, after) : null };
};

const values = (samples, selector) => samples.map(selector);
const nearestP95 = list => {
  const sorted = list.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1))] : null;
};
const summarizeSeries = samples => {
  const selectors = {
    ms: sample => sample.ms,
    dispatchMs: sample => sample.info.dispatchMs,
    raf1WaitMs: sample => sample.info.raf1WaitMs,
    frameGapMs: sample => sample.info.frameGapMs,
    taskMs: sample => sample.cdp.taskMs,
    scriptMs: sample => sample.cdp.scriptMs,
    layoutMs: sample => sample.cdp.layoutMs,
    styleMs: sample => sample.cdp.styleMs,
    otherTaskMs: sample => sample.cdp.otherTaskMs,
    layoutCount: sample => sample.cdp.layoutCount,
    styleCount: sample => sample.cdp.styleCount,
    loafDurationMs: sample => sample.info.longAnimationFrames.reduce((sum, frame) => sum + frame.durationMs, 0),
    loafStyleLayoutMs: sample => sample.info.longAnimationFrames.reduce((sum, frame) => sum + Math.max(0, (frame.styleLayoutStartMs || 0)), 0),
  };
  const summary = {};
  for (const [name, selector] of Object.entries(selectors)) {
    const sampleValues = values(samples, selector);
    summary[name] = {
      median: Math.round(median(sampleValues) * 100) / 100,
      p95: Math.round(nearestP95(sampleValues) * 100) / 100,
      min: Math.round(Math.min(...sampleValues) * 100) / 100,
      max: Math.round(Math.max(...sampleValues) * 100) / 100,
    };
  }
  return summary;
};

const outputArg = process.argv.slice(2).find(arg => arg.startsWith('--out='));
const outputPath = outputArg ? resolve(outputArg.slice('--out='.length)) : resolve(root, 'output/round5-edit-tail-alternating.json');
const blocksArg = process.argv.slice(2).find(arg => arg.startsWith('--blocks='));
const startedAt = new Date().toISOString();
const browser = await chromium.launch({ executablePath: edgePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
let variants = null;
try {
  let output;
  if (blocksArg) {
    if (blocksArg !== '--blocks=4') throw new Error('Only --blocks=4 is supported so the balanced ABBA sequence remains explicit');
    // Four isolated 20-sample blocks per version, never two test pages open together.
    // The eight block order is balanced and alternates versions: A B B A B A A B.
    const blockOrder = ['before', 'current', 'current', 'before', 'current', 'before', 'before', 'current'];
    const result = {
      before: { cold: null, coldByBlock: [], samples: [], blocks: [] },
      current: { cold: null, coldByBlock: [], samples: [], blocks: [] },
    };
    const externalRequests = { before: [], current: [] };
    const loafSupport = {};
    for (const [blockIndex, variant] of blockOrder.entries()) {
      const opened = await setupVariantPage(browser, variant);
      externalRequests[variant].push(...opened.externalRequests);
      loafSupport[variant] = opened.loafSupported;
      try {
        const cold = await runEditSample(opened, true);
        result[variant].coldByBlock.push(cold);
        if (!result[variant].cold) result[variant].cold = cold;
        for (let warmup = 0; warmup < WARMUP_COUNT; warmup += 1) await runEditSample(opened, false);
        const blockSamples = [];
        for (let sampleIndex = 0; sampleIndex < SAMPLE_COUNT; sampleIndex += 1) {
          const sample = { blockIndex, sampleIndex, ...await runEditSample(opened, true) };
          blockSamples.push(sample);
          result[variant].samples.push(sample);
        }
        result[variant].blocks.push({
          blockIndex,
          variant,
          sampleCount: blockSamples.length,
          medianMs: Math.round(median(blockSamples.map(sample => sample.ms)) * 10) / 10,
          p95Ms: Math.round(nearestP95(blockSamples.map(sample => sample.ms)) * 10) / 10,
          maxMs: Math.round(Math.max(...blockSamples.map(sample => sample.ms)) * 10) / 10,
        });
      } finally {
        await opened.context.close();
      }
    }
    output = {
      meta: {
        script: 'scripts/benchmark-round5-edit-tail.mjs',
        mode: 'isolated-alternating-blocks',
        startedAt,
        finishedAt: new Date().toISOString(),
        config,
        targetId: target.id,
        sampleCountPerVariant: SAMPLE_COUNT * 4,
        sampleCountPerBlock: SAMPLE_COUNT,
        warmupCountPerBlock: WARMUP_COUNT,
        blockOrder,
        order: 'Exactly one version page is open at a time. Eight blocks (four per variant) alternate in balanced order A B B A B A A B; each block runs one cold sample, two unrecorded warmups and 20 recorded samples.',
        method: 'Same Edge headless, fixed viewport/Date, synthetic 1201-order mock backend, external requests aborted. Only app.js differs between variants; shared modules/assets stay current. Each edit click starts before the real edit button click; dispatchMs is synchronous click handling, raf1WaitMs is until the first animation frame, frameGapMs is until the second animation frame. CDP Performance metrics are sampled immediately around each measured action and converted from seconds to ms; otherTaskMs is task time not attributed to script/layout/style.',
        beforeAppPath,
        beforeAppSha256: beforeAppHash,
        currentAppSha256: currentAppHash,
        loafSupported: loafSupport,
        externalRequests,
      },
      results: {
        before: { cold: result.before.cold, coldByBlock: result.before.coldByBlock, blocks: result.before.blocks, samples: result.before.samples, summary: summarizeSeries(result.before.samples) },
        current: { cold: result.current.cold, coldByBlock: result.current.coldByBlock, blocks: result.current.blocks, samples: result.current.samples, summary: summarizeSeries(result.current.samples) },
      },
    };
  } else {
    // Exploratory paired mode: both versions stay open and samples alternate within each pair.
    variants = {
      before: await setupVariantPage(browser, 'before'),
      current: await setupVariantPage(browser, 'current'),
    };
    const result = { before: { cold: null, samples: [] }, current: { cold: null, samples: [] } };
    for (const variant of ['before', 'current']) result[variant].cold = await runEditSample(variants[variant], true);
    for (let warmup = 0; warmup < WARMUP_COUNT; warmup += 1) {
      for (const variant of ['before', 'current']) await runEditSample(variants[variant], false);
    }
    for (let pairIndex = 0; pairIndex < SAMPLE_COUNT; pairIndex += 1) {
      const order = pairIndex % 2 === 0 ? ['before', 'current'] : ['current', 'before'];
      for (const [position, variant] of order.entries()) {
        const sample = await runEditSample(variants[variant], true);
        result[variant].samples.push({ pairIndex, position, ...sample });
      }
    }
    output = {
      meta: {
        script: 'scripts/benchmark-round5-edit-tail.mjs',
        mode: 'paired-open-exploratory',
        startedAt,
        finishedAt: new Date().toISOString(),
        config,
        targetId: target.id,
        sampleCountPerVariant: SAMPLE_COUNT,
        warmupCountPerVariant: WARMUP_COUNT,
        order: 'Both variants stay open. Each measured pair alternates order ABBA...; cold and two unrecorded warmups run for each variant first.',
        method: 'Same Edge headless, fixed viewport/Date, synthetic 1201-order mock backend, external requests aborted. Each edit click starts before the real edit button click; dispatchMs is synchronous click handling, raf1WaitMs is until the first animation frame, frameGapMs is until the second animation frame. CDP Performance metrics are sampled immediately around each measured action and converted from seconds to ms; otherTaskMs is task time not attributed to script/layout/style.',
        beforeAppPath,
        beforeAppSha256: beforeAppHash,
        currentAppSha256: currentAppHash,
        loafSupported: Object.fromEntries(Object.entries(variants).map(([name, item]) => [name, item.loafSupported])),
        externalRequests: Object.fromEntries(Object.entries(variants).map(([name, item]) => [name, item.externalRequests])),
      },
      results: {
        before: { ...result.before, summary: summarizeSeries(result.before.samples) },
        current: { ...result.current, summary: summarizeSeries(result.current.samples) },
      },
    };
  }
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(output, null, 2));
  for (const variant of ['before', 'current']) {
    const summary = output.results[variant].summary;
    console.log(`\n== ${variant} (${output.meta.sampleCountPerVariant} samples, ${output.meta.mode}) ==`);
    console.log(`  total ms: median=${summary.ms.median} p95=${summary.ms.p95} range=${summary.ms.min}-${summary.ms.max}`);
    console.log(`  dispatch ms: median=${summary.dispatchMs.median} p95=${summary.dispatchMs.p95}; first-frame wait ms: median=${summary.raf1WaitMs.median} p95=${summary.raf1WaitMs.p95}; frame gap ms: median=${summary.frameGapMs.median} p95=${summary.frameGapMs.p95}`);
    console.log(`  CDP task ms: median=${summary.taskMs.median} p95=${summary.taskMs.p95}; script=${summary.scriptMs.median}; layout=${summary.layoutMs.median}; style=${summary.styleMs.median}; other=${summary.otherTaskMs.median}`);
    if (output.results[variant].blocks) console.log(`  blocks: ${output.results[variant].blocks.map(block => `${block.medianMs}/${block.p95Ms}`).join(' | ')}`);
  }
  console.log(`\nRaw results written to ${outputPath}`);
} finally {
  if (variants) for (const item of Object.values(variants)) await item.context.close();
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
