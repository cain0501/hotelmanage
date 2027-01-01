import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import '../public/round8-quote-model.js';
import '../public/round8-quote-stream.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const M = globalThis.Round8QuoteModel;
const S = globalThis.Round8QuoteStream;
assert.ok(M, 'round8 quote model must attach to globalThis');
assert.ok(S, 'round8 quote stream must attach to globalThis');

async function fixture(name) {
  const wrapped = JSON.parse(await readFile(resolve(root, 'tests/fixtures/round8', `${name}.json`), 'utf8'));
  return { ...wrapped, result: wrapped.events.at(-1).result };
}

const internal = await fixture('events-guangzhou-rosewood-internal');
const customer = await fixture('events-guangzhou-rosewood-customer');
const points = await fixture('events-points-hotel-internal');
const multiroom = await fixture('events-multiroom-children-internal');
const timeout = await fixture('events-timeout-mixed-internal');
const allFixtures = [
  internal, customer, points,
  await fixture('events-points-hotel-customer'),
  multiroom, await fixture('events-multiroom-children-customer'),
  timeout, await fixture('events-timeout-mixed-customer'),
];

// ── Result classification ────────────────────────────────────────────────
for (const item of allFixtures) {
  assert.equal(M.isRound8Result(item.result), true, `${item.fixture}: round8 protocol result must be recognised`);
}
const legacy = JSON.parse(JSON.stringify(internal.result));
for (const row of legacy.rows) {
  delete row.row_id;
  for (const offer of row.offers || []) delete offer.offer_id;
}
delete legacy.reference_groups;
assert.equal(M.isRound8Result(legacy), false, 'legacy hotel_channel_comparison without round8 identifiers must stay on the old renderer');
assert.equal(M.isRound8Result({ kind: 'hotel_reference_search' }), false);
assert.equal(M.isRound8Result(null), false);

// ── Image allow-list follows the page CSP ───────────────────────────────
assert.equal(M.safeImageUrl('https://image-cdn.rollinggo.cn/hotel/a.jpg'), 'https://image-cdn.rollinggo.cn/hotel/a.jpg');
assert.equal(M.safeImageUrl('https://image-cdn.rollinggo.ai/a.jpg'), 'https://image-cdn.rollinggo.ai/a.jpg');
assert.equal(M.safeImageUrl('http://image-cdn.rollinggo.cn/a.jpg'), '');
assert.equal(M.safeImageUrl('https://evil.example/a.jpg'), '');
assert.equal(M.safeImageUrl('https://image-cdn.rollinggo.cn.evil.example/a.jpg'), '');
assert.equal(M.safeImageUrl('data:image/svg+xml,<svg/>'), '');
assert.equal(M.hotelImageUrl({ ...internal.result, hotel_image_url: 'https://evil.example/a.jpg', hotel_profile: { cover_url: 'https://image-cdn.rollinggo.ai/ok.jpg' } }), 'https://image-cdn.rollinggo.ai/ok.jpg');
assert.equal(M.hotelImageUrl({ ...internal.result, hotel_image_url: 'https://evil.example/a.jpg' }), '');

// ── Query, grouping and prices ──────────────────────────────────────────
const query = M.normalizeQuery(internal.result);
assert.equal(query.nights, 2);
assert.equal(query.rooms, 1);
assert.equal(query.adults_per_room, 2);
const multiQuery = M.normalizeQuery(multiroom.result);
assert.equal(multiQuery.rooms, 2);
assert.equal(multiQuery.children, 2);
assert.deepEqual(multiQuery.child_ages, [8, 10]);

