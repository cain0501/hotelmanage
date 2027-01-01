import assert from 'node:assert/strict';
import { flyBestOffersFromText } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import '../public/round8-quote-model.js';

// Real shape from Waldorf Astoria New York for 2027-01-11 → 14, 2 adults.
// Sabre's "room" field says "Villa" for many rows because the rate plan is
// "SUITES AND VILLAS 3RD NT FREE", while the room description still identifies
// the real Deluxe King / Junior Suite / One Bedroom Suite. The partner benefit
// text uses BKFST 2PPL, 100USD HC PSTAY, UPG/ECI/LCO and DBL POINT.
const ratesText = [
  '5 rates for hotel 009129',
  '  quote currency = USD（the hotel\'s own currency; every amount below is in it）',
  '',
  '[0] HILTON FOR LUXURY - SUITES AND VILLAS 3RD NT FREE',
  '     bookable_now=true · charge_at_booking=0 · cancel_now=free until 2027-01-10T00:00:00-05:00',
  '     USD 2,982.93 tax-in (ApproxTotalPrice, fee-inclusive) · 994.31/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-10T00:00:00-05:00',
  '     room A07 · Villa · bed 1x King Bed · meal Breakfast · meals Breakfast',
  '     desc DELUXE KING ROOM 575 AVE SQ FT- SITTING AREA W/COUCH AND CHAIR DESK-SOAKING TUB-LG SHOWER-SEPARATE W/C-ROBES',
  '     ids product=A07BN5 · room_type_code=45 · returned_by=partner',
  '     cancel exact 2027-01-10T00:00-05:00 · 2027-01-10T00:00:00-05:00',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: SUITES AND VILLAS 3RD NT FREE 15COMM,STAYPAY,COMP BKFST 2PPL DAILY,100USD HC PSTAY, WIFI, UPG/ECI/LCO IF AVA, DBL POINT DELUXE KING ROOM 575 AVE SQ FT- SITTING AREA W/COUCH AND CHAIR DESK-SOAKING TUB-LG SHOWER-SEPARATE W/C-ROBES',
  '',
  '[1] HILTON FOR LUXURY - SUITES AND VILLAS 3RD NT FREE',
  '     bookable_now=true · charge_at_booking=0 · cancel_now=free until 2027-01-10T00:00:00-05:00',
  '     USD 3,671.53 tax-in (ApproxTotalPrice, fee-inclusive) · 1,223.84/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-10T00:00:00-05:00',
  '     room A0A · Villa · bed 1x King Bed · meal Breakfast · meals Breakfast',
  '     desc JUNIOR SUITE 1 KING BED 610 AVE SQ FT-LG SITTING AREA-COUCH AND CHAIR DESK-SOAKING TUB-LG SHOWER-SEPARATE W/C-ROBES',
  '     cancel exact 2027-01-10T00:00-05:00 · 2027-01-10T00:00:00-05:00',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: SUITES AND VILLAS 3RD NT FREE 15COMM,STAYPAY,COMP BKFST 2PPL DAILY,100USD HC PSTAY, WIFI, UPG/ECI/LCO IF AVA, DBL POINT JUNIOR SUITE 1 KING BED 610 AVE SQ FT-LG SITTING AREA-COUCH AND CHAIR DESK-SOAKING TUB-LG SHOWER-SEPARATE W/C-ROBES',
  '',
  '[2] HILTON FOR LUXURY - HILTON FOR LUXURY',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=free until 2027-01-10T00:00:00-05:00',
  '     USD 8,944.57 tax-in (ApproxTotalPrice, fee-inclusive) · 2,981.52/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-10T00:00:00-05:00',
  '     room A07 · Deluxe Room · bed 1x King Bed',
  '     desc DELUXE KING ROOM 575 AVE SQ FT- SITTING AREA W/COUCH AND CHAIR DESK-SOAKING TUB-LG SHOWER-SEPARATE W/C-ROBES',
  '     cancel exact 2027-01-10T00:00-05:00 · 2027-01-10T00:00:00-05:00',
  '     benefits not checked — outside the lookup shortlist (not a failure; absent text is not "no benefits")',
  '',
  '[3] VIRTUOSO partner - 50USD BREAKFAST CREDIT UP TO 2',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=free until 2027-01-10T00:00:00-05:00',
  '     USD 9,202.60 tax-in (ApproxTotalPrice, fee-inclusive) · 3,067.53/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-10T00:00:00-05:00',
  '     room A0R · Suite · bed 1x Double or Full Bed',
  '     desc ONE BEDROOM SUITE 900 AVE SQ FT-LIVING RM W/SECTIONAL-ARMCHAIRS DBL VANITY-SOAK TUB-LG SHOWER-POWDER RM-ROBES',
  '     cancel exact 2027-01-10T00:00-05:00 · 2027-01-10T00:00:00-05:00',
  '',
  '[4] HILTON FOR LUXURY - SUITES AND VILLAS 3RD NT FREE',
  '     bookable_now=true · charge_at_booking=0 · cancel_now=free until 2027-01-10T00:00:00-05:00',
  '     USD 4,819.18 tax-in (ApproxTotalPrice, fee-inclusive) · 1,606.39/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-10T00:00:00-05:00',
  '     room A0D · Villa · bed to be confirmed · meal Breakfast · meals Breakfast',
  '     desc PARK AVENUE JUNIOR SUITE 640 AVE SQ FT-CITY VIEW-SITTING AREA AND DESK DESK-SOAKING TUB-LG SHOWER-SEPARATE W/C-ROBES',
  '     cancel exact 2027-01-10T00:00-05:00 · 2027-01-10T00:00:00-05:00',
  '     benefits not checked — outside the lookup shortlist (not a failure; absent text is not "no benefits")',
].join('\n');

