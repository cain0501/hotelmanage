import assert from 'node:assert/strict';
import { queryTrivagoHotel } from '../supabase/functions/ai-accounting/travel-keyless-providers.ts';
import { makeMcpServer } from './support/mcp-fake.mjs';

const input = {
  hotelName: '纽约半岛酒店',
  hotelNameAliases: ['The Peninsula New York'],
  city: 'New York',
  country: 'US',
  checkIn: '2027-01-11',
  checkOut: '2027-01-14',
  adults: 2,
  rooms: 1,
  currency: 'USD',
};

const server = makeMcpServer({
  url: 'https://mcp.trivago.com/mcp',
  handlers: {
    'trivago-accommodation-search': (args, calls) => {
      assert.equal(args.query, 'The Peninsula New York');
      assert.equal(args.arrival, '2027-01-11');
      assert.equal(args.departure, '2027-01-14');
      assert.equal(args.adults, 2);
      assert.equal(args.rooms, 1);
      assert.equal(args.country, 'US');
      assert.equal(args.currency, 'USD');
      assert.equal(args.language, 'ZH_HANS_CN');
      return {
        accommodations: [{
          accommodation_id: '100-8794',
          accommodation_name: '纽约半岛酒店',
          deals: [
            {
              advertiser: 'trivago Book & Go',
              price_per_night: '$818',
              price_per_stay: '$2,453',
              currency: 'USD',
              deal_url: 'https://www.trivago.com/deal/example-1',
              price_attributes: [
                { id: 'roomOnly', name: '不含早餐' },
                { id: 'freeCancellation', name: '取消免费' },
              ],
            },
            {
              advertiser: 'Hotels.com',
              price_per_night: '$863',
              price_per_stay: '$2,590',
              currency: 'USD',
              deal_url: 'https://www.trivago.com/deal/example-2',
              price_attributes: [
                { id: 'breakfastIncluded', name: '含早餐' },
                { id: 'nonRefundable', name: '不可退款' },
              ],
            },
            {
              advertiser: '酒店官网',
              price_per_night: '$863',
              price_per_stay: '$2,590',
              currency: 'USD',
              deal_url: 'https://www.trivago.com/deal/example-3',
              price_attributes: [
                { id: 'customRoomOnly', name: '不含早餐' },
                { id: 'freeCancellation', name: '取消免费' },
              ],
            },
          ],
        }],
      };
    },
  },
});

const result = await queryTrivagoHotel(input, { fetchImpl: server.fetchImpl });
assert.equal(result.status, 'ok');
assert.equal(result.offers.length, 3);

const bookAndGo = result.offers.find(offer => offer.rawDetails?.advertiser === 'trivago Book & Go');
assert.ok(bookAndGo);
assert.equal(bookAndGo.mealPlan, '无早', 'roomOnly plus the localized 不含早餐 name must become 无早');
assert.equal(bookAndGo.pricePerNight, 818);
assert.equal(bookAndGo.totalPrice, 2453);
assert.equal(bookAndGo.refundable, true);
assert.match(bookAndGo.cancellationPolicy, /可免费取消/);
assert.equal(bookAndGo.taxIncluded, null);
assert.equal(bookAndGo.roomName, '基础房型', 'Trivago room type falls back to the agreed base room label');
assert.equal(bookAndGo.bedType, undefined, 'Trivago did not return a bed type; do not invent one');

const hotels = result.offers.find(offer => offer.rawDetails?.advertiser === 'Hotels.com');
assert.ok(hotels);
assert.equal(hotels.mealPlan, '含早餐（广告商标注）');
assert.equal(hotels.refundable, false);
assert.match(hotels.cancellationPolicy, /不可取消/);

const official = result.offers.find(offer => offer.rawDetails?.advertiser === '酒店官网');
assert.ok(official);
assert.equal(official.mealPlan, '无早', 'a non-standard id must still use the localized 不含早餐 fallback');
assert.equal(official.roomName, '基础房型');

console.log('Trivago meal regression passed: roomOnly and localized 不含早餐 names become 无早, room type falls back to 基础房型, and missing bed/tax fields are not fabricated');