const groups = M.groupOffers(internal.result);
assert.equal(groups.length, 1, 'six Guangzhou offers belong to one room group');
assert.equal(groups[0].representatives.length, 5, 'same-channel/meal/cancel duplicate leaves one representative');
assert.equal(groups[0].extras.length, 1);
assert.equal(groups[0].allItems.length, 6);
assert.equal(M.pointsOffers(internal.result).length, 0, 'Guangzhou has no award stay');
assert.equal(M.pointsOffers(points.result).length, 1, 'St Regis fixture carries one award offer');
assert.equal(M.rowOffers(points.result).filter(item => !item.view.isPoints).length, 4, 'points must not be counted as cash offers');
assert.equal(M.failedRows(timeout.result).length, 1, 'only the errored channel is a failure row');
assert.equal(M.failedRows(points.result).length, 0, 'the award channel is not an error row');
assert.equal(M.strictLowestIds(internal.result).size, 0, 'an empty comparable_groups must not invent lowest badges');
assert.equal(M.strictLowestIds(points.result).size, 0);

const filters = M.filterGroups(groups, { meal: 'none', freeCancel: false, bed: 'all' });
assert.ok(filters.length >= 0);
assert.ok(filters.flatMap(group => group.allItems).every(item => item.view.breakfastCount === 0));
const breakfast = M.filterGroups(groups, { meal: 'double', freeCancel: false, bed: 'all' });
assert.ok(breakfast.flatMap(group => group.allItems).every(item =>
  item.view.breakfastCount > 0 || /含早|早餐|breakfast/i.test(item.view.breakfastLabel || '')));
const free = M.filterGroups(groups, { meal: 'all', freeCancel: true, bed: 'all' });
assert.ok(free.flatMap(group => group.allItems).every(item => item.view.cancellationClass === 'free_cancel'));

const syntheticGroup = JSON.parse(JSON.stringify(groups[0]));
const lowestOffer = syntheticGroup.allItems[0];
const strict = JSON.parse(JSON.stringify(internal.result));
strict.comparable_groups = [{
  currency: 'CNY',
  basis: 'synthetic strict group',
  lowest_total_price: 100,
  offers: [
    { offer_id: lowestOffer.view.id, total_price: 100, price_per_room_per_night: 50 },
    { offer_id: syntheticGroup.allItems[1].view.id, total_price: 120, price_per_room_per_night: 60 },
  ],
}];
assert.deepEqual([...M.strictLowestIds(strict)], [lowestOffer.view.id]);

const prices = M.rowOffers(multiroom.result).map(item => item.view).filter(view => !view.isPoints);
assert.ok(prices.every(view => !String(view.priceAllRoomsPerNight).includes('NaN')));
assert.ok(M.rowOffers(multiroom.result).every(item => item.view.isPoints || item.view.total === null || item.view.total > 0));

// ── Customer isolation ──────────────────────────────────────────────────
const internalOffer = M.rowOffers(internal.result).find(item => item.offer.price_kind === 'perks');
assert.ok(internalOffer.offer.commission_estimate, 'Fixtures supplies an explicit commission estimate for the benefits channel');
const internalView = internalOffer.view;
assert.equal(internalView.internal.commissionEstimate, 312);
assert.match(internalView.internal.commissionEstimateNote, /不是平台承诺/);
const erased = M.sanitizeResultForAudience(internal.result);
assert.equal(erased, internal.result, 'internal results are not silently rewritten');
const safeCustomer = M.sanitizeResultForAudience(customer.result);
const customerJson = JSON.stringify(safeCustomer);
for (const forbidden of ['channel_id', 'commission_', 'price_basis', 'points_', 'planning', 'customer_quotes', 'is_sandbox', 'latency_ms']) {
  assert.equal(customerJson.includes(forbidden), false, `customer-sanitised result must not contain ${forbidden}`);
}
assert.equal(safeCustomer.customer_pricing, true);
assert.equal(safeCustomer.rows.every(row => !('channel_id' in row) && !('latency_ms' in row)), true);
assert.equal(safeCustomer.reference_groups.every(group => group.offers.every(offer => !('channel_id' in offer) && !('price_basis' in offer))), true);
assert.ok(safeCustomer.rows[0].match_summary, 'customer rows keep the safe match summary fields');
assert.equal(typeof safeCustomer.rows[0].match_summary.truncated, 'boolean');
const summaryLeak = M.sanitizeResultForAudience({
  ...customer.result,
  rows: [{
    ...customer.result.rows[0],
    match_summary: {
      ...customer.result.rows[0].match_summary,
      truncated: true, upstream_truncated: true, keyword: '双卧', keyword_matched: false, fallback_used: true,
      channel_id: 'secret-channel', planning: { internal: true }, token: 'secret-token',
    },
  }],
});
assert.equal(summaryLeak.rows[0].match_summary.channel_id, undefined);
assert.equal(summaryLeak.rows[0].match_summary.planning, undefined);
assert.equal(summaryLeak.rows[0].match_summary.token, undefined);
assert.equal(summaryLeak.rows[0].match_summary.upstream_truncated, true);
assert.equal(summaryLeak.rows[0].match_summary.truncated, true);
const customerOfferSanitized = M.sanitizeResultForAudience({ ...customer.result, rows: [{ ...customer.result.rows[0], offers: [{ ...customer.result.rows[0].offers[0], commission_estimate: 99, channel_id: 'directrate', is_sandbox: true }] }] });
const flatCustomerOffer = customerOfferSanitized.rows[0].offers[0];
assert.equal(flatCustomerOffer.commission_estimate, undefined);
assert.equal(flatCustomerOffer.channel_id, undefined);
assert.equal(flatCustomerOffer.is_sandbox, undefined);
assert.equal(M.pointsOffers(points.result).length, 1);
assert.equal(M.pointsOffers(M.sanitizeResultForAudience({ ...points.result, customer_pricing: true })).length, 0);

