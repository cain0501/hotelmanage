/**
 * Deterministic first-pass routing for the AI workbench chat loop.
 *
 * The router never grants access by itself: tool execution still runs through
 * the existing handlers, RLS and confirmation boundaries. Its purpose is to
 * select a small, relevant tool/prompt scope and to avoid sending stale
 * materials or draft state into unrelated requests.
 */
import { normalizeOrderText as normalizeText, splitOrderFieldSheet, structuredLabelKey } from './order-directive.ts';
import { resolveReadOnlyIntent } from './read-only-intent.ts';

export type ChatIntent =
  | 'accounting'
  | 'draft_edit'
  | 'data_change'
  | 'business_query'
  | 'knowledge'
  | 'memory'
  | 'travel'
  | 'general';

export type ChatRouteInput = {
  text: string;
  availableToolNames?: string[];
  hasMaterials?: boolean;
  materialAction?: string;
  forceMaterialDraft?: boolean;
  travelEnabled?: boolean;
  activeDraft?: {
    normalized_payload?: Record<string, unknown> | null;
    source_material_names?: unknown;
  } | null;
};

export type ChatRoute = {
  intents: ChatIntent[];
  toolNames: string[];
  includeMaterials: boolean;
  includeActiveDraft: boolean;
  fallbackAll: boolean;
  activeMaterialDraft: boolean;
  orderIntake: boolean;
  draftIntakeAmbiguous: boolean;
  /** Explicit refusal/precondition: no draft or order mutation in any layer. */
  writeBlocked: boolean;
  /** Explicit "do not query" request: use existing context only, no travel tool call. */
  travelQueryBlocked: boolean;
};

export const QUERY_TOOL_NAMES = [
  'summarize_business',
  'get_order_detail',
  'find_unpaid_orders',
  'find_supplier_payables',
  'find_commission_outstanding',
  'find_invoice_issues',
  'find_duplicate_orders',
  'search_other_income',
];

export const ACCOUNTING_TOOL_NAMES = [
  'draft_accounting',
  'get_order_detail',
  'get_active_draft',
  'update_active_draft',
  'discard_active_draft',
];

export const DRAFT_EDIT_TOOL_NAMES = ['get_active_draft', 'update_active_draft', 'discard_active_draft'];
export const DATA_CHANGE_TOOL_NAMES = ['draft_data_change', 'get_order_detail'];
export const DRAFT_WRITE_TOOL_NAMES = ['draft_accounting', 'draft_data_change', 'update_active_draft', 'discard_active_draft'];
export const KNOWLEDGE_TOOL_NAMES = ['search_knowledge'];
export const MEMORY_TOOL_NAMES = ['draft_memory'];
const HOTEL_TRAVEL_TOOL_NAMES = ['get_travel_hotel_tags', 'search_travel_hotels', 'get_travel_hotel_info', 'get_travel_hotel_rates', 'compare_travel_hotels'];
const FLIGHT_TRAVEL_TOOL_NAMES = ['search_travel_flights'];
const ACTIVITY_TRAVEL_TOOL_NAMES = ['search_travel_activities'];
export const TRAVEL_TOOL_NAMES = [...HOTEL_TRAVEL_TOOL_NAMES, ...FLIGHT_TRAVEL_TOOL_NAMES, ...ACTIVITY_TRAVEL_TOOL_NAMES];
// Unknown messages keep a small, read-only toolbox. Never widen this to the
// full catalogue: draft/accounting/data-change tools require an explicit task.
const SAFE_FALLBACK_TOOL_NAMES = [...QUERY_TOOL_NAMES, ...KNOWLEDGE_TOOL_NAMES, 'get_active_draft'];

const ALL_KNOWN_TOOL_NAMES = Array.from(new Set([
  ...QUERY_TOOL_NAMES,
  ...ACCOUNTING_TOOL_NAMES,
  ...DRAFT_EDIT_TOOL_NAMES,
  ...DATA_CHANGE_TOOL_NAMES,
  ...KNOWLEDGE_TOOL_NAMES,
  ...MEMORY_TOOL_NAMES,
  ...TRAVEL_TOOL_NAMES,
]));

