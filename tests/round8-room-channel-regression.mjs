import assert from 'node:assert/strict';
import { summarizeTravelRates, travelRoomKeywordTerms } from '../supabase/functions/ai-accounting/travel-rate-summary.ts';
import { runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { makeMcpServer } from './support/mcp-fake.mjs';

const env = values => name => values[name];
const CHECK_IN = '2027-01-27';
const CHECK_OUT = '2027-01-30';
const HOTEL_ID = 1085553;

const rawRate = (id, roomName, bedTypeDescription, mealPlan, mealAmount, cancellationPolicy, amount) => ({
  providerRateId: id,
  hotel: { provider: 'rollinggo', providerHotelId: String(HOTEL_ID), name: 'MASON PATTAYA' },
  roomName,
  bedTypeDescription,
  mealPlan,
  mealAmount,
  cancellationPolicy,
  currency: 'CNY',
  amount,
  isFinalPrice: false,
  isOnRequest: false,
});

// A03: eight cheaper non-two-bedroom plans sit before the villas in the raw
// response. The old RollingGo adapter truncated to eight before keywords.
const rawRates = [];
for (let index = 0; index < 8; index += 1) {
  rawRates.push(rawRate(
    `distractor-${index}`, 'Double Room', '1 Double Bed', 'Room only', 0,
    '不可取消', 1000 + index * 100,
  ));
}
rawRates.push(
  rawRate('twin-0', 'Classic Room', '2 Single Beds', 'Room only', 0, '不可取消', 1800),
  rawRate('twin-1', 'Classic Room', '2 Single Beds', 'Breakfast for 1', 1, '不可取消', 1900),
  rawRate('twin-2', 'Classic Room', '2 Single Beds', 'Breakfast for 2', 2, '不可取消', 2000),
  rawRate('twin-4', 'Classic Room', '2 Single Beds', 'Breakfast for 4', 4, '不可取消', 2100),
  rawRate('king', 'Classic Room', '1 King Bed', 'Room only', 0, '不可取消', 2200),
  rawRate('single', 'Classic Room', '1 Single Bed', 'Room only', 0, '不可取消', 1500),
  rawRate('pool-ro', 'Two Bedroom Pool Villa', '2 Bedrooms', 'Room only', 0, '不可取消', 5000),
  rawRate('pool-bf', 'Two Bedroom Pool Villa', '2 Bedrooms', 'Breakfast for 2', 2, '入住前 3 天可免费取消', 6000),
  rawRate('garden-ro', 'Two Bedroom Garden Villa', '2 Bedrooms', 'Room only', 0, '入住前 3 天可免费取消', 5200),
  rawRate('garden-bf', 'Two Bedroom Garden Villa', '2 Bedrooms', 'Breakfast for 2', 2, '不可取消', 6200),
);
let extraRates = [];

const server = makeMcpServer({
  url: 'https://mcp.rollinggo.test/mcp',
  handlers: {
    searchHotels: () => ({
      success: true,
      hotelInformationList: [{
        hotelId: HOTEL_ID, name: 'MASON PATTAYA', nameEn: 'MASON PATTAYA', city: 'Pattaya', country: 'Thailand',
        starRating: 5, price: { hasPrice: true, currency: 'CNY', lowestPrice: 1000 },
        bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1085553',
      }],
    }),
    getHotelDetail: () => ({
      success: true, hotelId: HOTEL_ID, name: 'MASON PATTAYA',
      bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1085553',
      roomRatePlans: [...rawRates, ...extraRates].map(rate => ({
        roomName: rate.roomName,
        roomNameCn: rate.roomName,
        ratePlanId: rate.providerRateId,
        ratePlanName: '',
        bedTypeDescription: rate.bedTypeDescription,
        averagePrice: rate.amount,
        currency: rate.currency,
        mealTypeStr: rate.mealPlan,
        mealAmount: rate.mealAmount,
        cancelPolicy: rate.cancellationPolicy,
        isOnRequest: false,
      })),
    }),
  },
});
const baseEnv = env({
  TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo_synthetic_key',
  ROLLINGGO_MCP_URL: server.url, TRAVEL_SEARCH_ENABLED: 'true',
  TRAVEL_CHANNEL_TRIVAGO_ENABLED: 'false', TRAVEL_CHANNEL_SKIPLAGGED_ENABLED: 'false',
  TRAVEL_CHANNEL_MYTOUR_ENABLED: 'false',
});
const baseInput = {
  hotelName: 'MASON PATTAYA', city: 'Pattaya', country: 'TH',
  checkIn: CHECK_IN, checkOut: CHECK_OUT, adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY',
};
const compare = keyword => runTravelHotelComparison(
  { ...baseInput, roomKeyword: keyword },
  { env: baseEnv, rows: [], fetchImpl: server.fetchImpl },
);

// A03 single-channel path: keyword matching happens before grouping and the
// 60-item cap, so both two-bedroom villas and their breakfast/cancel variants
// survive behind the cheap distractors.
{
  const summary = summarizeTravelRates(rawRates, '双卧');
  assert.equal(summary.keyword_matched, true);
  assert.equal(summary.fallback_used, false);
  assert.equal(summary.total_rate_plans, rawRates.length);
  assert.equal(summary.matched_rate_plans, 4);
  assert.equal(summary.room_type_count, 4);
  assert.equal(summary.matched_room_type_count, 2);
  assert.equal(summary.returned_room_count, 2);
  assert.equal(summary.truncated, false);
  assert.equal(summary.rates.length, 4);
  assert.deepEqual(
    Array.from(new Set(summary.rates.map(rate => rate.roomName))).sort(),
    ['Two Bedroom Garden Villa', 'Two Bedroom Pool Villa'],
  );
  assert.equal(summary.rates.every(rate => rate.bedClass === 'two_bedroom'), true);
  assert.deepEqual(
    Array.from(new Set(summary.rates.map(rate => rate.cancellationClass))).sort(),
    ['free_cancel', 'non_refundable'],
  );
  assert.deepEqual(
    summary.rates.map(rate => rate.breakfastCount).sort((a, b) => a - b),
    [0, 0, 2, 2],
  );
  assert.equal(summary.rates.some(rate => rate.roomName === 'Double Room'), false, 'Double alone is never two bedrooms');
  assert.ok(travelRoomKeywordTerms('双卧').includes('two bedrooms'));
  assert.equal(travelRoomKeywordTerms('双卧').includes('double'), false);
}

// A03 multi-channel path: the adapter no longer cuts RollingGo to eight and
// the comparison row groups/limits only after matching.
{
  const result = await compare('双卧');
  assert.equal(result.rows.length, 1, 'only the enabled RollingGo cash channel ran');
  const row = result.rows[0];
  assert.equal(row.channel_id, 'rollinggo');
  assert.equal(row.status, 'ok');
  assert.equal(row.offers.length, 4);
  assert.deepEqual(
    Array.from(new Set(row.offers.map(offer => offer.room_name))).sort(),
    ['Two Bedroom Garden Villa', 'Two Bedroom Pool Villa'],
  );
  assert.equal(row.match_summary.total_offers, rawRates.length);
  assert.equal(row.match_summary.matched_offers, 4);
  assert.equal(row.match_summary.returned_offers, 4);
  assert.equal(row.match_summary.room_type_count, 4);
  assert.equal(row.match_summary.matched_room_type_count, 2);
  assert.equal(row.match_summary.returned_room_count, 2);
  assert.equal(row.match_summary.keyword_matched, true);
  assert.equal(row.match_summary.fallback_used, false);
  assert.equal(row.offers.some(offer => offer.room_name === 'Double Room'), false);
  for (const offer of row.offers) {
    assert.equal(typeof offer.offer_id, 'string');
    assert.equal(offer.bed_class, 'two_bedroom');
    assert.ok([0, 2].includes(offer.breakfast_count));
  }
  // The old code would only have returned the eight cheapest distractors.
  assert.equal(row.match_summary.total_offers > 8, true);
}

// A04: bed counts live in bedTypeDescription; 2 Single Beds matches twin,
// 1 King Bed matches king, 1 Single Bed is a loose single candidate only.
// Breakfast counts 0/1/2/4 and cancellation classes stay separate.
{
  const twin = summarizeTravelRates(rawRates, '双床');
  assert.equal(twin.keyword_matched, true);
  assert.equal(twin.matched_rate_plans, 4);
  assert.equal(twin.rates.length, 4, 'four breakfast counts must remain separate');
  assert.equal(twin.rates.every(rate => rate.bedClass === 'twin'), true);
  assert.equal(twin.rates.every(rate => rate.bedTypeDescription === '2 Single Beds'), true, 'the original bed description is retained');
  assert.deepEqual(twin.rates.map(rate => rate.breakfastCount), [0, 1, 2, 4]);
  assert.equal(twin.rates.some(rate => rate.roomName === 'Classic Room' && rate.bedTypeDescription === '1 King Bed'), false);
  assert.equal(twin.rates.some(rate => rate.roomName === 'Classic Room' && rate.bedTypeDescription === '1 Single Bed'), false);

  const king = summarizeTravelRates(rawRates, '大床');
  assert.equal(king.keyword_matched, true);
  assert.equal(king.matched_rate_plans, 9, '8 one-double-bed rooms plus 1 king room');
  assert.ok(king.rates.some(rate => rate.roomName === 'Classic Room' && rate.bedTypeDescription === '1 King Bed'));
  assert.ok(king.rates.some(rate => rate.roomName === 'Double Room' && rate.bedTypeDescription === '1 Double Bed'));
  assert.equal(king.rates.some(rate => rate.bedTypeDescription === '1 Single Bed'), false, 'a single bed is never promised as a king bed');
  assert.equal(king.rates.some(rate => rate.bedTypeDescription === '2 Single Beds'), false);

  const single = summarizeTravelRates(rawRates, '单床');
  assert.equal(single.keyword_matched, true);
  assert.equal(single.rates.length, 1);
  assert.equal(single.rates[0].bedTypeDescription, '1 Single Bed');
  assert.equal(single.rates[0].bedClass, 'single');
}

// A04 multi-channel path: keyword results and counts use the same rules.
{
  const twin = await compare('双床');
  assert.equal(twin.rows.length, 1);
  assert.equal(twin.rows[0].offers.length, 4);
  assert.equal(twin.rows[0].match_summary.matched_offers, 4);
  assert.equal(twin.rows[0].match_summary.returned_room_count, 1);
  assert.equal(twin.rows[0].offers.every(offer => offer.bed_type === '2 Single Beds'), true);
  assert.deepEqual(twin.rows[0].offers.map(offer => offer.breakfast_count).sort((a, b) => a - b), [0, 1, 2, 4]);

  const king = await compare('大床');
  assert.equal(king.rows[0].offers.some(offer => offer.bed_type === '1 Single Bed'), false);
  assert.ok(king.rows[0].offers.some(offer => offer.bed_type === '1 King Bed'));
  assert.ok(king.rows[0].offers.some(offer => offer.bed_type === '1 Double Bed'));
}

// A03 fallback: an unmatched keyword is explicit and keeps all plans; it is
// never presented as if the hotel had no rooms.
{
  const missing = summarizeTravelRates(rawRates, '不存在的房型xyz');
  assert.equal(missing.keyword_matched, false);
  assert.equal(missing.fallback_used, true);
  assert.equal(missing.matched_rate_plans, 0);
  assert.equal(missing.rates.some(rate => rate.roomName === 'Double Room'), true);
  const result = await compare('不存在的房型xyz');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].match_summary.keyword_matched, false);
  assert.equal(result.rows[0].match_summary.fallback_used, true);
  assert.match(result.rows[0].message, /未匹配到房型关键词/);
  assert.ok(result.rows[0].offers.length > 0, 'fallback keeps all returned room types');
}

