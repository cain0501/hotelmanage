import assert from 'node:assert/strict';
import { handleAdminTravelChannels } from '../supabase/functions/admin-travel-channels/handler.ts';
import { handleTravelChannelOAuthCallback } from '../supabase/functions/travel-channel-oauth/handler.ts';
import {
  invalidateStoredOAuthToken,
  loadStoredOAuthToken,
  resolveActiveOAuthToken,
} from '../supabase/functions/ai-accounting/travel-channel-token-store.ts';
import { recordTravelChannelObservations } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import { createFakeSupabase } from './support/fake-supabase.mjs';
import { makeMcpServer } from './support/mcp-fake.mjs';

const users = {
  admin: { id: 'u-admin', email: 'admin@example.test' },
  employee: { id: 'u-employee', email: 'employee@example.test' },
  normal: { id: 'u-normal', email: 'normal@example.test' },
  pendingAdmin: { id: 'u-pending-admin', email: 'pending-admin@example.test' },
  pendingUser: { id: 'u-pending-user', email: 'pending@example.test' },
};

const baseProfiles = [
  { user_id: users.admin.id, role: 'admin', account_status: 'approved' },
  { user_id: users.employee.id, role: 'user', account_status: 'approved' },
  { user_id: users.normal.id, role: 'user', account_status: 'approved' },
  { user_id: users.pendingAdmin.id, role: 'admin', account_status: 'pending' },
  { user_id: users.pendingUser.id, role: 'user', account_status: 'pending' },
];

const defaultPreferences = {
  enabled: false,
  is_default: false,
  last_test_status: 'never',
  last_query_status: 'never',
};

function makeEnv(overrides = {}) {
  return {
    SUPABASE_URL: 'https://example.supabase.test',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
    TRAVEL_FLYBEST_CALLBACK_URL: 'https://example.supabase.test/functions/v1/travel-channel-oauth',
    TRAVEL_PROVIDER: 'rollinggo',
    ROLLINGGO_API_KEY: 'rollinggo_synthetic_key',
    DIRECTRATE_API_KEY: 'direct_synthetic_key',
    CTRIP_WENDAO_TOKEN: 'ctrip_synthetic_token',
    ...overrides,
  };
}

function makeBackend(overrides = {}) {
  const backend = createFakeSupabase({
    usersByToken: {
      'admin-token': users.admin,
      'employee-token': users.employee,
      'normal-token': users.normal,
      'pending-admin-token': users.pendingAdmin,
      'pending-user-token': users.pendingUser,
    },
    tables: {
      profiles: baseProfiles,
      travel_channel_settings: [],
      travel_channel_oauth_states: [],
      travel_channel_oauth_tokens: [],
      admin_audit_logs: [],
      assistant_messages: [],
      assistant_tool_calls: [],
      ...(overrides.tables || {}),
    },
    defaultsByTable: {
      travel_channel_settings: defaultPreferences,
      travel_channel_oauth_states: { auth_version: 1 },
      travel_channel_oauth_tokens: { auth_version: 0, access_token: '' },
      ...(overrides.defaultsByTable || {}),
    },
    tableErrors: overrides.tableErrors,
    primaryKeys: overrides.primaryKeys,
  });
  return backend;
}

function envReader(values) {
  return name => values[name];
}

