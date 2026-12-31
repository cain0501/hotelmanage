import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import {
  mergeTravelChannelSettings,
  recordTravelChannelObservations,
  testResultRow,
  validatePreferenceChanges,
} from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import { probeTravelChannel, sanitizeProbeMessage } from '../supabase/functions/ai-accounting/travel-channel-probe.ts';
import {
  buildFlyBestAuthorizationUrl,
  createOAuthState,
  createPkcePair,
  exchangeOAuthCode,
  isOAuthTokenExpired,
  oauthTokenFromResponse,
  registerOAuthClient,
  resolveOAuthCallbackUrl,
} from '../supabase/functions/ai-accounting/travel-channel-oauth.ts';
import { makeMcpServer } from './support/mcp-fake.mjs';

const env = values => name => values[name];
const now = new Date('2026-12-31T03:00:00.000Z');

// Channel registry: real adapters, truthful states, neutral admin metadata.
{
  const keyed = travelChannelStatuses(env({
    TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo-synthetic',
    LITEAPI_API_KEY: 'sand_synthetic', DIRECTRATE_API_KEY: 'dr-synthetic', CTRIP_WENDAO_TOKEN: 'ctrip-synthetic',
  }), { authorized: { flybest: true } });
  const map = new Map(keyed.map(channel => [channel.id, channel]));
  assert.equal(keyed.length, 11);
  for (const id of ['rollinggo', 'trivago', 'skiplagged', 'mytour', 'flybest', 'liteapi', 'directrate', 'ctrip', 'kiwi', 'viator']) {
    assert.equal(map.get(id).adapterImplemented, true, `${id} must advertise its real adapter`);
    assert.equal(map.get(id).state, 'available', `${id} must be available with the test configuration`);
  }
  assert.equal(map.get('liteapi').sandbox, true, 'sandbox must be disclosed as a boolean, never via the key value');
  assert.equal(map.get('liteapi').serviceName.includes('LiteAPI'), true);
  assert.equal(map.get('trivago').credentialKind, 'none');
  assert.equal(map.get('kiwi').kind, 'flight');
  assert.equal(map.get('viator').kind, 'activity');
  assert.equal(map.get('mytour').isHelper, true);
  assert.equal(map.get('mytour').isDefault, false);
  assert.equal(map.get('liteapi').isDefault, false, 'a paid net-rate channel must not participate by default without admin opt-in');
  assert.equal(map.get('directrate').isDefault, false, 'a credits channel must not participate by default without admin opt-in');
  assert.equal(map.get('ctrip').isDefault, false, 'a token/quota channel must not participate by default without admin opt-in');
  assert.equal(map.get('flybest').isDefault, false, 'an OAuth perks channel must not participate by default without admin opt-in');
  assert.equal(map.get('trivago').isDefault, true, 'a free keyless channel remains a default comparison candidate');
  assert.equal(map.get('ctrip').testMayCharge, true, 'the Ctrip connection test must warn that it sends a live query');
  assert.equal(map.get('tripdeals').state, 'unavailable');
  assert.equal(map.get('tripdeals').adapterImplemented, false);
  assert.ok(map.get('flybest').credentialEnvNames.includes('FLYBEST_ACCESS_TOKEN'));
  assert.ok(map.get('ctrip').credentialEnvNames.includes('CTRIP_WENDAO_TOKEN'));
  const missing = travelChannelStatuses(env({}));
  assert.equal(missing.find(channel => channel.id === 'liteapi').state, 'missing_credentials');
  assert.equal(missing.find(channel => channel.id === 'flybest').state, 'missing_authorization');
  assert.equal(missing.find(channel => channel.id === 'tripdeals').isDefault, false);
  assert.equal(missing.find(channel => channel.id === 'rollinggo').state, 'missing_authorization');
  assert.equal(missing.find(channel => channel.id === 'trivago').state, 'available');
  const disabled = travelChannelStatuses(env({ TRAVEL_CHANNEL_KIWI_ENABLED: 'false' })).find(channel => channel.id === 'kiwi');
  assert.equal(disabled.state, 'disabled');
  assert.equal(disabled.enabled, false);
  const globalOff = travelChannelStatuses(env({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'x', TRAVEL_SEARCH_ENABLED: 'false' }));
  assert.equal(globalOff.every(channel => channel.state === 'disabled' && channel.enabled === false), true, 'TRAVEL_SEARCH_ENABLED=false is the global travel kill switch');
}

