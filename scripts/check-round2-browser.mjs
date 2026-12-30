import { checkJournal } from './check-journal.mjs';
import { checkRound6Stage1 } from './check-round6-stage1.mjs';
import { checkRound6Stage2 } from './check-round6-stage2.mjs';
import { checkRound6Stage2Visual } from './check-round6-stage2-visual.mjs';
import { checkRound6Stage3 } from './check-round6-stage3.mjs';
import { checkRound6Stage4, checkRound6Stage4Visual } from './check-round6-stage4.mjs';
import { checkRound6ReworkCritical } from './check-round6-rework-critical.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(root, 'public');
const fixturePath = resolve(root, 'tests/fixtures/round2-import.xlsx');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SUPABASE_URL = 'https://onomizgpzhqrmiuqeikf.supabase.co';
const features = [
  'dashboard.view', 'orders.view', 'orders.edit', 'orders.import', 'orders.delete',
  'ledger.view', 'ledger.record', 'ledger.adjust', 'other_income.manage',
  'quality.view', 'ai.use', 'settings.manage',
];
const now = new Date().toISOString();
const USER_A = {
  id: 'f0000000-0000-4000-8000-000000000001',
  email: 'e2e-synthetic-a@example.test',
  name: 'E2E 合成账号 A',
  token: 'e2e-access-token-a',
  refreshToken: 'e2e-refresh-token-a',
};
const USER_B = {
  id: 'f0000000-0000-4000-8000-000000000002',
  email: 'e2e-synthetic-b@example.test',
  name: 'E2E 合成账号 B',
  token: 'e2e-access-token-b',
  refreshToken: 'e2e-refresh-token-b',
};
const USERS = [USER_A, USER_B];

// 北京时间 2026-12-31 23:59。测试在关键操作之间推进这个固定时钟。
const T0 = Date.parse('2026-12-31T15:59:00.000Z');
const T1 = Date.parse('2026-12-31T16:01:00.000Z'); // 2027-01-01 00:01
const T2 = Date.parse('2027-01-01T15:59:00.000Z'); // 2027-01-01 23:59
const T3 = Date.parse('2027-01-01T16:01:00.000Z'); // 2027-01-02 00:01
const T4 = Date.parse('2027-01-02T15:59:00.000Z'); // 2027-01-02 23:59
const T5 = Date.parse('2027-01-02T16:01:00.000Z'); // 2027-01-03 00:01
const T6 = Date.parse('2027-01-31T15:59:00.000Z'); // 2027-01-31 23:59
const T7 = Date.parse('2027-01-31T16:01:00.000Z'); // 2027-02-01 00:01
let fakeNowMs = T0;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  'access-control-expose-headers': 'content-range',
};
const TEST_IMAGE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const fulfillTestImage = async (route, url) => {
  if (!/^https:\/\/(image-cdn\.rollinggo\.(?:cn|ai)|images\.example\.test)\//i.test(url)) return false;
  if (url.includes('broken')) return route.fulfill({ status: 403, contentType: 'text/plain', body: 'forbidden' }).then(() => true);
  return route.fulfill({ status: 200, contentType: 'image/png', body: TEST_IMAGE_PNG }).then(() => true);
};

function baseOrder(id, code, overrides = {}) {
  return {
    id,
    user_id: USER_A.id,
    order_code: code,
    type: 'hotel',
    customer: '合成客户',
    booker: '测试员',
    order_date: '2026-12-01',
    service_date: '2026-12-02',
    location: '广州',
    supplier: '测试酒店',
    product: '测试房型',
    rooms: 1,
    nights: 1,
    tickets: 0,
    confirmation: `CONF-${id}`,
    gmv: 100,
    cost: 80,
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
    created_at: now,
    updated_at: now,
    version: 0,
    ...overrides,
  };
}

const state = {
  orders: [
    baseOrder('HT-E2E-EDIT', 'ORD-E2E-EDIT', { received: 100, gmv: 100 }),
    baseOrder('HT-E2E-PAY', 'ORD-E2E-PAY', {
      order_date: '2025-01-01',
      service_date: '2025-01-02',
      gmv: 100,
      cost: 80,
      received: 0,
      payment_status: 'unpaid',
      customer_payment_status: 'unpaid',
      supplier_paid: 0,
      supplier_payment_status: 'unpaid',
    }),
    baseOrder('HT-E2E-COMM', 'ORD-E2E-COMM', {
      order_date: '2024-12-31',
      service_date: '2025-01-05',
      settlement_mode: 'guest_pay_commission',
      gmv: 300,
      cost: 0,
      received: 0,
      payment_status: 'not_applicable',
      customer_payment_status: 'not_applicable',
      supplier_paid: 0,
      supplier_payment_status: 'not_required',
      commission_expected: 300,
      commission_received: 0,
      commission_status: 'pending',
    }),
    baseOrder('HT-B-ONLY', 'ORD-B-ONLY', {
      user_id: USER_B.id,
      customer: 'B 账号专属客户',
      order_date: '2027-01-02',
      service_date: '2027-01-03',
    }),
  ],
  ledger: [],
  otherIncome: [],
  importBatches: [],
  commitFailures: 1,
  commitCalls: [],
  saveCalls: [],
  rpcNames: [],
  failNextSave: false,
  holdImportBatchLookup: false,
  batchLookupStarted: 0,
  releaseBatchLookups: [],
  rowCap: Number.POSITIVE_INFINITY,
  failOrdersForCursor: false,
  failNextOrdersLoad: false,
  holdLedgerResponses: false,
  heldLedgerRequests: [],
  holdSingleSelect: false,
  heldSingleSelectRequests: [],
  holdSingleSelectResponse: false,
  heldSingleSelectResponses: [],
  singleSelectCompleted: 0,
  failSingleSelectOnce: [],
  responseCounts: { orders: 0, other_income: 0, ledger_transactions: 0 },
};

const jsonHeaders = { ...CORS, 'content-type': 'application/json' };
const fulfillJson = (route, body, status = 200) => route.fulfill({
  status,
  headers: jsonHeaders,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const postgrestError = (route, message, code = 'XX000', status = 400) => fulfillJson(route, {
  code,
  message,
  details: null,
  hint: null,
}, status);

function tokenUser(request) {
  const auth = String(request.headers().authorization || '');
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  return USERS.find(user => user.token === token) || null;
}

function sessionFor(user) {
  return {
    access_token: user.token,
    token_type: 'bearer',
    expires_in: 2592000,
    expires_at: Math.floor(fakeNowMs / 1000) + 2592000,
    refresh_token: user.refreshToken,
    user: { id: user.id, email: user.email, aud: 'authenticated', role: 'authenticated' },
  };
}

function filteredRows(table, searchParams, userId) {
  let rows;
  if (table === 'orders') rows = state.orders;
  else if (table === 'ledger_transactions') rows = state.ledger;
  else if (table === 'profiles') rows = USERS.map(user => ({
    user_id: user.id,
    email: user.email,
    display_name: user.name,
    role: 'user',
    account_status: 'approved',
    approved_at: now,
    approved_by: null,
    rejected_reason: '',
    created_at: now,
    updated_at: now,
  }));
  else if (table === 'user_feature_permissions') rows = USERS.flatMap(user => features.map(feature_key => ({ user_id: user.id, feature_key, enabled: true })));
  else if (table === 'import_batches') rows = state.importBatches;
  else if (table === 'quality_issue_actions') rows = [];
  else if (table === 'other_income') rows = state.otherIncome;
  else rows = [];
  // 模拟 RLS：除 auth 用户资料外，所有业务行都必须属于当前 token 对应的账号。
  rows = rows.filter(row => !('user_id' in row) || String(row.user_id) === String(userId));
  for (const [key, value] of searchParams.entries()) {
    if (['select', 'order', 'limit', 'offset', 'columns'].includes(key)) continue;
    if (value.startsWith('eq.')) {
      const wanted = value.slice(3);
      rows = rows.filter(row => String(row[key] ?? '') === wanted);
    } else if (value.startsWith('neq.')) {
      const wanted = value.slice(4);
      rows = rows.filter(row => String(row[key] ?? '') !== wanted);
    } else if (value.startsWith('gt.')) {
      const wanted = value.slice(3);
      rows = rows.filter(row => String(row[key] ?? '') > wanted);
    } else if (value.startsWith('gte.')) {
      const wanted = value.slice(4);
      rows = rows.filter(row => String(row[key] ?? '') >= wanted);
    } else if (value.startsWith('lt.')) {
      const wanted = value.slice(3);
      rows = rows.filter(row => String(row[key] ?? '') < wanted);
    } else if (value.startsWith('lte.')) {
      const wanted = value.slice(4);
      rows = rows.filter(row => String(row[key] ?? '') <= wanted);
    }
  }
  const orderSpecs = searchParams.getAll('order')
    .flatMap(value => value.split(','))
    .map(value => {
      const [column, direction = 'asc'] = value.split('.');
      return { column, ascending: direction !== 'desc' };
    })
    .filter(spec => spec.column);
  if (orderSpecs.length) {
    rows = rows.slice().sort((left, right) => {
      for (const spec of orderSpecs) {
        const a = String(left[spec.column] ?? '');
        const b = String(right[spec.column] ?? '');
        if (a === b) continue;
        const order = a < b ? -1 : 1;
        return spec.ascending ? order : -order;
      }
      return 0;
    });
  }
  return rows;
}

function updateOrderFromRpc(body, userId) {
  if (state.failNextSave) {
    state.failNextSave = false;
    return { error: ['XX000', '模拟保存失败', 500] };
  }
  const incoming = body.p_order || {};
  const index = state.orders.findIndex(order => order.id === incoming.id && String(order.user_id) === String(userId));
  const existing = index >= 0 ? state.orders[index] : null;
  if (existing && Number(body.p_expected_version) !== Number(existing.version)) {
    return { error: ['40001', '订单已被其他设备修改，请刷新后重试', 400] };
  }
  if (!existing && body.p_expected_version !== null && body.p_expected_version !== undefined) {
    return { error: ['40001', '订单不存在或已被删除，请刷新后重试', 400] };
  }
  if (existing && Number(incoming.received || 0) < Number(existing.received || 0)) {
    return { error: ['22000', '普通订单保存不能减少已登记的收付款事实', 400] };
  }
  const oldValue = existing || {};
  const facts = [
    ['customer_receipt', Number(incoming.received || 0) - Number(oldValue.received || 0), 1],
    ['supplier_payment', -(Number(incoming.supplier_paid || 0) - Number(oldValue.supplier_paid || 0)), -1],
    ['commission_receipt', Number(incoming.commission_received || 0) - Number(oldValue.commission_received || 0), 1],
    ['direct_cost', -(Number(incoming.direct_cost || 0) - Number(oldValue.direct_cost || 0)), -1],
  ].filter(([, delta]) => delta !== 0);
  for (const [kind] of facts) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.p_financial_dates?.[kind] || ''))) {
      return { error: ['22023', `缺少资金发生日期：${kind}`, 400] };
    }
  }
  const next = {
    ...(existing || baseOrder(incoming.id, incoming.order_code || incoming.id, { user_id: userId })),
    ...incoming,
    user_id: userId,
    id: incoming.id,
    version: existing ? Number(existing.version) + 1 : 0,
    updated_at: new Date(fakeNowMs).toISOString(),
  };
  if (index >= 0) state.orders[index] = next;
  else state.orders.push(next);
  for (const [kind, delta] of facts) {
    state.ledger.push({
      id: `ledger-${state.ledger.length + 1}`,
      user_id: userId,
      order_id: incoming.id,
      kind,
      amount: delta,
      occurred_at: body.p_financial_dates[kind],
      note: `E2E ${kind}`,
      source: 'manual',
    });
  }
  return { result: {
    status: 'saved',
    order_id: incoming.id,
    version: next.version,
    ledger_inserted: facts.length,
    ledger_reused: 0,
    draft_applied: false,
  } };
}

