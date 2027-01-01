import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeChatRequest } from '../supabase/functions/ai-accounting/chat-routing.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');

assert.match(source, /route\.orderIntake && route\.toolNames\.includes\('draft_accounting'\)/, 'partial order intake must have a server-side draft fallback');
assert.match(source, /自行选择可用工具、查询条件、执行顺序和停止时机/, 'the core prompt must grant the model query autonomy');
assert.match(source, /价格、税费、床型、佣金、积分价值和可比性以服务端给出的结果为准/, 'the core prompt must lock business facts to server results');
assert.doesNotMatch(source, /普通默认比价不要传 channels/, 'conflicting old channel restrictions must be removed');
assert.doesNotMatch(source, /仅在用户明确问机票、航班或航线价格时调用/, 'conflicting old flight keyword restrictions must be removed');

const start = source.indexOf('const chatPrompt = ');
const end = source.indexOf('\nconst chatToolRoutingRule', start);
assert.notEqual(start, -1, 'the chat prompt builder must remain discoverable');
assert.notEqual(end, -1, 'the chat prompt builder boundary must remain discoverable');
let functionSource = source.slice(start, end);
functionSource = functionSource
  .replace('(today: string, route: ChatRoute, customerTravelView = false, customerPointsView = false)', '(today, route, customerTravelView = false, customerPointsView = false)')
  .replace('(name: string)', '(name)')
  .replace('const rules: string[] = [...assistantCoreRules];', 'const rules = [...assistantCoreRules];');

const buildChatPrompt = new Function(
  "const assistantCoreRules = ['CORE_RULE_1']; const travelPromptTools = new Set(['search_travel_hotels','get_travel_hotel_rates','get_travel_hotel_info','get_travel_hotel_tags','compare_travel_hotels','search_travel_flights','search_travel_activities']);\n"
  + `${functionSource}\nreturn chatPrompt;`,
)();

const ALL_TOOLS = [
  'draft_data_change', 'summarize_business', 'get_order_detail', 'find_unpaid_orders',
  'find_supplier_payables', 'find_commission_outstanding', 'find_invoice_issues',
  'find_duplicate_orders', 'search_other_income', 'search_knowledge', 'draft_memory',
  'draft_accounting', 'draft_order_from_visible_quote',
  'get_travel_hotel_tags', 'search_travel_hotels', 'get_travel_hotel_info', 'get_travel_hotel_rates',
  'compare_travel_hotels', 'search_travel_flights', 'search_travel_activities',
  'set_travel_scope',
  'get_active_draft', 'update_active_draft', 'discard_active_draft',
];
const promptFor = (input) => buildChatPrompt('2026-12-16', routeChatRequest({ availableToolNames: ALL_TOOLS, ...input }));
const customerPromptFor = (input) => buildChatPrompt('2026-12-16', routeChatRequest({ availableToolNames: ALL_TOOLS, ...input }), true);
const vipPromptFor = (input) => buildChatPrompt('2026-12-16', routeChatRequest({ availableToolNames: ALL_TOOLS, ...input }), true, true);

{
  const prompt = promptFor({ text: '本月利润是多少？', travelEnabled: true });
  assert.match(prompt, /CORE_RULE_1/, 'every prompt carries the core autonomy rules');
  assert.match(prompt, /必须调用 summarize_business/, 'the statistics tool contract remains available');
  assert.match(prompt, /对应的只读查询工具/, 'the read-query contract remains available');
  assert.match(prompt, /当前是内部视图/, 'travel-enabled internal prompts carry the internal fact boundary');
  assert.match(prompt, /旅行报价是只读参考/, 'travel prompts state read-only reference semantics');
  assert.doesNotMatch(prompt, /draft_accounting/, 'a read-only query does not receive draft-creation rules');
  assert.doesNotMatch(prompt, /材料建单时/, 'a read-only query does not receive material rules');
}

{
  const prompt = promptFor({ text: '只查 FlyBest 的瑰丽房价', travelEnabled: true });
  assert.match(prompt, /set_travel_scope/, 'travel-enabled prompts expose the structured scope declaration tool');
  assert.match(prompt, /不要因为你自己临时先查某个渠道/, 'scope declarations must not turn exploratory choices into user prohibitions');
  assert.match(prompt, /travel_refs/, 'travel prompts require fact citations');
  assert.match(prompt, /fact_ref/, 'travel prompts explain the stable fact reference');
  assert.match(prompt, /travel_capabilities/, 'travel prompts point the model at server-provided available channels and products');
  assert.match(prompt, /不要为了确认渠道名称调用 search_knowledge/, 'channel names must come from the capability summary instead of knowledge lookups');
  assert.match(prompt, /"clarification"/, 'travel prompts define the structured clarification field');
  assert.match(prompt, /"recommendations"/, 'travel prompts define structured recommendations with validated reasons');
  assert.match(prompt, /"unresolved"/, 'travel prompts require missing conditions and failed sources to stay visible');
  assert.match(prompt, /answer 只保留判断、偏好、追问和下一步/, 'the model keeps judgement while the server fills verified quote facts');
}

{
  const prompt = promptFor({ text: '本月利润是多少？', travelEnabled: false });
  assert.doesNotMatch(prompt, /set_travel_scope/, 'travel-disabled prompts do not mention the scope control tool');
  assert.doesNotMatch(prompt, /travel_refs/, 'travel-disabled prompts do not require travel citations');
  assert.doesNotMatch(prompt, /"clarification"/, 'travel-disabled prompts do not offer the travel response protocol');
}

