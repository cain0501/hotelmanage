import assert from 'node:assert/strict';
import {
  buildCustomerHotelOffer,
  buildInternalHotelOffer,
  runTravelHotelComparison,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { hotelNameMatchScore } from '../supabase/functions/ai-accounting/travel-adapter-common.ts';
import {
  queryFlyBestHotel,
  queryLiteApiHotel,
} from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import {
  customerActivityPrice,
  estimateFlyBestDraft,
  customerFlightPrice,
  customerHotelTotal,
  stayMoneyViews,
  travelPricingRule,
} from '../supabase/functions/ai-accounting/travel-pricing.ts';
import { makeMcpServer, routerFetch } from './support/mcp-fake.mjs';

const env = values => name => values[name];
const DATE_IN = '2027-03-15';
const DATE_OUT = '2027-03-18';
const NIGHTS = 3;
const ROOMS = 2;

const cashOffer = (overrides = {}) => ({
  priceKind: 'cash',
  currency: 'CNY',
  pricePerNight: 1000,
  totalPrice: NIGHTS * ROOMS * 1000,
  priceBasis: 'public_price',
  taxIncluded: true,
  roomName: '豪华大床房',
  bedType: '1 张特大床',
  mealPlan: '含双早',
  cancellationPolicy: '2027-03-14 18:00 前可免费取消',
  cancelDeadline: '2027-03-14T18:00',
  refundable: true,
  inventoryStatus: 'known',
  inventoryRemaining: 5,
  isOnRequest: false,
  isSandbox: false,
  hotelName: '广州瑰丽酒店',
  ...overrides,
});

function assertCustomerWhitelist(offer) {
  const allowed = new Set([
    'offer_id', 'price_kind', 'currency', 'price_per_night', 'total_price', 'price_per_room_per_night',
    'price_all_rooms_per_night', 'tax_included', 'room_name', 'bed_type', 'bed_class', 'meal_plan',
    'breakfast_count', 'cancel_policy', 'cancel_deadline', 'refundable', 'cancellation_class', 'perks', 'inventory_status',
    'inventory_remaining', 'is_on_request', 'hotel_name', 'price_note', 'is_customer_price',
  ]);
  for (const key of Object.keys(offer)) {
    assert.equal(allowed.has(key), true, `customer offer leaked non-whitelisted field: ${key}`);
  }
  assert.equal('channel_id' in offer, false);
  assert.equal('commission' in offer, false);
  assert.equal('commission_amount' in offer, false);
  assert.equal('reference_text' in offer, false);
  assert.equal('booking_url' in offer, false);
}

// ---------------------------------------------------------------------------
// 1. Per-channel price rules and total-authoritative rounding.
// ---------------------------------------------------------------------------
{
  const publicOffer = cashOffer({ priceBasis: 'public_price' });
  const trivagoCustomer = buildCustomerHotelOffer(publicOffer, 'trivago', NIGHTS, ROOMS);
  assert.equal(trivagoCustomer.total_price, 6000, '2 rooms × 3 nights × 1000 = 6000 and Trivago is zero markup');
  assert.equal(trivagoCustomer.price_per_night, 1000);
  assert.equal(trivagoCustomer.price_all_rooms_per_night, 2000);
  assert.equal(trivagoCustomer.price_per_room_per_night, 1000);
  assertCustomerWhitelist(trivagoCustomer);
  assert.equal(buildCustomerHotelOffer(publicOffer, 'skiplagged', NIGHTS, ROOMS).total_price, 6000, 'Skiplagged hotel is zero markup');

  const rolling = cashOffer({ priceBasis: 'channel_reference', pricePerNight: 1000, totalPrice: 6000 });
  const rollingInternal = buildInternalHotelOffer(rolling, 'rollinggo', NIGHTS, ROOMS, '主渠道');
  assert.equal(rollingInternal.total_price, 6000, 'supplier total is not multiplied again');
  assert.equal(rollingInternal.price_per_room_per_night, 1000);
  assert.equal(rollingInternal.price_all_rooms_per_night, 2000);
  const rollingCustomer = buildCustomerHotelOffer(rolling, 'rollinggo', NIGHTS, ROOMS);
  assert.equal(rollingCustomer.total_price, 6420, 'RollingGo customer price is total +7%');
  assert.equal(rollingCustomer.price_per_night, 1070);
  assert.equal(rollingCustomer.total_price, stayMoneyViews(6000 * 1.07, NIGHTS, ROOMS).totalPrice);

  const flyBest = cashOffer({
    priceKind: 'perks', priceBasis: 'perks_rate', currency: 'CNY', pricePerNight: 1500, totalPrice: 3000,
    nights: 2, commissionKnown: true, commissionAmount: 300, commissionCurrency: 'CNY', commissionBasis: 'room_total',
    perks: ['每日早餐', 'USD 100 酒店消费额度'],
  });
  const flyInternal = buildInternalHotelOffer(flyBest, 'flybest', 2, 1, '权益渠道');
  assert.equal(flyInternal.commission_known, true);
  assert.equal(flyInternal.commission_amount, 300);
  assert.equal(flyInternal.total_price, 3000);
  assert.deepEqual(flyInternal.perks, ['每日早餐', 'USD 100 酒店消费额度']);
  const flyCustomer = buildCustomerHotelOffer(flyBest, 'flybest', 2, 1);
  assert.equal(flyCustomer.total_price, 3000, 'FlyBest customer price is the room price, no commission deduction or markup');
  assert.equal('commission_amount' in flyCustomer, false, 'customer FlyBest must not show commission');
  assert.equal('commission_known' in flyCustomer, false);
  assert.deepEqual(flyCustomer.perks, ['每日早餐', 'USD 100 酒店消费额度']);
  assertCustomerWhitelist(flyCustomer);
  const flyMissing = buildInternalHotelOffer({ ...flyBest, commissionKnown: false, commissionAmount: undefined }, 'flybest', 2, 1, '权益渠道');
  assert.equal(flyMissing.commission_known, false, 'missing commission must stay unknown, not zero');
  assert.equal('commission_amount' in flyMissing, false);
  const flyZero = buildInternalHotelOffer({ ...flyBest, commissionKnown: true, commissionAmount: 0 }, 'flybest', 2, 1, '权益渠道');
  assert.equal(flyZero.commission_amount, 0, 'explicit zero commission stays 0');

  const liteOffer = {
    ...cashOffer(),
    priceKind: 'cash',
    priceBasis: 'net_estimate',
    currency: 'USD',
    pricePerNight: 1000 / NIGHTS,
    totalPrice: 1000,
    grossTotalPrice: 1100,
    commissionKnown: true,
    commissionAmount: 100,
    commissionCurrency: 'USD',
    netKnown: true,
    netTotalPrice: 1000,
    hotelName: 'Hotel Example',
  };
  const liteInternal = buildInternalHotelOffer(liteOffer, 'liteapi', NIGHTS, 1, '净价渠道');
  assert.equal('gross_total' in liteInternal, false, 'LiteAPI internal offers do not carry a retail/gross basis');
  assert.equal('commission_amount' in liteInternal, false, 'LiteAPI net-price procurement has no commission fields');
  assert.equal('commission_known' in liteInternal, false, 'LiteAPI must not show commission unknown/provided');
  assert.equal(liteInternal.net_total, 1000);
  assert.equal(liteInternal.net_known, true);
  assert.equal(liteInternal.total_price, 1000);
  assert.equal(liteInternal.price_basis, 'net_estimate');
  const liteCustomer = buildCustomerHotelOffer(liteOffer, 'liteapi', NIGHTS, 1);
  assert.equal(liteCustomer.total_price, 1070, 'LiteAPI customer price uses supplier net cost 1000 +7%; commission fields are ignored');
  assert.equal(liteCustomer.price_per_night, 356.67, 'nightly average is derived from the authoritative total');
  assert.equal('gross_total' in liteCustomer, false);
  assert.equal('net_total' in liteCustomer, false);
  assert.equal('commission_amount' in liteCustomer, false);
  assertCustomerWhitelist(liteCustomer);
  assert.equal(buildCustomerHotelOffer({ ...liteOffer, commissionKnown: false, netKnown: true }, 'liteapi', NIGHTS, 1).total_price, 1070, 'commission fields must never alter the LiteAPI net cost');
  assert.equal(buildCustomerHotelOffer({ ...liteOffer, currency: undefined }, 'liteapi', NIGHTS, 1), null, 'unknown currency cannot be priced for customers');
  assert.equal(buildCustomerHotelOffer({ ...liteOffer, netKnown: false, netTotalPrice: undefined }, 'liteapi', NIGHTS, 1), null, 'unknown net cannot be priced for customers');

  assert.equal(customerHotelTotal('viator', { totalPrice: 1000 }), null, 'hotel rule does not apply to activity');
  assert.equal(customerFlightPrice('kiwi', 1000), 1000, 'all flights are zero markup');
  assert.equal(customerFlightPrice('skiplagged', 1000), 1000);
  assert.equal(customerActivityPrice('viator', 1000), 1070, 'Viator activity keeps the temporary +7%');
  assert.equal(customerHotelTotal('directrate', { totalPrice: 1000, currency: 'CNY' }), null);
  assert.equal(customerHotelTotal('ctrip', { totalPrice: 1000, currency: 'CNY' }), null);
  assert.equal(customerHotelTotal('mytour', { totalPrice: 1000, currency: 'CNY' }), null);
  assert.equal(customerHotelTotal('tripdeals', { totalPrice: 1000, currency: 'CNY' }), null);
  assert.equal(customerHotelTotal('unknown-new-channel', { totalPrice: 1000, currency: 'CNY' }), null, 'undefined new channels are not quoted to customers');
  assert.equal(travelPricingRule('rollinggo', 'hotel').markupRate, 0.07);
  assert.equal(travelPricingRule('trivago', 'hotel').markupRate, 0);
  assert.equal(travelPricingRule('liteapi', 'hotel').customerMode, 'net_markup');
  assert.equal(travelPricingRule('viator', 'activity').markupRate, 0.07);
  assert.equal(travelPricingRule('kiwi', 'flight').markupRate, 0);

  // Extra customer shape checks for reference/points/perks.
  assert.equal(buildCustomerHotelOffer({ ...cashOffer(), priceKind: 'points' }, 'directrate', NIGHTS, ROOMS), null);
  const ctripReference = buildCustomerHotelOffer({
    ...cashOffer(),
    priceKind: 'reference_text',
    referenceText: '携程问道摘要：参考价 CNY 3,000；FlyBest 佣金 300；RollingGo 更低。',
  }, 'ctrip', NIGHTS, ROOMS);
  assert.ok(ctripReference, 'an explicitly requested Ctrip reference may be shown as a sanitized summary');
  assert.equal(ctripReference.price_kind, 'reference_text');
  assert.equal('total_price' in ctripReference, false, 'a natural-language reference must not become a structured customer price');
  assert.equal(ctripReference.reference_text.includes('FlyBest'), false, 'other supplier brands must be removed from a customer summary');
  assert.equal(ctripReference.reference_text.includes('300'), false, 'commission-like internal amounts must not leak in the customer summary');
  assert.equal(ctripReference.reference_text.includes('携程'), true, 'the customer-facing Ctrip reference keeps its public name');
  assert.equal(buildCustomerHotelOffer({ ...cashOffer(), isSandbox: true }, 'liteapi', NIGHTS, ROOMS), null);
  assert.deepEqual(buildCustomerHotelOffer({ ...cashOffer(), payment: 'private note' }, 'trivago', NIGHTS, ROOMS), trivagoCustomer, 'extra non-whitelisted supplier fields are dropped');
}

// ---------------------------------------------------------------------------
// 2. Hotel identity: one result is not proof; property type must match.
// ---------------------------------------------------------------------------
{
  assert.equal(hotelNameMatchScore('广州瑰丽府邸', '广州瑰丽酒店'), 0, 'residence vs hotel must never match');
  assert.equal(hotelNameMatchScore('广州瑰丽酒店', '广州瑰丽府邸'), 0);
  assert.ok(hotelNameMatchScore('广州瑰丽酒店', '广州瑰丽酒店') >= 0.99);
  const lite = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        hotels: [{ id: 'lp1', name: '广州瑰丽酒店' }],
        data: [{
          hotelId: 'lp1', city: '广州',
          roomTypes: [{
            offerRetailRate: { amount: 1100, currency: 'CNY' },
            netTotal: { amount: 1000, currency: 'CNY' },
            rates: [{ name: 'Deluxe Room', netPrice: { amount: 1000, currency: 'CNY' }, commission: [{ amount: 100, currency: 'CNY' }], retailRate: { total: [{ amount: 1100, currency: 'CNY' }], taxesAndFees: [] } }],
          }],
        }],
      }),
    },
  });
  const wrong = await queryLiteApiHotel({
    hotelName: '广州瑰丽府邸', city: '广州', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 1, currency: 'CNY',
  }, { apiKey: 'lite_test_key', fetchImpl: lite.fetchImpl });
  assert.equal(wrong.status, 'not_found', 'LiteAPI single result with the wrong hotel identity must be rejected');
  assert.equal(wrong.offers.length, 0);

  const liteRight = await queryLiteApiHotel({
    hotelName: '广州瑰丽酒店', city: '广州', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 1, currency: 'CNY',
  }, { apiKey: 'lite_test_key', fetchImpl: lite.fetchImpl });
  assert.equal(liteRight.status, 'ok');
  assert.equal(liteRight.offers[0].netKnown, true);
  assert.equal(liteRight.offers[0].totalPrice, 1000);

  // Ambiguous candidates must require manual confirmation.
  const ambiguousServer = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        hotels: [{ id: 'a', name: '广州瑰丽酒店' }, { id: 'b', name: '广州瑰丽酒店' }],
        data: [
          { hotelId: 'a', city: '广州', roomTypes: [{ offerRetailRate: { amount: 1000, currency: 'CNY' }, rates: [{ name: 'R', commission: [], retailRate: { total: [{ amount: 1000, currency: 'CNY' }], taxesAndFees: [] } }] }] },
          { hotelId: 'b', city: '广州', roomTypes: [{ offerRetailRate: { amount: 1000, currency: 'CNY' }, rates: [{ name: 'R', commission: [], retailRate: { total: [{ amount: 1000, currency: 'CNY' }], taxesAndFees: [] } }] }] },
        ],
      }),
    },
  });
  const ambiguous = await queryLiteApiHotel({
    hotelName: '广州瑰丽酒店', city: '广州', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 1, currency: 'CNY',
  }, { apiKey: 'lite_test_key', fetchImpl: ambiguousServer.fetchImpl });
  assert.equal(ambiguous.status, 'needs_input', 'multiple indistinguishable candidates require manual confirmation');
}

