import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CUSTOMER_TRAVEL_MARKUP_RATE,
  TRAVEL_RAW_PRICE_FEATURE,
  applyCustomerTravelHotel,
  applyCustomerTravelRate,
  customerTravelAmount,
  travelReferenceViewFlags,
} from '../supabase/functions/ai-accounting/travel-customer-pricing.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

assert.equal(TRAVEL_RAW_PRICE_FEATURE, 'travel.raw_price');
assert.equal(CUSTOMER_TRAVEL_MARKUP_RATE, 0.07);
assert.equal(customerTravelAmount(2445.33), 2616.5, 'search reference prices use 7% with two-decimal rounding');
assert.equal(customerTravelAmount(5982), 6400.74, 'room rate 5,982 is displayed as 6,400.74');
assert.equal(customerTravelAmount(6243), 6680.01, 'room rate 6,243 is displayed as 6,680.01');
assert.equal(customerTravelAmount(7758), 8301.06, 'room rate 7,758 is displayed as 8,301.06');
assert.equal(Number.isNaN(customerTravelAmount(Number.NaN)), true, 'invalid amounts are not converted into fake prices');

const hotel = {
  provider: 'example',
  providerHotelId: '1',
  name: '示例酒店',
  bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1',
  miniProgramInfo: { url: 'https://rollinggo.cn/mini' },
  imageUrl: 'https://image-cdn.rollinggo.cn/hotel.jpg',
  referencePrice: {
    hasPrice: true,
    amount: 2445.33,
    currency: 'CNY',
    isFinalPrice: false,
    priceType: 'nightly_reference',
    capturedAt: '2026-12-29T00:00:00.000Z',
  },
};

const customerHotel = applyCustomerTravelHotel(hotel);
assert.equal(customerHotel.referencePrice.amount, 2616.5);
assert.equal(customerHotel.referencePrice.currency, 'CNY');
assert.equal(customerHotel.bookingUrl, undefined, 'customer hotel results must not carry a booking URL');
assert.equal(customerHotel.miniProgramInfo, undefined, 'customer hotel results must not carry a mini-program booking URL');
assert.equal('bookingUrl' in customerHotel, false, 'the booking URL key must be removed, not merely blanked');
assert.equal(customerHotel.imageUrl, hotel.imageUrl, 'non-booking media stays available');
assert.equal(hotel.referencePrice.amount, 2445.33, 'the source hotel price must not be mutated');
assert.equal(hotel.bookingUrl, 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1', 'the source booking URL must not be mutated');

const rate = {
  providerRateId: 'rate-1',
  hotel,
  roomName: '特级别墅, 2 间卧室',
  ratePlanName: '含双早',
  currency: 'CNY',
  amount: 5982,
  isFinalPrice: false,
};
const customerRate = applyCustomerTravelRate(rate);
assert.equal(customerRate.amount, 6400.74);
assert.equal(customerRate.hotel.bookingUrl, undefined);
assert.equal(customerRate.hotel.referencePrice.amount, 2616.5);
assert.equal(rate.amount, 5982, 'the source rate must not be mutated');

assert.deepEqual(travelReferenceViewFlags(true), { customer_pricing: true, booking_disabled: true });
assert.deepEqual(travelReferenceViewFlags(false), { customer_pricing: false, booking_disabled: false });

const migration = await readFile(resolve(root, 'supabase/migrations/20261229130000_travel_raw_price_permission.sql'), 'utf8');
assert.match(migration, /'travel\.raw_price'/, 'the permission must be registered in the feature catalog');
assert.match(migration, /'旅行原始报价'/, 'the permission must have an admin-visible label');
assert.match(migration, /default_enabled, sort_order/, 'the permission catalog row must be grantable by default off');

const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
assert.match(appSource, /function travelBookButton\(url,label='查看房型并预订',disabled=false\)/, 'the booking control must support a disabled customer state');
assert.match(appSource, /联系奢隐专员预定/, 'customer booking controls must use the contact label');
assert.match(appSource, /aria-disabled="true"/, 'the customer contact control must be marked non-clickable');
assert.doesNotMatch(appSource, /function travelBookButton[\s\S]{0,400}<a[^>]*disabled/, 'the disabled control must not be rendered as an anchor');
assert.match(appSource, /function assistantMessageHiddenFromTravelPricing/, 'legacy travel messages must be filtered for accounts without raw-price permission');
assert.match(appSource, /item\?\.customer_pricing!==true/, 'legacy messages without the customer-pricing marker must be treated as raw history');
assert.match(appSource, /assistantMessages\.filter\(message=>!assistantMessageHiddenFromTravelPricing\(message\)\)\.slice\(-12\)/, 'hidden travel history must not render in the conversation');
assert.match(appSource, /visibleHistory=assistantMessages\.filter\(message=>!assistantMessageHiddenFromTravelPricing\(message\)\)/, 'hidden travel history must not be sent back to the model');

const indexHtml = await readFile(resolve(root, 'public/index.html'), 'utf8');
assert.match(indexHtml, /app\.js\?v=20261229-108/, 'the new customer UI must load a fresh client bundle');
const duskCss = await readFile(resolve(root, 'public/dusk.css'), 'utf8');
assert.match(duskCss, /\.travel-book-btn\.is-disabled/, 'the disabled customer control needs a non-clickable visual state');

console.log('Travel customer pricing regression tests passed');