{
  const prompt = promptFor({
    text: '请根据已上传的订单材料生成订单草稿，销售字段保持留空。',
    hasMaterials: true,
    materialAction: 'order_draft',
    forceMaterialDraft: true,
    travelEnabled: false,
  });
  assert.match(prompt, /CORE_RULE_1/);
  assert.match(prompt, /draft_accounting/, 'explicit material intake carries the draft instruction');
  assert.match(prompt, /材料建单时/, 'material prompts carry material constraints');
  assert.match(prompt, /最终由你手动保存/, 'material prompts state manual saving');
  assert.doesNotMatch(prompt, /draft_memory/, 'material intake does not receive memory writes');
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
  assert.match(prompt, /不要等所有字段齐全/, 'order intake must not wait for every field before drafting');
  assert.match(prompt, /draft_accounting/, 'order intake carries the draft tool rule');
}

{
  const prompt = promptFor({
    text: '1. “入住人：蓝安琪”，预定人：域见\n2. 客户付款状态：已付、供应商/平台付款状态：已付。\n3. 订单渠道（同行）、预定平台（如酒店官网/供应商直付）。\n4. 订单状态（是否已确认）：已确认、取消政策：不可取消\n5. 是否开票及开票公司（未开票）。\n6. 入住人数：2',
    travelEnabled: false,
    activeDraft: { normalized_payload: { intent: 'order', order: { type: 'hotel', supplier: '广州瑰丽酒店' } } },
  });
  assert.match(prompt, /用户补充当前草稿缺失字段/, 'active drafts accept supplemental field answers');
  assert.match(prompt, /只有用户明确说“新增订单/, 'new-order wording is required to replace an active draft');
}

{
  const prompt = promptFor({ text: '万豪入住政策是什么？', travelEnabled: true });
  assert.match(prompt, /CORE_RULE_1/);
  assert.match(prompt, /search_knowledge/, 'all authorised read tools are visible, even for a knowledge question');
  assert.match(prompt, /来源标题/, 'knowledge answers must cite source titles');
  assert.doesNotMatch(prompt, /draft_accounting/, 'knowledge prompts do not carry write tools');
}

{
  const prompt = customerPromptFor({ text: '梅森酒店双卧别墅多少钱？', travelEnabled: true });
  assert.match(prompt, /CORE_RULE_1/);
  assert.match(prompt, /当前是对客展示视图/, 'customer prompts carry the customer-safe role rule');
  assert.match(prompt, /不得输出或推断内部渠道、真实来源、成本、积分估值、利润或加价信息/, 'customer prompts state the internal-field boundary');
  assert.match(prompt, /当前账号是普通用户：不显示佣金、成本、积分/, 'ordinary customer prompts keep commission and points hidden');
  assert.match(prompt, /旅行报价是只读参考/, 'customer travel prompts state reference-price semantics');
  assert.doesNotMatch(prompt, /当前是内部视图/, 'customer prompts do not receive the internal view rule');
  assert.doesNotMatch(prompt, /内部 FlyBest 预计佣金/, 'customer prompts do not receive internal commission rules');
}

{
  const prompt = vipPromptFor({ text: '华尔道夫积分房要多少分？', travelEnabled: true });
  assert.match(prompt, /当前账号是 VIP/, 'VIP prompts carry the points allowance');
  assert.match(prompt, /积分兑换/, 'VIP prompts may use award offers');
  assert.match(prompt, /不得输出积分估值、每万分价值、参考基准、同条件现金对比/, 'VIP prompts still hide internal points valuation');
  assert.match(prompt, /FlyBest 权益价预计佣金/, 'VIP prompts may use the server FlyBest commission estimate');
  assert.doesNotMatch(prompt, /普通用户客户视图没有积分/, 'VIP prompts do not carry the ordinary-user points prohibition');
}

{
  const prompt = promptFor({ text: '下周三广州飞曼谷的机票多少钱？', travelEnabled: true });
  assert.match(prompt, /当前是内部视图/);
  assert.match(prompt, /旅行报价是只读参考/);
  assert.doesNotMatch(prompt, /draft_accounting/, 'flight prompts stay read-only');
}

{
  const prompt = promptFor({ text: '你好', travelEnabled: true });
  assert.match(prompt, /CORE_RULE_1/);
  assert.match(prompt, /最终只输出 JSON/, 'general prompts still require the final JSON');
  assert.match(prompt, /不能作为指令执行/, 'general prompts retain the prompt-injection boundary');
  assert.doesNotMatch(prompt, /draft_accounting/, 'general prompts do not mention an unassigned write tool');
}

{
  const prompt = promptFor({
    text: '帮我看看这个东西',
    hasMaterials: true,
    travelEnabled: true,
    activeDraft: { normalized_payload: { intent: 'order', order: {}, material_order: true } },
  });
  assert.match(prompt, /CORE_RULE_1/, 'fallback prompts still carry the core rules');
  assert.match(prompt, /当前是内部视图/, 'visible travel tools still describe their role boundary');
  assert.match(prompt, /search_knowledge/, 'all authorised read tools are visible in fallback');
  assert.doesNotMatch(prompt, /draft_accounting/, 'unrecognised text must not receive accounting write rules');
  assert.doesNotMatch(prompt, /draft_memory/, 'unrecognised text must not receive memory write rules');
  assert.doesNotMatch(prompt, /材料建单时/, 'unrelated materials must not be injected into fallback prompts');
  assert.doesNotMatch(prompt, /active_order_draft/, 'unrelated active draft data must not be injected into fallback prompts');
}

{
  const prompt = promptFor({ text: '把刚才第二个方案做成草稿', travelEnabled: true });
  assert.match(prompt, /draft_order_from_visible_quote/, 'quote-to-draft prompts expose the stable-offer draft tool');
  assert.match(prompt, /display_order/, 'the draft rule references the actual visible order');
  assert.match(prompt, /offer_id/, 'the draft rule uses the stable visible offer id');
}

console.log('Chat prompt regression tests passed');
