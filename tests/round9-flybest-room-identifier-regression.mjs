import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { flyBestOffersFromText } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import '../public/round8-quote-model.js';

// Trimmed from the real FlyBest response for The Dali EDITION on 2027-01-10 to
// 2027-01-12 (2 adults, 1 room, CNY). Sabre returned an em dash as the room
// identifier but still supplied the real room type and breakfast wording.
const ratesText = [
  '4 rates for hotel 620902',
  '  quote currency = CNY（the hotel\'s own currency; every amount below is in it）',
  '',
  '[0] REGULAR RATE',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     CNY 6,996.00 tax-in (ApproxTotalPrice, fee-inclusive) · 3,498.00/nt · public rate · cancellation terms unverified — free cancellation is not established',
  '     room — · Guest Room · bed 1x Double or Full Bed · meal Breakfast · meals Breakfast',
  '     desc FLEXIBLE RATE WITH BREAKFAST, INCLUDES BREAKFAST DAILY, DEPOSIT REQUIRED, STANDARD 2 DOUBLE, GUEST ROOM, 2 DOUBLE',
  '     cancel 1 day before arrival',
  '[1] REGULAR RATE',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     CNY 6,996.00 tax-in (ApproxTotalPrice, fee-inclusive) · 3,498.00/nt · public rate · cancellation terms unverified — free cancellation is not established',
  '     room — · Standard Guest Room · bed 1x King Bed · meal Breakfast · meals Breakfast',
  '     desc FLEXIBLE RATE WITH BREAKFAST, INCLUDES BREAKFAST DAILY, DEPOSIT REQUIRED, STANDARD KING, GUEST ROOM, 1 KING',
  '     cancel 1 day before arrival',
  '[2] AN EXPERIENCE PACKAGE',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     CNY 7,462.40 tax-in (ApproxTotalPrice, fee-inclusive) · 3,731.20/nt · public rate · cancellation terms unverified — free cancellation is not established',
  '     room — · Standard Guest Room · bed 1x King Bed · meal Breakfast · meals Breakfast',
  '     desc SAVOUR THE SEASON, INCLUDES BREAKFAST FOR UP TO 2 GUESTS DAILY, COCKTAILS, STANDARD KING, GUEST ROOM, 1 KING',
  '     cancel 3 days before arrival',
  '[3] AN EXPERIENCE PACKAGE',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     CNY 7,462.40 tax-in (ApproxTotalPrice, fee-inclusive) · 3,731.20/nt · public rate · cancellation terms unverified — free cancellation is not established',
  '     room — · Guest Room · bed 1x Double or Full Bed · meal Breakfast · meals Breakfast',
  '     desc SAVOUR THE SEASON, INCLUDES BREAKFAST FOR UP TO 2 GUESTS DAILY, COCKTAILS, STANDARD 2 DOUBLE, GUEST ROOM, 2 DOUBLE',
  '     cancel 3 days before arrival',
].join('\n');

const parsed = flyBestOffersFromText(ratesText, 2, 'CNY', 'The Dali EDITION');
assert.equal(parsed.rateBlocks, 4);
assert.equal(parsed.offers.length, 4);
assert.equal(parsed.advisorRates, 0);
assert.equal(parsed.publicRates, 4);

const regular = parsed.offers.filter(offer => offer.ratePlanName === 'REGULAR RATE');
assert.deepEqual(
  regular.map(offer => offer.roomName),
  ['Guest Room', 'Standard Guest Room'],
  'a dash room identifier must not replace the real room type with the rate-plan name',
);
assert.ok(regular.every(offer => offer.roomName !== offer.ratePlanName));
assert.ok(regular.every(offer => offer.mealPlan === '含早'));
assert.ok(regular.every(offer => offer.priceKind === 'cash' && offer.priceBasis === 'public_price'));
assert.ok(regular.every(offer => offer.totalPrice === 6996));

const packages = parsed.offers.filter(offer => offer.ratePlanName === 'AN EXPERIENCE PACKAGE');
assert.deepEqual(
  packages.map(offer => offer.roomName),
  ['Standard Guest Room', 'Guest Room'],
);
assert.ok(packages.every(offer => offer.mealPlan === '含早' && offer.mealAmount === 2));

const model = globalThis.Round8QuoteModel;
assert.equal(model.breakfastLabel({ breakfast_count: null, meal_plan: '含早餐' }), '含早');
assert.equal(model.breakfastLabel({ breakfast_count: null, meal_plan: '' }), '餐食未返回');
assert.equal(model.breakfastLabel({ breakfast_count: 2, meal_plan: '含早餐' }), '含早');
assert.equal(model.breakfastLabel({ breakfast_count: 1, meal_plan: '含早' }), '含早');
assert.equal(model.breakfastLabel({ breakfast_count: 4, meal_plan: '含早' }), '含早');
assert.equal(model.breakfastLabel({ breakfast_count: 0, meal_plan: '无早' }), '无早');

const indexHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
assert.match(indexHtml, /round8-quote-model\.js\?v=20270102-0101/, 'the browser must load the updated quote model');
