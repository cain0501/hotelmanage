import assert from 'node:assert/strict';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import {
  annotateRecentTravelContext,
  annotateTravelReference,
  buildTravelFactBook,
  extractTravelFactRefs,
  renderTravelFactAnswer,
  travelAnswerLooksFactual,
} from '../supabase/functions/ai-accounting/travel-facts.ts';
import {
  applyTravelScopeDeclaration,
  applyTravelScopeToToolArgs,
  emptyTravelScope,
  hydrateTravelScope,
  rememberTravelScopeExclusions,
  safeTravelScope,
} from '../supabase/functions/ai-accounting/travel-scope.ts';

const env = name => ({
  TRAVEL_PROVIDER: 'rollinggo',
  ROLLINGGO_API_KEY: 'rollinggo_synthetic_key',
  DIRECTRATE_API_KEY: 'directrate_synthetic_key',
  FLYBEST_ACCESS_TOKEN: 'flybest_synthetic_token',
}[name]);
const views = mergeTravelChannelSettings(
  travelChannelStatuses(env),
  ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator']
    .map(channel_id => ({ channel_id, preference_configured: true, enabled: true, is_default: true })),
  new Date('2027-01-01T00:00:00Z'),
);

const hotelReference = (overrides = {}) => ({
  kind: 'hotel_channel_comparison',
  customer_pricing: false,
  retrieved_at: '2027-03-01T03:00:00.000Z',
  query: {
    hotel_name: 'Rosewood Guangzhou', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
    check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 1,
    adults_per_room: 2, children: 0, child_ages: [], currency: 'CNY',
  },
  rows: [{
    channel_id: 'trivago', channel_label: '公开住宿价渠道一', status: 'ok',
    retrieved_at: '2027-03-01T03:00:00.000Z',
    offers: [{
      offer_id: 'same-offer', price_kind: 'cash', currency: 'CNY',
      price_per_night: 1000, total_price: 2000, room_name: 'King Room', bed_class: 'king',
      meal_plan: '含早餐', cancellation_class: 'unknown', tax_included: null,
    }],
  }],
  ...overrides,
});

// Fact references are unique per batch/row/offer even when supplier ids repeat.
{
  const first = annotateTravelReference(hotelReference(), 'B1');
  const second = annotateTravelReference(hotelReference({
    rows: [{
      ...hotelReference().rows[0],
      offers: [{ ...hotelReference().rows[0].offers[0], price_per_night: 1100, total_price: 2200 }],
    }],
  }), 'B2');
  const sameIdOtherRow = annotateTravelReference(hotelReference({
    rows: [
      hotelReference().rows[0],
      { ...hotelReference().rows[0], channel_id: 'flybest', channel_label: '权益价渠道二' },
    ],
  }), 'B3');
  assert.equal(first.fact_batch_id, 'B1');
  assert.notEqual(first.rows[0].offers[0].fact_ref, second.rows[0].offers[0].fact_ref);
  assert.notEqual(sameIdOtherRow.rows[0].offers[0].fact_ref, sameIdOtherRow.rows[1].offers[0].fact_ref);
  assert.equal(first.rows[0].offers[0].fact_ref, 'B1.R1.O1');

  const book = buildTravelFactBook([
    { batchId: 'B1', reference: first },
    { batchId: 'B2', reference: second },
  ], { audience: 'internal' });
  assert.equal(book.byRef.has('B1.R1.O1'), false, 'the older same-scope channel row is superseded');
  assert.equal(book.byRef.has('B2.R1.O1'), true);
  assert.equal(book.items.length, 1);
  assert.equal(book.items[0].item.price_per_night, 1100, 'the latest refreshed value is the only current fact');
  const staleAnswer = renderTravelFactAnswer(book, [{ fact_ref: 'B1.R1.O1' }]);
  assert.match(staleAnswer, /CNY 1100/);
  assert.doesNotMatch(staleAnswer, /CNY 1000/);
  assert.match(renderTravelFactAnswer(book, []), /CNY 1100/, 'no refs degrades to the server summary');
}

