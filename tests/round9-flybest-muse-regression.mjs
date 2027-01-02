import assert from 'node:assert/strict';
import {
  flyBestOffersFromText,
  queryFlyBestHotel,
} from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import {
  buildCustomerHotelOffer,
  buildInternalHotelOffer,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { estimateFlyBestDraft } from '../supabase/functions/ai-accounting/travel-pricing.ts';
import { makeMcpServer, routerFetch, textPayload } from './support/mcp-fake.mjs';

const DATE_IN = '2027-03-15';
const DATE_OUT = '2027-03-17';

// Real FlyBest text rate rows (trimmed to the fields used by the MUSE flow).
// The sample contains an advisor ELITE rate, a same-price public FLEXIBLE rate,
// a full-prepayment advisor rate, a full-prepayment public rate, a JPY advisor
// row and a non-bookable member row.
const ratesText = [
  '6 rates for hotel 324222',
  '  quote currency = JPY（the hotel\'s own currency; every amount below is in it）',
  '',
  '[0] ELITE FLEXIBLE RATE',
  '     bookable_now=true · charge_at_booking=0 · cancel_now=free until 2027-01-09T16:00:00+08:00',
  '     CNY 3,358.08 tax-in (ApproxTotalPrice, fee-inclusive) · 3,358.08/nt · 💎NEGOTIATED partner rate · free cancellation until 2027-01-09T16:00:00+08:00',
  '     (already in the total: CNY 288.00 in fees — SERVICE CHARGE CNY 288.00)',
  '     ✅ included (Sabre\'s own list): Free High Speed Internet Connection',
  '     tax breakdown: VAT/GST tax CNY 190.08',
  '     room A1K · King Bedroom · bed 1x King Bed',
  '     desc KING ROOM. CITY VIEW. FREE WIFI.',
  '     ids product=A1KEE1 · room_type_code=11 · returned_by=partner',
  '     guarantee GUAR (card held, no charge at booking)',
  '     cancel exact 2027-01-09T16:00+08:00 · 2027-01-09T16:00:00+08:00',
  '     penalty (Sabre verbatim) “MUST CANCEL RESERVATION BY 4PM LOCAL HOTEL TIME, 24 HOURS PRIOR TO ARRIVAL TO AVOID A PENALTY OF ONE NIGHTS ROOM AND TAX”',
  '     fees Rate disclaimer information: INCLUDES TAXES AND SURCHARGES',
  '     ✨partner benefits — included ONLY on this negotiated row, not on the public rows above/below: -WHAT\'S INCLUDED -INCLUDES BREAKFAST FOR UP TO TWO REGISTERED GUESTS -COMPLIMENTARY WIFI -ONE CATEGORY UPGRADE SUBJECT TO AVAILABILITY AT TIME OF CHECK IN -WELCOME NOTE AND AMENITY FROM MANAGING DIRECTOR ON BEHALF OF THE TRAVEL AGENT -TERMS & CONDITIONS RATES ARE SUBJECT TO CHANGE',
  '     rate_key=elite-flex',
  '[1] FLEXIBLE RATE',
  '     bookable_now=true · charge_at_booking=0 · cancel_now=free until 2027-01-09T16:00:00+08:00',
  '     CNY 3,358.08 tax-in (ApproxTotalPrice, fee-inclusive) · 3,358.08/nt · public rate · free cancellation until 2027-01-09T16:00:00+08:00',
  '     tax breakdown: VAT/GST tax CNY 190.08',
  '     room A1K · King Bedroom · bed 1x King Bed',
  '     ids product=A1KRAC · room_type_code=11 · returned_by=public',
  '     guarantee GUAR (card held, no charge at booking)',
  '     cancel exact 2027-01-09T16:00+08:00 · 2027-01-09T16:00:00+08:00',
  '     rate_key=public-flex',
  '[2] ELITE ADVANCE PURCHASE',
  '     bookable_now=true · charge_at_booking=CNY 1,000.00 · cancel_now=unknown',
  '     CNY 1,000.00 tax-in (ApproxTotalPrice, fee-inclusive) · 1,000.00/nt · 💎NEGOTIATED partner rate · no free cancellation now',
  '     (already in the total: CNY 100.00 in fees — SERVICE CHARGE CNY 100.00)',
  '     tax breakdown: VAT/GST tax CNY 54.00',
  '     room B1K · King Bedroom · bed 1x King Bed · meal Breakfast · meals Breakfast',
  '     ids product=B1KEE1 · room_type_code=11 · returned_by=partner',
  '     🔴 DEPOSIT REQUIRED (guarantee_type=DEP) — the hotel charges a deposit at booking, not a free card hold.',
  '     penalty (Sabre verbatim) “THIS BOOKING IS NON-REFUNDABLE. PAYMENT WILL BE TAKEN AT THE TIME OF BOOKING.”',
  '     ✨partner benefits — included ONLY on this negotiated row: -INCLUDES BREAKFAST FOR UP TO TWO REGISTERED GUESTS -TERMS & CONDITIONS RATES ARE SUBJECT TO CHANGE',
  '     rate_key=elite-advance',
  '[3] ADVANCE PURCHASE',
  '     bookable_now=true · charge_at_booking=CNY 800.00 · cancel_now=unknown',
  '     CNY 800.00 tax-in (ApproxTotalPrice, fee-inclusive) · 800.00/nt · public rate · no free cancellation now',
  '     room C1T · Twin Room · bed 2x Twin Bed',
  '     ids product=C1TAP1 · room_type_code=11 · returned_by=public',
  '     penalty (Sabre verbatim) “THIS BOOKING IS NON-REFUNDABLE. PAYMENT WILL BE TAKEN AT THE TIME OF BOOKING.”',
  '     rate_key=public-advance',
  '[4] HYATT PRIVE',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     JPY 318,780.00 tax-in (ApproxTotalPrice, fee-inclusive) · 318,780.00/nt · 💎NEGOTIATED partner rate · cancellation terms unverified — free cancellation is not established',
  '     (already in the total: JPY 37800 in fees — SERVICE CHARGE JPY 37800)',
  '     tax breakdown: Sales tax JPY 25200; Miscellaneous JPY 3780',
  '       ≈ CNY 13,102.40 tax-in · 13,102.40/nt (Sabre conversion estimate, not what the hotel charges)',
  '     room A1Q · King Bedroom · bed 1x King Bed · meal Breakfast · meals Breakfast',
  '     ids product=A1QI8N · room_type_code=11 · returned_by=partner',
  '     cancel 14 days before arrival',
  '     penalty (Sabre verbatim) “CXL 14DAYS PRIOR TO ARRIVAL-”',
  '     ✨partner benefits — included ONLY on this negotiated row: 1 KING GARDN VW-45 SQM ROOM WITH GARDEN VIEWONE BREAKFAST FOR 2-HOTEL CREDIT - WELCOME AMENITY- HYATT PRIVE',
  '     rate_key=prive-jpy',
  '[5] MEMBER RATE',
  '     bookable_now=false · charge_at_booking=unknown · cancel_now=unknown',
  '     JPY 286,902.00 tax-in (ApproxTotalPrice, fee-inclusive) · 286,902.00/nt · MEMBER RATE · 👤MEMBERS-ONLY rate (needs the guest’s loyalty_id)',
  '     room A1Q · King Bedroom · bed 1x King Bed',
  '     ids product=A1Q9Z9 · room_type_code=11 · returned_by=partner',
  '     rate_key=member-only',
].join('\n');

{
  const parsed = flyBestOffersFromText(ratesText, 1, 'CNY', 'Rosewood Guangzhou');
  assert.equal(parsed.rateBlocks, 6);
  assert.equal(parsed.offers.length, 5, 'bookable_now=false member-only rows must not become public/perks offers');
  assert.equal(parsed.unbookableSkipped, 1);
  assert.equal(parsed.advisorRates, 3);
  assert.equal(parsed.publicRates, 2);
  const byPlan = new Map(parsed.offers.map(offer => [offer.ratePlanName, offer]));
  const elite = byPlan.get('ELITE FLEXIBLE RATE');
  const publicFlexible = byPlan.get('FLEXIBLE RATE');
  const eliteAdvance = byPlan.get('ELITE ADVANCE PURCHASE');
  const publicAdvance = byPlan.get('ADVANCE PURCHASE');
  const prive = byPlan.get('HYATT PRIVE');
  assert.ok(elite && publicFlexible && eliteAdvance && publicAdvance && prive);

  assert.equal(elite.priceKind, 'perks');
  assert.equal(elite.priceBasis, 'perks_rate');
  assert.equal(elite.totalPrice, 3358.08);
  assert.equal(elite.mealPlan, '含早');
  assert.equal(elite.mealAmount, 2);
  assert.ok(elite.perks.includes('每日双人早餐'));
  assert.ok(elite.perks.includes('免费 WiFi'));
  assert.ok(elite.perks.includes('视房态升级房型'));
  assert.ok(elite.perks.includes('欢迎礼遇及欢迎信'));
  assert.equal(elite.perks.includes("WHAT'S INCLUDED"), false, 'benefit section label is not a benefit');
  assert.equal(elite.refundable, true);
  assert.match(elite.cancellationPolicy, /免费取消截止至 2027-01-09 16:00/);
  assert.equal(elite.pretaxRoomTotal, 2880, 'Rosewood base = 3358.08 - 288 service charge - 190.08 VAT');
  assert.equal(elite.flyBestEstimateRate, 8);
  assert.match(elite.bedType, /King.*大床/);
  assert.match(elite.priceNote, /顾问权益价/);
  assert.match(elite.priceNote, /方案：ELITE FLEXIBLE RATE/);

  assert.equal(publicFlexible.priceKind, 'cash', 'public/BAR rows must not be labelled advisor perks');
  assert.equal(publicFlexible.priceBasis, 'public_price');
  assert.match(publicFlexible.priceNote, /公开价（无顾问权益/);
  assert.equal(publicFlexible.refundable, true);

  assert.equal(eliteAdvance.priceKind, 'perks');
  assert.equal(eliteAdvance.refundable, false);
  assert.match(eliteAdvance.cancellationPolicy, /不可退款/);
  assert.equal(eliteAdvance.flyBestEstimateRate, 9, 'charge_at_booking equals the total -> full prepayment');
  assert.equal(eliteAdvance.pretaxRoomTotal, 846, 'base = 1000 - 100 service charge - 54 VAT');
  assert.match(eliteAdvance.mealPlan, /含早/);

  assert.equal(publicAdvance.priceKind, 'cash');
  assert.equal(publicAdvance.flyBestEstimateRate, 9);
  assert.equal(publicAdvance.pretaxRoomTotal, undefined, 'no tax breakdown -> do not fabricate a pretax base');
  assert.match(publicAdvance.bedType, /Twin.*双床/);

  assert.equal(prive.priceKind, 'perks');
  assert.equal(prive.currency, 'JPY');
  assert.equal(prive.totalPrice, 318780);
  assert.equal(prive.pretaxRoomTotal, 252000, 'Japan: 318780 / 1.265');
  assert.match(prive.priceNote, /≈ CNY 13102\.40/);
  assert.ok(prive.perks.includes('每日双人早餐'));
  assert.ok(prive.perks.includes('酒店消费额度（金额未列明）'));
  assert.equal(prive.refundable, null, 'cancel 14 days before arrival has no free-cancel deadline');
  assert.match(prive.cancellationPolicy, /14 days before arrival/);
}

// Internal rows keep the split between perks and public rates and compute the
// internal commission estimate from the verified pretax base.
{
  const parsed = flyBestOffersFromText(ratesText, 1, 'CNY', 'Rosewood Guangzhou');
  const byPlan = new Map(parsed.offers.map(offer => [offer.ratePlanName, offer]));
  const elite = byPlan.get('ELITE FLEXIBLE RATE');
  const publicFlexible = byPlan.get('FLEXIBLE RATE');
  const eliteAdvance = byPlan.get('ELITE ADVANCE PURCHASE');
  const publicAdvance = byPlan.get('ADVANCE PURCHASE');
  const prive = byPlan.get('HYATT PRIVE');

  const eliteInternal = buildInternalHotelOffer(elite, 'flybest', 1, 1, '权益价渠道二');
  assert.equal(eliteInternal.price_basis, 'perks_rate');
  assert.equal(eliteInternal.commission_estimate_percent, 8);
  assert.equal(eliteInternal.commission_pretax_total, 2880);
  assert.equal(eliteInternal.commission_estimate, 230.4);
  assert.match(eliteInternal.commission_estimate_note, /× 8%/);

  const publicInternal = buildInternalHotelOffer(publicFlexible, 'flybest', 1, 1, '权益价渠道二');
  assert.equal(publicInternal.price_basis, 'public_price');
  assert.equal(buildCustomerHotelOffer(publicFlexible, 'flybest', 1, 1), null, 'public FlyBest rows are never packaged as customer 权益价');
  assert.ok(buildCustomerHotelOffer(elite, 'flybest', 1, 1));

  const fullInternal = buildInternalHotelOffer(eliteAdvance, 'flybest', 1, 1, '权益价渠道二');
  assert.equal(fullInternal.commission_estimate_percent, 9);
  assert.equal(fullInternal.commission_pretax_total, 846);
  assert.equal(fullInternal.commission_estimate, 76.14);
  assert.match(fullInternal.commission_estimate_note, /× 9%/);
  assert.match(fullInternal.commission_estimate_note, /全款/);

  const fullWithoutBase = buildInternalHotelOffer(publicAdvance, 'flybest', 1, 1, '权益价渠道二');
  assert.equal(fullWithoutBase.commission_estimate_percent, 9);
  assert.equal(fullWithoutBase.commission_estimate, undefined, 'missing pretax base must not use the tax-inclusive total');
  assert.match(fullWithoutBase.commission_estimate_note, /待核税前房费/);

  const jpyInternal = buildInternalHotelOffer(prive, 'flybest', 1, 1, '权益价渠道二');
  assert.equal(jpyInternal.commission_estimate_percent, 8);
  assert.equal(jpyInternal.commission_estimate, 20160);
}

// SVAMI/MyTour is retried when the first lookup disconnects, and the text rate
// rows are parsed without falling back to a narrative summary.
{
  let svamiCalls = 0;
  const mytour = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: {
      find_hotel: (args) => {
        assert.equal(args.city, undefined, 'MUSE passes the hotel name in q; city is part of the name variant');
        svamiCalls += 1;
        if (svamiCalls === 1) throw new Error('SVAMI disconnected');
        return { count: 1, candidates: [{ aid: 'AI-PARK', name: 'Park Hyatt Kyoto', city: 'Kyoto', country: 'Japan', gds: { sabre: 'HY 326781' } }] };
      },
    },
  });
  const flybest = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    requiredHeaders: { authorization: 'Bearer fly_test_token' },
    handlers: {
      sabre_hotel_rates_coded: (args) => {
        assert.equal(args.chain_code, 'HY');
        assert.equal(args.hotel_code, '326781');
        assert.equal(args.hotel_name, 'Park Hyatt Kyoto');
        assert.equal(args.with_perks, true);
        assert.equal(args.perks_top_n, 10);
        assert.equal(args.negotiated_only, false);
        // Reuse the same rate fixture for Park Hyatt, but make the supplier
        // header describe the requested hotel code. Round 10 verifies this
        // header against the requested pair before allowing identity writeback.
        return textPayload(ratesText.replace('6 rates for hotel 324222', '6 rates for hotel 326781'));
      },
    },
  });
  const result = await queryFlyBestHotel({
    hotelName: '京都柏悦酒店', hotelNameAliases: ['Park Hyatt Kyoto'], city: 'Kyoto', country: 'JP',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
  }, { accessToken: 'fly_test_token', fetchImpl: routerFetch([mytour, flybest]) });
  assert.equal(result.status, 'ok');
  assert.ok(svamiCalls >= 2, 'SVAMI disconnect must be retried');
  assert.equal(result.metadata.resolved_hotel.chain_code, 'HY');
  assert.equal(result.metadata.resolved_hotel.hotel_code, '326781');
  assert.equal(result.metadata.parse_mode, 'text_rates');
  assert.equal(result.offers.length, 5);
  assert.ok(result.offers.some(offer => offer.priceKind === 'perks'));
  assert.ok(result.offers.some(offer => offer.priceKind === 'cash'));
  assert.ok(result.offers.some(offer => offer.currency === 'JPY' && offer.priceKind === 'perks'));
}

