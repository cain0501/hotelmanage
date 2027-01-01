import assert from 'node:assert/strict';
import { flyBestOffersFromText } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';

// Real wording from The Times Square EDITION:
// - VIRTUOSO Deluxe Room: "100USD HOTEL CREDIT ONCE PER STAY"
// - VIRTUOSO LOS OFFER: "100USD MONETARY AMENITY CREDIT PER STAY"
// Both put the amount before the currency code, which the old extractor missed.
const ratesText = [
  '2 rates for hotel 322373',
  '  quote currency = USD（the hotel\'s own currency; every amount below is in it）',
  '',
  '[0] VIRTUOSO',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     USD 3,016.96 tax-in (ApproxTotalPrice, fee-inclusive) · 1,005.65/nt · 💎NEGOTIATED partner rate · cancellation terms unverified — free cancellation is not established',
  '     (already in the total: USD 135.00 in fees — DESTINATION FEE USD 135.00)',
  '     ✅ included (Sabre\'s own list): Internet services',
  '     room — · Deluxe Room · bed 2x Double or Full Bed',
  '     desc VIRTUOSO, DELUXE DOUBLE, GUEST ROOM, 2 DOUBLE',
  '     cancel 3 days before arrival',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: VIRTUOSO, DELUXE DOUBLE, GUEST ROOM, 2 DOUBLE WIRELESS INTERNET, COMPLIMENTARY RATE INCLUDES COMPLIMENTARY BREAKFAST FOR 2 DAILY, UPGRADE AT TIME OF CHECK-IN BASED UPON AVAILABILITY, WIRELESS INTERNET, 100USD HOTEL CREDIT ONCE PER STAY, AND A PERSONALIZED WELCOME NOTE ON BEHALF OF THE AGENT AND/OR AGENCY ***MUST BE BOOKED WITH AN IATA NUMBER***',
  '',
  '[1] VIRTUOSO LOS OFFER',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     USD 2,949.53 tax-in (ApproxTotalPrice, fee-inclusive) · 983.18/nt · 💎NEGOTIATED partner rate · cancellation terms unverified — free cancellation is not established',
  '     room — · Suite · bed to be confirmed',
  '     desc VIRTUOSO - STAY AND SAVE, BALCONY SUITE, SUITE, 1 KING, TIMES SQUARE VIEW, RIVER VIEW',
  '     cancel 3 days before arrival',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: VIRTUOSO - STAY AND SAVE, BALCONY SUITE, SUITE, 1 KING, TIMES SQUARE VIEW, RIVER VIEW. RATE INCLUDES COMPLIMENTARY BREAKFAST FOR 2 DAILY -PER GUESTROOM-, EARLY CHECK IN AND LATE CHECK OUT -IF AVAILABLE-, WELCOME AMENITY. UPGRADE OF ROOM TYPE -IF AVAILABLE-. 100USD MONETARY AMENITY CREDIT PER STAY -- THE CREDIT CAN ONLY BE USED ON IN-ROOM CHARGES.',
].join('\n');

const parsed = flyBestOffersFromText(ratesText, 3, 'USD', 'The Times Square EDITION');
assert.equal(parsed.offers.length, 2);

const virtuoso = parsed.offers.find(offer => offer.ratePlanName === 'VIRTUOSO');
assert.ok(virtuoso);
assert.equal(virtuoso.totalPrice, 3016.96);
assert.equal(virtuoso.mealPlan, '双早');
assert.ok(virtuoso.perks.includes('每日双人早餐'));
assert.ok(virtuoso.perks.includes('$100 消费额度'), '100USD HOTEL CREDIT must become $100 credit');
assert.equal(virtuoso.perks.includes('酒店消费额度（金额未列明）'), false, 'a known credit amount must not remain unspecified');

const los = parsed.offers.find(offer => offer.ratePlanName === 'VIRTUOSO LOS OFFER');
assert.ok(los);
assert.equal(los.totalPrice, 2949.53);
assert.equal(los.mealPlan, '双早');
assert.ok(los.perks.includes('$100 消费额度'), '100USD MONETARY AMENITY CREDIT must also become $100 credit');
assert.equal(los.perks.includes('酒店消费额度（金额未列明）'), false);

console.log('FlyBest credit format regression passed: amount-before-currency 100USD HOTEL CREDIT and 100USD MONETARY AMENITY CREDIT now retain $100');
