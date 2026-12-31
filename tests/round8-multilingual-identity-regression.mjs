import assert from 'node:assert/strict';
import {
  bestHotelNameMatchScore,
  hotelNameMatchScore,
  pickSupplierHotelName,
} from '../supabase/functions/ai-accounting/travel-adapter-common.ts';
import {
  findConfirmedHotelProfile,
  runTravelHotelComparison,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import {
  querySkiplaggedHotel,
  queryTrivagoHotel,
} from '../supabase/functions/ai-accounting/travel-keyless-providers.ts';
import {
  queryFlyBestHotel,
  queryLiteApiHotel,
} from '../supabase/functions/ai-accounting/travel-keyed-providers.ts';
import { travelBreakfastCount } from '../supabase/functions/ai-accounting/travel-room-match.ts';
import { makeMcpServer, routerFetch, textPayload } from './support/mcp-fake.mjs';

const DATE_IN = '2027-03-15';
const DATE_OUT = '2027-03-17';
const env = values => name => values[name];

// The same hotel is saved under two match keys ("广州瑰丽" and "广州瑰丽酒店").
const rosewoodAlias = {
  city: '广州', hotelName: '广州瑰丽酒店', hotelNameEn: 'Rosewood Guangzhou', providerId: '1085956',
  pointsEligibility: 'unknown', perksEligibility: 'unknown',
};
const rosewoodExact = {
  ...rosewoodAlias,
  hotelName: '广州瑰丽酒店', hotelNameEn: 'Rosewood Guangzhou',
};

// Duplicate alias rows of one physical hotel collapse into one profile, even
// when the tool supplies an English city while the profile stores 广州.
{
  const profile = findConfirmedHotelProfile(
    { hotelName: '广州瑰丽酒店', city: 'Guangzhou' },
    [rosewoodAlias, rosewoodExact],
  );
  assert.ok(profile, 'two alias rows for the same provider hotel must not become "ambiguous"');
  assert.equal(profile.hotelNameEn, 'Rosewood Guangzhou');
  assert.equal(profile.providerId, '1085956');
  assert.equal(profile.city, '广州');
  assert.equal(profile.pointsEligibility, 'unknown');
  assert.equal(profile.perksEligibility, 'unknown');

  const englishQuery = findConfirmedHotelProfile(
    { hotelName: 'Rosewood Guangzhou', city: 'Guangzhou' },
    [rosewoodAlias],
  );
  assert.ok(englishQuery, 'English name + English city must find the Chinese-saved profile');

  const verifiedAliasRow = findConfirmedHotelProfile(
    { hotelName: '广州瑰丽酒店', city: 'Guangzhou' },
    [
      rosewoodAlias,
      {
        ...rosewoodExact,
        perksEligibility: 'confirmed',
        eligibilityVerifiedAt: '2027-01-01T00:00:00.000Z',
      },
    ],
  );
  assert.ok(verifiedAliasRow);
  assert.equal(verifiedAliasRow.perksEligibility, 'confirmed', 'eligibility is a hotel-level property across alias rows');
  assert.equal(verifiedAliasRow.eligibilityVerifiedAt, '2027-01-01T00:00:00.000Z');
  assert.equal(verifiedAliasRow.pointsEligibility, 'unknown');

  assert.equal(
    findConfirmedHotelProfile(
      { hotelName: '广州瑰丽酒店', city: 'Guangzhou' },
      [rosewoodAlias, { ...rosewoodExact, providerId: '999999' }],
    ),
    undefined,
    'different provider hotels with the same name must never be merged',
  );
  assert.equal(
    findConfirmedHotelProfile(
      { hotelName: '广州瑰丽酒店', city: 'Guangzhou' },
      [
        { ...rosewoodAlias, providerId: undefined },
        { ...rosewoodExact, providerId: undefined, city: '上海' },
      ],
    ),
    undefined,
    'same-name rows in different cities must never be merged',
  );
  assert.equal(
    findConfirmedHotelProfile(
      { hotelName: '广州瑰丽酒店', city: 'Shenzhen' },
      [rosewoodAlias],
    ),
    undefined,
    'an unrelated city must not be accepted merely because the Chinese name contains 广州',
  );
}

// Cross-language helpers.
{
  assert.equal(pickSupplierHotelName('广州瑰丽酒店', ['Rosewood Guangzhou']), 'Rosewood Guangzhou');
  assert.equal(pickSupplierHotelName('Rosewood Guangzhou', ['广州瑰丽酒店']), 'Rosewood Guangzhou');
  assert.equal(bestHotelNameMatchScore('广州瑰丽酒店', 'Rosewood Guangzhou', ['Rosewood Guangzhou']), 1);
  assert.equal(hotelNameMatchScore('广州瑰丽府邸', '广州瑰丽酒店'), 0, 'residence vs hotel type must not match');
}

// Full comparison path: Chinese query, merged profile -> Trivago is searched in English and matched.
{
  const trivago = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: {
      'trivago-accommodation-search': (args) => {
        assert.equal(args.query, 'Rosewood Guangzhou', 'the English profile name should be used for an international supplier');
        return {
          accommodations: [{
            accommodation_id: '100-1',
            accommodation_name: 'Rosewood Guangzhou',
            country_city: 'Guangzhou, China',
            deals: [{
              advertiser: 'Trip.com', price_per_night: '¥1000', price_per_stay: '¥2000', currency: 'CNY',
              deal_url: 'https://www.trivago.com/deal/example', price_attributes: [],
            }],
          }],
        };
      },
    },
  });
  const result = await runTravelHotelComparison({
    hotelName: '广州瑰丽酒店', city: 'Guangzhou', checkIn: DATE_IN, checkOut: DATE_OUT,
    adults: 2, rooms: 1, currency: 'CNY', channels: ['trivago'],
  }, {
    env: env({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo_synthetic_key' }),
    rows: [{ channel_id: 'trivago', preference_configured: true, enabled: true, is_default: true }],
    confirmedHotelProfiles: [rosewoodAlias, rosewoodExact],
    fetchImpl: trivago.fetchImpl,
  });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].status, 'ok');
  assert.equal(result.rows[0].offers.length, 1);
  assert.equal(result.rows[0].offers[0].price_per_night, 1000);
}