// ── Customer quote binding ──────────────────────────────────────────────
const quoteOffer = M.rowOffers(internal.result).find(item => item.offer.offer_id === 'offer_75d4671998d70be5');
assert.ok(quoteOffer, 'fixture quote target exists');
const quoteCheck = M.quoteForOffer(internal.result, quoteOffer.offer);
assert.equal(quoteCheck.ok, true);
assert.equal(quoteCheck.quote.customer_total_price, 4387);
assert.equal(quoteCheck.quote.price_locked, true);
assert.equal(M.quoteForOffer(internal.result, { ...quoteOffer.offer, is_sandbox: true }).ok, false, 'sandbox prices cannot become customer quotes');
assert.equal(M.quoteForOffer(internal.result, { ...quoteOffer.offer, offer_id: 'missing' }).ok, false, 'missing server quotes cannot be fabricated');
assert.equal(M.quoteForOffer(customer.result, quoteOffer.offer).ok, false, 'customer view has no internal quote action');
const pointsOffer = M.pointsOffers(points.result)[0];
assert.equal(M.quoteForOffer(points.result, pointsOffer.offer).ok, false, 'points are not a cash customer quote');
const staleResult = JSON.parse(JSON.stringify(internal.result));
staleResult.query.check_in = '2027-03-16';
staleResult.customer_quotes.find(item => item.offer_id === quoteOffer.view.id).check_in = '2027-03-15';
assert.equal(M.quoteForOffer(staleResult, quoteOffer.offer).ok, false, 'a quote for a different stay is rejected');
const wrongRoom = JSON.parse(JSON.stringify(internal.result));
wrongRoom.customer_quotes.find(item => item.offer_id === quoteOffer.view.id).room_name = 'Other Room';
assert.equal(M.quoteForOffer(wrongRoom, quoteOffer.offer).ok, false, 'a quote for different room must not be attached');