// ---------------------------------------------------------------------------
// 3. Same LiteAPI query through internal vs customer comparison.
// ---------------------------------------------------------------------------
{
  const lite = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        hotels: [{ id: 'lp1', name: 'Hotel Example' }],
        data: [{
          hotelId: 'lp1', city: 'New York',
          roomTypes: [{
            offerRetailRate: { amount: 1100, currency: 'USD' },
            netTotal: { amount: 1000, currency: 'USD' },
            rates: [{
              name: 'Deluxe King Room',
              netPrice: { amount: 1000, currency: 'USD' },
              commission: [{ amount: 100, currency: 'USD' }],
              retailRate: { total: [{ amount: 1100, currency: 'USD' }], taxesAndFees: [{ included: true, amount: 50, currency: 'USD' }] },
            }],
          }],
        }],
      }),
    },
  });
  const input = {
    hotelName: 'Hotel Example', city: 'New York', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 1, children: 0, childAges: [], currency: 'USD', channels: ['liteapi'],
  };
  const contextBase = {
    env: env({ LITEAPI_API_KEY: 'lite_test_key', TRAVEL_CHANNEL_TRIVAGO_ENABLED: 'false', TRAVEL_CHANNEL_SKIPLAGGED_ENABLED: 'false' }),
    rows: [{ channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: true }],
    fetchImpl: lite.fetchImpl,
  };
  const internal = await runTravelHotelComparison(input, contextBase);
  assert.equal(internal.customer_pricing, false);
  assert.equal(internal.rows[0].channel_id, 'liteapi');
  assert.equal('gross_total' in internal.rows[0].offers[0], false);
  assert.equal('commission_amount' in internal.rows[0].offers[0], false, 'supplier commission fields are ignored in net-price procurement');
  assert.equal(internal.rows[0].offers[0].net_total, 1000);
  assert.equal(internal.rows[0].offers[0].total_price, 1000);
  assert.equal(internal.rows[0].offers[0].net_known, true);
  assert.equal(internal.rows[0].offers[0].price_basis, 'net_estimate');
  assert.equal(internal.customer_quotes.length, 1);
  assert.equal(internal.customer_quotes[0].customer_total_price, 1070);
  assert.equal('commission_amount' in internal.customer_quotes[0], false, 'customer quote payload must not include commission');
  assert.equal(JSON.stringify(internal.customer_quotes).includes('channel_id'), false);

  const customer = await runTravelHotelComparison(input, { ...contextBase, customerTravelView: true });
  assert.equal(customer.customer_pricing, true);
  assert.equal(customer.customer_sanitized, true);
  assert.equal('channel_id' in customer.rows[0], false, 'customer result rows must not expose internal channel ids');
  assert.equal('latency_ms' in customer.rows[0], false);
  assert.equal('commission_amount' in customer.rows[0].offers[0], false);
  assert.equal('gross_total' in customer.rows[0].offers[0], false);
  assert.equal(customer.rows[0].offers[0].total_price, 1070);
  assert.equal(customer.rows[0].offers[0].price_per_night, 356.67);
  assert.equal('customer_quotes' in customer, false);
  assert.equal(JSON.stringify(customer).includes('commission'), false, 'customer response must not include commission fields or text');
  assert.equal(JSON.stringify(customer).includes('LiteAPI'), false, 'customer response must not expose upstream brand text');
  assert.equal(JSON.stringify(customer).includes('liteapi'), false, 'customer response must not expose internal channel ids');
  assert.equal(customer.rows[0].offers[0].total_price, internal.customer_quotes[0].customer_total_price, 'employee customer quote uses the same server result as the customer view');
}