// Trivago and Skiplagged accept explicit aliases too (used when a call is constructed directly).
{
  const trivago = makeMcpServer({
    url: 'https://mcp.trivago.com/mcp',
    handlers: { 'trivago-accommodation-search': () => ({
      accommodations: [{
        accommodation_id: '100-1', accommodation_name: 'Rosewood Guangzhou', country_city: 'Guangzhou, China',
        deals: [{ advertiser: 'Trip.com', price_per_night: '¥1000', price_per_stay: '¥2000', currency: 'CNY', deal_url: 'https://www.trivago.com/deal/example', price_attributes: [] }],
      }],
    }) },
  });
  const trivagoResult = await queryTrivagoHotel({
    hotelName: '广州瑰丽酒店', hotelNameAliases: ['Rosewood Guangzhou'], city: 'Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
  }, { fetchImpl: trivago.fetchImpl });
  assert.equal(trivagoResult.status, 'ok');
  assert.equal(trivagoResult.metadata.selected_hotel_name, 'Rosewood Guangzhou');

  const skiplagged = makeMcpServer({
    url: 'https://mcp.skiplagged.com/mcp',
    sse: true,
    handlers: {
      sk_hotels_search: () => ({
        searchUrl: 'https://skiplagged.com/hotels',
        results: [{
          type: 'HotelCard', id: 'hotel-abc', name: 'Rosewood Guangzhou',
          price: { amount: 800, currency: 'CNY' }, rating: { stars: 5, text: '5 stars' },
          chain: 'Rosewood', location: 'Guangzhou', amenities: [],
          deepLink: 'https://skiplagged.com/hotel/abc',
        }],
        pagination: { totalAvailable: 1, currentlyShowing: 1, offset: 0, limit: 100, hasMoreResults: false },
      }),
    },
  });
  const skiplaggedResult = await querySkiplaggedHotel({
    hotelName: '广州瑰丽酒店', hotelNameAliases: ['Rosewood Guangzhou'], city: 'Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
  }, { fetchImpl: skiplagged.fetchImpl });
  assert.equal(skiplaggedResult.status, 'ok');
  assert.equal(skiplaggedResult.offers[0].hotelName, 'Rosewood Guangzhou');
}

