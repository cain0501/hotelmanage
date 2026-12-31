import assert from 'node:assert/strict';
import { McpHttpClient } from '../supabase/functions/ai-accounting/mcp-http-client.ts';
import {
  assertBusinessSuccess,
  extractMcpJson,
} from '../supabase/functions/ai-accounting/travel-adapter-common.ts';
import { queryTrivagoHotel } from '../supabase/functions/ai-accounting/travel-keyless-providers.ts';
import { queryCtripWendao, queryLiteApiHotel } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import { probeTravelChannel } from '../supabase/functions/ai-accounting/travel-channel-probe.ts';
import { runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { makeMcpServer } from './support/mcp-fake.mjs';

const env = values => name => values[name];
const DATE_IN = '2027-03-15';
const DATE_OUT = '2027-03-17';
const SYNTHETIC_SECRETS = [
  'sand_shadow_key_1234567890',
  'Bearer refresh_shadow_token_1234567890',
  'verification_code_847291',
  'pkce_verifier_shadow_abcdefghijklmnopqrstuvwxyz',
  'nested_secret_value_0987654321',
];
const SECRET_TEXT = `supplier echoed: ${SYNTHETIC_SECRETS.join(' ; ')}`;

function assertNoSecrets(label, text) {
  for (const secret of SYNTHETIC_SECRETS) {
    assert.equal(String(text).includes(secret), false, `${label} must not contain synthetic credential: ${secret}`);
  }
}

// ---------------------------------------------------------------------------
// 1. Transport, tool, nested business and HTTP errors never echo supplier text.
// ---------------------------------------------------------------------------
{
  const server = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: {
      'trivago-accommodation-search': () => ({ success: false, message: SECRET_TEXT }),
    },
  });
  const result = await queryTrivagoHotel({
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1,
  }, { fetchImpl: server.fetchImpl });
  assert.equal(result.status, 'error');
  assertNoSecrets('business error result', JSON.stringify(result));
  assert.equal(result.errorCode, 'BUSINESS_ERROR');
}

{
  const server = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: {
      'trivago-accommodation-search': () => { throw new Error(SECRET_TEXT); },
    },
  });
  const result = await queryTrivagoHotel({
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1,
  }, { fetchImpl: server.fetchImpl });
  assert.equal(result.status, 'error');
  assertNoSecrets('JSON-RPC error result', JSON.stringify(result));
  assert.match(result.errorCode || '', /^RPC_/);
}

{
  const server = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: {
      'trivago-accommodation-search': () => ({
        __mcpResult: { isError: true, content: [{ type: 'text', text: SECRET_TEXT }] },
      }),
    },
  });
  const result = await queryTrivagoHotel({
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1,
  }, { fetchImpl: server.fetchImpl });
  assert.equal(result.status, 'error');
  assertNoSecrets('MCP tool error result', JSON.stringify(result));
  assert.equal(result.errorCode, 'TOOL_ERROR');
}

{
  const result = await queryTrivagoHotel({
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1,
  }, {
    fetchImpl: async () => new Response(JSON.stringify({ error: SECRET_TEXT, nested: { message: SECRET_TEXT } }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }),
  });
  assert.equal(result.status, 'error');
  assertNoSecrets('HTTP error result', JSON.stringify(result));
  assert.equal(/supplier echoed|Bearer|sand_|pkce_verifier/i.test(JSON.stringify(result)), false);
}

{
  assert.throws(
    () => assertBusinessSuccess({ success: false, message: SECRET_TEXT }, 'Synthetic'),
    (error) => /Synthetic/.test(String(error?.message)) && !String(error?.message).includes('sand_shadow'),
  );
  assert.throws(
    () => assertBusinessSuccess({ error: { message: SECRET_TEXT, description: SYNTHETIC_SECRETS[0] } }, 'Synthetic'),
    (error) => !String(error?.message).includes('sand_shadow'),
  );
  assert.throws(
    () => extractMcpJson({ isError: true, content: [{ type: 'text', text: SECRET_TEXT }] }, 'Synthetic'),
    (error) => /工具返回错误/.test(String(error?.message)) && !String(error?.message).includes('sand_shadow'),
  );
  const client = new McpHttpClient({
    url: 'https://mcp.example.test/mcp',
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: SECRET_TEXT } }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    }),
  });
  await assert.rejects(
    () => client.listTools(),
    (error) => !String(error?.message).includes('sand_shadow') && !String(error?.message).includes('nested_secret'),
  );
}