async function mockSupabase(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() === 'OPTIONS') {
    return route.fulfill({
      status: 204,
      headers: {
        ...CORS,
        'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*',
      },
      body: '',
    });
  }
  if (url.pathname === '/auth/v1/token') {
    const body = request.postData() ? JSON.parse(request.postData()) : {};
    const grant = url.searchParams.get('grant_type');
    const user = grant === 'refresh_token'
      ? USERS.find(item => item.refreshToken === body.refresh_token)
      : USERS.find(item => item.email === body.email);
    if (!user) return fulfillJson(route, { error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
    return fulfillJson(route, sessionFor(user));
  }
  if (url.pathname === '/auth/v1/user') {
    const user = tokenUser(request);
    if (!user) return fulfillJson(route, { error: 'invalid_token', error_description: 'Invalid token' }, 401);
    return fulfillJson(route, { id: user.id, email: user.email, aud: 'authenticated', role: 'authenticated' });
  }
  if (url.pathname === '/auth/v1/logout') {
    return route.fulfill({ status: 204, headers: CORS, body: '' });
  }
  const userId = tokenUser(request)?.id || null;
  if (url.pathname.startsWith('/rest/v1/rpc/')) {
    const name = url.pathname.split('/').pop();
    state.rpcNames.push(name);
    const body = request.postData() ? JSON.parse(request.postData()) : {};
    if (!userId) return postgrestError(route, '未登录或会话已失效', 'PGRST301', 401);
    if (name === 'has_feature') {
      return fulfillJson(route, features.includes(body.required_feature));
    }
    if (name === 'save_order_with_ledger') {
      state.saveCalls.push(JSON.parse(JSON.stringify(body)));
      const outcome = updateOrderFromRpc(body, userId);
      if (outcome.error) return postgrestError(route, outcome.error[1], outcome.error[0], outcome.error[2]);
      return fulfillJson(route, outcome.result);
    }
    if (name === 'commit_import_batch') {
      state.commitCalls.push(JSON.parse(JSON.stringify(body)));
      if (state.commitFailures > 0) {
        state.commitFailures -= 1;
        return postgrestError(route, '模拟导入事务失败', 'XX000', 500);
      }
      const batch = body.p_batch || {};
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(batch.financial_date || ''))) {
        return postgrestError(route, '导入批次缺少明确的资金发生日期', '22023', 400);
      }
      const orders = Array.isArray(body.p_orders) ? body.p_orders : [];
      for (const order of orders) {
        state.orders.push({
          ...baseOrder(order.id, order.order_code || order.id, { user_id: userId }),
          ...order,
          user_id: userId,
          import_batch_id: batch.id,
          source_row: order.source_row,
          version: 0,
        });
        if (Number(order.received || 0) > 0) {
          state.ledger.push({
            id: `import-ledger-${state.ledger.length + 1}`,
            user_id: userId,
            order_id: order.id,
            kind: 'customer_receipt',
            amount: order.received,
            occurred_at: batch.financial_date,
            note: 'E2E import receipt',
            source: 'import',
          });
        }
      }
      state.importBatches.push({
        id: batch.id,
        user_id: userId,
        status: 'active',
        file_name: batch.file_name,
        file_fingerprint: batch.file_fingerprint,
        created_at: new Date(fakeNowMs).toISOString(),
      });
      return fulfillJson(route, {
        status: 'committed',
        batch_id: batch.id,
        order_count: orders.length,
        ledger_count: orders.filter(order => Number(order.received || 0) > 0).length,
      });
    }
    return postgrestError(route, `Unsupported RPC in E2E mock: ${name}`, 'PGRST202', 404);
  }
  if (url.pathname.startsWith('/rest/v1/')) {
    const table = url.pathname.slice('/rest/v1/'.length);
    if (['assistant_conversations', 'assistant_messages', 'assistant_context', 'assistant_runs', 'assistant_tool_calls', 'assistant_pending_actions', 'assistant_knowledge', 'assistant_memories', 'order_intake_drafts', 'ai_settings'].includes(table)) {
      return postgrestError(route, `Could not find table ${table}`, 'PGRST205', 404);
    }
    if (request.method() !== 'GET') {
      return postgrestError(route, `Unsupported direct write in E2E mock: ${table}`, '42501', 403);
    }
    if (table === 'import_batches' && state.holdImportBatchLookup) {
      state.batchLookupStarted += 1;
      await new Promise(resolveLookup => state.releaseBatchLookups.push(resolveLookup));
    }
    if (!userId) return postgrestError(route, '未登录或会话已失效', 'PGRST301', 401);
    const idQuery = String(url.searchParams.get('id') || '');
    const singleObjectRequest = ['orders', 'other_income', 'ledger_transactions'].includes(table)
      && idQuery.startsWith('eq.');
    const singleObjectId = idQuery.slice(3);
    if (singleObjectRequest && state.failSingleSelectOnce.includes(singleObjectId)) {
      state.failSingleSelectOnce = state.failSingleSelectOnce.filter(id => id !== singleObjectId);
      return postgrestError(route, '模拟删除状态确认失败', 'XX000', 500);
    }
    if (singleObjectRequest && state.holdSingleSelect) {
      await new Promise(resolveHold => state.heldSingleSelectRequests.push(resolveHold));
    }
    if (table === 'orders' && state.failNextOrdersLoad) {
      state.failNextOrdersLoad = false;
      return postgrestError(route, '模拟整表刷新失败', 'XX000', 500);
    }
    if (table === 'orders' && state.failOrdersForCursor && String(url.searchParams.get('id') || '').startsWith('gt.')) {
      return postgrestError(route, '模拟订单分页读取失败', 'XX000', 500);
    }
    const matching = filteredRows(table, url.searchParams, userId);
    const total = matching.length;
    const offset = Number(url.searchParams.get('offset') || 0);
    const requestedLimit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : total;
    const rows = matching.slice(offset, offset + Math.max(0, Math.min(requestedLimit, state.rowCap)));
    const contentRange = rows.length ? `${offset}-${offset + rows.length - 1}/${total}` : `*/${total}`;
    const responseHeaders = { ...jsonHeaders, 'content-range': contentRange };
    const accept = String(request.headers().accept || '');
    if (table === 'ledger_transactions' && state.holdLedgerResponses) {
      await new Promise(resolveHold => state.heldLedgerRequests.push(resolveHold));
    }
    const respond = async payload => {
      if (singleObjectRequest && state.holdSingleSelectResponse) {
        await new Promise(resolveHold => state.heldSingleSelectResponses.push({ resolve: resolveHold, table, id: singleObjectId, payload }));
      }
      await route.fulfill({ status: 200, headers: responseHeaders, body: JSON.stringify(payload) });
      if (Object.prototype.hasOwnProperty.call(state.responseCounts, table)) state.responseCounts[table] += 1;
      if (singleObjectRequest) state.singleSelectCompleted += 1;
    };
    if (accept.includes('application/vnd.pgrst.object+json')) {
      return respond(rows[0] || null);
    }
    return respond(rows);
  }
  return postgrestError(route, `Unsupported E2E request: ${url.pathname}`, 'PGRST000', 404);
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};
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
  if (await fulfillTestImage(route, url)) return;
  return route.abort();
});
if (typeof context.routeWebSocket === 'function') {
  await context.routeWebSocket(/\/realtime\/v1\/websocket/, webSocket => {
    webSocket.onMessage(() => {});
  });
}
const page = await context.newPage();
await page.clock.install({ time: new Date(fakeNowMs) });
await page.clock.setFixedTime(new Date(fakeNowMs));
const dialogs = [];
const promptQueue = [];
page.on('dialog', async dialog => {
  dialogs.push({ type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() });
  if (dialog.type() === 'prompt') await dialog.accept(promptQueue.shift() ?? dialog.defaultValue());
  else await dialog.accept();
});
const waitUntil = async (predicate, timeout = 15000, label = 'condition') => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await new Promise(resolveTimer => setTimeout(resolveTimer, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
};
const setClock = async (timeMs, label) => {
  fakeNowMs = timeMs;
  await page.clock.setFixedTime(new Date(timeMs));
  console.log(`Clock -> ${label}`);
};
const login = async (user, label) => {
  await page.waitForSelector('#authEmail', { state: 'visible' });
  await page.fill('#authEmail', user.email);
  await page.fill('#authPassword', 'synthetic-password');
  await page.click('#authSubmit');
  await waitUntil(async () => ((await page.locator('#currentUserEmail').textContent()) || '').includes(user.email), 20000, `${label} login`);
  await waitUntil(async () => ((await page.locator('#cloudStatus').textContent()) || '').includes('云端数据'), 20000, `${label} cloud data`);
  if(label==='account A') await checkJournal(page);
  await page.click('[data-view="dashboard"]');
};
const signOut = async label => {
  await page.click('#journalAccount');
  await page.click('#signOut');
  await waitUntil(async () => await page.locator('#authEmail').isVisible(), 15000, `login form after ${label} sign out`);
};
const openIsolatedPage = async (clockMs = T0) => {
  const isolatedContext = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await isolatedContext.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith(baseUrl)) return route.continue();
    if (url.startsWith(SUPABASE_URL)) return mockSupabase(route);
    if (await fulfillTestImage(route, url)) return;
    return route.abort();
  });
  if (typeof isolatedContext.routeWebSocket === 'function') {
    await isolatedContext.routeWebSocket(/\/realtime\/v1\/websocket/, webSocket => {
      webSocket.onMessage(() => {});
    });
  }
  const isolatedPage = await isolatedContext.newPage();
  await isolatedPage.clock.install({ time: new Date(clockMs) });
  await isolatedPage.clock.setFixedTime(new Date(clockMs));
  const isolatedDialogs = [];
  isolatedPage.on('dialog', async dialog => {
    isolatedDialogs.push({ type: dialog.type(), message: dialog.message() });
    await dialog.accept();
  });
  return { isolatedContext, isolatedPage, isolatedDialogs };
};
const loginIsolated = async (targetPage, user, label) => {
  await targetPage.waitForSelector('#authEmail', { state: 'visible' });
  await targetPage.fill('#authEmail', user.email);
  await targetPage.fill('#authPassword', 'synthetic-password');
  await targetPage.click('#authSubmit');
  await waitUntil(async () => ((await targetPage.locator('#currentUserEmail').textContent()) || '').includes(user.email), 20000, `${label} login`);
  await waitUntil(async () => ((await targetPage.locator('#cloudStatus').textContent()) || '').includes('云端数据'), 20000, `${label} cloud data`);
  await targetPage.click('[data-view="dashboard"]');
};
const waitDashboardSettled = async (targetPage, expected, label = 'dashboard') => {
  // The browser regression uses Playwright's fake clock for deterministic Beijing dates.
  // Advance that virtual clock past the existing 760 ms KPI count-up; this is not a
  // wall-clock sleep and still waits on the actual displayed target values below.
  await targetPage.clock.runFor(900);
  const expectedNetText = expected.expectedNetText ?? expected.netText;
  const expectedMetaText = expected.expectedMetaText ?? expected.metaText;
  let lastActual = null;
  try {
    await waitUntil(async () => {
      lastActual = await targetPage.evaluate(() => ({
        netText: byId('heroGmv').textContent.trim(),
        metaText: byId('heroMeta').textContent.trim(),
      }));
      return lastActual.netText === expectedNetText && lastActual.metaText === expectedMetaText;
    }, 8000, label);
  } catch (error) {
    throw new Error(`${label} KPI display did not settle: actual=${JSON.stringify(lastActual)} expected=${JSON.stringify({ netText: expectedNetText, metaText: expectedMetaText })}`, { cause: error });
  }
};

await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
await login(USER_A, 'account A');
await waitUntil(async () => await page.evaluate(() => Boolean(window.echarts)), 15000, 'lazy ECharts runtime');
assert.equal(await page.locator('script[data-vendor="echarts"]').count(), 1, 'ECharts must be inserted once on first dashboard use');
assert.ok(await page.locator('#trendChart canvas').count() > 0, 'the dashboard chart must render after lazy ECharts loading');
// A chart's intrinsic size must not leave a blank strip beside the report grid.
const originalViewport = page.viewportSize();
await page.setViewportSize({width:1920,height:1080});
const reportWidths = await page.evaluate(() => {
  const right = selector => document.querySelector(selector).getBoundingClientRect().right;
  const queue = document.getElementById('actionQueue');
  const css = getComputedStyle(queue);
  return {
    trend: right('.dashboard-trend-panel'),
    tasks: right('.action-panel'),
    ranking: right('.bubble-panel'),
    inner: queue.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
    rows: [...queue.querySelectorAll('.action-row')].map(row => row.offsetWidth),
  };
});
assert.ok(Math.abs(reportWidths.tasks-reportWidths.trend)<1 && Math.abs(reportWidths.ranking-reportWidths.trend)<1,
  'task and ranking panels must align with the trend on wide desktops');
assert.ok(reportWidths.rows.length && reportWidths.rows.every(width=>Math.abs(width-reportWidths.inner)<=1),
  'every task button must fill the available row regardless of text length');
await page.setViewportSize(originalViewport);
assert.equal(await page.locator('script[data-vendor="xlsx"]').count(), 0, 'XLSX must not load before the first import');
assert.equal(await page.locator('script[data-vendor="mammoth"]').count(), 0, 'Mammoth must not load before the first Word import');
await page.click('[data-view="orders"]');
await page.waitForSelector('[data-open-order="HT-E2E-PAY"]:visible');
assert.equal(await page.locator('[data-open-order="HT-B-ONLY"]:visible').count(), 0, 'account A must not see account B orders');
assert.equal(await page.inputValue('#periodMonth'), '2026-12', 'the dashboard month must start from the initial Beijing month');
await page.click('[data-view="dashboard"]');
await page.click('[data-view="orders"]');

// R5-01. With no business writes or realtime events, re-entering the dashboard after the
// Beijing date changes must invalidate date-dependent dashboard content exactly once.
{
  const { isolatedContext: dateContext, isolatedPage: datePage, isolatedDialogs: dateDialogs } = await openIsolatedPage(T0);
  const readDateProbe = () => datePage.evaluate(() => {
    const snapshot = dashboardSnapshot(dashboardPeriodWindow());
    const period = byId('periodSelect').value;
    const month = byId('periodMonth').value;
    const periodLabel = period === 'all' ? '全部数据' : period === 'current' ? '本月' : month ? `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月` : '指定月份';
    return {
      today: chinaToday(),
      period,
      month,
      title: byId('heroPeriodLabel').textContent,
      netText: byId('heroGmv').textContent,
      metaText: byId('heroMeta').textContent,
      expectedTitle: `${periodLabel}综合净收益`,
      expectedNetText: compactCurrency(snapshot.net),
      expectedMetaText: `订单业务利润 ${compactCurrency(snapshot.orderProfit)} · 其它收入净额 ${compactCurrency(snapshot.otherNet)} · ${snapshot.orders.length} 笔订单 / ${snapshot.incomes.length} 笔其它收入`,
      expectedOrderIds: snapshot.orders.map(order => order.id),
      expectedOrderCount: snapshot.orders.length,
      expectedNet: snapshot.net,
      expectedOrderProfit: snapshot.orderProfit,
      expectedIncomeCount: snapshot.incomes.length,
      dashboardRenders: viewRender.state().renderCounts.dashboard || 0,
      activeView,
    };
  });
  const assertDateDashboard = (probe, label) => {
    assert.equal(probe.activeView, 'dashboard', `${label}: active view must be dashboard`);
    assert.equal(probe.title, probe.expectedTitle, `${label}: dashboard period label must match the selected window`);
    assert.equal(probe.metaText, probe.expectedMetaText, `${label}: dashboard order/income counts and profit must match current data`);
    assert.equal(probe.netText, probe.expectedNetText, `${label}: dashboard net amount must match current data`);
  };
  const settleDateDashboard = async label => {
    const probe = await readDateProbe();
    await waitDashboardSettled(datePage, probe, label);
    return readDateProbe();
  };
  const waitDateProbe = async (predicate, label) => {
    let lastProbe = null;
    try {
      await waitUntil(async () => {
        lastProbe = await readDateProbe();
        return predicate(lastProbe);
      }, 15000, label);
    } catch (error) {
      throw new Error(`${label}: last dashboard probe=${JSON.stringify(lastProbe)}`, { cause: error });
    }
  };
  const setDatePageClock = async (timeMs, label) => {
    await datePage.clock.setFixedTime(new Date(timeMs));
    console.log(`Clock -> ${label}`);
  };
  try {
    await datePage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await loginIsolated(datePage, USER_A, 'R5-01 isolated account A');
    await waitUntil(async () => await datePage.evaluate(() => Boolean(window.echarts)), 15000, 'R5-01 ECharts runtime');
    await waitUntil(async () => {
      const probe = await readDateProbe();
      return probe.today === '2026-12-31' && probe.month === '2026-12' && probe.metaText === probe.expectedMetaText;
    }, 15000, 'R5-01 initial Beijing month');
    const initial = await settleDateDashboard('R5-01 initial');
    assert.equal(initial.period, 'current', 'R5-01 must start on current month');
    assert.deepEqual(initial.expectedOrderIds, ['HT-E2E-EDIT'], 'R5-01 initial current-month detail must contain only the December order');
    assert.equal(initial.expectedOrderCount, 1);
    assert.equal(initial.expectedOrderProfit, 20);
    assert.equal(initial.expectedNet, 20);
    assert.equal(initial.expectedIncomeCount, 0);
    assert.equal(initial.metaText, '订单业务利润 ¥20 · 其它收入净额 ¥0 · 1 笔订单 / 0 笔其它收入');
    assert.equal(initial.netText, '¥20');
    assertDateDashboard(initial, 'R5-01 initial');

    const savesAtStart = state.saveCalls.length;
    const rpcAtStart = state.rpcNames.length;
    const responsesAtStart = { ...state.responseCounts };
    await datePage.click('[data-view="orders"]');
    await datePage.waitForSelector('[data-open-order="HT-E2E-EDIT"]:visible');
    const rendersBeforeMonthRollover = (await readDateProbe()).dashboardRenders;
    await setDatePageClock(T1, '2027-01-01 00:01 Beijing (R5-01 cross-month)');
    await waitUntil(async () => (await readDateProbe()).today === '2027-01-01', 5000, 'R5-01 page clock crossed into January');
    await datePage.click('[data-view="dashboard"]');
    await waitDateProbe(probe => probe.month === '2027-01' && probe.metaText === probe.expectedMetaText && probe.dashboardRenders === rendersBeforeMonthRollover + 1, 'R5-01 cross-month dashboard refresh');
    const afterMonthRollover = await settleDateDashboard('R5-01 cross-month');
    assert.equal(afterMonthRollover.period, 'current', 'R5-01 automatic rollover must retain current-month selection');
    assert.deepEqual(afterMonthRollover.expectedOrderIds, [], 'R5-01 January current-month detail must be empty');
    assert.equal(afterMonthRollover.expectedNet, 0);
    assert.equal(afterMonthRollover.netText, '¥0');
    assert.equal(afterMonthRollover.metaText, '订单业务利润 ¥0 · 其它收入净额 ¥0 · 0 笔订单 / 0 笔其它收入');
    assertDateDashboard(afterMonthRollover, 'R5-01 cross-month');
    assert.equal(afterMonthRollover.dashboardRenders, rendersBeforeMonthRollover + 1, 'R5-01 cross-month re-entry must run one full dashboard render, not a duplicate');

    await datePage.click('[data-view="orders"]');
    const rendersBeforeSameDay = (await readDateProbe()).dashboardRenders;
    await datePage.click('[data-view="dashboard"]');
    await waitUntil(async () => {
      const probe = await readDateProbe();
      return probe.activeView === 'dashboard' && await datePage.evaluate(() => Boolean(globalThis.echarts?.getInstanceByDom(byId('trendChart'))));
    }, 15000, 'R5-01 same-day dashboard re-entry');
    const afterSameDay = await settleDateDashboard('R5-01 same-day');
    assertDateDashboard(afterSameDay, 'R5-01 same-day');
    assert.equal(afterSameDay.dashboardRenders, rendersBeforeSameDay, 'R5-01 same-day same-data re-entry must keep the full-render cache and only replay charts');
    assert.equal(afterSameDay.month, '2027-01');

    await datePage.click('[data-view="orders"]');
    const rendersBeforeSameMonthDayChange = (await readDateProbe()).dashboardRenders;
    await setDatePageClock(T3, '2027-01-02 00:01 Beijing (R5-01 same-month day change)');
    await waitUntil(async () => (await readDateProbe()).today === '2027-01-02', 5000, 'R5-01 page clock crossed to next day');
    await datePage.click('[data-view="dashboard"]');
    await waitUntil(async () => {
      const probe = await readDateProbe();
      return probe.month === '2027-01' && probe.dashboardRenders === rendersBeforeSameMonthDayChange + 1;
    }, 15000, 'R5-01 same-month day-change refresh');
    const afterSameMonthDayChange = await settleDateDashboard('R5-01 same-month day change');
    assert.equal(afterSameMonthDayChange.today, '2027-01-02');
    assert.equal(afterSameMonthDayChange.period, 'current');
    assert.equal(afterSameMonthDayChange.month, '2027-01', 'R5-01 same-month day change must not change the selected month');
    assertDateDashboard(afterSameMonthDayChange, 'R5-01 same-month day change');

    await datePage.selectOption('#periodSelect', 'custom');
    await datePage.locator('#periodMonth').fill('2026-12');
    await datePage.locator('#periodMonth').dispatchEvent('change');
    await waitUntil(async () => {
      const probe = await readDateProbe();
      return probe.period === 'custom' && probe.month === '2026-12' && probe.metaText === probe.expectedMetaText;
    }, 15000, 'R5-01 explicit custom month');
    const custom = await settleDateDashboard('R5-01 custom month');
    assert.deepEqual(custom.expectedOrderIds, ['HT-E2E-EDIT'], 'R5-01 explicit custom month must preserve its own detail');
    assert.equal(custom.title, '2026年12月综合净收益');
    assert.equal(custom.netText, '¥20');
    assertDateDashboard(custom, 'R5-01 custom month');

    const rendersBeforeCustomMonthBoundary = (await readDateProbe()).dashboardRenders;
    await datePage.click('[data-view="orders"]');
    await setDatePageClock(T7, '2027-02-01 00:01 Beijing (R5-01 custom month across month boundary)');
    await waitUntil(async () => (await readDateProbe()).today === '2027-02-01', 5000, 'R5-01 page clock crossed into February');
    await datePage.click('[data-view="dashboard"]');
    await waitUntil(async () => {
      const probe = await readDateProbe();
      return probe.today === '2027-02-01' && probe.activeView === 'dashboard' && probe.dashboardRenders === rendersBeforeCustomMonthBoundary + 1;
    }, 15000, 'R5-01 custom month dashboard refresh after date change');
    const customAfterBoundary = await settleDateDashboard('R5-01 custom month after boundary');
    assert.equal(customAfterBoundary.period, 'custom', 'R5-01 explicit month must not be reset to current');
    assert.equal(customAfterBoundary.month, '2026-12', 'R5-01 explicit month must not move to the new Beijing month');
    assert.equal(customAfterBoundary.title, '2026年12月综合净收益');
    assert.deepEqual(customAfterBoundary.expectedOrderIds, ['HT-E2E-EDIT']);
    assert.equal(customAfterBoundary.netText, '¥20');
    assertDateDashboard(customAfterBoundary, 'R5-01 custom month after boundary');

    assert.equal(state.saveCalls.length, savesAtStart, 'R5-01 must not write any order');
    assert.equal(state.rpcNames.length, rpcAtStart, 'R5-01 date rollover must not invoke any RPC');
    assert.deepEqual(state.responseCounts, responsesAtStart, 'R5-01 date rollover must not issue any table request');
    assert.equal(dateDialogs.length, 0, 'R5-01 date rollover must not raise dialogs');
    console.log('R5-01 date invalidation: cross-month, same-day revisit, same-month day change, and explicit custom month passed with no business writes');
  } finally {
    await dateContext.close();
  }
}

