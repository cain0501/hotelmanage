import assert from 'node:assert/strict';
import { runTravelHotelComparison, findComparableOfferGroups } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { travelToolResultForModel } from '../supabase/functions/ai-accounting/travel-public.ts';
import { makeMcpServer } from './support/mcp-fake.mjs';

const env = values => name => values[name];
const LITEAPI_URL = 'https://mcp.connect.nuitee.com/api/mcp';
const CHECK_IN = '2027-01-17';
const CHECK_OUT = '2027-01-19';
const CONDITION_CONFLICT = '各房条件不同，待核实';
const BASE_INPUT = {
  hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: CHECK_IN, checkOut: CHECK_OUT,
  adults: 2, children: 0, childAges: [], currency: 'CNY',
};
const liteRows = () => [{ channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: true }];
const liteServer = payload => makeMcpServer({ url: LITEAPI_URL, handlers: { post_hotels_rates: () => payload } });
const litePayload = roomType => ({
  hotels: [{ id: 'lp1', name: 'Rosewood Guangzhou' }],
  data: [{ hotelId: 'lp1', city: 'Guangzhou', roomTypes: [roomType] }],
});
const comparisonContext = server => ({
  env: env({
    LITEAPI_API_KEY: 'lite_test_key',
    TRAVEL_CHANNEL_TRIVAGO_ENABLED: 'false',
    TRAVEL_CHANNEL_SKIPLAGGED_ENABLED: 'false',
  }),
  rows: liteRows(),
  fetchImpl: server.fetchImpl,
});
async function compare(input, server) {
  const internal = await runTravelHotelComparison(input, comparisonContext(server));
  const customer = await runTravelHotelComparison(input, { ...comparisonContext(server), customerTravelView: true });
  return { internal, customer };
}
const taxItem = included => ({ amount: 80, currency: 'CNY', description: 'Tax and service fee', included });
const cancelA = {
  refundableTag: 'RFN',
  cancelPolicyInfos: [{ cancelTime: '2027-01-16 18:00', amount: 100, currency: 'CNY', type: 'amount' }],
};
const cancelB = {
  refundableTag: 'RFN',
  cancelPolicyInfos: [{ cancelTime: '2027-01-15 18:00', amount: 200, currency: 'CNY', type: 'amount' }],
};
const taxRate = (occupancy, taxesAndFees, overrides = {}) => ({
  name: 'Standard', boardName: 'Breakfast for 2', occupancyNumber: occupancy, netPrice: { amount: 1000, currency: 'CNY' },
  cancellationPolicies: cancelA,
  retailRate: { taxesAndFees },
  ...overrides,
});
const plainRate = (occupancy, overrides = {}) => ({
  name: 'Standard', boardName: 'Breakfast for 2', occupancyNumber: occupancy, netPrice: { amount: 1000, currency: 'CNY' },
  cancellationPolicies: cancelA,
  ...overrides,
});
const rateWithoutTaxList = (occupancy, overrides = {}) => ({
  name: 'Standard', boardName: 'Breakfast for 2', occupancyNumber: occupancy, netPrice: { amount: 1000, currency: 'CNY' },
  cancellationPolicies: cancelA,
  ...overrides,
});

