import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const indexSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');
assert.doesNotMatch(indexSource, /channels: travelChannelStatuses\(\)/, 'ordinary travel results must not attach the full unconnected-channel catalogue');
assert.match(indexSource, /channels_mode: selection\.mode|runTravelHotelComparison/, 'ordinary travel results must use the admin-filtered comparison service');
assert.match(indexSource, /runTravelFlightComparison/, 'flight comparison must be wired into the AI tool loop');
assert.match(indexSource, /runTravelActivityComparison/, 'activity comparison must be wired into the AI tool loop');
assert.match(indexSource, /channel_id: customerTravelView \? undefined : result\.provider/, 'legacy results may identify the channel internally but not in customer view');
assert.match(indexSource, /const rooms=request\.rooms\|\|1;/, 'legacy rate results must keep exposing the stay basis for full-stay estimates');
assert.match(indexSource, /customer_total_price: customerTotal/, 'legacy rate results must expose the server customer total');

const env = values => name => values[name];
const configured = travelChannelStatuses(env({
  TRAVEL_PROVIDER: 'rollinggo',
  ROLLINGGO_API_KEY: 'synthetic-key',
  TRAVEL_SEARCH_ENABLED: 'true',
}));
const byId = new Map(configured.map(channel => [channel.id, channel]));
assert.equal(byId.get('rollinggo').id, 'rollinggo');
assert.equal(byId.get('rollinggo').state, 'available');
assert.equal(byId.get('rollinggo').enabled, true);
assert.match(byId.get('rollinggo').reason, /只读参考价/);
assert.equal(byId.get('rollinggo').commissionRule, '', 'an unknown commission rule must not become zero');
assert.equal(byId.get('rollinggo').adapterImplemented, true);
assert.equal(byId.get('rollinggo').interfaceConfirmed, true);
assert.equal(byId.get('rollinggo').credentialsConfigured, true);

const ids = configured.map(channel => channel.id);
for (const id of ['trivago', 'skiplagged', 'mytour', 'flybest', 'liteapi', 'directrate', 'ctrip', 'tripdeals', 'kiwi', 'viator']) {
  assert.ok(ids.includes(id), `channel ${id} must be listed`);
}
assert.equal(new Set(ids).size, ids.length, 'channel ids must be unique');

for (const id of ['trivago', 'skiplagged', 'mytour', 'kiwi', 'viator']) {
  const channel = byId.get(id);
  assert.equal(channel.state, 'available', `${id} is a keyless, implemented read-only channel`);
  assert.equal(channel.enabled, true);
  assert.equal(channel.adapterImplemented, true);
  assert.equal(channel.interfaceConfirmed, true);
  assert.equal(channel.credentialsConfigured, true);
  assert.equal(channel.commissionRule, '');
  assert.equal(channel.credentialKind, 'none');
}
assert.equal(byId.get('mytour').isHelper, true, 'MyTour only resolves hotel identity');
assert.equal(byId.get('mytour').isDefault, false, 'a helper must not participate in price comparison');
assert.equal(byId.get('skiplagged').capabilities.includes('flight_search'), true, 'Skiplagged covers flights as well as hotels');
assert.equal(byId.get('kiwi').kind, 'flight');
assert.equal(byId.get('viator').kind, 'activity');

for (const id of ['liteapi', 'directrate', 'ctrip']) {
  const channel = byId.get(id);
  assert.equal(channel.state, 'missing_credentials');
  assert.equal(channel.enabled, false);
  assert.equal(channel.adapterImplemented, true);
  assert.equal(channel.interfaceConfirmed, true);
  assert.equal(channel.credentialsConfigured, false);
  assert.equal(channel.commissionRule, '');
}
assert.equal(byId.get('flybest').state, 'missing_authorization');
assert.equal(byId.get('flybest').credentialKind, 'oauth');
assert.equal(byId.get('tripdeals').state, 'unavailable');
assert.equal(byId.get('tripdeals').adapterImplemented, false);
assert.match(byId.get('tripdeals').reason, /工具列表为空|暂停/);

const unconfigured = travelChannelStatuses(env({ TRAVEL_PROVIDER: 'rollinggo' }));
assert.equal(unconfigured[0].state, 'missing_authorization');
assert.equal(unconfigured[0].enabled, false, 'a missing key must never look like a live provider');

const disabled = travelChannelStatuses(env({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'x', TRAVEL_SEARCH_ENABLED: 'false' }));
assert.equal(disabled[0].state, 'disabled');
assert.equal(disabled[0].enabled, false);

const keylessDisabled = travelChannelStatuses(env({ TRAVEL_CHANNEL_TRIVAGO_ENABLED: 'false' }));
assert.equal(keylessDisabled.find(channel => channel.id === 'trivago').state, 'disabled');
assert.equal(keylessDisabled.find(channel => channel.id === 'trivago').enabled, false);

const keyedConfigured = travelChannelStatuses(env({
  LITEAPI_API_KEY: 'sand_synthetic-key',
  DIRECTRATE_API_KEY: 'synthetic-direct-key',
  CTRIP_WENDAO_TOKEN: 'synthetic-ctrip-token',
}));
assert.equal(keyedConfigured.find(channel => channel.id === 'liteapi').state, 'available');
assert.equal(keyedConfigured.find(channel => channel.id === 'liteapi').sandbox, true, 'sandbox prefix must be disclosed without returning the key');
assert.equal(keyedConfigured.find(channel => channel.id === 'directrate').state, 'available');
assert.equal(keyedConfigured.find(channel => channel.id === 'ctrip').state, 'available');

const flybestAuthorized = travelChannelStatuses(env({}), { authorized: { flybest: true } });
assert.equal(flybestAuthorized.find(channel => channel.id === 'flybest').state, 'available');

console.log('Travel channel capabilities, keyless availability, credential/authorization blockers and helper boundaries passed');