// A0. A burst of realtime notifications must coalesce into one visible render and one local cache write.
const renderBeforeBurst = await page.evaluate(() => viewRender.state());
await page.evaluate(() => {
  window.__realtimeWrites = 0;
  window.__originalSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function(key, value) {
    if (String(key).startsWith('qizhang-orders-')) window.__realtimeWrites += 1;
    return window.__originalSetItem.call(this, key, value);
  };
  const base = orders.find(order => order.id === 'HT-E2E-EDIT');
  for (const booker of ['批量事件1', '批量事件2', '批量事件3', '批量事件4', '批量事件5']) {
    window.applyRealtimeOrderChange({
      eventType: 'UPDATE',
      new: { ...base, booker, updated_at: new Date().toISOString() },
    });
  }
});
state.orders = state.orders.map(order => order.id === 'HT-E2E-EDIT' ? { ...order, booker: '批量事件5' } : order);
await new Promise(resolveDelay => setTimeout(resolveDelay, 200));
const renderAfterBurst = await page.evaluate(() => {
  const snapshot = { state: viewRender.state(), writes: window.__realtimeWrites };
  Storage.prototype.setItem = window.__originalSetItem;
  return snapshot;
});
const burstOrderRenders = (renderAfterBurst.state.renderCounts.orders || 0) - (renderBeforeBurst.renderCounts.orders || 0);
const burstDashboardRenders = (renderAfterBurst.state.renderCounts.dashboard || 0) - (renderBeforeBurst.renderCounts.dashboard || 0);
assert.equal(burstOrderRenders, 1, 'five realtime notifications in one window must render the visible orders view exactly once');
assert.equal(burstDashboardRenders, 0, 'a realtime batch on the orders view must not render the hidden dashboard');
assert.equal(renderAfterBurst.writes, 1, 'five realtime notifications must write the local order cache only once');
assert.equal(await page.evaluate(() => orders.find(order => order.id === 'HT-E2E-EDIT').booker), '批量事件5', 'batch merging must keep the latest notification');
assert.ok((await page.locator('#orderTable').innerText()).includes('批量事件5'), 'the coalesced render must show the final merged value');
console.log(`Realtime burst: 5 notifications -> ${burstOrderRenders} orders render, ${burstDashboardRenders} dashboard render, ${renderAfterBurst.writes} cache write`);

// A. Version conflict: the edit form must use the version captured when it opened.
await page.click('[data-open-order="HT-E2E-EDIT"]:visible');
await page.waitForSelector('#detailDialog[open]');
await page.click('#editOrder');
await page.waitForSelector('#orderDialog[open]');
assert.equal(await page.locator('#orderForm').getAttribute('data-edit-version'), '0');
const realtimeOrder = { ...state.orders.find(order => order.id === 'HT-E2E-EDIT'), version: 1, booker: '其他设备修改' };
state.orders = state.orders.map(order => order.id === realtimeOrder.id ? realtimeOrder : order);
await page.evaluate(row => window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: row }), realtimeOrder);
await page.fill('#booker', '本机表单修改');
const savesBeforeConflict = state.saveCalls.length;
await page.click('#formSubmit');
await waitUntil(() => state.saveCalls.length > savesBeforeConflict, 10000, 'conflicting save RPC');
const conflictCall = state.saveCalls[state.saveCalls.length - 1];
assert.equal(conflictCall.p_expected_version, 0, 'the edit form must send the version captured when it opened');
await waitUntil(() => dialogs.some(item => item.type === 'alert' && item.message.includes('订单已被其他设备修改')), 10000, 'version conflict alert');
assert.equal(await page.locator('#orderDialog').evaluate(element => element.open), true, 'a version conflict must keep the edit form open');
assert.equal(await page.locator('#orderForm').getAttribute('data-edit-version'), '0');
assert.ok(await page.locator('#orderForm').evaluate(element => Boolean(element.dataset.saveMutationId)), 'the retry mutation id must remain after a definite failure');
await page.click('#orderDialog [data-close="orderDialog"]');

// B. New order: default dates and retry cash dates must survive midnight.
await page.click('#openOrderDialog');
await page.waitForSelector('#orderDialog[open]');
assert.equal(await page.inputValue('#orderDate'), '2026-12-31', 'new order order date must use current Beijing date');
assert.equal(await page.inputValue('#serviceDate'), '2026-12-31', 'new order service date must use current Beijing date');
await page.fill('#customer', '跨年合成客户');
await page.fill('#supplier', '跨年测试酒店');
await page.fill('#product', '跨年测试房型');
await page.fill('#gmv', '100');
await page.fill('#cost', '80');
await page.selectOption('#paymentStatus', 'paid');
await page.fill('#received', '100');
await page.selectOption('#supplierPaymentStatus', 'unpaid');
await page.fill('#supplierPaid', '0');
state.failNextSave = true;
const savesBeforeNewOrder = state.saveCalls.length;
await page.click('#formSubmit');
await waitUntil(() => state.saveCalls.length > savesBeforeNewOrder, 10000, 'first new order save RPC');
const firstNewOrderCall = state.saveCalls[state.saveCalls.length - 1];
assert.equal(firstNewOrderCall.p_financial_dates.customer_receipt, '2026-12-31');
await waitUntil(() => dialogs.some(item => item.type === 'alert' && item.message.includes('模拟保存失败')), 10000, 'new order save failure alert');
assert.equal(await page.locator('#orderDialog').evaluate(element => element.open), true, 'a definite new-order failure must keep the form open');
assert.equal(await page.locator('#orderForm').evaluate(element => element.dataset.saveFinancialDates || '').then(value => JSON.parse(value).customer_receipt), '2026-12-31');
assert.ok(await page.locator('#orderForm').evaluate(element => Boolean(element.dataset.saveMutationId)), 'failed new order must keep the mutation id');
await setClock(T1, '2027-01-01 00:01 Beijing');
const savesBeforeNewOrderRetry = state.saveCalls.length;
await page.click('#formSubmit');
await waitUntil(() => state.saveCalls.length > savesBeforeNewOrderRetry, 10000, 'new order retry RPC');
const retryNewOrderCall = state.saveCalls[state.saveCalls.length - 1];
assert.equal(retryNewOrderCall.p_request_id, firstNewOrderCall.p_request_id, 'new order retry must reuse the request id');
assert.equal(retryNewOrderCall.p_order.id, firstNewOrderCall.p_order.id, 'new order retry must reuse the draft id');
assert.equal(retryNewOrderCall.p_financial_dates.customer_receipt, '2026-12-31', 'new order retry must keep the original cash date after midnight');
assert.equal(retryNewOrderCall.p_order.order_date, '2026-12-31', 'new order date must not change on retry');
await waitUntil(async () => !(await page.locator('#orderDialog').evaluate(element => element.open)), 10000, 'new order save success');
const newOrderId = retryNewOrderCall.p_order.id;
await waitUntil(() => state.ledger.some(row => row.order_id === newOrderId && row.kind === 'customer_receipt'), 10000, 'new order receipt ledger row');
const newOrderLedger = state.ledger.find(row => row.order_id === newOrderId && row.kind === 'customer_receipt');
assert.equal(newOrderLedger.occurred_at, '2026-12-31', 'ledger must use the persisted first-attempt cash date');
await page.click('#detailDialog [data-close="detailDialog"]');
await page.click('[data-view="dashboard"]');
assert.equal(await page.inputValue('#periodMonth'), '2027-01', 'dashboard current month must roll over without reload');
await page.click('[data-view="orders"]');
await page.click('#openOrderDialog');
await page.waitForSelector('#orderDialog[open]');
assert.equal(await page.inputValue('#orderDate'), '2027-01-01', 'new order default must move to the new Beijing day');
assert.equal(await page.inputValue('#serviceDate'), '2027-01-01');
await page.fill('#customer', '返佣校验客户');
await page.fill('#supplier', '返佣校验酒店');
await page.selectOption('#settlementMode', 'guest_pay_commission');
await page.fill('#gmv', '300');
await page.fill('#commissionExpected', '100');
await page.fill('#commissionReceived', '0');
await page.selectOption('#commissionStatus', 'received');
const savesBeforeInvalidCommission = state.saveCalls.length;
await page.click('#formSubmit');
await waitUntil(() => dialogs.some(item => item.message.includes('订单财务数据未保存：已返佣状态要求预计返佣大于 0')), 10000, 'frontend commission validation alert');
assert.equal(state.saveCalls.length, savesBeforeInvalidCommission, 'an invalid commission state must be blocked before the RPC');
assert.equal(await page.locator('#orderDialog').evaluate(element => element.open), true, 'frontend financial validation must keep the form open');
await page.click('#orderDialog [data-close="orderDialog"]');

// C. Import: preview -> failed commit -> midnight -> retry same batch with original financial date.
await setClock(T2, '2027-01-01 23:59 Beijing');
await page.setInputFiles('#excelFile', fixturePath);
await waitUntil(async () => ((await page.locator('#importStatus').innerHTML()) || '').includes('导入预览'), 15000, 'Excel preview');
assert.equal(await page.locator('script[data-vendor="xlsx"]').count(), 1, 'the first import must insert XLSX exactly once');
assert.match(await page.locator('#importStatus').innerText(), /2 笔订单/);
assert.match(await page.locator('#importStatus').innerText(), /round2-import\.xlsx/);
await waitUntil(async () => await page.locator('[data-confirm-import]').isEnabled(), 5000, 'enabled import confirm button');
await page.locator('[data-confirm-import]').click();
await waitUntil(() => state.commitCalls.length >= 1, 10000, 'first import RPC');
const firstImportCall = state.commitCalls[0];
assert.equal(firstImportCall.p_batch.financial_date, '2027-01-01', 'first import attempt must send the Beijing date');
await waitUntil(async () => ((await page.locator('#importStatus').innerText()) || '').includes('导入失败'), 10000, 'import failure message');
assert.match(await page.locator('#importStatus').innerText(), /导入预览/);
assert.match(await page.locator('#importStatus').innerText(), /round2-import\.xlsx/);
assert.equal(await page.locator('[data-confirm-import]').isEnabled(), true, 'failed import must keep an operable retry button');
await setClock(T3, '2027-01-02 00:01 Beijing');
await page.locator('[data-confirm-import]').click();
await waitUntil(() => state.commitCalls.length >= 2, 10000, 'second import RPC');
const secondImportCall = state.commitCalls[1];
assert.equal(secondImportCall.p_batch.id, firstImportCall.p_batch.id, 'import retry must reuse the original batch id');
assert.equal(secondImportCall.p_request_id, firstImportCall.p_request_id, 'import retry must reuse the original request id');
assert.equal(secondImportCall.p_batch.financial_date, '2027-01-01', 'import retry after midnight must keep the first attempt financial date');
await waitUntil(async () => ((await page.locator('#importStatus').innerText()) || '').includes('已导入'), 15000, 'import success message');
assert.equal(await page.locator('[data-revert-import]').count(), 1, 'successful import must expose the batch revert action');
const importedRows = state.ledger.filter(row => row.source === 'import' && row.user_id === USER_A.id);
assert.equal(importedRows.length, 2, 'both imported receipts must be recorded');
assert.ok(importedRows.every(row => row.occurred_at === '2027-01-01'), 'import ledger must use the persisted batch financial date');