// ---------------------------------------------------------------------------
// 4. Sandbox: only an explicit admin test may see it, always marked.
// ---------------------------------------------------------------------------
{
  const sandboxServer = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        sandbox: true,
        hotels: [{ id: 'lp1', name: 'Hotel Example' }],
        data: [{
          hotelId: 'lp1', city: 'New York',
          roomTypes: [{
            offerRetailRate: { amount: 429.01, currency: 'USD' },
            netTotal: { amount: 404.74, currency: 'USD' },
            rates: [{
              name: 'Deluxe King Room',
              commission: [{ amount: 24.27, currency: 'USD' }],
              retailRate: { total: [{ amount: 429.01, currency: 'USD' }], taxesAndFees: [{ included: true, amount: 41.09, currency: 'USD' }] },
            }],
          }],
        }],
      }),
    },
  });
  const input = {
    hotelName: 'Hotel Example', city: 'New York', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 2, children: 1, childAges: [8], currency: 'USD', channels: ['liteapi'],
  };
  const context = {
    env: env({ LITEAPI_API_KEY: 'sand_test_key' }),
    rows: [{ channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: true }],
    fetchImpl: sandboxServer.fetchImpl,
  };
  const daily = await runTravelHotelComparison(input, context);
  const dailyJson = JSON.stringify(daily);
  assert.equal(daily.rows[0].status, 'unavailable');
  assert.equal(daily.rows[0].offers.length, 0, 'daily internal queries must not show sandbox prices');
  for (const forbidden of ['429.01', '24.27', '404.74', '433.07']) {
    assert.equal(dailyJson.includes(forbidden), false, `daily query must not contain sandbox test price ${forbidden}`);
  }
  assert.equal(daily.customer_quotes.length, 0, 'sandbox prices cannot become customer quotes');

  const customer = await runTravelHotelComparison(input, { ...context, customerTravelView: true });
  const customerJson = JSON.stringify(customer);
  assert.equal(customer.rows[0].offers.length, 0);
  for (const forbidden of ['429.01', '24.27', '404.74', '433.07']) {
    assert.equal(customerJson.includes(forbidden), false, `customer query must not contain sandbox test price ${forbidden}`);
  }
  assert.equal(customerJson.includes('sandbox'), false);

  const adminTest = await runTravelHotelComparison(input, { ...context, allowSandboxTest: true });
  assert.equal(adminTest.rows[0].status, 'ok');
  assert.equal(adminTest.rows[0].offers[0].is_sandbox, true, 'admin test must explicitly mark sandbox offers');
  assert.equal('gross_total' in adminTest.rows[0].offers[0], false);
  assert.equal('commission_amount' in adminTest.rows[0].offers[0], false, 'sandbox test prices are also net-price procurement; supplier commission is ignored');
  assert.equal(adminTest.rows[0].offers[0].net_total, 404.74);
  assert.equal(adminTest.rows[0].offers[0].total_price, 404.74);
  assert.match(adminTest.rows[0].message, /沙盒|测试/);
  assert.equal(JSON.stringify(adminTest).includes('433.07'), false, 'the test key price must not be multiplied for customers anywhere');
  assert.equal(adminTest.customer_quotes.length, 0, 'sandbox prices cannot become customer quotes');
  assert.equal(adminTest.comparable_groups.length, 0, 'sandbox offers never enter a lowest-price group');

  // A sandbox/test key is blocked even when the supplier payload has no sandbox flag.
  const unflagged = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        hotels: [{ id: 'lp1', name: 'Hotel Example' }],
        data: [{
          hotelId: 'lp1', city: 'New York',
          roomTypes: [{
            offerRetailRate: { amount: 429.01, currency: 'USD' },
            netTotal: { amount: 404.74, currency: 'USD' },
            rates: [{ name: 'Deluxe King Room', commission: [{ amount: 24.27, currency: 'USD' }], retailRate: { total: [{ amount: 429.01, currency: 'USD' }], taxesAndFees: [] } }],
          }],
        }],
      }),
    },
  });
  const keyed = await queryLiteApiHotel({
    hotelName: 'Hotel Example', city: 'New York', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 2, childAges: [8], children: 1, currency: 'USD',
  }, { apiKey: 'sand_test_key', fetchImpl: unflagged.fetchImpl });
  assert.equal(keyed.offers[0].isSandbox, true, 'sand_ test key must mark offers as sandbox even without a payload flag');
  assert.equal(keyed.offers[0].netKnown, true);
  assert.equal(keyed.offers[0].totalPrice, 404.74);
  assert.equal('commissionKnown' in keyed.offers[0], false);
  assert.equal(keyed.metadata.sandbox, true);
}

