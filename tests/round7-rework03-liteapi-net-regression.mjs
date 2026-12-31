import assert from 'node:assert/strict';
import { queryLiteApiHotel } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import { findComparableOfferGroups, runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { makeMcpServer } from './support/mcp-fake.mjs';

const env = values => name => values[name];
const LITEAPI_URL = 'https://mcp.connect.nuitee.com/api/mcp';
const CHECK_IN = '2027-03-15';
const CHECK_OUT = '2027-03-17';
const BASE_INPUT = {
  hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: CHECK_IN, checkOut: CHECK_OUT,
  adults: 2, children: 0, childAges: [], currency: 'CNY',
};
const baseRows = () => [{ channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: true }];

function liteServer(payload) {
  return makeMcpServer({ url: LITEAPI_URL, handlers: { post_hotels_rates: () => payload } });
}
function litePayload(roomType) {
  return {
    hotels: [{ id: 'lp1', name: 'Rosewood Guangzhou' }],
    data: [{ hotelId: 'lp1', city: 'Guangzhou', roomTypes: [roomType] }],
  };
}
const rate = (extra = {}) => ({
  name: 'Deluxe King Room',
  boardName: 'Breakfast Included',
  cancellationPolicies: { refundableTag: 'RFN', cancelPolicyInfos: [] },
  ...extra,
});
const tax = (included) => ({ included, description: 'Tax and service fee', amount: 80, currency: 'CNY' });
function comparisonContext(server, rooms) {
  return {
    env: env({
      LITEAPI_API_KEY: 'lite_test_key',
      TRAVEL_CHANNEL_TRIVAGO_ENABLED: 'false',
      TRAVEL_CHANNEL_SKIPLAGGED_ENABLED: 'false',
    }),
    rows: baseRows(),
    fetchImpl: server.fetchImpl,
  };
}
function assertNoCommissionText(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const forbidden of ['commission', '佣金', '返佣', '返点', '含佣', '扣佣', '佣金未提供']) {
    assert.equal(text.includes(forbidden), false, `${label} must not contain ${forbidden}`);
  }
}

// ---------------------------------------------------------------------------
// 1. Single room: explicit roomType net total and rate net price, no retail
//    fields, must still be quotable. Cost 1000, customer 1070, margin 70.
// ---------------------------------------------------------------------------
{
  const server = liteServer(litePayload({
    netTotal: { amount: 1000, currency: 'CNY' },
    rates: [rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } })],
  }));
  const input = { ...BASE_INPUT, rooms: 1 };
  const adapter = await queryLiteApiHotel(input, { apiKey: 'lite_test_key', fetchImpl: server.fetchImpl });
  assert.equal(adapter.status, 'ok', 'a verified net total must quote without any retail field');
  assert.equal(adapter.offers.length, 1);
  assert.equal(adapter.offers[0].netKnown, true);
  assert.equal(adapter.offers[0].totalPrice, 1000);
  assert.equal(adapter.offers[0].pricePerNight, 500, '2 nights, 1 room: 1000 / 2 = 500 per room/night');
  assert.equal(adapter.offers[0].netTotalPrice, 1000);
  assert.equal(adapter.offers[0].taxIncluded, null, 'no tax list means the tax basis is unknown, not included');
  assert.equal('commissionKnown' in adapter.offers[0], false);
  assert.equal('commissionAmount' in adapter.offers[0], false);
  assert.equal('grossTotalPrice' in adapter.offers[0], false);
  assert.equal(adapter.metadata.net_cost_verified, true);
  assert.equal(JSON.stringify(adapter).includes('commission'), false);
  assertNoCommissionText(adapter, 'single-room adapter result');

  const internal = await runTravelHotelComparison(input, comparisonContext(server, 1));
  assert.equal(internal.rows[0].offers[0].total_price, 1000, 'internal cost is the supplier net total');
  assert.equal(internal.rows[0].offers[0].price_per_room_per_night, 500);
  assert.equal(internal.rows[0].offers[0].net_total, 1000);
  assert.equal(internal.rows[0].offers[0].net_known, true);
  assert.equal('commission_amount' in internal.rows[0].offers[0], false);
  assert.equal('commission_known' in internal.rows[0].offers[0], false);
  assert.equal(internal.customer_quotes.length, 1);
  assert.equal(internal.customer_quotes[0].channel_label, '海外优惠价');
  assert.equal(internal.customer_quotes[0].customer_total_price, 1070);
  assert.equal(internal.customer_quotes[0].customer_average_price, 535);
  assert.equal(Math.round((internal.customer_quotes[0].customer_total_price - internal.rows[0].offers[0].total_price) * 100) / 100, 70, 'expected margin is 70');

  const customer = await runTravelHotelComparison(input, { ...comparisonContext(server, 1), customerTravelView: true });
  assert.equal(customer.rows[0].channel_label, '海外优惠价');
  assert.equal(customer.rows[0].offers[0].total_price, 1070);
  assert.equal(customer.rows[0].offers[0].price_per_night, 535);
  assert.equal('commission_amount' in customer.rows[0].offers[0], false);
  assert.equal('gross_total' in customer.rows[0].offers[0], false);
  assert.equal('net_total' in customer.rows[0].offers[0], false);
  assertNoCommissionText(customer, 'single-room customer result');
  assert.equal(JSON.stringify(customer).includes('LiteAPI'), false);
}