// ── Reference groups and hints ──────────────────────────────────────────
assert.match(M.referenceSummary(internal.result), /同条件参考比较/);
assert.match(M.referenceSummary(internal.result), /不是严格最低价/);
assert.doesNotMatch(M.referenceSummary(internal.result), /最便宜|全网最低/);
assert.equal(M.referenceSummary({ ...internal.result, reference_groups: [] }), '');
const onRequestGroup = JSON.parse(JSON.stringify(customer.result.reference_groups[0]));
onRequestGroup.offers[0].flags = [...(onRequestGroup.offers[0].flags || []), 'on_request'];
const onRequestResult = M.sanitizeResultForAudience({ ...customer.result, reference_groups: [onRequestGroup] });
assert.equal(onRequestResult.reference_groups[0].offers[0].flags.includes('on_request'), true, 'known on-request reference flag stays visible to a customer');
assert.match(M.referenceSummary(onRequestResult), /需人工确认/);
const hints = M.parseQuoteHints('帮我查广州瑰丽酒店，2027年3月15日到3月17日，2间，每间2成人，1位儿童 8岁，双卧');
assert.equal(hints.check_in, '2027-03-15');
assert.equal(hints.check_out, '2027-03-17');
assert.equal(hints.rooms, 2);
assert.equal(hints.adults, 2);
assert.equal(hints.children, 1);
assert.equal(hints.hotel, '广州瑰丽');
assert.equal(hints.room_keyword, '双卧');
assert.deepEqual(M.parseQuoteHints('2027-05-01 至 2027-05-03，3位成人，2位儿童 6、9岁').child_ages, [6, 9]);

// ── SSE parser: split events, CRLF, heartbeat, multi-event chunk ────────
const parsed = [];
const parser = S.createSseParser(event => parsed.push(event));
parser.feed('data: {"type":"query_started","seq":1}\n\ndata: {"type":"channel_st');
parser.feed('arted","seq":2}\r\n\r\n: keepalive\n\n');
parser.feed('data: {"type":"channel_result","seq":3}\n\ndata: {"type":"query_completed","seq":4}\n\n');
parser.flush();
assert.deepEqual(parsed.map(event => event.type), ['query_started', 'channel_started', 'channel_result', 'query_completed']);
assert.equal(parsed[1].seq, 2, 'CRLF and heartbeat comments must not corrupt JSON');
let parseErrors = 0;
const broken = S.createSseParser(() => assert.fail('invalid JSON must not fire onEvent'), () => { parseErrors += 1; });
broken.feed('data: {"broken"\n\n');
broken.flush();
assert.equal(parseErrors, 1);

// UTF-8 split in the middle of a multi-byte Chinese character.
const bytes = new TextEncoder().encode('data: {"type":"query_started","seq":1,"note":"广州瑰丽"}\n\n');
const splitAt = bytes.indexOf(0xE5) + 1; // inside the first CJK byte sequence
const streamResponse = new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(bytes.slice(0, splitAt));
    controller.enqueue(bytes.slice(splitAt));
    controller.close();
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const decodedEvents = [];
const decoded = await S.decodeSseResponse(streamResponse, event => decodedEvents.push(event));
assert.equal(decoded.events, 1);
assert.equal(decodedEvents[0].note, '广州瑰丽');

// ── Run state machine: request/session/seq/audience/permission ──────────
function event(name, override = {}) {
  const base = JSON.parse(JSON.stringify(allFixtures[0].events.find(item => item.type === name) || { type: name, request_id: 'r8-guangzhou-rosewood', conversation_id: 'r8-chat', customer_pricing: false }));
  return { ...base, ...override };
}
const run = S.createTravelQuoteRun({
  requestId: 'r8-guangzhou-rosewood', conversationId: 'r8-chat', customerPricing: false,
  canReadInternal: () => true,
  now: () => 1000,
});
assert.equal(run.acceptEvent(event('query_started')).accepted, true);
assert.equal(run.acceptEvent(event('channel_started', { seq: 2 })).accepted, true);
const firstChunk = event('channel_result');
assert.equal(run.acceptEvent(firstChunk).accepted, true);
assert.equal(run.acceptEvent(firstChunk).reason, 'duplicate_or_stale');
assert.equal(run.acceptEvent({ ...firstChunk, seq: 5, request_id: 'other-request' }).reason, 'wrong_request');
assert.equal(run.acceptEvent({ ...firstChunk, seq: 5, conversation_id: 'other-conversation' }).reason, 'wrong_conversation');
assert.equal(run.acceptEvent({ ...firstChunk, seq: 7, customer_pricing: true }).reason, 'audience_mismatch');
assert.equal(run.acceptEvent({ ...firstChunk, seq: 7, type: 'unknown_type' }).reason, 'unknown_type');
const earlyView = run.getView();
assert.equal(earlyView.progress.find(entry => entry.rowId === firstChunk.row_id).state, 'returned');
for (const item of allFixtures[0].events.filter(entry => entry.seq >= 7)) {
  const accepted = run.acceptEvent(item);
  assert.equal(accepted.accepted, true, `${item.type} seq ${item.seq}`);
}
assert.equal(run.hasFinal(), true);
assert.equal(run.isEnded(), true);
assert.equal(run.acceptEvent({ ...event('channel_started'), seq: 99 }).reason, 'ended');
assert.deepEqual(run.getView().rows.map(row => row.row_id), allFixtures[0].events.filter(item => item.type === 'channel_result').map(item => item.row_id), 'final rows keep first-arrival order');
assert.equal(run.getView().elapsedMs, allFixtures[0].events.at(-1).elapsed_ms);