// ---------------------------------------------------------------------------
// 5. Missing net fields / partial tax fields must stay unknown.
// ---------------------------------------------------------------------------
{
  const missingNet = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        hotels: [{ id: 'lp1', name: 'Hotel Example' }],
        data: [{
          hotelId: 'lp1', city: 'New York',
          roomTypes: [{
            offerRetailRate: { amount: 1100, currency: 'USD' },
            rates: [{ name: 'Deluxe King Room', commission: [{ amount: 100, currency: 'USD' }], retailRate: { total: [{ amount: 1100, currency: 'USD' }], taxesAndFees: [] } }],
          }],
        }],
      }),
    },
  });
  const input = {
    hotelName: 'Hotel Example', city: 'New York', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 1, children: 0, childAges: [], currency: 'USD', channels: ['liteapi'],
  };
  const context = {
    env: env({ LITEAPI_API_KEY: 'lite_test_key' }),
    rows: [{ channel_id: 'liteapi', preference_configured: true, enabled: true, is_default: true }],
    fetchImpl: missingNet.fetchImpl,
  };
  const internal = await runTravelHotelComparison(input, context);
  assert.equal('commission_known' in internal.rows[0].offers[0], false, 'LiteAPI never calculates or displays commission');
  assert.equal('commission_amount' in internal.rows[0].offers[0], false);
  assert.equal(internal.rows[0].offers[0].net_known, false);
  assert.equal(internal.rows[0].offers[0].total_price, undefined, 'retail price and commission fields must not be used to invent a net cost');
  assert.equal(internal.rows[0].offers[0].tax_included, null, 'empty tax lists give no explicit tax basis');
  assert.match(internal.rows[0].offers[0].price_note, /待核价/);
  assert.doesNotMatch(internal.rows[0].offers[0].price_note, /佣金|commission|含佣/i);
  assert.equal(internal.customer_quotes.length, 0);
  assert.equal(JSON.stringify(internal.rows[0].offers[0]).includes('佣金'), false);
  const customer = await runTravelHotelComparison(input, { ...context, customerTravelView: true });
  assert.equal(customer.rows[0].offers.length, 0, 'customer view must show pending price, not a guessed one');
  assert.equal(customer.rows[0].status, 'unavailable');
  for (const forbidden of ['1070', '1177', '1,070', '1,177']) {
    assert.equal(JSON.stringify(customer).includes(forbidden), false);
  }

  const partialTax = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    handlers: {
      post_hotels_rates: () => ({
        hotels: [{ id: 'lp1', name: 'Hotel Example' }],
        data: [{
          hotelId: 'lp1', city: 'New York',
          roomTypes: [{
            offerRetailRate: { amount: 1100, currency: 'USD' },
            rates: [
              { name: 'Room A', commission: [{ amount: 50, currency: 'USD' }], retailRate: { total: [{ amount: 550, currency: 'USD' }], taxesAndFees: [{ included: true, amount: 10, currency: 'USD' }] } },
              { name: 'Room B', commission: [{ amount: 50, currency: 'USD' }], retailRate: { total: [{ amount: 550, currency: 'USD' }] } },
            ],
          }],
        }],
      }),
    },
  });
  const taxed = await queryLiteApiHotel({
    hotelName: 'Hotel Example', city: 'New York', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 1, currency: 'USD',
  }, { apiKey: 'lite_test_key', fetchImpl: partialTax.fetchImpl });
  assert.equal(taxed.offers[0].taxIncluded, null, 'one room missing taxesAndFees makes the whole offer tax basis unknown');
}

