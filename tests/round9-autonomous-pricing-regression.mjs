import assert from 'node:assert/strict';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import { inferLoyaltyChainFromHotelNames, planHotelComparisonChannels, runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { normaliseRecentTravelContext } from '../supabase/functions/ai-accounting/travel-context.ts';
import { TravelQueryCache } from '../supabase/functions/ai-accounting/travel-query-cache.ts';
import { makeMcpServer, routerFetch } from './support/mcp-fake.mjs';
import '../public/round8-quote-model.js';

const M = globalThis.Round8QuoteModel;
const ALL = ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator'];
const baseEnv = values => name => values[name];
const env = baseEnv({
  TRAVEL_PROVIDER: 'rollinggo',
  ROLLINGGO_API_KEY: 'rollinggo_synthetic_key',
  DIRECTRATE_API_KEY: 'dr_test_key',
  FLYBEST_ACCESS_TOKEN: 'flybest_synthetic_token',
  CTRIP_WENDAO_TOKEN: 'ctrip_synthetic_token',
});
const row = (id, enabled, isDefault = false, extra = {}) => ({
  channel_id: id, preference_configured: true, enabled, is_default: isDefault, ...extra,
});
const makeViews = rows => mergeTravelChannelSettings(
  travelChannelStatuses(env),
  rows,
  new Date('2027-01-01T00:00:00Z'),
);
const sheetRows = overrides => ALL.map(id => {
  const on = ['rollinggo', 'trivago', 'flybest', 'directrate', 'mytour'].includes(id);
  return row(id, overrides?.[id]?.enabled ?? on, overrides?.[id]?.isDefault ?? on, overrides?.[id]?.extra || {});
});
const planInput = (overrides = {}) => ({
  hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: '2027-03-15', checkOut: '2027-03-17',
  adults: 2, rooms: 1, children: 0, childAges: [], ...overrides,
});
const planFor = (overrides = {}, profile, customerView = false) => planHotelComparisonChannels(
  makeViews(sheetRows()),
  planInput(overrides),
  { customerView, profile },
).plan;
const selectedIds = plan => plan.selected.map(item => item.view.id).sort();
const skipped = (plan, id) => plan.skipped.find(item => item.channel_id === id);

// Brand families are inferred conservatively; an unknown or conflicting name
// must not spend a points credit.
assert.equal(inferLoyaltyChainFromHotelNames(['广州粤海喜来登酒店']), 'marriott');
assert.equal(inferLoyaltyChainFromHotelNames(['Sheraton Guangzhou Hotel']), 'marriott');
assert.equal(inferLoyaltyChainFromHotelNames(['The St. Regis Shenzhen']), 'marriott');
assert.equal(inferLoyaltyChainFromHotelNames(['Hilton Shanghai']), 'hilton');
assert.equal(inferLoyaltyChainFromHotelNames(['Park Hyatt Kyoto']), 'hyatt');
assert.equal(inferLoyaltyChainFromHotelNames(['InterContinental Guangzhou']), 'ihg');
assert.equal(inferLoyaltyChainFromHotelNames(['Rosewood Guangzhou']), '', 'Rosewood must not be forced into a points group');
assert.equal(inferLoyaltyChainFromHotelNames(['Sheraton Guangzhou', 'Hilton Guangzhou']), '', 'conflicting brands must not pick a group');

{
  const sheraton = planFor({ hotelName: '广州粤海喜来登酒店', hotelNameEn: 'Sheraton Guangzhou Hotel' });
  assert.ok(selectedIds(sheraton).includes('directrate'), 'internal Sheraton query gets Marriott points even without a saved loyalty field');
  assert.equal(sheraton.selected.find(item => item.view.id === 'directrate').selection, 'eligible_points');
  assert.equal(sheraton.helpers.some(view => view.id === 'mytour'), true, 'FlyBest still receives its identity helper');

  const rosewood = planFor(
    { hotelName: 'Rosewood Guangzhou' },
    { hotelName: 'Rosewood Guangzhou', pointsEligibility: 'not_applicable', perksEligibility: 'confirmed', sabreCode: 'RW 324222' },
  );
  assert.equal(selectedIds(rosewood).includes('directrate'), false, 'inapplicable hotels must not call Directrate');
  assert.equal(skipped(rosewood, 'directrate').reason_code, 'eligibility_not_applicable');

  const customer = planFor({ hotelName: '广州粤海喜来登酒店', hotelNameEn: 'Sheraton Guangzhou Hotel' }, undefined, true);
  assert.equal(selectedIds(customer).includes('directrate'), false, 'customers never receive Directrate');
  assert.equal(skipped(customer, 'directrate').reason_code, 'customer_hidden');
}

// Explicit exclusions are final: the default/all/requested strategies never
// re-add them, and an explicit contradiction suppresses that channel too.
{
  const defaultExcluded = planFor({ excludeChannels: ['flybest'] });
  assert.equal(selectedIds(defaultExcluded).includes('flybest'), false);
  assert.equal(skipped(defaultExcluded, 'flybest').reason_code, 'explicitly_excluded');
  assert.ok(selectedIds(defaultExcluded).includes('rollinggo'), JSON.stringify({ selected: selectedIds(defaultExcluded), skipped: defaultExcluded.skipped }));

  const allExcluded = planFor({ channels: ['all'], excludeChannels: ['directrate', 'ctrip'] });
  assert.equal(selectedIds(allExcluded).includes('directrate'), false);
  assert.equal(selectedIds(allExcluded).includes('ctrip'), false);
  assert.equal(skipped(allExcluded, 'directrate').reason_code, 'explicitly_excluded');

  const contradiction = planFor({ channels: ['flybest'], excludeChannels: ['flybest'] });
  assert.deepEqual(selectedIds(contradiction), [], 'channel named and excluded must not be queried');
  assert.equal(skipped(contradiction, 'flybest').reason_code, 'explicitly_excluded');

  const helperExcluded = planFor({ channels: ['flybest'], excludeChannels: ['mytour'] });
  assert.deepEqual(selectedIds(helperExcluded), ['flybest']);
  assert.equal(helperExcluded.helpers.length, 0);
  assert.equal(skipped(helperExcluded, 'mytour').reason_code, 'explicitly_excluded');
}

// Query output carries the conditions needed by a later single-channel
// refresh, including the Directrate code resolved during this request.
{
  const directrateServer = makeMcpServer({
    url: 'https://api.directrate.dev/mcp',
    requiredHeaders: { 'x-api-key': 'dr_test_key' },
    handlers: {
      hotels: () => ({ homes: [], hotels: [{ code: 'GZ-SH', name: 'Sheraton Guangzhou Hotel', city: 'Guangzhou' }] }),
      award: args => ({
        chain: 'marriott',
        hotel: { code: args.hotel_code, name: 'Sheraton Guangzhou Hotel', brand: 'Sheraton', currency: 'CNY' },
        checkin: '2027-03-15', los: 1, occupancy: args.occupancy, status: 'available',
        award_rates: [{ room_code: 'DLX', room_name: 'Deluxe King', rate_name: 'Free Night', award_type: 'standard', points_per_night: 56000, points_total: 56000, cash_copay: 0, taxes_fees: null, currency: 'CNY', rooms_left: 2 }],
        cash_comparison: { lowest_cash: 600, lowest_cash_after_tax: 678, member_rate: 600, currency: 'CNY', fx_to_usd: 1 },
        cpp: 1.2, lowest_points: 56000, credits_charged: 1, shopped_at: '2027-03-01T03:00:00Z',
      }),
    },
  });
  const request = {
    hotelName: 'Sheraton Guangzhou Hotel', hotelNameEn: 'Sheraton Guangzhou Hotel', city: 'Guangzhou', country: 'CN',
    checkIn: '2027-03-15', checkOut: '2027-03-16', adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY',
    excludeChannels: ['ctrip'],
  };
  const comparisonContext = {
    env, fetchImpl: routerFetch([directrateServer]), settingsReady: true,
    rows: ALL.map(id => row(id, id === 'directrate' || id === 'mytour', id === 'directrate')),
    confirmedHotelProfiles: [],
  };
  const internal = await runTravelHotelComparison(request, comparisonContext);
  assert.equal(internal.query.hotel_name_en, 'Sheraton Guangzhou Hotel');
  assert.equal(internal.query.directrate_chain, 'marriott');
  assert.equal(internal.query.directrate_hotel_code, 'GZ-SH', 'resolved Directrate code is kept for a later refresh');
  assert.deepEqual(internal.query.excluded_channels, ['ctrip']);
  assert.ok(internal.planning.selected.some(item => item.channel_id === 'directrate'));
  assert.ok(directrateServer.calls.some(call => call.name === 'hotels'));
  assert.ok(directrateServer.calls.some(call => call.name === 'award'));

  const callsBeforeCustomer = directrateServer.calls.filter(call => call.name === 'award').length;
  const customer = await runTravelHotelComparison(request, { ...comparisonContext, customerTravelView: true });
  assert.equal(customer.query.directrate_chain, undefined, 'customer query must omit the points chain');
  assert.equal(customer.query.directrate_hotel_code, undefined);
  assert.deepEqual(customer.query.excluded_channels, ['携程问道'], 'customer exclusions use only public labels');
  assert.equal(directrateServer.calls.filter(call => call.name === 'award').length, callsBeforeCustomer, 'customer view never calls Directrate');
}

// Telemetry timestamps are not effective channel configuration. Changing only
// updated_at must not evict a valid short-lived cache entry.
{
  const trivagoServer = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: {
      'trivago-accommodation-search': () => ({
        accommodations: [{
          accommodation_id: '100-1', accommodation_name: 'Rosewood Guangzhou', country_city: 'Guangzhou, China',
          deals: [{ advertiser: 'Trip.com', price_per_night: '¥1,000', price_per_stay: '¥2,000', currency: 'CNY', price_attributes: [{ id: 'breakfastIncluded', name: 'Breakfast included' }] }],
        }],
      }),
    },
  });
  const store = new TravelQueryCache({ ttlMs: 60_000 });
  const cacheRows = stamp => ALL.map(id => row(id, id === 'trivago', id === 'trivago', { updated_at: stamp }));
  const cacheContext = (stamp, cache) => ({
    env, fetchImpl: routerFetch([trivagoServer]), settingsReady: true,
    rows: cacheRows(stamp), confirmedHotelProfiles: [], cache: { scopeId: 'round9-cache-user:internal', store, ...cache },
  });
  const input = {
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN', checkIn: '2027-03-15', checkOut: '2027-03-17',
    adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY',
  };
  const first = await runTravelHotelComparison(input, cacheContext('2027-01-01T00:00:00Z'));
  const callsAfterFirst = trivagoServer.calls.filter(call => call.name === 'trivago-accommodation-search').length;
  assert.equal(callsAfterFirst, 1);
  assert.equal(first.rows[0].cache_hit, false);
  const second = await runTravelHotelComparison(input, cacheContext('2027-01-01T00:05:00Z'));
  assert.equal(trivagoServer.calls.filter(call => call.name === 'trivago-accommodation-search').length, callsAfterFirst, 'observation updated_at must not invalidate the cache');
  assert.equal(second.rows[0].cache_hit, true);
  assert.equal(second.rows[0].retrieved_at, first.rows[0].retrieved_at, 'cache hit preserves the real retrieval time');
}