// ---------------------------------------------------------------------------
// 2. Probe / Ctrip / LiteAPI error paths are credential-free.
// ---------------------------------------------------------------------------
{
  const fetchImpl = async (_input, init = {}) => {
    const payload = JSON.parse(String(init.body || '{}'));
    if (payload.method === 'initialize') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'mcp-session-id': 'probe-session' },
      });
    }
    if (payload.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (payload.method === 'tools/list') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: payload.id, error: { code: -32000, message: SECRET_TEXT, data: { description: SECRET_TEXT } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 500 });
  };
  const probe = await probeTravelChannel({ channelId: 'trivago', env: env({}), fetchImpl });
  assert.equal(probe.ok, false);
  assertNoSecrets('probe result', JSON.stringify(probe));
  assert.equal(probe.errorCode, 'RPC_-32000');
  assert.equal(/tools\/list|supplier echoed/.test(probe.message), false);
}

{
  const ctrip = await queryCtripWendao({
    hotelName: '广州瑰丽酒店', city: '广州', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
  }, {
    token: 'ctrip_synthetic_token',
    fetchImpl: async () => new Response(JSON.stringify({ error: 'invalid token', error_description: SECRET_TEXT }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }),
  });
  assert.equal(ctrip.status, 'error');
  assertNoSecrets('Ctrip HTTP error', JSON.stringify(ctrip));
  // Successful HTTP but an error payload echoed by the supplier must also be safe.
  const ctripBody = await queryCtripWendao({
    hotelName: '广州瑰丽酒店', city: '广州', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
  }, {
    token: 'ctrip_synthetic_token',
    fetchImpl: async () => new Response(JSON.stringify({ success: false, message: SECRET_TEXT }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  });
  assert.equal(ctripBody.status, 'error');
  assertNoSecrets('Ctrip business error', JSON.stringify(ctripBody));
}

{
  const server = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({ success: false, message: SECRET_TEXT }),
    },
  });
  const result = await queryLiteApiHotel({
    hotelName: 'Hotel Example', city: 'New York', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'USD',
  }, { apiKey: 'lite_synthetic_key', fetchImpl: server.fetchImpl });
  assert.equal(result.status, 'error');
  assertNoSecrets('LiteAPI error result', JSON.stringify(result));
}

// ---------------------------------------------------------------------------
// 3. Query telemetry and comparison rows never store supplier error text.
// ---------------------------------------------------------------------------
{
  const server = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: {
      'trivago-accommodation-search': () => ({ success: false, message: SECRET_TEXT }),
    },
  });
  const observations = [];
  const result = await runTravelHotelComparison({
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
    channels: ['trivago'],
  }, {
    env: env({
      TRAVEL_CHANNEL_TRIVAGO_ENABLED: 'true',
      TRAVEL_CHANNEL_SKIPLAGGED_ENABLED: 'false',
      TRAVEL_CHANNEL_KIWI_ENABLED: 'false',
      TRAVEL_CHANNEL_VIATOR_ENABLED: 'false',
      TRAVEL_CHANNEL_MYTOUR_ENABLED: 'false',
    }),
    fetchImpl: server.fetchImpl,
    observe: async items => observations.push(...items),
  });
  assertNoSecrets('comparison result', JSON.stringify(result));
  assertNoSecrets('query telemetry', JSON.stringify(observations));
  assert.equal(result.rows[0].status, 'error');
  assert.equal(result.rows[0].error_code, 'BUSINESS_ERROR');
  assert.equal(observations.length, 1);
  assert.equal(observations[0].message, 'BUSINESS_ERROR', 'telemetry stores only a safe diagnostic code');
  assert.equal(JSON.stringify(observations).includes('supplier echoed'), false);
  assert.equal(result.rows[0].message.includes('supplier echoed'), false);
}

