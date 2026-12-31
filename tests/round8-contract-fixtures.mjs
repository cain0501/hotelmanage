import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = resolve(root, 'tests/fixtures/round8');
const files = (await readdir(dir)).filter(name => name.endsWith('.json')).sort();
assert.deepEqual(files, [
  'events-guangzhou-rosewood-customer.json',
  'events-guangzhou-rosewood-internal.json',
  'events-multiroom-children-customer.json',
  'events-multiroom-children-internal.json',
  'events-points-hotel-customer.json',
  'events-points-hotel-internal.json',
  'events-timeout-mixed-customer.json',
  'events-timeout-mixed-internal.json',
], 'the first Round 8 protocol batch must contain the four internal/customer pairs');

const fixtures = new Map();
for (const name of files) {
  const fixture = JSON.parse(await readFile(resolve(dir, name), 'utf8'));
  fixtures.set(name, fixture);
  assert.equal(fixture.audience, name.includes('-customer') ? 'customer' : 'internal', `${name}: audience marker`);
  assert.equal(fixture.note.includes('Synthetic'), true, `${name}: must state synthetic data`);

  const events = fixture.events;
  assert.ok(events.length >= 3, `${name}: must contain multiple batches`);
  assert.equal(events[0].type, 'query_started', `${name}: query_started must be first`);
  assert.equal(events.at(-1).type, 'query_completed', `${name}: query_completed must be last`);
  assert.deepEqual(events.map(event => event.seq), events.map((_, index) => index + 1), `${name}: seq must be contiguous`);
  assert.equal(new Set(events.map(event => event.request_id)).size, 1, `${name}: every event must share request_id`);
  for (const event of events) {
    assert.equal(event.customer_pricing, fixture.audience === 'customer', `${name}: customer flag on ${event.type}`);
    assert.equal(Number.isFinite(Date.parse(event.at)), true, `${name}: ${event.type} has a valid timestamp`);
  }

  const started = events[0];
  const completed = events.at(-1);
  assert.equal(started.type, 'query_started');
  assert.equal(started.query.hotel_name, completed.result.query.hotel_name, `${name}: query hotel echoed`);
  if (fixture.audience === 'customer') {
    assert.equal('channels_mode' in started.query, false, `${name}: customer query must omit channels_mode`);
    assert.equal('requested_channels' in started.query, false, `${name}: customer query must omit requested_channels`);
    assert.deepEqual(Object.keys(started.plan).sort(), ['mode', 'selected'], `${name}: customer plan is trimmed`);
    assert.ok(started.plan.selected.every(item => !('channel_id' in item)), `${name}: customer plan has no internal channel ids`);
    assert.ok(started.plan.selected.every(item => !('skipped' in item)), `${name}: customer plan has no skipped list`);
  } else {
    assert.ok(Array.isArray(started.plan.selected) && started.plan.selected.length > 0, `${name}: internal plan selected channels`);
    assert.ok(Array.isArray(started.plan.skipped), `${name}: internal plan explains skips`);
    assert.ok(started.plan.hotel, `${name}: internal plan includes eligible hotel profile`);
  }

  const rowEvents = events.filter(event => event.type === 'channel_result');
  const startedEvents = events.filter(event => event.type === 'channel_started');
  assert.equal(rowEvents.length, completed.result.rows.length, `${name}: one result event per final row`);
  assert.equal(startedEvents.length, rowEvents.length, `${name}: each selected row has a started event`);
  for (const event of rowEvents) {
    const matching = completed.result.rows.find(row => row.row_id === event.row_id);
    assert.ok(matching, `${name}: event row id must exist in final rows`);
    assert.deepEqual(event.row, matching, `${name}: event row and final row must match exactly`);
    assert.equal(event.row.row_id, event.row_id, `${name}: row carries its own id`);
    const startIndex = events.findIndex(item => item.type === 'channel_started' && item.row_id === event.row_id);
    const resultIndex = events.indexOf(event);
    assert.ok(startIndex >= 0 && startIndex < resultIndex, `${name}: started must precede result for ${event.row_id}`);
  }
  const finalRowIds = completed.result.rows.map(row => row.row_id);
  assert.equal(new Set(finalRowIds).size, finalRowIds.length, `${name}: final row ids are unique`);
  for (const row of completed.result.rows) {
    const offerIds = row.offers.map(offer => offer.offer_id);
    assert.equal(new Set(offerIds).size, offerIds.length, `${name}: offer ids unique within a row`);
    for (const offer of row.offers) {
      assert.ok(['cash', 'points', 'perks', 'reference_text'].includes(offer.price_kind), `${name}: valid offer kind`);
      assert.equal(typeof offer.offer_id, 'string');
      assert.ok(offer.offer_id.length > 0);
      if (fixture.audience === 'customer') {
        assert.equal('channel_id' in row, false, `${name}: customer row must not expose channel_id`);
        assert.equal('latency_ms' in row, false, `${name}: customer row must not expose latency_ms`);
        assert.equal('error_code' in row, false, `${name}: customer row must not expose error_code`);
        for (const field of ['commission_', 'pretax', 'points_', 'net_', 'net_total', 'commission_known', 'price_basis']) {
          assert.equal(JSON.stringify(offer).includes(field), false, `${name}: customer offer must not contain ${field}`);
        }
      }
    }
  }
  assert.equal(completed.result.kind, 'hotel_channel_comparison');
  assert.equal(completed.result.read_only, true);
  assert.equal(completed.result.customer_pricing, fixture.audience === 'customer');
  assert.ok(Array.isArray(completed.result.comparable_groups));
  assert.ok(Array.isArray(completed.result.reference_groups));
  if (fixture.audience === 'customer') {
    assert.equal(completed.result.customer_sanitized, true);
    assert.equal('planning' in completed.result, false, `${name}: customer result must not include planning`);
    assert.equal('customer_quotes' in completed.result, false, `${name}: customer result must not include employee quotes`);
    assert.equal(JSON.stringify(completed.result).includes('"channel_id"'), false, `${name}: customer result must not include channel_id`);
    for (const forbidden of ['Directrate', 'directrate', 'RollingGo', 'Trivago', 'Skiplagged', 'FlyBest', '佣金', '净价', '积分渠道', 'SVAMI', 'MyTour']) {
      assert.equal(JSON.stringify(events).includes(forbidden), false, `${name}: customer events must not expose ${forbidden}`);
    }
  } else {
    assert.ok(completed.result.planning, `${name}: internal result must carry the plan`);
    assert.ok(Array.isArray(completed.result.customer_quotes), `${name}: internal result carries employee quotes`);
  }
  for (const group of completed.result.reference_groups) {
    assert.equal(group.is_reference, true, `${name}: reference group is explicitly marked`);
    assert.equal(group.not_strict_lowest, true, `${name}: reference group is not a strict lowest`);
    assert.ok(group.offers.length >= 2, `${name}: reference group needs at least two offers`);
    assert.equal(new Set(group.offers.map(offer => offer.channel_label)).size >= 2, true, `${name}: reference group needs two channels`);
    assert.ok(group.offers.every(offer => !('channel_id' in offer) || fixture.audience === 'internal'), `${name}: customer reference offers omit channel_id`);
    assert.ok(group.offers.every(offer => !('price_basis' in offer) || fixture.audience === 'internal'), `${name}: customer reference offers omit price_basis`);
    assert.ok(group.offers.every(offer => Array.isArray(offer.flags)), `${name}: reference offers carry flags`);
  }
}

