import assert from 'node:assert/strict';
import {
  buildCustomerHotelOffer,
  buildInternalHotelOffer,
  findComparableOfferGroups,
  findReferenceOfferGroups,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { estimateFlyBestDraft } from '../supabase/functions/ai-accounting/travel-pricing.ts';
import { travelOfferGroupKey } from '../supabase/functions/ai-accounting/travel-room-match.ts';

const DATE_IN = '2027-03-15';
const DATE_OUT = '2027-03-17';
const NIGHTS = 2;
const ROOMS = 1;

const flyBest = {
  priceKind: 'perks', currency: 'CNY', pricePerNight: 1500, totalPrice: 3000,
  priceBasis: 'perks_rate', taxIncluded: null, roomName: 'Deluxe King Room', bedType: '1 King Bed',
  mealPlan: 'Breakfast for 2', cancellationPolicy: 'Free cancellation before 2027-03-14 18:00', refundable: true,
  hotelName: 'Rosewood Guangzhou', perks: ['每日早餐', 'USD 100 酒店消费额度'], pretaxRoomTotal: 2500, pretaxCurrency: 'CNY',
};
const internal = buildInternalHotelOffer(flyBest, 'flybest', NIGHTS, ROOMS, '权益价渠道二');
const customer = buildCustomerHotelOffer(flyBest, 'flybest', NIGHTS, ROOMS);

// A07: 8% of the explicitly verified pretax total, never 8% of the
// tax-inclusive total. The customer keeps the 3000 room price and perks.
assert.equal(internal.total_price, 3000);
assert.equal(internal.price_per_night, 1500);
assert.equal(internal.commission_estimate_percent, 8);
assert.equal(internal.commission_pretax_total, 2500);
assert.equal(internal.commission_estimate, 200);
assert.equal(internal.commission_estimate_currency, 'CNY');
assert.match(internal.commission_estimate_note, /CNY 2500 × 8% 预估/);
assert.equal(internal.offer_id, customer.offer_id, 'the same source offer has one stable id across views');
assert.equal(customer.total_price, 3000);
assert.deepEqual(customer.perks, ['每日早餐', 'USD 100 酒店消费额度']);
assert.equal('commission_estimate_percent' in customer, false);
assert.equal('commission_estimate' in customer, false);
assert.equal('commission_pretax_total' in customer, false);
assert.equal('commission_estimate_note' in customer, false);
assert.equal(JSON.stringify(customer).includes('佣金'), false);
const vipCustomer = buildCustomerHotelOffer(flyBest, 'flybest', NIGHTS, ROOMS, '', { allowCommission: true });
assert.ok(vipCustomer);
assert.equal(vipCustomer.total_price, 3000);
assert.equal(vipCustomer.commission_estimate_percent, 8);
assert.equal(vipCustomer.commission_estimate, 200);
assert.equal(vipCustomer.commission_pretax_total, 2500);
assert.equal(vipCustomer.commission_estimate_currency, 'CNY');
assert.match(vipCustomer.commission_estimate_note, /CNY 2500 × 8% 预估/);
assert.equal('commission_amount' in vipCustomer, false, 'VIP sees the estimate, not an actual commission amount');
const rollingWithVipFlag = buildCustomerHotelOffer({
  ...flyBest, priceKind: 'cash', priceBasis: 'channel_reference',
}, 'rollinggo', NIGHTS, ROOMS, '', { allowCommission: true });
assert.ok(rollingWithVipFlag);
assert.equal('commission_estimate' in rollingWithVipFlag, false, 'VIP commission allowance is FlyBest-only');

// Only the tax-inclusive 3000 total is present: 8% (240) must not appear.
{
  const { pretaxRoomTotal, pretaxCurrency, ...taxOnly } = flyBest;
  const offer = buildInternalHotelOffer(taxOnly, 'flybest', NIGHTS, ROOMS, '权益价渠道二');
  assert.equal(offer.commission_estimate_percent, 8);
  assert.equal('commission_pretax_total' in offer, false);
  assert.equal('commission_estimate' in offer, false, 'tax-inclusive total must not be used as the commission base');
  assert.equal(offer.commission_estimate_note, '按税前房费 × 8% 预估，待核税前房费');
}

// Foreign currency stays in its original currency and is not converted to CNY.
{
  const offer = buildInternalHotelOffer({
    ...flyBest, currency: 'USD', pretaxRoomTotal: 2500, pretaxCurrency: 'USD',
  }, 'flybest', NIGHTS, ROOMS, '权益价渠道二');
  assert.equal(offer.commission_pretax_total, 2500);
  assert.equal(offer.commission_estimate, 200);
  assert.equal(offer.commission_estimate_currency, 'USD');
  assert.match(offer.commission_estimate_note, /USD 2500 × 8% 预估/);
  assert.equal(offer.commission_estimate_note.includes('CNY'), false);
}

// A provider-explicit commission must be preserved and not estimated again.
{
  const offer = buildInternalHotelOffer({
    ...flyBest, commissionKnown: true, commissionAmount: 300, commissionCurrency: 'CNY',
    commissionRatePercent: 10, commissionBasis: 'room_total',
  }, 'flybest', NIGHTS, ROOMS, '权益价渠道二');
  assert.equal(offer.commission_known, true);
  assert.equal(offer.commission_amount, 300);
  assert.equal(offer.commission_rate_percent, 10);
  assert.equal('commission_estimate_percent' in offer, false);
  assert.equal('commission_estimate' in offer, false);
}

// A rate-only supplier field is not a verified amount. The default 8% estimate
// still applies when a matching-currency pre-tax base is present, and the
// supplier's rate remains a separate informational field.
{
  const rateOnly = buildInternalHotelOffer({
    ...flyBest, commissionKnown: false, commissionRatePercent: 10,
  }, 'flybest', NIGHTS, ROOMS, '权益价渠道二');
  assert.equal(rateOnly.commission_rate_percent, 10);
  assert.equal(rateOnly.commission_estimate_percent, 8);
  assert.equal(rateOnly.commission_estimate, 200, 'a percentage without an amount must not suppress the default estimate');

  const mismatch = buildInternalHotelOffer({
    ...flyBest, currency: 'CNY', pretaxRoomTotal: 2500, pretaxCurrency: 'USD',
  }, 'flybest', NIGHTS, ROOMS, '权益价渠道二');
  assert.equal(mismatch.commission_estimate_percent, 8);
  assert.equal('commission_estimate' in mismatch, false, 'a USD pre-tax base must not be paired with a CNY quote');
  assert.equal('commission_pretax_total' in mismatch, false);
  assert.match(mismatch.commission_estimate_note, /币种/);
}

// Different benefit sets are different packages and must not be collapsed by
// grouping; the same benefit set in a different order is the same package.
{
  const base = {
    roomName: 'Deluxe King Room', bedType: '1 King Bed', mealPlan: 'Breakfast for 2',
    cancellationPolicy: 'Free cancellation', refundable: true,
  };
  assert.notEqual(
    travelOfferGroupKey({ ...base, perks: ['USD 100 酒店消费额度'] }),
    travelOfferGroupKey({ ...base, perks: [] }),
  );
  assert.equal(
    travelOfferGroupKey({ ...base, perks: ['延迟退房', '每日早餐'] }),
    travelOfferGroupKey({ ...base, perks: ['每日早餐', '延迟退房'] }),
  );
}

// A07 draft creation: explicit new-order text, explicit base and currency.
{
  const draft = { intent: 'order', order: { type: 'hotel', settlement_mode: 'guest_pay_commission' } };
  const text = '返佣平台：FlyBest\n全程税前房费：2500元\n含税总价：3000元';
  const estimated = estimateFlyBestDraft(draft, text, true);
  assert.equal(estimated.order.commission_expected, 200);
  assert.equal(estimated.order.commission_received, undefined);
  assert.equal(estimated.order.commission_platform, 'FlyBest', 'the user explicitly named the settlement platform');
  assert.equal(estimateFlyBestDraft(draft, text, false), draft, 'customer/non-internal drafts never estimate commission');
  assert.equal(estimateFlyBestDraft(draft, text.replace('2500元', 'USD 2500'), true), draft, 'foreign-currency base is not converted');
  assert.equal(estimateFlyBestDraft(draft, '全程税前房费：2500元\n含税总价：3000元', true), draft, 'no explicit commission platform must not be inferred from a quote source');

  const manualZero = { ...draft, order: { ...draft.order, commission_expected: 0 } };
  assert.equal(estimateFlyBestDraft(manualZero, text, true), manualZero, 'an explicit manual zero is preserved');
  const manualAmount = { ...draft, order: { ...draft.order, commission_platform: '其他平台', commission_expected: 150 } };
  assert.equal(estimateFlyBestDraft(manualAmount, text, true), manualAmount, 'manual platform and amount are preserved');
}

const pointsOffer = {
  priceKind: 'points', currency: 'CNY', pointsPerNight: 26750, pointsTotal: 53500,
  cashCopay: 0, cashFees: 0, awardType: 'standard', centsPerPoint: 0.0332,
  lowestCash: 1776.2, lowestCashCurrency: 'CNY', awardProgram: 'marriott',
  roomName: 'Deluxe King Room', bedType: '1 King Bed', mealPlan: 'Breakfast for 2',
  cancellationPolicy: '取消与入住条款以酒店集团为准', refundable: null, hotelName: 'The Golden Hotel',
};

// A08: same-condition cash 1,776.20 − copay 0 − fees 0 over 53,500 points =
// ~CNY 332 per 10,000 points, below the Marriott 410 reference benchmark.
{
  const offer = buildInternalHotelOffer(pointsOffer, 'directrate', NIGHTS, ROOMS, '积分渠道');
  assert.equal(offer.price_kind, 'points');
  assert.equal(offer.points_total, 53500);
  assert.equal(offer.points_value_per_10k, 332);
  assert.equal(offer.points_value_currency, 'CNY');
  assert.equal(offer.points_cash_total, 1776.2);
  assert.equal(offer.points_cash_currency, 'CNY');
  assert.equal(offer.points_copay, 0);
  assert.equal(offer.points_fees, 0);
  assert.equal(offer.points_program, 'marriott');
  assert.equal(offer.points_benchmark_per_10k, 410);
  assert.equal(offer.points_benchmark_currency, 'CNY');
  assert.equal(offer.points_advantage, false);
  assert.equal(offer.points_value_basis, 'same_condition_cash_minus_copay_and_fees');
  assert.equal(buildCustomerHotelOffer(pointsOffer, 'directrate', NIGHTS, ROOMS), null, 'Directrate is never a customer offer');
}

// A08: missing cash comparison, copay or fees must not become zero.
{
  for (const missing of [{ lowestCash: undefined }, { cashCopay: undefined }, { cashFees: undefined }]) {
    const offer = buildInternalHotelOffer({ ...pointsOffer, ...missing }, 'directrate', NIGHTS, ROOMS, '积分渠道');
    assert.equal('points_value_per_10k' in offer, false, `missing ${Object.keys(missing)[0]} must not produce a valuation`);
    assert.equal('points_benchmark_per_10k' in offer, false);
    assert.equal('points_advantage' in offer, false);
  }
}

// A08: a higher-value IHG example crosses the 330 benchmark; foreign-currency
// cash comparison stays in its currency and is not compared to CNY benchmarks.
{
  const ihg = buildInternalHotelOffer({
    ...pointsOffer, pointsPerNight: 25000, pointsTotal: 50000, lowestCash: 2000, cashCopay: 100, cashFees: 50, awardProgram: 'ihg',
  }, 'directrate', NIGHTS, ROOMS, '积分渠道');
  assert.equal(ihg.points_value_per_10k, 370);
  assert.equal(ihg.points_benchmark_per_10k, 330);
  assert.equal(ihg.points_advantage, true);

  const hilton = buildInternalHotelOffer({
    ...pointsOffer, pointsPerNight: 25000, pointsTotal: 50000, lowestCash: 1000, cashCopay: 0, cashFees: 0, awardProgram: 'hilton',
  }, 'directrate', NIGHTS, ROOMS, '积分渠道');
  assert.equal(hilton.points_value_per_10k, 200);
  assert.equal(hilton.points_benchmark_per_10k, 250);
  assert.equal(hilton.points_advantage, false);

  const usd = buildInternalHotelOffer({
    ...pointsOffer, lowestCash: 1776.2, lowestCashCurrency: 'USD', cashCopay: 0, cashFees: 0,
  }, 'directrate', NIGHTS, ROOMS, '积分渠道');
  assert.equal(usd.points_value_per_10k, 332);
  assert.equal(usd.points_value_currency, 'USD');
  assert.equal('points_benchmark_per_10k' in usd, false);
  assert.equal('points_advantage' in usd, false);
}

// Reference groups are separate from strict lowest-price groups and flag
// unknown tax/inventory instead of treating them as zero.
{
  const rawA = {
    priceKind: 'cash', currency: 'CNY', pricePerNight: 2150, totalPrice: 4300, priceBasis: 'public_price',
    taxIncluded: null, roomName: 'Deluxe King Room', bedType: '1 King Bed', mealPlan: 'Breakfast for 2',
    cancellationPolicy: 'Free cancellation until 2027-03-13 18:00', refundable: true,
    inventoryStatus: 'unknown', isOnRequest: null, hotelName: 'Rosewood Guangzhou',
  };
  const rawB = {
    ...rawA, pricePerNight: 2125, totalPrice: 4250,
  };
  const internalA = buildInternalHotelOffer(rawA, 'trivago', NIGHTS, ROOMS, '公开住宿价渠道一');
  const internalB = buildInternalHotelOffer(rawB, 'trivago', NIGHTS, ROOMS, '对比公开价');
  const makeRow = (id, label, offer) => ({
    row_id: `row_${id}`, channel_id: id, channel_label: label, status: 'ok', message: '',
    retrieved_at: '2027-01-01T00:00:00.000Z', offers: [offer],
  });
  const rows = [makeRow('trivago', '公开住宿价渠道一', internalA), makeRow('second-public', '对比公开价', internalB)];
  const options = { audience: 'internal', nights: NIGHTS, rooms: ROOMS, hotelName: 'Rosewood Guangzhou', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, children: 0, childAges: [] };
  const strict = findComparableOfferGroups(rows, options);
  const reference = findReferenceOfferGroups(rows, options);
  assert.equal(strict.length, 0, 'unknown tax/inventory cannot enter a strict lowest-price group');
  assert.equal(reference.length, 1, 'the same offers can still form an explicitly labelled reference group');
  assert.equal(reference[0].is_reference, true);
  assert.equal(reference[0].not_strict_lowest, true);
  assert.equal(reference[0].lowest_price_per_night, 2125);
  assert.equal(reference[0].lowest_total_price, 4250);
  assert.ok(reference[0].offers.every(offer => offer.flags.includes('tax_included_unknown')));
  assert.ok(reference[0].offers.every(offer => offer.flags.includes('inventory_unknown')));
  assert.ok(reference[0].offers.every(offer => offer.flags.includes('on_request_unknown')));
  assert.equal(reference[0].offers.every(offer => typeof offer.offer_id === 'string'), true);

  const customerRows = [
    makeRow('public-a', '海外公开价', buildCustomerHotelOffer(rawA, 'trivago', NIGHTS, ROOMS)),
    makeRow('public-b', '对比公开价', buildCustomerHotelOffer(rawB, 'trivago', NIGHTS, ROOMS)),
  ];
  const customerReference = findReferenceOfferGroups(customerRows, { ...options, audience: 'customer' });
  assert.equal(customerReference.length, 1);
  assert.equal(customerReference[0].offers.every(offer => !('channel_id' in offer)), true, 'customer reference groups hide internal ids');
  assert.equal(customerReference[0].offers.every(offer => !('price_basis' in offer)), true, 'customer reference groups hide the internal price basis');
}

// Customer-view strict groups must work too: customer rows deliberately carry
// no real channel_id, so grouping uses the safe channel label internally and
// never emits channel_id/price_basis to the customer payload.
{
  const knownRaw = {
    priceKind: 'cash', currency: 'CNY', priceBasis: 'public_price',
    taxIncluded: true, inventoryStatus: 'known', inventoryRemaining: 2, isOnRequest: false,
    roomName: 'Deluxe King Room', bedType: '1 King Bed', mealPlan: 'Breakfast for 2',
    cancellationPolicy: 'Free cancellation until 2027-03-13 18:00', refundable: true,
    hotelName: 'Rosewood Guangzhou',
  };
  const rawA = { ...knownRaw, pricePerNight: 2150, totalPrice: 4300 };
  const rawB = { ...knownRaw, pricePerNight: 2125, totalPrice: 4250 };
  const customerRow = (rowId, label, raw, channelId) => ({
    row_id: rowId, channel_label: label, status: 'ok', message: '',
    retrieved_at: '2027-01-01T00:00:00.000Z',
    offers: [buildCustomerHotelOffer(raw, channelId, NIGHTS, ROOMS)],
  });
  const customerRows = [
    customerRow('row_public_a', '海外公开价', rawA, 'trivago'),
    customerRow('row_public_b', '对比公开价', rawB, 'trivago'),
  ];
  assert.equal(customerRows.every(row => !('channel_id' in row)), true);
  const customerStrict = findComparableOfferGroups(customerRows, {
    audience: 'customer', nights: NIGHTS, rooms: ROOMS, hotelName: 'Rosewood Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, children: 0, childAges: [],
  });
  assert.equal(customerStrict.length, 1, 'customer rows with complete known conditions can form a strict lowest-price group');
  assert.equal(customerStrict[0].lowest_total_price, 4250);
  assert.equal(customerStrict[0].offers.every(offer => !('channel_id' in offer)), true);
  assert.equal(customerStrict[0].offers.every(offer => typeof offer.offer_id === 'string'), true);

  // Breakfast for 4 uses the same shared bucket as display and reference
  // grouping, not an old 0/1/2-only parser.
  const internalRow = (id, label, raw) => ({
    row_id: `row_${id}`, channel_id: id, channel_label: label, status: 'ok', message: '',
    retrieved_at: '2027-01-01T00:00:00.000Z', offers: [buildInternalHotelOffer(raw, 'trivago', NIGHTS, ROOMS, label)],
  });
  const fourA = { ...rawA, mealPlan: 'Breakfast for 4' };
  const fourB = { ...rawB, mealPlan: 'Breakfast for 4' };
  const fourStrict = findComparableOfferGroups([
    internalRow('trivago', '公开住宿价渠道一', fourA),
    internalRow('second-public', '对比公开价', fourB),
  ], {
    audience: 'internal', nights: NIGHTS, rooms: ROOMS, hotelName: 'Rosewood Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, children: 0, childAges: [],
  });
  assert.equal(fourStrict.length, 1, 'Breakfast for 4 is a known breakfast bucket, not unknown');
  assert.equal(fourStrict[0].offers.length, 2);

  // A known on-request plan stays out of strict lowest-price but is allowed in
  // reference comparison with an explicit flag.
  const onRequestA = { ...rawA, taxIncluded: null, inventoryStatus: 'unknown', inventoryRemaining: null, isOnRequest: true };
  const onRequestBody = { ...rawB, taxIncluded: null, inventoryStatus: 'unknown', inventoryRemaining: null, isOnRequest: true };
  const onRequestRef = findReferenceOfferGroups([
    internalRow('trivago', '公开住宿价渠道一', onRequestA),
    internalRow('second-public', '对比公开价', onRequestBody),
  ], {
    audience: 'internal', nights: NIGHTS, rooms: ROOMS, hotelName: 'Rosewood Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, children: 0, childAges: [],
  });
  assert.equal(onRequestRef[0].offers.every(offer => offer.flags.includes('on_request')), true);

  // Known inventory below the requested room count is not bookable for this
  // request and must not be offered as a reference comparison.
  const insufficientA = { ...rawA, inventoryRemaining: 0 };
  const insufficientB = { ...rawB, inventoryRemaining: 0 };
  const insufficient = findReferenceOfferGroups([
    internalRow('trivago', '公开住宿价渠道一', insufficientA),
    internalRow('second-public', '对比公开价', insufficientB),
  ], {
    audience: 'internal', nights: NIGHTS, rooms: ROOMS, hotelName: 'Rosewood Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, children: 0, childAges: [],
  });
  assert.equal(insufficient.length, 0);
}

console.log('Round 8 FlyBest/points regression passed: 8% verified-pretax estimate with currency binding and rate-only handling, package benefit grouping, no tax-inclusive fallback, manual/draft platform rules, points per-10k valuation and benchmarks, missing-data behavior, customer strict groups and reference-vs-strict grouping');
