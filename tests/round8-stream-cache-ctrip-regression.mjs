import assert from 'node:assert/strict';
import { runTravelHotelComparison } from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { createTravelQuoteStream } from '../supabase/functions/ai-accounting/travel-quote-stream.ts';
import { TravelQueryCache } from '../supabase/functions/ai-accounting/travel-query-cache.ts';
import { makeMcpServer, routerFetch } from './support/mcp-fake.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const CHECK_IN = '2027-03-15';
const CHECK_OUT = '2027-03-17';
const trivagoServer = makeMcpServer({
  url: 'https://mcp.trivago.com/mcp',
  handlers: {
    'trivago-accommodation-search': async () => {
      await sleep(10);
      return {
        accommodations: [{
          accommodation_id: '100-1', accommodation_name: 'Rosewood Guangzhou', country_city: 'Guangzhou, China',
          deals: [{
            advertiser: 'Trip.com', price_per_night: '¥1,000', price_per_stay: '¥2,000', currency: 'CNY',
            deal_url: 'https://www.trivago.com/deal/example',
            price_attributes: [{ id: 'breakfastIncluded', name: 'Breakfast included' }],
          }],
        }],
      };
    },
  },
});
const skiplaggedServer = makeMcpServer({
  url: 'https://mcp.skiplagged.com/mcp',
  handlers: {
    sk_hotels_search: async () => {
      await sleep(50);
      return { results: [{ id: '12345', name: 'Rosewood Guangzhou' }] };
    },
    sk_hotel_details: () => ({
      hotelId: '12345', priceCurrency: 'CNY',
      rooms: [{
        title: 'Deluxe King Room', pricePerNightInDollars: 950, totalPriceInDollars: 1900,
        currency: 'CNY', mealPlan: 'Breakfast for 2', freeCancellation: true, refundable: true,
        bedTypes: ['1 King Bed'], bookingLink: 'https://www.skiplagged.com/example',
      }],
    }),
  },
});
const flybestServer = makeMcpServer({
  url: 'https://ai.flybest.org/mcp',
  handlers: {
    sabre_hotel_rates_coded: () => ({
      truncated: true,
      rates: [{
        room_name: 'Two Bedroom Pool Villa', rate_name: 'Member Rate',
        total_price: 5000, currency: 'CNY', pretax_room_total: 4000,
        meal_plan: 'Breakfast for 2', refundable: true, bed_type: '2 Bedrooms',
        cancellation_policy: 'Free cancellation until 2027-03-13 18:00',
      }],
    }),
  },
});
const router = routerFetch([trivagoServer, skiplaggedServer, flybestServer]);
const env = values => name => values[name];
const comparisonContext = (overrides = {}) => ({
  env: env({}), fetchImpl: router, rows: [], settingsReady: true, ...overrides,
});
const input = (overrides = {}) => ({
  hotelName: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
  checkIn: CHECK_IN, checkOut: CHECK_OUT, adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY',
  ...overrides,
});
const parseSse = text => text.split(/\n\n/).map(chunk => chunk.split('\n')
  .filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n'))
  .filter(Boolean).map(value => JSON.parse(value));
const readStreamEvents = async (stream) => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return parseSse(text);
};

