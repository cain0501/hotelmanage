import assert from 'node:assert/strict';
import { runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import {
  annotateTravelReference,
  buildTravelFactBook,
  renderTravelFactResponse,
} from '../supabase/functions/ai-accounting/travel-facts.ts';
import { makeMcpServer, routerFetch, textPayload } from './support/mcp-fake.mjs';

const CHECK_IN = '2027-01-11';
const CHECK_OUT = '2027-01-14';

// Real Waldorf rate shape, trimmed for the customer/commission regression.
// The private row carries tax detail so the internal build has a real
// commission estimate; the customer build must keep the same USD total and
// drop every commission field.
const flyBestText = [
  '1 rates for hotel 009129',
  '  quote currency = USD（the hotel\'s own currency; every amount below is in it）',
  '',
  '[0] HILTON FOR LUXURY - SUITES AND VILLAS 3RD NT FREE',
  '     bookable_now=true · charge_at_booking=0 · cancel_now=free until 2027-01-10T00:00:00-05:00',
  '     USD 2,982.93 tax-in (ApproxTotalPrice, fee-inclusive) · 994.31/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-10T00:00:00-05:00',
  '     tax breakdown: VAT/GST tax USD 100.00',
  '     room A07 · Villa · bed 1x King Bed · meal Breakfast · meals Breakfast',
  '     desc DELUXE KING ROOM 575 AVE SQ FT- SITTING AREA W/COUCH AND CHAIR DESK-SOAKING TUB-LG SHOWER-SEPARATE W/C-ROBES',
  '     cancel exact 2027-01-10T00:00-05:00 · 2027-01-10T00:00:00-05:00',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: SUITES AND VILLAS 3RD NT FREE 15COMM,STAYPAY,COMP BKFST 2PPL DAILY,100USD HC PSTAY, WIFI, UPG/ECI/LCO IF AVA, DBL POINT DELUXE KING ROOM 575 AVE SQ FT- SITTING AREA W/COUCH AND CHAIR DESK-SOAKING TUB-LG SHOWER-SEPARATE W/C-ROBES',
].join('\n');

const mytour = makeMcpServer({
  url: 'https://mytour.travel/mcp',
  handlers: {
    find_hotel: () => ({
      count: 1,
      candidates: [{
        aid: 'AI-WALDORF',
        name: 'Waldorf Astoria New York',
        city: 'New York',
        country: 'United States',
        gds: { sabre: 'WA 009129' },
      }],
    }),
  },
});

const flybest = makeMcpServer({
  url: 'https://ai.flybest.org/mcp',
  requiredHeaders: { authorization: 'Bearer flybest_customer_token' },
  handlers: {
    sabre_hotel_rates_coded: args => {
      assert.equal(args.chain_code, 'WA');
      assert.equal(args.hotel_code, '009129');
      assert.equal(args.with_perks, true);
      return textPayload(flyBestText);
    },
  },
});

const env = name => ({
  FLYBEST_ACCESS_TOKEN: 'flybest_customer_token',
}[name]);

const rows = [
  { channel_id: 'flybest', preference_configured: true, enabled: true, is_default: true },
  // MyTour is only the identity helper for FlyBest. It is not a price row.
  { channel_id: 'mytour', preference_configured: true, enabled: true, is_default: false },
  { channel_id: 'rollinggo', preference_configured: true, enabled: false, is_default: false },
  { channel_id: 'trivago', preference_configured: true, enabled: false, is_default: false },
  { channel_id: 'directrate', preference_configured: true, enabled: false, is_default: false },
  { channel_id: 'ctrip', preference_configured: true, enabled: false, is_default: false },
];

const input = {
  hotelName: '纽约华尔道夫酒店',
  hotelNameEn: 'Waldorf Astoria New York',
  city: 'New York',
  country: 'US',
  checkIn: CHECK_IN,
  checkOut: CHECK_OUT,
  adults: 2,
  rooms: 1,
  children: 0,
  childAges: [],
  currency: 'USD',
};

const context = (customerTravelView = false, customerPointsView = false) => ({
  env,
  fetchImpl: routerFetch([mytour, flybest]),
  rows,
  settingsReady: true,
  confirmedHotelProfiles: [],
  ...(customerTravelView ? { customerTravelView: true } : {}),
  ...(customerPointsView ? { customerPointsView: true } : {}),
});

const internal = await runTravelHotelComparison(input, context(false));
assert.equal(internal.planning.selected.some(item => item.channel_id === 'flybest'), true);
assert.equal(internal.planning.selected.some(item => item.channel_id === 'directrate'), false);
const internalRow = internal.rows.find(row => row.channel_id === 'flybest');
assert.ok(internalRow, 'internal FlyBest row should be present');
assert.equal(internalRow.status, 'ok');
const internalOffer = internalRow.offers.find(offer => offer.price_kind === 'perks');
assert.ok(internalOffer, 'internal FlyBest benefits offer should exist');
assert.equal(internalOffer.total_price, 2982.93);
assert.ok(Number(internalOffer.commission_estimate) > 0, 'staff/internal view still gets the commission estimate');
assert.match(JSON.stringify(internal), /commission/, 'internal payload keeps the commission estimate');
const staffQuote = (internal.customer_quotes || []).find(quote => quote.channel_label === '高端权益价');
assert.ok(staffQuote, 'staff-generated customer quote should include FlyBest for the same hotel without a saved profile');
assert.equal(staffQuote.customer_total_price, 2982.93, 'staff customer quote keeps the original FlyBest price');
assert.equal(JSON.stringify(staffQuote).includes('commission'), false, 'staff customer quote must not carry commission');

const customer = await runTravelHotelComparison(input, context(true));
assert.equal(customer.customer_pricing, true);
assert.equal(customer.planning, undefined, 'customer view must not expose the internal channel plan');
assert.equal(customer.rows.some(row => row.channel_label === 'Directrate'), false);
assert.ok(flybest.calls.some(call => call.name === 'sabre_hotel_rates_coded'));
assert.ok(mytour.calls.some(call => call.name === 'find_hotel'), 'the no-profile FlyBest path still resolves the Sabre code through MyTour');

const customerRow = customer.rows.find(row => row.channel_label === '高端权益价');
assert.ok(customerRow, 'ordinary customer must see the FlyBest high-end benefits channel without a saved hotel profile');
assert.equal(customerRow.status, 'ok');
assert.equal('channel_id' in customerRow, false, 'customer row must not expose the internal channel id');
const customerOffer = customerRow.offers.find(offer => offer.price_kind === 'perks');
assert.ok(customerOffer, 'customer FlyBest view contains the benefits offer');
assert.equal(customerOffer.total_price, 2982.93, 'FlyBest price to the customer stays the original quote, without markup');
assert.equal(customerOffer.total_price, internalOffer.total_price, 'internal and customer FlyBest totals must match');
assert.equal(customerOffer.currency, 'USD');
assert.equal(customerOffer.rate_plan_name, undefined, 'internal rate-plan wording is not copied into the customer allow-list');
assert.equal(JSON.stringify(customer).includes('commission'), false, 'customer result must not contain commission fields or percentages');
assert.equal(JSON.stringify(customer).includes('FlyBest'), false, 'customer result must use only the customer-facing channel name');
assert.equal(JSON.stringify(customer).includes('flybest'), false, 'customer result must not expose the internal channel id');

// VIP customer: same FlyBest original price, but owner policy allows the
// FlyBest estimated commission to be displayed to this customer tier.
const vip = await runTravelHotelComparison(input, context(true, true));
const vipCustomerRow = vip.rows.find(row => row.channel_label === '高端权益价');
assert.ok(vipCustomerRow, 'VIP customer still sees the high-end benefits channel');
assert.equal('channel_id' in vipCustomerRow, false);
const vipCustomerOffer = vipCustomerRow.offers.find(offer => offer.price_kind === 'perks');
assert.ok(vipCustomerOffer, 'VIP customer FlyBest view contains the benefits offer');
assert.equal(vipCustomerOffer.total_price, 2982.93, 'VIP FlyBest price stays the original quote');
assert.equal(vipCustomerOffer.commission_estimate, internalOffer.commission_estimate, 'VIP FlyBest commission estimate matches the server internal estimate');
assert.equal(vipCustomerOffer.commission_estimate_percent, internalOffer.commission_estimate_percent);
assert.equal(vipCustomerOffer.commission_estimate_currency, internalOffer.commission_estimate_currency);
assert.match(vipCustomerOffer.commission_estimate_note, /预计佣金/, 'VIP customer gets the estimate explanation');
assert.equal('commission_amount' in vipCustomerOffer, false, 'VIP customer gets the estimate, not an actual commission amount');
assert.equal(JSON.stringify(vip).includes('FlyBest'), false, 'VIP customer result still hides the internal supplier name');
assert.equal(JSON.stringify(vip).includes('flybest'), false, 'VIP customer result still hides the internal channel id');
assert.equal(JSON.stringify(vip).includes('directrate'), false, 'VIP FlyBest-only result still hides Directrate');
const annotatedVip = annotateTravelReference(vip, 'B1');
const vipBook = buildTravelFactBook([{ batchId: 'B1', reference: annotatedVip }], {
  audience: 'customer',
  allowCustomerCommission: true,
});
const vipFact = vipBook.items.find(item => item.item.price_kind === 'perks' && item.item.commission_estimate === vipCustomerOffer.commission_estimate);
assert.ok(vipFact, 'VIP facts retain the estimated FlyBest commission');
const vipFactAnswer = renderTravelFactResponse(vipBook, { travelRefs: [{ fact_ref: vipFact.fact_ref }] });
assert.match(vipFactAnswer.answer, /预计佣金/);
assert.match(vipFactAnswer.answer, /2982\.93|2,982\.93/);
const ordinaryBook = buildTravelFactBook([{ batchId: 'B1', reference: annotatedVip }], {
  audience: 'customer',
});
const ordinaryFact = ordinaryBook.items.find(item => item.item.price_kind === 'perks');
assert.ok(ordinaryFact);
const ordinaryFactAnswer = renderTravelFactResponse(ordinaryBook, { travelRefs: [{ fact_ref: ordinaryFact.fact_ref }] });
assert.doesNotMatch(ordinaryFactAnswer.answer, /预计佣金/, 'ordinary customer facts must not render the VIP commission estimate');

console.log('Customer FlyBest regression passed: ordinary users see FlyBest benefits without commission; VIP customers see the same original price plus the server-estimated FlyBest commission, with internal ids hidden');