// Admin preference merge: preference can never make a missing adapter/key available.
{
  const statuses = travelChannelStatuses(env({
    TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'x', LITEAPI_API_KEY: 'sand_x', DIRECTRATE_API_KEY: 'dr_x', CTRIP_WENDAO_TOKEN: 'ct_x',
  }), { authorized: { flybest: true } });
  const rows = [
    { channel_id: 'trivago', preference_configured: true, enabled: false, is_default: false, updated_at: '2026-12-30T00:00:00Z' },
    { channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: false },
    { channel_id: 'directrate', preference_configured: true, enabled: true, is_default: true, last_test_status: 'success', last_test_message: 'ok', last_test_latency_ms: 321, last_test_at: '2026-12-30T01:00:00Z', last_success_at: '2026-12-30T01:00:00Z', last_query_status: 'failed', last_query_message: 'quota', last_query_latency_ms: 45, last_query_at: '2026-12-30T02:00:00Z' },
    { channel_id: 'mytour', preference_configured: true, enabled: true, is_default: true },
    { channel_id: 'flybest', preference_configured: true, enabled: true, is_default: true, auth_expires_at: '2027-01-10T00:00:00Z' },
    { channel_id: 'ctrip', preference_configured: true, enabled: true, is_default: true, auth_expires_at: '2026-12-01T00:00:00Z' },
  ];
  const views = mergeTravelChannelSettings(statuses, rows, now);
  const byId = new Map(views.map(channel => [channel.id, channel]));
  assert.equal(byId.get('trivago').available, true);
  assert.equal(byId.get('trivago').state, 'disabled');
  assert.equal(byId.get('trivago').connection, 'disabled');
  assert.equal(byId.get('trivago').manageable, true);
  assert.equal(byId.get('liteapi').state, 'available');
  assert.equal(byId.get('liteapi').isDefault, false);
  assert.equal(byId.get('liteapi').connection, 'configured_untested');
  assert.equal(byId.get('directrate').connection, 'connected');
  assert.equal(byId.get('directrate').lastTest.latencyMs, 321);
  assert.equal(byId.get('directrate').lastQuery.status, 'failed');
  assert.equal(byId.get('directrate').lastQuery.message, 'quota');
  assert.equal(byId.get('mytour').isDefault, false, 'a helper row must never become a default price channel');
  assert.equal(byId.get('flybest').authExpiry.status, 'expiring_soon');
  assert.equal(byId.get('flybest').authExpiresAt, '2027-01-10T00:00:00Z');
  assert.equal(byId.get('ctrip').authExpiry.status, 'expired');
  const testOnly = mergeTravelChannelSettings(statuses, [{
    channel_id: 'trivago', preference_configured: true, enabled: true, is_default: true, last_test_status: 'failed', last_test_message: 'network', last_test_latency_ms: 10, last_test_at: '2026-12-30T03:00:00Z',
  }], now);
  assert.equal(testOnly.find(channel => channel.id === 'trivago').connection, 'test_failed');

  const validated = validatePreferenceChanges([
    { id: 'trivago', enabled: false, isDefault: false },
    { id: 'liteapi', enabled: true, isDefault: false },
  ], views);
  assert.equal(validated.ok, true);
  if (validated.ok) {
    assert.deepEqual(validated.changes, [
      { id: 'trivago', enabled: false, isDefault: false },
      { id: 'liteapi', enabled: true, isDefault: false },
    ]);
  }
  const disabledLite = validatePreferenceChanges([{ id: 'liteapi', enabled: true, isDefault: false }], mergeTravelChannelSettings(travelChannelStatuses(env({})), [], now));
  assert.equal(disabledLite.ok, false, 'a missing key must not be enableable from the UI');
  const helperDefault = validatePreferenceChanges([{ id: 'mytour', enabled: true, isDefault: true }], views);
  assert.equal(helperDefault.ok, false);
  const defaultWithoutEnable = validatePreferenceChanges([{ id: 'trivago', enabled: false, isDefault: true }], views);
  assert.equal(defaultWithoutEnable.ok, false);
  const noRows = mergeTravelChannelSettings(travelChannelStatuses(env({})), [], now);
  assert.equal(noRows.find(channel => channel.id === 'trivago').enabled, true);
  assert.equal(noRows.find(channel => channel.id === 'trivago').isDefault, true);
  const paidNoRows = mergeTravelChannelSettings(
    travelChannelStatuses(env({
      LITEAPI_API_KEY: 'sand_synthetic', DIRECTRATE_API_KEY: 'dr_synthetic',
      CTRIP_WENDAO_TOKEN: 'ctrip_synthetic', TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo_synthetic',
    }), { authorized: { flybest: true } }),
    [],
    now,
  );
  assert.equal(paidNoRows.find(channel => channel.id === 'liteapi').enabled, false, 'missing preference must default a paid channel off');
  assert.equal(paidNoRows.find(channel => channel.id === 'directrate').enabled, false);
  assert.equal(paidNoRows.find(channel => channel.id === 'ctrip').enabled, false);
  assert.equal(paidNoRows.find(channel => channel.id === 'flybest').enabled, false);
  assert.equal(paidNoRows.find(channel => channel.id === 'rollinggo').enabled, true, 'existing RollingGo configuration is preserved');
}