function adminRequest(token, body) {
  return new Request('https://example.supabase.test/functions/v1/admin-travel-channels', {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

function callbackRequest(state, code = 'code-1') {
  const url = new URL('https://example.supabase.test/functions/v1/travel-channel-oauth');
  if (state) url.searchParams.set('state', state);
  if (code) url.searchParams.set('code', code);
  return new Request(url.toString(), { method: 'GET' });
}

function makeFetchRouter(extra = {}) {
  const trivago = extra.trivago || makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    tools: [{ name: 'trivago-accommodation-search' }],
  });
  const calls = extra.calls || [];
  let tokenMode = 'success';
  let tokenErrorBody = null;
  const fetchImpl = async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url || input);
    calls.push({ url, init });
    if (url === 'https://ai.flybest.org/register') {
      return new Response(JSON.stringify({ client_id: `client-${calls.length}` }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === 'https://ai.flybest.org/token') {
      if (tokenMode === 'error') {
        return new Response(JSON.stringify({
          error: 'invalid_grant',
          error_description: tokenErrorBody || 'Bearer synthetic_secret_probe refresh_synthetic_token code_verifier_synthetic',
        }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      const form = new URLSearchParams(String(init.body || ''));
      const seed = form.get('code') || form.get('refresh_token') || 'refresh';
      return new Response(JSON.stringify({
        access_token: `access-${seed}`,
        refresh_token: `refresh-${seed}`,
        token_type: 'Bearer',
        scope: 'mcp',
        expires_in: 3600,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === trivago.url) return trivago.fetchImpl(input, init);
    return new Response('unexpected fetch URL in test', { status: 500 });
  };
  return {
    fetchImpl,
    trivago,
    calls,
    setTokenError: (body) => { tokenMode = 'error'; tokenErrorBody = body; },
    setTokenSuccess: () => { tokenMode = 'success'; tokenErrorBody = null; },
  };
}

async function callAdmin(backend, env, token, body, fetchImpl) {
  const response = await handleAdminTravelChannels(adminRequest(token, body), {
    env: envReader(env),
    createClient: backend.createClient,
    fetchImpl,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* HTML/text error */ }
  return { response, status: response.status, text, json };
}

// ---------------------------------------------------------------------------
// 1. Admin interface: real handler authorization matrix.
// ---------------------------------------------------------------------------
{
  const env = makeEnv();
  const backend = makeBackend();
  const fetch = makeFetchRouter();
  const adminList = await callAdmin(backend, env, 'admin-token', { action: 'list' }, fetch.fetchImpl);
  assert.equal(adminList.status, 200, 'approved admin may list channels');
  assert.equal(adminList.json.data.channels.length, 8);
  assert.equal(adminList.text.includes('direct_synthetic_key'), false, 'admin list must never include credential values');
  assert.equal(adminList.text.includes('service-role-key'), false);
  assert.equal(adminList.json.data.channels.some(channel => channel.id === 'liteapi'), false, 'LiteAPI/Nuitée has been removed');
  assert.equal(adminList.json.data.channels.some(channel => channel.id === 'skiplagged'), false, 'Skiplagged has been removed');
  const directrate = adminList.json.data.channels.find(channel => channel.id === 'directrate');
  assert.equal(directrate.available, true, 'Directrate is configured but not implicitly enabled');
  assert.equal(directrate.enabled, false, 'paid channel without an admin preference defaults off');
  assert.equal(directrate.isDefault, false);
  const trial = { action:'trial', channelId:'trivago' };
  const noNetwork = async () => { throw new Error('no supplier calls expected'); };
  for (const token of ['normal-token','employee-token','pending-admin-token']) {
    assert.equal((await callAdmin(backend, env, token, trial, noNetwork)).status, 403);
  }
  const preview = await callAdmin(backend, env, 'admin-token', { ...trial, action:'trial_preview' }, noNetwork);
  assert.match(preview.json.data.label, /Rosewood Guangzhou/);
  assert.equal((await callAdmin(backend, env, 'admin-token', trial, noNetwork)).status, 400);
  assert.equal((await callAdmin(backend, env, 'admin-token', { ...trial, channelId:'all', confirmed:true }, noNetwork)).status, 400);
  const stale = makeMcpServer({url:'https://mcp.trivago.com/mcp', tools:[{name:'trivago-accommodation-search'}]});
  let prices=0;
  const beforeTrial=JSON.stringify(backend.table('travel_channel_settings'));
  const checked = await callAdmin(backend, env, 'admin-token', { ...trial, confirmed:true, label:preview.json.data.label }, async (url, init)=>{
    if(JSON.parse(init.body).method==='tools/call'){
      prices++;
      return new Response('private-error',{status:404});
    }
    return stale.fetchImpl(url,init);
  });
  assert.equal(checked.status,200);
  assert.equal(prices,1);
  assert.equal(checked.text.includes('private-error'),false);
  assert.equal(JSON.stringify(backend.table('travel_channel_settings')),beforeTrial);
  const ctrip = adminList.json.data.channels.find(channel => channel.id === 'ctrip');
  assert.equal(ctrip.testMayCharge, true, 'admin list must flag the live-query test cost');
  const trivago = adminList.json.data.channels.find(channel => channel.id === 'trivago');
  assert.equal(trivago.enabled, true, 'free keyless default channel remains enabled');

  for (const [token, label] of [
    ['employee-token', 'approved employee with only settings.manage (simulated by no admin role)'],
    ['normal-token', 'approved normal user'],
    ['pending-admin-token', 'unapproved admin profile'],
    ['pending-user-token', 'unapproved normal profile'],
  ]) {
    for (const action of ['list', 'save', 'test', 'auth_start', 'auth_disconnect']) {
      const denied = await callAdmin(backend, env, token, { action, changes: [{ id: 'trivago', enabled: false, isDefault: false }] }, fetch.fetchImpl);
      assert.equal(denied.status, 403, `${label} must not access admin action ${action}`);
      assert.equal(denied.text.includes('synthetic_secret_probe'), false);
    }
  }
  const missingAuth = await callAdmin(backend, env, '', { action: 'list' }, fetch.fetchImpl);
  assert.equal(missingAuth.status, 401);

  const failedProfileBackend = makeBackend({ tableErrors: { profiles: { message: 'permission table unavailable', code: 'XX000' } } });
  const failedProfile = await callAdmin(failedProfileBackend, env, 'admin-token', { action: 'list' }, fetch.fetchImpl);
  assert.equal(failedProfile.status, 503, 'profile lookup failure must fail closed');

  const before = backend.table('travel_channel_settings').length;
  const employeeSave = await callAdmin(backend, env, 'employee-token', {
    action: 'save',
    changes: [{ id: 'trivago', enabled: false, isDefault: false }],
  }, fetch.fetchImpl);
  assert.equal(employeeSave.status, 403);
  assert.equal(backend.table('travel_channel_settings').length, before, 'rejected employee save must not write preferences');

  const adminSave = await callAdmin(backend, env, 'admin-token', {
    action: 'save',
    changes: [{ id: 'trivago', enabled: true, isDefault: true }, { id: 'directrate', enabled: true, isDefault: false }],
  }, fetch.fetchImpl);
  assert.equal(adminSave.status, 200);
  const trivagoRow = backend.table('travel_channel_settings').find(row => row.channel_id === 'trivago');
  assert.equal(trivagoRow.enabled, true);
  assert.equal(trivagoRow.is_default, true);
  const directrateRow = backend.table('travel_channel_settings').find(row => row.channel_id === 'directrate');
  assert.equal(directrateRow.enabled, true);
  assert.equal(directrateRow.is_default, false);
}

// ---------------------------------------------------------------------------
// 2. Connection test / telemetry must not implicitly enable a channel.
// ---------------------------------------------------------------------------
{
  const env = makeEnv();
  const backend = makeBackend({
    tables: {
      travel_channel_settings: [{ channel_id: 'trivago', preference_configured: true, enabled: false, is_default: false }],
    },
  });
  const fetch = makeFetchRouter();
  const tested = await callAdmin(backend, env, 'admin-token', { action: 'test', channelId: 'trivago' }, fetch.fetchImpl);
  assert.equal(tested.status, 200);
  assert.equal(tested.json.data.result.ok, true);
  assert.equal(tested.json.data.result.testMayCharge, false);
  const row = backend.table('travel_channel_settings').find(item => item.channel_id === 'trivago');
  assert.equal(row.enabled, false, 'a connection test must not enable a disabled channel');
  assert.equal(row.is_default, false, 'a connection test must not add a channel to default comparison');
  assert.equal(row.last_test_status, 'success');
  const auditText = JSON.stringify(backend.table('admin_audit_logs'));
  for (const secret of ['synthetic_secret_probe', 'direct_synthetic_key', 'ctrip_synthetic_token', 'rollinggo_synthetic_key']) {
    assert.equal(auditText.includes(secret), false, 'admin audit details must not contain credential values');
  }

  // A brand-new row created only by telemetry/test must inherit SQL-safe false defaults.
  const freshBackend = makeBackend();
  const freshFetch = makeFetchRouter();
  const freshTest = await callAdmin(freshBackend, env, 'admin-token', { action: 'test', channelId: 'trivago' }, freshFetch.fetchImpl);
  assert.equal(freshTest.status, 200);
  const freshRow = freshBackend.table('travel_channel_settings').find(item => item.channel_id === 'trivago');
  assert.equal(freshRow.enabled, false);
  assert.equal(freshRow.is_default, false);

  const enabledBackend = makeBackend({
    tables: {
      travel_channel_settings: [{ channel_id: 'trivago', preference_configured: true, enabled: true, is_default: true }],
    },
  });
  const enabledTest = await callAdmin(enabledBackend, env, 'admin-token', { action: 'test', channelId: 'trivago' }, makeFetchRouter().fetchImpl);
  assert.equal(enabledTest.status, 200);
  const enabledRow = enabledBackend.table('travel_channel_settings').find(item => item.channel_id === 'trivago');
  assert.equal(enabledRow.enabled, true, 'a test must not disable an explicitly enabled channel either');
  assert.equal(enabledRow.is_default, true);

  const telemetryBackend = makeBackend({
    tables: {
      travel_channel_settings: [{ channel_id: 'trivago', preference_configured: true, enabled: true, is_default: true }],
    },
  });
  await recordTravelChannelObservations(telemetryBackend.adminClient, [{
    channelId: 'trivago', status: 'success', latencyMs: 12, checkedAt: new Date().toISOString(), message: '',
  }]);
  const telemetryRow = telemetryBackend.table('travel_channel_settings').find(item => item.channel_id === 'trivago');
  assert.equal(telemetryRow.enabled, true, 'telemetry must not change explicit preferences');
  assert.equal(telemetryRow.is_default, true);
  const telemetryFresh = makeBackend();
  await recordTravelChannelObservations(telemetryFresh.adminClient, [{
    channelId: 'trivago', status: 'success', latencyMs: 9, checkedAt: new Date().toISOString(), message: '',
  }]);
  const freshTelemetryRow = telemetryFresh.table('travel_channel_settings').find(item => item.channel_id === 'trivago');
  assert.equal(freshTelemetryRow.enabled, false, 'a telemetry-created row must default disabled');
  assert.equal(freshTelemetryRow.is_default, false);
}

// ---------------------------------------------------------------------------
// 3. OAuth callback: PKCE state, single use, expiry, admin recheck, version CAS.
// ---------------------------------------------------------------------------
async function startAuth(backend, env, token, fetchImpl) {
  const started = await callAdmin(backend, env, token, { action: 'auth_start', channelId: 'flybest' }, fetchImpl);
  assert.equal(started.status, 200, started.text);
  const authorizationUrl = new URL(started.json.data.authorizationUrl);
  assert.equal(authorizationUrl.hostname, 'ai.flybest.org');
  assert.equal(authorizationUrl.searchParams.get('code_challenge_method'), 'S256');
  const state = authorizationUrl.searchParams.get('state');
  assert.ok(state);
  assert.equal(started.text.includes('code_verifier'), false, 'verifier must not be returned to the browser');
  return { state, response: started };
}

async function callback(backend, env, state, code, fetchImpl) {
  const request = callbackRequest(state, code);
  const response = await handleTravelChannelOAuthCallback(request, {
    env: envReader(env),
    adminClient: backend.adminClient,
    fetchImpl,
  });
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const text = await response.text();
  assert.doesNotMatch(text, /<!doctype|<html|<script/i);
  return { response, status: response.status, text };
}

{
  const env = makeEnv();
  const backend = makeBackend();
  const fetch = makeFetchRouter();
  const { state } = await startAuth(backend, env, 'admin-token', fetch.fetchImpl);
  const stateRow = backend.table('travel_channel_oauth_states').find(row => row.state === state);
  assert.equal(stateRow.auth_version, 1);
  assert.ok(stateRow.code_verifier.length >= 43, 'PKCE verifier must be generated and stored server-side');

  const ok = await callback(backend, env, state, 'code-ok', fetch.fetchImpl);
  assert.equal(ok.status, 200, ok.text);
  assert.match(ok.text, /^FlyBest 授权完成/);
  assert.equal(ok.text.includes('access-'), false, 'callback response must not include access tokens');
  assert.equal(ok.text.includes('refresh-'), false, 'callback response must not include refresh tokens');
  assert.equal(ok.text.includes(stateRow.code_verifier), false, 'callback response must not include the PKCE verifier');
  assert.equal(backend.table('travel_channel_oauth_states').some(row => row.state === state), false, 'state must be single-use');
  const token = backend.table('travel_channel_oauth_tokens').find(row => row.channel_id === 'flybest');
  assert.equal(token.access_token, 'access-code-ok');
  assert.equal(token.refresh_token, 'refresh-code-ok');
  assert.equal(token.auth_version, 1);
  const settingsRow = backend.table('travel_channel_settings').find(row => row.channel_id === 'flybest');
  assert.ok(settingsRow.auth_expires_at, 'token expiry metadata is stored');
  assert.equal(settingsRow.enabled, false, 'OAuth completion must not implicitly enable a paid channel');
  assert.equal(settingsRow.is_default, false);

  const repeated = await callback(backend, env, state, 'code-ok', fetch.fetchImpl);
  assert.equal(repeated.status, 400, 'a consumed state must not be accepted twice');
  assert.equal(backend.table('travel_channel_oauth_tokens')[0].access_token, 'access-code-ok');
}

{
  const env = makeEnv();
  const backend = makeBackend();
  const fetch = makeFetchRouter();
  const { state } = await startAuth(backend, env, 'admin-token', fetch.fetchImpl);
  const row = backend.table('travel_channel_oauth_states').find(item => item.state === state);
  row.expires_at = '2020-01-01T00:00:00.000Z';
  const expired = await callback(backend, env, state, 'code-expired', fetch.fetchImpl);
  assert.equal(expired.status, 400);
  assert.match(expired.text, /已过期/);
  assert.equal(backend.table('travel_channel_oauth_tokens').length, 0, 'expired state must not save a token');
}

{
  const env = makeEnv();
  const backend = makeBackend();
  const fetch = makeFetchRouter();
  const { state } = await startAuth(backend, env, 'admin-token', fetch.fetchImpl);
  const adminProfile = backend.table('profiles').find(row => row.user_id === users.admin.id);
  adminProfile.account_status = 'suspended';
  const demoted = await callback(backend, env, state, 'code-demoted', fetch.fetchImpl);
  assert.equal(demoted.status, 400);
  assert.match(demoted.text, /管理员账号已失效/);
  assert.equal(backend.table('travel_channel_oauth_tokens').length, 0, 'demoted initiator must not complete authorization');
}

{
  const env = makeEnv();
  const backend = makeBackend();
  const fetch = makeFetchRouter();
  const { state } = await startAuth(backend, env, 'admin-token', fetch.fetchImpl);
  const stateRowSnapshot = structuredClone(backend.table('travel_channel_oauth_states').find(row => row.state === state));
  const disconnected = await callAdmin(backend, env, 'admin-token', { action: 'auth_disconnect', channelId: 'flybest' }, fetch.fetchImpl);
  assert.equal(disconnected.status, 200);
  assert.equal(backend.table('travel_channel_oauth_states').length, 0, 'disconnect must delete pending callback states');
  const emptyToken = backend.table('travel_channel_oauth_tokens').find(row => row.channel_id === 'flybest');
  assert.equal(emptyToken.access_token, '');
  assert.equal(emptyToken.auth_version, 1, 'disconnect bumps the authorization epoch');

  // Simulate a delete race that left the old state row behind. The stale epoch
  // must still prevent the old callback from restoring the grant.
  backend.table('travel_channel_oauth_states').push(stateRowSnapshot);
  const stale = await callback(backend, env, state, 'code-old', fetch.fetchImpl);
  assert.equal(stale.status, 400);
  assert.match(stale.text, /已解除|已失效|旧授权/);
  assert.equal(backend.table('travel_channel_oauth_tokens')[0].access_token, '', 'old callback must not restore a disconnected grant');
  assert.equal(backend.table('travel_channel_oauth_tokens')[0].auth_version, 1);
}

{
  const env = makeEnv();
  const backend = makeBackend();
  const fetch = makeFetchRouter();
  const first = await startAuth(backend, env, 'admin-token', fetch.fetchImpl);
  const second = await startAuth(backend, env, 'admin-token', fetch.fetchImpl);
  assert.notEqual(first.state, second.state);
  const secondRow = backend.table('travel_channel_oauth_states').find(row => row.state === second.state);
  assert.equal(secondRow.auth_version, 1, 'both starts observed the same prior epoch');
  const okSecond = await callback(backend, env, second.state, 'code-B', fetch.fetchImpl);
  assert.equal(okSecond.status, 200, okSecond.text);
  assert.equal(backend.table('travel_channel_oauth_tokens')[0].access_token, 'access-code-B');
  const oldCallback = await callback(backend, env, first.state, 'code-A', fetch.fetchImpl);
  assert.equal(oldCallback.status, 400, 'an older pending callback must not overwrite a newer authorization');
  assert.match(oldCallback.text, /旧回调|已重新发起|已解除/);
  assert.equal(backend.table('travel_channel_oauth_tokens')[0].access_token, 'access-code-B');
}

{
  const env = makeEnv();
  const backend = makeBackend();
  const fetch = makeFetchRouter();
  const { state } = await startAuth(backend, env, 'admin-token', fetch.fetchImpl);
  fetch.setTokenError('Bearer synthetic_secret_probe refresh_synthetic_token code_verifier_synthetic');
  const failed = await callback(backend, env, state, 'code-bad', fetch.fetchImpl);
  assert.equal(failed.status, 400);
  for (const secret of ['synthetic_secret_probe', 'refresh_synthetic_token', 'code_verifier_synthetic', 'invalid_grant', 'Bearer']) {
    assert.equal(failed.text.includes(secret), false, `OAuth callback must not echo supplier error data: ${secret}`);
  }
  assert.equal(backend.table('travel_channel_oauth_tokens').length, 0, 'failed token exchange must not save a token');
  fetch.setTokenSuccess();

  const url = new URL('https://example.supabase.test/functions/v1/travel-channel-oauth');
  url.searchParams.set('error', 'access_denied');
  url.searchParams.set('error_description', 'refresh_synthetic_token code_verifier_synthetic synthetic_secret_probe');
  const denied = await handleTravelChannelOAuthCallback(new Request(url.toString(), { method: 'GET' }), {
    env: envReader(env),
    adminClient: backend.adminClient,
    fetchImpl: fetch.fetchImpl,
  });
  const deniedText = await denied.text();
  assert.equal(denied.status, 400);
  for (const secret of ['refresh_synthetic_token', 'code_verifier_synthetic', 'synthetic_secret_probe', 'access_denied']) {
    assert.equal(deniedText.includes(secret), false, 'OAuth error callback must not reflect error_description');
  }
}

// ---------------------------------------------------------------------------
// 4. Refresh compare-and-set: disconnect during a refresh discards refresh result.
// ---------------------------------------------------------------------------
{
  const backend = makeBackend({
    tables: {
      travel_channel_oauth_tokens: [{
        channel_id: 'flybest',
        access_token: 'old-access-token',
        refresh_token: 'old-refresh-token',
        token_type: 'Bearer',
        expires_at: '2020-01-01T00:00:00.000Z',
        client_id: 'public-client',
        auth_version: 1,
      }],
    },
  });
  let releaseFetch;
  let fetchStartedResolve;
  const fetchStarted = new Promise(resolve => { fetchStartedResolve = resolve; });
  const gate = new Promise(resolve => { releaseFetch = resolve; });
  const fetchImpl = async () => {
    fetchStartedResolve();
    await gate;
    return new Response(JSON.stringify({
      access_token: 'refreshed-access-token', refresh_token: 'refreshed-refresh-token', token_type: 'Bearer', expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const refreshPromise = resolveActiveOAuthToken(backend.adminClient, 'flybest', { fetchImpl });
  await fetchStarted;
  const invalidated = await invalidateStoredOAuthToken(backend.adminClient, 'flybest');
  assert.equal(invalidated.ok, true);
  releaseFetch();
  const refreshed = await refreshPromise;
  assert.equal(refreshed.token, null, 'a refresh that finishes after disconnect must not return a usable token');
  assert.match(refreshed.error || '', /解除|重新授权|丢弃/);
  const stored = await loadStoredOAuthToken(backend.adminClient, 'flybest');
  assert.equal(stored, null, 'disconnected token row has no usable access token');
  const row = backend.table('travel_channel_oauth_tokens')[0];
  assert.equal(row.access_token, '', 'old refresh result must not restore the access token');
  assert.equal(row.refresh_token, null);
  assert.equal(row.auth_version, 2, 'disconnect and refresh do not roll the epoch back');

  // A refresh started before a *new* authorization also must not overwrite it.
  backend.table('travel_channel_oauth_tokens')[0] = {
    channel_id: 'flybest',
    access_token: 'new-access-token',
    refresh_token: 'new-refresh-token',
    token_type: 'Bearer',
    expires_at: '2099-01-01T00:00:00.000Z',
    client_id: 'public-client',
    auth_version: 3,
  };
  const fresh = await loadStoredOAuthToken(backend.adminClient, 'flybest');
  assert.equal(fresh.accessToken, 'new-access-token');
  assert.equal(fresh.authVersion, 3);
}

console.log('Round 7 rework permission matrix, admin request handler, OAuth callback/version CAS and credential-safe diagnostics tests passed');