const MATERIAL_RELATED = /(材料|附件|pdf|文件|上传|识别|订单草稿|根据.{0,12}材料|材料.{0,10}建单|生成.{0,10}草稿)/i;
const ACCOUNTING_STRONG = /(记账|登记|入账|记一笔|记一下.{0,8}(?:订单|收入|支出|款|佣金|返佣|付款|收款)|录入|新增.{0,8}订单|创建.{0,8}订单|订单草稿|预订草稿|整理.{0,12}(?:订单|预订)草稿|生成.{0,10}草稿|根据.{0,12}材料|识别.{0,8}(?:订单|材料)|填入订单|关联订单)/i;
const ACCOUNTING_FACT = /(收到.{0,10}(?:客户|客人)?(?:款|钱|定金|尾款|人民币|美金|usd)|收款|返佣到账|收到返佣|已收款|付给.{0,10}(?:供应商|酒店|平台)|付款给.{0,10}|支付给.{0,10}|已付.{0,10}|佣金到账|收到佣金|预付.{0,8})/i;
const DRAFT_CONTEXT = /(草稿|待确认订单)/i;
const DRAFT_WORDS = /(草稿|待确认订单|这个订单|这笔订单|上面的订单|刚才的订单|这份订单)/i;
const FIELD_WORDS = /(入住日期|离店日期|入住人|客人|确认号|确认码|酒店|城市|房型|房间数|晚数|价格|售价|成本|付款|渠道|取消政策|免费取消|付款截止|出发日期|票号|航班|供应商|同行|预订人)/i;
const ORDER_FIELD_LABELS = /(?:下单日期|预定日期|预订日期|入住日期|离店日期|退房日期|入住酒店|酒店名称|入住房型|房型|房间类型|预定姓名|预订姓名|入住姓名|入住人|乘机人|预订人|预定人|客户付款状态|客户收款状态|供应商\s*\/?\s*平台付款状态|供应商付款状态|平台付款状态|订单渠道|渠道|预定平台|预订平台|付款平台|订单状态|取消政策|是否开票|开票状态|开票公司|入住人数|房间数|晚数|成本|售价|卖价|销售价|gmv|确认号|酒店确认号)/gi;
const ORDER_FIELD_ASSIGNMENT = /(?:下单日期|预定日期|预订日期|入住日期|离店日期|退房日期|入住酒店|酒店名称|入住房型|房型|房间类型|预定姓名|预订姓名|入住姓名|入住人|乘机人|预订人|预定人|客户付款状态|客户收款状态|供应商\s*\/?\s*平台付款状态|供应商付款状态|平台付款状态|订单渠道|渠道|预定平台|预订平台|付款平台|订单状态|取消政策|是否开票|开票状态|入住人数|房间数|晚数|成本|售价|卖价|销售价|gmv|确认号|酒店确认号)[^：:\n]{0,20}[:：]/i;
const EDIT_WORDS = /(改|换|更新|调整|修改|删除|删|放弃|不要|取消|填入|保存|确认(?!号|码)|变成)/i;
const BATCH_ACTION = /(统一|批量|替换|批改)/i;
const ORDER_SPECIFIC = /(已有订单|原有订单|台账|所有订单|全部订单)/i;
const DATA_CHANGE_FIELD = /(订单|渠道|供应商|酒店|航司|城市|航线|预订人|客户|付款平台|确认号|票号|状态|日期|金额|房间数|晚数|备注|取消政策|付款截止)/i;
const STRONG_QUERY = /(未付款|未收款|待收款|待付款|待返佣|待开票|重复订单|查重|查重复|订单详情|订单列表|订单数|订单量|已收款订单|已付款订单|已开票订单|未开票订单|已确认订单|待确认订单|已取消订单|GMV|gmv|利润|毛利|营收|营业额|房晚|佣金|其它收入|其他收入|支出|应收|应付|欠款|排名|报表|流水|业绩)/i;
const QUERY_EXPRESSION = /(查|查询|核对|检查|看一下|看看|列出|显示|告诉我|多少|几笔|给我|是什么|怎么|如何|为什么|有没有|有哪些|哪家|排名|统计|汇总|算一下|算出|计算|列表|明细|报表)/i;
const TIME_TERMS = /(本月|上月|这个月|上个月|今天|昨天|本周|上周|今年|去年|\d{4}年|\d{1,2}月|本季度|上季度|本年度|上年度)/i;
const QUERY_ACTION = /(查|查询|看一下|看看|统计|汇总|算一下|算出|列表|明细|报表|多少|多少钱|几笔|数量|排名|情况|怎么样)/i;
const BUSINESS_NOUN = /(订单|客户|供应商|预订人|房间|房态?|付款|收款|发票|佣金|返佣|收入|支出|成本|价格|利润|租金)/i;
const QUESTION_WORD = /(是什么|是多少|多少|几号|哪天|什么时候|怎么样|有没有|哪些|有什么|状态|谁|吗)/i;
const FINANCE_WORD = /(订单|客户|供应商|预订人|房晚|GMV|gmv|利润|毛利|营收|营业额|收入|支出|成本|佣金|返佣|发票|收款|付款|支付|收到|余额|流水|业绩|售价)/i;
const ORDER_CODE = /(S\d{4,}|[A-Za-z]{1,4}-?\d{3,}|订单号|确认号|确认码|票号)/i;
const EXPLICIT_KNOWLEDGE = /(政策|规则|流程|注意事项|要求|权益|区别|定义|标准|攻略|技巧|话术|签证|入境|行李|会员|入住.{0,6}(?:要求|规定)|取消.{0,6}(?:政策|规则)|发票.{0,4}(?:规则|要求))/i;
const GENERAL_QUESTION = /(怎么(?!样)|如何|是什么|为什么|能不能|是否|可以吗|哪些|有什么)/i;
const MEMORY_REQUEST = /(记住|以后默认|以后都|以后按|今后默认|今后都|这是我们的规则|长期记住|默认按)/i;
const TRAVEL_REQUEST = /(房价|房态|空房|有没有房|有房吗|还有房|可订|房型|含早|双早|住.{0,3}晚|一晚|退房|酒店.{0,6}(?:预订|价格|多少钱|推荐|比价|房型|早餐|含早)|推荐.{0,6}酒店|找.{0,4}酒店|订.{0,6}酒店|住哪|哪些酒店|哪家酒店|酒店报价|今晚.{0,8}酒店|明天.{0,8}酒店|附近.{0,6}酒店|酒店.{0,4}附近|酒店.{0,12}(?:停车场|停车|入住时间|退房时间|设施|电话|地址|位置|图片|标签|接送|接机|送机|班车|服务)|换一批|下一页|再看.{0,4}(?:两家|几家|酒店)|再来.{0,4}(?:两家|几家|酒店)|积分房|积分兑换|房券|酒店积分)/i;
// Hotel shuttle questions often contain "往返". That word alone is not a
// flight request; only an explicit air-travel term (or 往返机票/往返航班)
// opens the flight tool.
const FLIGHT_REQUEST = /(机票|航班|飞机票|飞往|飞到|直飞机票|转机票|单程机票|往返(?:机票|航班)|航空公司|航司|经济舱|商务舱|头等舱)/i;
const ACTIVITY_REQUEST = /(玩乐|景点门票|门票|一日游|半日游|旅游活动|当地体验|演出票|导览|游船|夜游|主题乐园|包车游|旅行体验)/i;
const GENERAL_CHAT = /(你好|您好|嗨|hello|hi|谢谢|感谢|写一|写个|写一段|润色|翻译|改写|邮件|文案|笑话|聊天|你是谁|介绍一下你|天气|气温|下雨|台风|新闻)/i;
const NON_KNOWLEDGE_GENERAL = /(写一|写个|写一段|润色|翻译|改写|邮件|文案|笑话|聊天|天气|气温|下雨|台风|新闻)/i;
// Keep "don't save" separate from "don't query". A read-only pricing request
// still needs tools; an explicit "summarize what we already have / stop
// querying" turn must not reach any supplier tool.
const NO_TRAVEL_QUERY = /(?:(?:不要|别|不用|先别|先不|暂不|停止|无需|不必|不需要)(?:再|继续|帮我|去)?(?:查|查询|搜索|搜|比价|看价|查价)|(?:只|仅)(?:总结|复述|整理|沿用|根据)(?:一下)?(?:刚才|前面|已有|上面|现有)|不要查了|别查了|不查了)/i;
function pickAvailable(names: string[], available: Set<string>): string[] {
  return names.filter((name) => available.has(name));
}