// Even if FlyBest returns a structured JSON rate with an advisor commission
// field, that field is ignored; our own 8% estimate is used from the pretax
// base instead.
{
  const mytour = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: { find_hotel: () => ({ count: 1, candidates: [{ name: 'Rosewood Guangzhou', city: 'Guangzhou', gds: { sabre: 'RW 324222' } }] }) },
  });
  const flybest = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => ({
        rates: [{
          room_name: 'Deluxe Room', rate_name: 'Virtuoso', total_price: 3000, currency: 'CNY',
          pretax_room_total: 2500, breakfast_included: true, refundable: true, perks: ['每日早餐'],
          commission: { amount: 300, currency: 'CNY', rate: 10, basis: 'room_total' },
        }],
      }),
    },
  });
  const result = await queryFlyBestHotel({
    hotelName: '广州瑰丽酒店', hotelNameAliases: ['Rosewood Guangzhou'], city: 'Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
  }, { accessToken: 'fly_test_token', fetchImpl: routerFetch([mytour, flybest]) });
  assert.equal(result.status, 'ok');
  const offer = result.offers[0];
  assert.equal(offer.commissionKnown, false, 'advisor commission is not trusted');
  assert.equal(offer.commissionAmount, undefined, 'advisor commission amount is not copied');
  assert.equal(offer.commissionRatePercent, undefined, 'advisor commission rate is not copied');
  assert.equal(offer.pretaxRoomTotal, 2500);
  const internal = buildInternalHotelOffer(offer, 'flybest', 1, 1, '权益价渠道二');
  assert.equal(internal.commission_estimate_percent, 8);
  assert.equal(internal.commission_estimate, 200, 'system estimate uses 2500 × 8%');
  assert.equal('commission_amount' in internal, false, 'advisor commission never reaches the internal offer');
}

