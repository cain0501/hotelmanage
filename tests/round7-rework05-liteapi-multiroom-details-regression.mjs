import assert from 'node:assert/strict';
import { runTravelHotelComparison, findComparableOfferGroups } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { travelToolResultForModel } from '../supabase/functions/ai-accounting/travel-public.ts';
import { makeMcpServer } from './support/mcp-fake.mjs';

const env = values => name => values[name];
const LITEAPI_URL = 'https://mcp.connect.nuitee.com/api/mcp';
const CHECK_IN = '2027-01-17';
const CHECK_OUT = '2027-01-19';
const CONFLICT = '各房条件不同，待核实';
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

const taxItem = { amount: 80, currency: 'CNY', description: 'Tax and service fee', included: true };
const singleTierPolicy = {
  refundableTag: 'RFN',
  cancelPolicyInfos: [{ cancelTime: '2027-01-16 18:00', amount: 100, currency: 'CNY', type: 'amount' }],
};
// Full ladder with three tiers: the first two tiers are shared and the third
// tier differs only in the amount. The previous implementation compared only
// the first two display rows and missed this difference.
const ladder = (thirdAmount, thirdType = 'amount') => ({
  refundableTag: 'RFN',
  cancelPolicyInfos: [
    { cancelTime: '2027-01-10 18:00', amount: 0, currency: 'CNY', type: 'amount' },
    { cancelTime: '2027-01-12 18:00', amount: 200, currency: 'CNY', type: 'amount' },
    { cancelTime: '2027-01-15 18:00', amount: thirdAmount, currency: 'CNY', type: thirdType },
  ],
});
// Repro fixture: every rate defaults to Deluxe King Room / Breakfast for 2 /
// netPrice CNY 1,000 / one included tax item; each case overrides only what
// it is testing.
const rate = (occupancy, overrides = {}) => ({
  name: 'Deluxe King Room', boardName: 'Breakfast for 2', occupancyNumber: occupancy,
  netPrice: { amount: 1000, currency: 'CNY' },
  cancellationPolicies: singleTierPolicy,
  retailRate: { taxesAndFees: [taxItem] },
  ...overrides,
});
const noNetRate = (occupancy, overrides = {}) => ({
  name: 'Deluxe King Room', boardName: 'Breakfast for 2', occupancyNumber: occupancy,
  cancellationPolicies: singleTierPolicy,
  retailRate: { taxesAndFees: [taxItem] },
  ...overrides,
});