// ---------------------------------------------------------------------------
// 4. Global/admin disables and a failed settings read make zero external calls.
// ---------------------------------------------------------------------------
{
  const baseInput = {
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY',
  };
  let calls = 0;
  const failFetch = async () => { calls += 1; throw new Error('external call forbidden in disabled-channel test'); };

  const adminDisabled = await runTravelHotelComparison({ ...baseInput, channels: ['trivago'] }, {
    env: env({}),
    rows: [{ channel_id: 'trivago', preference_configured: true, enabled: false, is_default: false }],
    fetchImpl: failFetch,
  });
  assert.equal(calls, 0, 'admin-disabled channel must make zero external calls');
  assert.equal(adminDisabled.rows[0].status, 'disabled');

  const globalOff = await runTravelHotelComparison({ ...baseInput, channels: ['trivago', 'rollinggo'] }, {
    env: env({
      TRAVEL_SEARCH_ENABLED: 'false',
      TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo_synthetic_key',
    }),
    fetchImpl: failFetch,
  });
  assert.equal(calls, 0, 'global travel kill switch must block every channel and legacy provider');
  assert.equal(globalOff.rows.every(row => row.status === 'disabled'), true);

  const allDisabled = await runTravelHotelComparison({ ...baseInput, channels: ['all'] }, {
    env: env({ TRAVEL_SEARCH_ENABLED: 'false' }),
    fetchImpl: failFetch,
  });
  assert.equal(calls, 0, '"all channels" must not bypass the global switch');
  assert.equal(allDisabled.rows.length, 0);

  const legacyDisabled = await runTravelHotelComparison({ ...baseInput, channels: ['rollinggo'] }, {
    env: env({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo_synthetic_key' }),
    rows: [{ channel_id: 'rollinggo', preference_configured: true, enabled: false, is_default: false }],
    fetchImpl: failFetch,
  });
  assert.equal(calls, 0, 'admin-disabled legacy RollingGo must make zero external calls');
  assert.equal(legacyDisabled.rows[0].status, 'disabled');

  const settingsReadFailed = await runTravelHotelComparison({ ...baseInput, channels: ['trivago'] }, {
    env: env({}),
    rows: [{ channel_id: 'trivago', preference_configured: true, enabled: true, is_default: true }],
    settingsReady: false,
    fetchImpl: failFetch,
  });
  assert.equal(calls, 0, 'an unreadable preference table must fail closed with zero automatic paid calls');
  assert.equal(settingsReadFailed.rows[0].status, 'disabled');

  const flybestWithHelperDisabled = await runTravelHotelComparison({
    ...baseInput,
    channels: ['flybest'],
  }, {
    env: env({}),
    rows: [
      { channel_id: 'flybest', preference_configured: true, enabled: true, is_default: true },
      { channel_id: 'mytour', preference_configured: true, enabled: false, is_default: false },
    ],
    flybestToken: { accessToken: 'synthetic-flybest-token', expiresAt: '2099-01-01T00:00:00.000Z' },
    fetchImpl: failFetch,
  });
  assert.equal(calls, 0, 'disabling the MyTour identity helper must stop FlyBest from calling it');
  assert.equal(flybestWithHelperDisabled.rows[0].status, 'needs_input');

  let oauthCalls = 0;
  const oauthClient = {
    from() { oauthCalls += 1; throw new Error('OAuth store must not be touched for an unselected FlyBest channel'); },
  };
  const trivagoServer = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: {
      'trivago-accommodation-search': () => ({ accommodations: [] }),
    },
  });
  const notSelected = await runTravelHotelComparison({ ...baseInput, channels: ['trivago'] }, {
    env: env({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo_synthetic_key' }),
    rows: [
      { channel_id: 'trivago', preference_configured: true, enabled: true, is_default: true },
      { channel_id: 'flybest', preference_configured: true, enabled: true, is_default: true },
    ],
    flybestToken: { accessToken: 'synthetic-flybest-token', expiresAt: '2099-01-01T00:00:00.000Z' },
    oauthClient,
    fetchImpl: trivagoServer.fetchImpl,
  });
  assert.equal(oauthCalls, 0, 'OAuth must only be read/refreshed when FlyBest is actually selected and allowed');
  assert.deepEqual(notSelected.rows.map(row => row.channel_id), ['trivago']);
}

console.log('Round 7 rework credential-safe adapter, MCP, probe, Ctrip, LiteAPI, comparison and telemetry error tests passed');