// Different hotels/dates stay separate scopes; customer facts drop points
// offers even if a malformed client result includes one.
{
  const otherHotel = annotateTravelReference(hotelReference({
    query: { ...hotelReference().query, hotel_name: 'Sheraton Guangzhou Hotel' },
  }), 'B1');
  const current = annotateTravelReference(hotelReference(), 'B2');
  const book = buildTravelFactBook([
    { batchId: 'B1', reference: otherHotel },
    { batchId: 'B2', reference: current },
  ], { audience: 'internal' });
  assert.equal(book.items.length, 2, 'different hotels must not supersede each other');
  const answer = renderTravelFactAnswer(book, [{ fact_ref: 'B1.R1.O1' }, { fact_ref: 'B2.R1.O1' }]);
  assert.match(answer, /Sheraton Guangzhou Hotel/);
  assert.match(answer, /Rosewood Guangzhou/);

  const customerPoints = annotateTravelReference(hotelReference({
    customer_pricing: true,
    rows: [{
      channel_label: '高端权益价', status: 'ok', retrieved_at: '2027-03-01T03:00:00.000Z',
      offers: [
        { offer_id: 'points-should-hide', price_kind: 'points', currency: 'CNY', points_per_night: 56000 },
        { ...hotelReference().rows[0].offers[0], offer_id: 'cash-safe' },
      ],
    }],
  }), 'B1');
  const customerBook = buildTravelFactBook([{ batchId: 'B1', reference: customerPoints }], { audience: 'customer' });
  assert.equal(customerBook.items.length, 1);
  assert.equal(customerBook.items[0].item.offer_id, 'cash-safe');
  const customerAnswer = renderTravelFactAnswer(customerBook, []);
  assert.doesNotMatch(customerAnswer, /56000|积分|佣金/);
  assert.match(customerAnswer, /CNY 1000/);
}

// No-tool context facts are annotated and labelled as prior browser context.
{
  const context = {
    conversation_id: 'conv-r9-unit', audience: 'internal', retrieved_at: '2027-03-01T03:00:00.000Z',
    query: { ...hotelReference().query },
    rows: [{
      channel_label: '公开住宿价渠道一', status: 'ok', retrieved_at: '2027-03-01T03:00:00.000Z', offers: [],
    }],
    ui_state: { visible_offer_ids: ['same-offer'] },
  };
  context.rows[0].offers = [{ ...hotelReference().rows[0].offers[0] }];
  const annotated = annotateRecentTravelContext(context);
  assert.equal(annotated.rows[0].offers[0].fact_ref, 'C.R1.O1');
  const book = buildTravelFactBook([{ batchId: 'C', reference: annotated, contextOnly: true }], { audience: 'internal' });
  const answer = renderTravelFactAnswer(book, []);
  assert.match(answer, /未经服务端重新核实/);
  assert.match(answer, /未重新查询/);
  assert.match(answer, /CNY 1000/);
}

assert.equal(travelAnswerLooksFactual('订单 S12345 利润 500 元，入住 2 人。'), false, 'order numbers, dates, headcounts and general figures are not travel claims');
assert.equal(travelAnswerLooksFactual('明天 3 点见，2 人同行。'), false);
assert.equal(travelAnswerLooksFactual('每晚 1 元，含早可退'), true);
assert.equal(travelAnswerLooksFactual('刚刚是 56000 分。', { hasPointsContext: true }), true);
assert.equal(travelAnswerLooksFactual('刚刚是 56000 分。'), false, 'a bare number without travel terms is not used to override general chat');
assert.deepEqual(extractTravelFactRefs([{ fact_ref: 'B1.R1.O1' }, 'B1.R1.O1', { ref: 'B2.R1.O1' }]), ['B1.R1.O1', 'B2.R1.O1']);