// Duplicate batch preview stays available for the account-switch checks below.
await page.setInputFiles('#excelFile', fixturePath);
await waitUntil(async () => ((await page.locator('#importStatus').innerText()) || '').includes('导入预览'), 15000, 'duplicate import preview');
assert.match(await page.locator('#importStatus').innerText(), /该文件已有进行中的导入批次/);
assert.equal(await page.locator('[data-confirm-import]').isDisabled(), true, 'a duplicate active batch must not be committable');

// Other-income current-month filter must also roll over on the same page.
await page.click('#journalToggle');
await page.click('[data-view="otherIncome"]');
await page.click('[data-toggle-filter-panel="otherIncomeFilters"]');
await page.selectOption('#otherIncomePeriodSelect', 'custom');
await page.selectOption('#otherIncomePeriodSelect', 'current');
await page.click('#applyOtherIncomeFilters');
assert.equal(await page.inputValue('#otherIncomePeriodMonth'), '2027-01', 'other-income current month must follow the Beijing clock');
assert.match(await page.locator('#otherIncomeFilterSummary').innerText(), /本月/);

// D. Receipt retry across midnight preserves the original request id and cash date.
await setClock(T4, '2027-01-02 23:59 Beijing');
await page.click('[data-view="orders"]');
await page.click('[data-open-order="HT-E2E-PAY"]:visible');
await page.waitForSelector('#detailDialog[open]');
state.failNextSave = true;
promptQueue.push('40');
const savesBeforeReceipt = state.saveCalls.length;
await page.click('#addPayment');
await waitUntil(() => state.saveCalls.length > savesBeforeReceipt, 10000, 'first receipt registration RPC');
const firstReceiptCall = state.saveCalls[state.saveCalls.length - 1];
assert.equal(firstReceiptCall.p_order.id, 'HT-E2E-PAY');
assert.equal(firstReceiptCall.p_order.order_date, '2025-01-01');
assert.equal(firstReceiptCall.p_financial_dates.customer_receipt, '2027-01-02', 'receipt must use the current Beijing date, not the order date');
await waitUntil(() => dialogs.some(item => item.type === 'alert' && item.message.includes('保存收款失败：模拟保存失败')), 10000, 'receipt failure alert');
assert.equal(state.orders.find(order => order.id === 'HT-E2E-PAY' && order.user_id === USER_A.id).version, 0, 'a definite receipt failure must not change the server version');
await setClock(T5, '2027-01-03 00:01 Beijing');
promptQueue.push('40');
const savesBeforeReceiptRetry = state.saveCalls.length;
await page.click('#addPayment');
await waitUntil(() => state.saveCalls.length > savesBeforeReceiptRetry, 10000, 'receipt retry RPC');
const retryReceiptCall = state.saveCalls[state.saveCalls.length - 1];
assert.equal(retryReceiptCall.p_request_id, firstReceiptCall.p_request_id, 'receipt retry must reuse the original request id');
assert.equal(retryReceiptCall.p_financial_dates.customer_receipt, '2027-01-02', 'receipt retry must keep the original cash date after midnight');
await waitUntil(() => state.ledger.some(row => row.order_id === 'HT-E2E-PAY' && row.kind === 'customer_receipt' && row.user_id === USER_A.id), 10000, 'receipt ledger row');
const receiptLedger = state.ledger.find(row => row.order_id === 'HT-E2E-PAY' && row.kind === 'customer_receipt' && row.user_id === USER_A.id);
assert.equal(receiptLedger.amount, 40);
assert.equal(receiptLedger.occurred_at, '2027-01-02', 'the recorded receipt must use the persisted first-attempt date');
assert.equal(state.orders.find(order => order.id === 'HT-E2E-PAY' && order.user_id === USER_A.id).version, 1);
await waitUntil(async () => ((await page.locator('#detailDialog').textContent()) || '').includes('已收 ¥40'), 10000, 'updated order detail');

// E. Commission receipt uses the current Beijing date too.
await page.click('#detailDialog [data-close="detailDialog"]');
await page.click('[data-open-order="HT-E2E-COMM"]:visible');
await page.waitForSelector('#detailDialog[open]');
promptQueue.push('50');
const savesBeforeCommission = state.saveCalls.length;
await page.click('#addPayment');
await waitUntil(() => state.saveCalls.length > savesBeforeCommission, 10000, 'commission registration RPC');
const commissionCall = state.saveCalls[state.saveCalls.length - 1];
assert.equal(commissionCall.p_order.id, 'HT-E2E-COMM');
assert.equal(commissionCall.p_financial_dates.commission_receipt, '2027-01-03', 'commission receipt must use the current Beijing date, not the 2024 order date');
assert.equal(commissionCall.p_order.commission_received_date, '2027-01-03', 'the order commission date must match the ledger date');
await waitUntil(() => state.ledger.some(row => row.order_id === 'HT-E2E-COMM' && row.kind === 'commission_receipt' && row.user_id === USER_A.id), 10000, 'commission ledger row');
await page.click('#detailDialog [data-close="detailDialog"]');

// F. Account switch: A's preview, status text and orders must not appear for B.
await page.setInputFiles('#excelFile', fixturePath);
await waitUntil(async () => ((await page.locator('#importStatus').innerText()) || '').includes('导入预览'), 15000, 'preview before sign out');
await signOut('account A');
await login(USER_B, 'account B');
await page.click('[data-view="orders"]');
await page.waitForSelector('[data-open-order="HT-B-ONLY"]:visible');
assert.equal(await page.locator('[data-open-order="HT-E2E-PAY"]:visible').count(), 0, 'account B must not see account A orders');
const bImportStatusText = (await page.locator('#importStatus').innerText()) || '';
assert.doesNotMatch(bImportStatusText, /导入预览|导入失败|已导入/, 'account switch must clear the import preview status');
assert.equal(await page.locator('[data-confirm-import]').count(), 0, 'account B must not inherit A confirm button');
assert.equal(await page.locator('[data-revert-import]').count(), 0, 'account B must not inherit A revert button');
const bLocalOrders = await page.evaluate(id => JSON.parse(localStorage.getItem(`qizhang-orders-${id}`) || '[]').map(order => order.id), USER_B.id);
assert.ok(bLocalOrders.includes('HT-B-ONLY'), 'B must keep its own local order cache');
assert.ok(!bLocalOrders.includes('HT-E2E-PAY'), 'B local order cache must not include A orders');

// G. A delayed duplicate-check response from the old account must not touch B's page state.
await signOut('account B');
await login(USER_A, 'account A again');
await page.click('[data-view="orders"]');
await page.waitForSelector('[data-open-order="HT-E2E-PAY"]:visible');
state.holdImportBatchLookup = true;
state.batchLookupStarted = 0;
state.releaseBatchLookups = [];
await page.setInputFiles('#excelFile', fixturePath);
await waitUntil(() => state.batchLookupStarted > 0, 15000, 'delayed import_batches lookup');
assert.equal(await page.locator('#importExcel').isDisabled(), true, 'the old account should be busy while its lookup is in flight');
await signOut('account A while lookup is pending');
assert.equal(await page.locator('#importExcel').isEnabled(), true, 'signing out must reset the busy import button');
assert.equal((await page.locator('#importExcel').textContent()) || '', '导入 Excel', 'signing out must restore the import button label');
await login(USER_B, 'account B again');
await page.click('[data-view="orders"]');
await page.waitForSelector('[data-open-order="HT-B-ONLY"]:visible');
state.holdImportBatchLookup = false;
for (const release of state.releaseBatchLookups.splice(0)) release();
await new Promise(resolveDelay => setTimeout(resolveDelay, 1000));
const afterStaleStatus = (await page.locator('#importStatus').innerText()) || '';
assert.doesNotMatch(afterStaleStatus, /导入预览|导入失败|已导入/, 'the stale A lookup must not render an import preview for B');
assert.equal(await page.locator('[data-confirm-import]').count(), 0, 'the stale A lookup must not create a B confirm button');
assert.equal(await page.locator('[data-revert-import]').count(), 0, 'the stale A lookup must not create a B revert button');
assert.equal(await page.locator('#importExcel').isEnabled(), true, 'the stale A finally block must not leave B import button disabled');
assert.equal((await page.locator('#importExcel').textContent()) || '', '导入 Excel', 'the stale A finally block must not overwrite B import button label');
assert.equal(await page.locator('[data-open-order="HT-E2E-PAY"]:visible').count(), 0, 'B must still see only B orders after the stale response');
assert.equal(await page.locator('[data-open-order="HT-B-ONLY"]:visible').count(), 1, 'B order must remain visible after the stale response');
assert.equal(await page.locator('script[data-vendor="xlsx"]').count(), 1, 'repeated imports and account switches must not append duplicate XLSX scripts');
assert.equal(await page.locator('script[data-vendor="mammoth"]').count(), 0, 'unused Mammoth must stay unloaded');

// H. Low server cap + cache integrity: 1201 orders with a 500-row server cap must all load,
// and a failed cursor page must not replace the previous complete cache with partial rows.
await signOut('account B before pagination stress');
state.orders = Array.from({ length: 1201 }, (_, index) => baseOrder(
  `HT-CAP-${String(index).padStart(4, '0')}`,
  `ORD-CAP-${String(index).padStart(4, '0')}`,
  {
    user_id: USER_A.id,
    order_date: '2026-12-30',
    service_date: '2026-12-31',
    customer: `分页客户 ${index}`,
    supplier: `分页酒店 ${index % 37}`,
    gmv: 100 + index,
    cost: 80,
    received: 100 + index,
    payment_status: 'paid',
    customer_payment_status: 'paid',
  },
));
state.ledger = [];
state.rowCap = 500;
state.failOrdersForCursor = false;
await login(USER_A, 'account A pagination stress');
await page.click('[data-view="orders"]');
await waitUntil(async () => await page.evaluate(() => orders.length === 1201), 30000, '1201 cursor-paged orders');
const pagedState = await page.evaluate(() => ({
  count: orders.length,
  unique: new Set(orders.map(order => order.id)).size,
  hasFirst: orders.some(order => order.id === 'HT-CAP-0000'),
  hasLast: orders.some(order => order.id === 'HT-CAP-1200'),
}));
assert.deepEqual(pagedState, { count: 1201, unique: 1201, hasFirst: true, hasLast: true }, 'a 500-row server cap must not truncate a 1201-row dataset');
state.failOrdersForCursor = true;
const failedRefresh = await page.evaluate(async () => {
  try {
    await loadCloudData({ allowMigration: false });
    return 'ok';
  } catch (error) {
    return error?.message || String(error);
  }
});
assert.match(failedRefresh, /模拟订单分页读取失败/, 'a failed orders cursor page must reject the refresh');
const cacheAfterFailure = await page.evaluate(() => ({
  memory: orders.length,
  local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').length,
}));
assert.deepEqual(cacheAfterFailure, { memory: 1201, local: 1201 }, 'a failed pagination refresh must preserve the previous complete memory and local cache');
state.failOrdersForCursor = false;
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
assert.equal(await page.evaluate(() => orders.length), 1201, 'a later complete refresh must still return the full dataset');
console.log(`Pagination stress: 1201 orders with server cap 500 -> loaded 1201; failed cursor page preserved memory/local cache 1201`);

// I. Same-account cloud-load/realtime synchronization:
// delayed ledger response, out-of-order order versions, deletion during load, overlapping refresh.
state.rowCap = Number.POSITIVE_INFINITY;
state.holdLedgerResponses = false;
state.heldLedgerRequests = [];
state.orders = [
  baseOrder('HT-SYNC-1', 'ORD-SYNC-1', { user_id: USER_A.id, order_date: '2026-12-28', service_date: '2026-12-29', customer: '同步客户', booker: '初始值', version: 0 }),
  baseOrder('HT-SYNC-DEL', 'ORD-SYNC-DEL', { user_id: USER_A.id, order_date: '2026-12-27', service_date: '2026-12-28', customer: '删除测试客户', booker: '删除测试', version: 0 }),
  baseOrder('HT-SYNC-OVER', 'ORD-SYNC-OVER', { user_id: USER_A.id, order_date: '2026-12-26', service_date: '2026-12-27', customer: '重叠刷新客户', booker: 'older-load-0', version: 0 }),
];
state.otherIncome = [{
  id: 'OI-SYNC-1', user_id: USER_A.id, income_date: '2027-01-03', name: 'sync-income-old',
  payer: '付款方', payee: '收款方', order_id: '', amount: 100, expense: 0,
  created_at: '2026-12-28T00:00:00Z', updated_at: '2026-12-28T00:00:00Z',
}];
state.ledger = [{
  id: 'SYNC-LEDGER-1', user_id: USER_A.id, order_id: 'HT-SYNC-1', kind: 'customer_receipt',
  amount: 10, occurred_at: '2026-12-28', note: 'sync-ledger-delete', source: 'manual',
  created_at: '2026-12-28T00:00:00Z',
}];
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.length === 3 && otherIncomes.length === 1 && ledgerTransactions.length === 1), 30000, 'sync fixture load');

