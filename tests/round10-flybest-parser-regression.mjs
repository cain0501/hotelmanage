import assert from 'node:assert/strict';
import {
  flyBestOffersFromText,
  queryFlyBestHotel,
} from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import { buildCustomerHotelOffer, buildInternalHotelOffer } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { makeMcpServer, textPayload } from './support/mcp-fake.mjs';

const single = [
  '1 rates for hotel 00781',
  "  quote currency = USD",
  '',
  '[0] VIRTUOSO',
  '     bookable_now=true · charge_at_booking=unknown · cancel_now=unknown',
  '     USD 500 Tax-In (ApproxTotalPrice, fee-inclusive) · 500.00/nt · NEGOTIATED partner rate · cancellation terms unverified',
  '     room A1K · Deluxe King · bed 1x King Bed',
  '     desc DELUXE KING ROOM · CITY VIEW',
  '     ✨partner benefits — included ONLY on this negotiated row: BREAKFAST FOR 2 · HOTEL 100CR',
].join('\n');

// P0 acceptance variants: removing the diamond icon must not turn an advisor
// benefit row into a public cash row; a capitalised "Tax-In" must not drop it.
{
  const parsed = flyBestOffersFromText(single, 1, 'USD', 'Park Hyatt Kyoto');
  assert.equal(parsed.rateBlocks, 1);
  assert.equal(parsed.offers.length, 1);
  assert.equal(parsed.offer ?? true, true);
  assert.equal(parsed.noPriceSkipped, 0);
  const offer = parsed.offers[0];
  assert.equal(offer.priceKind, 'perks', 'an icon-less NEGOTIATED partner rate stays a benefits row');
  assert.equal(offer.priceBasis, 'perks_rate');
  assert.equal(offer.taxIncluded, true, 'Tax-In is the same tax basis as tax-in');
  assert.equal(offer.totalPrice, 500);
  assert.equal(offer.currency, 'USD');
  assert.equal(offer.parseStatus, 'parsed');
  assert.ok(offer.sourceRowId, 'each received row has a stable source row id');
  assert.equal(offer.rawIndex, 0);
  assert.ok(offer.fieldBasis?.taxBasis, 'field-level basis is kept for diagnostics');
  assert.ok(buildCustomerHotelOffer(offer, 'flybest', 1, 1), 'the fixed row still reaches the customer projection');

  const again = flyBestOffersFromText(single, 1, 'USD', 'Park Hyatt Kyoto');
  assert.equal(again.offers[0].sourceRowId, offer.sourceRowId, 'replaying the same sample keeps the row id');

  // Case, full-width characters and optional benefit icon are formatting.
  const variant = single
    .replace('USD 500 Tax-In', 'usd 500 TAX IN')
    .replace('[0]', '［０］')
    .replace('VIRTUOSO', 'virtuoso')
    .replace('✨partner benefits', 'partner benefits');
  const variantParsed = flyBestOffersFromText(variant, 1, 'USD', 'Park Hyatt Kyoto');
  assert.equal(variantParsed.offers.length, 1);
  assert.equal(variantParsed.offers[0].priceKind, 'perks');
  assert.equal(variantParsed.offers[0].taxIncluded, true);
  assert.equal(variantParsed.offers[0].currency, 'USD');
}

// Stable id is source-row based, not price+room alone: two identical-looking
// blocks remain two distinct rows.
{
  const twoIdentical = [
    '2 rates for hotel 00781',
    '',
    '[0] VIRTUOSO',
    '     bookable_now=true',
    '     USD 500 tax-in · 500/nt · NEGOTIATED partner rate',
    '     room A1K · Deluxe King · bed 1x King Bed',
    '',
    '[1] VIRTUOSO',
    '     bookable_now=true',
    '     USD 500 tax-in · 500/nt · NEGOTIATED partner rate',
    '     room A1K · Deluxe King · bed 1x King Bed',
  ].join('\n');
  const parsed = flyBestOffersFromText(twoIdentical, 1, 'USD', 'Park Hyatt Kyoto');
  assert.equal(parsed.offers.length, 2);
  assert.notEqual(parsed.offers[0].sourceRowId, parsed.offers[1].sourceRowId);
  assert.deepEqual(parsed.offers.map(offer => offer.rawIndex), [0, 1]);
}

