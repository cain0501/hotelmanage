import assert from 'node:assert/strict';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import {
  legacyDefaultHotelChannelAvailable,
  legacyHotelChannelAvailable,
  planHotelComparisonChannels,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { travelOfferBedClass, travelRateBedClass } from '../supabase/functions/ai-accounting/travel-room-match.ts';
import { normaliseRecentTravelContext } from '../supabase/functions/ai-accounting/travel-context.ts';
import { routeChatRequest } from '../supabase/functions/ai-accounting/chat-routing.ts';

const READ_TOOLS = [
  'summarize_business', 'get_order_detail', 'find_unpaid_orders', 'find_supplier_payables',
  'find_commission_outstanding', 'find_invoice_issues', 'find_duplicate_orders', 'search_other_income',
  'search_knowledge', 'get_travel_hotel_tags', 'search_travel_hotels', 'get_travel_hotel_info',
  'get_travel_hotel_rates', 'compare_travel_hotels', 'search_travel_flights', 'search_travel_activities',
  'set_travel_scope', 'get_active_draft',
];
const WRITE_TOOLS = ['draft_accounting', 'draft_order_from_visible_quote', 'draft_data_change', 'draft_memory', 'update_active_draft', 'discard_active_draft'];
const ALL_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS];
const route = (text, extra = {}) => routeChatRequest({ text, availableToolNames: ALL_TOOLS, travelEnabled: true, ...extra });

// Rework 01: a change of wording cannot make an authorised read capability
// disappear, and mere visibility must not inject unrelated materials or draft
// state into the request.
for (const text of [
  '不用查积分，只查杭州柏悦现金价',
  '别查机票，帮我看看北京王府半岛明天多少钱',
  '先别重新查价，直接总结',
  '只查价，不要保存',
  '从上海直飞东京明天多少钱',
  '酒店含往返接送吗',
  '换成双床呢',
  '只查 FlyBest',
]) {
  const result = route(text, {
    hasMaterials: true,
    activeDraft: { normalized_payload: { intent: 'order', order: { supplier: '旧草稿' } } },
  });
  for (const tool of READ_TOOLS) assert.ok(result.toolNames.includes(tool), `${text}: read tool ${tool} stays visible`);
  for (const tool of WRITE_TOOLS) assert.equal(result.toolNames.includes(tool), false, `${text}: read wording must not expose ${tool}`);
  assert.equal(result.includeMaterials, false, `${text}: unrelated materials are not injected`);
  assert.equal(result.includeActiveDraft, false, `${text}: unrelated active draft state is not injected`);
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'travelQueryBlocked'), false, 'keyword-based travel query blocking has been removed');
}

// Local write intent may open the quote draft tool; it remains a draft tool
// until the user confirms. "Do not save" still blocks all write tools.
{
  const draft = route('把刚才第二个方案做成草稿');
  assert.ok(draft.toolNames.includes('draft_order_from_visible_quote'));
  assert.ok(draft.toolNames.includes('draft_accounting'));
  assert.equal(draft.explicitNewOrder, false);
  assert.equal(draft.writeBlocked, false);
  for (const tool of READ_TOOLS) assert.ok(draft.toolNames.includes(tool), `quote-to-draft still keeps read tool ${tool} available`);

  const readOnly = route('只查价不要保存');
  assert.equal(readOnly.writeBlocked, true);
  for (const tool of WRITE_TOOLS) assert.equal(readOnly.toolNames.includes(tool), false, `do-not-save blocks ${tool}`);
  for (const tool of READ_TOOLS) assert.ok(readOnly.toolNames.includes(tool), `do-not-save keeps read tool ${tool} visible`);
}

// Enabling a legacy channel is enough for explicit single-channel discovery;
// administrator default participation is a separate planning preference.
const env = name => ({
  TRAVEL_PROVIDER: 'rollinggo',
  ROLLINGGO_API_KEY: 'rollinggo_synthetic_key',
  DIRECTRATE_API_KEY: 'directrate_synthetic_key',
  FLYBEST_ACCESS_TOKEN: 'flybest_synthetic_token',
}[name]);
const allRows = ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator']
  .map(channel_id => ({ channel_id, preference_configured: true, enabled: channel_id === 'rollinggo', is_default: false }));