// I1. Ledger response is delayed; order v7, other-income update and ledger delete arrive during the load.
const syncBaseline = { ...state.responseCounts };
state.holdLedgerResponses = true;
state.heldLedgerRequests = [];
await page.evaluate(() => {
  window.__syncLoadA = null;
  loadCloudData({ allowMigration: false }).then(() => { window.__syncLoadA = 'ok'; }).catch(error => { window.__syncLoadA = error?.message || String(error); });
});
await waitUntil(() => state.heldLedgerRequests.length > 0, 15000, 'ledger response held during load');
await waitUntil(() => state.responseCounts.orders >= syncBaseline.orders + 5, 20000, 'orders snapshot responses completed');
await waitUntil(() => state.responseCounts.other_income >= syncBaseline.other_income + 5, 20000, 'other income snapshot responses completed');
const duringOrder = { ...state.orders.find(order => order.id === 'HT-SYNC-1'), version: 7, booker: 'during-version-7', updated_at: '2026-12-30T00:00:07Z' };
const duringIncome = { ...state.otherIncome.find(item => item.id === 'OI-SYNC-1'), name: 'during-income-v2', amount: 120, updated_at: '2026-12-30T00:00:07Z' };
const deletedLedger = { id: 'SYNC-LEDGER-1' };
const insertedOrder = baseOrder('HT-SYNC-NEW', 'ORD-SYNC-NEW', {
  user_id: USER_A.id, order_date: '2026-12-29', service_date: '2026-12-30',
  customer: '加载新增客户', booker: 'inserted-during-load', version: 1, updated_at: '2026-12-30T00:00:08Z',
});
const insertedLedger = {
  id: 'SYNC-LEDGER-NEW', user_id: USER_A.id, order_id: 'HT-SYNC-NEW', kind: 'customer_receipt',
  amount: 20, occurred_at: '2027-01-03', note: 'sync-ledger-new', source: 'manual',
  created_at: '2026-12-30T00:00:08Z',
};
state.orders = [...state.orders.map(order => order.id === 'HT-SYNC-1' ? duringOrder : order), insertedOrder];
state.otherIncome = state.otherIncome.map(item => item.id === 'OI-SYNC-1' ? duringIncome : item);
state.ledger = [insertedLedger];
await page.evaluate(({ order, income, ledger, newOrder, newLedger }) => {
  window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: order });
  window.applyRealtimeOrderChange({ eventType: 'INSERT', new: newOrder });
  window.applyRealtimeIncomeChange({ eventType: 'UPDATE', new: income });
  window.applyRealtimeLedgerChange({ eventType: 'DELETE', old: ledger });
  window.applyRealtimeLedgerChange({ eventType: 'INSERT', new: newLedger });
}, { order: duringOrder, income: duringIncome, ledger: deletedLedger, newOrder: insertedOrder, newLedger: insertedLedger });
const duringState = await page.evaluate(() => ({
  orderVersion: orders.find(order => order.id === 'HT-SYNC-1')?.version,
  insertedOrder: orders.some(order => order.id === 'HT-SYNC-NEW'),
  incomeName: otherIncomes.find(item => item.id === 'OI-SYNC-1')?.name,
  ledgerCount: ledgerTransactions.length,
  ledgerIds: ledgerTransactions.map(row => row.id),
}));
assert.deepEqual(duringState, { orderVersion: 7, insertedOrder: true, incomeName: 'during-income-v2', ledgerCount: 1, ledgerIds: ['SYNC-LEDGER-NEW'] }, 'realtime changes must be applied while the ledger response is pending');
state.holdLedgerResponses = false;
for (const release of state.heldLedgerRequests.splice(0)) release();
await waitUntil(async () => await page.evaluate(() => window.__syncLoadA), 30000, 'delayed cloud load completion');
assert.equal(await page.evaluate(() => window.__syncLoadA), 'ok');
await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
const afterDelayedLoad = await page.evaluate(() => ({
  orderVersion: orders.find(order => order.id === 'HT-SYNC-1')?.version,
  orderBooker: orders.find(order => order.id === 'HT-SYNC-1')?.booker,
  insertedOrder: orders.some(order => order.id === 'HT-SYNC-NEW'),
  incomeName: otherIncomes.find(item => item.id === 'OI-SYNC-1')?.name,
  incomeAmount: otherIncomes.find(item => item.id === 'OI-SYNC-1')?.amount,
  ledgerIds: ledgerTransactions.map(row => row.id),
  localOrderVersion: (JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').find(order => order.id === 'HT-SYNC-1') || {}).version,
  localHasInsertedOrder: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-SYNC-NEW'),
  localIncomeName: (JSON.parse(localStorage.getItem(`qizhang-other-income-${currentUser.id}`) || '[]').find(item => item.id === 'OI-SYNC-1') || {}).name,
  orderTable: document.querySelector('#orderTable').innerText,
}));
assert.equal(afterDelayedLoad.orderVersion, 7, 'a delayed load must not overwrite order v7 with the old v0 snapshot');
assert.equal(afterDelayedLoad.orderBooker, 'during-version-7');
assert.equal(afterDelayedLoad.insertedOrder, true, 'an order inserted during loading must survive the snapshot merge');
assert.equal(afterDelayedLoad.incomeName, 'during-income-v2', 'a delayed load must preserve the other-income update received during loading');
assert.equal(afterDelayedLoad.incomeAmount, 120);
assert.deepEqual(afterDelayedLoad.ledgerIds, ['SYNC-LEDGER-NEW'], 'ledger delete+insert events during loading must be merged, not replaced by the old snapshot');
assert.equal(afterDelayedLoad.localOrderVersion, 7, 'local order cache must match the merged memory state');
assert.equal(afterDelayedLoad.localHasInsertedOrder, true, 'local order cache must include the during-load insert');
assert.equal(afterDelayedLoad.localIncomeName, 'during-income-v2', 'local other-income cache must match the merged memory state');
assert.ok(afterDelayedLoad.orderTable.includes('during-version-7'), 'page must show the merged order version 7 value');
assert.ok(afterDelayedLoad.orderTable.includes('inserted-during-load'), 'page must show the order inserted during loading');
await page.click('#journalToggle');
await page.click('[data-view="otherIncome"]');
await waitUntil(async () => ((await page.locator('#otherIncomeTable').innerText()) || '').includes('during-income-v2'), 10000, 'income page merged value');
await page.click('[data-view="ledger"]');
await waitUntil(async () => ((await page.locator('#ledgerTable').innerText()) || '').includes('sync-ledger-new'), 10000, 'ledger page merged insert');
assert.doesNotMatch(await page.locator('#ledgerTable').innerText(), /sync-ledger-delete/, 'ledger page must not show the deleted row from the old query');
await page.click('[data-view="orders"]');
await waitUntil(async () => ((await page.locator('#orderTable').innerText()) || '').includes('during-version-7'), 10000, 'orders page after view switches');

// I2. Out-of-order realtime updates: version 8 must win over a later-arriving version 7.
const orderV8 = { ...state.orders.find(order => order.id === 'HT-SYNC-1'), version: 8, booker: 'version-8-winner', updated_at: '2026-12-30T00:00:08Z' };
const orderV7 = { ...orderV8, version: 7, booker: 'version-7-stale' };
state.orders = state.orders.map(order => order.id === 'HT-SYNC-1' ? orderV8 : order);
await page.evaluate(({ v8, v7 }) => {
  window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: v8 });
  window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: v7 });
}, { v8: orderV8, v7: orderV7 });
await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
const afterOutOfOrder = await page.evaluate(() => ({
  memoryVersion: orders.find(order => order.id === 'HT-SYNC-1')?.version,
  memoryBooker: orders.find(order => order.id === 'HT-SYNC-1')?.booker,
  localVersion: (JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').find(order => order.id === 'HT-SYNC-1') || {}).version,
  tableText: document.querySelector('#orderTable').innerText,
}));
assert.equal(afterOutOfOrder.memoryVersion, 8, 'version 7 must not overwrite the newer version 8');
assert.equal(afterOutOfOrder.memoryBooker, 'version-8-winner');
assert.equal(afterOutOfOrder.localVersion, 8, 'local cache must retain version 8');
assert.ok(afterOutOfOrder.tableText.includes('version-8-winner'));
assert.ok(!afterOutOfOrder.tableText.includes('version-7-stale'));

// I3. Delete during loading: old snapshot contains the order, realtime DELETE removes it permanently.
const deleteBaseline = { ...state.responseCounts };
state.holdLedgerResponses = true;
state.heldLedgerRequests = [];
const orderToDelete = { user_id: USER_A.id, id: 'HT-SYNC-DEL' };
await page.evaluate(() => {
  window.__syncLoadDelete = null;
  loadCloudData({ allowMigration: false }).then(() => { window.__syncLoadDelete = 'ok'; }).catch(error => { window.__syncLoadDelete = error?.message || String(error); });
});
await waitUntil(() => state.heldLedgerRequests.length > 0, 15000, 'ledger held during delete load');
await waitUntil(() => state.responseCounts.orders >= deleteBaseline.orders + 5, 20000, 'delete load orders snapshot completed');
state.orders = state.orders.filter(order => order.id !== 'HT-SYNC-DEL');
await page.evaluate(row => window.applyRealtimeOrderChange({ eventType: 'DELETE', old: row }), orderToDelete);
state.holdLedgerResponses = false;
for (const release of state.heldLedgerRequests.splice(0)) release();
await waitUntil(async () => await page.evaluate(() => window.__syncLoadDelete), 30000, 'delete load completion');
assert.equal(await page.evaluate(() => window.__syncLoadDelete), 'ok');
await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
const afterDeleteLoad = await page.evaluate(() => ({
  memoryHasDeleted: orders.some(order => order.id === 'HT-SYNC-DEL'),
  localHasDeleted: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-SYNC-DEL'),
  pageHasDeleted: document.querySelector('#orderTable').innerText.includes('删除测试'),
}));
assert.deepEqual(afterDeleteLoad, { memoryHasDeleted: false, localHasDeleted: false, pageHasDeleted: false }, 'a deletion received during loading must not be restored by the old snapshot');

// I4. Overlapping same-account loads: the older response must be discarded after the newer load commits.
state.orders = [baseOrder('HT-SYNC-OVER', 'ORD-SYNC-OVER', { user_id: USER_A.id, order_date: '2026-12-26', service_date: '2026-12-27', customer: '重叠刷新客户', booker: 'older-load-0', version: 0 })];
state.otherIncome = [];
state.ledger = [];
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.length === 1 && orders[0].version === 0), 30000, 'overlap fixture load');
const overlapBaseline = { ...state.responseCounts };
state.holdLedgerResponses = true;
state.heldLedgerRequests = [];
await page.evaluate(() => {
  window.__syncLoadOld = null;
  loadCloudData({ allowMigration: false }).then(() => { window.__syncLoadOld = 'ok'; }).catch(error => { window.__syncLoadOld = error?.message || String(error); });
});
await waitUntil(() => state.heldLedgerRequests.length > 0, 15000, 'older load ledger held');
await waitUntil(() => state.responseCounts.orders >= overlapBaseline.orders + 5, 20000, 'older load orders snapshot completed');
const newerLoadOrder = { ...state.orders[0], version: 1, booker: 'newer-load-winner', updated_at: '2026-12-30T00:00:09Z' };
state.orders = [newerLoadOrder];
state.holdLedgerResponses = false;
await page.evaluate(() => {
  window.__syncLoadNew = null;
  loadCloudData({ allowMigration: false }).then(() => { window.__syncLoadNew = 'ok'; }).catch(error => { window.__syncLoadNew = error?.message || String(error); });
});
await waitUntil(async () => await page.evaluate(() => window.__syncLoadNew), 30000, 'newer overlapping load completion');
assert.equal(await page.evaluate(() => window.__syncLoadNew), 'ok');
for (const release of state.heldLedgerRequests.splice(0)) release();
await waitUntil(async () => await page.evaluate(() => window.__syncLoadOld), 30000, 'older overlapping load completion');
assert.equal(await page.evaluate(() => window.__syncLoadOld), 'ok');
await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
const afterOverlap = await page.evaluate(() => ({
  memoryVersion: orders[0]?.version,
  memoryBooker: orders[0]?.booker,
  localVersion: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]')[0]?.version,
  pageText: document.querySelector('#orderTable').innerText,
}));
assert.equal(afterOverlap.memoryVersion, 1, 'the older same-account load must not overwrite the newer committed load');
assert.equal(afterOverlap.memoryBooker, 'newer-load-winner');
assert.equal(afterOverlap.localVersion, 1, 'local cache must retain the newer overlapping load result');
assert.ok(afterOverlap.pageText.includes('newer-load-winner'));
assert.ok(!afterOverlap.pageText.includes('older-load-0'));
console.log('Same-account sync: delayed v7 preserved, v8 beat v7, delete during load stayed deleted, overlapping refresh kept newer v1');