// ---------------------------------------------------------------------------
// 2. Two rooms: total 2000, two room components 1000 + 1000. Internal cost
//    2000, customer 2140, room/night 535, margin 140; the first rate alone
//    (1070) must never be used for the whole booking.
// ---------------------------------------------------------------------------
{
  const twoRoomRates = [
    rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' }, retailRate: { total: [{ amount: 2000, currency: 'CNY' }], taxesAndFees: [tax(true)] } }),
    rate({ occupancyNumber: 2, name: 'Deluxe King Room', netPrice: { amount: 1000, currency: 'CNY' }, retailRate: { total: [{ amount: 2000, currency: 'CNY' }], taxesAndFees: [tax(true)] } }),
  ];
  const server = liteServer(litePayload({
    netTotal: { amount: 2000, currency: 'CNY' },
    offerRetailRate: { amount: 2000, currency: 'CNY' },
    rates: twoRoomRates,
  }));
  const input = { ...BASE_INPUT, rooms: 2 };
  const adapter = await queryLiteApiHotel(input, { apiKey: 'lite_test_key', fetchImpl: server.fetchImpl });
  assert.equal(adapter.status, 'ok');
  assert.equal(adapter.offers[0].netKnown, true);
  assert.equal(adapter.offers[0].totalPrice, 2000);
  assert.equal(adapter.offers[0].pricePerNight, 500, '2000 / 2 nights / 2 rooms = 500');
  assert.equal(adapter.offers[0].taxIncluded, true, 'every room explicitly marks its tax as included');
  assert.equal('commissionKnown' in adapter.offers[0], false);
  assertNoCommissionText(adapter.offers[0], 'two-room adapter offer');

  const internal = await runTravelHotelComparison(input, comparisonContext(server, 2));
  const internalOffer = internal.rows[0].offers[0];
  assert.equal(internalOffer.total_price, 2000, 'internal total cost must be 2000, not 1070');
  assert.equal(internalOffer.price_per_room_per_night, 500);
  assert.equal(internalOffer.price_all_rooms_per_night, 1000);
  assert.equal(internalOffer.price_basis, 'net_estimate');
  assert.equal(internal.customer_quotes.length, 1);
  const quote = internal.customer_quotes[0];
  assert.equal(quote.channel_label, '海外优惠价');
  assert.equal(quote.customer_total_price, 2140);
  assert.equal(quote.customer_average_price, 535, '2140 / 2 nights / 2 rooms = 535 per room/night');
  assert.equal(Math.round((quote.customer_total_price - internalOffer.total_price) * 100) / 100, 140, 'expected margin is 140');
  assertNoCommissionText(quote, 'two-room employee customer quote');

  const customer = await runTravelHotelComparison(input, { ...comparisonContext(server, 2), customerTravelView: true });
  assert.equal(customer.rows[0].offers[0].total_price, 2140);
  assert.equal(customer.rows[0].offers[0].price_per_night, 535);
  assert.equal(customer.rows[0].offers[0].price_per_room_per_night, 535);
  assert.equal(customer.rows[0].offers[0].price_all_rooms_per_night, 1070);
  assert.equal(customer.rows[0].offers[0].tax_included, true);
  assert.equal('commission_amount' in customer.rows[0].offers[0], false);
  assertNoCommissionText(customer, 'two-room customer result');
}