// ---------------------------------------------------------------------------
// 1. Room condition/tax coverage is independent from net-price coverage.
//    A trustworthy full-stay netTotal can stay, but without one rate per room
//    the missing room's tax, room type, meal and cancellation must not be
//    inferred from the known room.
// ---------------------------------------------------------------------------
{
  const run = async (rates) => {
    const server = liteServer(litePayload({ netTotal: { amount: 2000, currency: 'CNY' }, rates }));
    const result = await compare({ ...BASE_INPUT, rooms: 2 }, server);
    const modelReference = travelToolResultForModel({ travel_reference: result.customer }).travel_reference;
    return {
      ...result,
      internalOffer: result.internal.rows[0].offers[0],
      customerOffer: result.customer.rows[0].offers[0],
      quote: result.internal.customer_quotes[0],
      modelOffer: modelReference.rows[0].offers[0],
    };
  };

  const assertPriceStays = (result, label) => {
    assert.equal(result.internalOffer.total_price, 2000, `${label}: trusted full-stay net total stays 2000`);
    assert.equal(result.internalOffer.net_known, true, `${label}: net cost is still known`);
    assert.equal(result.customerOffer.total_price, 2140, `${label}: customer total stays 2140`);
    assert.equal(result.customerOffer.price_per_room_per_night, 535, `${label}: per room per night stays 535`);
    assert.equal(result.quote.customer_total_price, 2140, `${label}: employee quote stays 2140`);
    assert.equal(result.quote.average_price, 535, `${label}: employee quote average stays 535`);
    assert.equal(result.internal.comparable_groups.length, 0, `${label}: incomplete room details cannot form a strict comparable group`);
  };
  const assertPendings = (result, label) => {
    for (const item of [result.internalOffer, result.customerOffer]) {
      assert.equal(item.tax_included, null, `${label}: tax inclusion is unknown`);
      assert.equal(item.refundable, null, `${label}: refundable is unknown`);
      assert.equal(item.room_name, CONFLICT, `${label}: room name is pending`);
      assert.equal(item.meal_plan, CONFLICT, `${label}: meal plan is pending`);
      assert.equal(item.cancel_policy, CONFLICT, `${label}: cancellation is pending`);
    }
    assert.equal(result.quote.room_name, CONFLICT, `${label}: employee quote room name is pending`);
    assert.equal(result.quote.meal_plan, CONFLICT, `${label}: employee quote meal plan is pending`);
    assert.equal(result.quote.cancel_policy, CONFLICT, `${label}: employee quote cancellation is pending`);
    assert.equal(result.modelOffer.room_name, CONFLICT, `${label}: model room name is pending`);
    assert.equal(result.modelOffer.meal_plan, CONFLICT, `${label}: model meal plan is pending`);
    assert.equal(result.modelOffer.cancel_policy, CONFLICT, `${label}: model cancellation is pending`);
    assert.equal(result.modelOffer.tax_included, null, `${label}: model tax inclusion is unknown`);
    assert.equal(result.modelOffer.refundable, null, `${label}: model refundable is unknown`);
    assert.equal(result.modelOffer.total_price, 2140, `${label}: model total stays 2140`);
    // The first room's conditions must not be copied onto the whole booking
    // anywhere in the internal, customer, quote or model payloads.
    for (const [view, payload] of [
      ['internal offer', result.internalOffer], ['customer offer', result.customerOffer],
      ['employee quote', result.quote], ['model offer', result.modelOffer], ['internal result', result.internal],
      ['customer result', result.customer],
    ]) {
      const text = JSON.stringify(payload);
      for (const forbidden of ['Deluxe King Room', 'Breakfast for 2', '2027-01-16 18:00', '取消扣费 CNY100']) {
        assert.equal(text.includes(forbidden), false, `${label}: ${view} must not promise the first room's ${forbidden}`);
      }
      assert.equal(text.includes('refundableTag'), false, `${label}: ${view} must not keep the first room's refundable tag`);
    }
  };

  // Missing one room: only occupancyNumber=1 is returned.
  {
    const result = await run([rate(1)]);
    assertPriceStays(result, 'missing one room');
    assertPendings(result, 'missing one room');
  }

  // Duplicate occupancy numbers: both rates claim occupancyNumber=1.
  {
    const result = await run([rate(1), rate(1)]);
    assertPriceStays(result, 'duplicate occupancy');
    assertPendings(result, 'duplicate occupancy');
  }

  // Occupancy out of range: 1 and 3 for a two-room query.
  {
    const result = await run([rate(1), rate(3)]);
    assertPriceStays(result, 'occupancy out of range');
    assertPendings(result, 'occupancy out of range');
  }

  // Occupancy numbers 1 and 2 are complete but neither rate has a per-room
  // netPrice. Condition/tax coverage must NOT reuse the stricter net-price
  // coverage check; only the full-stay netTotal is needed for the price.
  {
    const result = await run([noNetRate(1), noNetRate(2)]);
    assertPriceStays(result, 'complete occupancy without per-room net');
    assert.equal(result.internalOffer.price_note.includes('供应商全程净总价'), true, 'full-stay net total is still the price source');
    for (const item of [result.internalOffer, result.customerOffer, result.quote]) {
      assert.equal(item.room_name, 'Deluxe King Room', 'complete room mapping keeps the common room name');
      assert.equal(item.meal_plan, 'Breakfast for 2', 'complete room mapping keeps the common meal plan');
      assert.match(item.cancel_policy, /2027-01-16 18:00/, 'complete room mapping keeps the common cancellation policy');
    }
    assert.equal(result.internalOffer.tax_included, true, 'complete room mapping with explicit tax evidence stays tax-included');
    assert.equal(result.internalOffer.refundable, true);
    assert.equal(result.customerOffer.tax_included, true);
    assert.equal(result.customerOffer.refundable, true);
    assert.equal(result.modelOffer.room_name, 'Deluxe King Room');
    assert.equal(result.modelOffer.tax_included, true);
  }

  // Swapping the two complete rates must not change any conclusion.
  {
    const original = await run([noNetRate(1), noNetRate(2)]);
    const reversed = await run([noNetRate(2), noNetRate(1)]);
    for (const result of [original, reversed]) {
      assert.equal(result.internalOffer.total_price, 2000);
      assert.equal(result.customerOffer.total_price, 2140);
      assert.equal(result.customerOffer.price_per_room_per_night, 535);
      assert.equal(result.internalOffer.tax_included, true);
      assert.equal(result.internalOffer.room_name, 'Deluxe King Room');
      assert.equal(result.internalOffer.meal_plan, 'Breakfast for 2');
      assert.match(result.internalOffer.cancel_policy, /2027-01-16 18:00/);
      assert.equal(result.internalOffer.refundable, true);
    }
    assert.deepEqual(
      { total: reversed.internalOffer.total_price, tax: reversed.internalOffer.tax_included, room: reversed.internalOffer.room_name, meal: reversed.internalOffer.meal_plan, cancel: reversed.internalOffer.cancel_policy, refundable: reversed.internalOffer.refundable },
      { total: original.internalOffer.total_price, tax: original.internalOffer.tax_included, room: original.internalOffer.room_name, meal: original.internalOffer.meal_plan, cancel: original.internalOffer.cancel_policy, refundable: original.internalOffer.refundable },
    );
    // Incomplete details (duplicate / out-of-range occupancy) also stay
    // pending and keep the same price when the rate list is reversed.
    for (const [label, originalRates] of [
      ['duplicate occupancy', [rate(1), rate(1)]],
      ['out-of-range occupancy', [rate(1), rate(3)]],
    ]) {
      const incompleteOriginal = await run(originalRates);
      const incompleteReversed = await run(originalRates.slice().reverse());
      for (const result of [incompleteOriginal, incompleteReversed]) {
        assert.equal(result.customerOffer.total_price, 2140, `${label}: customer total stays 2140 in both orders`);
        assert.equal(result.internalOffer.tax_included, null, `${label}: tax stays unknown in both orders`);
        assert.equal(result.internalOffer.refundable, null, `${label}: refundable stays unknown in both orders`);
        assert.equal(result.internalOffer.room_name, CONFLICT, `${label}: room name stays pending in both orders`);
      }
    }
  }

  // Complete and consistent two-room response: unchanged baseline.
  {
    const result = await run([rate(1), rate(2)]);
    assertPriceStays(result, 'complete and consistent rooms');
    for (const item of [result.internalOffer, result.customerOffer, result.quote]) {
      assert.equal(item.room_name, 'Deluxe King Room');
      assert.equal(item.meal_plan, 'Breakfast for 2');
      assert.match(item.cancel_policy, /2027-01-16 18:00/);
      assert.equal(item.cancel_policy.includes(CONFLICT), false);
    }
    assert.equal(result.internalOffer.tax_included, true);
    assert.equal(result.internalOffer.refundable, true);
    assert.equal(result.customerOffer.tax_included, true);
    assert.equal(result.customerOffer.refundable, true);
    assert.equal(result.modelOffer.tax_included, true);
    assert.equal(result.modelOffer.refundable, true);
  }
}

