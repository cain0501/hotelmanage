import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { flyBestOffersFromText } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';

// Real shape: FlyBest repeats the whole room paragraph inside the partner
// benefits line. The breakfast and credit markers occur after character 160,
// so checking only the truncated display text used to turn the room paragraph
// into one enormous perk chip.
const roomDescription = 'GRAND PREMIER ROOM-1KING-CITYVIEW- TV OVER TUB-HIGH FLOOR-480SQFT 45SQM LARGEST ROOMS IN THE HOTEL-OVERSIZED WINDOWS 5TH AVE OR 55TH ST VIEWS-STATE OF THE ART IN-ROOM TECHNOLOGY-COMP INTL CALLS-PRINTER- LCD HDTV-SEP BATH SHOWER-MAX OCCUPANCY 3';
const ratesText = [
  '1 rates for hotel 046333',
  '  quote currency = USD（the hotel\'s own currency; every amount below is in it）',
  '',
  '[0] PENCLUB10 MORE TIME WITH OUR C',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=free until 2027-01-09T10:00:00+00:00',
  '     USD 2,982.52 tax-in (ApproxTotalPrice, fee-inclusive) · 994.17/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-09T10:00:00+00:00',
  '     room A12 · Premier Room · bed 1x King Bed',
  `     desc ${roomDescription}`,
  '     cancel exact 2027-01-10T18:00 hotel-local · 1 day before arrival',
  `     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: ${roomDescription} UPGRADE REFLECTED IN RATE. US100 CR. AMERICAN BFAST. PENCLUB UPGRADE REFLECTED IN RATE. US100 CR. EARLY CHECK IN. LATE CHECK OUT. FULL AMERICAN BFAST FOR 2.`,
].join('\n');

const parsed = flyBestOffersFromText(ratesText, 3, 'USD', 'The Peninsula New York');
assert.equal(parsed.offers.length, 1);
const offer = parsed.offers[0];
assert.equal(offer.mealPlan, '含早');
assert.equal(offer.mealAmount, 2);
assert.ok(offer.perks.includes('每日双人早餐'));
assert.ok(offer.perks.includes('$100 消费额度'));
assert.ok(offer.perks.includes('视房态升级房型'));
assert.equal(
  offer.perks.some(perk => /GRAND PREMIER ROOM|CITYVIEW|SQFT|SQM|OVERSIZED|IN-ROOM TECHNOLOGY/i.test(perk)),
  false,
  'room-description text must never become a benefit chip',
);
assert.equal(offer.perks.some(perk => perk.length > 80), false, 'no giant benefit fragments should survive into the card');

const priceCss = readFileSync(new URL('../public/round8-price-table.css', import.meta.url), 'utf8');
const quoteCss = readFileSync(new URL('../public/round8-quote-ui.css', import.meta.url), 'utf8');
assert.match(priceCss, /\.r8-rate-detail-block \.r8-perks \{ margin-top: 0; max-width: 100%; \}/);
assert.match(quoteCss, /\.r8-perk > span:last-child \{[\s\S]*?min-width: 0;[\s\S]*?overflow-wrap: anywhere;/);
assert.match(quoteCss, /\.r8-perk \{[\s\S]*?white-space: normal;/);

console.log('FlyBest benefit overflow regression passed: full raw items are filtered before truncation and long perk content wraps inside its column');
