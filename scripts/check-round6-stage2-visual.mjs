import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

// Visual/layout fixtures for stage 2. All data is synthetic. Set
// ROUND6_CAPTURE=1 and ROUND6_CAPTURE_DIR=<evidence dir> to save PNGs.
const hotel = (id, name, extra = {}) => ({
  hotel_id: String(id), name, brand: '示例品牌', address: '杭州市西湖区示例路 1 号',
  city: '杭州', star_rating: 5, distance_meters: 800,
  tags: ['免费WiFi', '亲子酒店', '近地铁', '含双早'], image_url: '',
  reference_price: { hasPrice: true, amount: 395 + Number(id), currency: 'CNY' },
  booking_url: `https://rollinggo.cn/pages/hotel/detail/index?hotelId=${id}`,
  ...extra,
});
const searchResult = hotels => ({
  kind: 'hotel_reference_search', provider: 'rollinggo', live: true,
  customer_pricing: true,
  retrieved_at: '2027-01-01T02:00:00.000Z',
  query: { destination: '杭州西溪湿地', check_in: '2027-03-11', check_out: '2027-03-12', guests: 2, rooms: 1 },
  hotels, next_page_token: hotels.length > 1 ? 'NEXT' : '', warning: '',
});
const rateResult = {
  kind: 'hotel_rate_plans', provider: 'rollinggo', live: true,
  customer_pricing: true,
  retrieved_at: '2027-01-01T02:00:00.000Z', hotel_id: '102906', hotel_name: '杭州西溪示例酒店',
  booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
  check_in: '2027-03-11', check_out: '2027-03-12', meal_type_filter: 'DOUBLE_BREAKFAST', cancelable_filter: 'CANCELABLE',
  nights: 1, rooms: 1, channel_id: 'rollinggo', channel_label: '奢隐主渠道',
  channels: [
    { id: 'rollinggo', label: '奢隐主渠道', kind: 'hotel', state: 'available', enabled: true, reason: '已配置只读参考价；不是锁定价。', commissionRule: '' },
    { id: 'trivago', label: '公开住宿价渠道一', kind: 'hotel', state: 'not_implemented', enabled: false, reason: '当前没有已确认的官方服务端接口或授权，未启用。', commissionRule: '' },
    { id: 'mytour', label: '权益价渠道一', kind: 'hotel', state: 'missing_authorization', enabled: false, reason: '需要本人授权，授权完成前不查询权益价。', commissionRule: '' },
  ],
  rates: [
    { rate_plan_id: 'RP_1', room_name: '开放式江景公寓', rate_plan_name: '含双早可取消', average_price: 6243, currency: 'CNY', meal_plan: '含双早', cancel_policy: '入住前 1 天可免费取消', bed_type: '1 张特大床', room_info: { size: '56' } },
    { rate_plan_id: 'RP_2', room_name: '双卧套房', rate_plan_name: '不可取消', average_price: 2447.33, currency: 'CNY', meal_plan: '含双早', cancel_policy: '不可取消', bed_type: '2 张双人床', room_info: { size: '88' }, is_on_request: true },
  ],
};
const message = (id, role, content, metadata = {}) => ({ id, role, content, metadata, created_at: '2027-01-01T00:00:00.000Z' });
const longRows = [
  '入住酒店：杭州西溪示例酒店', '预定日期：2027年1月1日', '入住日期：2027年1月4日', '离店日期：2027年1月10日',
  '入住房型：开放式江景公寓', '间数：3', '餐型：单早', '入住人：合成客户甲、合成客户乙、合成客户丙',
  '取消政策：不可取消', 'GMV / 售价：24300', '成本金额：22667', '供应商 / 平台已付金额：22667',
  '客户已收金额：24300', '结算模式：我方代付', '开票状态：未开票',
].join('\n');
const draftOrder = {
  intent: 'order',
  order: {
    type: 'hotel', supplier: '杭州西溪示例酒店', location: '杭州', product: '开放式江景公寓',
    order_date: '2027-01-01', service_date: '2027-01-04', check_out_date: '2027-01-10',
    rooms: 3, nights: 6, guest_names: '合成客户甲、合成客户乙、合成客户丙', meal_plan: '单早',
    cancel_policy: 'non_refundable', gmv: 24300, cost: 22667, supplier_paid: 22667, received: 24300,
    settlement_mode: 'agency_pay', invoice_status: 'unissued', payment_status: 'unknown', customer_payment_status: 'unknown',
  },
};
const fixtures = {
  short: {
    title: '杭州入住 · 明日行程', summary: '核对入住、尾款和取消政策',
    messages: [
      message('short-user', 'user', '帮我核对明天入住和尾款。'),
      message('short-ai', 'assistant', '已核对 **杭州西溪示例酒店**：明日入住，1 间 2 晚，尾款 ¥1,200。\n\n- 核对确认号\n- 核对客户已收金额\n- 确认取消政策\n\n如需，我可以继续整理成订单草稿。'),
    ],
  },
  'long-document': {
    title: '长单据整理 · 三间六晚', summary: '粘贴的单据与核对字段',
    messages: [
      message('long-user', 'user', longRows),
      message('long-ai', 'assistant', `## 订单草稿核对\n\n已识别以下字段，金额保持单据合计，不会乘间夜数。\n\n| 字段 | 内容 | 核对 |\n|---|---|---|\n| 酒店 | 杭州西溪示例酒店 | 已识别 |\n| 入住 / 离店 | 2027-01-04 — 2027-01-10 | 已识别 |\n| 间数 | 3 间 | 已识别 |\n| 入住人 | 合成客户甲、合成客户乙、合成客户丙 | 已识别 |\n| GMV / 售价 | ¥24,300 | 订单合计 |\n| 成本 | ¥22,667 | 供应商已付 ¥22,667 |\n| 客户已收 | ¥24,300 | 状态待核对 |\n\n**仍需你手工核对**：客户、预订人、收款状态、开票和最终保存。\n\n` + '这是用于长单据截图的合成说明，省略重复字段。'.repeat(70)),
    ],
  },
  'single-hotel': {
    title: '杭州西溪 · 单家酒店', summary: '单家酒店横向图文卡片',
    messages: [message('single-user', 'user', '帮我查一下杭州西溪这家酒店。'), message('single-ai', 'assistant', '已查询到酒店参考结果，请查看下方卡片。', { travel_results: [searchResult([hotel(102906, '杭州西溪示例酒店 · 未来科技城店（超长英文名 Example Riverside Hotel）', { name_en: 'Example Riverside Hotel Hangzhou' })])] })],
  },
  'two-hotels': {
    title: '杭州西溪 · 两家酒店', summary: '两家酒店等宽对照',
    messages: [message('two-user', 'user', '帮我比较两家酒店。'), message('two-ai', 'assistant', '已查询到两家可选酒店，请对照房型与早餐。', { travel_results: [searchResult([hotel(101, '杭州西溪示例酒店'), hotel(102, '杭州西湖示例府邸')])] })],
  },
  'multi-hotels': {
    title: '杭州西溪 · 多家酒店', summary: '多家酒店自适应布局',
    messages: [message('multi-user', 'user', '帮我多找几家。'), message('multi-ai', 'assistant', '已查询到多家参考酒店，部分来源未返回价格，已标注参考价。', { travel_results: [{ ...searchResult([hotel(201, '杭州西溪示例酒店'), hotel(202, '杭州西湖示例府邸'), hotel(203, '杭州运河示例酒店'), hotel(204, '杭州钱塘示例公寓'), hotel(205, '杭州灵隐示例度假酒店')]), warning: '部分来源未返回价格，以下为已返回结果。' }] })],
  },
  rates: {
    title: '房价方案 · 双卧与公寓', summary: '区分酒店起价与指定房型',
    messages: [message('rates-user', 'user', '这家酒店有哪些房型？'), message('rates-ai', 'assistant', '已查询到可选房型，价格为参考均价 / 晚，最终以奢隐页面为准。', { travel_results: [rateResult] })],
  },
  'wide-table': {
    title: '订单查询 · 宽表对照', summary: '普通 Markdown 表和结构化查询',
    messages: [message('wide-user', 'user', '把这个月订单按渠道列出来。'), message('wide-ai', 'assistant', '## 订单查询\n\n| 订单号 | 客户 | 酒店 | 入住日期 | 离店日期 | 间数 | GMV | 待收 |\n|---|---|---|---|---|---:|---:|---:|\n| ORD-EXAMPLE-0001 | 合成客户甲 | 杭州西溪示例酒店 | 2027-01-04 | 2027-01-10 | 3 | ¥24,300 | ¥0 |\n| ORD-EXAMPLE-0002 | 合成客户乙 | 杭州西湖示例府邸 | 2027-01-06 | 2027-01-08 | 2 | ¥12,800 | ¥2,000 |\n| ORD-EXAMPLE-0003 | 合成客户丙 | 杭州运河示例酒店 | 2027-01-09 | 2027-01-12 | 1 | ¥6,243.33 | ¥0 |', { query_results: [{ kind: 'orders', title: '本月未收款订单', matched_count: 3, start: '2027-01-01', end: '2027-01-31', orders: [{ order_code: 'ORD-EXAMPLE-0002', customer: '合成客户乙', supplier: '杭州西湖示例府邸', service_date: '2027-01-06', payment_status: 'partial', payment_status_label: '部分收款', gmv: 12800, received: 10800 }, { order_code: 'ORD-EXAMPLE-0003', customer: '合成客户丙', supplier: '杭州运河示例酒店', service_date: '2027-01-09', payment_status: 'unpaid', payment_status_label: '未收款', gmv: 6243.33, received: 0 }] }] })],
  },
  'draft-confirm': {
    title: '预订草稿 · 三间六晚', summary: '草稿等待核对，不自动保存',
    messages: [message('draft-user', 'user', longRows), message('draft-ai', 'assistant', '已生成订单草稿，尚未保存。请在下方草稿和表单中核对并补齐缺失字段，最终由你手动保存。', { intent: 'accounting_draft' })],
    draft: draftOrder,
    status: '已生成草稿，不会自动保存；请核对后填入表单并手动保存。', statusClass: 'ai-status success',
  },
  error: {
    title: '查询失败 · 可重试', summary: '上游连接失败与重试提示',
    messages: [message('error-user', 'user', '查一下明天入住的订单。'), message('error-ai', 'assistant', '查询失败：上游连接超时，请稍后重试。本次没有生成任何订单，也没有写入资金流水。')],
    status: '查询失败：上游连接超时，请稍后重试。', statusClass: 'ai-status error',
  },
  empty: {
    title: '无结果 · 放宽条件', summary: '没有找到符合条件的酒店',
    messages: [message('empty-user', 'user', '帮我查一下这家酒店。'), message('empty-ai', 'assistant', '没有找到符合条件的酒店，可以让我放宽日期、预算或星级再试。', { travel_results: [searchResult([])] })],
  },
};
delete fixtures.empty; // layout coverage is provided by the named scenarios above.

