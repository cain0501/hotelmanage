import assert from 'node:assert/strict';
import { handleExchangeRates } from '../supabase/functions/exchange-rates/handler.ts';
import {
  ONLINE_EXCHANGE_RATE_URL,
  SUPPORTED_FX_CURRENCIES,
} from '../supabase/functions/_shared/currency.ts';
import { createFakeSupabase } from './support/fake-supabase.mjs';

const users = {
  admin: { id: 'u-admin', email: 'admin@example.test' },
  employee: { id: 'u-employee', email: 'employee@example.test' },
};
const profiles = [
  { user_id: users.admin.id, role: 'admin', account_status: 'approved' },
  { user_id: users.employee.id, role: 'employee', account_status: 'approved' },
];
const envValues = {
  SUPABASE_URL: 'https://example.supabase.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
};
const env = name => envValues[name];
const fixedNow = () => new Date('2027-01-01T14:00:00.000Z');
const migrationHint = '20270101133000_currency_exchange_rates.sql';

function completeRates(usd = 6.67628051) {
  return SUPPORTED_FX_CURRENCIES.map(item => ({
    currency_code: item.code,
    currency_name: item.name,
    cny_per_unit: item.code === 'USD' ? usd : 1.25,
    source: 'seed',
    source_updated_at: '2027-01-01T00:02:31Z',
    updated_at: '2027-01-01T00:02:31Z',
  }));
}

function makeBackend(options = {}) {
  return createFakeSupabase({
    usersByToken: { 'admin-token': users.admin, 'employee-token': users.employee },
    tables: {
      profiles,
      currency_exchange_rates: options.rates || completeRates(),
      admin_audit_logs: [],
    },
    tableErrors: options.tableErrors,
    primaryKeys: {
      profiles: ['user_id'],
      currency_exchange_rates: ['currency_code'],
      admin_audit_logs: [],
    },
  });
}

function request(token, body) {
  return new Request('https://example.supabase.test/functions/v1/exchange-rates', {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function call(backend, token, body, fetchImpl) {
  const response = await handleExchangeRates(request(token, body), {
    env,
    createClient: backend.createClient,
    fetchImpl,
    now: fixedNow,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* plain error text */ }
  return { response, status: response.status, json, text };
}

// Authentication and authorization.
{
  const backend = makeBackend();
  const noAuth = await call(backend, null, { action: 'list' });
  assert.equal(noAuth.status, 401);
  const employee = await call(backend, 'employee-token', { action: 'list' });
  assert.equal(employee.status, 403);
  const admin = await call(backend, 'admin-token', { action: 'list' });
  assert.equal(admin.status, 200);
  assert.equal(admin.json.data.baseCurrency, 'CNY');
  assert.equal(admin.json.data.schemaReady, true);
  assert.equal(admin.json.data.rates.length, SUPPORTED_FX_CURRENCIES.length);
  assert.equal(admin.json.data.rates.find(item => item.currency_code === 'USD').cny_per_unit, 6.67628051);
}

// Manual save updates all supported rows, records the actor and writes an audit entry.
{
  const backend = makeBackend();
  const rates = completeRates(7.1).map(item => ({ currency_code: item.currency_code, cny_per_unit: item.code || item.cny_per_unit }));
  const saved = await call(backend, 'admin-token', { action: 'save', rates });
  assert.equal(saved.status, 200);
  const usd = backend.rows('currency_exchange_rates').find(item => item.currency_code === 'USD');
  assert.equal(usd.cny_per_unit, 7.1);
  assert.equal(usd.source, 'manual');
  assert.equal(usd.updated_by, users.admin.id);
  assert.equal(usd.source_updated_at, '2027-01-01T14:00:00.000Z');
  assert.equal(saved.json.data.rates.find(item => item.currency_code === 'USD').source, 'manual');
  assert.equal(backend.rows('admin_audit_logs').some(item => item.action === 'exchange_rates_saved'), true);
}

// Invalid manual input is rejected before writing.
{
  const backend = makeBackend();
  const incomplete = completeRates().filter(item => item.currency_code !== 'JPY').map(item => ({ currency_code: item.currency_code, cny_per_unit: item.cny_per_unit }));
  const rejected = await call(backend, 'admin-token', { action: 'save', rates: incomplete });
  assert.equal(rejected.status, 400);
  assert.match(rejected.json.error, /缺少币种：JPY/);
  assert.equal(backend.rows('currency_exchange_rates').find(item => item.currency_code === 'JPY').cny_per_unit, 1.25);
}

// One-click refresh fetches the live snapshot, inverts it and replaces rates.
{
  const backend = makeBackend();
  const provider = Object.fromEntries(SUPPORTED_FX_CURRENCIES.map(item => [item.code, item.code === 'USD' ? 0.125 : 0.5]));
  const calls = [];
  const fetchImpl = async (input, init) => {
    calls.push({ url: String(input), method: init?.method });
    return new Response(JSON.stringify({
      result: 'success', base_code: 'CNY', time_last_update_unix: 1798761751, rates: provider,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const refreshed = await call(backend, 'admin-token', { action: 'refresh' }, fetchImpl);
  assert.equal(refreshed.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ONLINE_EXCHANGE_RATE_URL);
  const usd = backend.rows('currency_exchange_rates').find(item => item.currency_code === 'USD');
  assert.equal(usd.cny_per_unit, 8);
  assert.equal(usd.source, 'online');
  assert.equal(usd.source_updated_at, '2027-01-01T00:02:31.000Z');
  assert.equal(refreshed.json.data.lastOnlineUpdatedAt, '2027-01-01T00:02:31.000Z');
  assert.equal(backend.rows('currency_exchange_rates').find(item => item.currency_code === 'JPY').cny_per_unit, 2);
  assert.equal(backend.rows('admin_audit_logs').some(item => item.action === 'exchange_rates_refreshed'), true);
}

// A failed remote update must leave existing manual rates untouched.
{
  const backend = makeBackend({ rates: completeRates(6.9) });
  const failed = await call(backend, 'admin-token', { action: 'refresh' }, async () => new Response(JSON.stringify({ result: 'error' }), { status: 200 }));
  assert.equal(failed.status, 502);
  const usd = backend.rows('currency_exchange_rates').find(item => item.currency_code === 'USD');
  assert.equal(usd.cny_per_unit, 6.9);
  assert.equal(usd.source, 'seed');
}

// Missing table: list explains the schema problem; save/refresh fail closed and do not call the network.
{
  const backend = makeBackend({
    tableErrors: { currency_exchange_rates: { code: '42P01', message: 'relation does not exist' } },
  });
  const list = await call(backend, 'admin-token', { action: 'list' });
  assert.equal(list.status, 200);
  assert.equal(list.json.data.schemaReady, false);
  assert.match(list.json.data.schemaMessage, new RegExp(migrationHint));
  const save = await call(backend, 'admin-token', {
    action: 'save', rates: completeRates().map(item => ({ currency_code: item.currency_code, cny_per_unit: item.cny_per_unit })),
  });
  assert.equal(save.status, 503);
  let fetched = 0;
  const refresh = await call(backend, 'admin-token', { action: 'refresh' }, async () => { fetched += 1; return new Response('{}'); });
  assert.equal(refresh.status, 503);
  assert.equal(fetched, 0);
}

console.log('Exchange-rate API regression passed: admin auth, list/save/refresh, online inversion, audit, validation and fail-closed schema handling');
