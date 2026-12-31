import assert from 'node:assert/strict';
import { runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { queryLiteApiHotel } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import { customerTravelChannelLabel } from '../supabase/functions/ai-accounting/travel-pricing.ts';
import { makeMcpServer, routerFetch } from './support/mcp-fake.mjs';

const env = values => name => values[name];
const CHECK_IN = '2027-03-15';
const CHECK_OUT = '2027-03-16';
const NIGHTS = 1;

// ---------------------------------------------------------------------------
// 1. Authoritative customer channel names (round 7 rework 02).
// ---------------------------------------------------------------------------
{
  assert.equal(customerTravelChannelLabel('rollinggo'), '奢隐');
  assert.equal(customerTravelChannelLabel('liteapi'), '海外优惠价');
  assert.equal(customerTravelChannelLabel('trivago'), '海外公开价');
  assert.equal(customerTravelChannelLabel('flybest'), '高端权益价');
  assert.equal(customerTravelChannelLabel('ctrip'), '携程问道');
  assert.equal(customerTravelChannelLabel('directrate'), null, 'Directrate is completely hidden from customers');
  assert.equal(customerTravelChannelLabel('skiplagged'), '公开住宿价渠道二', 'unmentioned channels keep their prior neutral labels');
  assert.equal(customerTravelChannelLabel('kiwi'), '机票渠道');
  assert.equal(customerTravelChannelLabel('viator'), '活动渠道');
  assert.equal(customerTravelChannelLabel('unknown-channel', '外部回退'), '外部回退');
  assert.equal(customerTravelChannelLabel('unknown-channel'), null);
  for (const label of ['奢隐', '海外优惠价', '海外公开价', '高端权益价', '携程问道']) {
    assert.equal(/RollingGo|LiteAPI|Nuitée|Trivago|FlyBest|Directrate|携程问道\/|（|\(/.test(label), false, `${label} must be shown verbatim without supplier names or notes`);
  }
}

// ---------------------------------------------------------------------------
// 2. End-to-end fixtures: every customer-visible channel through its adapter.
// ---------------------------------------------------------------------------
const rollinggoServer = makeMcpServer({
  url: 'https://mcp.rollinggo.test/mcp',
  handlers: {
    searchHotels: () => ({
      success: true,
      hotelInformationList: [{
        hotelId: 102906, name: 'Rosewood Guangzhou', nameEn: 'Rosewood Guangzhou', brand: 'Rosewood',
        address: 'Guangzhou', starRating: 5, price: { hasPrice: true, currency: 'CNY', lowestPrice: 1000 },
        areaCode: 'CN', bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
      }],
    }),
    getHotelDetail: () => ({
      success: true, hotelId: 102906, name: 'Rosewood Guangzhou', checkIn: CHECK_IN, checkOut: CHECK_OUT,
      bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
      roomRatePlans: [{
        roomName: 'Deluxe King', roomNameCn: '豪华大床房', ratePlanId: 'RP_1', ratePlanName: '含双早可取消',
        averagePrice: 1000, bedTypeDescription: '1 张特大床', currency: 'CNY', mealTypeStr: '含双早',
        isOnRequest: false, cancelPolicy: '入住前1天可免费取消', roomInfo: { maxOccupancy: 2 },
      }],
    }),
  },
});
const trivagoServer = makeMcpServer({
  url: 'https://mcp.trivago.com/mcp',
  handlers: {
    'trivago-accommodation-search': () => ({
      accommodations: [{
        accommodation_id: '100-1', accommodation_name: 'Rosewood Guangzhou', country_city: 'Guangzhou, China',
        deals: [{
          advertiser: 'Trip.com', price_per_night: '¥1,000', price_per_stay: '¥1,000', currency: 'CNY',
          deal_url: 'https://www.trivago.com/deal/example',
          price_attributes: [{ id: 'breakfastIncluded', name: 'Breakfast included' }, { id: 'nonRefundable', name: 'Non-refundable' }],
        }],
      }],
    }),
  },
});
const liteapiServer = makeMcpServer({
  url: 'https://mcp.connect.nuitee.com/api/mcp',
  handlers: {
    post_hotels_rates: () => ({
      hotels: [{ id: 'lp1', name: 'Rosewood Guangzhou' }],
      data: [{
        hotelId: 'lp1', city: 'Guangzhou',
        roomTypes: [{
          offerRetailRate: { amount: 1100, currency: 'CNY' },
          netTotal: { amount: 1000, currency: 'CNY' },
          rates: [{
            name: 'Deluxe King Room',
            netPrice: { amount: 1000, currency: 'CNY' },
            commission: [{ amount: 100, currency: 'CNY' }],
            retailRate: { total: [{ amount: 1100, currency: 'CNY' }], taxesAndFees: [{ included: true, amount: 50, currency: 'CNY' }] },
          }],
        }],
      }],
    }),
  },
});
const mytourServer = makeMcpServer({
  url: 'https://mytour.travel/mcp',
  handlers: {
    find_hotel: () => ({ count: 1, candidates: [{ aid: 'AI-1', name: 'Rosewood Guangzhou', city: 'Guangzhou', gds: { sabre: 'RW 324222' } }] }),
  },
});
const flybestServer = makeMcpServer({
  url: 'https://ai.flybest.org/mcp',
  handlers: {
    sabre_hotel_rates_coded: () => ({
      rates: [{
        room_name: 'Deluxe Room - Commission 10%', rate_name: 'Virtuoso', total_price: '¥3,000', currency: 'CNY',
        breakfast_included: true, refundable: true,
        cancellation_policy: '不可取消；佣金 300',
        commission: { amount: 300, currency: 'CNY', rate: 10, basis: 'room_total' },
        perks: ['每日早餐', 'USD 100 酒店消费额度', '佣金 300'],
      }],
    }),
  },
});
const directrateServer = makeMcpServer({
  url: 'https://api.directrate.dev/mcp',
  requiredHeaders: { 'x-api-key': 'dr_synthetic_key' },
  handlers: {
    hotels: () => ({ homes: [], hotels: [{ code: 'GZ001', name: 'Rosewood Guangzhou', city: 'Guangzhou' }] }),
    award: (args) => ({
      chain: 'marriott', hotel: { code: 'GZ001', name: 'Rosewood Guangzhou', brand: 'Rosewood', currency: 'CNY' },
      checkin: CHECK_IN, los: NIGHTS, occupancy: args.occupancy, status: 'available',
      award_rates: [{
        room_code: 'DLX', room_name: 'Deluxe King', rate_name: 'Free Night', award_type: 'standard',
        points_per_night: 56000, points_total: 56000, cash_copay: 0, taxes_fees: null, currency: 'CNY', rooms_left: 2,
      }],
      cash_comparison: { lowest_cash: 479, lowest_cash_after_tax: 569.54, member_rate: 479, currency: 'CNY', fx_to_usd: 1 },
      cpp: 1.02, lowest_points: 56000, credits_charged: 1, shopped_at: '2027-03-01T03:00:00Z',
    }),
  },
});

const baseFetch = routerFetch([rollinggoServer, trivagoServer, liteapiServer, mytourServer, flybestServer, directrateServer]);
const mcpNames = new Map([
  [rollinggoServer.url, 'rollinggo'],
  [trivagoServer.url, 'trivago'],
  [liteapiServer.url, 'liteapi'],
  [mytourServer.url, 'mytour'],
  [flybestServer.url, 'flybest'],
  [directrateServer.url, 'directrate'],
]);
const makeCalls = () => ({ rollinggo: 0, trivago: 0, skiplagged: 0, liteapi: 0, mytour: 0, flybest: 0, directrate: 0, ctrip: 0, other: 0 });
const counters = makeCalls();
const countedFetch = async (input, init = {}) => {
  const url = String(typeof input === 'string' ? input : input.url || input);
  const name = mcpNames.get(url);
  if (name) counters[name] += 1;
  else if (url.includes('wendao-skill-prod.ctrip.com')) counters.ctrip += 1;
  else { counters.other += 1; return new Response('unexpected fetch', { status: 500 }); }
  return baseFetch(input, init);
};
const resetCalls = () => { for (const key of Object.keys(counters)) counters[key] = 0; };
const anyCalls = () => Object.values(counters).some(value => value > 0);

const baseEnv = env({
  TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo_synthetic_key', ROLLINGGO_MCP_URL: rollinggoServer.url,
  TRAVEL_SEARCH_ENABLED: 'true',
  LITEAPI_API_KEY: 'lite_synthetic_key',
  DIRECTRATE_API_KEY: 'dr_synthetic_key',
  CTRIP_WENDAO_TOKEN: 'ctrip_synthetic_token',
});
const explicitRows = [
  { channel_id: 'rollinggo', preference_configured: true, enabled: true, is_default: true },
  { channel_id: 'trivago', preference_configured: true, enabled: true, is_default: true },
  { channel_id: 'skiplagged', preference_configured: true, enabled: false, is_default: false },
  { channel_id: 'mytour', preference_configured: true, enabled: true, is_default: false },
  { channel_id: 'flybest', preference_configured: true, enabled: true, is_default: true },
  { channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: true },
  { channel_id: 'directrate', preference_configured: true, enabled: true, is_default: true },
  { channel_id: 'ctrip', preference_configured: true, enabled: true, is_default: true },
  { channel_id: 'tripdeals', preference_configured: true, enabled: false, is_default: false },
  { channel_id: 'kiwi', preference_configured: true, enabled: false, is_default: false },
  { channel_id: 'viator', preference_configured: true, enabled: false, is_default: false },
];
const baseInput = {
  hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
  checkIn: CHECK_IN, checkOut: CHECK_OUT, adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY',
  directrateChain: 'marriott',
};
const context = {
  env: baseEnv,
  rows: explicitRows,
  flybestToken: { accessToken: 'fly_test_token', expiresAt: '2099-01-01T00:00:00.000Z' },
  fetchImpl: countedFetch,
  confirmedHotelProfiles: [{
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou',
    pointsEligibility: 'confirmed', perksEligibility: 'confirmed',
    loyaltyProgram: 'marriott', directrateHotelCode: 'GZ001',
  }],
};
const byLabel = rows => new Map(rows.map(row => [row.channel_label, row]));
const PUBLIC_LABELS = ['奢隐', '海外公开价', '海外优惠价', '高端权益价'];
const INTERNAL_LABELS = { rollinggo: '奢隐主渠道', trivago: '公开住宿价渠道一', flybest: '权益价渠道二', liteapi: '净价渠道', directrate: '积分渠道', ctrip: '独立授权渠道一' };
const INTERNAL_IDS = ['rollinggo', 'trivago', 'skiplagged', 'liteapi', 'flybest', 'directrate', 'ctrip', 'mytour', 'tripdeals'];
const INTERNAL_LABEL_TEXTS = ['奢隐主渠道', '公开住宿价渠道一', '公开住宿价渠道二', '净价渠道', '权益价渠道二', '积分渠道', '独立授权渠道一', '独立授权渠道二'];
const SUPPLIER_BRANDS = ['RollingGo', '道旅', 'Trivago', 'LiteAPI', 'Nuitée', 'Nuitee', 'FlyBest', 'Directrate', '携程问道', '携程', 'Trip.com'];

function assertNoInternal(value, message) {
  const text = JSON.stringify(value);
  for (const forbidden of [...INTERNAL_IDS, ...INTERNAL_LABEL_TEXTS, ...SUPPLIER_BRANDS]) {
    assert.equal(text.includes(forbidden), false, `${message}: leaked ${forbidden}`);
  }
}

// ---------------------------------------------------------------------------
// 3. Default query: ordinary user sees only public names/prices and no Directrate.
// ---------------------------------------------------------------------------
{
  resetCalls();
  const customer = await runTravelHotelComparison(baseInput, { ...context, customerTravelView: true });
  assert.equal(customer.customer_pricing, true);
  assert.equal(customer.customer_sanitized, true);
  assert.deepEqual(customer.rows.map(row => row.channel_label).sort(), [...PUBLIC_LABELS].sort());
  assertNoInternal(customer, 'customer default query');
  const labels = byLabel(customer.rows);
  assert.equal(labels.get('奢隐').offers[0].total_price, 1070, 'RollingGo 1000 + 7% = 1070');
  assert.equal(labels.get('奢隐').offers[0].price_per_night, 1070);
  assert.equal(labels.get('奢隐').offers[0].tax_included, null, 'RollingGo returns no tax-basis field; an unknown tax basis must not be shown as included');
  assert.equal(labels.get('海外公开价').offers[0].total_price, 1000, 'Trivago public price has no markup');
  assert.equal(labels.get('海外优惠价').offers[0].total_price, 1070, 'LiteAPI supplier net total 1000 +7% = 1070; supplier commission fields are ignored');
  assert.equal(labels.get('高端权益价').offers[0].total_price, 3000, 'FlyBest room price has no markup and no commission deduction');
  assert.equal(labels.get('高端权益价').offers[0].room_name, '房型信息待核实');
  assert.equal(JSON.stringify(customer).includes('commission'), false);
  assert.equal(JSON.stringify(customer).includes('佣金'), false);
  assert.equal(JSON.stringify(customer).includes('points'), false);
  assert.equal(JSON.stringify(customer).includes('积分'), false);
  assert.equal(counters.directrate, 0, 'Directrate must never be called for a customer default query');
  assert.equal(counters.ctrip, 0, 'Ctrip reference text must never be fetched for customers');
  assert.equal(counters.skiplagged, 0, 'admin-disabled Skiplagged must not be called');
  for (const name of ['rollinggo', 'trivago', 'liteapi', 'flybest', 'mytour']) {
    assert.equal(counters[name] > 0, true, `${name} should have been queried for the default customer comparison`);
  }
  assert.equal(counters.other, 0);
}

// ---------------------------------------------------------------------------
// 4. Employee/admin internal view: real labels, supplier net cost and FlyBest commission.
//    Both roles generate customer_quotes with public names and customer prices.
// ---------------------------------------------------------------------------
{
  resetCalls();
  const internal = await runTravelHotelComparison(baseInput, context);
  assert.equal(internal.customer_pricing, false);
  assert.equal(internal.rows.length, 6, 'internal view keeps the Directrate points row and the Ctrip reference row as well');
  const byId = new Map(internal.rows.map(row => [row.channel_id, row]));
  for (const [id, label] of Object.entries(INTERNAL_LABELS)) {
    if (!byId.has(id)) continue;
    assert.equal(byId.get(id).channel_label, label, `${id} must keep its internal label`);
  }
  assert.equal(byId.get('rollinggo').channel_label, '奢隐主渠道');
  assert.equal(byId.get('rollinggo').offers[0].total_price, 1000, 'internal RollingGo keeps the channel reference price');
  assert.equal(byId.get('rollinggo').offers[0].tax_included, null, 'RollingGo internal offers also keep the unknown tax basis');
  assert.equal(byId.get('trivago').offers[0].total_price, 1000);
  assert.equal('gross_total' in byId.get('liteapi').offers[0], false);
  assert.equal('commission_amount' in byId.get('liteapi').offers[0], false);
  assert.equal('commission_known' in byId.get('liteapi').offers[0], false);
  assert.equal(byId.get('liteapi').offers[0].net_total, 1000);
  assert.equal(byId.get('liteapi').offers[0].total_price, 1000);
  assert.equal('commission_amount' in byId.get('flybest').offers[0], false, 'advisor/supplier commission must be ignored even when FlyBest returns it');
  assert.equal('commission_rate_percent' in byId.get('flybest').offers[0], false, 'advisor/supplier commission rate must be ignored');
  assert.equal(byId.get('flybest').offers[0].commission_estimate_percent, 8, 'internal view uses the system 8% estimate instead');
  assert.equal('commission_estimate' in byId.get('flybest').offers[0], false, 'no pretax base means no estimated amount');
  assert.equal(byId.get('flybest').offers[0].room_name, 'Deluxe Room - Commission 10%', 'internal view keeps supplier room text');
  const directrate = byId.get('directrate');
  assert.equal(directrate.channel_label, '积分渠道');
  assert.equal(directrate.offers[0].price_kind, 'points');
  assert.equal(directrate.offers[0].points_per_night, 56000);
  assert.equal(directrate.offers[0].cents_per_point, 1.02);
  assert.equal(counters.directrate > 0, true, 'internal comparison may query Directrate when it is explicitly enabled');
  assert.equal(byId.get('ctrip').channel_label, '独立授权渠道一', 'internal view keeps the real Ctrip source label');
  assert.equal(counters.ctrip > 0, true, 'internal comparison may query Ctrip because it is explicitly enabled and not a customer request');

  // Employee-generated customer quotes for both roles use public names and
  // customer prices; only the internal rows carry cost or FlyBest commission.
  const quotes = new Map(internal.customer_quotes.map(quote => [quote.channel_label, quote]));
  assert.equal(internal.customer_quotes.length, 4);
  for (const label of PUBLIC_LABELS) assert.equal(quotes.has(label), true, `employee customer quote for ${label} is missing`);
  assert.equal(quotes.get('奢隐').customer_total_price, 1070);
  assert.equal(quotes.get('海外公开价').customer_total_price, 1000);
  assert.equal(quotes.get('海外优惠价').customer_total_price, 1070);
  assert.equal(quotes.get('高端权益价').customer_total_price, 3000);
  assert.equal(quotes.get('高端权益价').room_name, '房型信息待核实');
  assert.deepEqual(quotes.get('高端权益价').perks, ['每日早餐', 'USD 100 酒店消费额度']);
  assertNoInternal(internal.customer_quotes, 'employee/admin-generated customer quotes');
  for (const quote of internal.customer_quotes) {
    assert.equal('commission_amount' in quote, false);
    assert.equal('points_per_night' in quote, false);
    assert.equal(quote.price_locked, true);
    assert.equal(quote.cost_basis_available, false);
    assert.equal(quote.price_nature, 'customer_reference');
  }
  assert.equal(internal.customer_quotes.some(quote => quote.channel_label === '积分渠道'), false, 'points are never customer quotes');
  assert.equal(counters.other, 0);

  // Reproducing the same result object must not re-apply any markup: there is
  // no pricing step on read/copy. The customer view and the employee quote for
  // the same source row stay identical.
  const again = await runTravelHotelComparison(baseInput, { ...context, customerTravelView: true });
  assert.equal(again.rows.find(row => row.channel_label === '奢隐').offers[0].total_price, 1070, 'reopening the same quote must not apply +7% twice');
  assert.equal(again.rows.find(row => row.channel_label === '海外优惠价').offers[0].total_price, 1070, 'reopening the same LiteAPI quote must not apply the 7% markup twice');
}

// ---------------------------------------------------------------------------
// 5. Named queries: public names resolve; Directrate requests are fully hidden.
// ---------------------------------------------------------------------------
{
  resetCalls();
  const named = await runTravelHotelComparison({ ...baseInput, channels: ['奢隐', '海外优惠价'] }, { ...context, customerTravelView: true });
  assert.deepEqual(named.rows.map(row => row.channel_label).sort(), ['奢隐', '海外优惠价'].sort(), 'public channel names must resolve on the server');
  assert.equal(counters.directrate, 0);
  assert.equal(counters.trivago, 0);
  assert.equal(counters.flybest, 0);
  assert.equal(counters.liteapi > 0, true);
  assert.equal(counters.rollinggo > 0, true);
  assertNoInternal(named, 'customer named query');

  for (const requested of [['directrate'], ['积分渠道'], ['Directrate']]) {
    resetCalls();
    const hidden = await runTravelHotelComparison({ ...baseInput, channels: requested }, { ...context, customerTravelView: true });
    assert.deepEqual(hidden.rows, [], `customer Directrate request ${requested[0]} must not create a row, placeholder or message`);
    assert.equal(hidden.comparable_groups.length, 0);
    assert.equal(hidden.customer_pricing, true);
    assertNoInternal(hidden, `customer Directrate request ${requested[0]}`);
    assert.equal(JSON.stringify(hidden).includes('积分'), false);
    assert.equal(JSON.stringify(hidden).includes('points'), false);
    assert.equal(anyCalls(), false, 'Directrate must not be called for any customer request form');
  }
}

// ---------------------------------------------------------------------------
// 6. All channels: the customer still only sees the four public channels.
// ---------------------------------------------------------------------------
{
  resetCalls();
  const all = await runTravelHotelComparison({ ...baseInput, channels: ['all'] }, { ...context, customerTravelView: true });
  assert.deepEqual(all.rows.map(row => row.channel_label).sort(), [...PUBLIC_LABELS].sort());
  assertNoInternal(all, 'customer all-channels query');
  assert.equal(counters.directrate, 0, 'all-channels must not bypass the customer Directrate exclusion');
  assert.equal(counters.ctrip, 0);
  assert.equal(counters.other, 0);
}

// ---------------------------------------------------------------------------
// 7. No-result state: mapping stays in place, Directrate never appears as an
//    unavailable hint or placeholder and is not counted as a displayed channel.
// ---------------------------------------------------------------------------
{
  const emptyTrivago = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: { 'trivago-accommodation-search': () => ({ accommodations: [] }) },
  });
  const empty = await runTravelHotelComparison({ ...baseInput, channels: ['trivago'] }, {
    env: env({}),
    rows: [
      { channel_id: 'trivago', preference_configured: true, enabled: true, is_default: true },
      { channel_id: 'directrate', preference_configured: true, enabled: true, is_default: true },
    ],
    fetchImpl: emptyTrivago.fetchImpl,
    customerTravelView: true,
  });
  assert.equal(empty.rows.length, 1, 'an empty answer has exactly one visible channel row');
  assert.equal(empty.rows[0].channel_label, '海外公开价');
  assert.equal(empty.rows[0].offers.length, 0);
  assert.equal(empty.rows[0].status === 'ok', false, 'no offers cannot be reported as a successful quote');
  assertNoInternal(empty, 'customer no-result query');
  assert.equal(JSON.stringify(empty).includes('积分'), false);

  // Only Directrate enabled: the customer sees zero channels, not an
  // unavailable placeholder and no count that includes Directrate.
  const onlyDirectrate = await runTravelHotelComparison(baseInput, {
    env: baseEnv,
    rows: [
      { channel_id: 'directrate', preference_configured: true, enabled: true, is_default: true },
      { channel_id: 'trivago', preference_configured: true, enabled: false, is_default: false },
      { channel_id: 'skiplagged', preference_configured: true, enabled: false, is_default: false },
      { channel_id: 'rollinggo', preference_configured: true, enabled: false, is_default: false },
      { channel_id: 'liteapi', preference_configured: true, enabled: false, is_default: false },
      { channel_id: 'flybest', preference_configured: true, enabled: false, is_default: false },
      { channel_id: 'ctrip', preference_configured: true, enabled: false, is_default: false },
      { channel_id: 'mytour', preference_configured: true, enabled: true, is_default: false },
    ],
    fetchImpl: async () => { throw new Error('no external call expected when only hidden channels are enabled'); },
    customerTravelView: true,
  });
  assert.deepEqual(onlyDirectrate.rows, []);
  assert.equal(onlyDirectrate.comparable_groups.length, 0);
  assertNoInternal(onlyDirectrate, 'customer only-Directrate enabled');
  assert.equal(JSON.stringify(onlyDirectrate).includes('积分'), false);
}