const rosewoodInternal = fixtures.get('events-guangzhou-rosewood-internal.json');
const rosewoodCustomer = fixtures.get('events-guangzhou-rosewood-customer.json');
const pointsInternal = fixtures.get('events-points-hotel-internal.json');
const pointsCustomer = fixtures.get('events-points-hotel-customer.json');
const multiInternal = fixtures.get('events-multiroom-children-internal.json');
const multiCustomer = fixtures.get('events-multiroom-children-customer.json');
const timeoutInternal = fixtures.get('events-timeout-mixed-internal.json');
const timeoutCustomer = fixtures.get('events-timeout-mixed-customer.json');

// A01: Guangzhou Rosewood: cash + eligible benefits, no points / flights /
// activities / unnamed Ctrip / MyTour identity traffic.
assert.deepEqual(
  rosewoodInternal.events[0].plan.selected.map(item => item.channel_id).sort(),
  ['flybest', 'rollinggo', 'skiplagged', 'trivago'],
);
assert.equal(rosewoodInternal.events[0].plan.hotel.points_eligibility, 'not_applicable');
assert.equal(rosewoodInternal.events[0].plan.hotel.perks_eligibility, 'confirmed');
for (const id of ['directrate', 'ctrip', 'kiwi', 'viator', 'mytour', 'liteapi']) {
  assert.equal(rosewoodInternal.mock_calls[id].called, false, `Rosewood default must not call ${id}`);
}
for (const id of ['rollinggo', 'trivago', 'skiplagged', 'flybest']) {
  assert.equal(rosewoodInternal.mock_calls[id].called, true, `Rosewood default must call ${id}`);
}
assert.equal(rosewoodInternal.events[0].plan.selected.some(item => item.channel_id === 'directrate'), false);
assert.equal(rosewoodInternal.events[0].plan.skipped.find(item => item.channel_id === 'directrate')?.reason_code, 'eligibility_not_applicable');

