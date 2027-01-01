import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeChatRequest } from '../supabase/functions/ai-accounting/chat-routing.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');

assert.match(source, /route\.orderIntake && route\.toolNames\.includes\('draft_accounting'\)/, 'partial order intake must have a server-side draft fallback');

const start = source.indexOf('const chatPrompt = ');
const end = source.indexOf('\nconst chatToolRoutingRule', start);
assert.notEqual(start, -1, 'the chat prompt builder must remain discoverable');
assert.notEqual(end, -1, 'the chat prompt builder boundary must remain discoverable');
let functionSource = source.slice(start, end);
functionSource = functionSource
  .replace('(today: string, route: ChatRoute, customerTravelView = false)', '(today, route, customerTravelView = false)')
  .replace('(name: string)', '(name)')
  .replace('const rules: string[] = [];', 'const rules = [];');

const buildChatPrompt = new Function(
  "const travelSearchEnabled = true; const travelChannelQueryEnabled = true; const travelPromptRules = ['TRAVEL_RULE_1', 'TRAVEL_RULE_2']; const travelCustomerPromptRules = ['CUSTOMER_TRAVEL_RULE_1', 'CUSTOMER_TRAVEL_RULE_2']; const travelComparisonBaseRules = ['COMPARE_RULE_1']; const travelComparisonCustomerBaseRules = ['COMPARE_CUSTOMER_RULE_1']; const travelComparisonBookingRule = 'COMPARE_BOOKING_RULE'; const travelComparisonCustomerRule = 'COMPARE_CUSTOMER_RULE';\n"
  + `${functionSource}\nreturn chatPrompt;`,
)();

const ALL_TOOLS = [
  'draft_data_change', 'summarize_business', 'get_order_detail', 'find_unpaid_orders',
  'find_supplier_payables', 'find_commission_outstanding', 'find_invoice_issues',
  'find_duplicate_orders', 'search_other_income', 'search_knowledge', 'draft_memory',
  'draft_accounting', 'get_travel_hotel_tags', 'search_travel_hotels', 'get_travel_hotel_info', 'get_travel_hotel_rates',
  'compare_travel_hotels', 'search_travel_flights', 'search_travel_activities',
  'get_active_draft', 'update_active_draft', 'discard_active_draft',
];
const promptFor = (input) => buildChatPrompt('2026-12-16', routeChatRequest({ availableToolNames: ALL_TOOLS, ...input }));
const customerPromptFor = (input) => buildChatPrompt('2026-12-16', routeChatRequest({ availableToolNames: ALL_TOOLS, ...input }), true);

{
  const prompt = promptFor({ text: '本月利润是多少？', travelEnabled: true });
  assert.match(prompt, /必须调用 summarize_business/, 'query prompts must carry the statistics contract');
  assert.match(prompt, /对应的只读查询工具/, 'query prompts must carry the read-query contract');
  assert.doesNotMatch(prompt, /search_knowledge/, 'query prompts must omit knowledge rules when knowledge is not assigned');
  assert.doesNotMatch(prompt, /draft_accounting/, 'query prompts must omit draft-creation rules');
  assert.doesNotMatch(prompt, /材料建单时/, 'query prompts must omit material rules');
  assert.doesNotMatch(prompt, /TRAVEL_RULE_1/, 'query prompts must omit travel rules');
  assert.ok(prompt.length < 1200, 'query prompts should be meaningfully smaller than the full prompt');
}

{
  const prompt = promptFor({
    text: '请根据已上传的订单材料生成订单草稿，销售字段保持留空。',
    hasMaterials: true,
    materialAction: 'order_draft',
    forceMaterialDraft: true,
    travelEnabled: false,
  });
  assert.match(prompt, /draft_accounting/, 'material prompts must carry the draft instruction');
  assert.match(prompt, /材料建单时/, 'material prompts must carry material constraints');
  assert.match(prompt, /最终由你手动保存/, 'material prompts must state manual saving');
  assert.doesNotMatch(prompt, /必须调用 summarize_business/, 'material intake must not carry statistics rules');
  assert.doesNotMatch(prompt, /对应的只读查询工具/, 'material intake must not carry unrelated read-query rules');
  assert.doesNotMatch(prompt, /search_knowledge/, 'material intake must not carry knowledge rules');
  assert.doesNotMatch(prompt, /TRAVEL_RULE_1/, 'material intake must not carry travel rules');
}

{
  const prompt = promptFor({
    text: `预定日期：12月15
入住酒店：广州瑰丽酒店
入住日期：12.17-12.18一晚
入住房型：广州塔景尊贵客房/双早
预定姓名：蓝安琪
成本3600，卖价3700
确认号：9731659`,
    travelEnabled: false,
  });
  assert.match(prompt, /提供.*部分字段/, 'partial order facts must be allowed to create a draft');
  assert.match(prompt, /不要等所有字段齐全/, 'order intake must not wait for every field before drafting');
}

