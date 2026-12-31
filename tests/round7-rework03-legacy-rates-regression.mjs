import assert from 'node:assert/strict';
import {
  applyCustomerTravelHotel,
  applyCustomerTravelRate,
  shapeTravelRateResult,
} from '../supabase/functions/ai-accounting/travel-customer-pricing.ts';
import { travelToolResultForModel } from '../supabase/functions/ai-accounting/travel-public.ts';

const unsafeHotel = {
  provider: 'rollinggo',
  providerHotelId: '900001',
  name: '示例酒店',
  bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=900001',
  referencePrice: { hasPrice: true, amount: 1000, currency: 'CNY' },
};
const unsafeRate = {
  providerRateId: 'RP-UNSAFE',
  hotel: unsafeHotel,
  roomName: 'Deluxe Room - Commission 10%',
  ratePlanName: 'RollingGo B2B',
  bedTypeDescription: 'King - Net Rate',
  mealPlan: 'Breakfast - Commission 10%',
  cancellationPolicy: 'Free cancellation; FlyBest rate',
  currency: 'CNY',
  amount: 1000,
  isFinalPrice: false,
  isOnRequest: false,
};

const customerRate = applyCustomerTravelRate(unsafeRate);
assert.equal(customerRate.amount, 1070, 'legacy RollingGo customer price is 1000 +7% once');
assert.equal(customerRate.hotel.bookingUrl, undefined, 'customer rate hides the booking URL');
assert.equal(unsafeRate.amount, 1000, 'internal/source rate is not mutated');
assert.equal(unsafeRate.roomName, 'Deluxe Room - Commission 10%', 'internal source text is not mutated');

const customerShaped = shapeTravelRateResult(customerRate, true);
assert.equal(customerShaped.average_price, 1070, 'shape must not apply a second markup');
assert.equal(customerShaped.room_name, '房型信息待核实', 'legacy room names are cleaned server-side for customers');
assert.equal(customerShaped.rate_plan_name, '套餐信息待核实', 'legacy rate-plan names are cleaned server-side for customers');
assert.equal(customerShaped.bed_type, '床型待核实');
assert.equal(customerShaped.meal_plan, '餐食以确认单为准');
assert.equal(customerShaped.cancel_policy, '取消条款以确认单为准');
assert.equal(customerShaped.price_nature, 'customer_reference');
assert.equal(customerShaped.cost_basis_available, false);
const customerShapedText = JSON.stringify(customerShaped);
for (const forbidden of ['Commission', 'RollingGo', 'B2B', 'Net Rate', 'FlyBest', '佣金', '10%']) {
  assert.equal(customerShapedText.includes(forbidden), false, `customer-shaped legacy rate must not contain ${forbidden}`);
}

const internalShaped = shapeTravelRateResult(unsafeRate, false);
assert.equal(internalShaped.average_price, 1000, 'internal view keeps the supplier reference amount');
assert.equal(internalShaped.room_name, 'Deluxe Room - Commission 10%', 'internal view keeps the original room name');
assert.equal(internalShaped.rate_plan_name, 'RollingGo B2B', 'internal view keeps the original rate plan');
assert.equal(internalShaped.bed_type, 'King - Net Rate');
assert.equal(internalShaped.meal_plan, 'Breakfast - Commission 10%');
assert.equal(internalShaped.cancel_policy, 'Free cancellation; FlyBest rate');
assert.equal(internalShaped.price_nature, 'channel_cost_reference');
assert.equal(internalShaped.cost_basis_available, true);

// A normal percentage-based cancellation policy is operational text, not a
// commission disclosure, and remains visible to customers.
const percentCancel = shapeTravelRateResult({ ...customerRate, cancellationPolicy: '2027-03-14 前取消扣费 100%' }, true);
assert.equal(percentCancel.cancel_policy, '2027-03-14 前取消扣费 100%');
assert.equal(customerShaped.average_price, 1070, 'customer price is stable on the serialized result');

// The model projection must preserve the sanitized rates and still strip
// booking URLs. This is the path the real handler uses for get_travel_hotel_rates.
const modelResult = travelToolResultForModel({
  travel_reference: {
    kind: 'hotel_rate_plans',
    customer_pricing: true,
    booking_disabled: true,
    customer_sanitized: true,
    booking_url: unsafeHotel.bookingUrl,
    hotel_name: '示例酒店',
    rates: [customerShaped],
  },
});
const modelReference = modelResult.travel_reference;
assert.equal(modelReference.booking_url, undefined, 'model input must not carry a booking URL');
assert.equal(modelReference.rates[0].room_name, '房型信息待核实');
assert.equal(modelReference.rates[0].average_price, 1070);
const modelText = JSON.stringify(modelResult);
for (const forbidden of ['Commission', 'RollingGo', 'B2B', 'Net Rate', 'FlyBest', '佣金', '10%', 'https://rollinggo.cn']) {
  assert.equal(modelText.includes(forbidden), false, `model input must not contain ${forbidden}`);
}

// Customer hotel search references still drop booking/mini-program links and
// apply the 7% reference markup once; that boundary is unchanged.
const customerHotel = applyCustomerTravelHotel(unsafeHotel);
assert.equal(customerHotel.referencePrice.amount, 1070);
assert.equal(customerHotel.bookingUrl, undefined);

console.log('Round 7 rework 03 legacy RollingGo rate regression passed: server-side room/plan/bed/meal/cancel cleanup, +7% once, internal text preserved, model projection sanitized');