// ---------------------------------------------------------------------------
// 3. Unequal per-room net components: complete, unique, same-currency coverage
//    can be summed when no total exists, and must match an explicit total.
// ---------------------------------------------------------------------------
{
  const serverWithTotal = liteServer(litePayload({
    netTotal: { amount: 2200, currency: 'CNY' },
    offerRetailRate: { amount: 3000, currency: 'CNY' },
    rates: [
      rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } }),
      rate({ occupancyNumber: 2, netPrice: { amount: 1200, currency: 'CNY' } }),
    ],
  }));
  const input = { ...BASE_INPUT, rooms: 2 };
  const adapter = await queryLiteApiHotel(input, { apiKey: 'lite_test_key', fetchImpl: serverWithTotal.fetchImpl });
  assert.equal(adapter.offers[0].netKnown, true);
  assert.equal(adapter.offers[0].totalPrice, 2200, 'explicit total 2200 wins and agrees with 1000 + 1200');
  assert.equal(adapter.offers[0].pricePerNight, 550);

  const noTotalServer = liteServer(litePayload({
    rates: [
      rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } }),
      rate({ occupancyNumber: 2, netPrice: { amount: 1200, currency: 'CNY' } }),
    ],
  }));
  const summed = await queryLiteApiHotel(input, { apiKey: 'lite_test_key', fetchImpl: noTotalServer.fetchImpl });
  assert.equal(summed.offers[0].netKnown, true, 'rate-only components may sum when they cover every room exactly once');
  assert.equal(summed.offers[0].totalPrice, 2200);
  const comparison = await runTravelHotelComparison(input, comparisonContext(noTotalServer, 2));
  assert.equal(comparison.rows[0].offers[0].total_price, 2200);
  assert.equal(comparison.customer_quotes[0].customer_total_price, 2354);
  assert.equal(comparison.customer_quotes[0].customer_average_price, 588.5);
  assert.equal(Math.round((comparison.customer_quotes[0].customer_total_price - 2200) * 100) / 100, 154);
}