// I5. RLS primary-key-only DELETE payloads: no version must not be treated as version 0.
state.orders = [
  baseOrder('HT-SYNC-V0', 'ORD-SYNC-V0', { user_id: USER_A.id, order_date: '2026-12-25', service_date: '2026-12-26', customer: '删除版本0客户', booker: 'v0-delete', version: 0 }),
  baseOrder('HT-SYNC-V7', 'ORD-SYNC-V7', { user_id: USER_A.id, order_date: '2026-12-24', service_date: '2026-12-25', customer: '删除版本7客户', booker: 'v7-delete', version: 7 }),
  baseOrder('HT-SYNC-KEEP', 'ORD-SYNC-KEEP', { user_id: USER_A.id, order_date: '2026-12-23', service_date: '2026-12-24', customer: '服务端仍存在客户', booker: 'server-keep', version: 0 }),
];
state.otherIncome = [{
  id: 'OI-SYNC-DEL', user_id: USER_A.id, income_date: '2027-01-03', name: 'pk-delete-income',
  payer: '付款方', payee: '收款方', order_id: '', amount: 30, expense: 0,
  created_at: '2026-12-29T00:00:00Z', updated_at: '2026-12-29T00:00:00Z',
}];
state.ledger = [{
  id: 'SYNC-LEDGER-DEL', user_id: USER_A.id, order_id: 'HT-SYNC-V0', kind: 'customer_receipt',
  amount: 5, occurred_at: '2026-12-29', note: 'ledger-pk-delete', source: 'manual',
  created_at: '2026-12-29T00:00:00Z',
}];
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.length === 3 && otherIncomes.length === 1 && ledgerTransactions.length === 1), 30000, 'pk delete fixture load');
const deletedOrderV0 = { ...state.orders.find(order => order.id === 'HT-SYNC-V0') };
const deletedOrderV7 = { ...state.orders.find(order => order.id === 'HT-SYNC-V7') };
const deletedIncome = { ...state.otherIncome[0] };
const deletedLedgerRow = { ...state.ledger[0] };
state.orders = state.orders.filter(order => !['HT-SYNC-V0', 'HT-SYNC-V7'].includes(order.id));
state.otherIncome = [];
state.ledger = [];
await page.evaluate(userId => {
  window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-SYNC-V0' } });
  window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-SYNC-V7' } });
  window.applyRealtimeIncomeChange({ eventType: 'DELETE', old: { user_id: userId, id: 'OI-SYNC-DEL' } });
  window.applyRealtimeLedgerChange({ eventType: 'DELETE', old: { id: 'SYNC-LEDGER-DEL' } });
}, USER_A.id);
await new Promise(resolveDelay => setTimeout(resolveDelay, 350));
const afterPkDelete = await page.evaluate(() => ({
  orderIds: orders.map(order => order.id),
  incomeIds: otherIncomes.map(item => item.id),
  ledgerIds: ledgerTransactions.map(row => row.id),
  localOrderIds: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').map(order => order.id),
  localIncomeIds: JSON.parse(localStorage.getItem(`qizhang-other-income-${currentUser.id}`) || '[]').map(item => item.id),
  pageText: document.querySelector('#orderTable').innerText,
}));
assert.ok(!afterPkDelete.orderIds.includes('HT-SYNC-V0'), 'a primary-key-only delete must remove the version 0 order');
assert.ok(!afterPkDelete.orderIds.includes('HT-SYNC-V7'), 'a primary-key-only delete must remove the version 7 order');
assert.deepEqual(afterPkDelete.incomeIds, [], 'a primary-key-only delete must remove other income');
assert.deepEqual(afterPkDelete.ledgerIds, [], 'a primary-key-only delete must remove the ledger row');
assert.ok(!afterPkDelete.localOrderIds.includes('HT-SYNC-V0') && !afterPkDelete.localOrderIds.includes('HT-SYNC-V7'));
assert.deepEqual(afterPkDelete.localIncomeIds, []);
assert.ok(!afterPkDelete.pageText.includes('删除版本0客户') && !afterPkDelete.pageText.includes('删除版本7客户'));
// Duplicate primary-key-only deletes must be idempotent.
await page.evaluate(userId => {
  window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-SYNC-V0' } });
  window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-SYNC-V7' } });
  window.applyRealtimeIncomeChange({ eventType: 'DELETE', old: { user_id: userId, id: 'OI-SYNC-DEL' } });
  window.applyRealtimeLedgerChange({ eventType: 'DELETE', old: { id: 'SYNC-LEDGER-DEL' } });
}, USER_A.id);
await new Promise(resolveDelay => setTimeout(resolveDelay, 100));
// Delayed updates for tombstoned ids must not resurrect deleted records.
const staleV7Update = { ...deletedOrderV7, booker: 'deleted-v7-resurrected' };
const staleIncomeUpdate = { ...deletedIncome, name: 'deleted-income-resurrected', updated_at: '2026-12-30T00:00:10Z' };
const staleLedgerUpdate = { ...deletedLedgerRow, created_at: '2026-12-30T00:00:10Z', note: 'ledger-resurrected' };
await page.evaluate(({ order, income, ledger }) => {
  window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: order });
  window.applyRealtimeIncomeChange({ eventType: 'UPDATE', new: income });
  window.applyRealtimeLedgerChange({ eventType: 'UPDATE', new: ledger });
}, { order: staleV7Update, income: staleIncomeUpdate, ledger: staleLedgerUpdate });
await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
const afterDelayedUpdate = await page.evaluate(() => ({
  hasV7: orders.some(order => order.id === 'HT-SYNC-V7'),
  hasIncome: otherIncomes.some(item => item.id === 'OI-SYNC-DEL'),
  hasLedger: ledgerTransactions.some(row => row.id === 'SYNC-LEDGER-DEL'),
  localHasV7: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-SYNC-V7'),
  pageHasResurrected: document.querySelector('#orderTable').innerText.includes('deleted-v7-resurrected'),
}));
assert.deepEqual(afterDelayedUpdate, { hasV7: false, hasIncome: false, hasLedger: false, localHasV7: false, pageHasResurrected: false }, 'delayed updates must not resurrect records tombstoned by primary-key-only deletes');
// A valid new order/import uses a fresh id and must still be accepted.
const legalNewOrder = baseOrder('HT-SYNC-LEGAL', 'ORD-SYNC-LEGAL', {
  user_id: USER_A.id, order_date: '2026-12-22', service_date: '2026-12-23',
  customer: '合法新建客户', booker: 'legal-new-order', version: 0,
});
state.orders = [...state.orders, legalNewOrder];
await page.evaluate(row => window.applyRealtimeOrderChange({ eventType: 'INSERT', new: row }), legalNewOrder);
await new Promise(resolveDelay => setTimeout(resolveDelay, 200));
const afterLegalInsert = await page.evaluate(() => ({
  memory: orders.some(order => order.id === 'HT-SYNC-LEGAL'),
  local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-SYNC-LEGAL'),
  page: document.querySelector('#orderTable').innerText.includes('legal-new-order'),
}));
assert.deepEqual(afterLegalInsert, { memory: true, local: true, page: true }, 'a legitimate new order with a fresh id must still be accepted');
// Server confirmation: if the row still exists on the server, a primary-key-only delete is corrected.
await page.evaluate(userId => window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-SYNC-KEEP' } }), USER_A.id);
await waitUntil(async () => await page.evaluate(() => orders.some(order => order.id === 'HT-SYNC-KEEP')), 10000, 'server confirmation restores row that still exists');
const afterServerConfirm = await page.evaluate(() => ({
  memory: orders.some(order => order.id === 'HT-SYNC-KEEP'),
  local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-SYNC-KEEP'),
}));
assert.deepEqual(afterServerConfirm, { memory: true, local: true }, 'server confirmation must keep a row that still exists');

// I6. A complete snapshot confirms absence; a delayed old update must not restore the order.
state.orders = [
  baseOrder('HT-SYNC-MISSING', 'ORD-SYNC-MISSING', { user_id: USER_A.id, order_date: '2026-12-21', service_date: '2026-12-22', customer: '快照缺失客户', booker: 'snapshot-missing', version: 7 }),
  baseOrder('HT-SYNC-KEEP2', 'ORD-SYNC-KEEP2', { user_id: USER_A.id, order_date: '2026-12-20', service_date: '2026-12-21', customer: '快照保留客户', booker: 'snapshot-keep', version: 0 }),
];
state.otherIncome = [];
state.ledger = [];
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.length === 2 && orders.some(order => order.id === 'HT-SYNC-MISSING')), 30000, 'snapshot absence fixture load');
const missingOrder = { ...state.orders.find(order => order.id === 'HT-SYNC-MISSING') };
state.orders = state.orders.filter(order => order.id !== 'HT-SYNC-MISSING');
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => !orders.some(order => order.id === 'HT-SYNC-MISSING')), 30000, 'full snapshot removes missing order');
const afterSnapshotAbsence = await page.evaluate(() => ({
  memory: orders.some(order => order.id === 'HT-SYNC-MISSING'),
  local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-SYNC-MISSING'),
  page: document.querySelector('#orderTable').innerText.includes('快照缺失客户'),
}));
assert.deepEqual(afterSnapshotAbsence, { memory: false, local: false, page: false }, 'full snapshot absence must remove the order from memory, page and cache');
await page.evaluate(row => window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: row }), { ...missingOrder, version: 7, booker: 'delayed-after-snapshot' });
await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
const afterSnapshotDelayedUpdate = await page.evaluate(() => ({
  memory: orders.some(order => order.id === 'HT-SYNC-MISSING'),
  local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-SYNC-MISSING'),
  page: document.querySelector('#orderTable').innerText.includes('delayed-after-snapshot'),
}));
assert.deepEqual(afterSnapshotDelayedUpdate, { memory: false, local: false, page: false }, 'a delayed update must not restore an order confirmed absent by a complete snapshot');
console.log('Primary-key delete sync: v0 deleted, v7 deleted, duplicate delete idempotent, delayed updates blocked, server confirmation restored, snapshot-absent delayed v7 blocked');

// J. Legal additions on the other two tables, failed delete confirmation retry, and account switch with a late confirmation response.
state.holdLedgerResponses = false;
state.holdSingleSelect = false;
state.heldSingleSelectRequests = [];
state.holdSingleSelectResponse = false;
state.heldSingleSelectResponses = [];
state.singleSelectCompleted = 0;
state.failSingleSelectOnce = [];
state.rowCap = Number.POSITIVE_INFINITY;
const legalIncomeRow = {
  id: 'OI-SYNC-NEW', user_id: USER_A.id, income_date: '2027-01-03', name: 'legal-new-income',
  payer: '合成付款方', payee: '合成收款方', order_id: '', amount: 66, expense: 0,
  created_at: '2026-12-30T01:00:00Z', updated_at: '2026-12-30T01:00:00Z',
};
const legalLedgerRow = {
  id: 'SYNC-LEDGER-NEW-LEGAL', user_id: USER_A.id, order_id: 'HT-SYNC-KEEP2', kind: 'customer_receipt',
  amount: 12, occurred_at: '2027-01-03', note: 'legal-new-ledger', source: 'manual',
  created_at: '2026-12-30T01:00:01Z',
};
state.otherIncome = [legalIncomeRow];
state.ledger = [legalLedgerRow];
await page.evaluate(({ income, ledger }) => {
  window.applyRealtimeIncomeChange({ eventType: 'INSERT', new: income });
  window.applyRealtimeLedgerChange({ eventType: 'INSERT', new: ledger });
}, { income: legalIncomeRow, ledger: legalLedgerRow });
await waitUntil(async () => await page.evaluate(() =>
  otherIncomes.some(item => item.id === 'OI-SYNC-NEW') && ledgerTransactions.some(row => row.id === 'SYNC-LEDGER-NEW-LEGAL')
), 10000, 'legal realtime inserts in memory');
await new Promise(resolveDelay => setTimeout(resolveDelay, 220));
const legalInsertState = await page.evaluate(() => ({
  localIncome: JSON.parse(localStorage.getItem(`qizhang-other-income-${currentUser.id}`) || '[]').some(item => item.id === 'OI-SYNC-NEW'),
  incomeName: otherIncomes.find(item => item.id === 'OI-SYNC-NEW')?.name,
  ledgerNote: ledgerTransactions.find(row => row.id === 'SYNC-LEDGER-NEW-LEGAL')?.note,
}));
assert.deepEqual(legalInsertState, { localIncome: true, incomeName: 'legal-new-income', ledgerNote: 'legal-new-ledger' }, 'legal new other-income and ledger rows must display and cache correctly');
await page.click('#journalToggle');
await page.click('[data-view="otherIncome"]');
await waitUntil(async () => ((await page.locator('#otherIncomeTable').innerText()) || '').includes('legal-new-income'), 10000, 'legal new other income on page');
await page.click('[data-view="ledger"]');
await waitUntil(async () => ((await page.locator('#ledgerTable').innerText()) || '').includes('legal-new-ledger'), 10000, 'legal new ledger row on page');

// J1. Delete confirmation failure must keep the tombstone retryable; retry restores the authoritative row.
state.orders = [
  baseOrder('HT-SYNC-KEEP2', 'ORD-SYNC-KEEP2', { user_id: USER_A.id, order_date: '2026-12-20', service_date: '2026-12-21', customer: '快照保留客户', booker: 'snapshot-keep', version: 0 }),
  baseOrder('HT-CONFIRM-RETRY', 'ORD-CONFIRM-RETRY', { user_id: USER_A.id, order_date: '2026-12-19', service_date: '2026-12-20', customer: '确认失败客户', booker: 'confirm-retry-original', version: 3 }),
];
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.some(order => order.id === 'HT-CONFIRM-RETRY')), 30000, 'confirmation retry fixture load');
state.failSingleSelectOnce.push('HT-CONFIRM-RETRY');
await page.evaluate(userId => window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-CONFIRM-RETRY' } }), USER_A.id);
await waitUntil(() => state.failSingleSelectOnce.length === 0, 10000, 'injected delete confirmation failure');
await new Promise(resolveDelay => setTimeout(resolveDelay, 160));
const afterFailedConfirm = await page.evaluate(() => ({
  memory: orders.some(order => order.id === 'HT-CONFIRM-RETRY'),
  local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-CONFIRM-RETRY'),
  pending: realtimeSync.state().tables.orders.some(entry => entry.id === 'HT-CONFIRM-RETRY' && entry.deleted && entry.versionUnknown && !entry.confirmedAbsent),
}));
assert.deepEqual(afterFailedConfirm, { memory: false, local: false, pending: true }, 'a failed confirmation query must not be treated as absence and must stay retryable');
await page.click('[data-view="orders"]');
await waitUntil(async () => !((await page.locator('#orderTable').innerText()) || '').includes('确认失败客户'), 10000, 'failed-confirmation row absent from page');
await page.evaluate(async () => {
  const entry = realtimeSync.state().tables.orders.find(item => item.id === 'HT-CONFIRM-RETRY');
  await confirmMissingVersionDelete('orders', 'HT-CONFIRM-RETRY', entry.seq);
});
await waitUntil(async () => await page.evaluate(() => orders.some(order => order.id === 'HT-CONFIRM-RETRY')), 10000, 'retry confirmation restored row in memory');
await new Promise(resolveDelay => setTimeout(resolveDelay, 220));
const afterRetryConfirm = await page.evaluate(() => ({
  memory: orders.some(order => order.id === 'HT-CONFIRM-RETRY'),
  local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-CONFIRM-RETRY'),
  page: ((document.querySelector('#orderTable')?.innerText) || '').includes('确认失败客户'),
}));
assert.deepEqual(afterRetryConfirm, { memory: true, local: true, page: true }, 'a retried confirmation that finds the server row must restore memory, cache and page');

// J1b. Full-refresh recovery entry after a failed confirmation query (no direct confirmMissingVersionDelete call).
const refreshRecoveryRow = baseOrder('HT-CONFIRM-REFRESH-UI', 'ORD-CONFIRM-REFRESH-UI', {
  user_id: USER_A.id, order_date: '2026-12-17', service_date: '2026-12-18', customer: '刷新恢复客户', booker: 'refresh-recovery-original', version: 4,
});
state.orders = [...state.orders.filter(order => order.id !== refreshRecoveryRow.id), refreshRecoveryRow];
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.some(order => order.id === 'HT-CONFIRM-REFRESH-UI')), 30000, 'full-refresh recovery fixture load');
state.failSingleSelectOnce.push('HT-CONFIRM-REFRESH-UI');
await page.evaluate(userId => window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-CONFIRM-REFRESH-UI' } }), USER_A.id);
await waitUntil(() => state.failSingleSelectOnce.length === 0, 10000, 'injected full-refresh recovery confirmation failure');
await new Promise(resolveDelay => setTimeout(resolveDelay, 160));
const beforeRefreshRecovery = await page.evaluate(() => ({
  memory: orders.some(order => order.id === 'HT-CONFIRM-REFRESH-UI'),
  pending: realtimeSync.state().tables.orders.some(entry => entry.id === 'HT-CONFIRM-REFRESH-UI' && entry.deleted && entry.versionUnknown && !entry.confirmedAbsent),
}));
assert.deepEqual(beforeRefreshRecovery, { memory: false, pending: true }, 'failed confirmation keeps the row tombstoned before a new full refresh');
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.some(order => order.id === 'HT-CONFIRM-REFRESH-UI')), 30000, 'full refresh restored the row that still exists on the server');
await new Promise(resolveDelay => setTimeout(resolveDelay, 220));
const afterRefreshRecovery = await page.evaluate(() => ({
  memory: orders.some(order => order.id === 'HT-CONFIRM-REFRESH-UI' && order.booker === 'refresh-recovery-original'),
  local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-CONFIRM-REFRESH-UI'),
  page: ((document.querySelector('#orderTable')?.innerText) || '').includes('刷新恢复客户'),
  pendingConfirmation: realtimeSync.state().tables.orders.some(entry => entry.id === 'HT-CONFIRM-REFRESH-UI' && entry.deleted && entry.versionUnknown && !entry.confirmedAbsent),
}));
assert.deepEqual(afterRefreshRecovery, { memory: true, local: true, page: true, pendingConfirmation: false }, 'a successful full refresh is a real recovery entry for a failed confirmation query');

// J2. Missing-version deletes of other income and ledger rows: page/cache cleanup after server confirms absence.
state.otherIncome = [];
state.ledger = [];
await page.evaluate(userId => {
  window.applyRealtimeIncomeChange({ eventType: 'DELETE', old: { user_id: userId, id: 'OI-SYNC-NEW' } });
  window.applyRealtimeLedgerChange({ eventType: 'DELETE', old: { id: 'SYNC-LEDGER-NEW-LEGAL' } });
}, USER_A.id);
await waitUntil(async () => await page.evaluate(() => {
  const tables = realtimeSync.state().tables;
  return !otherIncomes.some(item => item.id === 'OI-SYNC-NEW')
    && !ledgerTransactions.some(row => row.id === 'SYNC-LEDGER-NEW-LEGAL')
    && tables.other_income.some(entry => entry.id === 'OI-SYNC-NEW' && entry.confirmedAbsent)
    && tables.ledger_transactions.some(entry => entry.id === 'SYNC-LEDGER-NEW-LEGAL' && entry.confirmedAbsent);
}), 10000, 'income and ledger deletes confirmed absent');
await new Promise(resolveDelay => setTimeout(resolveDelay, 220));
assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem(`qizhang-other-income-${currentUser.id}`) || '[]').some(item => item.id === 'OI-SYNC-NEW')), false, 'deleted other income must be removed from local cache');
await page.click('#journalToggle');
await page.click('[data-view="otherIncome"]');
await waitUntil(async () => !((await page.locator('#otherIncomeTable').innerText()) || '').includes('legal-new-income'), 10000, 'deleted other income removed from page');
await page.click('[data-view="ledger"]');
await waitUntil(async () => !((await page.locator('#ledgerTable').innerText()) || '').includes('legal-new-ledger'), 10000, 'deleted ledger removed from page');