// A09: real channel events arrive as each adapter settles. Trivago is fast,
// Skiplagged is slow; the completion event is the final snapshot.
{
  const stream = createTravelQuoteStream(input(), comparisonContext(), {
    requestId: 'stream-demo-1', conversationId: 'chat-demo', customerPricing: false,
  });
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  const events = parseSse(text);
  assert.deepEqual(events.map(event => event.type), [
    'query_started', 'channel_started', 'channel_started', 'channel_result', 'channel_result', 'query_completed',
  ]);
  assert.equal(events[0].request_id, 'stream-demo-1');
  assert.equal(events[0].conversation_id, 'chat-demo');
  assert.equal(events.at(-1).request_id, 'stream-demo-1');
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3, 4, 5, 6]);
  assert.equal(events.every(event => event.customer_pricing === false), true);
  assert.equal(events[0].plan.selected.map(item => item.channel_id).sort().join(','), 'skiplagged,trivago');
  assert.deepEqual(events.filter(event => event.type === 'channel_started').map(event => event.channel_label).sort(), ['公开住宿价渠道一', '公开住宿价渠道二']);
  const resultEvents = events.filter(event => event.type === 'channel_result');
  assert.deepEqual(resultEvents.map(event => event.row.channel_label), ['公开住宿价渠道一', '公开住宿价渠道二'], 'fast Trivago result arrives before slow Skiplagged');
  const completed = events.at(-1);
  assert.equal(completed.result.rows.length, 2);
  assert.equal(completed.result.rows.find(row => row.channel_id === 'trivago').offers[0].total_price, 2000);
  assert.equal(completed.result.rows.find(row => row.channel_id === 'skiplagged').offers[0].total_price, 1900);
  for (const event of resultEvents) {
    const finalRow = completed.result.rows.find(row => row.row_id === event.row_id);
    assert.deepEqual(event.row, finalRow, 'the streamed row is the exact final row');
  }
  assert.equal(completed.result.rows.every(row => row.row_id && row.offers.every(offer => offer.offer_id)), true);
  assert.equal(completed.result.planning.cache.hits.length, 0);
  assert.equal(completed.elapsed_ms >= 0, true);
}

// Row/offer ids are salted per request, not a stable FNV lookup table of the
// real channel id. Within one result the streamed and final ids still match
// (checked above), while two separate requests cannot be linked by comparing
// ids for the same channel.
{
  const first = await runTravelHotelComparison(input(), comparisonContext());
  const second = await runTravelHotelComparison(input(), comparisonContext());
  const firstTrivago = first.rows.find(row => row.channel_id === 'trivago');
  const secondTrivago = second.rows.find(row => row.channel_id === 'trivago');
  assert.notEqual(firstTrivago.row_id, secondTrivago.row_id, 'row ids must not be a cross-request channel fingerprint');
  assert.notEqual(firstTrivago.offers[0].offer_id, secondTrivago.offers[0].offer_id, 'offer ids must be request-scoped too');
  assert.ok(firstTrivago.row_id && firstTrivago.offers[0].offer_id);
}

// A06/A09: the same stream for a customer is the server-side allow-list shape.
{
  const stream = createTravelQuoteStream(input(), comparisonContext({ customerTravelView: true }), {
    requestId: 'stream-demo-2', conversationId: null, customerPricing: true,
  });
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  const events = parseSse(text);
  assert.equal(events[0].customer_pricing, true);
  assert.deepEqual(Object.keys(events[0].plan).sort(), ['mode', 'selected']);
  assert.equal(events[0].plan.selected.every(item => !('channel_id' in item)), true);
  const completed = events.at(-1);
  assert.equal(completed.result.customer_pricing, true);
  assert.equal(completed.result.customer_sanitized, true);
  assert.equal('planning' in completed.result, false);
  assert.equal('customer_quotes' in completed.result, false);
  for (const event of events.filter(event => event.type === 'channel_result')) {
    assert.equal('channel_id' in event.row, false);
    assert.equal('latency_ms' in event.row, false);
    for (const offer of event.row.offers) {
      assert.equal('commission' in offer, false);
      assert.equal('points' in offer, false);
    }
  }
  assert.equal(completed.result.rows.some(row => row.channel_label === '海外公开价'), true);
  assert.equal(JSON.stringify(events).includes('"channel_id"'), false);
}