// Persist-safe test/query metadata helpers.
{
  const row = testResultRow({ channelId: 'directrate', ok: true, message: 'ok', latencyMs: 12.6, checkedAt: '2026-12-31T03:00:00Z', quota: { remaining: 249, total: 250, unit: 'credits', note: 'usage' } });
  assert.equal(row.last_test_status, 'success');
  assert.equal(row.last_test_latency_ms, 13);
  assert.equal(row.last_success_at, '2026-12-31T03:00:00Z');
  assert.equal(row.quota_remaining, 249);
  assert.equal('access_token' in row, false);
  const failed = testResultRow({ channelId: 'ctrip', ok: false, message: 'timeout', latencyMs: 40000, checkedAt: '2026-12-31T03:01:00Z' });
  assert.equal(failed.last_test_status, 'failed');
  assert.equal('last_success_at' in failed, false);
  const calls = [];
  const client = {
    from(table) {
      calls.push(table);
      return {
        upsert(rows, options) { calls.push({ rows, options }); return Promise.resolve({ error: null }); },
      };
    },
  };
  const ok = await recordTravelChannelObservations(client, [
    { channelId: 'trivago', status: 'success', latencyMs: 42, checkedAt: '2026-12-31T03:02:00Z', message: '' },
    { channelId: 'trivago', status: 'success', latencyMs: 7, checkedAt: '2026-12-31T03:01:00Z', message: '' },
  ]);
  assert.equal(ok, true);
  assert.equal(calls[0], 'travel_channel_settings');
  assert.equal(calls[1].rows.length, 1);
  assert.equal(calls[1].rows[0].last_query_latency_ms, 42, 'newest observation wins');
  assert.equal(calls[1].rows[0].last_query_success_at, '2026-12-31T03:02:00Z');
}