// J3. Account A's delete-confirmation query returns after B logs in: B memory, cache, page and subscription stay untouched.
const lateAOrder = baseOrder('HT-A-LATE-CONFIRM', 'ORD-A-LATE-CONFIRM', {
  user_id: USER_A.id, order_date: '2026-12-18', service_date: '2026-12-19', customer: 'A 待确认客户', booker: 'A-late-booker', version: 4,
});
const bIsolatedOrder = baseOrder('HT-B-LATE-ISOLATED', 'ORD-B-LATE-ISOLATED', {
  user_id: USER_B.id, order_date: '2026-12-18', service_date: '2026-12-19', customer: 'B 独立客户', booker: 'B-isolated-booker', version: 2,
});
state.orders = [lateAOrder, bIsolatedOrder];
state.otherIncome = [{
  id: 'OI-A-LATE', user_id: USER_A.id, income_date: '2027-01-03', name: 'A-late-income',
  payer: '付款方', payee: '收款方', order_id: '', amount: 30, expense: 0,
  created_at: '2026-12-30T02:00:00Z', updated_at: '2026-12-30T02:00:00Z',
}];
state.ledger = [{
  id: 'SYNC-LEDGER-A-LATE', user_id: USER_A.id, order_id: 'HT-A-LATE-CONFIRM', kind: 'customer_receipt',
  amount: 5, occurred_at: '2026-12-29', note: 'A-late-ledger', source: 'manual', created_at: '2026-12-30T02:00:01Z',
}];
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.some(order => order.id === 'HT-A-LATE-CONFIRM') && otherIncomes.some(item => item.id === 'OI-A-LATE') && ledgerTransactions.some(row => row.id === 'SYNC-LEDGER-A-LATE')), 30000, 'account A late-confirmation fixture');
state.holdSingleSelect = true;
state.heldSingleSelectRequests = [];
await page.evaluate(userId => window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-A-LATE-CONFIRM' } }), USER_A.id);
await waitUntil(() => state.heldSingleSelectRequests.length > 0, 10000, 'account A delete confirmation requested');
assert.equal(await page.evaluate(() => orders.some(order => order.id === 'HT-A-LATE-CONFIRM')), false, 'A row must be removed locally before its confirmation returns');
await signOut('account A while delete confirmation is pending');
await login(USER_B, 'account B while A confirmation is pending');
await page.click('[data-view="orders"]');
await waitUntil(async () => ((await page.locator('#orderTable').innerText()) || '').includes('B 独立客户'), 10000, 'B own order rendered after account switch');
await new Promise(resolveDelay => setTimeout(resolveDelay, 220));
const readBState = () => page.evaluate(bId => ({
  orderIds: orders.map(order => order.id),
  incomeIds: otherIncomes.map(item => item.id),
  ledgerIds: ledgerTransactions.map(row => row.id),
  localOrders: JSON.parse(localStorage.getItem(`qizhang-orders-${bId}`) || '[]').map(order => order.id),
  localIncome: JSON.parse(localStorage.getItem(`qizhang-other-income-${bId}`) || '[]').map(item => item.id),
  tableText: (document.querySelector('#orderTable')?.innerText) || '',
  channels: typeof supabaseClient.getChannels === 'function' ? supabaseClient.getChannels().map(channel => channel.topic) : [],
}), USER_B.id);
const bBeforeLateRelease = await readBState();
assert.deepEqual(bBeforeLateRelease.orderIds, ['HT-B-LATE-ISOLATED'], 'B must only load its own order');
assert.deepEqual(bBeforeLateRelease.localOrders, ['HT-B-LATE-ISOLATED'], 'B local order cache must only contain B data');
assert.deepEqual(bBeforeLateRelease.incomeIds, [], 'A other income must not leak into B memory');
assert.deepEqual(bBeforeLateRelease.localIncome, [], 'A other income must not leak into B cache');
assert.match(bBeforeLateRelease.tableText, /B 独立客户/, 'B page must show its own order');
assert.doesNotMatch(bBeforeLateRelease.tableText, /A 待确认客户/, 'B page must not show A order');
assert.ok(bBeforeLateRelease.channels.length <= 1, 'relogin must not leave duplicate realtime subscriptions');
if (bBeforeLateRelease.channels.length) assert.match(bBeforeLateRelease.channels[0], new RegExp(USER_B.id), 'the remaining subscription must belong to B');
state.holdSingleSelect = false;
for (const release of state.heldSingleSelectRequests.splice(0)) release();
await new Promise(resolveDelay => setTimeout(resolveDelay, 500));
const bAfterLateRelease = await readBState();
assert.deepEqual(bAfterLateRelease, bBeforeLateRelease, 'A late confirmation response must not change B memory, local cache, page or subscriptions');
assert.ok((await page.locator('#cloudStatus').textContent() || '').includes('云端数据'), 'B cloud status must remain intact after A late confirmation');
console.log('Legal realtime inserts, delete-confirmation retry and late-confirmation account isolation passed');

// J4. R4-01 same-account timing: a full refresh confirms absence, then an older single-row confirmation response returns its already-read old row.
await signOut('account B before same-account stale confirmation');
await login(USER_A, 'account A for same-account stale confirmation');
const sameAccountStaleRow = baseOrder('HT-A-SAME-STALE', 'ORD-A-SAME-STALE', {
  user_id: USER_A.id, order_date: '2026-12-16', service_date: '2026-12-17', customer: '同账号旧响应客户', booker: 'stale-response-before-refresh', version: 7,
});
state.orders = [sameAccountStaleRow, bIsolatedOrder];
state.otherIncome = [];
state.ledger = [];
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => orders.some(order => order.id === 'HT-A-SAME-STALE')), 30000, 'same-account stale-confirmation fixture load');
state.holdSingleSelect = false;
state.holdSingleSelectResponse = true;
state.heldSingleSelectResponses = [];
const singleSelectCompletedBefore = state.singleSelectCompleted;
await page.evaluate(userId => window.applyRealtimeOrderChange({ eventType: 'DELETE', old: { user_id: userId, id: 'HT-A-SAME-STALE' } }), USER_A.id);
await waitUntil(() => state.heldSingleSelectResponses.length > 0, 10000, 'single-row confirmation response delayed after reading the old row');
assert.equal(await page.evaluate(() => orders.some(order => order.id === 'HT-A-SAME-STALE')), false, 'same-account row must be removed locally before the delayed confirmation returns');
const delayedOldResponse = state.heldSingleSelectResponses[0];
assert.equal(delayedOldResponse.table, 'orders');
assert.equal(delayedOldResponse.id, 'HT-A-SAME-STALE');
const delayedOldResponseRow = Array.isArray(delayedOldResponse.payload) ? delayedOldResponse.payload[0] : delayedOldResponse.payload;
assert.equal(delayedOldResponseRow?.id, 'HT-A-SAME-STALE', 'the delayed response must already hold the old row read before refresh');
assert.equal(delayedOldResponseRow?.booker, 'stale-response-before-refresh');
// 服务端之后删除该行；真实完整刷新入口成功并确认其不存在。
state.orders = state.orders.filter(order => order.id !== 'HT-A-SAME-STALE');
await page.evaluate(async () => { await loadCloudData({ allowMigration: false }); });
await waitUntil(async () => await page.evaluate(() => {
  const entry = realtimeSync.state().tables.orders.find(item => item.id === 'HT-A-SAME-STALE');
  return !orders.some(order => order.id === 'HT-A-SAME-STALE') && entry?.confirmedAbsent === true;
}), 30000, 'full refresh confirmed same-account row absent');
const readSameAccountStaleState = () => page.evaluate(() => {
  const entry = realtimeSync.state().tables.orders.find(item => item.id === 'HT-A-SAME-STALE');
  return {
    memory: orders.some(order => order.id === 'HT-A-SAME-STALE'),
    local: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').some(order => order.id === 'HT-A-SAME-STALE'),
    page: ((document.querySelector('#orderTable')?.innerText) || '').includes('同账号旧响应客户'),
    confirmedAbsent: entry?.confirmedAbsent === true,
    pendingConfirmation: Boolean(entry?.deleted && entry.versionUnknown && !entry.confirmedAbsent),
  };
});
const beforeSameAccountRelease = await readSameAccountStaleState();
assert.deepEqual(beforeSameAccountRelease, { memory: false, local: false, page: false, confirmedAbsent: true, pendingConfirmation: false }, 'the successful full refresh must leave memory, cache, page and tombstone all absent before the old response is released');
state.holdSingleSelectResponse = false;
for (const held of state.heldSingleSelectResponses.splice(0)) held.resolve();
await waitUntil(() => state.singleSelectCompleted >= singleSelectCompletedBefore + 1, 10000, 'delayed single-row response actually completed');
await new Promise(resolveDelay => setTimeout(resolveDelay, 300));
const afterSameAccountRelease = await readSameAccountStaleState();
assert.deepEqual(afterSameAccountRelease, beforeSameAccountRelease, 'after the delayed old response completes, same-account memory, local cache, page and confirmed-absent tombstone must all stay empty');
console.log('Same-account stale confirmation response after complete refresh preserved absence');

// R5-02. A save-success refresh can be superseded by a newer same-account load.
// The caller must only skip local invalidation when data truly committed.
await context.close();

const resetR5SaveFixture = (includeB = false) => {
  state.holdLedgerResponses = false;
  state.heldLedgerRequests = [];
  state.failNextOrdersLoad = false;
  state.failOrdersForCursor = false;
  state.rowCap = Number.POSITIVE_INFINITY;
  state.holdImportBatchLookup = false;
  state.batchLookupStarted = 0;
  state.releaseBatchLookups = [];
  state.holdSingleSelect = false;
  state.heldSingleSelectRequests = [];
  state.holdSingleSelectResponse = false;
  state.heldSingleSelectResponses = [];
  state.failSingleSelectOnce = [];
  state.singleSelectCompleted = 0;
  state.failNextSave = false;
  state.saveCalls = [];
  state.commitCalls = [];
  state.responseCounts = { orders: 0, other_income: 0, ledger_transactions: 0 };
  state.otherIncome = [];
  state.ledger = [];
  state.importBatches = [];
  state.orders = [
    baseOrder('HT-E2E-EDIT', 'ORD-E2E-EDIT', {
      order_date: '2026-12-31',
      service_date: '2027-01-01',
      customer: 'R5 并发保存客户',
      booker: 'BeforeSave',
      gmv: 100,
      cost: 80,
      received: 100,
      version: 7,
    }),
  ];
  if (includeB) {
    state.orders.push(baseOrder('HT-R5-B-ONLY', 'ORD-R5-B-ONLY', {
      user_id: USER_B.id,
      customer: 'R5 B 账号隔离客户',
      booker: 'B-isolated-booker',
      order_date: '2026-12-31',
      service_date: '2027-01-01',
      version: 2,
    }));
  }
};

const openR5SavePage = async () => {
  const opened = await openIsolatedPage(T0);
  try {
    const savePage = opened.isolatedPage;
    await savePage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await loginIsolated(savePage, USER_A, 'R5-02 account A');
    await savePage.click('[data-view="orders"]');
    await savePage.waitForSelector('[data-open-order="HT-E2E-EDIT"]:visible');
    await savePage.click('[data-open-order="HT-E2E-EDIT"]:visible');
    await savePage.waitForSelector('#detailDialog[open]');
    await savePage.click('#editOrder');
    await savePage.waitForSelector('#orderDialog[open]');
    await savePage.fill('#booker', 'CodexChanged');
    return opened;
  } catch (error) {
    await opened.isolatedContext.close();
    throw error;
  }
};

const beginR5SaveWithDelayedRefresh = async savePage => {
  const saveCallsBefore = state.saveCalls.length;
  const responsesBefore = { ...state.responseCounts };
  const renderBefore = await savePage.evaluate(() => ({
    orders: viewRender.state().renderCounts.orders || 0,
    dashboard: viewRender.state().renderCounts.dashboard || 0,
  }));
  state.holdLedgerResponses = true;
  await savePage.click('#formSubmit');
  await waitUntil(() => state.saveCalls.length === saveCallsBefore + 1, 10000, 'R5-02 save RPC');
  try {
    await waitUntil(() => state.heldLedgerRequests.length > 0
      && state.responseCounts.orders >= responsesBefore.orders + 5
      && state.responseCounts.other_income >= responsesBefore.other_income + 3, 15000, 'R5-02 save refresh completed order/income reads and is waiting for delayed ledger');
  } catch (error) {
    throw new Error(`R5-02 save refresh did not reach the expected delayed-ledger state: held=${state.heldLedgerRequests.length} ordersDelta=${state.responseCounts.orders - responsesBefore.orders} incomeDelta=${state.responseCounts.other_income - responsesBefore.other_income} ledgerDelta=${state.responseCounts.ledger_transactions - responsesBefore.ledger_transactions} saveCalls=${state.saveCalls.length} saveCallTotal=${saveCallsBefore}`, { cause: error });
  }
  return { saveCallsBefore, responsesBefore, renderBefore, heldA: state.heldLedgerRequests[0] };
};

const readR5SaveUi = savePage => savePage.evaluate(() => {
  const saved = orders.find(order => order.id === 'HT-E2E-EDIT');
  const cached = JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').find(order => order.id === 'HT-E2E-EDIT');
  return {
    userId: currentUser?.id,
    memoryBooker: saved?.booker || '',
    detailText: (byId('detailContent')?.textContent) || '',
    listText: (byId('orderTable')?.textContent) || '',
    cacheBooker: cached?.booker || '',
    orderDialogOpen: byId('orderDialog').open,
    detailOpen: byId('detailDialog').open,
    activeView,
    ordersRenders: viewRender.state().renderCounts.orders || 0,
    dashboardRenders: viewRender.state().renderCounts.dashboard || 0,
  };
});

const waitR5SavedDetail = (savePage, expectedBooker, label) => waitUntil(async () => await savePage.evaluate(booker => (
  byId('detailDialog').open && ((byId('detailContent')?.textContent) || '').includes(booker)
), expectedBooker), 10000, label);

const assertR5SavedVisible = (ui, expectedBooker, label) => {
  assert.equal(ui.memoryBooker, expectedBooker, `${label}: memory must expose the saved/newer value`);
  assert.ok(ui.detailText.includes(expectedBooker), `${label}: open detail must expose the saved/newer value`);
  assert.ok(ui.listText.includes(expectedBooker), `${label}: visible order list must expose the saved/newer value`);
  assert.equal(ui.cacheBooker, expectedBooker, `${label}: account cache must expose the saved/newer value`);
  assert.equal(ui.orderDialogOpen, false, `${label}: edit dialog must close after save`);
  assert.equal(ui.detailOpen, true, `${label}: saved order detail must open`);
  assert.equal(ui.activeView, 'orders', `${label}: successful save must return to orders`);
};