// An error/empty channel response is not a keyword miss: do not tell the user
// that "all returned plans" were kept when the channel returned none.
{
  const emptyServer = makeMcpServer({
    url: server.url,
    handlers: {
      searchHotels: () => ({
        success: true,
        hotelInformationList: [{
          hotelId: HOTEL_ID, name: 'MASON PATTAYA', nameEn: 'MASON PATTAYA', city: 'Pattaya', country: 'Thailand',
          starRating: 5, price: { hasPrice: true, currency: 'CNY', lowestPrice: 0 },
        }],
      }),
      getHotelDetail: () => ({
        success: true, hotelId: HOTEL_ID, name: 'MASON PATTAYA', roomRatePlans: [],
      }),
    },
  });
  const empty = await runTravelHotelComparison(
    { ...baseInput, roomKeyword: '双卧' },
    { env: baseEnv, rows: [], fetchImpl: emptyServer.fetchImpl },
  );
  assert.equal(empty.rows.length, 1);
  assert.equal(empty.rows[0].offers.length, 0);
  assert.equal(empty.rows[0].match_summary.keyword_matched, null);
  assert.equal(empty.rows[0].match_summary.fallback_used, false);
  assert.equal(empty.rows[0].message.includes('未匹配到房型关键词'), false);
  const noRates = summarizeTravelRates([], '双卧');
  assert.equal(noRates.keyword_matched, undefined);
  assert.equal(noRates.fallback_used, false);
}

