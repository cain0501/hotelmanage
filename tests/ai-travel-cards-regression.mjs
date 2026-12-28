import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'public/app.js'), 'utf8');
const start = source.indexOf('function travelSafeUrl(');
const end = source.indexOf('function renderAssistantFeedback(', start);
assert.notEqual(start, -1, 'travel card helpers must exist');
assert.notEqual(end, -1, 'travel card helper boundary must remain discoverable');
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const helpers = new Function('escapeHtml', `${source.slice(start, end)}\nreturn { travelSafeUrl, travelSafeImageUrl, travelSearchBoard, travelRateBoard, travelStaticBoard, travelTagsBoard, renderAssistantTravelResults };`)(escapeHtml);

const hotel = {
  hotel_id: '102906',
  name: '杭州示例酒店',
  brand: '示例品牌',
  address: '杭州市西湖区示例路 1 号',
  star_rating: 4,
  distance_meters: 1200,
  tags: ['免费WiFi', '亲子酒店', '近地铁'],
  image_url: 'https://image-cdn.rollinggo.cn/hotel.jpg',
  reference_price: { hasPrice: true, amount: 395, currency: 'CNY' },
  booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
};
const searchResult = {
  kind: 'hotel_reference_search',
  provider: 'rollinggo',
  live: true,
  retrieved_at: '2027-03-11T02:00:00.000Z',
  query: { destination: '杭州西溪湿地', check_in: '2027-03-11', check_out: '2027-03-12', guests: 2, rooms: 1 },
  hotels: [hotel],
  next_page_token: 'NEXT',
  warning: '',
};
const tagsResult = {
  kind: 'hotel_search_tags',
  provider: 'rollinggo',
  live: true,
  retrieved_at: '2027-03-11T02:00:00.000Z',
  tags: [{ name: '免费WiFi', category: '核心设施' }],
};

{
  const html = helpers.renderAssistantTravelResults([searchResult]);
  assert.doesNotMatch(html, /道旅|RollingGo/);
  assert.match(html, /奢隐参考/);
  assert.match(html, /奢隐 · 酒店参考/);
  assert.match(html, /杭州示例酒店/);
  assert.match(html, /¥395/);
  assert.match(html, /查看房型并预订/);
  assert.match(html, /换一批/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /href="https:\/\/rollinggo\.cn\/pages\/hotel\/detail\/index\?hotelId=102906"/);
  assert.match(html, /data-travel-image src="https:\/\/image-cdn\.rollinggo\.cn\/hotel\.jpg"/);
  assert.match(html, /参考首晚起价/);
}

{
  const unsafe = {
    ...searchResult,
    hotels: [{ ...hotel, booking_url: 'javascript:alert(1)', image_url: 'https://evil.example/pixel.jpg' }],
  };
  const html = helpers.renderAssistantTravelResults([unsafe]);
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /evil\.example/);
  assert.doesNotMatch(html, /travel-book-btn/);
  assert.equal(helpers.travelSafeUrl('http://rollinggo.cn/pages/x'), '');
  assert.equal(helpers.travelSafeImageUrl('https://evil.example/x.jpg'), '');
}

{
  const html = helpers.renderAssistantTravelResults([tagsResult, searchResult]);
  assert.doesNotMatch(html, /筛选标签/);
  assert.match(html, /酒店参考/);
  const tagsOnly = helpers.renderAssistantTravelResults([tagsResult]);
  assert.match(tagsOnly, /免费WiFi/);
  assert.match(tagsOnly, /筛选标签/);
}

{
  const html = helpers.renderAssistantTravelResults([
    { ...searchResult, hotels: [{ ...hotel, name: '第一家酒店' }] },
    { ...searchResult, hotels: [{ ...hotel, name: '第二家酒店' }] },
  ]);
  assert.doesNotMatch(html, /第一家酒店/);
  assert.match(html, /第二家酒店/);
}

