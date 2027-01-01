import assert from 'node:assert/strict';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import {
  customerHotelPlanView,
  planHotelComparisonChannels,
  runTravelHotelComparison,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { normaliseRecentTravelContext } from '../supabase/functions/ai-accounting/travel-context.ts';
import {
  annotateTravelReference,
  buildTravelFactBook,
} from '../supabase/functions/ai-accounting/travel-facts.ts';
import {
  applyTravelScopeDeclaration,
  emptyTravelScope,
  safeTravelScope,
} from '../supabase/functions/ai-accounting/travel-scope.ts';
import { makeMcpServer, routerFetch } from './support/mcp-fake.mjs';

const ALL = ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator'];
const env = name => ({ DIRECTRATE_API_KEY: 'dr_test_key' }[name]);
const row = (id, enabled, isDefault = false) => ({
  channel_id: id,
  preference_configured: true,
  enabled,
  is_default: isDefault,
});
const rows = ALL.map(id => row(id, id === 'directrate', id === 'directrate'));
const views = mergeTravelChannelSettings(
  travelChannelStatuses(env),
  rows,
  new Date('2027-01-01T00:00:00Z'),
);
const input = {
  hotelName: 'Sheraton Guangzhou Hotel',
  hotelNameEn: 'Sheraton Guangzhou Hotel',
  city: 'Guangzhou',
  country: 'CN',
  checkIn: '2027-01-11',
  checkOut: '2027-01-14',
  adults: 2,
  rooms: 1,
  children: 0,
  childAges: [],
  currency: 'CNY',
};

// Ordinary customers stay on the previous boundary; VIP customers are the only
// customer audience allowed to select the award channel.
{
  const ordinary = planHotelComparisonChannels(views, input, { customerView: true });
  const ordinarySkipped = ordinary.plan.skipped.find(item => item.channel_id === 'directrate');
  assert.equal(ordinarySkipped?.reason_code, 'customer_hidden', 'ordinary customers must still skip points');
  assert.equal(ordinary.plan.selected.some(item => item.view.id === 'directrate'), false);

  const vip = planHotelComparisonChannels(views, input, {
    customerView: true,
    customerPointsView: true,
  });
  assert.equal(vip.plan.selected.some(item => item.view.id === 'directrate'), true, 'VIP customers must select points by default');
  assert.equal(vip.plan.selected.find(item => item.view.id === 'directrate')?.selection, 'eligible_points');
  const customerPlan = customerHotelPlanView(vip.plan, { customerPointsView: true });
  assert.equal(customerPlan.selected.some(item => item.channel_label === '积分兑换' && item.role === 'points'), true);
  assert.equal(JSON.stringify(customerPlan).includes('directrate'), false);
  assert.equal(JSON.stringify(customerPlan).includes('Directrate'), false);
  assert.equal(
    customerHotelPlanView(vip.plan).selected.some(item => item.role === 'points'),
    false,
    'the safe plan must not leak a points row when the caller has not granted VIP access',
  );
}

const directrate = makeMcpServer({
  url: 'https://api.directrate.dev/mcp',
  requiredHeaders: { 'x-api-key': 'dr_test_key' },
  handlers: {
    hotels: args => {
      assert.equal(args.chain, 'marriott');
      return {
        homes: [],
        hotels: [{ code: 'GZ-SH', name: 'Sheraton Guangzhou Hotel', city: 'Guangzhou' }],
      };
    },
    award: args => {
      assert.equal(args.chain, 'marriott');
      assert.equal(args.hotel_code, 'GZ-SH');
      return {
        chain: 'marriott',
        hotel: { code: 'GZ-SH', name: 'Sheraton Guangzhou Hotel', brand: 'Sheraton', currency: 'CNY' },
        checkin: '2027-01-11',
        los: 3,
        occupancy: args.occupancy,
        status: 'available',
        award_rates: [{
          room_code: 'DLX',
          room_name: 'Deluxe King Room',
          rate_name: 'Free Night',
          award_type: 'standard',
          points_per_night: 56000,
          points_total: 168000,
          cash_copay: 120,
          taxes_fees: 30,
          currency: 'CNY',
          rooms_left: 2,
        }],
        cash_comparison: {
          lowest_cash: 1800,
          lowest_cash_after_tax: 2034,
          member_rate: 1800,
          currency: 'CNY',
          fx_to_usd: 1,
        },
        cpp: 1.02,
        lowest_points: 56000,
        credits_charged: 1,
        shopped_at: '2027-03-01T03:00:00Z',
      };
    },
  },
});

const comparisonContext = {
  env,
  fetchImpl: routerFetch([directrate]),
  settingsReady: true,
  rows,
  confirmedHotelProfiles: [],
};
const internal = await runTravelHotelComparison(input, comparisonContext);
const internalPoints = internal.rows.find(item => item.channel_id === 'directrate')?.offers[0];
assert.ok(internalPoints, 'internal comparison must still return the award offer');
assert.equal(internalPoints.price_kind, 'points');
assert.ok(Number(internalPoints.points_value_per_10k) > 0, 'internal valuation remains available to staff');
const awardCallsBeforeCustomer = directrate.calls.filter(call => call.name === 'award').length;

const vip = await runTravelHotelComparison(input, {
  ...comparisonContext,
  customerTravelView: true,
  customerPointsView: true,
});
assert.equal(vip.customer_pricing, true);
assert.equal(vip.planning, undefined, 'VIP customer results must not expose the internal plan');
assert.equal(directrate.calls.filter(call => call.name === 'award').length, awardCallsBeforeCustomer + 1, 'VIP customer queries must actually call the award provider');
const vipRow = vip.rows.find(item => item.channel_label === '积分兑换');
assert.ok(vipRow, 'VIP customer results must label the award row 积分兑换');
assert.equal(vipRow.status, 'ok');
assert.equal('channel_id' in vipRow, false, 'customer point rows must not expose Directrate');
const vipOffer = vipRow.offers.find(offer => offer.price_kind === 'points');
assert.ok(vipOffer);
assert.equal(vipOffer.points_per_night, 56000);
assert.equal(vipOffer.points_total, 168000);
assert.equal(vipOffer.cash_copay, 120);
assert.equal(vipOffer.cash_fees, 30);
assert.equal(vipOffer.points_program, 'marriott');
assert.equal(vipOffer.currency, 'CNY');
assert.equal(vipOffer.is_customer_price, true);
assert.equal(vipOffer.room_name, 'Deluxe King Room');
for (const field of [
  'price_basis', 'commission_estimate', 'commission_estimate_percent', 'commission_amount',
  'lowest_cash', 'lowest_cash_currency', 'cents_per_point', 'points_value_per_10k',
  'points_benchmark_per_10k', 'points_advantage', 'points_cash_total', 'points_copay',
  'points_fees', 'award_type', 'rate_plan_name',
]) {
  assert.equal(field in vipOffer, false, `VIP customer points offer must not expose ${field}`);
}
const vipJson = JSON.stringify(vip);
for (const forbidden of ['directrate', 'Directrate', 'commission', 'lowest_cash', 'cents_per_point', 'points_value_per_10k', 'points_benchmark', 'points_cash_total', 'cash_comparison', 'credits_charged']) {
  assert.equal(vipJson.includes(forbidden), false, `VIP customer payload must not contain ${forbidden}`);
}

const awardCallsAfterVip = directrate.calls.filter(call => call.name === 'award').length;
const ordinary = await runTravelHotelComparison(input, {
  ...comparisonContext,
  customerTravelView: true,
});
assert.equal(ordinary.customer_pricing, true);
assert.equal(ordinary.rows.some(row => row.channel_label === '积分兑换'), false, 'ordinary customers must not receive a points row');
assert.equal(ordinary.rows.some(row => row.offers.some(offer => offer.price_kind === 'points')), false);
assert.equal(directrate.calls.filter(call => call.name === 'award').length, awardCallsAfterVip, 'ordinary customers must not spend points credits');
assert.equal(JSON.stringify(ordinary).includes('积分兑换'), false);

// Customer-safe scope can only name the public points label for VIP.
{
  let vipScope = emptyTravelScope('customer');
  vipScope = applyTravelScopeDeclaration(vipScope, {
    service: 'hotel', mode: 'only', channels: ['积分兑换'],
  }, { views, customerView: true, customerPointsView: true });
  assert.deepEqual(vipScope.services.hotel.only, ['directrate']);
  const safeScope = safeTravelScope(vipScope, true, true);
  assert.deepEqual(safeScope.services.hotel.only_channels, ['积分兑换']);
  assert.equal(JSON.stringify(safeScope).includes('directrate'), false);
  assert.throws(
    () => applyTravelScopeDeclaration(emptyTravelScope('customer'), {
      service: 'hotel', mode: 'only', channels: ['积分兑换'],
    }, { views, customerView: true }),
    /不能查询/,
    'ordinary customers must not be able to create a points-only scope',
  );
}

// Recent context and model fact books need the same server-controlled switch.
{
  const reference = {
    audience: 'customer',
    conversation_id: 'conv-vip-points',
    retrieved_at: vip.retrieved_at,
    query: vip.query,
    rows: vip.rows,
  };
  const vipContext = normaliseRecentTravelContext(reference, {
    conversationId: 'conv-vip-points',
    customerTravelView: true,
    allowCustomerPoints: true,
  });
  const ordinaryContext = normaliseRecentTravelContext(reference, {
    conversationId: 'conv-vip-points',
    customerTravelView: true,
  });
  assert.equal(vipContext.rows.some(row => row.offers.some(offer => offer.price_kind === 'points')), true);
  assert.equal(ordinaryContext.rows.some(row => row.offers.some(offer => offer.price_kind === 'points')), false);
  assert.equal(JSON.stringify(ordinaryContext).includes('积分兑换'), false);
  assert.equal(JSON.stringify(ordinaryContext).includes('points_per_night'), false);

  const annotated = annotateTravelReference(vip, 'B1');
  const vipBook = buildTravelFactBook([{ batchId: 'B1', reference: annotated }], {
    audience: 'customer',
    allowCustomerPoints: true,
  });
  const ordinaryBook = buildTravelFactBook([{ batchId: 'B1', reference: annotated }], {
    audience: 'customer',
  });
  assert.equal(vipBook.items.some(item => item.item.price_kind === 'points'), true);
  assert.equal(ordinaryBook.items.some(item => item.item.price_kind === 'points'), false);
  const pointsFact = vipBook.items.find(item => item.item.price_kind === 'points');
  assert.equal(pointsFact?.channel_label, '积分兑换');
  assert.equal('channel_id' in pointsFact, false);
}

console.log('VIP points regression passed: VIP customers query and see safe award offers, ordinary customers never do, and internal valuation/valuation fields stay hidden');