// ---------------------------------------------------------------------------
// 8. LiteAPI supplier net price is the purchase cost: commission fields are
//    ignored and the single +7% customer rule applies to the net cost.
// ---------------------------------------------------------------------------
{
  const explicitNetServer = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        hotels: [{ id: 'lp1', name: 'Rosewood Guangzhou' }],
        data: [{
          hotelId: 'lp1', city: 'Guangzhou',
          roomTypes: [{
            offerRetailRate: { amount: 1100, currency: 'CNY' },
            rates: [{
              name: 'Deluxe King Room',
              netPrice: { amount: 1000, currency: 'CNY' },
              commission: [{ amount: 100, currency: 'CNY' }],
              retailRate: { total: [{ amount: 1100, currency: 'CNY' }], taxesAndFees: [{ included: true, amount: 50, currency: 'CNY' }] },
            }],
          }],
        }],
      }),
    },
  });
  const input = {
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: CHECK_IN, checkOut: CHECK_OUT,
    adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY',
  };
  const raw = await queryLiteApiHotel(input, { apiKey: 'lite_synthetic_key', fetchImpl: explicitNetServer.fetchImpl });
  assert.equal(raw.status, 'ok');
  const liteRateCall = explicitNetServer.calls.find(call => call.name === 'post_hotels_rates');
  assert.equal(liteRateCall.args.maxRatesPerHotel, 100, 'LiteAPI must not cap at five rates before local matching');
  assert.equal(raw.offers[0].totalPrice, 1000, 'the supplier-stated net is used directly');
  assert.equal(raw.offers[0].netKnown, true);
  assert.equal('commissionKnown' in raw.offers[0], false, 'LiteAPI net-price procurement does not calculate commission');
  assert.equal('commissionAmount' in raw.offers[0], false);
  assert.equal(JSON.stringify(raw.offers[0]).includes('佣金'), false);

  const comparison = await runTravelHotelComparison({ ...input, channels: ['liteapi'] }, {
    env: env({ LITEAPI_API_KEY: 'lite_synthetic_key' }),
    rows: [{ channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: true }],
    fetchImpl: explicitNetServer.fetchImpl,
  });
  assert.equal(comparison.rows[0].offers[0].net_total, 1000, 'internal net stays 1000');
  assert.equal(comparison.rows[0].offers[0].total_price, 1000);
  assert.equal('commission_amount' in comparison.rows[0].offers[0], false, 'LiteAPI never exposes a commission amount');
  assert.equal('commission_known' in comparison.rows[0].offers[0], false);
  assert.equal(comparison.customer_quotes[0].channel_label, '海外优惠价');
  assert.equal(comparison.customer_quotes[0].customer_total_price, 1070, 'existing net 1000 + 7% = 1070, never 963');

  const lowerNetServer = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        hotels: [{ id: 'lp1', name: 'Rosewood Guangzhou' }],
        data: [{
          hotelId: 'lp1', city: 'Guangzhou',
          roomTypes: [{
            offerRetailRate: { amount: 1100, currency: 'CNY' },
            rates: [{
              name: 'Deluxe King Room',
              netPrice: { amount: 950, currency: 'CNY' },
              commission: [{ amount: 100, currency: 'CNY' }],
              retailRate: { total: [{ amount: 1100, currency: 'CNY' }], taxesAndFees: [{ included: true, amount: 50, currency: 'CNY' }] },
            }],
          }],
        }],
      }),
    },
  });
  const lower = await runTravelHotelComparison({ ...input, channels: ['liteapi'] }, {
    env: env({ LITEAPI_API_KEY: 'lite_synthetic_key' }),
    rows: [{ channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: true }],
    fetchImpl: lowerNetServer.fetchImpl,
    customerTravelView: true,
  });
  assert.equal(lower.rows[0].channel_label, '海外优惠价');
  assert.equal(lower.rows[0].offers[0].total_price, 1016.5, 'explicit net 950 +7% = 1016.5, not gross-minus-commission or a second deduction');
}

console.log('Round 7 rework 02/03 customer channel names and net-cost prices passed: default/named/all/no-result queries, employee/admin internal views, employee/admin customer quotes, Directrate hidden for customers while internal points remain, LiteAPI supplier net cost +7% with no commission calculation');