// Declared vs received rows, unknown format, and pending state are explicit,
// never silently counted as parsed offers.
{
  const partial = [
    'SHOWING 2 OF 5 ROWS',
    '',
    '[0] VIRTUOSO',
    '     bookable_now=true',
    '     USD 500 tax-in · 500/nt · NEGOTIATED partner rate',
    '     room A1K · Deluxe King · bed 1x King Bed',
    '',
    '[1] PUBLIC RATE',
    '     bookable_now=true',
    '     PRICE ON REQUEST · public rate',
    '     room B1K · Twin Room · bed 2x Twin Bed',
  ].join('\n');
  const parsed = flyBestOffersFromText(partial, 1, 'USD', 'Park Hyatt Kyoto');
  assert.equal(parsed.declaredRows, 5);
  assert.equal(parsed.receivedRows, 2);
  assert.equal(parsed.missingRows, 3, 'supplier gap is reported separately from local skips');
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.offers.length, 1);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[1].status, 'unknown');
  assert.deepEqual(parsed.rows[1].reasons, ['price_line_unrecognized']);
  assert.equal(parsed.unrecognizedRows, 1);

  const missingRoom = [
    '1 rates for hotel 00781',
    '',
    '[0] VIRTUOSO',
    '     bookable_now=true',
    '     USD 500 tax-in · 500/nt · NEGOTIATED partner rate',
  ].join('\n');
  const pending = flyBestOffersFromText(missingRoom, 1, 'USD', 'Park Hyatt Kyoto');
  assert.equal(pending.offers.length, 1);
  assert.equal(pending.offers[0].parseStatus, 'pending');
  assert.ok(pending.offers[0].parseReasons.includes('room_line_missing'));
  assert.equal(buildCustomerHotelOffer(pending.offers[0], 'flybest', 1, 1), null, 'pending rows never enter a customer quote');
  const internal = buildInternalHotelOffer(pending.offers[0], 'flybest', 1, 1, '权益价渠道二');
  assert.ok(internal, 'the internal view keeps the row for tracing');
  assert.equal(internal.parse_status, 'pending');
  assert.ok(internal.parse_reasons.includes('room_line_missing'));
  assert.ok(internal.source_row_id);
}

// Structured result + partial text supplement: the same row is mapped once,
// and an extra text-only row is retained without cross-row benefit stitching.
{
  const structured = {
    rates: [{
      room_name: 'Deluxe King', rate_name: 'VIRTUOSO', total_price: 500, currency: 'USD',
      breakfast_included: true, refundable: false, perks: ['每日双人早餐'],
    }],
  };
  const text = [
    'SHOWING 2 OF 2 ROWS',
    '',
    '[0] VIRTUOSO',
    '     bookable_now=true',
    '     USD 500 tax-in · 500/nt · NEGOTIATED partner rate',
    '     room A1K · Deluxe King · bed 1x King Bed',
    '     ✨partner benefits — VIRTUOSO: BREAKFAST FOR 2 · HOTEL 100CR',
    '',
    '[1] PUBLIC RATE',
    '     bookable_now=true',
    '     USD 480 tax-in · 480/nt · public rate',
    '     room B1T · Twin Room · bed 2x Twin Bed',
  ].join('\n');
  const server = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => ({
        __mcpResult: {
          content: [{ type: 'text', text }],
          structuredContent: structured,
        },
      }),
    },
  });
  const result = await queryFlyBestHotel({
    hotelName: 'Park Hyatt Kyoto', checkIn: '2027-03-10', checkOut: '2027-03-12', adults: 2,
    currency: 'USD', chainCode: 'HY', hotelCode: '00781', allowMytour: false,
  }, { accessToken: 'synthetic', fetchImpl: server.fetchImpl });
  assert.equal(result.status, 'ok');
  assert.equal(result.metadata.parse_mode, 'structured+text');
  assert.equal(result.metadata.structured_rows, 1);
  assert.equal(result.metadata.text_rows, 2);
  assert.equal(result.metadata.mapped_rows, 1);
  assert.equal(result.metadata.text_only_rows, 1);
  assert.equal(result.offers.length, 2, 'the mapped quote is not counted twice');
  assert.ok(result.offers.some(offer => offer.roomName === 'Deluxe King'));
  assert.ok(result.offers.some(offer => offer.roomName === 'Twin Room'));
  const mapped = result.offers.find(offer => offer.roomName === 'Deluxe King');
  assert.equal(mapped.rawDetails.sourceMappedFrom, 'structured+text');
  assert.equal(mapped.taxIncluded, true, 'missing structured tax basis is filled only from its uniquely mapped text row');
  const twin = result.offers.find(offer => offer.roomName === 'Twin Room');
  assert.equal(twin.perks?.includes('$100 消费额度') ?? false, false, 'benefits never cross from the other row');
  assert.equal(twin.priceKind, 'cash');
}

// Empty structured content falls back to text rows, not "no availability".
{
  const text = [
    '1 rates for hotel 00781',
    '',
    '[0] VIRTUOSO',
    '     bookable_now=true',
    '     USD 500 tax-in · 500/nt · NEGOTIATED partner rate',
    '     room A1K · Deluxe King · bed 1x King Bed',
  ].join('\n');
  const server = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => ({
        __mcpResult: {
          content: [{ type: 'text', text }],
          structuredContent: { rates: [] },
        },
      }),
    },
  });
  const result = await queryFlyBestHotel({
    hotelName: 'Park Hyatt Kyoto', checkIn: '2027-03-10', checkOut: '2027-03-12', adults: 2,
    currency: 'USD', chainCode: 'HY', hotelCode: '00781', allowMytour: false,
  }, { accessToken: 'synthetic', fetchImpl: server.fetchImpl });
  assert.equal(result.status, 'ok');
  assert.equal(result.metadata.parse_mode, 'text_fallback');
  assert.equal(result.offers.length, 1);
  assert.equal(result.metadata.sabre_identity.verified, true);
  assert.equal(result.metadata.declared_rows, 1);
  assert.ok(result.metadata.row_diagnostics);
}

console.log('Round 10 FlyBest parser regression passed: icon-less negotiated rates, Tax-In casing/full-width variants, stable source row ids, declared/received reconciliation, unknown/pending separation from customer quotes, structured+text one-to-one mapping, and empty-structured text fallback');