// LiteAPI: search in English, match with aliases, never reuse RollingGo's provider_id.
{
  const liteapi = makeMcpServer({
    url: 'https://mcp.connect.nuitee.com/api/mcp',
    requiredHeaders: { 'x-api-key': 'sand_test_key' },
    handlers: {
      post_hotels_rates: (args) => {
        assert.equal(args.hotelName, 'Rosewood Guangzhou');
        assert.equal(args.cityName, 'Guangzhou');
        return {
          sandbox: true,
          data: [{
            hotelId: 'lp-rosewood',
            roomTypes: [{
              offerId: 'offer-1',
              offerRetailRate: { amount: 1100, currency: 'CNY' },
              netTotal: { amount: 1000, currency: 'CNY' },
              rates: [{
                rateId: 'rate-1', occupancyNumber: 1, name: 'Deluxe King Room', boardName: 'Room Only', boardType: 'RO',
                retailRate: { total: [{ amount: 1100, currency: 'CNY' }], taxesAndFees: [] },
                cancellationPolicies: { refundableTag: 'NRFN', cancelPolicyInfos: [] },
              }],
            }],
          }],
          hotels: [{ id: 'lp-rosewood', name: 'Rosewood Guangzhou' }],
        };
      },
    },
  });
  const result = await queryLiteApiHotel({
    hotelName: '广州瑰丽酒店', hotelNameAliases: ['Rosewood Guangzhou'], city: 'Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY',
  }, { apiKey: 'sand_test_key', fetchImpl: liteapi.fetchImpl });
  assert.equal(result.status, 'ok');
  assert.equal(result.metadata.provider_hotel_id, 'lp-rosewood');
  assert.equal(result.offers[0].hotelName, 'Rosewood Guangzhou');
  assert.equal(JSON.stringify(result).includes('1085956'), false, 'RollingGo provider id must not leak into LiteAPI identity');
}

// FlyBest: MyTour identity lookup uses the English alias when given a Chinese query.
{
  const mytour = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: {
      find_hotel: (args) => {
        assert.equal(args.q, 'Rosewood Guangzhou');
        return { count: 1, candidates: [{ aid: 'AI-1', name: 'Rosewood Guangzhou', city: 'Guangzhou', gds: { sabre: 'RW 324222' } }] };
      },
    },
  });
  const flybest = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    requiredHeaders: { authorization: 'Bearer fly_test_token' },
    handlers: {
      sabre_hotel_rates_coded: (args) => {
        assert.equal(args.chain_code, 'RW');
        assert.equal(args.hotel_code, '324222');
        return {
          rates: [{
            room_name: 'Deluxe Room', rate_name: 'Virtuoso', total_price: '¥10112.41', currency: 'CNY',
            breakfast_included: true, refundable: true, perks: ['每日早餐'],
          }],
        };
      },
    },
  });
  const result = await queryFlyBestHotel({
    hotelName: '广州瑰丽酒店', hotelNameAliases: ['Rosewood Guangzhou'], city: 'Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, currency: 'CNY',
  }, { accessToken: 'fly_test_token', fetchImpl: routerFetch([mytour, flybest]) });
  assert.equal(result.status, 'ok');
  assert.equal(result.metadata.resolved_hotel.hotel_code, '324222');
}