// ---------------------------------------------------------------------------
// 1. Amount/localized format parsing and embedded-currency conflicts.
//    Repro: one room, one named rate, no rate netPrice, replacing netTotal.
// ---------------------------------------------------------------------------
{
  const validCases = [
    { label: 'finite number', netTotal: { amount: 1000, currency: 'CNY' }, currency: 'CNY' },
    { label: 'plain numeric string', netTotal: { amount: '1000', currency: 'CNY' }, currency: 'CNY' },
    { label: 'US grouped amount', netTotal: { amount: '1,000.00', currency: 'CNY' }, currency: 'CNY' },
    { label: 'currency-prefixed string', netTotal: { amount: 'USD 1000', currency: 'USD' }, currency: 'USD' },
    { label: 'currency-symbol string', netTotal: { amount: '¥1,000', currency: 'CNY' }, currency: 'CNY' },
    { label: 'EU grouped amount', netTotal: { amount: '1.000,00', currency: 'EUR' }, currency: 'EUR' },
    { label: 'space grouped amount', netTotal: { amount: '1 000,00', currency: 'EUR' }, currency: 'EUR' },
  ];
  for (const testCase of validCases) {
    const server = liteServer(litePayload({
      netTotal: testCase.netTotal,
      rates: [{ name: 'Deluxe Room' }],
    }));
    const input = { ...BASE_INPUT, rooms: 1 };
    const { internal, customer } = await compare(input, server);
    const internalOffer = internal.rows[0].offers[0];
    assert.equal(internalOffer.currency, testCase.currency, `${testCase.label}: currency is preserved`);
    assert.equal(internalOffer.total_price, 1000, `${testCase.label}: internal cost must be 1000`);
    assert.equal(internalOffer.net_known, true, `${testCase.label}: net cost is known`);
    assert.equal(internal.customer_quotes.length, 1, `${testCase.label}: employee customer quote exists`);
    assert.equal(internal.customer_quotes[0].customer_total_price, 1070, `${testCase.label}: customer total is 1000 +7%`);
    assert.equal(internal.customer_quotes[0].currency, testCase.currency);
    const customerOffer = customer.rows[0].offers[0];
    assert.equal(customerOffer.total_price, 1070, `${testCase.label}: customer view total is 1070`);
    assert.equal(customerOffer.currency, testCase.currency);
    assert.equal(customerOffer.price_per_night, 535, `${testCase.label}: 2 nights, 1 room → 535 per room/night`);
  }

  // "USD 1000" inside netTotal conflicts with the outer object's CNY currency.
  // The outer currency must not mask the embedded one; no definite quote.
  for (const conflictCase of [
    { label: 'embedded USD vs outer CNY', netTotal: { amount: 'USD 1000', currency: 'CNY' } },
    { label: 'embedded EUR vs outer CNY', netTotal: { amount: '€1000', currency: 'CNY' } },
  ]) {
    const server = liteServer(litePayload({
      netTotal: conflictCase.netTotal,
      rates: [{ name: 'Deluxe Room' }],
    }));
    const input = { ...BASE_INPUT, rooms: 1 };
    const { internal, customer } = await compare(input, server);
    const internalOffer = internal.rows[0].offers[0];
    assert.equal(internalOffer.net_known, false, `${conflictCase.label}: currency conflict must force pending net cost`);
    assert.equal(internalOffer.total_price, undefined, `${conflictCase.label}: no definite total`);
    assert.equal(internal.customer_quotes.length, 0, `${conflictCase.label}: no employee customer quote`);
    assert.equal(customer.rows[0].offers.length, 0, `${conflictCase.label}: no customer offer`);
    assert.equal(customer.rows[0].status, 'unavailable');
    for (const forbidden of ['1070', '1,070', '1.07']) {
      assert.equal(JSON.stringify(customer).includes(forbidden), false, `${conflictCase.label}: customer result must not contain ${forbidden}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Every room must have a non-empty, explicit tax basis. An empty array for
//    one room can no longer make the whole two-room booking tax-included.
// ---------------------------------------------------------------------------
{
  const trueItem = taxItem(true);
  const falseItem = taxItem(false);
  const missingIncluded = { amount: 80, currency: 'CNY' };
  const variants = [
    { label: 'both rooms explicitly included', rates: [taxRate(1, [trueItem]), taxRate(2, [trueItem])], expected: true },
    { label: 'both rooms explicitly not included', rates: [taxRate(1, [falseItem]), taxRate(2, [falseItem])], expected: false },
    { label: 'second room empty array', rates: [taxRate(1, [trueItem]), taxRate(2, [])], expected: null },
    { label: 'first room empty array (order swapped)', rates: [taxRate(1, []), taxRate(2, [trueItem])], expected: null },
    { label: 'one room missing the tax list', rates: [taxRate(1, [trueItem]), rateWithoutTaxList(2)], expected: null },
    { label: 'one tax item omits included', rates: [taxRate(1, [trueItem]), taxRate(2, [missingIncluded])], expected: null },
    { label: 'both rooms empty arrays', rates: [taxRate(1, []), taxRate(2, [])], expected: null },
  ];
  for (const testCase of variants) {
    const server = liteServer(litePayload({
      netTotal: { amount: 2000, currency: 'CNY' },
      rates: testCase.rates,
    }));
    const input = { ...BASE_INPUT, rooms: 2 };
    const { internal, customer } = await compare(input, server);
    const internalOffer = internal.rows[0].offers[0];
    const customerOffer = customer.rows[0].offers[0];
    assert.equal(internalOffer.total_price, 2000, `${testCase.label}: price remains net cost 2000`);
    assert.equal(internalOffer.tax_included, testCase.expected, `${testCase.label}: internal tax basis`);
    assert.equal(customerOffer.tax_included, testCase.expected, `${testCase.label}: customer tax basis`);
    assert.equal(customerOffer.total_price, 2140, `${testCase.label}: customer total remains 2140`);
    assert.equal(internal.customer_quotes[0].customer_total_price, 2140);
  }

  // Unknown tax remains excluded from a strict lowest-price group.
  const offer = (channel, label, taxIncluded) => ({
    channel_id: channel, channel_label: label, status: 'ok', message: '', retrieved_at: '2027-01-01T00:00:00.000Z', latency_ms: 10,
    offers: [{
      price_kind: 'cash', currency: 'CNY', price_basis: 'public_price', price_per_night: 1000, price_per_room_per_night: 1000,
      price_all_rooms_per_night: 1000, total_price: 2000, tax_included: taxIncluded, room_name: 'Standard', bed_type: 'King',
      meal_plan: '双早', cancel_policy: '2027-01-16 18:00 前可免费取消', cancel_deadline: '2027-01-16T18:00', refundable: true,
      perks: [], inventory_status: 'known', inventory_remaining: 5, is_on_request: false, is_sandbox: false, hotel_name: 'Rosewood Guangzhou',
    }],
  });
  const groupOptions = { audience: 'internal', nights: 2, rooms: 1, checkIn: CHECK_IN, checkOut: CHECK_OUT, adults: 2, children: 0, childAges: [] };
  assert.equal(findComparableOfferGroups([offer('a', '渠道甲', true), offer('b', '渠道乙', true)], groupOptions).length, 1);
  assert.equal(findComparableOfferGroups([offer('a', '渠道甲', true), offer('b', '渠道乙', null)], groupOptions).length, 0, 'unknown tax basis cannot enter the strict lowest-price group');
  assert.equal(findComparableOfferGroups([offer('a', '渠道甲', true), offer('b', '渠道乙', false)], groupOptions).length, 0, 'included and not-included taxes are not comparable');
}

// ---------------------------------------------------------------------------
// 3. Multi-room condition fields: only keep a single room/meal/cancel value
//    when every room agrees; otherwise use a per-field conflict marker. The
//    first room's conditions must never be presented as the whole booking.
// ---------------------------------------------------------------------------
{
  const runConditions = async (rates) => {
    const server = liteServer(litePayload({
      netTotal: { amount: 2000, currency: 'CNY' },
      rates,
    }));
    const { internal, customer } = await compare({ ...BASE_INPUT, rooms: 2 }, server);
    return {
      internalOffer: internal.rows[0].offers[0],
      customerOffer: customer.rows[0].offers[0],
      quote: internal.customer_quotes[0],
      internal,
      customer,
    };
  };
  const assertCommonPrice = (result, label) => {
    assert.equal(result.internalOffer.total_price, 2000, `${label}: internal cost stays 2000`);
    assert.equal(result.customerOffer.total_price, 2140, `${label}: customer total stays 2140`);
    assert.equal(result.quote.customer_total_price, 2140, `${label}: employee customer quote stays 2140`);
  };

  // All rooms agree: keep the current display unchanged.
  {
    const consistent = await runConditions([plainRate(1), plainRate(2)]);
    assertCommonPrice(consistent, 'consistent rooms');
    for (const item of [consistent.internalOffer, consistent.customerOffer, consistent.quote]) {
      assert.equal(item.room_name, 'Standard');
      assert.equal(item.meal_plan, 'Breakfast for 2');
      assert.match(item.cancel_policy, /2027-01-16 18:00/);
    }
    assert.equal(consistent.internalOffer.refundable, true);
    assert.equal(consistent.customerOffer.refundable, true);
  }

  // Different room names: room condition is conflicting, meal/cancel stay common.
  {
    const rates = [plainRate(1, { name: 'Standard' }), plainRate(2, { name: 'Suite' })];
    for (const [label, inputRates] of [['original order', rates], ['reversed order', rates.slice().reverse()]]) {
      const result = await runConditions(inputRates);
      assertCommonPrice(result, `different room names (${label})`);
      for (const item of [result.internalOffer, result.customerOffer, result.quote]) {
        assert.equal(item.room_name, CONDITION_CONFLICT, `different room names (${label}): room_name must be pending`);
        assert.equal(item.meal_plan, 'Breakfast for 2', `different room names (${label}): common breakfast remains`);
        assert.match(item.cancel_policy, /2027-01-16 18:00/);
        assert.equal(item.room_name === 'Standard' || item.room_name === 'Suite', false);
      }
      assert.equal(result.internalOffer.refundable, true);
    }
  }

  // Same room name, different breakfast: meal condition is conflicting.
  {
    const rates = [plainRate(1, { boardName: 'Breakfast for 2' }), plainRate(2, { boardName: 'No breakfast' })];
    for (const [label, inputRates] of [['original order', rates], ['reversed order', rates.slice().reverse()]]) {
      const result = await runConditions(inputRates);
      assertCommonPrice(result, `different breakfast (${label})`);
      for (const item of [result.internalOffer, result.customerOffer, result.quote]) {
        assert.equal(item.room_name, 'Standard', `different breakfast (${label}): common room remains`);
        assert.equal(item.meal_plan, CONDITION_CONFLICT, `different breakfast (${label}): meal must be pending`);
        assert.match(item.cancel_policy, /2027-01-16 18:00/);
        assert.equal(item.meal_plan === 'Breakfast for 2' || item.meal_plan === 'No breakfast', false);
      }
      assert.equal(result.internalOffer.refundable, true);
    }
  }

  // Same room and breakfast, different cancellation deadlines: cancellation
  // condition is conflicting and refundable must be unknown, not the first room's true.
  {
    const rates = [
      plainRate(1, { cancellationPolicies: cancelA }),
      plainRate(2, { cancellationPolicies: cancelB }),
    ];
    for (const [label, inputRates] of [['original order', rates], ['reversed order', rates.slice().reverse()]]) {
      const result = await runConditions(inputRates);
      assertCommonPrice(result, `different cancellation (${label})`);
      for (const item of [result.internalOffer, result.customerOffer, result.quote]) {
        assert.equal(item.room_name, 'Standard', `different cancellation (${label}): common room remains`);
        assert.equal(item.meal_plan, 'Breakfast for 2', `different cancellation (${label}): common breakfast remains`);
        assert.equal(item.cancel_policy, CONDITION_CONFLICT, `different cancellation (${label}): cancellation must be pending`);
        assert.equal(item.cancel_policy.includes('2027-01-16') || item.cancel_policy.includes('2027-01-15'), false);
      }
      assert.equal(result.internalOffer.refundable, null, `different cancellation (${label}): refundable is unknown`);
      assert.equal(result.customerOffer.refundable, null);
    }
  }

  // The same conflict marker reaches the model tool result (AI input).
  {
    const server = liteServer(litePayload({
      netTotal: { amount: 2000, currency: 'CNY' },
      rates: [plainRate(1, { name: 'Standard', boardName: 'Breakfast for 2' }), plainRate(2, { name: 'Suite', boardName: 'No breakfast' })],
    }));
    const { customer } = await compare({ ...BASE_INPUT, rooms: 2 }, server);
    const modelReference = travelToolResultForModel({ travel_reference: customer }).travel_reference;
    const modelOffer = modelReference.rows[0].offers[0];
    assert.equal(modelOffer.room_name, CONDITION_CONFLICT);
    assert.equal(modelOffer.meal_plan, CONDITION_CONFLICT);
    assert.equal(modelReference.rows[0].offers[0].total_price, 2140);
    assert.equal(JSON.stringify(modelReference).includes('Breakfast for 2'), false, 'the first room breakfast must not be presented to the model as the whole stay');
    assert.equal(JSON.stringify(modelReference).includes('No breakfast'), false);
  }
}

console.log('Round 7 rework 04 LiteAPI boundary regression passed: strict localized amounts and currency conflicts, per-room tax evidence including empty arrays/order, and multi-room room/breakfast/cancellation conflict markers in internal, customer, quote and model results');