{
  const rateResult = {
    kind: 'hotel_rate_plans',
    provider: 'rollinggo',
    live: true,
    retrieved_at: '2027-03-11T02:00:00.000Z',
    hotel_id: '102906',
    hotel_name: '杭州示例酒店',
    booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
    check_in: '2027-03-11',
    check_out: '2027-03-12',
    meal_type_filter: 'DOUBLE_BREAKFAST',
    cancelable_filter: 'CANCELABLE',
    rates: [{
      rate_plan_id: 'RP_1',
      room_name: '豪华大床房',
      rate_plan_name: '含双早可取消',
      average_price: 480.5,
      currency: 'CNY',
      meal_plan: '含双早',
      meal_amount: 2,
      cancel_policy: '入住前 1 天可免费取消',
      bed_type: '1 张特大床',
      is_on_request: false,
      room_info: { size: '36' },
    }],
  };
  const html = helpers.renderAssistantTravelResults([rateResult]);
  assert.doesNotMatch(html, /道旅|RollingGo/);
  assert.match(html, /奢隐 · 房型参考/);
  assert.match(html, /豪华大床房/);
  assert.match(html, /¥480\.5/);
  assert.match(html, /含双早/);
  assert.match(html, /餐食 双早/);
  assert.match(html, /退改 可免费取消/);
  assert.match(html, /查看房型并预订/);
  assert.match(html, /<a class="travel-book-btn" href="https:\/\/rollinggo\.cn\/pages\/hotel\/detail\/index\?hotelId=102906" target="_blank" rel="noopener noreferrer">查看房型并预订<\/a>/, 'the raw-price view keeps the clickable booking link');

  const keywordRates = Array.from({ length: 10 }, (_, index) => ({
    ...rateResult.rates[0],
    rate_plan_id: `RP_K${index + 1}`,
    room_name: index < 4 ? '特级别墅, 2 间卧室 (Double, Pool)' : index < 8 ? 'Grand Villa, 2 Bedrooms (Double, Pool) 2 King Beds' : 'Double Grand Pool Villa',
    rate_plan_name: index % 2 === 0 ? '无早' : '双早',
    average_price: 6000 + index,
  }));
  const keywordResult = {
    ...rateResult,
    meal_type_filter: null,
    cancelable_filter: null,
    room_keyword_filter: '双卧',
    keyword_matched: true,
    rates: keywordRates,
  };
  const keywordHtml = helpers.renderAssistantTravelResults([keywordResult]);
  assert.match(keywordHtml, /房型 双卧/, 'the room keyword must be visible on the card board');
  assert.equal((keywordHtml.match(/travel-rate-card/g) || []).length, 10, 'all keyword-matched rate plans must be shown');
  assert.doesNotMatch(keywordHtml, /还有 \d+ 条报价/, 'matched rooms must not be hidden behind a card limit');
  assert.match(keywordHtml, /特级别墅, 2 间卧室/);
  assert.match(keywordHtml, /Grand Villa, 2 Bedrooms/);
  assert.match(keywordHtml, /Double Grand Pool Villa/);

  const missedResult = { ...keywordResult, keyword_matched: false };
  const missedHtml = helpers.renderAssistantTravelResults([missedResult]);
  assert.match(missedHtml, /未匹配到「双卧」的房型，以下为全部可选房型。/, 'an unmatched keyword must be disclosed above the cards');
  assert.equal((missedHtml.match(/travel-rate-card/g) || []).length, 8, 'unmatched fallback keeps the 8-card limit');
  assert.match(missedHtml, /还有 2 条报价/);

  const customerRateResult = {
    ...keywordResult,
    booking_url: undefined,
    customer_pricing: true,
    booking_disabled: true,
  };
  const customerRateHtml = helpers.renderAssistantTravelResults([customerRateResult]);
  assert.match(customerRateHtml, /<span class="travel-book-btn is-disabled" aria-disabled="true">联系奢隐专员预定<\/span>/, 'customer rate cards must use the non-clickable contact label');
  assert.equal((customerRateHtml.match(/联系奢隐专员预定/g) || []).length, 10, 'every customer rate card must show the contact label');
  assert.doesNotMatch(customerRateHtml, /查看房型并预订/, 'customer rate cards must not show the booking label');
  assert.doesNotMatch(customerRateHtml, /<a[^>]*travel-book-btn/, 'customer rate cards must not render a booking anchor');
  assert.doesNotMatch(customerRateHtml, /rollinggo\.cn\/pages\/hotel/, 'customer rate cards must not contain a booking URL');

  const otherHotel = { ...hotel, hotel_id: 'other-hotel', name: '另一家推荐酒店' };
  const targetedHtml = helpers.renderAssistantTravelResults([
    { ...searchResult, hotels: [hotel, otherHotel] },
    rateResult,
  ]);
  assert.match(targetedHtml, /杭州示例酒店/);
  assert.doesNotMatch(targetedHtml, /另一家推荐酒店/, 'a named hotel lookup must not show other recommended hotels');

  const unmatchedHtml = helpers.renderAssistantTravelResults([
    { ...searchResult, hotels: [otherHotel] },
    rateResult,
  ]);
  assert.doesNotMatch(unmatchedHtml, /另一家推荐酒店/, 'a rate lookup must not fall back to unrelated search results');
  assert.doesNotMatch(unmatchedHtml, /奢隐 · 酒店参考/, 'the unrelated hotel reference board should be omitted');
}