const views = mergeTravelChannelSettings(travelChannelStatuses(env), allRows, new Date('2027-01-01T00:00:00Z'));
assert.equal(legacyHotelChannelAvailable(views), true, 'enabled RollingGo is a usable explicit single-channel capability');
assert.equal(legacyDefaultHotelChannelAvailable(views), false, 'not being an admin default is a separate planning state');

// Bed descriptions are the primary source. A conflict with the room name is
// retained as raw text but marked unknown so it cannot be sold as a king bed.
assert.equal(travelRateBedClass({ roomName: 'Classic King Room', bedTypeDescription: '2 Single Beds' }), 'unknown');
assert.equal(travelRateBedClass({ roomName: 'Classic Room', bedTypeDescription: '2 Single Beds' }), 'twin');
assert.equal(travelOfferBedClass({ roomName: 'King Room', bedType: '2 Single Beds' }), 'unknown');
assert.equal(travelOfferBedClass({ roomName: 'Twin Room', bedType: '2 Single Beds' }), 'twin');

// Points-channel planning uses reliable brand evidence but an explicit
// exclusion still wins.
{
  const rows = allRows.map(row => row.channel_id === 'directrate' || row.channel_id === 'mytour'
    ? { ...row, enabled: true, is_default: row.channel_id === 'directrate' }
    : row);
  const planViews = mergeTravelChannelSettings(travelChannelStatuses(env), rows, new Date('2027-01-01T00:00:00Z'));
  const input = {
    hotelName: 'Park Hyatt Hangzhou', city: 'Hangzhou', checkIn: '2027-03-15', checkOut: '2027-03-16',
    adults: 2, rooms: 1, children: 0, childAges: [], currency: 'CNY',
  };
  const plan = planHotelComparisonChannels(planViews, input).plan;
  assert.ok(plan.selected.some(item => item.view.id === 'directrate'), 'Hyatt brand evidence adds the internal points channel');
  const excluded = planHotelComparisonChannels(planViews, { ...input, excludeChannels: ['directrate'] }).plan;
  assert.equal(excluded.selected.some(item => item.view.id === 'directrate'), false);
  assert.equal(excluded.skipped.find(item => item.channel_id === 'directrate')?.reason_code, 'explicitly_excluded');
}

// The server context keeps the browser's actual visible order and UI state,
// including the visible IDs, after rebuilding the customer allow-list.
{
  const raw = {
    conversation_id: 'conv-visible',
    audience: 'customer',
    query: { hotel_name: 'Rosewood Guangzhou', check_in: '2027-03-15', check_out: '2027-03-17', rooms: 1, adults_per_room: 2 },
    rows: [{
      row_id: 'row-a', channel_label: '奢隐', status: 'ok', retrieved_at: '2027-03-01T03:00:00Z',
      offers: [{ offer_id: 'offer-a', price_kind: 'cash', currency: 'CNY', total_price: 1000, room_name: 'King Room' }],
    }],
    display_order: [{ offer_id: 'offer-a', channel_label: '奢隐', room_name: 'King Room', display_index: 1, current_visible: true }],
    ui_state: { filters: { meal: 'double', freeCancel: true, bed: 'king' }, unit: 'stay', visible_offer_ids: ['offer-a'] },
  };
  const safe = normaliseRecentTravelContext(raw, { conversationId: 'conv-visible', customerTravelView: true });
  assert.ok(safe);
  assert.equal(safe.display_order[0].offer_id, 'offer-a');
  assert.equal(safe.display_order[0].display_index, 1);
  assert.equal(safe.display_order[0].current_visible, true);
  assert.deepEqual(safe.ui_state, { filters: { meal: 'double', freeCancel: true, bed: 'king' }, unit: 'stay', visible_offer_ids: ['offer-a'] });
}

console.log('Round 9 rework01 regression passed: all authorised read capabilities stay visible, write constraints stay separate, legacy non-default channel is discoverable, bed conflicts are marked unknown, points exclusions hold and the server context keeps actual UI order/state');