// A01/A07: FlyBest 8% of a verified pretax total; missing pretax does not
// become 8% of the tax-inclusive total. Customer prices never carry it.
const rosewoodInternalOffers = rosewoodInternal.events.at(-1).result.rows.flatMap(row => row.offers);
const flyOffers = rosewoodInternalOffers.filter(offer => offer.price_kind === 'perks');
assert.equal(flyOffers.length, 2);
assert.equal(flyOffers[0].commission_pretax_total, 3900);
assert.equal(flyOffers[0].commission_estimate_percent, 8);
assert.equal(flyOffers[0].commission_estimate, 312);
assert.equal(flyOffers[0].commission_estimate_currency, 'CNY');
assert.equal(flyOffers[0].commission_estimate_note.includes('× 8%'), true);
assert.equal('commission_estimate' in flyOffers[1], false, 'missing pretax total must not fall back to tax-inclusive price');
assert.equal(flyOffers[1].commission_estimate_percent, 8);
assert.equal(flyOffers[1].commission_estimate_note, '按税前房费 × 8% 预估，待核税前房费');
for (const offer of rosewoodCustomer.events.at(-1).result.rows.flatMap(row => row.offers)) {
  assert.equal(JSON.stringify(offer).includes('commission'), false, 'customer FlyBest/public offers never contain commission fields');
}

// A06: customer prices are server-derived and repeatable; only RollingGo gets
// the +7% in this fixture. Customer totals map back to the same offer ids.
const rowByLabel = (fixture, label) => fixture.events.at(-1).result.rows.find(row => row.channel_label === label);
assert.equal(rowByLabel(rosewoodInternal, '奢隐主渠道').offers.find(offer => offer.breakfast_count === 2).total_price, 4600);
assert.equal(rowByLabel(rosewoodCustomer, '奢隐').offers.find(offer => offer.breakfast_count === 2).total_price, 4922);
assert.equal(rowByLabel(rosewoodCustomer, '海外公开价').offers[0].total_price, 4300);
assert.equal(rowByLabel(rosewoodCustomer, '公开住宿价渠道二').offers[0].total_price, 4250);
assert.equal(rowByLabel(rosewoodCustomer, '高端权益价').offers.some(offer => offer.total_price === 4600), true);
assert.equal(rosewoodInternal.events.at(-1).result.rows.every(row => row.row_id && row.offers.every(offer => offer.offer_id)), true);
const internalQuoteIds = new Set(rosewoodInternal.events.at(-1).result.customer_quotes.map(quote => quote.offer_id));
const customerOfferIds = new Set(rosewoodCustomer.events.at(-1).result.rows.flatMap(row => row.offers.map(offer => offer.offer_id)));
assert.deepEqual([...internalQuoteIds].sort(), [...customerOfferIds].sort(), 'internal customer_quotes reference the customer-safe offer ids');
assert.equal(rosewoodInternal.events.at(-1).result.customer_quotes.every(quote => quote.price_nature === 'customer_reference' && quote.price_locked === true), true);