{
  const customerSearch = {
    ...searchResult,
    customer_pricing: true,
    booking_disabled: true,
    hotels: [{ ...hotel, booking_url: undefined, mini_program: undefined }],
  };
  const html = helpers.renderAssistantTravelResults([customerSearch]);
  assert.match(html, /<span class="travel-book-btn is-disabled" aria-disabled="true">联系奢隐专员预定<\/span>/, 'customer hotel cards must use the non-clickable contact label');
  assert.doesNotMatch(html, /查看房型并预订/, 'customer hotel cards must not show the booking label');
  assert.doesNotMatch(html, /<a[^>]*travel-book-btn/, 'customer hotel cards must not render a booking anchor');
  assert.doesNotMatch(html, /rollinggo\.cn\/pages\/hotel/, 'customer hotel cards must not contain a booking URL');
}

{
  const html = helpers.travelStaticBoard({
    kind: 'hotel_static_info',
    provider: 'rollinggo',
    live: true,
    retrieved_at: '2027-03-11T02:00:00.000Z',
    hotel: {
      name: '杭州示例酒店',
      star_rating: 5,
      address: '杭州市西湖区示例路 1 号',
      phone: '0571-12345678',
      facilities: ['停车场', '免费WiFi'],
      policy: { checkinFrom: '14:00:00', checkoutTo: '12:00:00', extraInfoList: [{ description: '押金', value: '500 元' }] },
      booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
    },
  });
  assert.match(html, /停车场/);
  assert.match(html, /免费WiFi/);
  assert.match(html, /14:00 后/);
  assert.match(html, /12:00 前/);
  assert.match(html, /押金/);
  assert.match(html, /500 元/);
}

{
  const html = helpers.travelStaticBoard({
    kind: 'hotel_static_info',
    provider: 'rollinggo',
    live: true,
    retrieved_at: '2027-03-11T02:00:00.000Z',
    customer_pricing: true,
    booking_disabled: true,
    hotel: {
      name: '杭州示例酒店',
      facilities: ['停车场'],
      policy: {},
      booking_url: undefined,
    },
  });
  assert.match(html, /<span class="travel-book-btn is-disabled" aria-disabled="true">联系奢隐专员预定<\/span>/, 'customer static hotel cards must use the non-clickable contact label');
  assert.doesNotMatch(html, /查看房型并预订/, 'customer static hotel cards must not show the booking label');
  assert.doesNotMatch(html, /<a[^>]*travel-book-btn/, 'customer static hotel cards must not render a booking anchor');
}

console.log('AI travel card regression tests passed');
