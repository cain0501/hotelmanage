import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeChatRequest } from '../supabase/functions/ai-accounting/chat-routing.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const functionSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');
const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');

const ALL_TOOLS = [
  'draft_data_change',
  'summarize_business',
  'get_order_detail',
  'find_unpaid_orders',
  'find_supplier_payables',
  'find_commission_outstanding',
  'find_invoice_issues',
  'find_duplicate_orders',
  'search_other_income',
  'search_knowledge',
  'draft_memory',
  'draft_accounting',
  'draft_order_from_visible_quote',
  'get_travel_hotel_tags',
  'search_travel_hotels',
  'get_travel_hotel_info',
  'get_travel_hotel_rates',
  'compare_travel_hotels',
  'search_travel_flights',
  'search_travel_activities',
  'set_travel_scope',
  'get_active_draft',
  'update_active_draft',
  'discard_active_draft',
];
const BASE_READ_TOOL_NAMES = [
  'summarize_business', 'get_order_detail', 'find_unpaid_orders', 'find_supplier_payables',
  'find_commission_outstanding', 'find_invoice_issues', 'find_duplicate_orders', 'search_other_income',
  'search_knowledge', 'get_active_draft',
];
const TRAVEL_READ_TOOL_NAMES = [
  'get_travel_hotel_tags', 'search_travel_hotels', 'get_travel_hotel_info', 'get_travel_hotel_rates',
  'compare_travel_hotels', 'search_travel_flights', 'search_travel_activities', 'set_travel_scope',
];

function route(input) {
  return routeChatRequest({ availableToolNames: ALL_TOOLS, ...input });
}

function assertNoTools(result, names, message) {
  for (const name of names) assert.equal(result.toolNames.includes(name), false, message || `unexpected tool ${name}`);
}

{
  const result = route({
    text: '请根据已上传的订单材料生成订单草稿，销售字段保持留空。',
    hasMaterials: true,
    materialAction: 'order_draft',
    forceMaterialDraft: true,
    travelEnabled: false,
  });
  assert.deepEqual(result.intents, ['accounting']);
  assert.equal(result.includeMaterials, true);
  assert.equal(result.includeActiveDraft, false);
  assert.ok(result.toolNames.includes('draft_accounting'));
  assert.ok(result.toolNames.includes('get_order_detail'));
  // Read-only capabilities stay discoverable; only mutation tools remain scoped.
  assert.ok(result.toolNames.includes('get_active_draft'));
  assertNoTools(result, ['update_active_draft', 'discard_active_draft'], 'material intake without an active draft must not expose active-draft mutation tools');
  assertNoTools(result, ['draft_data_change', 'draft_memory'], 'material intake must not expose unrelated write tools');
}

{
  const result = route({ text: '材料里的订单号是什么？', hasMaterials: true, travelEnabled: false });
  assert.deepEqual(result.intents, ['business_query']);
  assert.equal(result.includeMaterials, true, 'a material-data question may use the material context');
  assert.ok(result.toolNames.includes('get_order_detail'));
  assertNoTools(result, ['draft_accounting', 'draft_memory'], 'reading a material field must not expose write tools');
  assert.ok(result.toolNames.includes('search_knowledge'), 'all authorised read-only capabilities stay discoverable');
}

{
  const result = route({ text: '本月酒店业务赚了多少钱？', hasMaterials: true, travelEnabled: false });
  assert.deepEqual(result.intents, ['business_query']);
  assert.equal(result.includeMaterials, false, 'stale materials must not be sent to an unrelated business query');
  assert.ok(result.toolNames.includes('summarize_business'));
  assertNoTools(result, ['draft_accounting', 'draft_data_change', 'draft_memory'], 'business query must not expose write tools');
}

{
  const result = route({ text: '万豪入住政策是什么？', hasMaterials: true, travelEnabled: false });
  assert.deepEqual(result.intents, ['knowledge']);
  assert.deepEqual(result.toolNames, BASE_READ_TOOL_NAMES, 'travel-disabled chat exposes every authorised read-only tool');
  assert.equal(result.includeMaterials, false, 'knowledge-only answers should not receive unrelated materials');
  assert.equal(result.fallbackAll, false);

  const howTo = route({ text: '怎么开发票？', travelEnabled: false });
  assert.deepEqual(howTo.intents, ['knowledge']);
  assert.deepEqual(howTo.toolNames, BASE_READ_TOOL_NAMES);

  const greetingHowTo = route({ text: '你好，怎么开发票？', travelEnabled: false });
  assert.deepEqual(greetingHowTo.intents, ['knowledge']);

  const writing = route({ text: '如何写一封酒店邮件？', travelEnabled: false });
  assert.deepEqual(writing.intents, ['general']);
  assert.deepEqual(writing.toolNames, BASE_READ_TOOL_NAMES);
}