// ---------------------------------------------------------------------------
// 4. Pending states: missing, conflicting, duplicate/incomplete coverage and
//    currency conflicts never become a definite price or customer quote.
// ---------------------------------------------------------------------------
{
  const cases = [
    {
      name: 'total conflicts with complete room sum',
      payload: litePayload({
        netTotal: { amount: 2000, currency: 'CNY' },
        rates: [
          rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } }),
          rate({ occupancyNumber: 2, netPrice: { amount: 900, currency: 'CNY' } }),
        ],
      }),
    },
    {
      name: 'only one of two rooms has a net component and no total',
      payload: litePayload({ rates: [rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } })] }),
    },
    {
      name: 'duplicate room coverage',
      payload: litePayload({
        rates: [
          rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } }),
          rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } }),
        ],
      }),
    },
    {
      name: 'two room components without occupancy coverage',
      payload: litePayload({
        rates: [
          rate({ netPrice: { amount: 1000, currency: 'CNY' } }),
          rate({ netPrice: { amount: 1000, currency: 'CNY' } }),
        ],
      }),
    },
    {
      name: 'mixed component currencies',
      payload: litePayload({
        netTotal: { amount: 2000, currency: 'CNY' },
        rates: [
          rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } }),
          rate({ occupancyNumber: 2, netPrice: { amount: 1000, currency: 'USD' } }),
        ],
      }),
    },
    {
      name: 'net amounts without any currency',
      payload: litePayload({
        netTotal: 2000,
        rates: [
          rate({ occupancyNumber: 1, netPrice: 1000 }),
          rate({ occupancyNumber: 2, netPrice: 1000 }),
        ],
      }),
    },
    {
      name: 'retail price and commission fields only',
      payload: litePayload({
        offerRetailRate: { amount: 1100, currency: 'CNY' },
        rates: [rate({ commission: [{ amount: 100, currency: 'CNY' }], retailRate: { total: [{ amount: 1100, currency: 'CNY' }], taxesAndFees: [tax(true)] } })],
      }),
    },
    {
      name: 'explicit zero total with otherwise complete components',
      payload: litePayload({
        netTotal: { amount: 0, currency: 'CNY' },
        rates: [
          rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' } }),
          rate({ occupancyNumber: 2, netPrice: { amount: 1000, currency: 'CNY' } }),
        ],
      }),
    },
  ];
  for (const testCase of cases) {
    const server = liteServer(testCase.payload);
    const rooms = testCase.name === 'only one of two rooms has a net component and no total' ? 2 : 2;
    const input = { ...BASE_INPUT, rooms };
    const adapter = await queryLiteApiHotel(input, { apiKey: 'lite_test_key', fetchImpl: server.fetchImpl });
    assert.equal(adapter.status, 'ok', `${testCase.name}: the supplier returned room types, so the row remains reportable`);
    assert.equal(adapter.offers.length > 0, true);
    assert.equal(adapter.offers[0].netKnown, false, `${testCase.name}: net cost must be pending, not guessed`);
    assert.equal(adapter.offers[0].totalPrice, undefined, `${testCase.name}: no definite total price`);
    assert.equal(adapter.offers[0].netTotalPrice, undefined);
    assert.equal('commissionKnown' in adapter.offers[0], false, `${testCase.name}: commission is never calculated`);
    assert.match(adapter.offers[0].priceNote, /待核价/);
    assert.doesNotMatch(adapter.offers[0].priceNote, /佣金|commission|含佣/i);
    const internal = await runTravelHotelComparison(input, comparisonContext(server, rooms));
    assert.equal(internal.rows[0].offers[0].total_price, undefined, `${testCase.name}: internal cost pending`);
    assert.equal(internal.rows[0].offers[0].net_known, false);
    assert.equal(internal.customer_quotes.length, 0, `${testCase.name}: no customer quote may be generated`);
    const customer = await runTravelHotelComparison(input, { ...comparisonContext(server, rooms), customerTravelView: true });
    assert.equal(customer.rows[0].offers.length, 0, `${testCase.name}: no customer offer`);
    assert.equal(customer.rows[0].status, 'unavailable');
    for (const forbidden of ['1070', '2140', '1,070', '2,140', 'commission', '佣金']) {
      assert.equal(JSON.stringify(customer).includes(forbidden), false, `${testCase.name}: customer result must not contain ${forbidden}`);
    }
  }
  assert.equal(cases.length, 8);
}