// Cache: repeated identical internal request reuses successful channel results
// within the caller's scope; a refresh of one channel only re-queries that
// channel; a different scope is never shared.
{
  trivagoServer.calls.length = 0;
  skiplaggedServer.calls.length = 0;
  const store = new TravelQueryCache({ ttlMs: 60_000 });
  const context = comparisonContext({ cache: { scopeId: 'cache-user-a:internal', store } });
  const first = await runTravelHotelComparison(input(), context);
  const firstTrivagoCalls = trivagoServer.calls.filter(call => call.method === 'tools/call').length;
  const firstSkiplaggedCalls = skiplaggedServer.calls.filter(call => call.method === 'tools/call').length;
  assert.equal(firstTrivagoCalls, 1);
  assert.equal(firstSkiplaggedCalls, 2, 'Skiplagged search + details');
  const firstRetrieved = first.rows.map(row => row.retrieved_at);

  const second = await runTravelHotelComparison(input(), context);
  assert.equal(trivagoServer.calls.filter(call => call.method === 'tools/call').length, firstTrivagoCalls, 'cache hit must not call Trivago again');
  assert.equal(skiplaggedServer.calls.filter(call => call.method === 'tools/call').length, firstSkiplaggedCalls, 'cache hit must not call Skiplagged again');
  assert.deepEqual(second.rows.map(row => row.retrieved_at), firstRetrieved, 'cache reuse keeps the actual retrieval time');
  assert.equal(second.rows.every(row => row.cache_hit === true), true);
  assert.deepEqual(second.planning.cache.hits.sort(), ['skiplagged', 'trivago']);
  assert.deepEqual(second.planning.cache.misses, []);

  const refreshed = await runTravelHotelComparison(input(), {
    ...context,
    cache: { ...context.cache, refreshChannels: ['trivago'] },
  });
  assert.equal(trivagoServer.calls.filter(call => call.method === 'tools/call').length, firstTrivagoCalls + 1, 'only the refreshed channel is re-queried');
  assert.equal(skiplaggedServer.calls.filter(call => call.method === 'tools/call').length, firstSkiplaggedCalls, 'unselected channel remains cached');
  assert.deepEqual(refreshed.planning.cache.hits, ['skiplagged']);
  assert.deepEqual(refreshed.planning.cache.misses, ['trivago']);

  const otherScope = await runTravelHotelComparison(input(), {
    ...context,
    cache: { scopeId: 'cache-user-b:internal', store },
  });
  assert.equal(trivagoServer.calls.filter(call => call.method === 'tools/call').length, firstTrivagoCalls + 2, 'a different account scope must not reuse cached prices');
  assert.equal(skiplaggedServer.calls.filter(call => call.method === 'tools/call').length, firstSkiplaggedCalls + 2);
  assert.equal(otherScope.rows.every(row => row.cache_hit === false), true);
}

// ttlMs: 0 means the model tool path must not read a persisted direct-quote
// cache entry; it may only coalesce a request that is currently in flight.
{
  trivagoServer.calls.length = 0;
  skiplaggedServer.calls.length = 0;
  const store = new TravelQueryCache({ ttlMs: 60_000 });
  const context = comparisonContext({ cache: { scopeId: 'ttl-zero-user:internal', store } });
  await runTravelHotelComparison(input(), context);
  const directTrivagoCalls = trivagoServer.calls.filter(call => call.method === 'tools/call').length;
  const directSkiplaggedCalls = skiplaggedServer.calls.filter(call => call.method === 'tools/call').length;

  const modelPath = await runTravelHotelComparison(input(), {
    ...context,
    cache: { ...context.cache, ttlMs: 0 },
  });
  assert.equal(trivagoServer.calls.filter(call => call.method === 'tools/call').length, directTrivagoCalls + 1, 'ttl=0 must not reuse the direct-quote Trivago cache');
  assert.equal(skiplaggedServer.calls.filter(call => call.method === 'tools/call').length, directSkiplaggedCalls + 2, 'ttl=0 must not reuse the direct-quote Skiplagged cache');
  assert.equal(modelPath.rows.every(row => row.cache_hit === false), true);

  const cacheOnly = new TravelQueryCache({ ttlMs: 60_000 });
  cacheOnly.set('same-key', 'old-value');
  let loaderCalls = 0;
  const zero = await cacheOnly.getOrLoad('same-key', async () => {
    loaderCalls += 1;
    return 'fresh-value';
  }, () => true, 0);
  assert.equal(zero.value, 'fresh-value');
  assert.equal(zero.cacheHit, false);
  assert.equal(loaderCalls, 1, 'ttl=0 skips the cached entry and calls the loader');
}