{
  const result = route({ text: '收到客户款1000', travelEnabled: false });
  assert.deepEqual(result.intents, ['accounting']);
  assert.ok(result.toolNames.includes('draft_accounting'));
  assertNoTools(result, ['update_active_draft', 'discard_active_draft'], 'accounting without an active draft must not expose active-draft mutation tools');
  assert.ok(result.toolNames.includes('get_active_draft'), 'reading the draft is a read-only capability');
  assertNoTools(result, ['draft_data_change', 'draft_memory']);
}

{
  const orderIntake = route({
    text: `预定日期：12月15
入住酒店：广州瑰丽酒店
入住日期：12.17-12.18一晚
入住房型：广州塔景尊贵客房/双早
预定姓名：蓝安琪
成本3600，卖价3700
确认号：9731659`,
    travelEnabled: false,
  });
  assert.deepEqual(orderIntake.intents, ['accounting'], 'a partial order fact sheet must route to draft creation');
  assert.equal(orderIntake.orderIntake, true);
  assert.ok(orderIntake.toolNames.includes('draft_accounting'));
  assertNoTools(orderIntake, ['draft_data_change']);

  const orderQuery = route({ text: '广州瑰丽酒店的入住日期、确认号和成本是多少？', travelEnabled: false });
  assert.deepEqual(orderQuery.intents, ['business_query']);
  assert.equal(orderQuery.orderIntake, false, 'a question about several order fields must remain a query');
  assertNoTools(orderQuery, ['draft_accounting']);
}

{
  const activeDraft = { normalized_payload: { intent: 'order', order: { type: 'hotel', supplier: '广州瑰丽酒店' } } };
  const supplement = route({
    text: `1. “入住人：蓝安琪”，预定人：域见
2. 客户付款状态：已付、供应商/平台付款状态：已付。
3. 订单渠道（同行）、预定平台（如酒店官网/供应商直付）。
4. 订单状态（是否已确认）：已确认、取消政策：不可取消
5. 是否开票及开票公司（未开票）。
6. 入住人数：2`,
    travelEnabled: false,
    activeDraft,
  });
  assert.deepEqual(supplement.intents, ['draft_edit'], 'an active-draft field supplement must not become a new query or draft');
  assert.ok(supplement.toolNames.includes('get_active_draft'));
  assert.ok(supplement.toolNames.includes('update_active_draft'));
  assert.ok(supplement.toolNames.includes('discard_active_draft'));
  assertNoTools(supplement, ['draft_accounting', 'draft_data_change']);
  assert.equal(supplement.includeActiveDraft, true);
}

{
  const activeDraft = { normalized_payload: { intent: 'order', material_order: true, order: {} } };
  const result = route({ text: '收到客户款1000', travelEnabled: false, activeDraft });
  assert.deepEqual(result.intents, ['accounting']);
  assert.equal(result.includeActiveDraft, true);
  assert.ok(result.toolNames.includes('get_active_draft'));
  assert.ok(result.toolNames.includes('update_active_draft'));
  assert.ok(result.toolNames.includes('discard_active_draft'));
}

{
  const result = route({ text: '收到客户款多少？', travelEnabled: false });
  assert.deepEqual(result.intents, ['business_query']);
  assertNoTools(result, ['draft_accounting', 'draft_data_change'], 'a payment question must not be treated as a capture command');
}

{
  const result = route({ text: '把万豪酒店的渠道统一改成OTA', travelEnabled: false });
  assert.deepEqual(result.intents, ['data_change']);
  assert.ok(result.toolNames.includes('draft_data_change'));
  assertNoTools(result, ['draft_accounting', 'draft_memory'], 'batch data change needs only its write capability and read tools');
}