// ---------------------------------------------------------------------------
// 5. Tax basis: explicit included true/false, missing boolean, one unknown
//    room, empty list, and exclusion from a strict comparable lowest group.
// ---------------------------------------------------------------------------
{
  const taxServer = (taxesAndFees) => liteServer(litePayload({
    netTotal: { amount: 1000, currency: 'CNY' },
    rates: [rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' }, retailRate: { total: [{ amount: 1100, currency: 'CNY' }], taxesAndFees } })],
  }));
  const withTaxes = async (taxesAndFees) => {
    const server = taxServer(taxesAndFees);
    const result = await queryLiteApiHotel({ ...BASE_INPUT, rooms: 1 }, { apiKey: 'lite_test_key', fetchImpl: server.fetchImpl });
    return result.offers[0];
  };
  assert.equal((await withTaxes([tax(true)])).taxIncluded, true, 'explicit included=true is tax-included');
  assert.equal((await withTaxes([tax(false)])).taxIncluded, false, 'explicit included=false is not tax-included');
  assert.equal((await withTaxes([{ amount: 80, currency: 'CNY', description: 'Tax' }])).taxIncluded, null, 'an omitted included field is unknown, not true');
  assert.equal((await withTaxes([{ included: true, amount: 80, currency: 'CNY' }, { amount: 20, currency: 'CNY' }])).taxIncluded, null, 'one missing item makes the whole offer tax basis unknown');
  assert.equal((await withTaxes([{ included: true, amount: 80, currency: 'CNY' }, { included: false, amount: 20, currency: 'CNY' }])).taxIncluded, false, 'any explicit not-included item means not fully tax-included');
  assert.equal((await withTaxes([])).taxIncluded, null, 'an empty tax list has no explicit tax basis');
  assert.equal((await withTaxes([{ included: true, amount: 0, currency: 'CNY' }])).taxIncluded, true);

  const partialRooms = liteServer(litePayload({
    netTotal: { amount: 2000, currency: 'CNY' },
    rates: [
      rate({ occupancyNumber: 1, netPrice: { amount: 1000, currency: 'CNY' }, retailRate: { total: [{ amount: 1000, currency: 'CNY' }], taxesAndFees: [tax(true)] } }),
      rate({ occupancyNumber: 2, netPrice: { amount: 1000, currency: 'CNY' }, retailRate: { total: [{ amount: 1000, currency: 'CNY' }] } }),
    ],
  }));
  const partial = await queryLiteApiHotel({ ...BASE_INPUT, rooms: 2 }, { apiKey: 'lite_test_key', fetchImpl: partialRooms.fetchImpl });
  assert.equal(partial.offers[0].totalPrice, 2000);
  assert.equal(partial.offers[0].taxIncluded, null, 'one room without a tax list keeps the whole offer tax basis unknown');

  // Unknown tax must prevent a strict lowest-price conclusion, while two
  // explicitly tax-included same-condition offers can still form a group.
  const offer = (channel, label, taxIncluded) => ({
    channel_id: channel, channel_label: label, status: 'ok', message: '', retrieved_at: '2027-03-01T00:00:00.000Z', latency_ms: 10,
    offers: [{
      price_kind: 'cash', currency: 'CNY', price_basis: 'public_price', price_per_night: 1000, price_per_room_per_night: 1000,
      price_all_rooms_per_night: 1000, total_price: 2000, tax_included: taxIncluded, room_name: '豪华大床房',
      bed_type: '1 张特大床', meal_plan: '双早', cancel_policy: '2027-03-14 18:00 前可免费取消', cancel_deadline: '2027-03-14T18:00',
      refundable: true, perks: [], inventory_status: 'known', inventory_remaining: 5, is_on_request: false, is_sandbox: false,
      hotel_name: '广州瑰丽酒店',
    }],
  });
  const groupOptions = { audience: 'internal', nights: 2, rooms: 1, checkIn: CHECK_IN, checkOut: CHECK_OUT, adults: 2, children: 0, childAges: [] };
  assert.equal(findComparableOfferGroups([offer('a', '渠道甲', true), offer('b', '渠道乙', true)], groupOptions).length, 1, 'explicitly tax-included comparable offers still group');
  assert.equal(findComparableOfferGroups([offer('a', '渠道甲', true), offer('b', '渠道乙', null)], groupOptions).length, 0, 'unknown tax basis cannot enter a strict lowest-price group');
  assert.equal(findComparableOfferGroups([offer('a', '渠道甲', true), offer('b', '渠道乙', false)], groupOptions).length, 0, 'tax-included and not-included offers are not comparable');
}

console.log('Round 7 rework 03 LiteAPI net-price regression passed: single/multi-room totals, unequal and rate-only sums, pending conflicts/missing/currency cases, supplier commission/retail ignored, tax unknown/false/true handling and strict comparable-group exclusion');