// One channel processing/store exception must become a safe failed row and
// still end with query_completed; other channels keep their offers.
{
  trivagoServer.calls.length = 0;
  const failingStore = {
    delete() {},
    async getOrLoad(key, loader) {
      if (String(key).includes('"channel":"skiplagged"')) throw new Error('simulated channel processing failure');
      return { value: await loader(), cacheHit: false, shared: false };
    },
  };
  const stream = createTravelQuoteStream(input(), comparisonContext({
    cache: { scopeId: 'task-boundary-user:internal', store: failingStore },
  }), { requestId: 'stream-boundary', conversationId: null, customerPricing: false });
  const events = await readStreamEvents(stream);
  assert.equal(events.at(-1).type, 'query_completed', 'a channel exception must not replace the final snapshot with query_error');
  const rows = events.at(-1).result.rows;
  assert.equal(rows.length, 2);
  const failed = rows.find(row => row.channel_id === 'skiplagged');
  const ok = rows.find(row => row.channel_id === 'trivago');
  assert.equal(failed.status, 'error');
  assert.equal(failed.error_code, 'QUERY_FAILED');
  assert.equal(failed.offers.length, 0);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.offers.length, 1, 'the successful channel survives another channel exception');
  assert.equal(trivagoServer.calls.filter(call => call.method === 'tools/call').length >= 1, true);
}

// Concurrent identical requests share one in-flight supplier call per channel.
{
  trivagoServer.calls.length = 0;
  skiplaggedServer.calls.length = 0;
  const store = new TravelQueryCache({ ttlMs: 60_000 });
  const context = comparisonContext({ cache: { scopeId: 'dedupe-user:internal', store } });
  const [first, second] = await Promise.all([
    runTravelHotelComparison(input(), context),
    runTravelHotelComparison(input(), context),
  ]);
  assert.equal(trivagoServer.calls.filter(call => call.method === 'tools/call').length, 1, 'identical Trivago request is coalesced');
  assert.equal(skiplaggedServer.calls.filter(call => call.method === 'tools/call').length, 2, 'identical Skiplagged request is coalesced');
  assert.equal(first.rows.length, 2);
  assert.equal(second.rows.length, 2);
  assert.equal(first.rows.some(row => row.cache_hit === true) || second.rows.some(row => row.cache_hit === true), true);
}

// FlyBest asks the supplier for up to 400 cheapest-first rows (not the former
// six-row cap) and surfaces a supplier-reported truncation flag to the UI.
{
  flybestServer.calls.length = 0;
  const flybestRows = ['rollinggo', 'trivago', 'skiplagged', 'mytour', 'flybest', 'liteapi', 'directrate', 'ctrip', 'kiwi', 'viator']
    .map(id => ({ channel_id: id, preference_configured: true, enabled: id === 'flybest', is_default: id === 'flybest' }));
  const result = await runTravelHotelComparison(input({ channels: ['flybest'] }), {
    env: env({ FLYBEST_ACCESS_TOKEN: 'flybest_synthetic_token' }),
    rows: flybestRows,
    fetchImpl: router,
    settingsReady: true,
    confirmedHotelProfiles: [{
      hotelName: 'Rosewood Guangzhou', city: 'Guangzhou',
      chainCode: 'MC', hotelCode: '12345', perksEligibility: 'confirmed',
    }],
  });
  const row = result.rows[0];
  assert.equal(row.channel_id, 'flybest');
  assert.equal(row.status, 'ok');
  assert.equal(row.offers[0].price_kind, 'perks');
  assert.equal(row.offers[0].commission_estimate, 320, 'runtime still uses the verified CNY pretax base at 8%');
  assert.equal(row.match_summary.upstream_truncated, true, 'the supplier truncation flag is exposed, not confused with local truncation');
  const call = flybestServer.calls.find(item => item.name === 'sabre_hotel_rates_coded');
  assert.ok(call);
  assert.equal(call.args.max_rows, 400, 'FlyBest must not cap at six rows before our own matching');
  assert.equal(call.args.with_perks, true);
}