// Frontend context and refresh helpers keep hidden refresh parameters for
// internal results, but never expose them in a customer snapshot.
{
  const offers = Array.from({ length: 4 }, (_, index) => ({
    offer_id: `o-${index}`, price_kind: 'cash', currency: 'CNY', price_per_night: 1000 + index,
    total_price: 2000 + index * 2, price_per_room_per_night: 1000 + index, total_is_estimate: false,
    tax_included: true, room_name: `Room ${index}`, rate_plan_name: 'Public Rate', bed_type: 'King', bed_class: 'king',
    meal_plan: 'Breakfast for 2', breakfast_count: 2, cancel_policy: 'Free cancellation', refundable: true,
    cancellation_class: 'free_cancel', inventory_status: 'unknown', inventory_remaining: null, is_on_request: false,
    commission_estimate: 80, commission_estimate_percent: 8, commission_pretax_total: 1000,
    points_per_night: 56000, price_basis: 'public_price', price_note: 'Tax included',
  }));
  const internal = {
    kind: 'hotel_channel_comparison', customer_pricing: false, retrieved_at: '2027-03-01T03:00:00Z',
    query: {
      hotel_name: '广州瑰丽酒店', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
      check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 1, adults_per_room: 2,
      children: 0, child_ages: [], currency: 'CNY', room_keyword: null, channels_mode: 'default',
      requested_channels: [], excluded_channels: ['ctrip', 'directrate'],
      directrate_chain: 'marriott', directrate_hotel_code: 'GZ001',
    },
    rows: [{ row_id: 'r-1', channel_id: 'rollinggo', channel_label: '奢隐主渠道', status: 'ok', message: '', retrieved_at: '2027-03-01T03:00:00Z', offers }],
    comparable_groups: [], reference_groups: [], notes: [],
  };
  const context = M.buildRecentTravelContext(internal);
  assert.equal(context.audience, 'internal');
  assert.equal(context.query.directrate_chain, 'marriott');
  assert.equal(context.rows[0].offers[0].commission_estimate, 80);
  assert.equal(context.display_order.length, 4);
  assert.equal(context.display_order[0].visible_without_expand, true);
  assert.equal(context.display_order[3].visible_without_expand, false, 'the 4th room is behind the room pager');
  const refreshedQuery = M.queryFromResult(internal);
  assert.equal(refreshedQuery.hotel_name_en, 'Rosewood Guangzhou');
  assert.equal(refreshedQuery.directrate_chain, 'marriott');
  assert.equal(refreshedQuery.directrate_hotel_code, 'GZ001');
  assert.deepEqual(refreshedQuery.exclude_channels, ['ctrip', 'directrate']);

  const customer = { ...internal, customer_pricing: true };
  const customerContext = M.buildRecentTravelContext(customer);
  assert.equal(customerContext.query.directrate_chain, undefined);
  assert.equal(customerContext.rows[0].channel_id, undefined);
  assert.equal(JSON.stringify(customerContext).includes('commission_'), false);
  assert.equal(JSON.stringify(customerContext).includes('points_per_night'), false);
  const customerQuery = M.queryFromResult(customer);
  assert.equal(customerQuery.directrate_chain, undefined, 'customer form refresh must not carry internal chain');
  assert.equal(customerQuery.directrate_hotel_code, undefined);

  // The server rebuilds the allow-list even when a customer turn sends a
  // crafted internal snapshot.
  const crafted = {
    ...context,
    audience: 'customer',
    conversation_id: 'conv-customer',
    query: { ...context.query, excluded_channels: ['ctrip', 'directrate', 'trivago', 'rollinggo'] },
    rows: [{
      row_id: 'r-points', channel_id: 'directrate', channel_label: 'Directrate',
      status: 'ok', message: '佣金 internal', retrieved_at: '2027-03-01T03:00:00Z',
      offers: [
        { offer_id: 'p-1', price_kind: 'points', points_per_night: 56000, commission_estimate: 123, room_name: 'Deluxe' },
        { offer_id: 'c-1', price_kind: 'cash', currency: 'CNY', total_price: 1000, commission_estimate: 123, room_name: 'Deluxe Room - Commission 10%' },
      ],
    }],
  };
  const safe = normaliseRecentTravelContext(crafted, { conversationId: 'conv-customer', customerTravelView: true });
  assert.ok(safe);
  assert.equal(safe.query.directrate_chain, undefined);
  assert.equal(JSON.stringify(safe).includes('points_per_night'), false);
  assert.equal(JSON.stringify(safe).includes('commission'), false);
  assert.deepEqual(safe.query.excluded_channels, ['携程问道', '海外公开价', '奢隐']);
  assert.equal(safe.rows.some(row => row.offers.some(offer => offer.price_kind === 'points')), false);
  assert.equal(normaliseRecentTravelContext(crafted, { conversationId: 'another-conversation', customerTravelView: true }), null, 'conversation isolation');
  assert.equal(normaliseRecentTravelContext({ ...crafted, audience: 'internal' }, { conversationId: 'conv-customer', customerTravelView: true }), null, 'a customer request cannot inherit internal context');
}

