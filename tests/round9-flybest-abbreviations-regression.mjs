import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { flyBestOffersFromText } from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';

// Real FlyBest abbreviations observed for The Peninsula New York:
// - BFAST / BFST are Sabre breakfast abbreviations.
// - "CONT BFST FOR 2PP" means continental breakfast for two people.
// - US100 CR / HOTEL 100CR are USD 100 hotel credits.
// The extra [2] block is the public rate whose relative cancellation is
// intentionally left as "free cancellation not established" in the supplier
// price line.
const ratesText = [
  '4 rates for hotel 046333',
  '  quote currency = USD（the hotel\'s own currency; every amount below is in it）',
  '',
  '[0] PENCLUB10 MORE TIME WITH OUR C',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=free until 2027-01-09T10:00:00+00:00',
  '     USD 2,408.76 tax-in (ApproxTotalPrice, fee-inclusive) · 802.92/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-09T10:00:00+00:00',
  '     room A1K · Luxury Room · bed 1x King Bed',
  '     desc GRAND LUXE ROOM-1KING-CITY VIEW-TV OVER TUB COMP WIFI AND INTL CALLS-480SQFT 45SQM',
  '     cancel exact 2027-01-10T18:00 hotel-local · 1 day before arrival',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: GRAND LUXE ROOM-1KING-CITY VIEW COMP WIFI-480SQFT 45SQM UPGRADE REFLECTED IN RATE. US100 CR. AMERICAN BFAST. PENCLUB UPGRADE REFLECTED IN RATE. US100 CR. EARLY CHECK IN. LATE CHECK OUT. FULL AMERICAN BFAST FOR 2.',
  '',
  '[1] VIRTUOSO',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=free until 2027-01-09T10:00:00+00:00',
  '     USD 3,607.89 tax-in (ApproxTotalPrice, fee-inclusive) · 1,202.63/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-10T10:00:00+00:00',
  '     room A1U · Deluxe Room · bed 1x King Bed',
  '     desc DELUXE ROOM-1KING-INTERIOR OR CITY VIEW-LCDTV COMP WIFI AND INTL CALLS-440 SQFT-41 SQM',
  '     cancel exact 2027-01-10T18:00 hotel-local · 1 day before arrival',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: DELUXE ROOM-1KING-INTERIOR OR CITY VIEW-LCDTV-COMP WIFI UPG LCO ON AVAIL CONT BFST FOR 2PP HOTEL 100CR.',
  '',
  '[2] PENINSULA PREMIER RATE',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     USD 3,607.89 tax-in (ApproxTotalPrice, fee-inclusive) · 1,202.63/nt · public rate · cancellation terms unverified — free cancellation is not established',
  '     room A1U · Deluxe Room · bed 1x King Bed',
  '     desc DELUXE ROOM-1KING-INTERIOR OR CITY VIEW-LCDTV COMP WIFI AND INTL CALLS-440 SQFT-41 SQM',
  '     cancel 1 day before arrival',
  '',
  '[3] VIRTUOSO',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=free until 2027-01-09T10:00:00+00:00',
  '     USD 3,607.89 tax-in (ApproxTotalPrice, fee-inclusive) · 1,202.63/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-09T10:00:00+00:00',
  '     room H1S · Deluxe Room · bed 1x King Bed',
  '     desc DELUXE ACCESSIBLE ROOM-1KING-VARIOUS VIEWS FULLY ADA COMPLIANT-COMP WIFI-440SQFT 41SQM SPACIOUS',
  '     cancel exact 2027-01-10T18:00 hotel-local · 1 day before arrival',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: DELUXE ACCESSIBLE ROOM-1KING-FULLY ADA COMPLIANT-SPACIOUS UPG LCO ON AVAIL CONT BFST FOR 2PP HOTEL 100CR.',
].join('\n');

const parsed = flyBestOffersFromText(ratesText, 3, 'USD', 'The Peninsula New York');
assert.equal(parsed.rateBlocks, 4);
assert.equal(parsed.offers.length, 4);
assert.equal(parsed.advisorRates, 3);
assert.equal(parsed.publicRates, 1);

const penclub = parsed.offers.find(offer => offer.ratePlanName === 'PENCLUB10 MORE TIME WITH OUR C');
assert.ok(penclub);
assert.equal(penclub.mealPlan, '含早', 'BFAST + FOR 2 must stay the generic breakfast-included label');
assert.equal(penclub.mealAmount, 2);
assert.ok(penclub.perks.includes('每日双人早餐'));
assert.ok(penclub.perks.includes('$100 消费额度'), 'US100 CR must retain the credit amount');
assert.equal(penclub.cancelDeadline, '2027-01-10T18:00 hotel-local', 'cancel exact hotel-local must win over the price-line UTC timestamp');
assert.match(penclub.cancellationPolicy, /2027-01-10T18:00 hotel-local/);
assert.equal(penclub.refundable, true);

const virt = parsed.offers.find(offer => offer.ratePlanName === 'VIRTUOSO' && offer.totalPrice === 3607.89);
assert.ok(virt);
assert.equal(virt.mealPlan, '含早', 'BFST + 2PP must stay the generic breakfast-included label');
assert.equal(virt.mealAmount, 2);
assert.ok(virt.perks.includes('每日双人早餐'));
assert.ok(virt.perks.includes('$100 消费额度'), 'HOTEL 100CR must retain the credit amount');

const accessible = parsed.offers.filter(offer => offer.ratePlanName === 'VIRTUOSO' && offer.roomName === 'Deluxe Room').at(-1);
assert.ok(accessible);
assert.ok(accessible.perks.includes('$100 消费额度'));
assert.equal(accessible.perks.includes('$100 SPA额度'), false, 'SPACIOUS must not be mistaken for a SPA credit');

const publicRate = parsed.offers.find(offer => offer.priceKind === 'cash');
assert.ok(publicRate);
assert.equal(publicRate.mealPlan, '无早', 'a public rate with no breakfast wording is room-only');
assert.equal(publicRate.mealAmount, 0);
assert.equal(publicRate.refundable, null, 'a relative cancel line must not invent free cancellation');
assert.match(publicRate.cancellationPolicy, /1 day before arrival/);

const uiSource = readFileSync(new URL('../public/round8-quote-ui.js', import.meta.url), 'utf8');
assert.match(uiSource, /r8-rate-bed" title=/, 'the price table must show parsed bed type next to the room name');
assert.match(uiSource, /addBadge\(view\.breakfastLabel, \/\^含早\/\.test\(view\.breakfastLabel\) \? 'soft' : 'outline'\)/, 'the plan detail must expose a meal badge');
assert.match(uiSource, /const meal = \/\^含早\/\.test\(breakfast\)/, 'the table benefit tag must use the generic breakfast label even when perks do not repeat it');
const priceCss = readFileSync(new URL('../public/round8-price-table.css', import.meta.url), 'utf8');
assert.match(priceCss, /\.r8-rate-table \.r8-rate-bed \{/, 'the bed tag needs a stable inline style');
const indexHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
assert.match(indexHtml, /round8-quote-ui\.js\?v=20270102-1645/);
assert.match(indexHtml, /round8-price-table\.css\?v=20270101-2233/);
