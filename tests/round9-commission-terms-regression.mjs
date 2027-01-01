import assert from 'node:assert/strict';
import { estimateFlyBestDraft, flyBestAmountsMatchFull, flyBestFullPrepaymentText } from '../supabase/functions/ai-accounting/travel-pricing.ts';
import { flyBestOffersFromText } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';

const draft = {
  intent: 'order',
  order: { type: 'hotel', settlement_mode: 'guest_pay_commission' },
  notes: [],
};
const text = extra => `返佣平台：FlyBest
全程税前房费：2500元
含税总价：3000元
${extra}`;
const estimate = extra => estimateFlyBestDraft(draft, text(extra), true);

assert.equal(flyBestFullPrepaymentText('担保，无需预付全款'), false);
assert.equal(flyBestFullPrepaymentText('预订时付款 10%，到店付余款'), false);
assert.equal(flyBestFullPrepaymentText('预订时付款'), false, 'bare booking-time payment is not proof of full prepayment');
assert.equal(flyBestFullPrepaymentText('明确预订时付清全款'), true);
assert.equal(flyBestFullPrepaymentText('全款，预订时付清'), true);
assert.equal(flyBestFullPrepaymentText('charge_at_booking=3000; total_price=3000'), true);
assert.equal(flyBestFullPrepaymentText('charge_at_booking=300; total_price=3000'), false);
assert.equal(flyBestFullPrepaymentText('charge_at_booking=990; total_price=1000'), false, 'no 99% threshold');
assert.equal(flyBestFullPrepaymentText('charge_at_booking=USD 1000; total_price=CNY 1000'), false, 'same numeric amount in different currencies is not full prepayment');
assert.equal(flyBestFullPrepaymentText('charge_at_booking=0; total_price=3000'), false);
assert.equal(flyBestFullPrepaymentText('Full prepayment required at time of booking'), true);
assert.equal(flyBestFullPrepaymentText('Credit card guarantee only; pay at hotel'), false);
assert.equal(flyBestFullPrepaymentText('No full prepayment required; 10% deposit due at booking'), false);
assert.equal(flyBestFullPrepaymentText('A 10% deposit is payable now; balance at the hotel'), false);
assert.equal(flyBestAmountsMatchFull(1000, 1000, 'CNY', 'CNY'), true);
assert.equal(flyBestAmountsMatchFull(990, 1000, 'CNY', 'CNY'), false);
assert.equal(flyBestAmountsMatchFull(1000, 1000, 'USD', 'CNY'), false);
assert.equal(flyBestAmountsMatchFull(1000, 1000, 'JPY', 'JPY'), true);

const mixedRates = [
  '3 rates for hotel 324222',
  '  quote currency = CNY',
  '',
  '[0] PARTIAL ADVANCE',
  '     bookable_now=true · charge_at_booking=CNY 990.00 · cancel_now=unknown',
  '     CNY 1,000.00 tax-in (ApproxTotalPrice, fee-inclusive) · 1,000.00/nt · public rate',
  '     tax breakdown: VAT/GST tax CNY 100.00',
  '     room A1K · King Bedroom · bed 1x King Bed',
  '     rate_key=partial',
  '[1] FULL ADVANCE',
  '     bookable_now=true · charge_at_booking=CNY 1,000.00 · cancel_now=unknown',
  '     CNY 1,000.00 tax-in (ApproxTotalPrice, fee-inclusive) · 1,000.00/nt · public rate',
  '     tax breakdown: VAT/GST tax CNY 100.00',
  '     room A1K · King Bedroom · bed 1x King Bed',
  '     rate_key=full',
  '[2] CROSS CURRENCY',
  '     bookable_now=true · charge_at_booking=USD 1,000.00 · cancel_now=unknown',
  '     CNY 1,000.00 tax-in (ApproxTotalPrice, fee-inclusive) · 1,000.00/nt · public rate',
  '     tax breakdown: VAT/GST tax CNY 100.00',
  '     room A1K · King Bedroom · bed 1x King Bed',
  '     rate_key=cross',
].join('\n');
const parsedMixed = flyBestOffersFromText(mixedRates, 1, 'CNY', 'Rosewood Guangzhou');
const mixedByPlan = new Map(parsedMixed.offers.map(offer => [offer.ratePlanName, offer]));
assert.equal(mixedByPlan.get('PARTIAL ADVANCE')?.flyBestEstimateRate, 8);
assert.equal(mixedByPlan.get('FULL ADVANCE')?.flyBestEstimateRate, 9);
assert.equal(mixedByPlan.get('CROSS CURRENCY')?.flyBestEstimateRate, 8);

const guarantee = estimate('担保，无需预付全款');
assert.equal(guarantee.order.commission_expected, 200, '2500 × 8% = 200 for a guarantee/no-full-prepayment rate');
assert.match(guarantee.notes.join(' '), /× 8%/);

const partial = estimate('预订时付款 10%，到店付余款');
assert.equal(partial.order.commission_expected, 200, '2500 × 8% = 200 for a 10% booking-time payment');
assert.match(partial.notes.join(' '), /× 8%/);

const full = estimate('明确预订时付清全款');
assert.equal(full.order.commission_expected, 225, '2500 × 9% = 225 only for proven full prepayment');
assert.match(full.notes.join(' '), /× 9%/);

console.log('Round 9 FlyBest commission terms regression passed: guarantee/partial payments stay at 8% (200), explicit full prepayment uses 9% (225), and bare keywords cannot trigger the higher estimate');