// Chinese keyword variants required by the Round 8 rules.
{
  assert.ok(travelRoomKeywordTerms('双卧').includes('两间卧室'));
  const twoBedroomCn = summarizeTravelRates([
    rawRate('cn-two-bedroom', '两间卧室别墅', '2 Bedrooms', 'Room only', 0, '不可取消', 5000),
  ], '双卧');
  assert.equal(twoBedroomCn.keyword_matched, true);
  assert.equal(twoBedroomCn.rates[0].bedClass, 'two_bedroom');

  const doubleCn = summarizeTravelRates([
    rawRate('cn-double', 'Classic Room', '1 Double Bed', 'Room only', 0, '不可取消', 1000),
  ], '双人床');
  assert.equal(doubleCn.keyword_matched, true, '双人床 must reach a 1 Double Bed candidate, without turning Double into two bedrooms');
  assert.equal(doubleCn.rates[0].bedClass, 'double');
  assert.equal(twoBedroomCn.rates[0].bedClass === 'two_bedroom', true);

  // A mixed-policy sentence has a real free-cancellation window; it must be
  // free_cancel with the deadline preserved, not non_refundable.
  const mixedPolicy = summarizeTravelRates([
    rawRate('mixed-cancel', 'Classic Room', '1 King Bed', 'Room only', 0,
      'Free cancellation until 2027-01-20T18:00:00+08:00; non-refundable thereafter', 1000),
    rawRate('mixed-cancel-cn', 'Classic Room', '1 King Bed', 'Room only', 0,
      '免费取消截止至 2027-01-20 18:00，此后不可退', 900),
  ], '大床');
  assert.equal(mixedPolicy.rates.every(rate => rate.cancellationClass === 'free_cancel'), true);

  // The comparison path parses the deadline and preserves an explicit offset.
  extraRates = [
    rawRate('mixed-en', 'Classic Room', '1 King Bed', 'Room only', 0,
      'Free cancellation until 2027-01-20T18:00:00+08:00; non-refundable thereafter', 1000),
    rawRate('mixed-cn', 'Classic Room', '1 King Bed', 'Room only', 0,
      '免费取消截止至 2027-01-20 18:00，此后不可退', 900),
  ];
  const mixedCompared = await compare('大床');
  extraRates = [];
  const comparedOffers = mixedCompared.rows[0].offers.filter(offer =>
    /^(?:Free cancellation|免费取消)/.test(offer.cancel_policy || ''));
  assert.equal(comparedOffers.length, 2);
  assert.equal(comparedOffers.every(offer => offer.cancellation_class === 'free_cancel'), true);
  assert.equal(comparedOffers.find(offer => offer.cancel_policy.startsWith('Free cancellation')).cancel_deadline, '2027-01-20T18:00+08:00');
  assert.equal(comparedOffers.find(offer => offer.cancel_policy.startsWith('免费取消')).refundable, true);
}