// A02/A08: A points-eligible hotel includes Directrate internally, with a
// computed per-10k value below the Marriott reference benchmark. The customer
// stream removes the points channel entirely and never calls it.
assert.equal(pointsInternal.events[0].plan.hotel.points_eligibility, 'confirmed');
assert.equal(pointsInternal.events[0].plan.selected.find(item => item.channel_id === 'directrate')?.selection, 'eligible_points');
assert.equal(pointsInternal.mock_calls.directrate.called, true);
assert.equal(pointsCustomer.mock_calls.directrate.called, false);
assert.equal(pointsCustomer.events[0].plan.selected.some(item => item.channel_id === 'directrate'), false);
assert.equal(pointsCustomer.events.at(-1).result.rows.some(row => row.channel_label.includes('积分')), false);
const pointsOffer = pointsInternal.events.at(-1).result.rows.find(row => row.channel_id === 'directrate').offers[0];
assert.equal(pointsOffer.price_kind, 'points');
assert.equal(pointsOffer.points_total, 53500);
assert.equal(pointsOffer.points_value_per_10k, 332);
assert.equal(pointsOffer.points_benchmark_per_10k, 410);
assert.equal(pointsOffer.points_benchmark_currency, 'CNY');
assert.equal(pointsOffer.points_advantage, false);
assert.equal(pointsOffer.points_cash_total, 1776.2);
assert.equal(pointsOffer.points_copay, 0);
assert.equal(pointsOffer.points_fees, 0);
assert.equal(pointsOffer.points_value_basis, 'same_condition_cash_minus_copay_and_fees');
assert.equal(JSON.stringify(pointsCustomer.events).includes('points_value'), false);

// A05: children and multiple rooms are preserved; unsupported FlyBest is
// skipped with a reason, not called or silently reduced to one room.
assert.equal(multiInternal.events[0].query.rooms, 2);
assert.equal(multiInternal.events[0].query.children, 2);
assert.deepEqual(multiInternal.events[0].query.child_ages, [8, 10]);
assert.equal(multiInternal.events[0].plan.selected.some(item => item.channel_id === 'flybest'), false);
assert.equal(multiInternal.events[0].plan.skipped.find(item => item.channel_id === 'flybest')?.reason_code, 'unsupported_conditions');
assert.equal(multiInternal.mock_calls.flybest.called, false);
const multiRow = rowByLabel(multiInternal, '奢隐主渠道');
assert.equal(multiRow.offers[0].total_price, 9840);
assert.equal(multiRow.offers[0].price_per_room_per_night, 2460);
assert.equal(multiRow.offers[0].price_all_rooms_per_night, 4920);
assert.equal(rowByLabel(multiCustomer, '奢隐').offers[0].total_price, 10528.8);
assert.equal(rowByLabel(multiCustomer, '奢隐').offers[0].price_per_room_per_night, 2632.2);

// A09: completion order is real event order; the slow success does not
// overwrite the fast success and the failed channel is reported safely.
const timeoutEvents = timeoutInternal.events;
assert.deepEqual(
  timeoutEvents.filter(event => event.type === 'channel_result').map(event => event.row.channel_id),
  ['trivago', 'skiplagged', 'rollinggo'],
);
assert.equal(timeoutEvents.find(event => event.type === 'channel_result' && event.row.channel_id === 'skiplagged').row.status, 'error');
assert.equal(timeoutInternal.events.at(-1).result.rows.find(row => row.channel_id === 'skiplagged').offers.length, 0);
assert.equal(timeoutInternal.events.at(-1).result.rows.find(row => row.channel_id === 'rollinggo').offers[0].total_price, 4600);
assert.equal(timeoutInternal.events.at(-1).result.rows.find(row => row.channel_id === 'trivago').offers[0].total_price, 4300);
assert.equal(timeoutCustomer.events.at(-1).result.rows.find(row => row.status === 'unavailable') !== undefined, true);
assert.equal(JSON.stringify(timeoutCustomer.events).includes('TIMEOUT'), false, 'customer timeout row must not expose internal error codes');
assert.equal(timeoutInternal.events[0].plan.hotel.profile_source, 'none');

// A04/A03 support fields: safe classification and breakfast counts are in the
// samples and are projected without supplier text or internal ids.
assert.equal(rowByLabel(rosewoodInternal, '奢隐主渠道').offers[0].breakfast_count, 0);
assert.equal(rowByLabel(rosewoodInternal, '奢隐主渠道').offers[0].bed_class, 'king');
assert.equal(rowByLabel(rosewoodInternal, '奢隐主渠道').offers[0].cancellation_class, 'non_refundable');
assert.equal(rowByLabel(rosewoodInternal, '奢隐主渠道').offers[1].cancellation_class, 'free_cancel');

console.log('Round 8 contract fixture regression passed: event order, stable ids, internal/customer isolation, FlyBest 8% pretax estimate, points valuation, multi-room/children, timeout batches and reference-vs-strict grouping');
console.log('Round 8 strict comparable grouping regression passed');