const customerRun = S.createTravelQuoteRun({
  requestId: 'r8-guangzhou-rosewood', conversationId: 'r8-chat', customerPricing: true,
});
assert.equal(customerRun.acceptEvent({ ...customer.events[0], customer_pricing: false }).reason, 'audience_mismatch');
assert.equal(customerRun.acceptEvent(customer.events[0]).accepted, true);
assert.equal(customerRun.acceptEvent({ ...customer.events[1], seq: 2, customer_pricing: false }).reason, 'audience_mismatch');
assert.equal(customerRun.acceptEvent(customer.events.at(-1)).accepted, true);
assert.equal(customerRun.hasFinal(), true);

const guarded = S.createTravelQuoteRun({
  requestId: 'r8-guangzhou-rosewood', conversationId: 'r8-chat', customerPricing: false,
  canReadInternal: () => false,
});
assert.equal(guarded.acceptEvent(event('query_started')).reason, 'permission_changed');
assert.equal(guarded.hasFinal(), false);

const errorRun = S.createTravelQuoteRun({ requestId: 'r8-guangzhou-rosewood', conversationId: 'r8-chat', customerPricing: false });
const errorEvent = {
  type: 'query_error', request_id: 'r8-guangzhou-rosewood', conversation_id: 'r8-chat', seq: 1,
  at: '2027-01-01T00:00:00.000Z', customer_pricing: false, error: '旅行查询暂时不可用，请稍后再试。',
};
assert.equal(errorRun.acceptEvent(errorEvent).accepted, true);
assert.equal(errorRun.getView().phase, 'error');
assert.equal(errorRun.getView().incomplete, true);
assert.equal(errorRun.getView().error, '旅行查询暂时不可用，请稍后再试。');

const partial = S.createTravelQuoteRun({ requestId: 'r8-guangzhou-rosewood', conversationId: 'r8-chat', customerPricing: false });
partial.acceptEvent(event('query_started'));
partial.acceptEvent(event('channel_started', { seq: 2 }));
partial.acceptEvent(event('channel_result', { seq: 3 }));
partial.markIncomplete('连接已中断，结果不完整。请重新查询。');
const partialView = partial.getView();
assert.equal(partialView.incomplete, true);
assert.equal(partialView.rows.length, 1, 'returned rows survive a disconnect');
assert.equal(partialView.rows[0].status, 'ok');
assert.equal(partial.isEnded(), true);
assert.equal(partial.getView().progress.some(entry => entry.state === 'incomplete'), true);