// Round 10 removed the permanent 20-plan ceiling. Twenty is now only a page
// size; every returned original plan stays addressable for later pages.
{
  extraRates = Array.from({ length: 30 }, (_, index) =>
    rawRate(`cap-${index}`, `Cap Room ${index}`, '1 King Bed', 'Room only', 0, '不可取消', 7000 + index));
  const capped = await compare();
  extraRates = [];
  assert.equal(capped.rows.length, 1);
  assert.equal(capped.rows[0].offers.length, capped.rows[0].match_summary.total_offers);
  assert.equal(capped.rows[0].offers.length > 20, true);
  assert.equal(capped.rows[0].match_summary.returned_offers, capped.rows[0].offers.length);
  assert.equal(capped.rows[0].match_summary.total_offers > 20, true);
  assert.equal(capped.rows[0].match_summary.truncated, false, 'local display pagination must not silently drop rows');
  assert.equal(capped.rows[0].match_summary.page_size, 20);
  assert.equal(capped.rows[0].match_summary.first_page_visible, 5);
}

console.log('Round 8 room/channel regression passed: RollingGo A03/A04 keyword-before-truncate, two-bedroom/twin/king/single classification, Chinese 双卧/双人床 variants, mixed free-then-nonrefundable policy, breakfast and cancellation buckets, explicit fallback, and Round 10 pagination without a permanent 20-plan cap');