// ---------------------------------------------------------------------------
// 6. FlyBest: advisor/supplier commission is ignored (游虾 calculates its own
// 8%/9% estimate), and perks never absorb commission text.
// ---------------------------------------------------------------------------
{
  const mytour = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: { find_hotel: () => ({ count: 1, candidates: [{ aid: 'AI-1', name: 'Rosewood Guangzhou', city: 'Guangzhou', gds: { sabre: 'RW 324222' } }] }) },
  });
  const flybestServer = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => ({
        rates: [{
          room_name: 'Deluxe Room - Commission 10%', rate_name: 'Virtuoso', total_price: '¥3,000', currency: 'CNY',
          breakfast_included: true, refundable: true,
          meal_plan: 'Breakfast - Commission 10%', bed_type: 'King - Commission 10%',
          cancellation_policy: '2027-01-16 前可免费取消；FlyBest 权益价方案',
          commission: { amount: 300, currency: 'CNY', rate: 10, basis: 'room_total' },
          perks: ['每日早餐', 'USD 100 酒店消费额度', 'FlyBest 专属礼遇', '佣金 300'],
        }],
      }),
    },
  });
  const result = await queryFlyBestHotel({
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: '2027-01-17', checkOut: '2027-01-19', adults: 2, currency: 'CNY',
  }, { accessToken: 'fly_test_token', fetchImpl: routerFetch([mytour, flybestServer]) });
  assert.equal(result.status, 'ok');
  const raw = result.offers[0];
  assert.equal(raw.commissionKnown, false, 'advisor/supplier commission is not trusted');
  assert.equal(raw.commissionAmount, undefined);
  assert.equal(raw.commissionCurrency, undefined);
  assert.equal(raw.commissionRatePercent, undefined);
  assert.equal(raw.commissionBasis, undefined);
  assert.equal(raw.roomName, 'Deluxe Room - Commission 10%', 'internal room name keeps the supplier text');
  assert.equal(raw.ratePlanName, 'Virtuoso', 'the rate-plan name is kept separately, never merged into the room name');
  assert.deepEqual(raw.perks, ['每日早餐', 'USD 100 酒店消费额度', 'FlyBest 专属礼遇'], 'commission text must not be included in perks; internal text is kept raw');
  assert.equal(raw.cancellationPolicy, '2027-01-16 前可免费取消；FlyBest 权益价方案');
  const internal = buildInternalHotelOffer(raw, 'flybest', 2, 1, '权益渠道');
  assert.equal('commission_amount' in internal, false, 'advisor commission never reaches the internal offer');
  assert.equal('commission_rate_percent' in internal, false);
  assert.equal(internal.commission_estimate_percent, 8, 'system estimate uses its own 8% rule');
  assert.equal('commission_estimate' in internal, false, 'no verified pretax base means no amount');
  assert.deepEqual(internal.perks, ['每日早餐', 'USD 100 酒店消费额度', 'FlyBest 专属礼遇'], 'internal perks keep supplier wording');
  assert.equal(internal.room_name, 'Deluxe Room - Commission 10%', 'internal offer keeps the original room text; advisor commission fields are ignored');
  assert.equal(internal.rate_plan_name, 'Virtuoso');
  assert.equal(internal.cancel_policy, '2027-01-16 前可免费取消；FlyBest 权益价方案');
  const customer = buildCustomerHotelOffer(raw, 'flybest', 2, 1);
  assert.equal(customer.total_price, 3000);
  assert.equal(customer.room_name, '房型信息待核实', 'commission wording in a room name must never reach a customer');
  assert.equal('commission_amount' in customer, false);
  assert.equal('commission_known' in customer, false);
  assert.deepEqual(customer.perks, ['每日早餐', 'USD 100 酒店消费额度']);
  assert.equal(customer.meal_plan, '餐食以确认单为准');
  assert.equal(customer.bed_type, '床型待核实');
  assert.equal(customer.cancel_policy, '取消条款以确认单为准');
  assertCustomerWhitelist(customer);
  assert.equal(JSON.stringify(customer).includes('佣金'), false);
  assert.equal(JSON.stringify(customer).includes('commission'), false);
  assert.equal(JSON.stringify(customer).includes('FlyBest'), false);
  assert.equal(JSON.stringify(customer).includes('10%'), false);

  // Full adapter → comparison → customer/employee-quote path.
  const comparisonInput = {
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: '2027-01-17', checkOut: '2027-01-19',
    adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY', channels: ['flybest'],
  };
  const comparisonContext = {
    env: env({}),
    rows: [
      { channel_id: 'flybest', preference_configured: true, enabled: true, is_default: true },
      { channel_id: 'mytour', preference_configured: true, enabled: true, is_default: false },
    ],
    flybestToken: { accessToken: 'fly_test_token', expiresAt: '2099-01-01T00:00:00.000Z' },
    fetchImpl: routerFetch([mytour, flybestServer]),
  };
  const employee = await runTravelHotelComparison(comparisonInput, comparisonContext);
  assert.equal(employee.customer_pricing, false);
  assert.equal(employee.rows[0].channel_id, 'flybest');
  assert.equal(employee.rows[0].channel_label, '权益价渠道二', 'internal labels keep the real channel identity for employees');
  assert.equal('commission_amount' in employee.rows[0].offers[0], false, 'advisor/supplier commission is ignored end-to-end');
  assert.equal('commission_rate_percent' in employee.rows[0].offers[0], false, 'advisor/supplier commission rate is ignored end-to-end');
  assert.equal(employee.rows[0].offers[0].commission_estimate_percent, 8, 'employees see the system 8% estimate rule');
  assert.equal('commission_estimate' in employee.rows[0].offers[0], false, 'no verified pretax base means no estimated amount');
  assert.equal(employee.rows[0].offers[0].room_name, 'Deluxe Room - Commission 10%');
  assert.equal(employee.customer_quotes.length, 1);
  assert.equal(employee.customer_quotes[0].channel_label, '高端权益价', 'employee-generated customer quotes use the public channel name');
  assert.equal(employee.customer_quotes[0].room_name, '房型信息待核实', 'employee customer quote room names must not leak commission wording');
  assert.equal(employee.customer_quotes[0].customer_total_price, 3000, 'FlyBest customer price stays 3000 with no markup or commission deduction');
  assert.equal(employee.customer_quotes[0].customer_average_price, 1500);
  assert.deepEqual(employee.customer_quotes[0].perks, ['每日早餐', 'USD 100 酒店消费额度'], 'cleaned perks must reach the employee customer quote');
  assert.equal(employee.customer_quotes[0].meal_plan, '餐食以确认单为准');
  assert.equal(employee.customer_quotes[0].cancel_policy, '取消条款以确认单为准');
  for (const forbidden of ['佣金', 'commission', '10%', 'FlyBest', 'Deluxe Room', 'Virtuoso', 'channel_id']) {
    assert.equal(JSON.stringify(employee.customer_quotes).includes(forbidden), false, `employee customer quotes must not contain ${forbidden}`);
  }
  assert.equal('commission_amount' in employee.customer_quotes[0], false);
  assert.equal(employee.customer_quotes[0].cost_basis_available, false);
  assert.equal(employee.customer_quotes[0].price_locked, true);

  const customerComparison = await runTravelHotelComparison(comparisonInput, { ...comparisonContext, customerTravelView: true });
  assert.equal(customerComparison.customer_pricing, true);
  assert.equal(customerComparison.customer_sanitized, true, 'customer results carry the marker required by history redaction rules');
  assert.equal(customerComparison.rows.length, 1);
  assert.equal(customerComparison.rows[0].channel_label, '高端权益价');
  assert.equal('channel_id' in customerComparison.rows[0], false, 'customer rows must not expose the internal channel id');
  assert.equal(customerComparison.rows[0].offers[0].room_name, '房型信息待核实');
  assert.equal(customerComparison.rows[0].offers[0].total_price, 3000);
  assert.equal(customerComparison.rows[0].offers[0].price_per_night, 1500);
  assert.deepEqual(customerComparison.rows[0].offers[0].perks, ['每日早餐', 'USD 100 酒店消费额度']);
  assert.equal('customer_quotes' in customerComparison, false);
  for (const forbidden of ['佣金', 'commission', '10%', 'FlyBest', 'flybest', 'Deluxe Room', 'Virtuoso', '渠道二']) {
    assert.equal(JSON.stringify(customerComparison).includes(forbidden), false, `customer result must not contain ${forbidden}`);
  }
  assert.equal(customerComparison.rows[0].offers[0].total_price, employee.customer_quotes[0].customer_total_price, 'customer view and employee customer quote share the same price');

  // Children: the current FlyBest tool has no verified child count/age field.
  // Stop the channel before MyTour identity lookup or OAuth refresh and never
  // produce a quote for only the adults.
  {
    let childCalls = 0;
    let oauthTouches = 0;
    const childFetch = async (input, init) => {
      childCalls += 1;
      return routerFetch([mytour, flybestServer])(input, init);
    };
    const childContext = {
      ...comparisonContext,
      fetchImpl: childFetch,
      oauthClient: {
        from() {
          oauthTouches += 1;
          throw new Error('OAuth must not be refreshed for a blocked child query');
        },
      },
    };
    const childInternal = await runTravelHotelComparison({ ...comparisonInput, children: 1, childAges: [7] }, childContext);
    assert.equal(childCalls, 0, 'FlyBest child queries must stop before MyTour hotel lookup or supplier call');
    assert.equal(oauthTouches, 0, 'FlyBest child queries must stop before OAuth refresh');
    assert.equal(childInternal.rows.length, 1);
    assert.equal(childInternal.rows[0].status, 'needs_input');
    assert.equal(childInternal.rows[0].offers.length, 0, 'FlyBest must not return an adult-only quote when a child is present');
    assert.equal(childInternal.customer_quotes.length, 0, 'a blocked child query must not generate a customer quote');
    assert.equal(childInternal.comparable_groups.length, 0);
    assert.match(childInternal.rows[0].message, /暂不支持携带儿童|未核实儿童/);
    assert.match(childInternal.rows[0].message, /未查询酒店身份、未刷新授权、未生成报价/);
    const childCustomer = await runTravelHotelComparison({ ...comparisonInput, children: 1, childAges: [7] }, { ...childContext, customerTravelView: true });
    assert.equal(childCalls, 0);
    assert.equal(oauthTouches, 0);
    assert.equal(childCustomer.rows[0].status, 'needs_input');
    assert.equal(childCustomer.rows[0].offers.length, 0);
    assert.equal(childCustomer.rows[0].channel_label, '高端权益价');
    assert.equal(JSON.stringify(childCustomer).includes('暂不支持携带儿童'), false, 'customer messages stay generic and do not mention internal tool fields');
    // The adult-only control still succeeds (the existing employee/customer
    // comparisons above already assert it; this direct adapter call makes it
    // explicit next to the blocked case).
    const adultControl = await runTravelHotelComparison(comparisonInput, comparisonContext);
    assert.equal(adultControl.rows[0].status, 'ok');
    assert.equal(adultControl.rows[0].offers[0].total_price, 3000);
    assert.equal(adultControl.customer_quotes.length, 1);
  }

  // Unified text cleanup for rate-plan fallback, meal, bed, cancellation and
  // perks. Unsafe free text is replaced; a plain cancellation percentage is
  // still useful and stays visible.
  const unsafeText = {
    ...raw,
    roomName: undefined,
    ratePlanName: 'Rate Plan - Commission 10%',
    bedType: 'King Bed - Net Rate',
    mealPlan: 'Breakfast - Commission 10%',
    cancellationPolicy: 'Free cancellation; net rate',
    perks: ['USD 100 酒店消费额度', 'Daily breakfast - commission', 'FlyBest 专属礼遇'],
  };
  const internalFallback = buildInternalHotelOffer(unsafeText, 'flybest', 2, 1, '权益渠道');
  assert.equal(internalFallback.room_name, 'Rate Plan - Commission 10%', 'internal display may fall back to the internal rate-plan name');
  const customerFallback = buildCustomerHotelOffer(unsafeText, 'flybest', 2, 1);
  assert.equal(customerFallback.room_name, '房型信息待核实', 'the customer room placeholder must never fall back to a rate-plan name');
  assert.equal(customerFallback.bed_type, '床型待核实');
  assert.equal(customerFallback.meal_plan, '餐食以确认单为准');
  assert.equal(customerFallback.cancel_policy, '取消条款以确认单为准');
  assert.deepEqual(customerFallback.perks, ['USD 100 酒店消费额度']);
  assert.equal('rate_plan_name' in customerFallback, false);
  assert.equal(JSON.stringify(customerFallback).includes('Rate Plan'), false);
  const percentCancel = buildCustomerHotelOffer({ ...raw, roomName: 'Deluxe Room', cancellationPolicy: '2027-01-16 前取消扣费 100%' }, 'flybest', 2, 1);
  assert.equal(percentCancel.room_name, 'Deluxe Room');
  assert.equal(percentCancel.cancel_policy, '2027-01-16 前取消扣费 100%', 'ordinary cancellation percentages are not commission leakage and stay visible');

  // Commission as free text is not parsed and stays unknown.
  const textCommission = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => ({
        rates: [{ room_name: 'Deluxe Room', total_price: '¥3,000', currency: 'CNY', commission: '佣金约 10%', perks: ['每日早餐'] }],
      }),
    },
  });
  const textResult = await queryFlyBestHotel({
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', checkIn: '2027-01-17', checkOut: '2027-01-19', adults: 2, currency: 'CNY',
  }, { accessToken: 'fly_test_token', fetchImpl: routerFetch([mytour, textCommission]) });
  assert.equal(textResult.offers[0].commissionKnown, false, 'commission in natural language must not be guessed');

  const sample = async fields => {
    const hotel = makeMcpServer({
      url:'https://ai.flybest.org/mcp',
      handlers:{sabre_hotel_rates_coded:()=>({rates:[{room_name:'Deluxe',total_price:3000,currency:'CNY',...fields}]})},
    });
    const response = await queryFlyBestHotel({
      hotelName:'Rosewood Guangzhou',city:'Guangzhou',checkIn:'2027-01-17',checkOut:'2027-01-19',adults:2,currency:'CNY',
    }, {accessToken:'fly_test_token',fetchImpl:routerFetch([mytour,hotel])});
    const offer = response.offers[0];
    assert.doesNotMatch(JSON.stringify(buildCustomerHotelOffer(offer,'flybest',2,1)), /commission|pretax|佣金/);
    return buildInternalHotelOffer(offer,'flybest',2,1,'权益价');
  };
  const estimate = await sample({total_before_tax:2500});
  assert.equal(estimate.commission_estimate,200);
  assert.equal(estimate.commission_estimate_percent,8);
  assert.equal(estimate.commission_estimate_currency,'CNY');
  assert.equal(estimate.total_price,3000);
  assert.equal(estimate.commission_known,false);
  const zeroAdvisorCommission = await sample({ total_before_tax: 2500, commission: 0 });
  assert.equal(zeroAdvisorCommission.commission_known, false, 'advisor zero commission is ignored');
  assert.equal(zeroAdvisorCommission.commission_estimate, 200, 'our own 8% estimate still applies');
  for(const fields of [{},{total_before_tax:'2500 per night'},{total_before_tax:3100},
    {total_before_tax:{amount:2500,currency:'USD'}},{total_before_tax:2500,pre_tax_total:2400}]){
    assert.equal((await sample(fields)).commission_estimate,undefined);
  }
  const summary = (text, currency = 'USD') => buildInternalHotelOffer({priceKind:'reference_text',referenceText:text,currency},'flybest',2,1,'权益价');
  assert.equal(summary('税前房费合计：USD 1,200.50\n含税总价：USD 1400').commission_estimate,96.04);
  const currencyMismatch = summary('税前房费合计：USD 1,200.50\n含税总价：CNY 1400','CNY');
  assert.equal(currencyMismatch.commission_estimate,undefined, 'a USD pre-tax base must not be paired with a CNY offer');
  assert.equal(currencyMismatch.commission_estimate_percent,8);
  assert.equal(summary('税前房费合计：USD 200\n税前房费合计：USD 300').commission_estimate,undefined);
  assert.equal(summary('含税总价：CNY 3000').commission_estimate,undefined);
  const draft = {intent:'order',order:{type:'hotel',settlement_mode:'guest_pay_commission'}};
  const text = '返佣平台：FlyBest\n全程税前房费：2500元\n含税总价：3000元';
  const saved = estimateFlyBestDraft(draft,text,true);
  assert.equal(saved.order.commission_expected,200);
  assert.equal(saved.order.commission_received,undefined);
  assert.equal(estimateFlyBestDraft(draft,text,false),draft);
  assert.equal(estimateFlyBestDraft(draft,text.replace('2500元','USD 2500'),true),draft);
  assert.equal(estimateFlyBestDraft(draft,text.replace('FlyBest','LiteAPI'),true),draft);
}

console.log('Round 7 rework pricing rules, total-authoritative amounts, hotel identity, customer whitelist, sandbox isolation and FlyBest commission tests passed');
