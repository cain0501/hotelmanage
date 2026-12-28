import assert from 'node:assert/strict';
import { summarizeTravelRates, travelRoomKeywordTerms } from '../supabase/functions/ai-accounting/travel-rate-summary.ts';

let nextRateId = 0;
const rate = (roomName, overrides = {}) => ({
  providerRateId: `rate-${++nextRateId}`,
  hotel: { provider: 'example', providerHotelId: '1', name: '示例酒店' },
  roomName,
  ratePlanName: '',
  currency: 'CNY',
  amount: 100,
  isFinalPrice: false,
  ...overrides,
});

{
  const rates = [
    rate('普通大床房', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 100 }),
    rate('普通大床房', { mealAmount: 0, cancellationPolicy: '不可取消', amount: 90 }),
    rate('普通大床房', { mealAmount: 0, cancellationPolicy: '免费取消截止至酒店当地时间 2027-01-12 17:00:00', amount: 80 }),
    rate('普通大床房', { mealAmount: 1, cancellationPolicy: '不可免费取消', amount: 110 }),
    rate('普通大床房', { mealAmount: 2, cancellationPolicy: '不可免费取消', amount: 120 }),
    rate('普通大床房', { mealAmount: 4, cancellationPolicy: '不可免费取消', amount: 130 }),
    rate('套房', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 70 }),
  ];
  const summary = summarizeTravelRates(rates);
  assert.equal(summary.total_rate_plans, 7, 'total_rate_plans must count the raw rate plans');
  assert.equal(summary.room_type_count, 2, 'room_type_count must count raw room types');
  assert.equal(summary.returned_room_count, 2, 'returned_room_count must count the room types actually returned');
  assert.equal(summary.truncated, false);
  assert.equal(summary.keyword_matched, undefined);
  assert.equal(summary.rates.length, 6, 'one rate per room, meal amount and cancellation class');
  assert.equal(summary.rates[0].roomName, '套房', 'room groups sort by their lowest price');
  const roomRates = summary.rates.filter((item) => item.roomName === '普通大床房');
  assert.equal(roomRates.filter((item) => item.mealAmount === 0).length, 2, 'free-cancel and non-refundable rates stay separate');
  assert.equal(roomRates.find((item) => item.mealAmount === 0 && item.cancellationPolicy === '免费取消截止至酒店当地时间 2027-01-12 17:00:00')?.amount, 80);
  assert.equal(roomRates.find((item) => item.mealAmount === 0 && item.cancellationPolicy === '不可取消')?.amount, 90, 'the lowest rate in a bucket is kept');
  for (const meal of [0, 1, 2, 4]) {
    assert.equal(roomRates.some((item) => item.mealAmount === meal), true, `mealAmount ${meal} must remain a separate tier`);
  }
  const refundable = summary.rates.find((item) => item.cancellationPolicy === '免费取消截止至酒店当地时间 2027-01-12 17:00:00');
  assert.ok(refundable, 'the original cancellation policy text must be retained');
  assert.ok(roomRates.every((item, index) => index === 0 || (roomRates[index - 1].mealAmount ?? 0) <= (item.mealAmount ?? 0)));
}