// Two runs for A/B keep independent seq and rows.
const runA = S.createTravelQuoteRun({ requestId: 'A', conversationId: 'chat', customerPricing: false });
const runB = S.createTravelQuoteRun({ requestId: 'B', conversationId: 'chat', customerPricing: false });
const startA = { ...event('query_started'), request_id: 'A', conversation_id: 'chat', seq: 1 };
const startB = { ...event('query_started'), request_id: 'B', conversation_id: 'chat', seq: 1 };
runA.acceptEvent(startA); runB.acceptEvent(startB);
runA.acceptEvent({ ...event('channel_started'), request_id: 'A', conversation_id: 'chat', seq: 2 });
runB.acceptEvent({ ...event('channel_started'), request_id: 'B', conversation_id: 'chat', seq: 2 });
runA.acceptEvent({ ...event('channel_result'), request_id: 'A', conversation_id: 'chat', seq: 3 });
assert.equal(runA.getView().rows.length, 1);
assert.equal(runB.getView().rows.length, 0, 'a late A event must never populate B');
assert.equal(runB.isEnded(), false);

// ── VIP customer points visibility ─────────────────────────────────────
{
  M.setCustomerPointsAccess(true);
  const vipCustomer = M.sanitizeResultForAudience({ ...points.result, customer_pricing: true });
  const vipPoints = M.pointsOffers(vipCustomer);
  assert.equal(vipPoints.length, 1, 'a VIP customer can see the safe points offer after sanitisation');
  const offer = vipPoints[0].offer;
  assert.equal(offer.points_per_night, 26750);
  assert.equal(offer.points_total, 53500);
  assert.equal(offer.cash_copay, 0);
  assert.equal(offer.points_program, 'marriott');
  for (const forbidden of [
    'price_basis', 'cents_per_point', 'lowest_cash', 'lowest_cash_currency',
    'points_value_per_10k', 'points_benchmark_per_10k', 'points_advantage',
    'points_cash_total', 'points_copay', 'points_fees', 'award_type', 'commission_estimate',
  ]) {
    assert.equal(forbidden in offer, false, `VIP customer points must not expose ${forbidden}`);
  }
  assert.equal(JSON.stringify(vipCustomer).includes('points_value'), false);
  assert.equal(JSON.stringify(vipCustomer).includes('lowest_cash'), false);
  const vipPerks = M.rowOffers(vipCustomer).find(item => item.view.priceKind === 'perks');
  assert.ok(vipPerks, 'VIP sanitised fixture keeps the FlyBest benefits offer');
  assert.equal(vipPerks.offer.commission_estimate, 136, 'VIP can receive the server estimated FlyBest commission');
  assert.match(vipPerks.offer.commission_estimate_note, /预计佣金/);
  assert.equal('commission_amount' in vipPerks.offer, false);
  assert.equal(vipPerks.view.customerCommission?.commissionEstimate, 136);
  const vipContext = M.buildRecentTravelContext({ ...vipCustomer, query: points.result.query });
  assert.equal(JSON.stringify(vipContext).includes('points_per_night'), true, 'VIP recent context keeps the safe award fields');
  assert.equal(JSON.stringify(vipContext).includes('points_value_per_10k'), false);
  assert.equal(JSON.stringify(vipContext).includes('commission_estimate'), true, 'VIP recent context keeps the safe FlyBest commission estimate');

  M.setCustomerPointsAccess(false);
  const ordinaryCustomer = M.sanitizeResultForAudience({ ...points.result, customer_pricing: true });
  assert.equal(M.pointsOffers(ordinaryCustomer).length, 0, 'ordinary customers lose points even from old or crafted history');
  const ordinaryPerks = M.rowOffers(ordinaryCustomer).find(item => item.view.priceKind === 'perks');
  assert.ok(ordinaryPerks, 'ordinary customer still sees the FlyBest benefits offer');
  assert.equal('commission_estimate' in ordinaryPerks.offer, false, 'ordinary customer history drops the FlyBest commission estimate');
  assert.equal(ordinaryPerks.view.customerCommission, null);
  const ordinaryContext = M.buildRecentTravelContext({ ...ordinaryCustomer, query: points.result.query });
  assert.equal(JSON.stringify(ordinaryContext).includes('points_per_night'), false);
  assert.equal(JSON.stringify(ordinaryContext).includes('commission_estimate'), false);
}

console.log('Round 8 quote model and stream tests passed');