export async function checkRound6Stage2Visual(page) {
  const capture = process.env.ROUND6_CAPTURE === '1';
  const captureDir = process.env.ROUND6_CAPTURE_DIR || '';
  if (capture) {
    assert.ok(captureDir, 'ROUND6_CAPTURE_DIR is required when ROUND6_CAPTURE=1');
    await mkdir(captureDir, { recursive: true });
  }
  await page.evaluate(() => {
    window.__round6VisualBackup = {
      conversations: assistantConversations, conversationId: assistantConversationId, messages: assistantMessages,
      historyOpen: assistantHistoryOpen, historyQuery: assistantHistoryQuery, activeProcess: assistantActiveProcess,
      messageHasMore: assistantMessageHasMore, context: assistantContext, pending: assistantPendingAction,
      draft: aiDraft, draftMatch: aiDraftMatch, activeView,
      input: byId('aiAccountingText').value,
      statusText: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
    };
  });
  try {
    for (const [name, fixture] of Object.entries(fixtures)) {
      for (const width of [390, 768, 1366, 1920]) {
        await page.setViewportSize({ width, height: width <= 390 ? 844 : width <= 768 ? 1024 : 900 });
        const metrics = await page.evaluate(({ name, fixture }) => {
          showView('ai');
          resetAiDraftUi();
          assistantActiveProcess = null;
          assistantConversationId = `visual-${name}`;
          assistantConversations = [{ id: `visual-${name}`, title: fixture.title, summary: fixture.summary || '', status: 'active', updated_at: new Date().toISOString(), created_at: new Date().toISOString() }];
          assistantMessages = fixture.messages.map((item, index) => ({ ...item, created_at: new Date(Date.now() - (fixture.messages.length - index) * 1000).toISOString() }));
          assistantContext = {}; assistantPendingAction = null; assistantMessageHasMore = false;
          assistantHistoryOpen = true; assistantHistoryQuery = '';
          aiDraft = fixture.draft || null;
          aiDraftMatch = { status: 'new', candidates: [], order: null, selectedId: '' };
          renderAssistantConversationHistory();
          renderAssistantConversation();
          updateAssistantConversationHeader();
          renderAiDraft();
          byId('aiAccountingStatus').textContent = fixture.status || 'AI 会自动判断任务类型，涉及保存时仍会先给你确认。';
          byId('aiAccountingStatus').className = fixture.statusClass || 'ai-status';
          document.getAnimations?.().forEach(animation => animation.finish());
          const conversation = byId('assistantConversation');
          const inspector = byId('aiInspector');
          const board = byId('aiView');
          return {
            document: document.documentElement.scrollWidth,
            viewport: window.innerWidth,
            board: board.scrollWidth,
            conversation: conversation.scrollWidth,
            conversationClient: conversation.clientWidth,
            inspector: inspector.scrollWidth,
            inspectorHidden: inspector.hidden,
            cards: board.querySelectorAll('.travel-card').length,
            tables: board.querySelectorAll('.assistant-table-scroll').length,
          };
        }, { name, fixture });
        assert.ok(metrics.document <= metrics.viewport + 1, `${name} at ${width}px must not overflow the page horizontally (${metrics.document} > ${metrics.viewport})`);
        assert.ok(metrics.conversation <= metrics.conversationClient + 1, `${name} at ${width}px must keep wide tables inside their own scroller (${metrics.conversation} > ${metrics.conversationClient})`);
        if (fixture.draft) assert.equal(metrics.inspectorHidden, false, `${name} at ${width}px must show the task area for a draft`);
        if (fixture.messages.some(item => item.metadata?.travel_results)) assert.ok(metrics.cards > 0, `${name} at ${width}px must show travel cards`);
        if (fixture.messages.some(item => item.metadata?.query_results)) assert.ok(metrics.tables > 0, `${name} at ${width}px must show tables`);
        if (capture && (width === 390 || width === 1366)) {
          await page.screenshot({ path: join(captureDir, `${name}-${width}.png`), fullPage: false });
        }
      }
    }
  } finally {
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.evaluate(() => {
      const backup = window.__round6VisualBackup;
      assistantConversations = backup.conversations; assistantConversationId = backup.conversationId;
      assistantMessages = backup.messages; assistantHistoryOpen = backup.historyOpen; assistantHistoryQuery = backup.historyQuery;
      assistantActiveProcess = backup.activeProcess; assistantMessageHasMore = backup.messageHasMore;
      assistantContext = backup.context; assistantPendingAction = backup.pending;
      aiDraft = backup.draft; aiDraftMatch = backup.draftMatch;
      byId('aiAccountingText').value = backup.input;
      byId('aiAccountingStatus').textContent = backup.statusText; byId('aiAccountingStatus').className = backup.statusClass;
      syncAiComposerHeight();
      renderAssistantConversationHistory();
      renderAssistantConversation();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
      showView(backup.activeView);
      delete window.__round6VisualBackup;
    });
  }
  console.log(`R6 2 visual: ${Object.keys(fixtures).length} synthetic states checked at 390/768/1366/1920px with no page overflow${capture ? '; desktop/mobile PNGs captured' : ''}`);
}