{
  const expected = {
    '双卧': travelRoomKeywordTerms('2 Bedrooms'),
    '两卧': travelRoomKeywordTerms('2间卧室'),
    '套房': travelRoomKeywordTerms('Suite'),
    '海景': travelRoomKeywordTerms('Sea View'),
    'Seaview': travelRoomKeywordTerms('海景'),
    '大床': travelRoomKeywordTerms('King'),
    '双床': travelRoomKeywordTerms('Twin'),
  };
  for (const [keyword, terms] of Object.entries(expected)) {
    assert.ok(terms.length > 0, `${keyword} must produce keyword terms`);
  }
  assert.ok(travelRoomKeywordTerms('双卧').includes('2 bedrooms'));
  assert.ok(travelRoomKeywordTerms('双卧').includes('two bedrooms'));
  assert.equal(travelRoomKeywordTerms('双卧').includes('double'), false, 'Double means one double bed, not two bedrooms');
  assert.deepEqual(travelRoomKeywordTerms('双卧'), travelRoomKeywordTerms('2 Bedrooms'));
  assert.deepEqual(travelRoomKeywordTerms('双卧'), travelRoomKeywordTerms('两卧'));
  assert.deepEqual(travelRoomKeywordTerms('双卧'), travelRoomKeywordTerms('2-bedrooms'));
  assert.deepEqual(travelRoomKeywordTerms('海景'), travelRoomKeywordTerms('Sea View'));
  assert.deepEqual(travelRoomKeywordTerms('Seaview'), travelRoomKeywordTerms('Sea View'));
  assert.deepEqual(travelRoomKeywordTerms('套房'), travelRoomKeywordTerms('Suite'));
  assert.deepEqual(travelRoomKeywordTerms('大床'), travelRoomKeywordTerms('King'));
  assert.deepEqual(travelRoomKeywordTerms('双床'), travelRoomKeywordTerms('Twin'));

  const rates = [
    rate('特级别墅, 2 间卧室 (Double, Pool)', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 6243, ratePlanName: 'Grand Villa, 2 Bedrooms (Double, Pool)' }),
    rate('花园泳池别墅', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 2445, ratePlanName: 'Garden Pool Villa(full double bed)' }),
    rate('Duplex Grand Pool Villa', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 2904, ratePlanName: 'Duplex Grand Pool Villa Double' }),
    rate('Two Bedroom Pool Villa', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 5800, ratePlanName: 'Two Bedroom Pool Villa' }),
    rate('Sea View Suite', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 3000, roomNameCn: '海景套房' }),
    rate('Deluxe Room', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 2000, roomNameCn: '海景大床房', ratePlanName: 'King Bed' }),
    rate('Parking View', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 1500, roomNameCn: '停车场景观房' }),
    rate('Twin Room', { mealAmount: 2, cancellationPolicy: '不可免费取消', amount: 1800 }),
    rate('普通房', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 999 }),
  ];
  const matched = summarizeTravelRates(rates, '双卧');
  assert.equal(matched.keyword_matched, true);
  assert.equal(matched.returned_room_count, 2, 'returned_room_count must count only keyword-matched room types');
  assert.ok(matched.rates.some((item) => item.roomName === '特级别墅, 2 间卧室 (Double, Pool)'));
  assert.ok(matched.rates.some((item) => item.roomName === 'Two Bedroom Pool Villa'), 'English two-bedroom room names must match');
  assert.equal(matched.rates.some((item) => item.roomName === '花园泳池别墅'), false, 'full double bed is not a two-bedroom room');
  assert.equal(matched.rates.some((item) => item.roomName === 'Duplex Grand Pool Villa'), false, 'Double in a plan name is not a two-bedroom room');
  assert.equal(matched.rates.some((item) => item.roomName === '普通房'), false);
  const byPlan = summarizeTravelRates([
    rate('至尊泳池别墅', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 5000, ratePlanName: '两卧至尊泳池别墅(Double Grand Pool Villa Two Bedrooms)' }),
    rate('普通房', { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 999 }),
  ], '双卧');
  assert.ok(byPlan.rates.some((item) => item.roomName === '至尊泳池别墅'), 'ratePlanName must be searchable for two-bedroom wording');
  assert.equal(byPlan.rates.some((item) => item.roomName === '普通房'), false);
  const byNameCn = summarizeTravelRates(rates, '海景');
  assert.ok(byNameCn.rates.some((item) => item.roomName === 'Deluxe Room'), 'roomNameCn must be searchable');
  const bySuite = summarizeTravelRates(rates, 'Suite');
  assert.ok(bySuite.rates.some((item) => item.roomName === 'Sea View Suite'));
  const byTwin = summarizeTravelRates(rates, 'Twin');
  assert.ok(byTwin.rates.some((item) => item.roomName === 'Twin Room'));
  const byKing = summarizeTravelRates(rates, '大床');
  assert.ok(byKing.rates.some((item) => item.roomName === 'Deluxe Room'));
  assert.equal(byKing.rates.some((item) => item.roomName === 'Parking View'), false, 'English terms must match whole words only');
  const missing = summarizeTravelRates(rates, '不存在的房型xyz');
  assert.equal(missing.keyword_matched, false, 'an unmatched keyword must be reported');
  assert.equal(missing.returned_room_count, 9, 'fallback results must report the room types actually returned');
  assert.equal(missing.rates.length, 9, 'an unmatched keyword falls back to all room groups');
  assert.equal(missing.rates.some((item) => item.roomName === '普通房'), true);
}

{
  const rates = Array.from({ length: 61 }, (_, index) =>
    rate(`房型 ${String(index + 1).padStart(2, '0')}`, { mealAmount: 0, cancellationPolicy: '不可免费取消', amount: 100 + index })
  );
  const summary = summarizeTravelRates(rates);
  assert.equal(summary.rates.length, 60, 'the summary is capped at 60 rate plans');
  assert.equal(summary.total_rate_plans, 61);
  assert.equal(summary.room_type_count, 61);
  assert.equal(summary.returned_room_count, 60, 'returned_room_count must follow the 60-item cap');
  assert.equal(summary.truncated, true, 'truncated must flag the 60-item cap');
}

console.log('Travel rate summary regression tests passed');