// A single-channel refresh replaces only its own row. On failure the old
// successful row survives with a stale marker and its original timestamp.
{
  const base = {
    kind: 'hotel_channel_comparison', customer_pricing: false, retrieved_at: '2027-03-01T03:00:00Z',
    query: {}, planning: { cache: { hits: [], misses: [] } }, notes: [],
    rows: [
      { row_id: 'r-a', channel_id: 'rollinggo', channel_label: '奢隐主渠道', status: 'ok', retrieved_at: '2027-03-01T02:00:00Z', offers: [{ offer_id: 'a-1', price_kind: 'cash', total_price: 1000 }] },
      { row_id: 'r-b', channel_id: 'trivago', channel_label: '公开住宿价渠道一', status: 'ok', retrieved_at: '2027-03-01T02:01:00Z', offers: [{ offer_id: 'b-1', price_kind: 'cash', total_price: 900 }] },
    ],
    comparable_groups: [{ offers: [{ offer_id: 'b-1' }] }],
    reference_groups: [{ offers: [{ offer_id: 'a-1' }] }],
    customer_quotes: [{ offer_id: 'b-1', customer_total_price: 900 }],
  };
  const success = M.mergeChannelRefreshResult(base, {
    rows: [{ row_id: 'r-new', channel_id: 'trivago', channel_label: '公开住宿价渠道一', status: 'ok', retrieved_at: '2027-03-01T04:00:00Z', offers: [{ offer_id: 'b-2', price_kind: 'cash', total_price: 850 }] }],
  }, 'trivago', 'Trivago');
  assert.equal(success.outcome, 'updated');
  assert.equal(success.result.rows.find(row => row.channel_id === 'rollinggo').retrieved_at, '2027-03-01T02:00:00Z', 'other channels keep their timestamp');
  assert.equal(success.result.rows.find(row => row.channel_id === 'trivago').retrieved_at, '2027-03-01T04:00:00Z');
  assert.equal(success.result.retrieved_at, '2027-03-01T04:00:00Z');
  assert.deepEqual(success.result.comparable_groups, [], 'old lowest groups are not reused after a partial refresh');
  assert.equal(success.result.customer_quotes.some(quote => quote.offer_id === 'b-1'), false, 'quotes for the replaced target are dropped');

  const stale = M.mergeChannelRefreshResult(base, {
    rows: [{ row_id: 'r-b-fail', channel_id: 'trivago', channel_label: '公开住宿价渠道一', status: 'error', message: 'timeout', retrieved_at: '2027-03-01T05:00:00Z', offers: [] }],
  }, 'trivago', 'Trivago');
  assert.equal(stale.outcome, 'stale');
  const kept = stale.result.rows.find(row => row.channel_id === 'trivago');
  assert.equal(kept.offers[0].offer_id, 'b-1');
  assert.equal(kept.retrieved_at, '2027-03-01T02:01:00Z', 'failed refresh preserves the old timestamp');
  assert.equal(kept.stale, true);
  assert.match(kept.stale_notice, /timeout/);
  assert.equal(stale.result.rows.find(row => row.channel_id === 'rollinggo').stale, undefined);
}

console.log('Round 9 autonomous pricing policy regression passed: conservative brand inference, explicit exclusions, query/refresh parameters, cache telemetry isolation, safe recent context and single-channel merge/stale behavior');