export function routeChatRequest(input: ChatRouteInput): ChatRoute {
  const text = String(input.text || '');
  const normalized = normalizeText(text);
  const declaredNames = input.availableToolNames && input.availableToolNames.length
    ? input.availableToolNames
    : ALL_KNOWN_TOOL_NAMES;
  const availableNames = input.travelEnabled === true
    ? declaredNames
    : declaredNames.filter((name) => !TRAVEL_TOOL_NAMES.includes(name));
  const available = new Set(availableNames);
  const hasMaterials = input.hasMaterials === true;
  const activeDraft = input.activeDraft || null;
  const activePayload = activeDraft?.normalized_payload && typeof activeDraft.normalized_payload === 'object'
    ? activeDraft.normalized_payload
    : {};
  const activeMaterialDraft = activePayload.material_order === true
    || (Array.isArray(activeDraft?.source_material_names) && activeDraft.source_material_names.length > 0);
  const selected = new Set<string>();
  const intents = new Set<ChatIntent>();

  const materialRelated = MATERIAL_RELATED.test(normalized);
  const forceMaterial = input.forceMaterialDraft === true || Boolean(input.materialAction);
  const structured = splitOrderFieldSheet(String(input.text || '').normalize('NFKC').toLowerCase());
  const fieldSheet = structured.fields.length >= 3;
  // Ordinary chat and material recognition both consume the shared read-only
  // decision. Its directive is computed after stripping pasted field rows.
  const readOnly = resolveReadOnlyIntent(text);
  const directiveText = readOnly.directive;
  const travelQueryBlocked = input.travelEnabled === true && NO_TRAVEL_QUERY.test(directiveText);
  const hasSheetLabel = (...labels: string[]) => labels.some(label => structured.keys.has(structuredLabelKey(label)));
  const looksLikeFullOrderSheet = fieldSheet
    && hasSheetLabel('入住酒店', '酒店名称', '酒店', '供应商')
    && hasSheetLabel('入住日期', '离店日期', '退房日期', '出发日期', '下单日期', '预定日期', '预订日期')
    && structured.fields.length >= 6;
  const add = (intent: ChatIntent, names: string[]) => {
    intents.add(intent);
    for (const name of pickAvailable(names, available)) selected.add(name);
  };

  const accountingStrong = forceMaterial || ACCOUNTING_STRONG.test(directiveText);
  const accountingFact = ACCOUNTING_FACT.test(directiveText);
  const questionLike = QUERY_ACTION.test(directiveText) || QUESTION_WORD.test(directiveText);
  const financialStrong = STRONG_QUERY.test(directiveText);
  const duplicateInquiry = readOnly.duplicateInquiry;
  const strongQuery = financialStrong || duplicateInquiry;
  const explicitKnowledge = EXPLICIT_KNOWLEDGE.test(directiveText);
  const memoryRequest = MEMORY_REQUEST.test(directiveText);
  const noWriteQuery = readOnly.explicitRefusal;
  const explicitNewOrder = readOnly.explicitNewOrder;
  const explicitNewAllowed = readOnly.explicitNewAllowed;
  const writeBlocked = readOnly.writeBlocked;
  const queryExpression = QUERY_EXPRESSION.test(directiveText);
  const orderReference = ORDER_CODE.test(directiveText);
  const queryContext = questionLike || strongQuery || /(订单|列表|明细|统计|汇总|报表)/.test(directiveText) || explicitKnowledge;
  const financeContext = FINANCE_WORD.test(directiveText);
  const directQueryRequest = queryExpression || strongQuery || orderReference;
  const dataChangeText = directiveText.replace(/取消政策|取消规则|取消条款/g, '');
  const explicitBatch = BATCH_ACTION.test(directiveText) && DATA_CHANGE_FIELD.test(directiveText) && !DRAFT_CONTEXT.test(normalized);
  const queryRequest = queryExpression || duplicateInquiry || orderReference || (financialStrong && !explicitNewAllowed);
  const orderFieldCount = Math.max(structured.keys.size, new Set((normalized.match(ORDER_FIELD_LABELS) || [])).size);
  const draftIntakeAmbiguous = !writeBlocked && Boolean(activeDraft) && looksLikeFullOrderSheet && !explicitNewOrder && !queryRequest;
  const orderIntake = !writeBlocked && orderFieldCount >= 3 && !draftIntakeAmbiguous && (explicitNewAllowed || !queryRequest);
  const activeDraftAssignment = !writeBlocked && Boolean(activeDraft) && !queryRequest && ORDER_FIELD_ASSIGNMENT.test(normalized);
  const activeDraftSupplement = !writeBlocked && Boolean(activeDraft) && activeDraftAssignment && !queryRequest && !explicitBatch && !explicitNewAllowed && !draftIntakeAmbiguous;
  // Explicit intake wins over financial nouns in the same request (for example
  // "新增订单，GMV 见下方"). A genuine query expression keeps business_query
  // alongside intake (for example "新增订单，帮我算一下利润"). Duplicate-only
  // questions and "check first, do not enter" prohibit all write tools.
  const forcedAccounting = forceMaterial && !writeBlocked;
  const accountingRequest = !writeBlocked && (forcedAccounting || explicitNewAllowed || (
    !duplicateInquiry && !queryExpression && (
      accountingStrong
      || (accountingFact && !queryContext)
      || (orderIntake && !activeDraftSupplement)
    )
  ));
  const dataChangeCommand = !writeBlocked && !duplicateInquiry && !queryExpression && !explicitNewAllowed && (
    explicitBatch
    || (ORDER_SPECIFIC.test(normalized) && EDIT_WORDS.test(dataChangeText))
    || (!activeDraft && EDIT_WORDS.test(dataChangeText) && DATA_CHANGE_FIELD.test(normalized))
  );
  let businessQuery = strongQuery
    || (TIME_TERMS.test(directiveText) && (financeContext || /(赚|利润|收入|支出|业绩|流水)/.test(directiveText)))
    || ((financeContext || ORDER_CODE.test(directiveText)) && questionLike)
    || (BUSINESS_NOUN.test(directiveText) && (TIME_TERMS.test(directiveText) || QUERY_ACTION.test(directiveText) || QUESTION_WORD.test(directiveText)));
  if (explicitNewAllowed && !queryExpression && !duplicateInquiry) businessQuery = false;
  if (noWriteQuery && duplicateInquiry) businessQuery = true;
  if (!noWriteQuery && !explicitNewAllowed && !duplicateInquiry && (accountingStrong || accountingFact) && !queryContext) businessQuery = false;
  if (memoryRequest && !directQueryRequest) businessQuery = false;
  if (dataChangeCommand && !directQueryRequest) businessQuery = false;
  if (activeDraftSupplement) businessQuery = false;
  if (orderIntake && !(explicitNewAllowed && (queryExpression || duplicateInquiry))) businessQuery = false;

  if (businessQuery) add('business_query', QUERY_TOOL_NAMES);
  if (accountingRequest) {
    add('accounting', activeDraft ? ACCOUNTING_TOOL_NAMES : ACCOUNTING_TOOL_NAMES.filter((name) => !DRAFT_EDIT_TOOL_NAMES.includes(name)));
  }

  if (dataChangeCommand) {
    add('data_change', DATA_CHANGE_TOOL_NAMES);
  }
  if (draftIntakeAmbiguous) {
    // The new sheet may be a replacement for, or a supplement to, the active draft.
    // Expose only the read tool so the assistant must ask before any mutation.
    add('draft_edit', ['get_active_draft']);
  }

  const draftEdit = !writeBlocked && Boolean(activeDraft) && !explicitBatch && !explicitNewOrder && !draftIntakeAmbiguous && (
    !strongQuery && (DRAFT_WORDS.test(directiveText)
    || (EDIT_WORDS.test(directiveText) && (FIELD_WORDS.test(directiveText) || /^(?:把|将|这个|这笔|它)/.test(directiveText))))
    || activeDraftAssignment
  );
  if (draftEdit) {
    add('draft_edit', DRAFT_EDIT_TOOL_NAMES);
  }

  if (!activeDraftSupplement && !draftIntakeAmbiguous && (explicitKnowledge || (!businessQuery && !NON_KNOWLEDGE_GENERAL.test(directiveText) && GENERAL_QUESTION.test(directiveText)))) {
    add('knowledge', KNOWLEDGE_TOOL_NAMES);
  }
  if (memoryRequest) add('memory', MEMORY_TOOL_NAMES);
  if (input.travelEnabled === true) {
    if (!travelQueryBlocked) {
      // A concise hotel price entry stays visible in ordinary chat even when
      // the sentence also looks like a business query, uses a negation, or
      // matches no travel keyword. The model decides whether to call it.
      const discoveryName = available.has('compare_travel_hotels')
        ? 'compare_travel_hotels'
        : (available.has('search_travel_hotels') ? 'search_travel_hotels' : '');
      if (discoveryName) selected.add(discoveryName);
      if (TRAVEL_REQUEST.test(directiveText)) add('travel', HOTEL_TRAVEL_TOOL_NAMES);
      if (FLIGHT_REQUEST.test(directiveText)) add('travel', FLIGHT_TRAVEL_TOOL_NAMES);
      if (ACTIVITY_REQUEST.test(directiveText)) add('travel', ACTIVITY_TRAVEL_TOOL_NAMES);
    }
  }

  if (writeBlocked) {
    // Defence in depth: even if a future rule added a write intent, an explicit
    // refusal/precondition can never leave a draft-write tool selected.
    for (const name of [...DRAFT_WRITE_TOOL_NAMES, 'get_active_draft']) selected.delete(name);
    intents.delete('accounting');
    intents.delete('data_change');
    intents.delete('draft_edit');
  }
  if (travelQueryBlocked) {
    for (const name of TRAVEL_TOOL_NAMES) selected.delete(name);
    intents.delete('travel');
  }

  let fallbackAll = false;
  if (!intents.size) {
    if (writeBlocked) {
      add('business_query', QUERY_TOOL_NAMES);
    } else if (GENERAL_CHAT.test(normalized)) {
      intents.add('general');
    } else {
      fallbackAll = true;
      for (const name of SAFE_FALLBACK_TOOL_NAMES) {
        if (available.has(name)) selected.add(name);
      }
    }
  }

  const toolNames = availableNames.filter((name) => selected.has(name));
  const includeMaterials = hasMaterials && (
    forceMaterial
    || materialRelated
    || fallbackAll
    || (intents.has('draft_edit') && activeMaterialDraft)
  );
  const includeActiveDraft = Boolean(activeDraft) && (
    fallbackAll
    || intents.has('draft_edit')
    || intents.has('accounting')
  );

  return {
    intents: Array.from(intents),
    toolNames,
    includeMaterials,
    includeActiveDraft,
    fallbackAll,
    activeMaterialDraft,
    orderIntake,
    draftIntakeAmbiguous,
    writeBlocked,
    travelQueryBlocked,
  };
}
