import assert from 'node:assert/strict';
import {
  createTravelProvider,
  isTravelProviderConfigured,
  UnavailableTravelProvider,
} from '../supabase/functions/ai-accounting/travel-provider.ts';
import { RollingGoTravelProvider } from '../supabase/functions/ai-accounting/rollinggo-provider.ts';
import { parseSseMessages } from '../supabase/functions/ai-accounting/mcp-http-client.ts';

const NOW = '2026-12-16T10:00:00.000Z';
const SEARCH_PAYLOAD = {
  success: true,
  message: '查询成功',
  nextPageToken: 'NEXT_PAGE_TOKEN',
  hotelInformationList: [
    {
      hotelId: 102906,
      bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
      name: '杭州阿里巴巴园区菲住布渴酒店',
      nameEn: 'Hangzhou Alibaba Future Hotel',
      brand: '菲住布渴',
      address: '浙江省杭州市余杭区高教路998号',
      starRating: 4,
      latitude: 30.123,
      longitude: 120.456,
      distanceInMeters: 500,
      price: { hasPrice: true, currency: 'CNY', lowestPrice: 395, message: '参考价' },
      areaCode: 'CN',
      tags: ['地铁周边', '亲子酒店'],
      hotelAmenities: ['免费WiFi', '停车场'],
      imageUrl: 'https://image.example/hotel.jpg',
    },
  ],
};
const STATIC_PAYLOAD = {
  success: true,
  code: 2000,
  message: '酒店静态信息获取成功',
  hotelStaticInfo: {
    basic: {
      name: '杭州阿里巴巴园区菲住布渴酒店',
      nameEn: 'Hangzhou Alibaba Future Hotel',
      brand: '菲住布渴',
      starRating: 4,
      description: '<p>酒店简介</p>',
      phone: '+86 571 1234 5678',
      country: '中国',
      city: '杭州',
    },
    location: { address: '浙江省杭州市余杭区高教路998号', latitude: 30.123, longitude: 120.456, businessDistrict: '未来科技城' },
    policy: { description: '<p>政策</p>' },
    facilities: ['免费WiFi', '停车场'],
    tags: ['地铁周边'],
    images: [{ url: 'https://image.example/main.jpg', isDefault: true }, { url: 'https://image.example/2.jpg', isDefault: false }],
  },
};
const TAGS_PAYLOAD = {
  success: true,
  tags: [
    { name: '免费WiFi', category: '核心设施' },
    { name: '当地连锁', category: '品牌' },
  ],
  usageGuide: {
    tagUsage: 'requiredTags 为硬性过滤，preferredBrands 为偏好加权',
    exampleRequest: '{"hotelTags":{"requiredTags":["免费WiFi"]}}',
  },
};
const RATE_PAYLOAD = {
  success: true,
  hotelId: 102906,
  name: '杭州阿里巴巴园区菲住布渴酒店',
  nameEn: 'Hangzhou Alibaba Future Hotel',
  checkIn: '2027-01-10',
  checkOut: '2027-01-12',
  bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
  roomRatePlans: [
    {
      roomName: 'Deluxe King',
      roomNameCn: '豪华大床房',
      ratePlanId: 'RP_1',
      ratePlanName: '含双早可取消',
      averagePrice: 480.5,
      bedTypeDescription: '1 张特大床',
      currency: 'CNY',
      mealAmount: 2,
      mealTypeStr: '含双早',
      isOnRequest: false,
      cancelPolicy: '入住前1天可免费取消',
      roomInfo: { hasWifi: true, hasWindow: true, maxOccupancy: 2, size: '36', smoking: '不可吸烟', images: 'https://image.example/room.jpg' },
    },
  ],
};