{
  const activeDraft = { normalized_payload: { intent: 'order', order: {}, material_order: true } };
  const result = route({ text: '把入住日期改成12月8日', hasMaterials: true, travelEnabled: false, activeDraft });
  assert.deepEqual(result.intents, ['draft_edit']);
  assert.ok(result.toolNames.includes('get_active_draft'));
  assert.ok(result.toolNames.includes('update_active_draft'));
  assert.ok(result.toolNames.includes('discard_active_draft'));
  assert.equal(result.includeMaterials, true);
  assert.equal(result.includeActiveDraft, true);
  assertNoTools(result, ['draft_accounting', 'draft_data_change'], 'editing an active draft must use draft tools, not new-draft or order-write tools');
}

{
  const activeDraft = { normalized_payload: { intent: 'order', material_order: true, order: {} } };
  const result = route({ text: '把万豪酒店的渠道统一改成OTA', hasMaterials: true, travelEnabled: false, activeDraft });
  assert.deepEqual(result.intents, ['data_change']);
  assert.equal(result.includeActiveDraft, false, 'a clear batch order update must not be routed to the active draft');
  assert.ok(result.toolNames.includes('get_active_draft'), 'reading the draft remains a read-only capability');
  assertNoTools(result, ['update_active_draft', 'discard_active_draft'], 'draft mutation tools must not be exposed for a clear batch order update');

  const query = route({ text: '本月利润是多少？', hasMaterials: true, travelEnabled: false, activeDraft });
  assert.equal(query.includeActiveDraft, false, 'unrelated queries must not receive the active draft');
  assertNoTools(query, ['update_active_draft', 'discard_active_draft']);
  assert.ok(query.toolNames.includes('get_active_draft'), 'the tool is visible but active draft data is not injected');

  const fallback = route({ text: '帮我看看这个东西', hasMaterials: true, travelEnabled: false, activeDraft });
  assert.equal(fallback.fallbackAll, true);
  assert.equal(fallback.includeActiveDraft, false, 'unrelated text must not receive active draft data merely because the tool is visible');
  assert.equal(fallback.includeMaterials, false, 'unrelated text must not receive materials merely because the tool is visible');
}

{
  const result = route({ text: '记住，以后默认按下单日期统计', travelEnabled: false });
  assert.deepEqual(result.intents, ['memory']);
  assert.ok(result.toolNames.includes('draft_memory'));
  for (const name of BASE_READ_TOOL_NAMES) assert.ok(result.toolNames.includes(name));
}

{
  const result = route({ text: '记住，以后默认按下单日期统计，顺便查一下本月利润', travelEnabled: false });
  assert.deepEqual(new Set(result.intents), new Set(['business_query', 'memory']));
  assert.ok(result.toolNames.includes('summarize_business'));
  assert.ok(result.toolNames.includes('draft_memory'));
}

{
  const enabled = route({ text: '厦门W酒店今天多少钱？', travelEnabled: true });
  for (const name of [...BASE_READ_TOOL_NAMES, ...TRAVEL_READ_TOOL_NAMES]) assert.ok(enabled.toolNames.includes(name), `authorised read tool ${name} must be discoverable`);
  assertNoTools(enabled, ['draft_accounting', 'draft_order_from_visible_quote', 'draft_data_change'], 'travel questions must not expose write tools');
  assert.equal(enabled.includeMaterials, false);

  const disabled = route({ text: '厦门W酒店今天多少钱？', travelEnabled: false, availableToolNames: ALL_TOOLS });
  assert.equal(disabled.toolNames.includes('search_travel_hotels'), false);
  assert.equal(disabled.toolNames.includes('get_travel_hotel_rates'), false);
  assert.equal(disabled.toolNames.includes('get_travel_hotel_info'), false);
  assert.equal(disabled.toolNames.includes('get_travel_hotel_tags'), false);
}

{
  const nearby = route({ text: '杭州西溪湿地附近酒店', travelEnabled: true });
  const facilities = route({ text: '北京王府井希尔顿酒店有停车场吗？', travelEnabled: true });
  assert.ok(facilities.toolNames.includes('get_travel_hotel_info'));
  const nextBatch = route({ text: '换一批', travelEnabled: true });
  assert.ok(nextBatch.toolNames.includes('search_travel_hotels'));
  for (const result of [nearby, facilities, nextBatch]) {
    for (const name of TRAVEL_READ_TOOL_NAMES) assert.ok(result.toolNames.includes(name), 'travel wording must not hide any authorised read-only travel tool');
  }
}