// When MyTour has no row for the hotel (Sheraton Guangzhou), FlyBest's own
// hotel search supplies the Sabre codes from its plain-text result lines.
{
  const mytour = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: {
      find_hotel: () => ({ count: 0, candidates: [] }),
    },
  });
  const flybest = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    requiredHeaders: { authorization: 'Bearer fly_test_token' },
    handlers: {
      sabre_hotel_search: (args) => {
        assert.match(args.location, /Sheraton Guangzhou Hotel/);
        assert.equal(args.check_in, DATE_IN);
        assert.equal(args.check_out, DATE_OUT);
        return textPayload([
          '85 hotels near Guangzhou, CN (GUANGZHOU via geocode)',
          '    324222  Rosewood Guangzhou              5.0★   4mi [RW]  CNY 3,358 (negotiated, partner rate)',
          '    106952  Sheraton Guangzhou Hotel        5.0★   3.71mi [SI]  CNY 1,283 (public rate)  partner rate may apply',
          '    124319  Guangzhou Marriott Hotel Tianhe  5.0★   3.94mi [MC]  CNY 1,049 (public rate)',
        ].join('\n'));
      },
      sabre_hotel_rates_coded: (args) => {
        assert.equal(args.chain_code, 'SI');
        assert.equal(args.hotel_code, '106952');
        assert.equal(args.hotel_name, 'Sheraton Guangzhou Hotel');
        return {
          rates: [{
            room_name: 'Deluxe King', rate_name: 'Marriott Bonvoy', total_price: '¥1,283', currency: 'CNY',
            breakfast_included: true, refundable: true, perks: ['每日早餐'],
          }],
        };
      },
    },
  });
  const result = await queryFlyBestHotel({
    hotelName: '广州粤海喜来登酒店', hotelNameAliases: ['Sheraton Guangzhou Hotel'],
    city: 'Guangzhou', country: 'CN', checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, currency: 'CNY',
  }, { accessToken: 'fly_test_token', fetchImpl: routerFetch([mytour, flybest]) });
  assert.equal(result.status, 'ok');
  assert.equal(result.metadata.resolved_hotel.chain_code, 'SI');
  assert.equal(result.metadata.resolved_hotel.hotel_code, '106952');
  assert.ok(flybest.calls.some(call => call.name === 'sabre_hotel_search'));
  assert.ok(flybest.calls.some(call => call.name === 'sabre_hotel_rates_coded'));
}

// FlyBest text summaries still contribute their explicit breakfast wording to
// the meal filter; "含双人早餐" must count as two breakfasts.
{
  assert.equal(travelBreakfastCount(undefined, '权益价摘要：含双人早餐、Wi-Fi、视房态升级'), 2);
  assert.equal(travelBreakfastCount(undefined, 'Daily breakfast for two, space-available upgrade, free Wi-Fi'), 2);
  assert.equal(travelBreakfastCount(undefined, "INCLUDES BREAKFAST FOR UP TO TWO REGISTERED GUESTS -COMPLIMENTARY WIFI"), 2);
  const mytour = makeMcpServer({
    url: 'https://mytour.travel/mcp',
    handlers: {
      find_hotel: () => ({ count: 1, candidates: [{ aid: 'AI-1', name: 'Rosewood Guangzhou', city: 'Guangzhou', gds: { sabre: 'RW 324222' } }] }),
    },
  });
  const flybest = makeMcpServer({
    url: 'https://ai.flybest.org/mcp',
    handlers: {
      sabre_hotel_rates_coded: () => textPayload('Virtuoso 权益价摘要：含双人早餐、Wi-Fi、视房态升级，约 ¥3,358/晚，1 月 9 日 16:00 前可免费取消。'),
    },
  });
  const result = await runTravelHotelComparison({
    hotelName: '广州瑰丽酒店', hotelNameEn: 'Rosewood Guangzhou', city: 'Guangzhou',
    checkIn: DATE_IN, checkOut: DATE_OUT, adults: 2, rooms: 1, currency: 'CNY', channels: ['flybest'],
  }, {
    env: env({ FLYBEST_ACCESS_TOKEN: 'flybest_synthetic_token' }),
    rows: [{ channel_id: 'flybest', preference_configured: true, enabled: true, is_default: true }],
    fetchImpl: routerFetch([mytour, flybest]),
  });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].status, 'ok');
  assert.equal(result.rows[0].offers[0].price_kind, 'reference_text');
  assert.equal(result.rows[0].offers[0].breakfast_count, 2, 'the text summary is counted as double breakfast');
}

console.log('Round 8 multilingual identity regression passed: duplicate alias profiles collapse, English/Chinese city + name matching, custom provider ids are not reused across suppliers, and Trivago/Skiplagged/LiteAPI/FlyBest accept profile aliases');