const readR5DashboardExpectation = savePage => savePage.evaluate(() => {
  const snapshot = dashboardSnapshot(dashboardPeriodWindow());
  return {
    netText: compactCurrency(snapshot.net),
    metaText: `订单业务利润 ${compactCurrency(snapshot.orderProfit)} · 其它收入净额 ${compactCurrency(snapshot.otherNet)} · ${snapshot.orders.length} 笔订单 / ${snapshot.incomes.length} 笔其它收入`,
    orderIds: snapshot.orders.map(order => order.id),
  };
});

const assertR5DashboardRefreshed = async (savePage, dashboardRendersBefore, label) => {
  const expected = await readR5DashboardExpectation(savePage);
  await savePage.click('[data-view="dashboard"]');
  await waitUntil(async () => await savePage.evaluate(({ renders, orderIds }) => {
    const snapshot = dashboardSnapshot(dashboardPeriodWindow());
    return activeView === 'dashboard'
      && (viewRender.state().renderCounts.dashboard || 0) === renders
      && JSON.stringify(snapshot.orders.map(order => order.id)) === JSON.stringify(orderIds);
  }, { renders: dashboardRendersBefore + 1, orderIds: expected.orderIds }), 15000, `${label} dashboard render`);
  await waitDashboardSettled(savePage, expected, `${label} dashboard`);
  const actual = await savePage.evaluate(() => ({
    netText: byId('heroGmv').textContent.trim(),
    metaText: byId('heroMeta').textContent.trim(),
    dashboardRenders: viewRender.state().renderCounts.dashboard || 0,
    orderIds: dashboardSnapshot(dashboardPeriodWindow()).orders.map(order => order.id),
  }));
  assert.equal(actual.netText, expected.netText, `${label}: workbench net must match current data`);
  assert.equal(actual.metaText, expected.metaText, `${label}: workbench order count/profit must match current data`);
  assert.deepEqual(actual.orderIds, expected.orderIds, `${label}: workbench detail window must match current data`);
  assert.equal(actual.dashboardRenders, dashboardRendersBefore + 1, `${label}: hidden workbench must refresh once after invalidating save`);
};

// R5-02a. A's save refresh is superseded by B; B then fails. A never committed,
// so the local saved value and hidden-workbench invalidation must still become visible.
{
  resetR5SaveFixture();
  const opened = await openR5SavePage();
  const savePage = opened.isolatedPage;
  try {
    const save = await beginR5SaveWithDelayedRefresh(savePage);
    state.failNextOrdersLoad = true;
    const bResult = await savePage.evaluate(async () => {
      try {
        return await loadCloudData({ allowMigration: false, silent: true });
      } catch (error) {
        return { status: 'failed', message: error?.message || String(error) };
      }
    });
    assert.equal(bResult.status, 'failed', 'R5-02a: newer same-account load B must fail in the fixture');
    state.holdLedgerResponses = false;
    for (const release of state.heldLedgerRequests.splice(0)) release();
    await waitR5SavedDetail(savePage, 'CodexChanged', 'R5-02a save detail');
    const ui = await readR5SaveUi(savePage);
    assertR5SavedVisible(ui, 'CodexChanged', 'R5-02a');
    assert.equal(ui.ordersRenders, save.renderBefore.orders + 1, 'R5-02a: superseded save must render the rescued orders list once');
    await savePage.click('#detailDialog [data-close="detailDialog"]');
    const afterClose = await readR5SaveUi(savePage);
    assert.equal(afterClose.detailOpen, false);
    assert.ok(afterClose.listText.includes('CodexChanged'), 'R5-02a: visible list must still show the saved value after closing detail');
    assert.equal(afterClose.ordersRenders, save.renderBefore.orders + 1, 'R5-02a: closing detail must not rebuild the order list');
    assert.equal(state.saveCalls.length, save.saveCallsBefore + 1, 'R5-02a: save RPC must run exactly once');
    await assertR5DashboardRefreshed(savePage, save.renderBefore.dashboard, 'R5-02a');
    console.log('R5-02a superseded save + B failure: detail/list/cache updated, dashboard invalidated, one save RPC');
  } finally {
    state.holdLedgerResponses = false;
    for (const release of state.heldLedgerRequests.splice(0)) release();
    await opened.isolatedContext.close();
  }
}

// R5-02b. B commits before A returns. A's caller may rely on that newer committed
// data and must not invalidate/render the order list a second time.
{
  resetR5SaveFixture();
  const opened = await openR5SavePage();
  const savePage = opened.isolatedPage;
  try {
    const save = await beginR5SaveWithDelayedRefresh(savePage);
    const responsesBeforeB = { ...state.responseCounts };
    const bPromise = savePage.evaluate(async () => {
      try {
        return await loadCloudData({ allowMigration: false, silent: true });
      } catch (error) {
        return { status: 'failed', message: error?.message || String(error) };
      }
    });
    await waitUntil(() => state.heldLedgerRequests.length >= 2
      && state.responseCounts.orders >= responsesBeforeB.orders + 5
      && state.responseCounts.other_income >= responsesBeforeB.other_income + 3, 15000, 'R5-02b newer load waiting for delayed ledger');
    const heldB = state.heldLedgerRequests[1];
    assert.equal(typeof heldB, 'function', 'R5-02b: newer load must have its own held ledger request');
    state.holdLedgerResponses = false;
    heldB();
    const bResult = await bPromise;
    assert.equal(bResult.status, 'committed', 'R5-02b: the newer same-account load B must commit');
    state.holdLedgerResponses = false;
    save.heldA();
    await waitR5SavedDetail(savePage, 'CodexChanged', 'R5-02b save detail');
    const ui = await readR5SaveUi(savePage);
    assertR5SavedVisible(ui, 'CodexChanged', 'R5-02b');
    assert.equal(ui.ordersRenders, save.renderBefore.orders + 1, 'R5-02b: B commit must be the only order-list render after save');
    assert.equal(state.saveCalls.length, save.saveCallsBefore + 1, 'R5-02b: save RPC must run exactly once');
    await savePage.click('#detailDialog [data-close="detailDialog"]');
    assert.ok((await readR5SaveUi(savePage)).listText.includes('CodexChanged'), 'R5-02b: closing detail must preserve the committed list');
    await assertR5DashboardRefreshed(savePage, save.renderBefore.dashboard, 'R5-02b');
    console.log('R5-02b superseded save + B success: one order-list render, current detail/list/cache, one save RPC');
  } finally {
    state.holdLedgerResponses = false;
    for (const release of state.heldLedgerRequests.splice(0)) release();
    await opened.isolatedContext.close();
  }
}

// R5-02c. Account switch while A's post-save refresh is pending: A's late load or
// callback must not touch B's memory, cache, page, subscription or render counters.
{
  resetR5SaveFixture(true);
  const opened = await openR5SavePage();
  const savePage = opened.isolatedPage;
  try {
    const save = await beginR5SaveWithDelayedRefresh(savePage);
    state.holdLedgerResponses = false;
    await savePage.evaluate(() => {
      byId('signOut').click();
      byId('orderDialog').close();
    });
    await waitUntil(() => savePage.locator('#authEmail').isVisible(), 15000, 'R5-02c login form after account A signs out');
    await loginIsolated(savePage, USER_B, 'R5-02c account B');
    const expectedB = await readR5DashboardExpectation(savePage);
    await savePage.click('[data-view="dashboard"]');
    await waitUntil(() => savePage.evaluate(() => activeView === 'dashboard'), 10000, 'R5-02c B initial dashboard render');
    await waitDashboardSettled(savePage, expectedB, 'R5-02c B initial dashboard');
    const bInitialDashboard = await savePage.evaluate(() => ({
      netText: byId('heroGmv').textContent.trim(),
      metaText: byId('heroMeta').textContent.trim(),
      dashboardRenders: viewRender.state().renderCounts.dashboard || 0,
      orderIds: dashboardSnapshot(dashboardPeriodWindow()).orders.map(order => order.id),
    }));
    assert.equal(bInitialDashboard.netText, expectedB.netText, 'R5-02c: initial B workbench net must reflect B data');
    assert.equal(bInitialDashboard.metaText, expectedB.metaText, 'R5-02c: initial B workbench summary must reflect B data');
    assert.deepEqual(bInitialDashboard.orderIds, ['HT-R5-B-ONLY'], 'R5-02c: initial B workbench detail must contain only B data');
    await savePage.click('[data-view="orders"]');
    await savePage.waitForSelector('[data-open-order="HT-R5-B-ONLY"]:visible');
    const readBState = () => savePage.evaluate(aId => ({
      userId: currentUser?.id || '',
      orderIds: orders.map(order => order.id),
      orderBookers: orders.map(order => order.booker),
      localOrders: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').map(order => order.id),
      localBookers: JSON.parse(localStorage.getItem(`qizhang-orders-${currentUser.id}`) || '[]').map(order => order.booker),
      aCacheBooker: JSON.parse(localStorage.getItem(`qizhang-orders-${aId}`) || '[]').find(order => order.id === 'HT-E2E-EDIT')?.booker || '',
      tableText: (byId('orderTable')?.textContent) || '',
      activeView,
      orderDialogOpen: byId('orderDialog').open,
      detailOpen: byId('detailDialog').open,
      ordersRenders: viewRender.state().renderCounts.orders || 0,
      dashboardRenders: viewRender.state().renderCounts.dashboard || 0,
      channels: typeof supabaseClient.getChannels === 'function' ? supabaseClient.getChannels().map(channel => channel.topic) : [],
    }), USER_A.id);
    const beforeLateA = await readBState();
    assert.equal(beforeLateA.userId, USER_B.id);
    assert.deepEqual(beforeLateA.orderIds, ['HT-R5-B-ONLY'], 'R5-02c: B memory must contain only B data');
    assert.deepEqual(beforeLateA.localOrders, ['HT-R5-B-ONLY'], 'R5-02c: B cache must contain only B data');
    assert.ok(beforeLateA.tableText.includes('R5 B 账号隔离客户'), 'R5-02c: B page must show B data');
    assert.doesNotMatch(beforeLateA.tableText, /R5 并发保存客户/, 'R5-02c: B page must not show A data');
    assert.equal(beforeLateA.aCacheBooker, 'CodexChanged', 'R5-02c: A account cache must retain its own saved value before the late refresh returns');
    assert.ok(beforeLateA.channels.length <= 1, 'R5-02c: B must have at most one realtime subscription');
    if (beforeLateA.channels.length) assert.match(beforeLateA.channels[0], new RegExp(USER_B.id));
    const ledgerBeforeRelease = state.responseCounts.ledger_transactions;
    for (const release of state.heldLedgerRequests.splice(0)) release();
    await waitUntil(() => state.responseCounts.ledger_transactions >= ledgerBeforeRelease + 1, 10000, 'R5-02c delayed A ledger response completed');
    await savePage.clock.runFor(50);
    const afterLateA = await readBState();
    assert.deepEqual(afterLateA, beforeLateA, 'R5-02c: A late refresh/callback must not change B memory, cache, page, subscriptions or render counts');
    assert.equal(state.saveCalls.length, save.saveCallsBefore + 1, 'R5-02c: account switch must not add or repeat a save RPC');
    await savePage.click('[data-view="dashboard"]');
    await waitUntil(() => savePage.evaluate(() => activeView === 'dashboard'), 10000, 'R5-02c B dashboard');
    await waitDashboardSettled(savePage, expectedB, 'R5-02c B dashboard');
    const bDashboard = await savePage.evaluate(() => ({
      netText: byId('heroGmv').textContent.trim(),
      metaText: byId('heroMeta').textContent.trim(),
      dashboardRenders: viewRender.state().renderCounts.dashboard || 0,
      orderIds: dashboardSnapshot(dashboardPeriodWindow()).orders.map(order => order.id),
    }));
    assert.equal(bDashboard.netText, expectedB.netText, 'R5-02c: B workbench net must reflect B data');
    assert.equal(bDashboard.metaText, expectedB.metaText, 'R5-02c: B workbench summary must reflect B data');
    assert.deepEqual(bDashboard.orderIds, ['HT-R5-B-ONLY'], 'R5-02c: B workbench detail must contain only B data');
    assert.equal(bDashboard.dashboardRenders, beforeLateA.dashboardRenders, 'R5-02c: A late refresh must not invalidate B dashboard');
    console.log('R5-02c save refresh + account switch: B memory/cache/page/subscription/dashboard remain isolated, A cache keeps its saved value');
  } finally {
    state.holdLedgerResponses = false;
    for (const release of state.heldLedgerRequests.splice(0)) release();
    await opened.isolatedContext.close();
  }
}

// R5-02d. A newer realtime value arrives while the save's own refresh is pending.
// The save callback may render/local-cache visibility but must not reinstate its older local snapshot.
{
  resetR5SaveFixture();
  const opened = await openR5SavePage();
  const savePage = opened.isolatedPage;
  try {
    const save = await beginR5SaveWithDelayedRefresh(savePage);
    state.failNextOrdersLoad = true;
    const bResult = await savePage.evaluate(async () => {
      try {
        return await loadCloudData({ allowMigration: false, silent: true });
      } catch (error) {
        return { status: 'failed', message: error?.message || String(error) };
      }
    });
    assert.equal(bResult.status, 'failed');
    const realtimeRow = {
      ...state.orders.find(order => order.id === 'HT-E2E-EDIT'),
      version: 9,
      booker: 'RealtimeNewer',
      updated_at: '2026-12-30T00:00:09Z',
    };
    await savePage.evaluate(row => {
      window.applyRealtimeOrderChange({ eventType: 'UPDATE', new: row });
      flushRealtimeUpdates();
    }, realtimeRow);
    state.holdLedgerResponses = false;
    for (const release of state.heldLedgerRequests.splice(0)) release();
    await waitR5SavedDetail(savePage, 'RealtimeNewer', 'R5-02d realtime detail');
    const ui = await readR5SaveUi(savePage);
    assertR5SavedVisible(ui, 'RealtimeNewer', 'R5-02d');
    assert.equal(state.saveCalls.length, save.saveCallsBefore + 1, 'R5-02d: save RPC must still run exactly once');
    assert.equal(state.saveCalls[save.saveCallsBefore].p_order.booker, 'CodexChanged', 'R5-02d: save RPC must carry the value from its own form');
console.log('R5-02d save callback preserves a newer realtime value in memory, detail, visible list and cache');
  } finally {
    state.holdLedgerResponses = false;
    for (const release of state.heldLedgerRequests.splice(0)) release();
    await opened.isolatedContext.close();
  }
}

{
  const opened = await openIsolatedPage();
  try {
    await opened.isolatedPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await loginIsolated(opened.isolatedPage, USER_A, 'round6 stage1');
    await checkRound6Stage2(opened.isolatedPage);
    await checkRound6Stage2Visual(opened.isolatedPage);
    await checkRound6Stage3(opened.isolatedPage);
    await checkRound6Stage4(opened.isolatedPage);
    await checkRound6Stage4Visual(opened.isolatedPage);
    await checkRound6Stage1(opened.isolatedPage);
  } finally {
    await opened.isolatedContext.close();
  }
}

{
  const opened = await openIsolatedPage();
  try {
    await opened.isolatedPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await loginIsolated(opened.isolatedPage, USER_A, 'round6 rework');
    await checkRound6ReworkCritical(opened.isolatedPage);
  } finally {
    await opened.isolatedContext.close();
  }
}

console.log('Browser E2E (Edge + mocked multi-account Supabase backend + fake Beijing clock) passed');
console.log(`RPC calls observed: ${state.rpcNames.join(', ')}`);
await browser.close();
await new Promise(resolveClose => server.close(resolveClose));