{
  const result = route({ text: '你好', travelEnabled: true });
  assert.deepEqual(result.intents, ['general']);
  // Round 9 rework: every authorised read-only capability is discoverable.
  for (const name of [...BASE_READ_TOOL_NAMES, ...TRAVEL_READ_TOOL_NAMES]) assert.ok(result.toolNames.includes(name));
  assert.equal(result.fallbackAll, false);

  const weather = route({ text: '今天天气怎么样？', travelEnabled: true });
  assert.deepEqual(weather.intents, ['general']);
  for (const name of TRAVEL_READ_TOOL_NAMES) assert.ok(weather.toolNames.includes(name));
}

{
  const result = route({ text: '帮我看看这个东西', hasMaterials: true, travelEnabled: false });
  assert.equal(result.fallbackAll, true);
  assert.deepEqual(result.intents, []);
  assert.equal(result.includeMaterials, false, 'unrelated text must not receive materials because read tools are visible');
  assert.ok(result.toolNames.includes('summarize_business'));
  assertNoTools(result, ['draft_accounting', 'draft_order_from_visible_quote', 'draft_data_change', 'draft_memory', 'update_active_draft', 'discard_active_draft'], 'unknown intent must not expose write tools');
}

{
  const price = route({ text: '查广州瑰丽明天的价格', travelEnabled: true });
  assert.ok(price.intents.includes('business_query'), 'the business keyword remains a hint beside the hotel capability');
  assert.ok(price.toolNames.includes('summarize_business'));
  assert.ok(price.toolNames.includes('compare_travel_hotels'), 'a business-looking sentence still exposes the hotel read-only entry');
  assertNoTools(price, ['draft_accounting', 'draft_data_change'], 'price lookup must stay read-only');

  const shuttle = route({ text: '这家酒店含往返接送吗', travelEnabled: true });
  assert.ok(shuttle.toolNames.includes('compare_travel_hotels'));
  assert.ok(shuttle.toolNames.includes('get_travel_hotel_info'), 'hotel shuttle details may need the static hotel-info tool');
  assert.ok(shuttle.toolNames.includes('search_travel_flights'), 'flight capability stays discoverable; the model decides not to call it for a hotel question');
  assert.ok(shuttle.toolNames.includes('search_travel_activities'));

  const roomChange = route({ text: '换成双床呢', travelEnabled: true });
  assert.ok(roomChange.toolNames.includes('compare_travel_hotels'), 'follow-up edits still expose the hotel tool');
  assert.equal(roomChange.fallbackAll, true);
  assertNoTools(roomChange, ['draft_accounting', 'draft_data_change', 'draft_memory'], 'a follow-up must not widen to all write tools');

  const onlyFlyBest = route({ text: '只查 FlyBest', travelEnabled: true });
  assert.ok(onlyFlyBest.toolNames.includes('compare_travel_hotels'));
  assertNoTools(onlyFlyBest, ['draft_accounting', 'draft_data_change', 'draft_memory'], 'channel-only follow-up must not widen to all write tools');

  const orderAmount = route({ text: '查昨天录入的订单金额', travelEnabled: true });
  assert.ok(orderAmount.intents.includes('business_query'));
  assert.ok(orderAmount.toolNames.includes('summarize_business'));
  assert.ok(orderAmount.toolNames.includes('compare_travel_hotels'), 'business query and hotel read-only capability coexist');
  assertNoTools(orderAmount, ['draft_accounting', 'draft_data_change'], 'order lookup must not expose write tools');

  const noQuery = route({ text: '不要查了，只总结刚才的', travelEnabled: true });
  for (const name of TRAVEL_READ_TOOL_NAMES) assert.ok(noQuery.toolNames.includes(name), 'query decision belongs to the model, not to keyword-based tool hiding');
  assertNoTools(noQuery, ['draft_accounting', 'draft_data_change', 'draft_memory']);

  const readOnlyPrice = route({ text: '只查价不要保存', travelEnabled: true });
  assert.equal(readOnlyPrice.writeBlocked, true);
  assert.ok(readOnlyPrice.toolNames.includes('compare_travel_hotels'), 'do-not-save still permits a read-only price lookup');
  assertNoTools(readOnlyPrice, ['draft_accounting', 'draft_data_change', 'update_active_draft'], 'do-not-save must still block writes');
  assert.ok(readOnlyPrice.toolNames.includes('get_active_draft'), 'do-not-save must not hide a read-only draft view');

  const flight = route({ text: '帮我查下周三广州到上海的往返机票', travelEnabled: true });
  assert.ok(flight.toolNames.includes('search_travel_flights'));
  assert.ok(flight.toolNames.includes('compare_travel_hotels'), 'hotel discovery stays available but is not required to be called');
  assert.ok(flight.toolNames.includes('search_travel_activities'), 'all authorised travel capabilities stay visible');
}