// ---------------------------------------------------------------------------
// 2. Cancellation policies compare the complete structured ladder (tag,
//    every tier's time, amount, currency and billing type) before building
//    the two-row display summary.
// ---------------------------------------------------------------------------
{
  const run = async (rates) => {
    const server = liteServer(litePayload({ netTotal: { amount: 2000, currency: 'CNY' }, rates }));
    const result = await compare({ ...BASE_INPUT, rooms: 2 }, server);
    const modelReference = travelToolResultForModel({ travel_reference: result.customer }).travel_reference;
    return {
      ...result,
      internalOffer: result.internal.rows[0].offers[0],
      customerOffer: result.customer.rows[0].offers[0],
      quote: result.internal.customer_quotes[0],
      modelOffer: modelReference.rows[0].offers[0],
    };
  };
  const r = (occupancy, policies) => rate(occupancy, { cancellationPolicies: policies });
  const assertConflict = (result, label) => {
    assert.equal(result.internalOffer.total_price, 2000, `${label}: internal cost stays 2000`);
    assert.equal(result.customerOffer.total_price, 2140, `${label}: customer total stays 2140`);
    assert.equal(result.quote.customer_total_price, 2140, `${label}: employee quote stays 2140`);
    for (const item of [result.internalOffer, result.customerOffer]) {
      assert.equal(item.room_name, 'Deluxe King Room', `${label}: common room remains`);
      assert.equal(item.meal_plan, 'Breakfast for 2', `${label}: common meal remains`);
      assert.equal(item.tax_included, true, `${label}: common tax basis remains`);
      assert.equal(item.cancel_policy, CONFLICT, `${label}: cancellation must be pending`);
      assert.equal(item.refundable, null, `${label}: refundable must be unknown`);
      assert.equal(item.cancel_policy.includes('2027-01-10'), false, `${label}: first room's first tier must not be shown`);
      assert.equal(item.cancel_policy.includes('2027-01-15'), false, `${label}: first room's third tier must not be shown`);
    }
    assert.equal(result.quote.room_name, 'Deluxe King Room');
    assert.equal(result.quote.meal_plan, 'Breakfast for 2');
    assert.equal(result.quote.cancel_policy, CONFLICT, `${label}: employee quote cancellation must be pending`);
    assert.equal(result.modelOffer.room_name, 'Deluxe King Room');
    assert.equal(result.modelOffer.meal_plan, 'Breakfast for 2');
    assert.equal(result.modelOffer.cancel_policy, CONFLICT, `${label}: model cancellation must be pending`);
    assert.equal(result.modelOffer.refundable, null, `${label}: model refundable must be unknown`);
    for (const [view, payload] of [
      ['internal offer', result.internalOffer], ['customer offer', result.customerOffer],
      ['employee quote', result.quote], ['model offer', result.modelOffer], ['internal result', result.internal],
      ['customer result', result.customer],
    ]) {
      const text = JSON.stringify(payload);
      for (const forbidden of ['2027-01-10 18:00', '2027-01-12 18:00', '2027-01-15 18:00', '取消扣费 CNY500', '取消扣费 CNY1000', '取消扣费 CNY200']) {
        assert.equal(text.includes(forbidden), false, `${label}: ${view} must not promise any first-room tier: ${forbidden}`);
      }
    }
    assert.equal(result.internal.comparable_groups.length, 0, `${label}: unknown refundable excludes the offer from strict comparable groups`);
  };

  // Third tier amount differs (500 vs 1000); first two tiers are identical.
  {
    const rates = [r(1, ladder(500)), r(2, ladder(1000))];
    for (const [label, inputRates] of [['third tier amount differs (original order)', rates], ['third tier amount differs (reversed order)', rates.slice().reverse()]]) {
      assertConflict(await run(inputRates), label);
    }
  }

  // Third tier only the billing type differs (amount vs percentage) with the
  // same time, amount and currency.
  {
    const rates = [r(1, ladder(500, 'amount')), r(2, ladder(500, 'percentage'))];
    for (const [label, inputRates] of [['third tier type differs (original order)', rates], ['third tier type differs (reversed order)', rates.slice().reverse()]]) {
      assertConflict(await run(inputRates), label);
    }
  }

  // Second tier differs: the old display-based comparison already caught
  // this; it must keep working.
  {
    const secondTier = amount => ({
      refundableTag: 'RFN',
      cancelPolicyInfos: [
        { cancelTime: '2027-01-10 18:00', amount: 0, currency: 'CNY', type: 'amount' },
        { cancelTime: '2027-01-12 18:00', amount, currency: 'CNY', type: 'amount' },
        { cancelTime: '2027-01-15 18:00', amount: 500, currency: 'CNY', type: 'amount' },
      ],
    });
    const rates = [r(1, secondTier(200)), r(2, secondTier(300))];
    assertConflict(await run(rates), 'second tier amount differs');
    assertConflict(await run(rates.slice().reverse()), 'second tier amount differs (reversed order)');
  }

  // Three identical tiers: no conflict, refundable stays true, and the
  // display explicitly says one more tier exists beyond the two shown rows.
  {
    const rates = [r(1, ladder(500)), r(2, ladder(500))];
    for (const [label, inputRates] of [['identical three tiers (original order)', rates], ['identical three tiers (reversed order)', rates.slice().reverse()]]) {
      const result = await run(inputRates);
      assert.equal(result.internalOffer.total_price, 2000);
      assert.equal(result.customerOffer.total_price, 2140);
      assert.equal(result.customerOffer.price_per_room_per_night, 535);
      for (const item of [result.internalOffer, result.customerOffer, result.quote, result.modelOffer]) {
        assert.equal(item.room_name, 'Deluxe King Room');
        assert.equal(item.meal_plan, 'Breakfast for 2');
        assert.equal(item.cancel_policy.includes('还有 1 档取消条款待查看'), true, `${label}: display must warn about the hidden third tier`);
        assert.equal(item.cancel_policy.includes('2027-01-10 18:00'), true, `${label}: first tier is shown`);
        assert.equal(item.cancel_policy.includes('2027-01-12 18:00'), true, `${label}: second tier is shown`);
        assert.equal(item.cancel_policy.includes('2027-01-15 18:00'), false, `${label}: the third tier is summarized, not shown in the two-row summary`);
        assert.equal(item.cancel_policy.includes(CONFLICT), false, `${label}: no conflict for identical ladders`);
      }
      assert.match(result.internalOffer.cancel_policy, /取消扣费 CNY0/);
      assert.match(result.internalOffer.cancel_policy, /取消扣费 CNY200/);
      assert.equal(result.quote.cancel_policy.includes('还有 1 档取消条款待查看'), true, `${label}: employee quote carries the pending-tier note`);
      assert.equal(result.modelOffer.cancel_policy.includes('还有 1 档取消条款待查看'), true, `${label}: model offer carries the pending-tier note`);
      assert.equal(result.internalOffer.refundable, true);
      assert.equal(result.customerOffer.refundable, true);
      assert.equal(result.modelOffer.refundable, true);
    }
  }
}

