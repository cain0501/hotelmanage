import assert from 'node:assert/strict';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import {
  legacyDefaultHotelChannelAvailable,
  planHotelComparisonChannels,
  runTravelHotelComparison,
  sabreCodesForProfile,
  selectChannelsForKind,
  validateHotelComparisonQueryInput,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';

const ALL = ['rollinggo', 'trivago', 'skiplagged', 'mytour', 'flybest', 'liteapi', 'directrate', 'ctrip', 'kiwi', 'viator'];
const env = values => name => values[name];
const baseEnv = env({
  TRAVEL_PROVIDER: 'rollinggo', ROLLINGGO_API_KEY: 'rollinggo_synthetic_key',
  LITEAPI_API_KEY: 'lite_synthetic_key', DIRECTRATE_API_KEY: 'directrate_synthetic_key',
  CTRIP_WENDAO_TOKEN: 'ctrip_synthetic_token', FLYBEST_ACCESS_TOKEN: 'flybest_synthetic_token',
});
const row = (id, enabled, isDefault = false) => ({ channel_id: id, preference_configured: true, enabled, is_default: isDefault });
const makeViews = rows => mergeTravelChannelSettings(travelChannelStatuses(baseEnv), rows, new Date('2027-01-01T00:00:00Z'));
const withDefaultCash = (overrides = {}) => {
  const enabled = [
    ['rollinggo', true, true], ['trivago', true, true], ['skiplagged', true, true],
    ['mytour', true, false], ['flybest', true, true], ['liteapi', false, false],
    ['directrate', true, true], ['ctrip', true, false], ['kiwi', false, false], ['viator', false, false],
  ];
  const map = new Map(enabled.map(([id, on, def]) => [id, row(id, on, def)]));
  for (const [id, value] of Object.entries(overrides)) map.set(id, row(id, value.enabled, value.isDefault));
  return [...map.values()];
};
const input = (overrides = {}) => ({
  hotelName: 'Rosewood Guangzhou', city: 'Guangzhou',
  checkIn: '2027-03-15', checkOut: '2027-03-17', adults: 2, rooms: 1, children: 0, childAges: [],
  ...overrides,
});
const planFor = (rows, profile, overrides = {}, customerView = false) =>
  planHotelComparisonChannels(makeViews(rows), input(overrides), { customerView, profile }).plan;
const selectedIds = plan => plan.selected.map(item => item.view.id).sort();
const skipped = (plan, id) => plan.skipped.find(item => item.channel_id === id);

const rosewood = {
  hotelName: 'Rosewood Guangzhou', city: 'Guangzhou',
  chainCode: 'MC', hotelCode: '12345', sabreCode: 'MC 12345',
  pointsEligibility: 'not_applicable', perksEligibility: 'confirmed',
};
const stRegis = {
  hotelName: 'The St. Regis Guangzhou', city: 'Guangzhou',
  chainCode: 'MC', hotelCode: '98765', sabreCode: 'MC 98765',
  loyaltyProgram: 'marriott', directrateHotelCode: 'GZ001',
  pointsEligibility: 'confirmed', perksEligibility: 'confirmed',
};

// A01: general cash + eligible benefits; points/flight/activity/Ctrip untouched.
{
  const internal = planFor(withDefaultCash(), rosewood);
  assert.deepEqual(selectedIds(internal), ['flybest', 'rollinggo', 'skiplagged', 'trivago']);
  assert.equal(internal.selected.find(item => item.view.id === 'flybest').selection, 'eligible_benefits');
  assert.equal(skipped(internal, 'directrate').reason_code, 'eligibility_not_applicable');
  assert.equal(skipped(internal, 'ctrip').reason_code, 'not_requested');
  assert.equal(skipped(internal, 'liteapi').reason_code, 'disabled');
  assert.equal(skipped(internal, 'mytour').reason_code, 'helper_not_needed');
  assert.equal(internal.helpers.length, 0, 'verified Sabre codes avoid MyTour');
  assert.equal(internal.eligibility.points, 'not_applicable');
  assert.equal(internal.eligibility.benefits, 'confirmed');

  const customer = planFor(withDefaultCash(), rosewood, {}, true);
  assert.deepEqual(selectedIds(customer), ['flybest', 'rollinggo', 'skiplagged', 'trivago']);
  assert.equal(selectedIds(customer).includes('directrate'), false);
  assert.equal(customer.helpers.length, 0);
  assert.equal(skipped(customer, 'directrate').reason_code, 'customer_hidden');
  assert.equal(skipped(customer, 'ctrip').reason_code, 'not_requested');
}

// A02: a hotel with confirmed points eligibility and admin default
// participation adds Directrate internally; customers never receive it.
{
  const internal = planFor(withDefaultCash(), stRegis, { hotelName: 'The St. Regis Guangzhou' });
  assert.deepEqual(selectedIds(internal), ['directrate', 'flybest', 'rollinggo', 'skiplagged', 'trivago']);
  assert.equal(internal.selected.find(item => item.view.id === 'directrate').selection, 'eligible_points');
  const customer = planFor(withDefaultCash(), stRegis, { hotelName: 'The St. Regis Guangzhou' }, true);
  assert.equal(selectedIds(customer).includes('directrate'), false);
  assert.equal(selectedIds(customer).includes('flybest'), true);
  assert.equal(skipped(customer, 'directrate').reason_code, 'customer_hidden');

  // Enabled and eligible is still not enough when the administrator did not
  // opt the paid channel into the default query. Explicit naming remains the
  // narrow exception (tested below).
  const nonDefault = planFor(withDefaultCash({
    flybest: { enabled: true, isDefault: false },
    directrate: { enabled: true, isDefault: false },
  }), stRegis, { hotelName: 'The St. Regis Guangzhou' });
  assert.deepEqual(selectedIds(nonDefault), ['rollinggo', 'skiplagged', 'trivago']);
  assert.equal(skipped(nonDefault, 'flybest').reason_code, 'not_default');
  assert.equal(skipped(nonDefault, 'directrate').reason_code, 'not_default');
}

// A02: no-award hotel and unknown hotel must not query Directrate. Unknown
// eligibility also blocks default-participating benefits/points channels.
{
  const noAward = planFor(withDefaultCash({ directrate: { enabled: true, isDefault: true } }), rosewood);
  assert.equal(selectedIds(noAward).includes('directrate'), false);
  assert.equal(skipped(noAward, 'directrate').reason_code, 'eligibility_not_applicable');

  const unknown = planFor(withDefaultCash({
    flybest: { enabled: true, isDefault: true },
    directrate: { enabled: true, isDefault: true },
  }), undefined);
  assert.deepEqual(selectedIds(unknown), ['flybest', 'rollinggo', 'skiplagged', 'trivago'], 'internal admin view may query FlyBest without a pre-saved eligibility flag');
  assert.equal(skipped(unknown, 'flybest')?.reason_code, undefined);
  assert.equal(skipped(unknown, 'directrate').reason_code, 'missing_points_chain');
  assert.equal(skipped(unknown, 'ctrip').reason_code, 'not_requested');
}

// Owner policy: internal admin queries may use the enabled points channel
// whenever the chain is known; the provider code is resolved by the adapter.
{
  const pointsUnknown = planFor(withDefaultCash({ directrate: { enabled: true, isDefault: true } }), undefined, {
    directrateChain: 'marriott',
  });
  assert.equal(selectedIds(pointsUnknown).includes('directrate'), true, 'known chain + enabled/default Directrate must be selected even when eligibility/code are not pre-saved');
  const customerUnknown = planFor(withDefaultCash(), undefined, {}, true);
  assert.equal(selectedIds(customerUnknown).includes('flybest'), false, 'customer view still requires confirmed benefits eligibility');
}

// A02: unknown eligibility really produces zero adapter traffic when only
// ineligible benefits/points channels are enabled.
{
  let calls = 0;
  const rows = ALL.map(id => row(id, id === 'directrate' || id === 'flybest', false));
  const result = await runTravelHotelComparison(input({
    hotelName: 'Rosewood Guangzhou',
    // Explicitly name the ineligible channels; the server must still not call them.
    channels: ['directrate', 'flybest'],
  }), {
    env: baseEnv,
    rows,
    confirmedHotelProfiles: [{
      hotelName: 'Rosewood Guangzhou', city: 'Guangzhou',
      pointsEligibility: 'not_applicable', perksEligibility: 'not_applicable',
    }],
    fetchImpl: async () => {
      calls += 1;
      throw new Error('unexpected supplier call');
    },
  });
  assert.equal(calls, 0, 'no network task may be created for ineligible channels');
  assert.equal(result.rows.length, 0, 'ineligible channels must not occupy result rows');
  assert.equal(result.planning.selected.length, 0);
  assert.equal(result.planning.skipped.find(item => item.channel_id === 'directrate').reason_code, 'eligibility_not_applicable');
  assert.equal(result.planning.skipped.find(item => item.channel_id === 'flybest').reason_code, 'eligibility_not_applicable');
}

// Explicit named points / benefits channels are strict request scope; cash
// channels are not added to the same task.
{
  const pointsOnly = planFor(withDefaultCash({ directrate: { enabled: true, isDefault: false } }), stRegis, {
    hotelName: 'The St. Regis Guangzhou', channels: ['directrate'],
  });
  assert.deepEqual(selectedIds(pointsOnly), ['directrate']);
  assert.equal(pointsOnly.mode, 'requested');
  assert.equal(skipped(pointsOnly, 'rollinggo').reason_code, 'not_requested');

  const benefitsOnly = planFor(withDefaultCash({ flybest: { enabled: true, isDefault: false } }), rosewood, { channels: ['flybest'] });
  assert.deepEqual(selectedIds(benefitsOnly), ['flybest']);
  assert.equal(skipped(benefitsOnly, 'rollinggo').reason_code, 'not_requested');

  const missingPointsCode = planFor(withDefaultCash(), {
    ...stRegis, directrateHotelCode: undefined,
  }, { hotelName: 'The St. Regis Guangzhou', channels: ['directrate'] });
  assert.deepEqual(selectedIds(missingPointsCode), ['directrate'], 'missing code is resolved by the Directrate adapter instead of being skipped');
  assert.equal(skipped(missingPointsCode, 'directrate')?.reason_code, undefined);

  const mixedAllUnknown = planFor(withDefaultCash(), rosewood, { channels: ['all', 'not-a-real-channel'] });
  assert.deepEqual(selectedIds(mixedAllUnknown), []);
  let unexpectedCall = false;
  await assert.rejects(() => runTravelHotelComparison(input({
    hotelName: 'Rosewood Guangzhou', channels: ['all', 'not-a-real-channel'],
  }), {
    env: baseEnv,
    rows: withDefaultCash(),
    fetchImpl: async () => { unexpectedCall = true; throw new Error('unexpected supplier call'); },
  }), /未知渠道/);
  assert.equal(unexpectedCall, false, 'an unknown name must fail before any network task instead of widening to all channels');

  const explicitButNotApplicable = planFor(withDefaultCash(), rosewood, { channels: ['directrate'] });
  assert.deepEqual(selectedIds(explicitButNotApplicable), []);
  assert.equal(skipped(explicitButNotApplicable, 'directrate').reason_code, 'eligibility_not_applicable');

  const customerCtrip = planFor(withDefaultCash({ ctrip: { enabled: true, isDefault: false } }), rosewood, { channels: ['ctrip'] }, true);
  assert.deepEqual(selectedIds(customerCtrip), ['ctrip']);
  assert.equal(customerCtrip.selected[0].selection, 'explicit_request');
}

// A01/A02: verified Sabre codes avoid MyTour; missing codes add MyTour as a
// helper only when FlyBest was actually selected.
{
  const unverified = {
    hotelName: 'Rosewood Guangzhou', city: 'Guangzhou',
    pointsEligibility: 'not_applicable', perksEligibility: 'confirmed',
  };
  const plan = planFor(withDefaultCash(), unverified);
  assert.deepEqual(selectedIds(plan), ['flybest', 'rollinggo', 'skiplagged', 'trivago']);
  assert.deepEqual(plan.helpers.map(view => view.id), ['mytour']);
  assert.equal(skipped(plan, 'mytour')?.reason_code, undefined);

  const verified = planFor(withDefaultCash(), rosewood);
  assert.equal(verified.helpers.length, 0);
  assert.equal(skipped(verified, 'mytour').reason_code, 'helper_not_needed');

  assert.deepEqual(sabreCodesForProfile({ hotelName: 'Rosewood', sabreCode: 'MC 12345' }), { chainCode: 'MC', hotelCode: '12345' });
  assert.deepEqual(sabreCodesForProfile({ hotelName: 'Rosewood', sabreCode: 'ambiguous' }), {});
}

// A05 / benefits: unsupported children or multiple rooms skip FlyBest by
// default instead of calling it with silently reduced conditions.
{
  const plan = planFor(withDefaultCash({ flybest: { enabled: true, isDefault: true } }), rosewood, {
    rooms: 2, children: 2, childAges: [8, 10],
  });
  assert.deepEqual(selectedIds(plan), ['rollinggo', 'skiplagged', 'trivago']);
  assert.equal(skipped(plan, 'flybest').reason_code, 'unsupported_conditions');
}

// A02: admin default does not override unknown/ineligible eligibility, and
// Ctrip stays a non-default explicit channel. Internal admin default still
// keeps the existing internal Ctrip behavior.
{
  const defaultFlyBestUnknown = planFor(withDefaultCash({ flybest: { enabled: true, isDefault: true } }), undefined);
  assert.equal(selectedIds(defaultFlyBestUnknown).includes('flybest'), true);
  assert.equal(skipped(defaultFlyBestUnknown, 'flybest')?.reason_code, undefined);

  const internalCtripDefault = planFor(withDefaultCash({ ctrip: { enabled: true, isDefault: true } }), rosewood);
  assert.equal(selectedIds(internalCtripDefault).includes('ctrip'), true, 'internal admin default keeps its explicit admin opt-in');
  const customerCtripDefault = planFor(withDefaultCash({ ctrip: { enabled: true, isDefault: true } }), rosewood, {}, true);
  assert.equal(selectedIds(customerCtripDefault).includes('ctrip'), false, 'customer default never auto-calls Ctrip');
  const customerAll = planFor(withDefaultCash({ ctrip: { enabled: true, isDefault: true } }), rosewood, { channels: ['all'] }, true);
  assert.equal(selectedIds(customerAll).includes('ctrip'), false, 'customer all does not silently add Ctrip');
  assert.equal(selectedIds(customerAll).includes('directrate'), false, 'customer all never includes points');
}

// The legacy single-channel tool must follow the same default-participation
// gate; otherwise an enabled-but-non-default main channel would remain a
// second, looser way to spend on the same supplier.
{
  const yes = planFor(withDefaultCash(), rosewood);
  assert.equal(legacyDefaultHotelChannelAvailable(makeViews(withDefaultCash())), true);
  assert.equal(legacyDefaultHotelChannelAvailable(makeViews(withDefaultCash({ rollinggo: { enabled: true, isDefault: false } }))), false);
  assert.equal(legacyDefaultHotelChannelAvailable(makeViews(withDefaultCash({ rollinggo: { enabled: false, isDefault: true } }))), false);
  const mixed = selectChannelsForKind(makeViews(withDefaultCash()), 'hotel', ['all', 'not-a-real-channel']);
  assert.deepEqual(mixed.unknown, ['not-a-real-channel']);
  assert.equal(mixed.selected.length, 0);
  assert.equal(selectedIds(yes).includes('rollinggo'), true);
}

// Raw input is validated before the lenient request builder can clamp it.
{
  const valid = { hotel_name: 'Rosewood Guangzhou', rooms: 1, adults: 2, children: 1, child_ages: [8], channels: ['trivago'], currency: 'CNY' };
  assert.doesNotThrow(() => validateHotelComparisonQueryInput(valid));
  for (const [label, patch] of [
    ['rooms above max', { rooms: 11 }],
    ['rooms below min', { rooms: 0 }],
    ['adults above max', { adults: 17 }],
    ['children above max', { children: 9 }],
    ['child age above max', { child_ages: [18] }],
    ['non-integer child age', { child_ages: [8.5] }],
    ['too many channels', { channels: Array.from({ length: 11 }, (_, index) => `c${index}`) }],
    ['silently truncated currency', { currency: 'CNYUSD' }],
  ]) {
    assert.throws(() => validateHotelComparisonQueryInput({ ...valid, ...patch }), `${label} must be rejected instead of clamped or truncated`);
  }
  assert.throws(() => validateHotelComparisonQueryInput({ ...valid, channels: 'trivago' }), /channels 必须是渠道数组/);
}

// Channel-specific occupancy limits are reported, never silently reduced.
{
  let networkCalls = 0;
  const result = await runTravelHotelComparison(input({ adults: 11, channels: ['rollinggo'] }), {
    env: baseEnv,
    rows: withDefaultCash(),
    fetchImpl: async () => { networkCalls += 1; throw new Error('unexpected supplier call'); },
  });
  assert.equal(networkCalls, 0, 'an unsupported RollingGo occupancy must fail before any paid request');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].status, 'needs_input');
  assert.match(result.rows[0].message, /1-10/);
}

console.log('Round 8 channel planner regression passed: eligibility-gated benefits/points with admin default participation, strict explicit scope, unknown-channel fail-closed, missing points code, Sabre code reuse, zero calls for ineligible channels, helper reuse, children/multi-room skip, legacy gate and Ctrip/customer boundaries');