{
  const orderDetail = route({ text: '订单 S-DEMO-001 的确认号是什么？', travelEnabled: false });
  assert.deepEqual(orderDetail.intents, ['business_query'], '确认号 is a field name, not an edit command');
  assertNoTools(orderDetail, ['draft_data_change'], 'order-detail questions must not be mistaken for order writes');

  const policy = route({ text: '酒店取消政策有哪些常见类型？', travelEnabled: false });
  assert.deepEqual(policy.intents, ['knowledge'], '取消政策 is a knowledge topic, not an order edit');
  assertNoTools(policy, ['draft_data_change'], 'policy questions must not expose order-write tools');

  const batch = route({ text: '把本月所有订单的渠道统一改成OTA', hasMaterials: true, activeDraft: { normalized_payload: { material_order: true } }, travelEnabled: false });
  assert.deepEqual(batch.intents, ['data_change'], 'a clear batch command must not also open query tools because it mentions this month');
  assertNoTools(batch, ['draft_accounting', 'draft_order_from_visible_quote', 'draft_memory'], 'a batch command must not carry write tools for other tasks');
  assert.ok(batch.toolNames.includes('summarize_business'), 'all read-only query capabilities remain discoverable');

  const policyQuestion = route({ text: '酒店入住需要提供哪些证件？', travelEnabled: false });
  assert.deepEqual(policyQuestion.intents, ['knowledge']);
  assert.deepEqual(policyQuestion.toolNames, BASE_READ_TOOL_NAMES);
}