// Draft/order commission uses the same 8% / 9% rule when the source text
// explicitly says the booking is paid in full at booking.
{
  const draft = {
    intent: 'order',
    order: { type: 'hotel', settlement_mode: 'guest_pay_commission', commission_platform: 'flybest' },
    notes: [],
  };
  const partial = estimateFlyBestDraft(draft, '返佣平台：FlyBest\n全程税前房费：2500元\n含税总价：3000元', true);
  assert.equal(partial.order.commission_expected, 200);
  assert.match(partial.notes.join(' '), /× 8%/);
  const full = estimateFlyBestDraft(draft, '返佣平台：FlyBest\n全程税前房费：2500元\n含税总价：3000元\n全款，预订时付清', true);
  assert.equal(full.order.commission_expected, 225);
  assert.match(full.notes.join(' '), /× 9%/);
  assert.match(full.notes.join(' '), /全款/);
}

// When SVAMI has no row, do not use FlyBest's city search. The requested hotel
// may be truncated out of the first 40 city results; the honest result is
// "not found", not a guessed code or a substituted hotel.
{
  const mytour = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: {
      find_hotel: (args) => {
        // A Chinese+city SVAMI query can return a city-wide luxury list. The
        // Four Seasons row shares only Guangzhou + Hotel (old score 0.85) but
        // is not the Sheraton; it must never be accepted as the hotel code.
        if (args.q === '广州粤海喜来登酒店, Guangzhou') {
          return {
            count: 2,
            candidates: [
              { aid: 'AI-FS', name: 'Four Seasons Hotel Guangzhou', city: 'Guangzhou', country: 'China', gds: { sabre: 'FS 050413' } },
              { aid: 'AI-RW', name: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'China', gds: { sabre: 'RW 324222' } },
            ],
          };
        }
        return { count: 0, candidates: [] };
      },
    },
  });
  const flybest = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_search: () => { throw new Error('MUSE flow must not call the city-wide hotel search'); },
      sabre_hotel_rates_coded: () => { throw new Error('rates must not be called without SVAMI codes'); },
    },
  });
  const result = await queryFlyBestHotel({
    hotelName: '广州粤海喜来登酒店', hotelNameAliases: ['Sheraton Guangzhou Hotel'], city: 'Guangzhou', country: 'CN',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
  }, { accessToken: 'fly_test_token', fetchImpl: routerFetch([mytour, flybest]) });
  assert.equal(result.status, 'not_found');
  assert.equal(flybest.calls.some(call => call.name === 'sabre_hotel_search'), false, 'FlyBest city search must never be used as an identity fallback');
  assert.equal(flybest.calls.some(call => call.name === 'sabre_hotel_rates_coded'), false);
  const findCalls = mytour.calls.filter(call => call.name === 'find_hotel');
  assert.ok(findCalls.length >= 4, 'empty lookups are retried across hotel-name variants');
  assert.ok(findCalls.some(call => call.args.q === 'Sheraton Guangzhou Hotel, Guangzhou'), 'a name, city variant is attempted');
  assert.match(result.message, /SVAMI|查不到|未解析|未找到/);
}

console.log('Round 9 MUSE FlyBest regression passed: SVAMI-only identity with retry/name variants, direct rates lookup without city search, advisor/perks vs public rate classification, full prepayment 9%, Japan tax split, currency annotation and hidden member rates');