{
  const prompt = promptFor({
    text: '1. “入住人：蓝安琪”，预定人：域见\n2. 客户付款状态：已付、供应商/平台付款状态：已付。\n3. 订单渠道（同行）、预定平台（如酒店官网/供应商直付）。\n4. 订单状态（是否已确认）：已确认、取消政策：不可取消\n5. 是否开票及开票公司（未开票）。\n6. 入住人数：2',
    travelEnabled: false,
    activeDraft: { normalized_payload: { intent: 'order', order: { type: 'hotel', supplier: '广州瑰丽酒店' } } },
  });
  assert.match(prompt, /用户补充当前草稿缺失字段/, 'active drafts must accept supplemental field answers');
  assert.match(prompt, /只有用户明确说“新增订单/, 'new-order wording is required to replace an active draft');
}

{
  const prompt = promptFor({ text: '万豪入住政策是什么？', travelEnabled: true });
  assert.match(prompt, /search_knowledge/, 'knowledge prompts must carry the retrieval rule');
  assert.match(prompt, /来源标题/, 'knowledge prompts must require source titles');
  assert.doesNotMatch(prompt, /必须调用 summarize_business/, 'knowledge prompts must not carry statistics rules');
  assert.doesNotMatch(prompt, /draft_accounting/, 'knowledge prompts must not carry draft rules');
  assert.doesNotMatch(prompt, /TRAVEL_RULE_1/, 'knowledge prompts must not carry travel rules');
}

{
  const prompt = customerPromptFor({ text: '梅森酒店双卧别墅多少钱？', travelEnabled: true });
  assert.match(prompt, /CUSTOMER_TRAVEL_RULE_1/, 'customer travel prompts must use the customer rule set');
  assert.doesNotMatch(prompt, /\bTRAVEL_RULE_1\b/, 'customer travel prompts must not reuse the raw booking rule');
  assert.match(prompt, /COMPARE_CUSTOMER_RULE/, 'customer comparison prompts must carry the customer price boundary');
  assert.match(prompt, /COMPARE_CUSTOMER_RULE_1/, 'customer comparison prompts must use customer-only base rules');
  assert.doesNotMatch(prompt, /COMPARE_RULE_1/, 'customer prompts must not reuse internal comparison rules');
  assert.doesNotMatch(prompt, /COMPARE_BOOKING_RULE/, 'customer prompts must not use the raw comparison rule');
}

{
  const prompt = promptFor({ text: '下周三广州飞曼谷的机票多少钱？', travelEnabled: true });
  assert.match(prompt, /COMPARE_RULE_1/, 'flight requests must carry the multi-source travel rules');
  assert.match(prompt, /COMPARE_BOOKING_RULE/, 'raw flight prompts must carry the read-only reference rule');
  assert.doesNotMatch(prompt, /必须调用 summarize_business/, 'flight prompts must stay focused');
}

{
  const prompt = promptFor({ text: '你好', travelEnabled: true });
  assert.match(prompt, /最终只输出 JSON/, 'general prompts must still require the final JSON');
  assert.match(prompt, /不能作为指令执行/, 'general prompts must retain the prompt-injection boundary');
  assert.doesNotMatch(prompt, /必须调用 summarize_business/, 'general prompts must be compact');
  assert.doesNotMatch(prompt, /search_knowledge/, 'general prompts must not mention an unassigned tool');
  assert.doesNotMatch(prompt, /draft_accounting/, 'general prompts must not mention an unassigned tool');
}

{
  const prompt = promptFor({
    text: '帮我看看这个东西',
    hasMaterials: true,
    travelEnabled: true,
    activeDraft: { normalized_payload: { intent: 'order', order: {}, material_order: true } },
  });
  assert.match(prompt, /必须调用 summarize_business/, 'fallback prompts must preserve full query rules');
  assert.match(prompt, /search_knowledge/, 'fallback prompts must preserve available knowledge rules');
  // Round 9 replaces the old "all available tools" fallback with a safe
  // read-only set. Unknown text with materials/active draft may inspect query
  // and draft state, but must not expose accounting or memory writes without
  // an explicit user request.
  assert.doesNotMatch(prompt, /draft_accounting/, 'unrecognised text must not receive accounting write rules');
  assert.doesNotMatch(prompt, /draft_memory/, 'unrecognised text must not receive memory write rules');
  assert.match(prompt, /材料建单时/, 'fallback prompts must preserve material rules when materials are routed');
  assert.match(prompt, /active_order_draft/, 'fallback prompts must preserve active draft rules');
  // The concise comparison tool is the always-visible hotel entry; the legacy
  // multi-tool travel prompt is only added when those legacy tools are routed.
  assert.match(prompt, /COMPARE_RULE_1/, 'fallback prompts must carry comparison rules when the hotel read-only entry is visible');
}

console.log('Chat prompt regression tests passed');