{
  const pastedOrder = `入住酒店：示例府邸
预定日期：2026年12月29日
入住日期：2027年1月4日
离店日期：2027年1月10日
入住房型：开放式江景公寓
间数：3
餐型：单早
入住人：甲、乙、丙
取消政策：不可取消
GMV / 售价：24300
成本金额：22667
供应商 / 平台已付金额：22667
客户已收金额：24300
结算模式：我方代付
开票状态：未开票`;
  const raw = route({ text: pastedOrder, travelEnabled: false });
  assert.deepEqual(raw.intents, ['accounting'], 'a pasted field sheet must route to draft creation');
  assert.equal(raw.orderIntake, true);
  assert.ok(raw.toolNames.includes('draft_accounting'));
  assertNoTools(raw, ['draft_data_change'], 'order fields must not become a batch edit command');

  const withoutGmv = route({ text: pastedOrder.replace('GMV / 售价：24300\n', ''), travelEnabled: false });
  const explicitNew = route({ text: `新增订单。\n${pastedOrder}`, travelEnabled: false });
  const quickDraft = route({ text: `新增订单。请先为我整理一份酒店预订草稿，信息如下\n${pastedOrder}`, travelEnabled: false });
  for (const [label, result] of [['without GMV', withoutGmv], ['explicit new order', explicitNew], ['quick draft with pasted sheet', quickDraft]]) {
    assert.deepEqual(result.intents, ['accounting'], `${label} must route only to accounting`);
    assert.ok(result.toolNames.includes('draft_accounting'), `${label} must expose draft_accounting`);
  }

  for (const query of ['上月 GMV 多少', '查重复', '只核对利润']) {
    const result = route({ text: `${query}\n${pastedOrder}`, travelEnabled: false });
    assert.ok(result.intents.includes('business_query'), `${query} + order sheet must remain a query`);
    assert.equal(result.orderIntake, false, `${query} must not become order intake`);
    assertNoTools(result, ['draft_accounting', 'draft_data_change'], `${query} must not expose draft writes`);
  }

  for (const query of ['帮我查一下有没有重复', '有没有重复订单', '是否重复', '查重一下', '这些订单重复了吗', '重复预订核对']) {
    for (const travelEnabled of [false, true]) {
      for (const activeDraft of [null, { normalized_payload: { intent: 'order', order: { supplier: '旧草稿酒店' } } }]) {
        const result = route({ text: `${query}\n${pastedOrder}`, travelEnabled, activeDraft });
        assert.ok(result.intents.includes('business_query'), `${query} (travel=${travelEnabled}) must route to business query`);
        assert.ok(result.toolNames.includes('find_duplicate_orders'), `${query} must expose find_duplicate_orders`);
        assert.equal(result.orderIntake, false, `${query} must not create an order draft`);
        assertNoTools(result, ['draft_accounting', 'draft_data_change', 'update_active_draft', 'discard_active_draft'], `${query} must not expose draft-write tools`);
      }
    }
  }

  for (const query of ['这笔是不是录过了', '帮忙核实下是否已经录入']) {
    for (const placement of ['prefix', 'suffix']) {
      for (const travelEnabled of [false, true]) {
        for (const activeDraft of [null, { normalized_payload: { intent: 'order', order: { supplier: '旧草稿酒店' } } }]) {
          const text = placement === 'prefix' ? `${query}\n${pastedOrder}` : `${pastedOrder}\n${query}`;
          const result = route({ text, travelEnabled, activeDraft });
          assert.ok(result.intents.includes('business_query'), `${placement} duplicate question "${query}" (travel=${travelEnabled}) must route to business query`);
          assert.ok(result.toolNames.includes('find_duplicate_orders'), `${placement} "${query}" must expose find_duplicate_orders`);
          assert.equal(result.orderIntake, false, `${placement} "${query}" must not become a new order`);
          assert.equal(result.draftIntakeAmbiguous, false, `${placement} "${query}" must not ask to replace a draft before checking duplicates`);
          assertNoTools(result, ['draft_accounting', 'draft_data_change', 'update_active_draft', 'discard_active_draft'], `${placement} "${query}" must not expose draft-write tools`);
        }
      }
    }
  }

  for (const query of ['这单录过吗', '这单已经录了吗', '这个录了没']) {
    for (const placement of ['prefix', 'suffix']) {
      for (const travelEnabled of [false, true]) {
        for (const activeDraft of [null, { normalized_payload: { intent: 'order', order: { supplier: '旧草稿酒店' } } }]) {
          const text = placement === 'prefix' ? `${query}\n${pastedOrder}` : `${pastedOrder}\n${query}`;
          const result = route({ text, travelEnabled, activeDraft });
          assert.ok(result.intents.includes('business_query'), `${placement} "${query}" must route to business query`);
          assert.ok(result.toolNames.includes('find_duplicate_orders'), `${placement} "${query}" must expose find_duplicate_orders`);
          assert.equal(result.orderIntake, false, `${placement} "${query}" must not create an order`);
          assertNoTools(result, ['draft_accounting', 'draft_data_change', 'update_active_draft', 'discard_active_draft'], `${placement} "${query}" must not expose draft-write tools`);
        }
      }
    }
  }

  for (const placement of ['prefix', 'suffix']) {
    for (const travelEnabled of [false, true]) {
      for (const activeDraft of [null, { normalized_payload: { intent: 'order', order: { supplier: '旧草稿酒店' } } }]) {
        const text = placement === 'prefix'
          ? `新增前先查重，不要录入\n${pastedOrder}`
          : `${pastedOrder}\n新增前先查重，不要录入`;
        const result = route({ text, travelEnabled, activeDraft });
        assert.ok(result.intents.includes('business_query'), `${placement} duplicate-first/no-intake must remain a query`);
        assert.ok(result.toolNames.includes('find_duplicate_orders'), `${placement} duplicate-first/no-intake must expose find_duplicate_orders`);
        assert.equal(result.intents.includes('accounting'), false, `${placement} duplicate-first/no-intake must not expose intake`);
        assertNoTools(result, ['draft_accounting', 'draft_data_change', 'update_active_draft', 'discard_active_draft'], `${placement} duplicate-first/no-intake must only expose read tools`);
      }
    }
  }

  for (const placement of ['prefix', 'suffix']) {
    for (const travelEnabled of [false, true]) {
      for (const activeDraft of [null, { normalized_payload: { intent: 'order', order: { supplier: '旧草稿酒店' } } }]) {
        const text = placement === 'prefix'
          ? `新增订单，GMV 见下方\n${pastedOrder}`
          : `${pastedOrder}\n新增订单，GMV 见下方`;
        const result = route({ text, travelEnabled, activeDraft });
        assert.ok(result.toolNames.includes('draft_accounting'), `${placement} explicit new order with a GMV pointer must keep draft_accounting`);
        assert.equal(result.orderIntake, true, `${placement} explicit new order with a GMV pointer must remain intake`);
        assert.equal(result.intents.includes('business_query'), false, `${placement} "GMV 见下方" is data placement, not a query request`);
        assertNoTools(result, ['draft_data_change'], `${placement} explicit new order must not become a data-change command`);
        if (!activeDraft) assertNoTools(result, ['update_active_draft', 'discard_active_draft'], 'a new order without an active draft must not expose active-draft write tools');
      }
    }
  }

  for (const placement of ['prefix', 'suffix']) {
    for (const travelEnabled of [false, true]) {
      for (const activeDraft of [null, { normalized_payload: { intent: 'order', order: { supplier: '旧草稿酒店' } } }]) {
        const text = placement === 'prefix'
          ? `新增订单，帮我算一下利润\n${pastedOrder}`
          : `${pastedOrder}\n新增订单，帮我算一下利润`;
        const result = route({ text, travelEnabled, activeDraft });
        assert.ok(result.toolNames.includes('draft_accounting'), `${placement} explicit new order plus profit calculation must keep intake`);
        assert.ok(result.toolNames.includes('summarize_business'), `${placement} explicit new order plus profit calculation must also expose business query`);
        assert.equal(result.orderIntake, true, `${placement} mixed new+profit remains intake alongside the query`);
        assertNoTools(result, ['draft_data_change'], `${placement} mixed new+profit must not become an edit command`);
        if (!activeDraft) assertNoTools(result, ['update_active_draft', 'discard_active_draft'], 'mixed new+profit without an active draft must not expose active-draft write tools');
      }
    }
  }

  const activeDraft = { normalized_payload: { intent: 'order', order: { supplier: '旧草稿酒店' } } };
  const ambiguous = route({ text: pastedOrder, activeDraft, travelEnabled: false });
  assert.equal(ambiguous.draftIntakeAmbiguous, true, 'a full new sheet paste with an active draft must ask before replacing it');
  assert.ok(ambiguous.toolNames.includes('get_active_draft'));
  assert.ok(ambiguous.toolNames.includes('search_knowledge'), 'read-only tools stay visible');
  assertNoTools(ambiguous, ['draft_accounting', 'draft_order_from_visible_quote', 'draft_data_change', 'update_active_draft', 'discard_active_draft'], 'ambiguous replacement must not expose any mutation tool');
  assert.equal(ambiguous.includeActiveDraft, true);
  const explicitReplacement = route({ text: `新建订单。\n${pastedOrder}`, activeDraft, travelEnabled: false });
  assert.ok(explicitReplacement.toolNames.includes('draft_accounting'), 'an explicit new-order command may replace the active draft');
  assert.ok(!explicitReplacement.intents.includes('business_query'), 'an explicit new-order command must remain an intake rather than a duplicate query');
  const costEdit = route({ text: '成本改成23000', activeDraft, travelEnabled: false });
  assert.deepEqual(costEdit.intents, ['draft_edit'], 'a short field change must edit the active draft');
  assert.ok(costEdit.toolNames.includes('update_active_draft'));
  assertNoTools(costEdit, ['draft_accounting'], 'a short field change must not create another order');
}

