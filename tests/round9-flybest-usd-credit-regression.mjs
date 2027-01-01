import assert from 'node:assert/strict';
import { flyBestOffersFromText } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';

// Verbatim partner-benefit lines captured from FlyBest for The Ritz-Carlton
// New York, NoMad (2027-01-11 -> 2027-01-14, 2 adults). FlyBest wrote the
// credit as "100 USD CREDIT" rather than "HOTEL CREDIT" or "100USD HC", and
// the line is cut at a fixed supplier length. The first two rows include the
// full credit phrase; the third is genuinely truncated before the word CREDIT
// and must not be guessed.
const ratesText = [
  '4 rates for hotel 394794',
  '  quote currency = USD（the hotel\'s own currency; every amount below is in it）',
  '',
  '[0] VIRTUOSO LOCAL PROMO',
  '     bookable_now=true · charge_at_booking=USD 2570.59 · cancel_now=unknown',
  '     USD 2,570.59 tax-in (ApproxTotalPrice, fee-inclusive) · 856.86/nt · 💎NEGOTIATED partner rate · cancellation terms unverified — free cancellation is not established · PREPAID',
  '     room — · Guest Room · bed 1x King Bed',
  '     desc VIRTUOSO - PREPAY - SAVE - UP TO 30 PERCENT OFF, INCLUDES PREPAY IN FULL, GUEST ROOM, GUEST ROOM, 1 KING',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: VIRTUOSO - PREPAY - SAVE - UP TO 30 PERCENT OFF, INCLUDES PREPAY IN FULL, GUEST ROOM, GUEST ROOM, 1 KING MAX OCCUPANCY- 2 GUESTS STANDARD ROOM, 1 KING, MINI FRIDGE, 400SQFT/37SQM, WIRELESS INTERNET, COMPLIMENTARY, COFFEE/TEA MAKER VIRTUOSO PREPAY AND SAVE - INCLUDES DAILY COMPLIMENTARY BREAKFAST FOR TWO AT ZAYTINYA RESTAURANT, EARLY CHECK-IN AND LATE CHECK-OUT -SUBJECT TO AVAILABILITY AND REQUESTED 72 HOURS IN ADVANCE-, AND A COMPLIMENTARY UPGRADE AT CHECK-IN -SUBJECT TO AVAILABILITY - EXCLUDES NOMAD SUITE, RITZ-CARLTON SUITE, AND ALL PENTHOUSE ACCOMMODATIONS-. GUESTS RECEIVE A WELCOME AMENITY AND A PERSONALIZED NOTE FROM THE GENERAL MANAGER. OFFER INCLUDES A 100 USD CREDIT PER STAY FOR INC…',
  '',
  '[1] VIRTUOSO',
  '     bookable_now=true · charge_at_booking=USD 3665.30 · cancel_now=unknown',
  '     USD 3,665.30 tax-in (ApproxTotalPrice, fee-inclusive) · 1,221.77/nt · 💎NEGOTIATED partner rate · cancellation terms unverified — free cancellation is not established · PREPAID',
  '     room — · Guest Room · bed 1x King Bed',
  '     desc VIRTUOSO, INCLUDES , GUEST ROOM, GUEST ROOM, 1 KING',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: VIRTUOSO, INCLUDES , GUEST ROOM, GUEST ROOM, 1 KING MAX OCCUPANCY- 2 GUESTS STANDARD ROOM, 1 KING, MINI FRIDGE, 400SQFT/37SQM, WIRELESS INTERNET, COMPLIMENTARY, COFFEE/TEA MAKER INCLUDES DAILY COMPLIMENTARY BREAKFAST FOR TWO AT ZAYTINYA RESTAURANT, EARLY CHECK-IN AND LATE CHECK-OUT -SUBJECT TO AVAILABILITY AND REQUESTED 72 HOURS IN ADVANCE-, AND A COMPLIMENTARY UPGRADE AT CHECK-IN -SUBJECT TO AVAILABILITY - EXCLUDES NOMAD SUITE, RITZ-CARLTON SUITE, AND ALL PENTHOUSE ACCOMMODATIONS-. GUESTS RECEIVE A WELCOME AMENITY AND A PERSONALIZED NOTE FROM THE GENERAL MANAGER. OFFER INCLUDES A 100 USD CREDIT PER STAY FOR INCIDENTALS AT ZAYTINYA, BAZAAR MEAT, BAZAAR LOUNGE, NUBELUZ, THE RITZ-CARLTON SPA,…',
  '',
  '[2] VIRTUOSO LOCAL PROMO',
  '     bookable_now=true · charge_at_booking=USD 2691.08 · cancel_now=unknown',
  '     USD 2,691.08 tax-in (ApproxTotalPrice, fee-inclusive) · 897.03/nt · 💎NEGOTIATED partner rate · cancellation terms unverified — free cancellation is not established · PREPAID',
  '     room — · Guest Room · bed 1x King Bed',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: VIRTUOSO - PREPAY - SAVE - UP TO 30 PERCENT OFF, INCLUDES PREPAY IN FULL, HUDSON ROOM, GUEST ROOM, 1 KING, HIGH FLOOR MAX OCCUPANCY- 2 GUESTS STANDARD ROOM, HIGH FLOOR, 1 KING, MINI FRIDGE, 400SQFT/37SQM, WIRELESS INTERNET, COMPLIMENTARY, COFFEE/TEA MAKER VIRTUOSO PREPAY AND SAVE - INCLUDES DAILY COMPLIMENTARY BREAKFAST FOR TWO AT ZAYTINYA RESTAURANT, EARLY CHECK-IN AND LATE CHECK-OUT -SUBJECT TO AVAILABILITY AND REQUESTED 72 HOURS IN ADVANCE-, AND A COMPLIMENTARY UPGRADE AT CHECK-IN -SUBJECT TO AVAILABILITY - EXCLUDES NOMAD SUITE, RITZ-CARLTON SUITE, AND ALL PENTHOUSE ACCOMMODATIONS-. GUESTS RECEIVE A WELCOME AMENITY AND A PERSONALIZED NOTE FROM THE GENERAL MANAGER. OFFER INCLUDES A 100 US…',
  '',
  '[3] VIRTUOSO',
  '     USD 3,000.00 tax-in (ApproxTotalPrice, fee-inclusive) · 1,000.00/nt · 💎NEGOTIATED partner rate',
  '     room — · Deluxe Room · bed 1x King Bed',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: DAILY BREAKFAST FOR TWO, USD 100 CREDIT PER STAY, WIFI',
].join('\n');