// Scope declarations, inheritance and the distinction between a temporary
// channel choice and a user-confirmed only/exclude/stop boundary.
{
  let scope = emptyTravelScope('internal');
  scope = applyTravelScopeDeclaration(scope, { service: 'hotel', mode: 'only', channels: ['flybest'] }, { views, customerView: false });
  assert.deepEqual(scope.services.hotel.only, ['flybest']);
  const narrowed = applyTravelScopeToToolArgs('compare_travel_hotels', { channels: ['all'] }, scope, { views, customerView: false });
  assert.deepEqual(narrowed.channels, ['flybest']);
  assert.throws(
    () => applyTravelScopeToToolArgs('compare_travel_hotels', { channels: ['directrate'] }, scope, { views, customerView: false }),
    /只允许/,
  );
  const exploratory = applyTravelScopeToToolArgs('compare_travel_hotels', { channels: ['trivago'] }, emptyTravelScope('internal'), { views, customerView: false });
  assert.deepEqual(exploratory.channels, ['trivago'], 'an empty scope never turns an exploratory channel choice into a prohibition');

  scope = applyTravelScopeDeclaration(scope, { service: 'hotel', mode: 'exclude', channels: ['directrate'] }, { views, customerView: false });
  assert.deepEqual(scope.services.hotel.exclude, ['directrate']);
  const injected = applyTravelScopeToToolArgs('compare_travel_hotels', { channels: ['all'] }, scope, { views, customerView: false });
  assert.ok(injected.exclude_channels.includes('directrate'));
  rememberTravelScopeExclusions(scope, 'compare_travel_hotels', { exclude_channels: ['mytour'] }, { views });
  assert.ok(scope.services.hotel.exclude.includes('mytour'));
  const later = applyTravelScopeToToolArgs('compare_travel_hotels', {}, scope, { views, customerView: false });
  assert.ok(later.exclude_channels?.includes('mytour'));

  const cleared = applyTravelScopeDeclaration(scope, { service: 'hotel', mode: 'all' }, { views, customerView: false });
  assert.deepEqual(cleared.services.hotel, {});
  const stopped = applyTravelScopeDeclaration(cleared, { service: 'all', mode: 'stop' }, { views, customerView: false });
  assert.equal(stopped.stop_queries, true);
  assert.throws(() => applyTravelScopeToToolArgs('compare_travel_hotels', {}, stopped, { views, customerView: false }), /停止/);
  const resumed = applyTravelScopeDeclaration(stopped, { service: 'all', mode: 'resume' }, { views, customerView: false });
  assert.equal(resumed.stop_queries, false);
  const disabled = applyTravelScopeDeclaration(resumed, { service: 'flight', mode: 'none' }, { views, customerView: false });
  assert.equal(disabled.services.flight.disabled, true);
  assert.throws(() => applyTravelScopeToToolArgs('search_travel_flights', { channels: ['kiwi'] }, disabled, { views, customerView: false }), /关闭/);

  const beforeInvalid = JSON.stringify(scope);
  assert.throws(() => applyTravelScopeDeclaration(scope, { service: 'hotel', mode: 'bogus' }, { views, customerView: false }), /mode/);
  assert.equal(JSON.stringify(scope), beforeInvalid, 'an invalid declaration must not partially mutate the scope');

  let customerScope = emptyTravelScope('customer');
  customerScope = applyTravelScopeDeclaration(customerScope, { service: 'hotel', mode: 'only', channels: ['高端权益价'] }, { views, customerView: true });
  assert.deepEqual(customerScope.services.hotel.only, ['flybest']);
  const safe = safeTravelScope(customerScope, true);
  assert.deepEqual(safe.services.hotel.only_channels, ['高端权益价']);
  assert.equal(JSON.stringify(safe).includes('flybest'), false, 'customer-safe scope must not expose internal channel ids');
  assert.throws(
    () => applyTravelScopeDeclaration(customerScope, { service: 'hotel', mode: 'only', channels: ['directrate'] }, { views, customerView: true }),
    /不能查询/,
  );
  const hydrated = hydrateTravelScope(safe, { audience: 'customer', views });
  assert.deepEqual(hydrated.services.hotel.only, ['flybest']);
}

console.log('Round 9 rework02 unit regression passed: fact refs are batch-unique, stale rows are superseded, customer facts drop points, no-tool context is labelled, and confirmed scope inheritance does not turn exploratory channel choices into prohibitions');