{
  const withVisibleQuote = route({
    text: '第二个也弄一份，可以吗？',
    travelEnabled: true,
    hasVisibleTravelQuote: true,
  });
  assert.ok(withVisibleQuote.toolNames.includes('draft_order_from_visible_quote'), 'visible quote context exposes the prefill capability without a verb list');
  const withoutVisibleQuote = route({
    text: '第二个也弄一份，可以吗？',
    travelEnabled: true,
  });
  assert.equal(withoutVisibleQuote.toolNames.includes('draft_order_from_visible_quote'), false, 'no visible quote means no quote prefill capability');
  const translation = route({
    text: '把第二个翻译成英文，只要翻译。',
    travelEnabled: true,
    hasVisibleTravelQuote: true,
  });
  assert.ok(translation.toolNames.includes('draft_order_from_visible_quote'), 'translation may see the capability but the model must choose zero writes');
  const refusal = route({
    text: '只翻译第二个，不要生成草稿。',
    travelEnabled: true,
    hasVisibleTravelQuote: true,
  });
  assert.equal(refusal.writeBlocked, true);
  assert.equal(refusal.toolNames.includes('draft_order_from_visible_quote'), false, 'explicit no-draft refusal removes the prefill tool');
  const travelDisabled = route({
    text: '第二个也弄一份，可以吗？',
    travelEnabled: false,
    hasVisibleTravelQuote: true,
  });
  assert.equal(travelDisabled.toolNames.includes('draft_order_from_visible_quote'), false, 'travel-disabled sessions never expose the quote prefill tool');
}

