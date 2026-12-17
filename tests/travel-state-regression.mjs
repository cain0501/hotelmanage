import assert from 'node:assert/strict';
import { extractRecentTravelSearch, loadRecentTravelSearch } from '../supabase/functions/ai-accounting/travel-state.ts';

const searchResult = {
  travel_reference: {
    kind: 'hotel_reference_search',
    retrieved_at: '2027-03-11T02:00:00.000Z',
    next_page_token: 'NEXT_PAGE_TOKEN',
    query: {
      destination: '杭州西溪湿地',
      check_in: '2027-03-11',
      check_out: '2027-03-12',
      required_tags: ['免费WiFi'],
    },
    hotels: [{ hotel_id: '1' }, { hotel_id: '2' }],
  },
};

{
  const state = extractRecentTravelSearch(searchResult, '2027-03-11T02:00:01.000Z');
  assert.deepEqual(state, {
    retrieved_at: '2027-03-11T02:00:00.000Z',
    query: {
      destination: '杭州西溪湿地',
      check_in: '2027-03-11',
      check_out: '2027-03-12',
      required_tags: ['免费WiFi'],
    },
    next_page_token: 'NEXT_PAGE_TOKEN',
    displayed_count: 2,
  });
  assert.equal(extractRecentTravelSearch({ travel_reference: { kind: 'hotel_rate_plans' } }, 'now'), null);
  assert.equal(extractRecentTravelSearch(null, 'now'), null);
}

function makeClient(data, error = null) {
  const calls = [];
  const chain = {
    select(fields) { calls.push(['select', fields]); return this; },
    eq(column, value) { calls.push(['eq', column, value]); return this; },
    gte(column, value) { calls.push(['gte', column, value]); return this; },
    order(column, options) { calls.push(['order', column, options]); return this; },
    limit(value) { calls.push(['limit', value]); return this; },
    maybeSingle() { calls.push(['maybeSingle']); return Promise.resolve({ data, error }); },
  };
  return {
    calls,
    client: { from(table) { calls.push(['from', table]); return chain; } },
  };
}

{
  const { client, calls } = makeClient({ result: searchResult, created_at: '2027-03-11T02:00:01.000Z' });
  const state = await loadRecentTravelSearch(client, {
    conversationId: 'conversation-1',
    userId: 'user-1',
    now: new Date('2027-03-11T02:30:00.000Z'),
  });
  assert.equal(state?.next_page_token, 'NEXT_PAGE_TOKEN');
  assert.ok(calls.some(([method, column, value]) => method === 'eq' && column === 'tool_name' && value === 'search_travel_hotels'));
  assert.ok(calls.some(([method, column, value]) => method === 'eq' && column === 'status' && value === 'completed'));
  assert.ok(calls.some(([method, column, value]) => method === 'gte' && column === 'created_at' && value === '2027-03-11T00:30:00.000Z'));
  assert.ok(calls.some(([method, column, value]) => method === 'eq' && column === 'conversation_id' && value === 'conversation-1'));
  assert.ok(calls.some(([method, column, value]) => method === 'eq' && column === 'user_id' && value === 'user-1'));
}

{
  const { client } = makeClient(null, { message: 'network down' });
  const state = await loadRecentTravelSearch(client, { conversationId: 'conversation-1', userId: 'user-1' });
  assert.equal(state, null);
  const { client: emptyClient, calls } = makeClient(null);
  const skipped = await loadRecentTravelSearch(emptyClient, { conversationId: null, userId: 'user-1' });
  assert.equal(skipped, null);
  assert.equal(calls.length, 0, 'missing conversation id must not query the tool log');
}

console.log('Travel state regression tests passed');