const parsed = flyBestOffersFromText(ratesText, 3, 'USD', 'The Ritz-Carlton New York, NoMad');
assert.equal(parsed.offers.length, 4);

const full = parsed.offers.find(offer => offer.totalPrice === 2570.59);
assert.ok(full);
assert.ok(full.perks.includes('$100 消费额度'), 'the Ritz ... a 100 USD CREDIT PER STAY wording must become $100 credit');
assert.equal(full.perks.some(perk => perk.includes('PREPAY') || perk.includes('SAVE')), false, 'payment words must not become benefit chips');
assert.equal(full.perks.includes('SUBJECT TO AVAILABILITY'), false, 'availability conditions must not become benefit chips');
assert.equal(full.perks.some(perk => perk.length > 60 && /\bROOM|OCCUPANCY|SQFT\b/.test(perk)), false, 'room-description fragments must not become benefit chips');
assert.ok(full.perks.includes('每日双人早餐'));
assert.ok(full.perks.includes('免费 WiFi'));
assert.ok(full.perks.includes('视房态升级房型'));

const virtuoso = parsed.offers.find(offer => offer.totalPrice === 3665.30);
assert.ok(virtuoso);
assert.ok(virtuoso.perks.includes('$100 消费额度'), 'a hotel/resort credit mentioning the spa as an eligible outlet is still a general USD 100 credit');
assert.equal(virtuoso.perks.includes('$100 SPA额度'), false, 'the eligible-outlet list must not reclassify the whole credit as SPA-only');
assert.equal(virtuoso.perks.some(perk => perk.length > 60), false, 'long supplier room text must not remain in perk chips');

const truncated = parsed.offers.find(offer => offer.totalPrice === 2691.08);
assert.ok(truncated);
assert.equal(truncated.perks.some(perk => perk.includes('100') || perk.includes('消费额度')), false, 'a supplier line cut before CREDIT must not invent a USD 100 credit');
assert.equal(truncated.perks.includes('SUBJECT TO AVAILABILITY'), false);

const prefixCurrency = parsed.offers.find(offer => offer.totalPrice === 3000);
assert.ok(prefixCurrency);
assert.ok(prefixCurrency.perks.includes('$100 消费额度'), 'currency-before-amount wording (USD 100 CREDIT) must also be retained');

console.log('Ritz FlyBest USD 100 credit regression passed: 100 USD CREDIT is retained, credit type stays general, and payment/room noise is excluded');
