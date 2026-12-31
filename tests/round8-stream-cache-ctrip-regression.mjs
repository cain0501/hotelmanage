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
const router = routerFetch([trivagoServer, skiplaggedServer]);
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
}

console.log('Round 8 stream/cache/Ctrip regression passed: real SSE sequencing, customer-safe projections, cache hit/dedupe/refresh/scope isolation and Ctrip explicit reference sanitization');