// Ctrip Wendao: explicit internal/customer reference text is separate from a
// structured quote; customer default/all never auto-call it; customer summary
// is sanitized and cannot carry a price/commission structure.
{
  let ctripCalls = 0;
  let ctripAnswer = '公开参考摘要：双早，入住前可取消。';
  const ctripFetch = async (url, init) => {
    if (String(url).includes('wendao-skill-prod.ctrip.com')) {
      ctripCalls += 1;
      return new Response(JSON.stringify({ answer: ctripAnswer }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return router(url, init);
  };
  const ctripEnv = env({
    CTRIP_WENDAO_TOKEN: 'ctrip_synthetic_token',
    TRAVEL_CHANNEL_TRIVAGO_ENABLED: 'false',
    TRAVEL_CHANNEL_SKIPLAGGED_ENABLED: 'false',
  });
  const ctripRows = ['rollinggo', 'trivago', 'skiplagged', 'mytour', 'flybest', 'liteapi', 'directrate', 'ctrip', 'kiwi', 'viator']
    .map(id => ({ channel_id: id, preference_configured: true, enabled: id === 'ctrip', is_default: id === 'ctrip' }));
  const ctripContext = customerView => ({
    env: ctripEnv, rows: ctripRows, fetchImpl: ctripFetch, settingsReady: true, ...(customerView ? { customerTravelView: true } : {}),
  });

  const ctripDefaultCustomer = await runTravelHotelComparison(input(), ctripContext(true));
  assert.equal(ctripCalls, 0, 'customer default must not auto-call Ctrip');
  assert.equal(ctripDefaultCustomer.rows.length, 0);

  const ctripAllCustomer = await runTravelHotelComparison(input({ channels: ['all'] }), ctripContext(true));
  assert.equal(ctripCalls, 0, 'customer all must not auto-call Ctrip');
  assert.equal(ctripAllCustomer.rows.length, 0);

  const explicitCustomer = await runTravelHotelComparison(input({ channels: ['ctrip'] }), ctripContext(true));
  assert.equal(ctripCalls, 1);
  assert.equal(explicitCustomer.rows.length, 1);
  const customerRow = explicitCustomer.rows[0];
  assert.equal(customerRow.channel_label, '携程问道');
  assert.equal(customerRow.offers.length, 1);
  assert.equal(customerRow.offers[0].price_kind, 'reference_text');
  assert.equal('total_price' in customerRow.offers[0], false, 'a natural-language summary must not become a structured price');
  assert.equal('channel_id' in customerRow, false);
  assert.equal('customer_quotes' in explicitCustomer, false);
  assert.equal(JSON.stringify(explicitCustomer).includes('佣金'), false);

  ctripAnswer = '摘要：FlyBest 佣金 300；RollingGo 更低。';
  const unsafeCustomer = await runTravelHotelComparison(input({ channels: ['ctrip'] }), ctripContext(true));
  assert.equal(unsafeCustomer.rows[0].offers[0].price_kind, 'reference_text');
  assert.equal(unsafeCustomer.rows[0].offers[0].reference_text.includes('FlyBest'), false);
  assert.equal(unsafeCustomer.rows[0].offers[0].reference_text.includes('RollingGo'), false);
  assert.equal(unsafeCustomer.rows[0].offers[0].reference_text.includes('300'), false);

  const internal = await runTravelHotelComparison(input(), ctripContext(false));
  assert.equal(internal.rows.length, 1);
  assert.equal(internal.rows[0].channel_id, 'ctrip');
  assert.equal(internal.rows[0].channel_label, '独立授权渠道一');
  assert.equal(internal.rows[0].offers[0].reference_text.includes('FlyBest'), false, 'internal reference text is neutralized like other internal source labels');
  assert.equal(internal.rows[0].offers[0].reference_text.includes('权益价渠道'), true);
  assert.equal(internal.rows[0].offers[0].reference_text.includes('佣金'), true);

  ctripAnswer = '摘要：飞猪和去哪儿同房型更便宜，返现较多。';
  const extraBrandCustomer = await runTravelHotelComparison(input({ channels: ['ctrip'] }), ctripContext(true));
  const sanitized = extraBrandCustomer.rows[0].offers[0].reference_text;
  assert.equal(/飞猪|去哪儿|返现/.test(sanitized), false, 'unlisted-in-old-list OTA brands and cashback wording must not pass through');
  assert.equal(sanitized.length > 0, true);
}

console.log('Round 8 stream/cache/Ctrip regression passed: real SSE sequencing, customer-safe projections, cache hit/dedupe/refresh/scope isolation and Ctrip explicit reference sanitization');
