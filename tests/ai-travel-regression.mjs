import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');

assert.match(source, /from '\.\/travel-provider\.ts'/, 'AI function must use the neutral travel provider layer');
assert.match(source, /isTravelProviderConfigured\(\)/, 'travel tools must be gated by real provider configuration');
assert.match(source, /if \(travelSearchEnabled\) \{/, 'travel tools must only be exposed when configured');
assert.match(source, /name: 'search_travel_hotels'/, 'read-only hotel search tool must exist');
assert.match(source, /name: 'get_travel_hotel_rates'/, 'read-only room-rate tool must exist');
assert.match(source, /search_travel_hotels.*只读|只读.*search_travel_hotels/s, 'hotel search tool must be described as read-only');
assert.match(source, /toolName === 'search_travel_hotels'/, 'hotel search tool must have a deterministic handler');
assert.match(source, /toolName === 'get_travel_hotel_rates'/, 'room-rate tool must have a deterministic handler');
assert.match(source, /if \(!result\.ok\) throw new Error/, 'failed supplier queries must not be passed off as real results');
assert.match(source, /price_note: '以上为 RollingGo 实时搜索返回的参考价/, 'search results must carry a reference-price disclaimer');
assert.match(source, /price_note: 'average_price 是房型查询返回的每间夜折后含税均价参考值/, 'room-rate results must carry a reference-price disclaimer');
assert.match(source, /来源为 RollingGo、查询时间、价格为参考价/, 'assistant prompt must require provider, time and reference-price disclosure');
assert.match(source, /不得调用任何旅行工具的写操作/, 'assistant prompt must forbid supplier write operations');
assert.doesNotMatch(source, /\.createBooking\(/, 'AI function must not call supplier booking in the read-only skeleton');
assert.doesNotMatch(source, /\.confirmPrice\(/, 'AI function must not call supplier price lock in the read-only skeleton');
assert.doesNotMatch(source, /\.listOrders\(/, 'AI function must not call supplier orders in the read-only skeleton');

console.log('AI travel contract tests passed');
