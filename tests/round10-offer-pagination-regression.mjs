import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import { runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { annotateTravelReference, buildTravelFactBook } from '../supabase/functions/ai-accounting/travel-facts.ts';
import { makeMcpServer, routerFetch, textPayload } from './support/mcp-fake.mjs';

const ALL = ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator'];
const envValues = { TRAVEL_PROVIDER: 'rollinggo', FLYBEST_ACCESS_TOKEN: 'pagination_token' };
const env = name => envValues[name];
const rows = ALL.map(id => ({
  channel_id: id, preference_configured: true, enabled: id === 'flybest', is_default: id === 'flybest',
}));
const viewsDate = new Date('2027-01-02T00:00:00Z');
assert.ok(mergeTravelChannelSettings(travelChannelStatuses(env), rows, viewsDate).some(view => view.id === 'flybest' && view.enabled));

// 20 public rows first (hidden from customers), followed by 25 advisor benefit
// rows. None may be permanently cut at 20 or reduced to 16 quote candidates.
const lines = ['SHOWING 45 OF 45 ROWS', ''];
for (let index = 0; index < 45; index += 1) {
  const advisor = index >= 20;
  lines.push(
    `[${index}] ${advisor ? 'VIRTUOSO' : `PUBLIC RATE ${index}`}`,
    '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
    `     USD ${200 + index}.00 tax-in · ${200 + index}.00/nt · ${advisor ? '💎NEGOTIATED partner rate' : 'public rate'}`,
    `     room R${index} · Room ${index} · bed 1x King Bed`,
    ...(advisor ? [
      '     tax breakdown: VAT USD 10.00',
      '     ✨partner benefits — included ONLY on this negotiated row: BREAKFAST FOR 2 · HOTEL 100CR',
    ] : []),
    '',
  );
}
const text = lines.join('\n');
const fly = makeMcpServer({
  url: 'https://ai.flybest.org/mcp',
  handlers: { sabre_hotel_rates_coded: () => textPayload(text) },
});
const request = {
  hotelName: 'Park Hyatt Kyoto', hotelNameEn: 'Park Hyatt Kyoto', city: 'Kyoto', country: 'JP',
  checkIn: '2027-03-10', checkOut: '2027-03-12', adults: 2, rooms: 1, children: 0, childAges: [],
  currency: 'USD', channels: ['flybest'],
};
const baseContext = {
  env,
  rows,
  settingsReady: true,
  fetchImpl: fly.fetchImpl,
  confirmedHotelProfiles: [{
    hotelName: 'Park Hyatt Kyoto', hotelNameEn: 'Park Hyatt Kyoto', city: 'Kyoto',
    chainCode: 'HY', hotelCode: '00781', sabreCode: 'HY 00781', sabreIdentityStatus: 'verified',
  }],
};

const internal = await runTravelHotelComparison(request, baseContext);
assert.equal(internal.rows[0].offers.length, 45, 'internal view keeps all 45 source rows');
assert.equal(internal.rows[0].match_summary.total_offers, 45);
assert.equal(internal.rows[0].match_summary.returned_offers, 45);
assert.equal(internal.rows[0].match_summary.truncated, false);
assert.equal(internal.rows[0].match_summary.page_size, 20);
assert.equal(internal.rows[0].match_summary.first_page_visible, 5);
assert.equal(internal.customer_quotes.length, 25, 'customer quote candidates are not capped at 16');
assert.equal(internal.customer_quotes.at(-1).offer_id, internal.rows[0].offers.filter(offer => offer.price_kind === 'perks').at(-1).offer_id);
assert.equal(fly.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length, 1);

const ordinary = await runTravelHotelComparison(request, { ...baseContext, customerTravelView: true });
assert.equal(ordinary.rows[0].offers.length, 25, 'ordinary customer sees all 25 benefit rows');
assert.equal(ordinary.rows[0].match_summary.total_offers, 25, 'customer totals must not expose 20 hidden public rows');
assert.equal(ordinary.rows[0].match_summary.returned_offers, 25);
assert.equal(ordinary.rows[0].match_summary.room_type_count, 25);
assert.equal(ordinary.rows[0].match_summary.truncated, false);
assert.equal(ordinary.rows[0].match_summary.first_page_visible, 5);
assert.equal(ordinary.customer_quotes, undefined);
const ordinaryJson = JSON.stringify(ordinary);
assert.equal(ordinaryJson.includes('PUBLIC RATE 0'), false, 'hidden public plan names never leak to customer output');
assert.equal(ordinaryJson.includes('20 hidden'), false);
assert.equal(ordinary.rows[0].offers.some(offer => offer.price_kind === 'cash'), false);
assert.equal(ordinary.rows[0].offers.at(-1).room_name, 'Room 44', 'the last benefit row survives');

const vip = await runTravelHotelComparison(request, { ...baseContext, customerTravelView: true, customerPointsView: true });
assert.equal(vip.rows[0].offers.length, 25);
assert.equal(vip.rows[0].offers.at(-1).room_name, 'Room 44');
assert.equal(vip.rows[0].offers.at(-1).commission_estimate > 0, true, 'VIP keeps the server-estimated commission on the last row');
assert.equal(vip.rows[0].match_summary.total_offers, 25);

// The last visible row can still receive a fact_ref and be used by the safe
// answer/fact-book path after pagination, without re-querying the supplier.
const annotated = annotateTravelReference(ordinary.rows[0].offers.length ? ordinary : internal, 'B1');
assert.ok(annotated);
const lastOffer = ordinary.rows[0].offers.at(-1);
const callsBeforeCitations = fly.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length;
const factBook = buildTravelFactBook([{ batchId: 'B1', reference: annotated }], {
  audience: 'customer',
  allowCustomerPoints: false,
  allowCustomerCommission: false,
});
assert.ok(factBook.items.some(item => item.item.offer_id === lastOffer.offer_id), 'the 25th late-page benefit row is citeable');
assert.equal(JSON.stringify(factBook).includes('PUBLIC RATE 0'), false, 'internal hidden rows cannot enter the customer fact book');
assert.equal(fly.calls.filter(call => call.name === 'sabre_hotel_rates_coded').length, callsBeforeCitations, 'fact selection makes zero additional supplier calls');

const uiSource = await readFile(new URL('../public/round8-quote-ui.js', import.meta.url), 'utf8');
assert.match(uiSource, /const RATE_TABLE_PAGE_SIZE = 20/);
assert.doesNotMatch(uiSource, /RATE_TABLE_MAX_OFFERS/, 'the old permanent 20-row cap is removed');
assert.match(uiSource, /data-r8-rate-more/);
assert.match(uiSource, /加载更多方案/);
assert.match(uiSource, /viewState\.ratePages\.set\(key, current \+ RATE_TABLE_PAGE_SIZE\)/);
assert.match(uiSource, /current_visible: true/);
assert.match(uiSource, /data-r8-copy-trace/);
assert.match(uiSource, /已复制查询编号/);

console.log('Round 10 pagination regression passed: 45 received rows kept, 20 public + 25 benefit rows, customer/VIP can reach the 25th benefit row and cite it, customer counts hide internal rows, customer quote candidates are not capped at 16, no extra supplier calls, and UI pages 20 at a time without a permanent ceiling');