function rpcResponse(id, result, headers = {}) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function makeFakeFetch({ mode = 'json', failInitialAuth = false, expireFirstSession = false } = {}) {
  const calls = [];
  let initializeCount = 0;
  let toolCount = 0;
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init?.body || '{}');
    const headers = new Headers(init?.headers);
    calls.push({
      method: body.method,
      name: body.params?.name,
      args: body.params?.arguments,
      headers,
      body,
    });
    assert.equal(headers.get('authorization'), 'Bearer test-secret-key');
    if (body.method === 'initialize') {
      initializeCount += 1;
      if (failInitialAuth) {
        return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } });
      }
      return rpcResponse(body.id, { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake' } }, { 'mcp-session-id': `session-${initializeCount}` });
    }
    if (body.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }
    if (body.method === 'tools/call') {
      toolCount += 1;
      if (expireFirstSession && toolCount === 1) {
        return new Response('session not found', { status: 404 });
      }
      const name = body.params?.name;
      const payload = name === 'searchHotels' ? SEARCH_PAYLOAD : name === 'getHotelSearchTags' ? TAGS_PAYLOAD : name === 'getHotelStaticInfo' ? STATIC_PAYLOAD : name === 'getHotelDetail' ? RATE_PAYLOAD : null;
      if (!payload) return new Response('unknown tool', { status: 400 });
      if (mode === 'sse') {
        const event = { jsonrpc: '2.0', id: body.id, result: toolResult(payload) };
        return new Response(`event: message\ndata: ${JSON.stringify(event)}\n\n`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return rpcResponse(body.id, toolResult(payload));
    }
    return new Response('unknown method', { status: 400 });
  };
  return { fakeFetch, calls, getInitializeCount: () => initializeCount };
}

{
  const { fakeFetch, calls } = makeFakeFetch();
  const provider = new RollingGoTravelProvider({
    apiKey: 'test-secret-key',
    fetchImpl: fakeFetch,
    now: () => new Date(NOW),
  });
  const result = await provider.searchHotels({
    destination: '杭州',
    checkIn: '2027-01-10',
    checkOut: '2027-01-12',
    guests: 2,
    rooms: 1,
    limit: 5,
    starRatings: [4, 5],
    maxPricePerNight: 800,
    requiredTags: ['免费WiFi'],
    preferredBrands: ['菲住布渴'],
    distanceInMeters: 1500,
  });
  assert.equal(result.ok, true);
  assert.equal(result.provider, 'rollinggo');
  assert.equal(result.live, true);
  assert.equal(result.retrievedAt, NOW);
  assert.equal(result.page?.nextPageToken, 'NEXT_PAGE_TOKEN');
  assert.equal(result.data?.length, 1);
  const hotel = result.data?.[0];
  assert.equal(hotel?.providerHotelId, '102906');
  assert.equal(hotel?.name, '杭州阿里巴巴园区菲住布渴酒店');
  assert.equal(hotel?.referencePrice?.amount, 395);
  assert.equal(hotel?.referencePrice?.currency, 'CNY');
  assert.equal(hotel?.referencePrice?.isFinalPrice, false);
  assert.equal(hotel?.referencePrice?.capturedAt, NOW);
  assert.equal(hotel?.bookingUrl, 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906');
  assert.equal(hotel?.countryCode, 'CN');
  assert.deepEqual(hotel?.facilities, ['免费WiFi', '停车场']);

  const searchCall = calls.find((call) => call.method === 'tools/call' && call.name === 'searchHotels');
  assert.ok(searchCall);
  assert.equal(searchCall.args.place, '杭州');
  assert.equal(searchCall.args.placeType, '城市');
  assert.equal(searchCall.args.checkInParam.checkInDate, '2027-01-10');
  assert.equal(searchCall.args.checkInParam.stayNights, 2);
  assert.equal(searchCall.args.checkInParam.adultCount, 2);
  assert.deepEqual(searchCall.args.filterOptions.starRatings, [4, 5]);
  assert.equal(searchCall.args.filterOptions.distanceInMeter, 1500);
  assert.equal(searchCall.args.hotelTags.maxPricePerNight, 800);
  assert.deepEqual(searchCall.args.hotelTags.requiredTags, ['免费WiFi']);
  assert.deepEqual(searchCall.args.hotelTags.preferredBrands, ['菲住布渴']);
  assert.equal(searchCall.args.size, 5);
  assert.equal(searchCall.args.nextPageToken, undefined);
  assert.equal(searchCall.headers.get('mcp-session-id'), 'session-1');
  assert.equal(searchCall.headers.get('mcp-protocol-version'), '2025-06-18');

  const nextPage = await provider.searchHotels({
    destination: '杭州',
    checkIn: '2027-01-10',
    checkOut: '2027-01-12',
    nextPageToken: 'NEXT_PAGE_TOKEN',
  });
  assert.equal(nextPage.ok, true);
  const secondSearchCall = calls.filter((call) => call.method === 'tools/call' && call.name === 'searchHotels')[1];
  assert.equal(secondSearchCall.args.nextPageToken, 'NEXT_PAGE_TOKEN');

  const noDateSearch = await provider.searchHotels({ destination: '杭州' });
  assert.equal(noDateSearch.ok, true);
  const noDateSearchCall = calls.filter((call) => call.method === 'tools/call' && call.name === 'searchHotels').at(-1);
  assert.equal(noDateSearchCall.args.checkInParam, undefined, 'search dates must be omitted when the caller provides none');

  const tagsResult = await provider.getHotelSearchTags();
  assert.equal(tagsResult.ok, true);
  assert.deepEqual(tagsResult.data, [
    { name: '免费WiFi', category: '核心设施' },
    { name: '当地连锁', category: '品牌' },
  ]);
  assert.equal(tagsResult.usageGuide?.tagUsage, 'requiredTags 为硬性过滤，preferredBrands 为偏好加权');
  const tagsCall = calls.find((call) => call.method === 'tools/call' && call.name === 'getHotelSearchTags');
  assert.deepEqual(tagsCall.args, {});

  const staticResult = await provider.getHotelStaticInfo('102906');
  assert.equal(staticResult.ok, true);
  assert.equal(staticResult.data?.city, '杭州');
  assert.equal(staticResult.data?.country, '中国');
  assert.equal(staticResult.data?.phone, '+86 571 1234 5678');
  assert.equal(staticResult.data?.imageUrl, 'https://image.example/main.jpg');
  assert.equal(staticResult.data?.description, '<p>酒店简介</p>');
  assert.equal(staticResult.data?.policy?.description, '<p>政策</p>');
  assert.deepEqual(staticResult.data?.images, ['https://image.example/main.jpg', 'https://image.example/2.jpg']);
  const staticCall = calls.find((call) => call.method === 'tools/call' && call.name === 'getHotelStaticInfo');
  assert.equal(staticCall.args.hotelId, 102906);
  assert.deepEqual(staticCall.args.categories, ['basic', 'location', 'policy', 'facilities', 'images', 'tags']);

  const policyOnly = await provider.getHotelStaticInfo('102906', ['policy', 'facilities']);
  assert.equal(policyOnly.ok, true);
  const policyOnlyCall = calls.filter((call) => call.method === 'tools/call' && call.name === 'getHotelStaticInfo').at(-1);
  assert.deepEqual(policyOnlyCall.args.categories, ['policy', 'facilities']);

  const rateResult = await provider.checkAvailability('102906', {
    destination: '杭州',
    checkIn: '2027-01-10',
    checkOut: '2027-01-12',
    guests: 2,
    rooms: 1,
    mealType: 'DOUBLE_BREAKFAST',
    cancelable: 'CANCELABLE',
  });
  assert.equal(rateResult.ok, true);
  assert.equal(rateResult.data?.length, 1);
  const rate = rateResult.data?.[0];
  assert.equal(rate?.providerRateId, 'RP_1');
  assert.equal(rate?.roomName, '豪华大床房');
  assert.equal(rate?.amount, 480.5);
  assert.equal(rate?.mealAmount, 2);
  assert.equal(rate?.isFinalPrice, false);
  assert.equal(rate?.isOnRequest, false);
  assert.equal(rate?.roomInfo?.hasWifi, true);
  const rateCall = calls.find((call) => call.method === 'tools/call' && call.name === 'getHotelDetail');
  assert.equal(rateCall.args.hotelId, 102906);
  assert.deepEqual(rateCall.args.dateParam, { checkInDate: '2027-01-10', checkOutDate: '2027-01-12' });
  assert.deepEqual(rateCall.args.occupancyParam, { roomCount: 1, adultCount: 2, childCount: 0 });
  assert.deepEqual(rateCall.args.filter, { mealType: 'DOUBLE_BREAKFAST', cancelPolicy: 'CANCELABLE' });

  const legacyFilterResult = await provider.checkAvailability('102906', {
    destination: '杭州',
    checkIn: '2027-01-10',
    checkOut: '2027-01-12',
    guests: 2,
    rooms: 1,
    mealType: 'BREAKFAST_INCLUDED',
    cancelable: 'NON_CANCELABLE',
  });
  assert.equal(legacyFilterResult.ok, true);
  const legacyFilterCall = calls.filter((call) => call.method === 'tools/call' && call.name === 'getHotelDetail').at(-1);
  assert.deepEqual(legacyFilterCall.args.filter, { mealType: 'WITH_BREAKFAST', cancelPolicy: 'NON_CANCELABLE' });
  assert.equal(legacyFilterCall.args.filter.cancelable, undefined, 'the live supplier expects cancelPolicy, not cancelable');

  const beforeWrites = calls.length;
  const confirm = await provider.confirmPrice('RP_1');
  const booking = await provider.createBooking('RP_1', { firstName: '三' });
  const orders = await provider.listOrders();
  assert.equal(confirm.ok, false);
  assert.equal(booking.ok, false);
  assert.equal(orders.ok, false);
  assert.match(confirm.warning || '', /OAuth|只读/);
  assert.equal(calls.length, beforeWrites, 'disabled write methods must not call the supplier');
}

{
  const { fakeFetch } = makeFakeFetch();
  const provider = new RollingGoTravelProvider({
    apiKey: 'test-secret-key',
    fetchImpl: fakeFetch,
    now: () => new Date(NOW),
    rateLimitQps: 5,
  });
  const started = Date.now();
  await provider.searchHotels({ destination: '杭州', checkIn: '2027-01-10', checkOut: '2027-01-12' });
  await provider.searchHotels({ destination: '杭州', checkIn: '2027-01-10', checkOut: '2027-01-12' });
  assert.ok(Date.now() - started >= 180, 'provider must space supplier calls under the documented 5 QPS quota');
}

{
  const { fakeFetch } = makeFakeFetch({ mode: 'sse' });
  const provider = new RollingGoTravelProvider({
    apiKey: 'test-secret-key',
    fetchImpl: fakeFetch,
    now: () => new Date(NOW),
  });
  const result = await provider.searchHotels({ destination: '杭州', checkIn: '2027-01-10', checkOut: '2027-01-12' });
  assert.equal(result.ok, true);
  assert.equal(result.data?.[0]?.name, '杭州阿里巴巴园区菲住布渴酒店');
}

{
  const { fakeFetch, getInitializeCount } = makeFakeFetch({ expireFirstSession: true });
  const provider = new RollingGoTravelProvider({
    apiKey: 'test-secret-key',
    fetchImpl: fakeFetch,
    now: () => new Date(NOW),
  });
  const result = await provider.searchHotels({ destination: '杭州', checkIn: '2027-01-10', checkOut: '2027-01-12' });
  assert.equal(result.ok, true);
  assert.equal(getInitializeCount(), 2, 'a stale MCP session must re-initialize exactly once');
}

{
  const { fakeFetch } = makeFakeFetch({ failInitialAuth: true });
  const provider = new RollingGoTravelProvider({
    apiKey: 'test-secret-key',
    fetchImpl: fakeFetch,
  });
  const result = await provider.searchHotels({ destination: '杭州', checkIn: '2027-01-10', checkOut: '2027-01-12' });
  assert.equal(result.ok, false);
  assert.match(result.warning || '', /查询未能完成|授权暂不可用/, 'provider failures must be a safe hint, not the supplier HTTP body');
  assert.doesNotMatch(result.warning || '', /unauthorized|HTTP 401|invalid/i, 'supplier error text and status details must not be echoed');
  assert.doesNotMatch(result.warning || '', /test-secret-key/);
}

{
  const emptyProvider = createTravelProvider(() => undefined);
  assert.ok(emptyProvider instanceof UnavailableTravelProvider);
  const emptyResult = await emptyProvider.searchHotels({ destination: '杭州' });
  assert.equal(emptyResult.ok, false);
  assert.match(emptyResult.warning || '', /尚未配置/);

  const configuredEnv = (name) => ({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'test-secret-key' }[name]);
  assert.equal(isTravelProviderConfigured(configuredEnv), true);
  assert.equal(isTravelProviderConfigured((name) => (name === 'TRAVEL_PROVIDER' ? 'rollinggo' : undefined)), false);
  assert.equal(isTravelProviderConfigured((name) => ({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'k', TRAVEL_SEARCH_ENABLED: 'false' }[name])), false);
  const provider = createTravelProvider(configuredEnv);
  assert.ok(provider instanceof RollingGoTravelProvider);

  const missingKeyProvider = createTravelProvider((name) => (name === 'TRAVEL_PROVIDER' ? 'rollinggo' : undefined));
  assert.ok(missingKeyProvider instanceof UnavailableTravelProvider);
  const missingKeyResult = await missingKeyProvider.searchHotels({ destination: '杭州' });
  assert.match(missingKeyResult.warning || '', /实时旅行查询配置不完整/);
  assert.doesNotMatch(missingKeyResult.warning || '', /ROLLINGGO|RollingGo|道旅/);

  const disabledProvider = createTravelProvider((name) => ({ TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'k', TRAVEL_SEARCH_ENABLED: 'false' }[name]));
  assert.ok(disabledProvider instanceof UnavailableTravelProvider);
  const disabledResult = await disabledProvider.searchHotels({ destination: '杭州' });
  assert.match(disabledResult.warning || '', /暂未开启|尚未配置/);

  const unknownProvider = createTravelProvider((name) => (name === 'TRAVEL_PROVIDER' ? 'unknown' : undefined));
  assert.ok(unknownProvider instanceof UnavailableTravelProvider);
}

{
  const parsed = parseSseMessages('event: message\ndata: {"id":1,"result":{"ok":true}}\n\ndata: {"id":2}\n\n');
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { id: 1, result: { ok: true } });
}

console.log('Travel provider regression contract tests passed');
