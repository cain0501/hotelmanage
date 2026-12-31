import assert from 'node:assert/strict';
import { travelToolResultForModel } from '../supabase/functions/ai-accounting/travel-public.ts';

const search = {
  travel_reference: {
    kind: 'hotel_reference_search',
    provider: 'rollinggo',
    query: { destination: '杭州' },
    hotels: [{
      name: '示例酒店',
      booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1',
      image_url: 'https://image-cdn.rollinggo.cn/hotel.jpg',
      mini_program: { path: 'pages/hotel/detail' },
      provider: 'rollinggo',
    }],
  },
};
const searchModel = travelToolResultForModel(search);
assert.equal(search.travel_reference.hotels[0].booking_url, 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1', 'original travel reference must remain available to cards');
assert.equal(searchModel.travel_reference.booking_url, undefined);
assert.equal(searchModel.travel_reference.provider, undefined);
assert.equal(searchModel.travel_reference.hotels[0].booking_url, undefined);
assert.equal(searchModel.travel_reference.hotels[0].image_url, undefined);
assert.equal(searchModel.travel_reference.hotels[0].mini_program, undefined);
assert.equal(searchModel.travel_reference.hotels[0].provider, undefined);
assert.equal(searchModel.travel_reference.hotels[0].name, '示例酒店');

const rate = {
  travel_reference: {
    kind: 'hotel_rate_plans',
    booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1',
    hotel_name: '示例酒店',
    rates: [{ room_name: '高级大床房', average_price: 468 }],
  },
};
const rateModel = travelToolResultForModel(rate);
assert.equal(rate.travel_reference.booking_url, 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1');
assert.equal(rateModel.travel_reference.booking_url, undefined);
assert.equal(rateModel.travel_reference.hotel_name, '示例酒店');

const info = {
  travel_reference: {
    kind: 'hotel_static_info',
    hotel: {
      name: '示例酒店',
      booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1',
      image_url: 'https://image-cdn.rollinggo.cn/a.jpg',
      images: ['https://image-cdn.rollinggo.cn/a.jpg'],
      provider: 'rollinggo',
    },
  },
};
const infoModel = travelToolResultForModel(info);
assert.equal(infoModel.travel_reference.hotel.booking_url, undefined);
assert.equal(infoModel.travel_reference.hotel.image_url, undefined);
assert.equal(infoModel.travel_reference.hotel.images, undefined);
assert.equal(infoModel.travel_reference.hotel.provider, undefined);

const other = { query_result: { kind: 'orders' } };
assert.deepEqual(travelToolResultForModel(other), other);

const flagged = {
  travel_reference: {
    kind: 'hotel_rate_plans',
    customer_pricing: true,
    booking_disabled: true,
    rates: [{ room_name: '高级大床房', average_price: 468 }],
  },
};
const flaggedModel = travelToolResultForModel(flagged);
assert.equal(flagged.travel_reference.customer_pricing, true, 'the card payload keeps the customer-pricing marker');
assert.equal(flagged.travel_reference.booking_disabled, true, 'the card payload keeps the booking-disabled marker');
assert.equal(flaggedModel.travel_reference.customer_pricing, undefined, 'the model must not receive internal pricing-view markers');
assert.equal(flaggedModel.travel_reference.booking_disabled, undefined, 'the model must not receive internal booking-view markers');

const withCustomerQuotes = {
  travel_reference: {
    kind: 'hotel_channel_comparison',
    rows: [{ channel_label: '奢隐主渠道', offers: [{ price_kind: 'cash', total_price: 1000 }] }],
    customer_quotes: [{ channel_label: '奢隐', customer_total_price: 1070 }],
  },
};
const modelWithoutQuotes = travelToolResultForModel(withCustomerQuotes);
assert.equal('customer_quotes' in modelWithoutQuotes.travel_reference, false, 'internal model view must not see marked-up customer quotes');
assert.equal(withCustomerQuotes.travel_reference.customer_quotes.length, 1, 'the original card payload keeps employee customer quotes');

console.log('Travel model view regression tests passed');