// ---------------------------------------------------------------------------
// Strict comparable groups must not include an offer whose tax basis or
// refundability is unknown, even when every other condition matches.
// ---------------------------------------------------------------------------
{
  const groupOffer = (channel, label, overrides = {}) => ({
    channel_id: channel, channel_label: label, status: 'ok', message: '', retrieved_at: '2027-01-01T00:00:00.000Z', latency_ms: 10,
    offers: [{
      price_kind: 'cash', currency: 'CNY', price_basis: 'public_price', price_per_night: 1000, price_per_room_per_night: 1000,
      price_all_rooms_per_night: 1000, total_price: 2000, tax_included: true, room_name: 'Standard', bed_type: 'King',
      meal_plan: '双早', cancel_policy: '2027-01-16 18:00 前可免费取消', cancel_deadline: '2027-01-16T18:00', refundable: true,
      perks: [], inventory_status: 'known', inventory_remaining: 5, is_on_request: false, is_sandbox: false, hotel_name: 'Rosewood Guangzhou',
      ...overrides,
    }],
  });
  const groupOptions = { audience: 'internal', nights: 2, rooms: 1, checkIn: CHECK_IN, checkOut: CHECK_OUT, adults: 2, children: 0, childAges: [] };
  assert.equal(findComparableOfferGroups([
    groupOffer('a', '渠道甲'), groupOffer('b', '渠道乙'),
  ], groupOptions).length, 1);
  assert.equal(findComparableOfferGroups([
    groupOffer('a', '渠道甲', { tax_included: null }), groupOffer('b', '渠道乙'),
  ], groupOptions).length, 0, 'unknown tax basis cannot enter a strict comparable group');
  assert.equal(findComparableOfferGroups([
    groupOffer('a', '渠道甲', { refundable: null }), groupOffer('b', '渠道乙'),
  ], groupOptions).length, 0, 'unknown refundability cannot enter a strict comparable group');
  assert.equal(findComparableOfferGroups([
    groupOffer('a', '渠道甲', { room_name: CONFLICT }), groupOffer('b', '渠道乙'),
  ], groupOptions).length, 0, 'a conflicting room condition cannot match a concrete room in a strict comparable group');
}

console.log('Round 7 rework 05 LiteAPI multi-room regression passed: room-detail coverage is independent from net-price coverage (missing/duplicate/out-of-range/complete-without-rate-net/order), and cancellation policies compare the full structured ladder before the two-row summary with a pending-tier note for longer identical policies');
