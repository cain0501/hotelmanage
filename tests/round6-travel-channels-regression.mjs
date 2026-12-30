import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const indexSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');
assert.match(indexSource, /channels: travelChannelStatuses\(\)/, 'travel results must carry the channel disclosure table');
assert.match(indexSource, /nights,\s+rooms: request\.rooms\|\|1/, 'rate results must expose the stay basis for full-stay estimates');
assert.match(indexSource, /channel_id: result\.provider/, 'rate/search results must identify the returned channel');

const env = values => name => values[name];
const configured = travelChannelStatuses(env({
  TRAVEL_PROVIDER: 'rollinggo',
  ROLLINGGO_API_KEY: 'synthetic-key',
  TRAVEL_SEARCH_ENABLED: 'true',
}));
assert.equal(configured[0].id, 'rollinggo');
assert.equal(configured[0].state, 'available');
assert.equal(configured[0].enabled, true);
assert.match(configured[0].reason, /只读参考价/);
assert.equal(configured[0].commissionRule, '', 'an unknown commission rule must not become zero');
assert.equal(configured[0].adapterImplemented, true, 'only the existing read-only RollingGo adapter is implemented');
assert.equal(configured[0].interfaceConfirmed, true);
assert.equal(configured[0].credentialsConfigured, true);
const ids = configured.map(channel => channel.id);
for (const id of ['trivago', 'skiplagged', 'mytour', 'flybest', 'liteapi', 'directrate', 'ctrip', 'tripdeals', 'kiwi', 'viator']) {
  assert.ok(ids.includes(id), `channel ${id} must be listed`);
}
assert.equal(new Set(ids).size, ids.length, 'channel ids must be unique');
for (const channel of configured.slice(1)) {
  assert.equal(channel.enabled, false, `unverified channel ${channel.id} must stay disabled`);
  assert.notEqual(channel.state, 'available');
  assert.equal(channel.commissionRule, '');
  assert.ok(channel.reason.length > 0);
  assert.equal(channel.adapterImplemented, false, `unverified channel ${channel.id} must not claim an implemented adapter`);
  assert.equal(channel.interfaceConfirmed, false, `unverified channel ${channel.id} must not claim a confirmed interface`);
  assert.equal(channel.credentialsConfigured, false);
  assert.ok(channel.blockers.length > 0);
}
assert.equal(configured.find(channel => channel.id === 'mytour').state, 'missing_authorization');
assert.equal(configured.find(channel => channel.id === 'trivago').state, 'missing_interface');
assert.equal(configured.find(channel => channel.id === 'skiplagged').state, 'missing_interface');
assert.equal(configured.find(channel => channel.id === 'liteapi').state, 'missing_credentials');
assert.equal(configured.find(channel => channel.id === 'directrate').state, 'missing_credentials');
assert.equal(configured.find(channel => channel.id === 'kiwi').kind, 'flight');
assert.equal(configured.find(channel => channel.id === 'viator').kind, 'activity');

const unconfigured = travelChannelStatuses(env({ TRAVEL_PROVIDER: 'rollinggo' }));
assert.equal(unconfigured[0].state, 'missing_authorization');
assert.equal(unconfigured[0].enabled, false, 'a missing key must never look like a live provider');

const disabled = travelChannelStatuses(env({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'x', TRAVEL_SEARCH_ENABLED: 'false' }));
assert.equal(disabled[0].state, 'disabled');
assert.equal(disabled[0].enabled, false);

const switchIgnored = travelChannelStatuses(env({
  TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'x',
  TRAVEL_CHANNEL_MYTOUR_ENABLED: 'true',
}));
const mytour = switchIgnored.find(channel => channel.id === 'mytour');
assert.equal(mytour.enabled, false, 'an environment switch without an adapter must not enable a channel');
assert.match(mytour.reason, /没有服务端适配器/);

console.log('Round 6 travel channel status/disclosure regression tests passed');