assert.match(functionSource, /from '\.\/chat-routing\.ts'/, 'the AI function must use the routing module');
assert.match(functionSource, /routeChatRequest\(\{/, 'the chat request must compute a route');
assert.match(functionSource, /chatPrompt\(today, route, customerTravelView, customerPointsView\)/, 'the chat prompt must receive the route, pricing view and VIP points access');
assert.match(functionSource, /const selectedTools = availableChatTools\s*\.filter\(\(tool\) => routeToolNames\.has\(String\(tool\.function\?\.name \|\| ''\)\)\)\s*\.map\(\(tool\) => customerTravelView \? customerTravelToolDefinition\(tool, \{ allowPoints: customerPointsView \}\) : tool\)/, 'the chat loop must expose only currently available and routed tools, with customer-safe schemas');
assert.match(functionSource, /selectedTools\.length \? \{ tools: selectedTools, tool_choice: 'auto' \}/, 'the model call must use the routed tool subset');
assert.match(functionSource, /const effectiveMaterials = route\.includeMaterials \? materials : \[\]/, 'materials must be omitted from unrelated turns');
assert.match(functionSource, /materials: effectiveMaterials/, 'the model must receive only the effective routed material context');
assert.match(functionSource, /active_order_draft: route\.includeActiveDraft && activeOrderDraft/, 'active draft context must be scoped by the route');
assert.match(functionSource, /route\.draftIntakeAmbiguous/, 'the chat loop must warn the model when a pasted sheet is ambiguous against the active draft');
assert.match(functionSource, /if \(has\('summarize_business'\)\)/, 'query rules must be prompt-compressed');
assert.match(functionSource, /if \(has\('search_knowledge'\)\)/, 'knowledge rules must be prompt-compressed');
assert.match(functionSource, /if \(route\.includeMaterials\)/, 'material rules must be prompt-compressed');
assert.match(functionSource, /if \(route\.includeActiveDraft\)/, 'draft rules must be prompt-compressed');
assert.match(functionSource, /if \(!routeToolNames\.has\(toolName\)\)/, 'the server must reject tools outside the routed subset');
assert.match(functionSource, /executeChatTool\(toolName, normalizedArgs, userClient, today, route\.includeMaterials/, 'material blanking must follow the effective routed material context');
assert.match(functionSource, /toolFailureCounts/, 'tool failures must be tracked');
assert.match(functionSource, /priorFailures >= 2/, 'the same failing tool call must stop after one retry');
assert.match(functionSource, /const MAX_TOOL_ROUNDS = 5/, 'five tool rounds plus one reserved no-tool finalization keep the total call budget bounded');
assert.match(functionSource, /const finalizeChatResponse = async/, 'normal and partial responses must share one finalization path');
assert.match(functionSource, /renderTravelFactResponse\(factBook/, 'travel finalization must use the structured fact response');
assert.match(functionSource, /hasVisibleTravelQuote: travelContextHasVisibleQuote\(routeRecentTravelContext\)/, 'the route must derive draft capability from the current visible quote');
assert.match(functionSource, /chat_route: \{ intents: route\.intents, tools: route\.toolNames \}/, 'the response must expose the selected route for evaluation');
assert.match(functionSource, /materialNames: effectiveMaterials\.map/, 'saved draft material-source metadata must follow the routed material context');
assert.match(appSource, /chat_route:data\.chat_route\|\|null/, 'assistant message metadata must persist the selected route for evaluation');

console.log('Chat routing regression tests passed');