// Connection probes really use MCP handshakes and the right auth header.
{
  const tools = ['trivago-accommodation-search', 'trivago-accommodation-radius-search'].map(name => ({ name }));
  const server = makeMcpServer({ url: 'https://mcp.trivago.com/mcp', tools });
  const result = await probeTravelChannel({ channelId: 'trivago', env: env({}), fetchImpl: server.fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.toolsCount, 2);
  assert.ok(server.calls.some(call => call.method === 'initialize'));
  assert.ok(server.calls.some(call => call.method === 'tools/list'));
  assert.equal(server.calls.some(call => call.method === 'tools/call'), false, 'connectivity probe must not spend a billable tool call for Trivago');
}

{
  const server = makeMcpServer({
    url: 'https://mcp.kiwi.com',
    tools: [{ name: 'search-flight' }],
    sse: true,
  });
  const result = await probeTravelChannel({ channelId: 'kiwi', env: env({}), fetchImpl: server.fetchImpl });
  assert.equal(result.ok, true);
  assert.match(result.message, /连接成功/);
}

{
  const server = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    tools: [{ name: 'post_hotels_rates' }, { name: 'get_data_hotels' }],
    requiredHeaders: { 'x-api-key': 'sand_probe_key' },
  });
  const result = await probeTravelChannel({ channelId: 'liteapi', env: env({ LITEAPI_API_KEY: 'sand_probe_key' }), fetchImpl: server.fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(JSON.stringify(result).includes('sand_probe_key'), false, 'probe result must never contain the key');
  assert.equal(server.calls.every(call => call.headers.get('x-api-key') === 'sand_probe_key'), true);
}

{
  const server = makeMcpServer({
    url: 'https://api.directrate.dev/mcp',
    tools: [{ name: 'shop' }, { name: 'award' }, { name: 'hotels' }, { name: 'usage' }],
    handlers: {
      usage: () => ({
        plan: 'free', credits_used: 1, credits_limit: 250, credits_remaining: 249, credits_used_this_key: 1,
        resets_on: '2027-01-15',
      }),
    },
    requiredHeaders: { 'x-api-key': 'dr_probe_key' },
  });
  const result = await probeTravelChannel({ channelId: 'directrate', env: env({ DIRECTRATE_API_KEY: 'dr_probe_key' }), fetchImpl: server.fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.quota.remaining, 249);
  assert.equal(result.quota.total, 250);
  assert.equal(result.quota.used, 1);
  assert.ok(server.calls.some(call => call.method === 'tools/call' && call.name === 'usage'), 'usage must use the supplied free usage tool');
  assert.equal(server.calls.some(call => call.method === 'tools/call' && ['award', 'shop'].includes(call.name)), false, 'connection test must not spend rate credits');
}

{
  const server = makeMcpServer({
    url: 'https://mcp.skiplagged.com/mcp',
    tools: [{ name: 'sk_hotels_search' }],
  });
  const result = await probeTravelChannel({ channelId: 'skiplagged', env: env({}), fetchImpl: server.fetchImpl });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingTools, ['sk_hotel_details', 'sk_flights_search']);
}

{
  const server = makeMcpServer({ url: 'https://ext-agent-api.trip.com/mcp', tools: [] });
  const result = await probeTravelChannel({ channelId: 'tripdeals', env: env({}), fetchImpl: server.fetchImpl });
  assert.equal(result.ok, false);
  assert.match(result.message, /工具列表为空|暂停/);
  assert.ok(server.calls.some(call => call.method === 'initialize'), 'Trip Deals re-detect must actually handshake');
  assert.ok(server.calls.some(call => call.method === 'tools/list'), 'Trip Deals re-detect must actually read the live tool list');
  assert.equal(server.calls.some(call => call.method === 'tools/call'), false);
}

{
  const server = makeMcpServer({ url: 'https://ext-agent-api.trip.com/mcp', tools: [{ name: 'search_hotels' }] });
  const result = await probeTravelChannel({ channelId: 'tripdeals', env: env({}), fetchImpl: server.fetchImpl });
  assert.equal(result.ok, false, 'restored tools must not silently enable an adapter that has not been implemented and reviewed');
  assert.match(result.message, /工具列表已恢复/);
}

{
  let called = false;
  const result = await probeTravelChannel({
    channelId: 'flybest', env: env({}), authorized: false,
    fetchImpl: async () => { called = true; return new Response('no', { status: 500 }); },
  });
  assert.equal(result.ok, false);
  assert.equal(called, false, 'missing OAuth authorization must fail before any fetch');
  assert.match(result.message, /OAuth|授权/);
}

{
  const server = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    tools: [{ name: 'sabre_hotel_search' }, { name: 'sabre_hotel_rates_coded' }],
    requiredHeaders: { authorization: 'Bearer fly_token' },
  });
  const result = await probeTravelChannel({ channelId: 'flybest', env: env({}), authorized: true, accessToken: 'fly_token', fetchImpl: server.fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(server.calls.every(call => call.headers.get('authorization') === 'Bearer fly_token'), true);
  assert.equal(JSON.stringify(result).includes('fly_token'), false);
}

{
  const ctripCalls = [];
  const fetchImpl = async (url, init) => {
    ctripCalls.push({ url: String(url), method: init.method, headers: new Headers(init.headers), body: JSON.parse(String(init.body)), redirect: init.redirect });
    return new Response('广州瑰丽酒店今晚公开参考价约 ¥1,234/晚。', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const result = await probeTravelChannel({ channelId: 'ctrip', env: env({ CTRIP_WENDAO_TOKEN: 'ctrip_token' }), fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(ctripCalls.length, 1);
  assert.equal(ctripCalls[0].url, 'https://wendao-skill-prod.ctrip.com/skill/query');
  assert.equal(ctripCalls[0].headers.get('authorization'), 'Bearer ctrip_token');
  assert.equal(typeof ctripCalls[0].body.query, 'string');
  assert.equal(ctripCalls[0].redirect, 'error');
  assert.equal(JSON.stringify(result).includes('ctrip_token'), false);
  const bad = await probeTravelChannel({
    channelId: 'ctrip', env: env({ CTRIP_WENDAO_TOKEN: 'ctrip_token' }),
    fetchImpl: async () => new Response(JSON.stringify({ error: 'Invalid token' }), { status: 401, headers: { 'content-type': 'application/json' } }),
  });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /401|授权/);
}

{
  const leaked = sanitizeProbeMessage('Authorization: Bearer secret-value-1234567890?token=abc123 and key sk_abcdefghijklmnop');
  assert.equal(leaked.includes('secret-value'), false);
  assert.equal(leaked.includes('abc123'), false);
  assert.equal(leaked.includes('sk_abcdefghijklmnop'), false);
}

// PKCE, dynamic registration, authorization URL and server-side code exchange.
{
  const pkce = await createPkcePair();
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  const expected = createHash('sha256').update(pkce.verifier).digest('base64url');
  assert.equal(pkce.challenge, expected);
  assert.match(createOAuthState(), /^[A-Za-z0-9_-]{40,}$/);
  const authUrl = new URL(buildFlyBestAuthorizationUrl({
    clientId: 'client-1', redirectUri: 'https://example.supabase.co/functions/v1/travel-channel-oauth',
    codeChallenge: pkce.challenge, state: 'state-1',
  }));
  assert.equal(authUrl.origin + authUrl.pathname, 'https://ai.flybest.org/authorize');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authUrl.searchParams.get('code_challenge'), pkce.challenge);
  assert.equal(authUrl.searchParams.get('state'), 'state-1');
  assert.equal(authUrl.searchParams.get('resource'), 'https://ai.flybest.org/mcp');
  assert.equal(authUrl.searchParams.get('scope'), 'mcp');
}

{
  let registration;
  const client = await registerOAuthClient('https://example.supabase.co/functions/v1/travel-channel-oauth', {
    fetchImpl: async (_url, init) => {
      registration = JSON.parse(String(init.body));
      assert.equal(init.redirect, 'error');
      return new Response(JSON.stringify({ client_id: 'public-client-1' }), { status: 201, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(client.clientId, 'public-client-1');
  assert.deepEqual(registration.redirect_uris, ['https://example.supabase.co/functions/v1/travel-channel-oauth']);
  assert.deepEqual(registration.grant_types, ['authorization_code', 'refresh_token']);
  assert.equal(registration.token_endpoint_auth_method, 'none');
  assert.equal('client_secret' in registration, false);
}

{
  let form;
  const token = await exchangeOAuthCode({
    code: 'code-1', codeVerifier: 'verifier-1', clientId: 'client-1', redirectUri: 'https://example.supabase.co/functions/v1/travel-channel-oauth',
    fetchImpl: async (_url, init) => {
      form = new URLSearchParams(String(init.body));
      assert.equal(init.redirect, 'error');
      return new Response(JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 3600 }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('code_verifier'), 'verifier-1');
  assert.equal(token.refreshToken, 'refresh-1');
  assert.equal(token.accessToken, 'access-1');
  assert.equal(isOAuthTokenExpired(token.expiresAt, new Date(Date.parse(token.expiresAt) - 60000)), true);
  assert.equal(isOAuthTokenExpired(token.expiresAt, new Date(Date.parse(token.expiresAt) - 200000)), false);
  assert.throws(
    () => oauthTokenFromResponse({ error: 'invalid_request', error_description: 'bad code refresh-secret-1234567890' }),
    (error) => /授权服务返回错误/.test(String(error?.message)) && !String(error?.message).includes('bad code') && !String(error?.message).includes('refresh-secret'),
    'OAuth error_description must never be echoed',
  );
}

{
  assert.equal(resolveOAuthCallbackUrl(env({ SUPABASE_URL: 'https://abc.supabase.co/' })), 'https://abc.supabase.co/functions/v1/travel-channel-oauth');
  assert.equal(resolveOAuthCallbackUrl(env({ TRAVEL_FLYBEST_CALLBACK_URL: 'https://example.com/oauth/callback' })), 'https://example.com/oauth/callback');
  assert.throws(() => resolveOAuthCallbackUrl(env({ TRAVEL_FLYBEST_CALLBACK_URL: 'http://evil.example/cb' })), /HTTPS/);
}

console.log('Round 7 channel registry, admin preference merge, live probe, safe diagnostics, PKCE and OAuth contract tests passed');