const parsed = flyBestOffersFromText(ratesText, 3, 'USD', 'Waldorf Astoria New York');
assert.equal(parsed.offers.length, 5);

const target = parsed.offers.find(offer => offer.totalPrice === 2982.93);
assert.ok(target);
assert.equal(target.roomName, 'Deluxe King Room', 'a generic Sabre "Villa" row must use its Deluxe King room description');
assert.equal(target.ratePlanName, 'HILTON FOR LUXURY - SUITES AND VILLAS 3RD NT FREE');
assert.equal(target.mealPlan, '含早', 'included breakfast must use the generic label, not a fixed double-breakfast label');
assert.equal(target.mealAmount, 2, 'the supplier breakfast count is still kept for filtering/matching');
for (const expected of [
  '每日双人早餐',
  '$100 消费额度',
  '免费 WiFi',
  '视房态升级房型',
  '视房态提前入住/延迟退房',
  '双倍积分',
  '住三付二',
]) {
  assert.ok(target.perks.includes(expected), `target offer must include ${expected}`);
}
assert.equal(target.perks.includes('权益描述未查询（需按权益条款核对）'), false);
assert.equal(target.perks.some(perk => perk.length > 80), false, 'the room paragraph must not become a giant perk chip');

const junior = parsed.offers.find(offer => offer.totalPrice === 3671.53);
assert.ok(junior);
assert.equal(junior.roomName, 'Junior Suite');
assert.equal(junior.mealPlan, '含早');
assert.ok(junior.perks.includes('$100 消费额度'));
assert.ok(junior.perks.includes('住三付二'));
assert.equal(junior.perks.includes('每日双人早餐'), true);

const specificRoom = parsed.offers.find(offer => offer.totalPrice === 8944.57);
assert.ok(specificRoom);
assert.equal(specificRoom.roomName, 'Deluxe Room', 'a specific supplier room label must not be overwritten by the description');
assert.equal(specificRoom.perks.includes('住三付二'), false, '3RD NT FREE is not present on this rate plan');

const genericSuite = parsed.offers.find(offer => offer.totalPrice === 9202.6);
assert.ok(genericSuite);
assert.equal(genericSuite.roomName, 'One Bedroom Suite', 'a generic "Suite" bucket can use a more specific room description');

const unchecked = parsed.offers.find(offer => offer.totalPrice === 4819.18);
assert.ok(unchecked);
assert.equal(unchecked.roomName, 'Park Avenue Junior Suite');
assert.ok(unchecked.perks.includes('住三付二'), 'an explicit 3RD NT FREE plan keeps its promotion label even when benefits were not checked');
assert.ok(unchecked.perks.includes('权益描述未查询（需按权益条款核对）'), 'a plan promotion must not hide the missing benefit lookup');

const M = globalThis.Round8QuoteModel;
assert.equal(M.breakfastLabel({ breakfast_count: 2, meal_plan: '含早餐' }), '含早');
assert.equal(M.breakfastLabel({ breakfast_count: 1, meal_plan: '含早餐' }), '含早');
assert.equal(M.breakfastLabel({ breakfast_count: 4, meal_plan: '含早餐' }), '含早');
assert.equal(M.breakfastLabel({ breakfast_count: null, meal_plan: '含双早' }), '含早');
assert.equal(M.breakfastLabel({ breakfast_count: null, meal_plan: '含早餐（广告商标注）' }), '含早');
assert.equal(M.breakfastLabel({ breakfast_count: null, meal_plan: '' }), '餐食未返回');
assert.equal(M.breakfastLabel({ breakfast_count: 0, meal_plan: '无早' }), '无早');

for (const count of [1, 2, 4]) {
  assert.equal(
    M.offerMatchesFilters({ breakfastCount: count, breakfastLabel: '含早', cancellationClass: 'unknown', bedClass: 'unknown' }, { meal: 'double' }),
    true,
    'the 含早 filter must include every breakfast count',
  );
}
assert.equal(
  M.offerMatchesFilters({ breakfastCount: null, breakfastLabel: '含早', cancellationClass: 'unknown', bedClass: 'unknown' }, { meal: 'double' }),
  true,
);
assert.equal(
  M.offerMatchesFilters({ breakfastCount: 0, breakfastLabel: '无早', cancellationClass: 'unknown', bedClass: 'unknown' }, { meal: 'double' }),
  false,
);
assert.equal(
  M.offerMatchesFilters({ breakfastCount: 0, breakfastLabel: '无早', cancellationClass: 'unknown', bedClass: 'unknown' }, { meal: 'none' }),
  true,
);

console.log('Waldorf FlyBest regression passed: room description overrides generic Villa/Suite, HC/BKFST/UPG shorthands and 住三付二 are parsed, and breakfast is displayed as 含早');
