import assert from 'node:assert/strict';
import { applyCustomerTravelRate, shapeTravelRateResult } from '../supabase/functions/ai-accounting/travel-customer-pricing.ts';

// Round 6 rework critical regressions (R6-01 to R6-03).
const reworkRawQuoteRate = {
  providerRateId: 'RP-RECHECK-COST', hotel: { provider: 'rollinggo', providerHotelId: '900001', name: '加价验证酒店', bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=900001' },
  roomName: '双卧套房', ratePlanName: '含双早', mealPlan: '含双早', cancellationPolicy: '不可取消', currency: 'CNY',
  amount: 1000, isFinalPrice: false, isOnRequest: false,
};
const reworkRawKnownRate = { ...reworkRawQuoteRate, providerRateId: 'RP-RECHECK-RAW', inventoryStatus: 'known', inventoryRemaining: 20 };
const travelRateResultForTest = (rate, { customerPricing = false, rooms = 1, nights = 1 } = {}) => {
  const checkIn = '2027-03-11';
  const checkOut = new Date(Date.parse(`${checkIn}T00:00:00Z`) + nights * 86400000).toISOString().slice(0, 10);
  const customerTotal = customerPricing
    ? Math.round(Number(rate.average_price) * nights * rooms * 100) / 100
    : Math.round(Number(rate.average_price) * nights * rooms * 1.07 * 100) / 100;
  const pricedRate = {
    ...rate,
    customer_total_price: customerTotal,
    customer_average_price: Math.round(customerTotal / nights / rooms * 100) / 100,
  };
  return {
    kind: 'hotel_rate_plans', provider: 'rollinggo', live: true, retrieved_at: '2027-01-01T02:00:00.000Z',
    hotel_id: '900001', hotel_name: '加价验证酒店', booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=900001',
    check_in: checkIn, check_out: checkOut, nights, rooms, guests: 2, children: 0, child_ages: [],
    channel_id: 'rollinggo', channel_label: '奢隐主渠道', customer_pricing: customerPricing, booking_disabled: customerPricing,
    channels: [], rates: [pricedRate],
  };
};
const reworkCustomerPricedResult = travelRateResultForTest(shapeTravelRateResult(applyCustomerTravelRate(reworkRawQuoteRate), true), { customerPricing: true });
const reworkCustomerKnownStockResult = travelRateResultForTest(shapeTravelRateResult(applyCustomerTravelRate(reworkRawKnownRate), true), { customerPricing: true });
const reworkRawPricedResult = travelRateResultForTest(shapeTravelRateResult(reworkRawKnownRate, false));
const reworkRawMultiResult = travelRateResultForTest(shapeTravelRateResult(reworkRawKnownRate, false), { rooms: 2, nights: 3 });
const reworkStockUnknownResult = travelRateResultForTest(shapeTravelRateResult(reworkRawQuoteRate, false));
const reworkRequestUnknownRate = { ...reworkRawQuoteRate };
delete reworkRequestUnknownRate.isOnRequest;
const reworkRequestUnknownResult = travelRateResultForTest(shapeTravelRateResult(reworkRequestUnknownRate, false));
const reworkLegacyPricedResult = {
  ...reworkRawPricedResult,
  rates: reworkRawPricedResult.rates.map(rate => {
    const legacy = { ...rate };
    delete legacy.price_nature;
    delete legacy.cost_basis_available;
    return legacy;
  }),
};
export async function checkRound6ReworkCritical(page) {
  const reworkPermissionSnapshot = await page.evaluate(() => {
    const snapshot = {
      profile: currentProfile ? { ...currentProfile } : null,
      features: [...currentFeatures],
    };
    if (currentProfile) currentProfile = { ...currentProfile, account_status: 'approved' };
    currentFeatures = new Set([...currentFeatures, 'orders.view', 'ai.use', 'travel.raw_price']);
    return snapshot;
  });
  const r601 = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const input = byId('aiAccountingText');
    const saved = {
      conversations: assistantConversations, conversationId: assistantConversationId, messages: assistantMessages,
      context: assistantContext, pending: assistantPendingAction, materials: assistantMaterials,
      workspace: assistantWorkspaceAvailable, input: input.value, activeView, from: supabaseClient.from,
      confirm: window.confirm, cache: new Map(assistantConversationCache), composer: new Map(assistantComposerDrafts),
    };
    const pendingClear = [];
    const discardCalls = [];
    const clearCalls = [];
    const conversationA = { id: 'rework-A', title: '返工 A 会话', summary: '', status: 'active', created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z' };
    const conversationB = { id: 'rework-B', title: '返工 B 会话', summary: '', status: 'active', created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z' };
    const messageB = [{ id: 'rework-b-msg', role: 'user', content: 'B 会话消息不能被清空 A 影响', metadata: {}, created_at: '2027-01-01T00:00:01Z' }];
    const messageA = [{ id: 'rework-a-msg', role: 'user', content: 'A 会话将被清空', metadata: {}, created_at: '2027-01-01T00:00:00Z' }];
    const deferred = table => new Promise(resolve => pendingClear.push({ table, resolve }));
    const makeChain = table => {
      const query = { table, operation: 'select', filters: [] };
      const chain = {
        select() { return chain; }, eq(column, value) { query.filters.push([column, value]); return chain; },
        order() { return chain; }, limit() { return chain; }, gt() { return chain; }, lt() { return chain; },
        range() { return Promise.resolve({ data: [], error: null }); },
        in() { return Promise.resolve({ data: [], error: null }); },
        maybeSingle() {
          if (table === 'assistant_messages') return Promise.resolve({ data: null, error: null });
          if (table === 'assistant_context') return Promise.resolve({ data: { conversation_id: query.filters.find(item => item[0] === 'conversation_id')?.[1] || '', context: {} }, error: null });
          if (table === 'order_intake_drafts') return Promise.resolve({ data: null, error: null });
          return Promise.resolve({ data: null, error: null });
        },
        single() { return Promise.resolve({ data: null, error: null }); },
        insert() { return chain; }, upsert() { return chain; },
        delete() { query.operation = 'delete'; clearCalls.push({ table, operation: 'delete' }); return chain; },
        update(payload) {
          query.operation = 'update';
          if (table === 'order_intake_drafts') {
            query.discard = true;
            return chain;
          }
          clearCalls.push({ table, operation: 'update', payload: Object.keys(payload || {}) });
          return chain;
        },
        then(resolve, reject) {
          if (query.operation === 'update' && query.discard) {
            discardCalls.push(Object.fromEntries(query.filters));
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          if (query.operation === 'delete' || query.operation === 'update') {
            return deferred(table).then(result => {
              const filters = Object.fromEntries(query.filters);
              // Clear calls must always name the captured target account/conversation.
              clearCalls.push({ table, operation: query.operation, filters });
              resolve(result);
            }, reject);
          }
          if (table === 'assistant_messages') return Promise.resolve({ data: messageB, error: null }).then(resolve, reject);
          if (table === 'assistant_conversations') return Promise.resolve({ data: [conversationA, conversationB], error: null }).then(resolve, reject);
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return chain;
    };
    try {
      showView('ai');
      assistantConversations = [conversationA, conversationB];
      assistantConversationId = 'rework-A';
      assistantMessages = messageA;
      assistantContext = {};
      assistantPendingAction = null;
      assistantMaterials = [];
      assistantWorkspaceAvailable = true;
      assistantConversationCache.clear();
      assistantComposerDrafts.clear();
      assistantConversationCache.set(assistantCacheKey(currentUser.id, 'rework-B'), { messages: messageB, context: {}, hasMore: false });
      supabaseClient.from = makeChain;
      window.confirm = () => true;
      const clearPromise = clearAssistantConversation();
      const switchPromise = switchAssistantConversation('rework-B');
      await sleep(20);
      for (const pending of pendingClear.splice(0)) pending.resolve({ data: null, error: null });
      await clearPromise;
      await switchPromise;
      await sleep(30);
      return {
        active: assistantConversationId,
        currentMessages: assistantMessages.map(message => message.content),
        bMessages: messageB.map(message => message.content),
        discardCalls,
        clearCalls,
        cacheB: assistantConversationCache.get(assistantCacheKey(currentUser.id, 'rework-B'))?.messages?.map(message => message.content) || [],
        status: byId('aiAccountingStatus').textContent,
      };
    } finally {
      supabaseClient.from = saved.from;
      window.confirm = saved.confirm;
      assistantConversations = saved.conversations;
      assistantConversationId = saved.conversationId;
      assistantMessages = saved.messages;
      assistantContext = saved.context;
      assistantPendingAction = saved.pending;
      assistantMaterials = saved.materials;
      assistantWorkspaceAvailable = saved.workspace;
      input.value = saved.input;
      assistantConversationCache.clear();
      for (const [key, value] of saved.cache) assistantConversationCache.set(key, value);
      assistantComposerDrafts.clear();
      for (const [key, value] of saved.composer) assistantComposerDrafts.set(key, value);
      renderAssistantConversation();
      renderAssistantConversationHistory();
      showView(saved.activeView);
    }
  });
  assert.equal(r601.active, 'rework-B', 'R6-01: active conversation must stay B after delayed clear of A');
  assert.deepEqual(r601.currentMessages, ['B 会话消息不能被清空 A 影响'], 'R6-01: clearing A must not clear B messages');
  assert.deepEqual(r601.cacheB, ['B 会话消息不能被清空 A 影响'], 'R6-01: A clear must not delete B cache');
  assert.ok(r601.clearCalls.filter(call => call.filters?.conversation_id).every(call => call.filters.conversation_id === 'rework-A'), 'R6-01: each clear write must target A');
  assert.ok(r601.discardCalls.length === 1 && r601.discardCalls[0].conversation_id === 'rework-A', `R6-01: draft discard must target A, got ${JSON.stringify(r601.discardCalls)}`);
  console.log('R6-01 rework: delayed clear A then switch B keeps B messages/cache and discards A drafts only');

  const r601More = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const withTimeout = (promise, label, ms = 3000) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`R6-01 timeout: ${label}`)), ms))]);
    const saved = {
      conversations: assistantConversations, conversationId: assistantConversationId, messages: assistantMessages,
      context: assistantContext, pending: assistantPendingAction, materials: assistantMaterials,
      workspace: assistantWorkspaceAvailable, input: byId('aiAccountingText').value, activeView,
      from: supabaseClient.from, fetch: window.fetch, confirm: window.confirm,
      user: currentUser, epoch: sessionEpoch, enabled: aiSettings.enabled,
      statusText: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      cache: new Map(assistantConversationCache), composer: new Map(assistantComposerDrafts),
    };
    const conversationA = { id: 'more-A', title: '清空 A', status: 'active', summary: '' };
    const conversationB = { id: 'more-B', title: '保留 B', status: 'active', summary: '' };
    const messageA = [{ id: 'more-a-msg', role: 'user', content: 'A 原有消息', metadata: {}, created_at: '2027-01-01T00:00:00Z' }];
    const messageB = [{ id: 'more-b-msg', role: 'user', content: 'B 原有消息', metadata: {}, created_at: '2027-01-01T00:00:00Z' }];
    const createStub = (options = {}) => {
      const state = { inserts: [], clearCalls: [], deferred: [], discardCalls: [] };
      const rowsFor = conversationId => conversationId === 'more-B' ? messageB : conversationId === 'more-A' ? messageA : [];
      const from = table => {
        const q = { table, conversationId: '', operation: 'select', filters: {} };
        const chain = {
          select() { return chain; },
          eq(column, value) { q.filters[column] = value; if (column === 'conversation_id') q.conversationId = value; return chain; },
          order() { return chain; },
          lt() { return chain; },
          gt() { return chain; },
          range() { return chain; },
          in() { return Promise.resolve({ data: [], error: null }); },
          limit() {
            if (table === 'assistant_messages') return Promise.resolve({ data: rowsFor(q.conversationId).slice(), error: null });
            return chain;
          },
          maybeSingle() {
            if (table === 'assistant_context') return Promise.resolve({ data: null, error: null });
            if (table === 'assistant_pending_actions') return Promise.resolve({ data: null, error: null });
            if (table === 'order_intake_drafts') return Promise.resolve({ data: null, error: null });
            if (table === 'assistant_runs') return Promise.resolve({ data: null, error: null });
            return Promise.resolve({ data: null, error: null });
          },
          single() { return Promise.resolve({ data: null, error: null }); },
          insert(payload) { state.inserts.push(payload); return Promise.resolve({ data: null, error: null }); },
          upsert() { return Promise.resolve({ data: null, error: null }); },
          delete() { q.operation = 'delete'; return chain; },
          update(payload) { q.operation = 'update'; q.payload = Object.keys(payload || {}); return chain; },
          then(resolve, reject) {
            if (q.operation === 'delete' || q.operation === 'update') {
              state.clearCalls.push({ table, operation: q.operation, filters: { ...q.filters }, payload: q.payload });
              if (table === 'order_intake_drafts') {
                state.discardCalls.push({ ...q.filters });
                if (options.failDiscard) return Promise.resolve({ data: null, error: { message: '模拟草稿取消失败' } }).then(resolve, reject);
                return Promise.resolve({ data: null, error: null }).then(resolve, reject);
              }
              if (options.failClear && table === 'assistant_messages') return Promise.resolve({ data: null, error: { message: '模拟清空失败' } }).then(resolve, reject);
              if (options.deferClear) {
                return new Promise(done => state.deferred.push(() => done({ data: null, error: null }))).then(resolve, reject);
              }
              return Promise.resolve({ data: null, error: null }).then(resolve, reject);
            }
            if (table === 'assistant_messages') return Promise.resolve({ data: rowsFor(q.conversationId).slice(), error: null }).then(resolve, reject);
            return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          },
        };
        return chain;
      };
      return { from, state };
    };
    const out = {};
    try {
      showView('ai');
      currentUser = saved.user; sessionEpoch = saved.epoch; aiSettings.enabled = true;
      window.confirm = () => true;
      assistantConversations = [conversationA, conversationB];
      assistantWorkspaceAvailable = true;
      // A→B→A: clear is allowed to update A again when the user returns to A.
      assistantConversationId = 'more-A'; assistantMessages = messageA.slice(); assistantContext = {}; assistantPendingAction = null; assistantMaterials = [];
      assistantConversationCache.clear(); assistantConversationCache.set(assistantCacheKey(currentUser.id, 'more-B'), { messages: messageB.slice(), context: {}, hasMore: false });
      let stub = createStub({ deferClear: true }); supabaseClient.from = stub.from;
      const clearABA = clearAssistantConversation();
      await withTimeout(switchAssistantConversation('more-B'), 'switch B');
      await withTimeout(switchAssistantConversation('more-A'), 'switch A');
      for (const release of stub.state.deferred.splice(0)) release();
      await withTimeout(clearABA, 'clear A→B→A'); await sleep(20);
      out.aba = { active: assistantConversationId, messages: assistantMessages.map(message => message.content), cacheB: assistantConversationCache.get(assistantCacheKey(currentUser.id, 'more-B'))?.messages?.map(message => message.content) || [] };

      // Clear while a generation is in flight: abort the request and never insert an answer.
      assistantConversationId = 'more-A'; assistantMessages = []; assistantContext = {}; assistantPendingAction = null;
      stub = createStub(); supabaseClient.from = stub.from;
      let fetchSignal = null;
      window.fetch = (url, options) => {
        if (!String(url).includes('/functions/v1/ai-accounting')) return saved.fetch(url, options);
        fetchSignal = options?.signal || null;
        return new Promise((resolve, reject) => {
          const abort = () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error); };
          if (options?.signal?.aborted) { abort(); return; }
          options?.signal?.addEventListener('abort', abort, { once: true });
        });
      };
      const sending = runAssistantChat('清空在生成中的会话', '', { conversationId: 'more-A', userId: currentUser.id, epoch: sessionEpoch });
      await sleep(20);
      const clearGenerating = clearAssistantConversation();
      await withTimeout(clearGenerating, 'clear while generating'); await withTimeout(sending, 'generating request'); await sleep(20);
      out.generating = { messages: assistantMessages.map(message => message.content), inserted: stub.state.inserts.filter(row => row?.role === 'assistant').length, status: byId('aiAccountingStatus').textContent, aborted: Boolean(fetchSignal?.aborted), buttonDisabled: byId('aiParseButton').disabled, buttonText: byId('aiParseButton').textContent };

      // Partial write failure must not report success or erase the visible messages.
      assistantConversationId = 'more-A'; assistantMessages = messageA.slice(); stub = createStub({ failClear: true }); supabaseClient.from = stub.from;
      await withTimeout(clearAssistantConversation(), 'clear failure');
      out.failed = { messages: assistantMessages.map(message => message.content), status: byId('aiAccountingStatus').textContent, className: byId('aiAccountingStatus').className };

      // Partial draft discard failure is reported as partial, not success.
      assistantConversationId = 'more-A'; assistantMessages = messageA.slice(); stub = createStub({ failDiscard: true }); supabaseClient.from = stub.from;
      await withTimeout(clearAssistantConversation(), 'clear discard failure');
      out.discardFailed = { status: byId('aiAccountingStatus').textContent, className: byId('aiAccountingStatus').className };

      // Account/session switch during clear: the old UI must not be touched after the response returns.
      assistantConversationId = 'more-A'; assistantMessages = messageA.slice(); assistantContext = {};
      stub = createStub({ deferClear: true }); supabaseClient.from = stub.from;
      const clearAccount = clearAssistantConversation();
      await sleep(0);
      currentUser = { ...saved.user, id: 'other-account-rework' }; sessionEpoch += 1;
      for (const release of stub.state.deferred.splice(0)) release();
      await withTimeout(clearAccount, 'clear account switch'); await sleep(20);
      out.accountSwitch = { messages: assistantMessages.map(message => message.content), active: assistantConversationId, clearFilters: stub.state.clearCalls.map(call => call.filters?.conversation_id || call.filters?.id) };
    } finally {
      currentUser = saved.user; sessionEpoch = saved.epoch; aiSettings.enabled = saved.enabled;
      supabaseClient.from = saved.from; window.fetch = saved.fetch; window.confirm = saved.confirm;
      assistantConversations = saved.conversations; assistantConversationId = saved.conversationId; assistantMessages = saved.messages;
      assistantContext = saved.context; assistantPendingAction = saved.pending; assistantMaterials = saved.materials; assistantWorkspaceAvailable = saved.workspace;
      byId('aiAccountingText').value = saved.input;
      byId('aiAccountingStatus').textContent = saved.statusText; byId('aiAccountingStatus').className = saved.statusClass;
      assistantConversationCache.clear(); for (const [key, value] of saved.cache) assistantConversationCache.set(key, value);
      assistantComposerDrafts.clear(); for (const [key, value] of saved.composer) assistantComposerDrafts.set(key, value);
      renderAssistantConversation(); renderAssistantConversationHistory(); showView(saved.activeView);
    }
    return out;
  });
  assert.deepEqual(r601More.aba.messages, [], 'R6-01: returning A after a delayed clear must show the cleared conversation');
  assert.equal(r601More.aba.active, 'more-A');
  assert.deepEqual(r601More.aba.cacheB, ['B 原有消息'], 'R6-01: A→B→A clear must not remove B cache');
  assert.equal(r601More.generating.aborted, true, 'R6-01: clearing a generating conversation must abort its request');
  assert.equal(r601More.generating.inserted, 0, 'R6-01: an aborted/late generation must not insert a message');
  assert.deepEqual(r601More.generating.messages, [], 'R6-01: cleared messages must stay cleared after late generation resolves');
  assert.equal(r601More.generating.buttonDisabled, false, 'R6-01: clearing generating UI must restore the send button');
  assert.equal(r601More.generating.buttonText, '发送');
  assert.match(r601More.failed.status, /清空失败/);
  assert.equal(r601More.failed.className.includes('error'), true);
  assert.deepEqual(r601More.failed.messages, ['A 原有消息'], 'R6-01: a failed clear must not erase visible messages');
  assert.match(r601More.discardFailed.status, /草稿放弃失败/);
  assert.equal(r601More.discardFailed.className.includes('success'), false, 'R6-01: partial draft failure must not show full success');
  assert.deepEqual(r601More.accountSwitch.messages, ['A 原有消息'], 'R6-01: an account switch must stop UI updates from the old clear');
  assert.ok(r601More.accountSwitch.clearFilters.every(conversationId => conversationId === 'more-A'), 'R6-01: account-switch clear writes still target A');
  console.log('R6-01 rework: A→B→A, clear-while-generating, partial failures and account switch passed');

  const r602 = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = { quote: travelQuote, draft: aiDraft, status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className };
    const future = travelQuoteDefaultValidUntil();
    const basePlan = { rate_plan_id: 'RP-REWORK', room_name: '双卧套房', average_price: 1200, currency: 'CNY', meal_plan: '含双早', cancel_policy: '不可取消', is_on_request: false, price_nature: 'channel_cost_reference', cost_basis_available: true, inventory_status: 'known', inventory_remaining: 10, hotel_id: 'H1', hotel_name: '示例酒店', check_in: '2027-03-11', check_out: '2027-03-13', nights: 2, rooms: 2, retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: assistantConversationId, scope: 'rework' };
    const out = {};
    try {
      aiDraft = null;
      travelQuote = { plan: basePlan, price: 200, currency: 'USD', validUntil: future, note: '' };
      await createOrderDraftFromTravelQuote();
      await sleep(0);
      out.usdCny = { draft: aiDraft, status: byId('aiAccountingStatus').textContent };
      aiDraft = null;
      travelQuote = { plan: { ...basePlan, currency: 'USD', average_price: 200 }, price: 200, currency: 'USD', validUntil: future, note: '' };
      await createOrderDraftFromTravelQuote();
      await sleep(0);
      out.usdUsd = { draft: aiDraft, status: byId('aiAccountingStatus').textContent };
      aiDraft = null;
      travelQuote = { plan: basePlan, price: 30000, currency: 'JPY', validUntil: future, note: '' };
      await createOrderDraftFromTravelQuote();
      await sleep(0);
      out.jpyCny = { draft: aiDraft, status: byId('aiAccountingStatus').textContent };
      aiDraft = null;
      travelQuote = { plan: { ...basePlan, currency: 'JPY', average_price: 30000 }, price: 30000, currency: 'JPY', validUntil: future, note: '' };
      await createOrderDraftFromTravelQuote();
      await sleep(0);
      out.jpyJpy = { draft: aiDraft, status: byId('aiAccountingStatus').textContent };
      aiDraft = null;
      travelQuote = { plan: basePlan, price: 10000.1, currency: 'CNY', validUntil: future, note: '' };
      await createOrderDraftFromTravelQuote();
      await sleep(0);
      out.cny = { draft: aiDraft, status: byId('aiAccountingStatus').textContent };
      out.money = { cny: travelMoney(1000, 'CNY'), jpy: travelMoney(1000, 'JPY'), usd: travelMoney(1000, 'USD'), blank: travelMoney(1000, '') };
    } finally {
      travelQuote = saved.quote; aiDraft = saved.draft;
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  });
  assert.equal(r602.usdCny.draft, null, 'R6-02: USD customer quote against CNY channel cost must not create a draft');
  assert.match(r602.usdCny.status, /币种|换算|汇率|人民币/, 'R6-02: blocked currency must explain why');
  assert.equal(r602.usdUsd.draft, null, 'R6-02: same foreign currency still cannot enter the single-currency CNY ledger');
  assert.equal(r602.jpyCny.draft, null, 'R6-02: JPY customer quote against CNY channel cost must not create a draft');
  assert.match(r602.jpyCny.status, /币种|换算|汇率|人民币/, 'R6-02: JPY must not silently fall back to CNY');
  assert.equal(r602.jpyJpy.draft, null, 'R6-02: same-currency JPY still cannot enter the single-currency CNY ledger');
  assert.equal(r602.cny.draft?.data?.order?.gmv, 10000.1, 'R6-02: pure CNY keeps the confirmed customer total');
  assert.equal(r602.cny.draft?.data?.order?.cost, 4800, 'R6-02: cost must use nights × rooms and preserve rounding');
  assert.equal(r602.cny.draft?.id, null, 'R6-02: quote draft remains unsaved');
  assert.notEqual(r602.money.jpy, r602.money.cny, 'R6-02: JPY must not render identically to CNY');
  assert.match(r602.money.jpy, /JP|JPY/);
  assert.match(r602.money.usd, /\$|USD/);
  assert.match(r602.money.blank, /币种/);
  console.log('R6-02 rework: USD/CNY, JPY/CNY, same-currency foreign quotes are blocked from the CNY draft; pure CNY totals/costs and symbols are correct');

  const r602ForeignDisplay = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      quote: travelQuote, draft: aiDraft, status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      quoteStatus: byId('travelQuoteStatus').textContent, quoteStatusClass: byId('travelQuoteStatus').className,
      copy: copyAssistantText, createUrl: URL.createObjectURL, anchorClick: HTMLAnchorElement.prototype.click,
      toBlob: HTMLCanvasElement.prototype.toBlob, fillText: CanvasRenderingContext2D.prototype.fillText,
      price: byId('travelQuotePrice').value, currency: byId('travelQuoteCurrency').value,
      validUntil: byId('travelQuoteValidUntil').value, note: byId('travelQuoteNote').value,
    };
    const out = {};
    const future = travelQuoteDefaultValidUntil();
    const base = { rate_plan_id: 'RP-FX', room_name: '双卧套房', average_price: 1200, currency: 'CNY', meal_plan: '含双早', cancel_policy: '不可取消', is_on_request: false, price_nature: 'channel_cost_reference', cost_basis_available: true, inventory_status: 'known', inventory_remaining: 10, hotel_id: 'FX1', hotel_name: '外汇报价酒店', check_in: '2027-03-11', check_out: '2027-03-13', nights: 2, rooms: 2, retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: assistantConversationId, scope: 'fx' };
    try {
      aiDraft = null;
      travelQuote = { plan: base, price: 200, currency: 'USD', validUntil: future, note: '含税参考价' };
      ensureTravelQuoteCurrencyOption('USD');
      byId('travelQuotePicker').hidden = true;
      byId('travelQuoteForm').hidden = false; byId('travelQuotePreviewLabel').hidden = false;
      byId('travelQuotePreview').hidden = false; byId('travelQuoteActions').hidden = false;
      byId('travelQuotePrice').value = '200';
      byId('travelQuoteCurrency').value = 'USD';
      byId('travelQuoteValidUntil').value = future;
      byId('travelQuoteNote').value = '含税参考价';
      syncTravelQuoteFromForm();
      const view = currentTravelQuoteView();
      out.viewOk = view.ok;
      out.preview = byId('travelQuotePreview').innerText;
      out.plain = view.ok ? travelQuotePlainText(view.view) : '';
      const copied = [];
      copyAssistantText = async text => { copied.push(String(text)); return true; };
      byId('travelQuoteDialog').showModal();
      byId('travelQuoteDialog').querySelector('[data-copy-travel-quote]').click();
      await sleep(0);
      out.copy = copied[0] || '';
      let blob = null, download = '';
      URL.createObjectURL = value => { blob = value; return 'blob:fx-quote-test'; };
      HTMLAnchorElement.prototype.click = function click() { download = this.download; };
      byId('travelQuoteDialog').querySelector('[data-export-travel-quote]').click();
      await sleep(0);
      out.exportText = blob ? await blob.text() : '';
      out.exportName = download;
      const drawn = [];
      CanvasRenderingContext2D.prototype.fillText = function fillText(text, ...rest) {
        if (this.canvas?.width === 1240) drawn.push(String(text));
        return saved.fillText.call(this, text, ...rest);
      };
      HTMLCanvasElement.prototype.toBlob = function toBlob(callback) { callback(new Blob(['synthetic-fx-png'], { type: 'image/png' })); };
      blob = null; download = '';
      byId('travelQuoteDialog').querySelector('[data-download-travel-quote-image]').click();
      await sleep(20);
      out.imageText = drawn.join('\n');
      out.imageName = download;
      out.imageBlobType = blob?.type || '';
      byId('travelQuoteDialog').querySelector('[data-draft-travel-quote]').click();
      await sleep(0);
      out.draft = aiDraft;
      out.draftStatus = byId('aiAccountingStatus').textContent;
    } finally {
      copyAssistantText = saved.copy;
      URL.createObjectURL = saved.createUrl;
      HTMLAnchorElement.prototype.click = saved.anchorClick;
      HTMLCanvasElement.prototype.toBlob = saved.toBlob;
      CanvasRenderingContext2D.prototype.fillText = saved.fillText;
      travelQuote = saved.quote; aiDraft = saved.draft;
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteStatus').textContent = saved.quoteStatus; byId('travelQuoteStatus').className = saved.quoteStatusClass;
      byId('travelQuotePrice').value = saved.price; byId('travelQuoteCurrency').value = saved.currency;
      byId('travelQuoteValidUntil').value = saved.validUntil; byId('travelQuoteNote').value = saved.note;
      byId('travelQuoteDialog')?.close();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  });
  assert.equal(r602ForeignDisplay.viewOk, true, 'R6-02: a valid foreign-currency quote must remain presentable');
  for (const [label, text] of [
    ['preview', r602ForeignDisplay.preview], ['plain text', r602ForeignDisplay.plain],
    ['copy', r602ForeignDisplay.copy], ['export', r602ForeignDisplay.exportText], ['image', r602ForeignDisplay.imageText],
  ]) {
    assert.match(text, /US\$|\$200|USD/, `R6-02: ${label} must keep the customer currency`);
    assert.doesNotMatch(text, /¥200|¥1,200|¥1200|1,200|成本|佣金|利润|供应商|rate_plan_id/, `R6-02: ${label} must not relabel the foreign customer price as CNY or expose internal cost`);
  }
  assert.match(r602ForeignDisplay.exportName, /^customer-quote-\d{8}\.txt$/);
  assert.match(r602ForeignDisplay.imageName, /^customer-quote-\d{8}\.png$/);
  assert.equal(r602ForeignDisplay.imageBlobType, 'image/png');
  assert.equal(r602ForeignDisplay.draft, null, 'R6-02: foreign quote presentation must never bypass the CNY draft guard');
  assert.match(r602ForeignDisplay.draftStatus, /币种|换算|汇率|人民币/);
  console.log('R6-02 rework: foreign-currency preview/copy/export/image keep USD and cannot create a CNY draft; profit is never mixed across currencies');

  // Round 7 rework 02: FlyBest perks reach the employee customer quote, while
  // commission grammar in room/meal/cancel/perks text never reaches preview,
  // copy, export or the image. A locked quote keeps its server total on reopen.
  const flyBestCustomerQuote = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const priceInput = byId('travelQuotePrice');
    const saved = {
      quote: travelQuote, draft: aiDraft, status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      quoteStatus: byId('travelQuoteStatus').textContent, quoteStatusClass: byId('travelQuoteStatus').className,
      copy: copyAssistantText, createUrl: URL.createObjectURL, anchorClick: HTMLAnchorElement.prototype.click,
      toBlob: HTMLCanvasElement.prototype.toBlob, fillText: CanvasRenderingContext2D.prototype.fillText,
      price: priceInput.value, priceDisabled: priceInput.disabled, priceReadOnly: priceInput.readOnly,
      currency: byId('travelQuoteCurrency').value, validUntil: byId('travelQuoteValidUntil').value, note: byId('travelQuoteNote').value,
    };
    const out = {};
    const entry = {
      rate_plan_id: 'RP-FLYBEST-PERKS', room_name: 'Deluxe Room - Commission 10%', average_price: 1500, currency: 'CNY',
      meal_plan: 'Breakfast - Commission 10%', cancel_policy: '2027-03-14 前可免费取消；FlyBest 权益价方案',
      is_on_request: false, price_nature: 'customer_reference', cost_basis_available: false,
      inventory_status: 'known', inventory_remaining: 2, hotel_name: 'Rosewood Guangzhou',
      check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 1, retrieved_at: new Date().toISOString(),
      account_id: currentUser.id, conversation_id: assistantConversationId, scope: 'flybest-perks-quote',
      price_locked: true, customer_total_price: 3000, customer_average_price: 1500, channel_label: '高端权益价',
      perks: [
        '每日早餐', 'USD 100 酒店消费额度', '佣金 300', 'FlyBest 专属礼遇',
        '10% 返佣', 'Daily breakfast - commission', '净价权益', 'Virtuoso 礼遇',
      ],
    };
    try {
      aiDraft = null;
      startTravelQuote(entry);
      out.firstPrice = currentTravelQuoteView().ok ? currentTravelQuoteView().view.total : null;
      // Reopen the same stored quote entry and reopen the preview: the price
      // must stay the same server-locked total.
      startTravelQuote({ ...entry });
      const reopened = currentTravelQuoteView();
      out.reopenedPrice = reopened.ok ? reopened.view.total : null;
      out.reopenedPerks = reopened.ok ? reopened.view.perks : [];
      out.reopenedRoom = reopened.ok ? reopened.view.room_name : '';
      out.reopenedMeal = reopened.ok ? reopened.view.meal_plan : '';
      out.reopenedCancel = reopened.ok ? reopened.view.cancel_policy : '';
      byId('travelQuoteNote').value = '权益以酒店确认单为准';
      syncTravelQuoteFromForm();
      out.preview = byId('travelQuotePreview').innerText;
      out.plain = reopened.ok ? travelQuotePlainText(reopened.view) : '';
      const copied = [];
      copyAssistantText = async text => { copied.push(String(text)); return true; };
      byId('travelQuoteDialog').showModal();
      byId('travelQuoteDialog').querySelector('[data-copy-travel-quote]').click();
      await sleep(0);
      out.copy = copied[0] || '';
      let blob = null, download = '';
      URL.createObjectURL = value => { blob = value; return 'blob:flybest-quote-test'; };
      HTMLAnchorElement.prototype.click = function click() { download = this.download; };
      byId('travelQuoteDialog').querySelector('[data-export-travel-quote]').click();
      await sleep(0);
      out.exportText = blob ? await blob.text() : '';
      out.exportName = download;
      const drawn = [];
      CanvasRenderingContext2D.prototype.fillText = function fillText(text, ...rest) {
        if (this.canvas?.width === 1240) drawn.push(String(text));
        return saved.fillText.call(this, text, ...rest);
      };
      HTMLCanvasElement.prototype.toBlob = function toBlob(callback) { callback(new Blob(['synthetic-flybest-png'], { type: 'image/png' })); };
      blob = null; download = '';
      byId('travelQuoteDialog').querySelector('[data-download-travel-quote-image]').click();
      await sleep(20);
      out.imageText = drawn.join('\n');
      out.imageName = download;
      out.exportedAgainTotal = (() => {
        const view = currentTravelQuoteView();
        return view.ok ? view.view.total : null;
      })();
    } finally {
      copyAssistantText = saved.copy;
      URL.createObjectURL = saved.createUrl;
      HTMLAnchorElement.prototype.click = saved.anchorClick;
      HTMLCanvasElement.prototype.toBlob = saved.toBlob;
      CanvasRenderingContext2D.prototype.fillText = saved.fillText;
      travelQuote = saved.quote; aiDraft = saved.draft;
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteStatus').textContent = saved.quoteStatus; byId('travelQuoteStatus').className = saved.quoteStatusClass;
      priceInput.value = saved.price; priceInput.disabled = saved.priceDisabled; priceInput.readOnly = saved.priceReadOnly;
      byId('travelQuoteCurrency').value = saved.currency;
      byId('travelQuoteValidUntil').value = saved.validUntil; byId('travelQuoteNote').value = saved.note;
      byId('travelQuoteDialog')?.close();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  });
  assert.equal(flyBestCustomerQuote.firstPrice, 3000, 'the FlyBest customer quote total is the server-locked 3000');
  assert.equal(flyBestCustomerQuote.reopenedPrice, 3000, 'reopening the same quote must not apply +7% or any other markup again');
  assert.equal(flyBestCustomerQuote.exportedAgainTotal, 3000);
  assert.deepEqual(flyBestCustomerQuote.reopenedPerks, ['每日早餐', 'USD 100 酒店消费额度'], 'only cleaned perks remain');
  assert.equal(flyBestCustomerQuote.reopenedRoom, '房型信息待核实');
  assert.equal(flyBestCustomerQuote.reopenedMeal, '餐食以确认单为准');
  assert.equal(flyBestCustomerQuote.reopenedCancel, '取消条款以确认单为准');
  for (const [label, text] of [
    ['preview', flyBestCustomerQuote.preview], ['plain text', flyBestCustomerQuote.plain],
    ['copy', flyBestCustomerQuote.copy], ['export', flyBestCustomerQuote.exportText], ['image', flyBestCustomerQuote.imageText],
  ]) {
    assert.match(text, /权益/, `FlyBest ${label} must include a perks line`);
    assert.match(text, /USD 100 酒店消费额度/, `FlyBest ${label} must preserve the cleaned USD 100 hotel credit`);
    assert.match(text, /每日早餐/, `FlyBest ${label} must preserve the cleaned breakfast perk`);
    assert.match(text, /¥3,000/, `FlyBest ${label} must keep the 3000 customer total`);
    assert.match(text, /房型信息待核实/, `FlyBest ${label} must use the safe room placeholder`);
    for (const forbidden of ['佣金', 'commission', '10%', '返佣', '净价', '成本', '供应商', 'FlyBest', 'Virtuoso', 'Deluxe Room']) {
      assert.equal(text.includes(forbidden), false, `FlyBest ${label} must not expose ${forbidden}`);
    }
  }
  assert.match(flyBestCustomerQuote.exportName, /^customer-quote-\d{8}\.txt$/);
  assert.match(flyBestCustomerQuote.imageName, /^customer-quote-\d{8}\.png$/);
  console.log('Round 7 rework 02 browser: FlyBest customer quote preview/copy/export/image keep the cleaned USD 100 perk and 3000 total, hide commission/supplier text, and reopening does not markup twice');

  // Round 7 rework 03: LiteAPI multi-room customer quote (cost 2000 → sale
  // 2140, 535 per room/night) and the legacy RollingGo rate entry (unsafe
  // room/plan/bed/meal/cancel text) must both be safe in preview/copy/export/
  // image and must keep their server-locked customer total on reopen.
  const rework03QuoteCases = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const priceInput = byId('travelQuotePrice');
    const saved = {
      quote: travelQuote, draft: aiDraft, status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      quoteStatus: byId('travelQuoteStatus').textContent, quoteStatusClass: byId('travelQuoteStatus').className,
      copy: copyAssistantText, createUrl: URL.createObjectURL, anchorClick: HTMLAnchorElement.prototype.click,
      toBlob: HTMLCanvasElement.prototype.toBlob, fillText: CanvasRenderingContext2D.prototype.fillText,
      price: priceInput.value, priceDisabled: priceInput.disabled, priceReadOnly: priceInput.readOnly,
      currency: byId('travelQuoteCurrency').value, validUntil: byId('travelQuoteValidUntil').value, note: byId('travelQuoteNote').value,
    };
    const out = {};
    const dialog = byId('travelQuoteDialog');
    const copied = [];
    const drawn = [];
    let currentBlob = null;
    let downloadName = '';
    const inspectQuote = async entry => {
      aiDraft = null; travelQuote = null;
      if (dialog.open) dialog.close();
      startTravelQuote(entry);
      const first = currentTravelQuoteView();
      const record = {
        firstOk: first.ok,
        firstPrice: first.ok ? first.view.total : null,
        firstError: first.ok ? '' : first.error,
      };
      // Reopen the same stored plan. It is server-priced, so the total must
      // remain exactly the same and no second markup may appear.
      startTravelQuote({ ...entry });
      const reopened = currentTravelQuoteView();
      record.reopenedOk = reopened.ok;
      record.reopenedPrice = reopened.ok ? reopened.view.total : null;
      record.reopenedRoom = reopened.ok ? reopened.view.room_name : '';
      record.reopenedMeal = reopened.ok ? reopened.view.meal_plan : '';
      record.reopenedCancel = reopened.ok ? reopened.view.cancel_policy : '';
      record.plain = reopened.ok ? travelQuotePlainText(reopened.view) : '';
      byId('travelQuoteNote').value = '';
      syncTravelQuoteFromForm();
      record.preview = byId('travelQuotePreview').innerText;
      if (!dialog.open) dialog.showModal();
      copied.length = 0;
      dialog.querySelector('[data-copy-travel-quote]').click();
      await sleep(0);
      record.copy = copied[0] || '';
      let blob = null;
      downloadName = '';
      currentBlob = null;
      URL.createObjectURL = value => { blob = value; currentBlob = value; return 'blob:rework03-quote'; };
      HTMLAnchorElement.prototype.click = function click() { downloadName = this.download; };
      dialog.querySelector('[data-export-travel-quote]').click();
      await sleep(0);
      record.exportText = blob ? await blob.text() : '';
      record.exportName = downloadName;
      drawn.length = 0;
      currentBlob = null;
      downloadName = '';
      CanvasRenderingContext2D.prototype.fillText = function fillText(text, ...rest) {
        if (this.canvas?.width === 1240) drawn.push(String(text));
        return saved.fillText.call(this, text, ...rest);
      };
      HTMLCanvasElement.prototype.toBlob = function toBlob(callback) { callback(new Blob(['synthetic-rework03-png'], { type: 'image/png' })); };
      dialog.querySelector('[data-download-travel-quote-image]').click();
      await sleep(20);
      record.imageText = drawn.join('\n');
      record.imageName = downloadName;
      record.afterReopenPrice = (() => {
        const view = currentTravelQuoteView();
        return view.ok ? view.view.total : null;
      })();
      dialog.close();
      return record;
    };
    const liteapiEntry = {
      rate_plan_id: 'RP-LITEAPI-2ROOMS', room_name: 'Deluxe King Room', average_price: 535, currency: 'CNY',
      meal_plan: 'Breakfast Included', cancel_policy: '2027-03-14 前可免费取消', is_on_request: false,
      price_nature: 'customer_reference', cost_basis_available: false, inventory_status: 'known', inventory_remaining: 2,
      hotel_name: 'Rosewood Guangzhou', check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 2,
      retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: assistantConversationId,
      scope: 'liteapi-net-multiro-room', price_locked: true, customer_total_price: 2140, customer_average_price: 535,
      channel_label: '海外优惠价',
    };
    const legacyEntry = {
      rate_plan_id: 'RP-LEGACY-UNSAFE', room_name: 'Deluxe Room - Commission 10%', rate_plan_name: 'RollingGo B2B',
      average_price: 1000, currency: 'CNY', meal_plan: 'Breakfast - Commission 10%',
      cancel_policy: 'Free cancellation; FlyBest rate', is_on_request: false,
      price_nature: 'channel_cost_reference', cost_basis_available: true, inventory_status: 'known', inventory_remaining: 2,
      hotel_name: '示例酒店', check_in: '2027-03-15', check_out: '2027-03-16', nights: 1, rooms: 1,
      retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: assistantConversationId,
      scope: 'legacy-unsafe', customer_total_price: 1070, customer_average_price: 1070,
    };
    const conditionConflictEntry = {
      rate_plan_id: 'RP-LITEAPI-CONDITION-CONFLICT', room_name: '各房条件不同，待核实', average_price: 535, currency: 'CNY',
      meal_plan: '各房条件不同，待核实', cancel_policy: '各房条件不同，待核实', is_on_request: false,
      price_nature: 'customer_reference', cost_basis_available: false, inventory_status: 'known', inventory_remaining: 2,
      hotel_name: 'Rosewood Guangzhou', check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 2,
      retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: assistantConversationId,
      scope: 'liteapi-condition-conflict', price_locked: true, customer_total_price: 2140, customer_average_price: 535,
      channel_label: '海外优惠价',
    };
    const cancelLadderConflictEntry = {
      rate_plan_id: 'RP-LITEAPI-CANCEL-LADDER-CONFLICT', room_name: 'Deluxe King Room', average_price: 535, currency: 'CNY',
      meal_plan: 'Breakfast for 2', cancel_policy: '各房条件不同，待核实', is_on_request: false,
      price_nature: 'customer_reference', cost_basis_available: false, inventory_status: 'known', inventory_remaining: 2,
      hotel_name: 'Rosewood Guangzhou', check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 2,
      retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: assistantConversationId,
      scope: 'liteapi-cancel-ladder-conflict', price_locked: true, customer_total_price: 2140, customer_average_price: 535,
      channel_label: '海外优惠价',
    };
    const longPolicyEntry = {
      rate_plan_id: 'RP-LITEAPI-LONG-POLICY', room_name: 'Deluxe King Room', average_price: 535, currency: 'CNY',
      meal_plan: 'Breakfast for 2', cancel_policy: '2027-01-10 18:00 前 取消扣费 CNY0；2027-01-12 18:00 前 取消扣费 CNY200；还有 1 档取消条款待查看',
      is_on_request: false,
      price_nature: 'customer_reference', cost_basis_available: false, inventory_status: 'known', inventory_remaining: 2,
      hotel_name: 'Rosewood Guangzhou', check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 2,
      retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: assistantConversationId,
      scope: 'liteapi-long-cancellation-policy', price_locked: true, customer_total_price: 2140, customer_average_price: 535,
      channel_label: '海外优惠价',
    };
    try {
      copyAssistantText = async text => { copied.push(String(text)); return true; };
      out.liteapi = await inspectQuote(liteapiEntry);
      out.legacy = await inspectQuote(legacyEntry);
      out.conditionConflict = await inspectQuote(conditionConflictEntry);
      out.cancelLadderConflict = await inspectQuote(cancelLadderConflictEntry);
      out.longPolicy = await inspectQuote(longPolicyEntry);

      // Old customer-safe legacy rate history: the client-side normalizer must
      // also clean it before the existing card renderer sees it.
      const legacyHistory = {
        kind: 'hotel_rate_plans', provider: 'rollinggo', live: true, retrieved_at: new Date().toISOString(),
        hotel_id: '900001', hotel_name: '示例酒店', booking_disabled: true, customer_pricing: true, customer_sanitized: true,
        channel_id: 'rollinggo', channel_label: '奢隐主渠道', check_in: '2027-03-15', check_out: '2027-03-16', nights: 1, rooms: 1,
        guests: 2, children: 0, child_ages: [],
        rates: [{
          rate_plan_id: 'RP-HISTORY-UNSAFE', room_name: 'Deluxe Room - Commission 10%', rate_plan_name: 'RollingGo B2B',
          bed_type: 'King - Net Rate', meal_plan: 'Breakfast - Commission 10%', cancel_policy: 'Free cancellation; FlyBest rate',
          average_price: 1070, currency: 'CNY', price_nature: 'customer_reference', cost_basis_available: false,
          inventory_status: 'unknown', inventory_remaining: null, is_on_request: null,
          customer_total_price: 1070, customer_average_price: 1070,
        }],
      };
      const host = document.createElement('div');
      host.id = 'rework03-legacy-rate-history';
      document.body.appendChild(host);
      host.innerHTML = renderAssistantTravelResults([legacyHistory]);
      out.legacyHistoryHtml = host.innerHTML;
      out.legacyHistoryText = host.innerText;
      host.remove();
    } finally {
      copyAssistantText = saved.copy;
      URL.createObjectURL = saved.createUrl;
      HTMLAnchorElement.prototype.click = saved.anchorClick;
      HTMLCanvasElement.prototype.toBlob = saved.toBlob;
      CanvasRenderingContext2D.prototype.fillText = saved.fillText;
      travelQuote = saved.quote; aiDraft = saved.draft;
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteStatus').textContent = saved.quoteStatus; byId('travelQuoteStatus').className = saved.quoteStatusClass;
      priceInput.value = saved.price; priceInput.disabled = saved.priceDisabled; priceInput.readOnly = saved.priceReadOnly;
      byId('travelQuoteCurrency').value = saved.currency;
      byId('travelQuoteValidUntil').value = saved.validUntil; byId('travelQuoteNote').value = saved.note;
      if (dialog.open) dialog.close();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  });
  assert.equal(rework03QuoteCases.liteapi.firstOk, true, rework03QuoteCases.liteapi.firstError);
  assert.equal(rework03QuoteCases.liteapi.reopenedOk, true);
  assert.equal(rework03QuoteCases.liteapi.firstPrice, 2140);
  assert.equal(rework03QuoteCases.liteapi.reopenedPrice, 2140, 'reopening the LiteAPI multi-room quote must not mark up twice');
  assert.equal(rework03QuoteCases.liteapi.afterReopenPrice, 2140);
  assert.equal(rework03QuoteCases.liteapi.reopenedRoom, 'Deluxe King Room');
  for (const [label, text] of [
    ['preview', rework03QuoteCases.liteapi.preview], ['plain text', rework03QuoteCases.liteapi.plain],
    ['copy', rework03QuoteCases.liteapi.copy], ['export', rework03QuoteCases.liteapi.exportText], ['image', rework03QuoteCases.liteapi.imageText],
  ]) {
    assert.match(text, /¥2,140/, `LiteAPI multi-room ${label} must show the 2140 customer total`);
    for (const forbidden of ['佣金', 'commission', '成本', '供应商', '佣金未提供', '¥2,000', '2,000', '含佣']) {
      assert.equal(text.includes(forbidden), false, `LiteAPI multi-room ${label} must not expose ${forbidden}`);
    }
  }
  assert.match(rework03QuoteCases.liteapi.plain, /2 晚 · 2 间/);
  assert.match(rework03QuoteCases.liteapi.exportName, /^customer-quote-\d{8}\.txt$/);
  assert.match(rework03QuoteCases.liteapi.imageName, /^customer-quote-\d{8}\.png$/);

  assert.equal(rework03QuoteCases.legacy.firstOk, true, rework03QuoteCases.legacy.firstError);
  assert.equal(rework03QuoteCases.legacy.reopenedOk, true);
  assert.equal(rework03QuoteCases.legacy.firstPrice, 1070);
  assert.equal(rework03QuoteCases.legacy.reopenedPrice, 1070, 'reopening the legacy quote must not apply +7% again');
  assert.equal(rework03QuoteCases.legacy.afterReopenPrice, 1070);
  assert.equal(rework03QuoteCases.legacy.reopenedRoom, '房型信息待核实');
  assert.equal(rework03QuoteCases.legacy.reopenedMeal, '餐食以确认单为准');
  assert.equal(rework03QuoteCases.legacy.reopenedCancel, '取消条款以确认单为准');
  for (const [label, text] of [
    ['preview', rework03QuoteCases.legacy.preview], ['plain text', rework03QuoteCases.legacy.plain],
    ['copy', rework03QuoteCases.legacy.copy], ['export', rework03QuoteCases.legacy.exportText], ['image', rework03QuoteCases.legacy.imageText],
  ]) {
    assert.match(text, /房型信息待核实/, `legacy ${label} must show the safe room placeholder`);
    assert.match(text, /餐食以确认单为准/, `legacy ${label} must show the safe meal placeholder`);
    assert.match(text, /取消条款以确认单为准/, `legacy ${label} must show the safe cancellation placeholder`);
    assert.match(text, /¥1,070/, `legacy ${label} must keep the 1070 customer total`);
    for (const forbidden of ['Deluxe Room', 'Commission', 'RollingGo', 'B2B', 'King - Net Rate', 'Breakfast - Commission', 'FlyBest', '10%', '佣金', '1144.9', '1,144.9']) {
      assert.equal(text.includes(forbidden), false, `legacy ${label} must not expose ${forbidden}`);
    }
  }
  assert.match(rework03QuoteCases.legacy.preview, /奢隐/);
  assert.match(rework03QuoteCases.legacy.imageText, /奢隐/);
  const legacyHistoryText = rework03QuoteCases.legacyHistoryText;
  assert.match(legacyHistoryText, /房型信息待核实/);
  assert.match(legacyHistoryText, /床型待核实/);
  assert.match(legacyHistoryText, /餐食以确认单为准/);
  assert.match(legacyHistoryText, /取消条款以确认单为准/);
  assert.match(legacyHistoryText, /奢隐/);
  for (const forbidden of ['Deluxe Room', 'Commission', 'RollingGo', 'B2B', 'King - Net Rate', 'Breakfast - Commission', 'FlyBest', '10%', '佣金未提供']) {
    assert.equal(rework03QuoteCases.legacyHistoryHtml.includes(forbidden), false, `legacy customer history must not expose ${forbidden}`);
  }

  assert.equal(rework03QuoteCases.conditionConflict.firstOk, true, rework03QuoteCases.conditionConflict.firstError);
  assert.equal(rework03QuoteCases.conditionConflict.reopenedPrice, 2140);
  assert.equal(rework03QuoteCases.conditionConflict.afterReopenPrice, 2140);
  assert.equal(rework03QuoteCases.conditionConflict.reopenedRoom, '各房条件不同，待核实');
  assert.equal(rework03QuoteCases.conditionConflict.reopenedMeal, '各房条件不同，待核实');
  assert.equal(rework03QuoteCases.conditionConflict.reopenedCancel, '各房条件不同，待核实');
  for (const [label, text] of [
    ['preview', rework03QuoteCases.conditionConflict.preview], ['plain text', rework03QuoteCases.conditionConflict.plain],
    ['copy', rework03QuoteCases.conditionConflict.copy], ['export', rework03QuoteCases.conditionConflict.exportText], ['image', rework03QuoteCases.conditionConflict.imageText],
  ]) {
    assert.ok((text.match(/各房条件不同，待核实/g) || []).length >= 3, `multi-room condition-conflict ${label} must show room/meal/cancellation markers`);
    assert.match(text, /¥2,140/, `multi-room condition-conflict ${label} must keep the 2140 total`);
    for (const forbidden of ['Standard', 'Breakfast for 2', 'No breakfast', '2027-01-16', '2027-01-15', '佣金', '成本', '供应商']) {
      assert.equal(text.includes(forbidden), false, `multi-room condition-conflict ${label} must not promise first-room conditions or internal values: ${forbidden}`);
    }
  }

  // Rework 05: cancellation ladders are compared beyond the two shown tiers.
  // The customer quote material must show the pending marker, keep the
  // common room/meal and never promise the first room's tiers.
  assert.equal(rework03QuoteCases.cancelLadderConflict.firstOk, true, rework03QuoteCases.cancelLadderConflict.firstError);
  assert.equal(rework03QuoteCases.cancelLadderConflict.reopenedPrice, 2140);
  assert.equal(rework03QuoteCases.cancelLadderConflict.afterReopenPrice, 2140);
  assert.equal(rework03QuoteCases.cancelLadderConflict.reopenedRoom, 'Deluxe King Room');
  assert.equal(rework03QuoteCases.cancelLadderConflict.reopenedMeal, 'Breakfast for 2');
  assert.equal(rework03QuoteCases.cancelLadderConflict.reopenedCancel, '各房条件不同，待核实');
  for (const [label, text] of [
    ['preview', rework03QuoteCases.cancelLadderConflict.preview], ['plain text', rework03QuoteCases.cancelLadderConflict.plain],
    ['copy', rework03QuoteCases.cancelLadderConflict.copy], ['export', rework03QuoteCases.cancelLadderConflict.exportText], ['image', rework03QuoteCases.cancelLadderConflict.imageText],
  ]) {
    assert.match(text, /各房条件不同，待核实/, `cancellation-ladder conflict ${label} must show the pending marker`);
    assert.match(text, /Deluxe King Room/, `cancellation-ladder conflict ${label} must keep the common room`);
    assert.match(text, /Breakfast for 2/, `cancellation-ladder conflict ${label} must keep the common meal`);
    assert.match(text, /¥2,140/, `cancellation-ladder conflict ${label} must keep the 2140 total`);
    for (const forbidden of ['2027-01-10', '2027-01-12', '2027-01-15', '取消扣费', '可免费取消', '佣金', '成本', '供应商']) {
      assert.equal(text.includes(forbidden), false, `cancellation-ladder conflict ${label} must not promise the first room's tier or internal values: ${forbidden}`);
    }
  }

  // A long identical policy must keep the shared two-row summary and state
  // that one more tier awaits review instead of presenting itself as the
  // complete cancellation policy.
  assert.equal(rework03QuoteCases.longPolicy.firstOk, true, rework03QuoteCases.longPolicy.firstError);
  assert.equal(rework03QuoteCases.longPolicy.reopenedPrice, 2140);
  assert.equal(rework03QuoteCases.longPolicy.afterReopenPrice, 2140);
  assert.equal(rework03QuoteCases.longPolicy.reopenedCancel.includes('还有 1 档取消条款待查看'), true);
  for (const [label, text] of [
    ['preview', rework03QuoteCases.longPolicy.preview], ['plain text', rework03QuoteCases.longPolicy.plain],
    ['copy', rework03QuoteCases.longPolicy.copy], ['export', rework03QuoteCases.longPolicy.exportText], ['image', rework03QuoteCases.longPolicy.imageText],
  ]) {
    assert.match(text, /还有 1 档取消条款待查看/, `long policy ${label} must say more cancellation tiers exist`);
    assert.match(text, /2027-01-10 18:00/, `long policy ${label} must show the first tier`);
    assert.match(text, /2027-01-12 18:00/, `long policy ${label} must show the second tier`);
    assert.match(text, /¥2,140/, `long policy ${label} must keep the 2140 total`);
    assert.equal(text.includes('2027-01-15 18:00'), false, `long policy ${label} must not claim the summarized third tier is fully displayed`);
    assert.equal(text.includes('各房条件不同，待核实'), false, `long policy ${label} is identical across rooms, not a conflict`);
  }
  console.log('Round 7 rework 03/04 browser: LiteAPI 2-room quote (2140, 535/room/night), condition-conflict markers on room/meal/cancel, and legacy RollingGo quote keep server prices and stay safe on reopen/copy/export/image');
  console.log('Round 7 rework 05 browser: cancellation-ladder conflicts show the pending marker on room/meal-complete quotes and identical long policies show the pending-tier note in preview/copy/export/image');

  const r6a = await page.evaluate(async ({ customerResult, rawResult, rawMultiResult, legacyResult }) => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      quote: travelQuote, draft: aiDraft, selection: new Map(travelCompareSelection), conversationId: assistantConversationId,
      status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      quoteStatus: byId('travelQuoteStatus').textContent, quoteStatusClass: byId('travelQuoteStatus').className,
      price: byId('travelQuotePrice').value, currency: byId('travelQuoteCurrency').value, validUntil: byId('travelQuoteValidUntil').value, note: byId('travelQuoteNote').value,
    };
    const out = {};
    const container = document.createElement('div');
    container.id = 'round6-a-cost-fixture';
    document.body.appendChild(container);
    const runCase = async (result, price) => {
      aiDraft = null; travelQuote = null; travelCompareSelection.clear();
      const dialog = byId('travelQuoteDialog'); if (dialog.open) dialog.close();
      container.innerHTML = renderAssistantTravelResults([result]);
      const compare = container.querySelector('[data-compare-travel-rate]');
      if (!compare) return { missingCompare: true };
      compare.click(); await sleep(0);
      const payload = JSON.parse(compare.dataset.comparePayload || '{}');
      container.querySelector('[data-open-travel-quote]')?.click(); await sleep(0);
      if (travelQuote) {
        byId('travelQuotePrice').value = String(price);
        byId('travelQuotePrice').dispatchEvent(new Event('input', { bubbles: true }));
      }
      const current = currentTravelQuoteView();
      const preview = byId('travelQuotePreview').innerText;
      const planBefore = travelQuote?.plan ? { ...travelQuote.plan } : null;
      await createOrderDraftFromTravelQuote(); await sleep(0);
      const draft = aiDraft ? {
        gmv: aiDraft.data?.order?.gmv ?? null, cost: aiDraft.data?.order?.cost ?? null, id: aiDraft.id ?? null,
      } : null;
      const snapshot = {
        dialogOpen: byId('travelQuoteDialog').open, payload, planBefore, viewOk: current.ok, costKnown: current.costKnown,
        inventoryKnown: current.inventoryKnown, preview, draft, status: byId('aiAccountingStatus').textContent, quoteStatus: byId('travelQuoteStatus').textContent,
      };
      if (dialog.open) dialog.close();
      aiDraft = null; travelQuote = null; travelCompareSelection.clear();
      return snapshot;
    };
    try {
      // A customer-priced result is safe to display but must not render the
      // internal comparison/quote controls in the reworked isolation model.
      const customerContainer = document.createElement('div');
      customerContainer.innerHTML = renderAssistantTravelResults([customerResult]);
      out.customerHidden = {
        compare: Boolean(customerContainer.querySelector('.travel-channel-compare')),
        compareButtons: customerContainer.querySelectorAll('[data-compare-travel-rate]').length,
        quoteButtons: customerContainer.querySelectorAll('[data-open-travel-quote]').length,
        internalCommission: customerContainer.textContent.includes('预计佣金'),
        internalChannelLabel: customerContainer.textContent.includes('奢隐主渠道'),
      };
      customerContainer.remove();
      out.legacy = await runCase(legacyResult, 1500);
      out.raw = await runCase(rawResult, 1500);
      out.rawMulti = await runCase(rawMultiResult, 9000);
    } finally {
      container.remove(); travelQuote = saved.quote; aiDraft = saved.draft;
      travelCompareSelection.clear(); for (const [key, value] of saved.selection) travelCompareSelection.set(key, value);
      assistantConversationId = saved.conversationId;
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteStatus').textContent = saved.quoteStatus; byId('travelQuoteStatus').className = saved.quoteStatusClass;
      byId('travelQuotePrice').value = saved.price; byId('travelQuoteCurrency').value = saved.currency;
      byId('travelQuoteValidUntil').value = saved.validUntil; byId('travelQuoteNote').value = saved.note;
      byId('travelQuoteDialog')?.close();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  }, { customerResult: reworkCustomerPricedResult, rawResult: reworkRawPricedResult, rawMultiResult: reworkRawMultiResult, legacyResult: reworkLegacyPricedResult });

  assert.equal(r6a.customerHidden.compare, false, 'A: customer-priced results must not render the internal comparison table');
  assert.equal(r6a.customerHidden.compareButtons, 0);
  assert.equal(r6a.customerHidden.quoteButtons, 0, 'A: customer results do not expose employee customer-quote controls');
  assert.equal(r6a.customerHidden.internalCommission, false);
  assert.equal(r6a.customerHidden.internalChannelLabel, false);
  assert.equal(r6a.legacy.draft, null, 'A: a historical plan without a price-source marker must fail closed');
  assert.match(r6a.legacy.quoteStatus + r6a.legacy.status, /价格来源|渠道成本|参考价|核实/);
  assert.equal(r6a.raw.draft?.cost, 1000, 'A: a permissioned channel-cost reference still produces the raw 1000 cost');
  assert.equal(r6a.raw.draft?.gmv, 1070, 'A: a raw employee customer quote uses the server +7% total, not the manual input');
  assert.equal(r6a.raw.draft?.id, null, 'A: creating a quote draft must still not save it');
  assert.equal(r6a.rawMulti.draft?.cost, 6000, 'A: raw channel cost must multiply by nights and rooms');
  assert.equal(r6a.rawMulti.draft?.gmv, 6420, 'A: multi-room/night customer quote uses the server total');
  console.log('A rework: customer 1.07x reference is preserved but blocked from cost; legacy missing source fails closed; raw 1000 cost and multi-room/night cost remain correct');

  const r6b = await page.evaluate(async ({ rawResult }) => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const withTimeout = (promise, label, ms = 3000) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`B timeout: ${label}`)), ms))]);
    const saved = {
      conversations: assistantConversations, conversationId: assistantConversationId, messages: assistantMessages, context: assistantContext,
      pending: assistantPendingAction, materials: assistantMaterials, workspace: assistantWorkspaceAvailable, activeView, from: supabaseClient.from,
      confirm: window.confirm, quote: travelQuote, draft: aiDraft, selection: new Map(travelCompareSelection), user: currentUser, epoch: sessionEpoch,
      status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      quoteStatus: byId('travelQuoteStatus').textContent, quoteStatusClass: byId('travelQuoteStatus').className,
      cache: new Map(assistantConversationCache), composer: new Map(assistantComposerDrafts),
    };
    const conversationA = { id: 'life-A', title: '方案 A', status: 'active', summary: '' };
    const conversationB = { id: 'life-B', title: '方案 B', status: 'active', summary: '' };
    const messageA = [{ id: 'life-a-msg', role: 'user', content: 'A 旧消息', metadata: {}, created_at: '2027-01-01T00:00:00Z' }];
    const messageB = [{ id: 'life-b-msg', role: 'user', content: 'B 保留消息', metadata: {}, created_at: '2027-01-01T00:00:00Z' }];
    const state = { clearCalls: [], deferred: [], discardCalls: [] };
    const rowsFor = conversationId => conversationId === 'life-B' ? messageB : conversationId === 'life-A' ? messageA : [];
    const from = table => {
      const q = { table, conversationId: '', operation: 'select', filters: {} };
      const chain = {
        select() { return chain; },
        eq(column, value) { q.filters[column] = value; if (column === 'conversation_id') q.conversationId = value; return chain; },
        order() { return chain; }, lt() { return chain; }, gt() { return chain; }, range() { return chain; },
        in() { return Promise.resolve({ data: [], error: null }); },
        limit() { return table === 'assistant_messages' ? Promise.resolve({ data: rowsFor(q.conversationId).slice(), error: null }) : chain; },
        maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        single() { return Promise.resolve({ data: null, error: null }); },
        insert() { return Promise.resolve({ data: null, error: null }); },
        upsert() { return Promise.resolve({ data: null, error: null }); },
        delete() { q.operation = 'delete'; return chain; },
        update() { q.operation = 'update'; return chain; },
        then(resolve, reject) {
          if (q.operation === 'delete' || q.operation === 'update') {
            state.clearCalls.push({ table, operation: q.operation, filters: { ...q.filters } });
            if (table === 'order_intake_drafts') state.discardCalls.push({ ...q.filters });
            if (table === 'assistant_messages') return new Promise(done => state.deferred.push(() => done({ data: null, error: null }))).then(resolve, reject);
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: table === 'assistant_messages' ? rowsFor(q.conversationId).slice() : [], error: null }).then(resolve, reject);
        },
      };
      return chain;
    };
    const basePlan = {
      rate_plan_id: 'RP-LIFE-A', room_name: '双卧套房', average_price: 1200, currency: 'CNY', meal_plan: '含双早', cancel_policy: '不可取消',
      customer_total_price: 1284, customer_average_price: 1284,
      is_on_request: false, price_nature: 'channel_cost_reference', cost_basis_available: true, inventory_status: 'known', inventory_remaining: 5,
      hotel_id: 'LIFE-H', hotel_name: '方案酒店', check_in: '2027-03-11', check_out: '2027-03-12', nights: 1, rooms: 1,
      retrieved_at: '2027-01-01T02:00:00.000Z', account_id: saved.user.id, scope: 'life',
    };
    const entry = (conversationId, ratePlanId, hotelName) => ({ ...basePlan, rate_plan_id: ratePlanId, conversation_id: conversationId, hotel_name: hotelName });
    const out = {};
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      showView('ai'); currentUser = saved.user; sessionEpoch = saved.epoch; window.confirm = () => true;
      assistantConversations = [conversationA, conversationB]; assistantWorkspaceAvailable = true;
      assistantConversationId = 'life-A'; assistantMessages = messageA.slice(); assistantContext = {}; assistantPendingAction = null; assistantMaterials = [];
      travelCompareSelection.clear();
      const aEntry = entry('life-A', 'RP-LIFE-A', 'A 酒店');
      const bEntry = entry('life-B', 'RP-LIFE-B', 'B 酒店');
      travelCompareSelection.set('life-key-A', aEntry);
      travelCompareSelection.set('life-key-B', bEntry);
      supabaseClient.from = from;
      if (byId('travelQuoteDialog').open) byId('travelQuoteDialog').close();
      travelQuote = null; aiDraft = null;
      openTravelQuoteDialog(); await sleep(0);
      out.before = {
        size: travelCompareSelection.size, quotePlan: travelQuote?.plan?.rate_plan_id || null, dialogOpen: byId('travelQuoteDialog').open,
      };
      const clearA = clearAssistantConversation();
      await sleep(0);
      await withTimeout(switchAssistantConversation('life-B'), 'switch B');
      if (byId('travelQuoteDialog').open) byId('travelQuoteDialog').close();
      travelQuote = null;
      openTravelQuoteDialog(); await sleep(0);
      out.beforeClearResolves = { quotePlan: travelQuote?.plan?.rate_plan_id || null, dialogOpen: byId('travelQuoteDialog').open, size: travelCompareSelection.size };
      for (const release of state.deferred.splice(0)) release();
      await withTimeout(clearA, 'clear A'); await sleep(20);
      out.after = {
        active: assistantConversationId, messages: assistantMessages.map(message => message.content),
        cacheB: assistantConversationCache.get(assistantCacheKey(currentUser.id, 'life-B'))?.messages?.map(message => message.content) || [],
        keys: [...travelCompareSelection.keys()], quotePlan: travelQuote?.plan?.rate_plan_id || null, quoteConversation: travelQuote?.plan?.conversation_id || '',
        dialogOpen: byId('travelQuoteDialog').open, discardCalls: state.discardCalls.map(call => call.conversation_id),
      };
      if (byId('travelQuoteDialog').open) byId('travelQuoteDialog').close();
      travelQuote = null;
      await withTimeout(switchAssistantConversation('life-A'), 'switch A');
      assistantMessages = [];
      container.innerHTML = renderAssistantTravelResults([rawResult]);
      const compare = container.querySelector('[data-compare-travel-rate]');
      out.afterReturnA = {
        selectedForA: [...travelCompareSelection.values()].filter(item => item.conversation_id === 'life-A').length,
        pressed: compare?.getAttribute('aria-pressed') || '', label: compare?.textContent || '', messages: assistantMessages.map(message => message.content),
      };
      openTravelQuoteDialog(); await sleep(0);
      out.afterReturnA.quotePlan = travelQuote?.plan?.rate_plan_id || null;
      out.afterReturnA.dialogOpen = byId('travelQuoteDialog').open;
      out.afterReturnA.status = byId('aiAccountingStatus').textContent;
    } finally {
      currentUser = saved.user; sessionEpoch = saved.epoch; window.confirm = saved.confirm; supabaseClient.from = saved.from;
      assistantConversations = saved.conversations; assistantConversationId = saved.conversationId; assistantMessages = saved.messages;
      assistantContext = saved.context; assistantPendingAction = saved.pending; assistantMaterials = saved.materials; assistantWorkspaceAvailable = saved.workspace;
      travelCompareSelection.clear(); for (const [key, value] of saved.selection) travelCompareSelection.set(key, value);
      travelQuote = saved.quote; aiDraft = saved.draft;
      assistantConversationCache.clear(); for (const [key, value] of saved.cache) assistantConversationCache.set(key, value);
      assistantComposerDrafts.clear(); for (const [key, value] of saved.composer) assistantComposerDrafts.set(key, value);
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteStatus').textContent = saved.quoteStatus; byId('travelQuoteStatus').className = saved.quoteStatusClass;
      byId('travelQuoteDialog')?.close(); container.remove();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
      renderAssistantConversation(); renderAssistantConversationHistory(); showView(saved.activeView);
    }
    return out;
  }, { rawResult: reworkRawPricedResult });

  assert.equal(r6b.before.quotePlan, 'RP-LIFE-A');
  assert.equal(r6b.beforeClearResolves.quotePlan, 'RP-LIFE-B', 'B: opening B while A clear is pending must quote B');
  assert.deepEqual(r6b.after.keys, ['life-key-B'], 'B: clearing A must remove only A comparison entries');
  assert.equal(r6b.after.quotePlan, 'RP-LIFE-B', 'B: A cleanup must not clear B quote state');
  assert.equal(r6b.after.quoteConversation, 'life-B');
  assert.equal(r6b.after.dialogOpen, true, 'B: the open B quote dialog must remain open');
  assert.deepEqual(r6b.after.messages, ['B 保留消息'], 'B: clearing A must preserve B messages');
  assert.deepEqual(r6b.after.cacheB, ['B 保留消息']);
  assert.deepEqual(r6b.after.discardCalls, ['life-A'], 'B: clear still discards only A pending drafts');
  assert.equal(r6b.afterReturnA.selectedForA, 0, 'B: A selection must stay cleared after returning to A');
  assert.equal(r6b.afterReturnA.pressed, 'false', 'B: a fresh result in cleared A must render as not selected');
  assert.doesNotMatch(r6b.afterReturnA.label, /已加入比较/);
  assert.equal(r6b.afterReturnA.dialogOpen, false, 'B: an old A plan must not be quotable after clear');
  assert.match(r6b.afterReturnA.status, /没有已选择的报价方案/);
  assert.deepEqual(r6b.afterReturnA.messages, [], 'B: returning to cleared A must not restore old messages');
  console.log('B rework: clearing A removes A comparison/quote state, preserves B quote/messages, and old A plans cannot reappear');

  const r6bStock = await page.evaluate(async ({ stockResult, requestUnknownResult }) => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      quote: travelQuote, draft: aiDraft, selection: new Map(travelCompareSelection), conversationId: assistantConversationId,
      status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      quoteStatus: byId('travelQuoteStatus').textContent, quoteStatusClass: byId('travelQuoteStatus').className,
      copy: copyAssistantText, createUrl: URL.createObjectURL, anchorClick: HTMLAnchorElement.prototype.click,
      toBlob: HTMLCanvasElement.prototype.toBlob, fillText: CanvasRenderingContext2D.prototype.fillText,
      price: byId('travelQuotePrice').value, currency: byId('travelQuoteCurrency').value, validUntil: byId('travelQuoteValidUntil').value, note: byId('travelQuoteNote').value,
    };
    const out = {};
    const container = document.createElement('div');
    document.body.appendChild(container);
    const openCase = async result => {
      aiDraft = null; travelQuote = null; travelCompareSelection.clear();
      if (byId('travelQuoteDialog').open) byId('travelQuoteDialog').close();
      container.innerHTML = renderAssistantTravelResults([result]);
      container.querySelector('[data-compare-travel-rate]')?.click(); await sleep(0);
      container.querySelector('[data-open-travel-quote]')?.click(); await sleep(0);
      byId('travelQuotePrice').value = '1500';
      byId('travelQuotePrice').dispatchEvent(new Event('input', { bubbles: true }));
    };
    try {
      await openCase(stockResult);
      const stockView = currentTravelQuoteView();
      out.stock = {
        viewOk: stockView.ok, inventoryKnown: stockView.inventoryKnown, onRequestConfirmed: stockView.onRequestConfirmed,
        preview: byId('travelQuotePreview').innerText, plain: stockView.ok ? travelQuotePlainText(stockView.view) : '',
      };
      const copied = [];
      copyAssistantText = async text => { copied.push(String(text)); return true; };
      byId('travelQuoteDialog').querySelector('[data-copy-travel-quote]').click(); await sleep(0);
      out.stock.copy = copied[0] || '';
      let blob = null, download = '';
      URL.createObjectURL = value => { blob = value; return 'blob:stock-quote-test'; };
      HTMLAnchorElement.prototype.click = function click() { download = this.download; };
      byId('travelQuoteDialog').querySelector('[data-export-travel-quote]').click(); await sleep(0);
      out.stock.exportText = blob ? await blob.text() : '';
      out.stock.exportName = download;
      const drawn = [];
      CanvasRenderingContext2D.prototype.fillText = function fillText(text, ...rest) {
        if (this.canvas?.width === 1240) drawn.push(String(text));
        return saved.fillText.call(this, text, ...rest);
      };
      HTMLCanvasElement.prototype.toBlob = function toBlob(callback) { callback(new Blob(['synthetic-stock-png'], { type: 'image/png' })); };
      blob = null; download = '';
      byId('travelQuoteDialog').querySelector('[data-download-travel-quote-image]').click(); await sleep(20);
      out.stock.imageText = drawn.join('\n');
      out.stock.imageName = download;
      out.stock.imageBlobType = blob?.type || '';
      await createOrderDraftFromTravelQuote(); await sleep(0);
      out.stock.draft = aiDraft ? { cost: aiDraft.data?.order?.cost ?? null, gmv: aiDraft.data?.order?.gmv ?? null } : null;
      out.stock.status = byId('aiAccountingStatus').textContent;

      await openCase(requestUnknownResult);
      const requestView = currentTravelQuoteView();
      out.requestUnknown = {
        viewOk: requestView.ok, onRequestKnown: requestView.onRequestKnown, onRequestConfirmed: requestView.onRequestConfirmed,
        preview: byId('travelQuotePreview').innerText, plain: requestView.ok ? travelQuotePlainText(requestView.view) : '',
      };
      await createOrderDraftFromTravelQuote(); await sleep(0);
      out.requestUnknown.draft = aiDraft ? { cost: aiDraft.data?.order?.cost ?? null } : null;
      out.requestUnknown.status = byId('aiAccountingStatus').textContent;
    } finally {
      copyAssistantText = saved.copy; URL.createObjectURL = saved.createUrl; HTMLAnchorElement.prototype.click = saved.anchorClick;
      HTMLCanvasElement.prototype.toBlob = saved.toBlob; CanvasRenderingContext2D.prototype.fillText = saved.fillText;
      travelQuote = saved.quote; aiDraft = saved.draft; travelCompareSelection.clear(); for (const [key, value] of saved.selection) travelCompareSelection.set(key, value);
      assistantConversationId = saved.conversationId;
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteStatus').textContent = saved.quoteStatus; byId('travelQuoteStatus').className = saved.quoteStatusClass;
      byId('travelQuotePrice').value = saved.price; byId('travelQuoteCurrency').value = saved.currency;
      byId('travelQuoteValidUntil').value = saved.validUntil; byId('travelQuoteNote').value = saved.note;
      byId('travelQuoteDialog')?.close(); container.remove();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  }, { stockResult: reworkStockUnknownResult, requestUnknownResult: reworkRequestUnknownResult });

  assert.equal(r6bStock.stock.viewOk, true, 'B: valid pricing can still be presented when stock is unknown');
  assert.equal(r6bStock.stock.inventoryKnown, false);
  assert.equal(r6bStock.stock.onRequestConfirmed, true, 'B: explicit is_on_request=false is preserved, separately from stock');
  assert.match(r6bStock.stock.preview, /库存未确认/, 'B: unknown inventory must show in the preview');
  assert.match(r6bStock.stock.plain, /库存未确认/, 'B: unknown inventory must show in plain text');
  assert.match(r6bStock.stock.copy, /库存未确认/, 'B: unknown inventory must survive customer copy');
  assert.match(r6bStock.stock.exportText, /库存未确认/, 'B: unknown inventory must survive text export');
  assert.match(r6bStock.stock.imageText, /库存未确认/, 'B: unknown inventory must be drawn into the customer image');
  assert.match(r6bStock.stock.exportName, /^customer-quote-\d{8}\.txt$/);
  assert.match(r6bStock.stock.imageName, /^customer-quote-\d{8}\.png$/);
  assert.equal(r6bStock.stock.imageBlobType, 'image/png');
  assert.equal(r6bStock.stock.draft, null, 'B: unknown stock must not create an order draft');
  assert.match(r6bStock.stock.status, /库存未确认/, 'B: draft refusal must identify unknown stock');
  assert.equal(r6bStock.requestUnknown.viewOk, true);
  assert.equal(r6bStock.requestUnknown.onRequestConfirmed, false, 'B: a missing is_on_request must never be treated as false');
  assert.match(r6bStock.requestUnknown.preview, /是否需人工确认尚未返回/, 'B: missing manual-confirmation state must be disclosed');
  assert.match(r6bStock.requestUnknown.plain, /是否需人工确认尚未返回/);
  assert.equal(r6bStock.requestUnknown.draft, null, 'B: unknown manual-confirmation state must not create an order draft');
  assert.match(r6bStock.requestUnknown.status, /人工确认/, 'B: draft refusal must identify the missing manual-confirmation state');
  console.log('B rework: unknown stock is disclosed in preview/copy/export/image and blocks drafts; explicit false is not inferred from missing is_on_request');

  const r6Permissions = await page.evaluate(async ({ rawResult, customerResult }) => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      profile: currentProfile, features: new Set(currentFeatures), quote: travelQuote, draft: aiDraft, selection: new Map(travelCompareSelection),
      conversationId: assistantConversationId, status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      quoteStatus: byId('travelQuoteStatus').textContent, quoteStatusClass: byId('travelQuoteStatus').className,
      price: byId('travelQuotePrice').value, currency: byId('travelQuoteCurrency').value, validUntil: byId('travelQuoteValidUntil').value, note: byId('travelQuoteNote').value,
    };
    const out = {};
    const container = document.createElement('div');
    container.id = 'round6-permission-fixture';
    document.body.appendChild(container);
    const openQuoteCase = async result => {
      aiDraft = null; travelQuote = null; travelCompareSelection.clear();
      if (byId('travelQuoteDialog').open) byId('travelQuoteDialog').close();
      container.innerHTML = renderAssistantTravelResults([result]);
      container.querySelector('[data-compare-travel-rate]')?.click(); await sleep(0);
      container.querySelector('[data-open-travel-quote]')?.click(); await sleep(0);
      byId('travelQuotePrice').value = '1500';
      byId('travelQuotePrice').dispatchEvent(new Event('input', { bubbles: true }));
    };
    const draftSummary = () => aiDraft ? { cost: aiDraft.data?.order?.cost ?? null, gmv: aiDraft.data?.order?.gmv ?? null } : null;
    try {
      currentProfile = { ...(currentProfile || {}), role: 'staff', account_status: 'approved', user_id: currentUser.id };
      currentFeatures = new Set(['orders.view', 'ai.use', 'travel.raw_price']);
      await openQuoteCase(rawResult);
      out.withdraw = {
        before: { viewOk: currentTravelQuoteView().ok, planNature: travelQuote?.plan?.price_nature || '', inventoryKnown: currentTravelQuoteView().inventoryKnown },
      };
      currentFeatures.delete('travel.raw_price');
      out.withdraw.afterRevoke = {
        view: currentTravelQuoteView(), candidateCount: travelQuoteCurrentCandidates().length,
        selectionBeforeReconcile: [...travelCompareSelection.values()].filter(entry => entry.account_id === currentUser.id).length,
      };
      await createOrderDraftFromTravelQuote(); await sleep(0);
      out.withdraw.draftAfterRevoke = draftSummary();
      out.withdraw.statusAfterRevoke = byId('aiAccountingStatus').textContent;
      out.withdraw.hasReconcile = typeof reconcileTravelQuotePermissions === 'function';
      if (out.withdraw.hasReconcile) reconcileTravelQuotePermissions();
      out.withdraw.afterReconcile = {
        quote: travelQuote, candidateCount: travelQuoteCurrentCandidates().length,
        selection: [...travelCompareSelection.values()].filter(entry => entry.account_id === currentUser.id).length,
        dialogOpen: byId('travelQuoteDialog').open,
      };

      currentFeatures = new Set(['orders.view', 'ai.use']);
      await openQuoteCase(customerResult);
      const beforeGrant = currentTravelQuoteView();
      out.grant = {
        before: {
          viewOk: beforeGrant.ok, costKnown: beforeGrant.costKnown, planNature: travelQuote?.plan?.price_nature || '',
          inventoryKnown: beforeGrant.inventoryKnown, candidateCount: travelQuoteCurrentCandidates().length,
          compareButtons: container.querySelectorAll('[data-compare-travel-rate]').length,
          quoteButtons: container.querySelectorAll('[data-open-travel-quote]').length,
        },
      };
      await createOrderDraftFromTravelQuote(); await sleep(0);
      out.grant.draftBefore = draftSummary();
      out.grant.statusBefore = byId('aiAccountingStatus').textContent;
      currentFeatures.add('travel.raw_price');
      if (typeof reconcileTravelQuotePermissions === 'function') reconcileTravelQuotePermissions();
      const afterGrant = currentTravelQuoteView();
      out.grant.after = {
        viewOk: afterGrant.ok, costKnown: afterGrant.costKnown, planNature: travelQuote?.plan?.price_nature || '',
        selection: [...travelCompareSelection.values()].filter(entry => entry.account_id === currentUser.id).length,
        quoteStillOpen: Boolean(travelQuote),
        candidateCount: travelQuoteCurrentCandidates().length,
        compareButtons: container.querySelectorAll('[data-compare-travel-rate]').length,
        quoteButtons: container.querySelectorAll('[data-open-travel-quote]').length,
      };
      await createOrderDraftFromTravelQuote(); await sleep(0);
      out.grant.draftAfter = draftSummary();
      out.grant.statusAfter = byId('aiAccountingStatus').textContent;
    } finally {
      currentProfile = saved.profile; currentFeatures = new Set(saved.features);
      travelQuote = saved.quote; aiDraft = saved.draft;
      travelCompareSelection.clear(); for (const [key, value] of saved.selection) travelCompareSelection.set(key, value);
      assistantConversationId = saved.conversationId;
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteStatus').textContent = saved.quoteStatus; byId('travelQuoteStatus').className = saved.quoteStatusClass;
      byId('travelQuotePrice').value = saved.price; byId('travelQuoteCurrency').value = saved.currency;
      byId('travelQuoteValidUntil').value = saved.validUntil; byId('travelQuoteNote').value = saved.note;
      byId('travelQuoteDialog')?.close(); container.remove();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  }, { rawResult: reworkRawPricedResult, customerResult: reworkCustomerKnownStockResult });

  assert.equal(r6Permissions.withdraw.before.viewOk, true, 'permission boundary: a raw plan is valid while travel.raw_price is held');
  assert.equal(r6Permissions.withdraw.before.planNature, 'channel_cost_reference');
  assert.equal(r6Permissions.withdraw.afterRevoke.view.ok, false, 'permission boundary: removing raw-price access must immediately invalidate the selected raw plan');
  assert.match(r6Permissions.withdraw.afterRevoke.view.error || '', /原价|权限/, 'permission boundary: invalidated raw plan must say why');
  assert.equal(r6Permissions.withdraw.afterRevoke.candidateCount, 0, 'permission boundary: a raw plan must not remain selectable/quotable without raw-price access');
  assert.equal(r6Permissions.withdraw.draftAfterRevoke, null, 'permission boundary: revoking raw-price access must prevent a known-stock raw plan from becoming a draft');
  assert.equal(r6Permissions.withdraw.hasReconcile, true, 'permission boundary: permission refresh must run a quote-selection reconciliation');
  assert.equal(r6Permissions.withdraw.afterReconcile.quote, null, 'permission boundary: revoked raw quote state must be cleared');
  assert.equal(r6Permissions.withdraw.afterReconcile.candidateCount, 0);
  assert.equal(r6Permissions.withdraw.afterReconcile.selection, 0, 'permission boundary: revoked raw comparison entries must be removed');
  assert.equal(r6Permissions.withdraw.afterReconcile.dialogOpen, false, 'permission boundary: a revoked raw quote dialog must close');
  assert.equal(r6Permissions.grant.before.viewOk, false, 'permission boundary: customer results no longer expose the internal quote workflow');
  assert.equal(r6Permissions.grant.before.compareButtons, 0);
  assert.equal(r6Permissions.grant.before.quoteButtons, 0);
  assert.equal(r6Permissions.grant.before.candidateCount, 0);
  assert.equal(r6Permissions.grant.draftBefore, null, 'permission boundary: customer results cannot create an internal cost draft');
  assert.equal(r6Permissions.grant.after.viewOk, false, 'permission boundary: granting raw access does not reveal internal quote controls for a customer result');
  assert.equal(r6Permissions.grant.after.selection, 0);
  assert.equal(r6Permissions.grant.after.candidateCount, 0);
  assert.equal(r6Permissions.grant.after.compareButtons, 0);
  assert.equal(r6Permissions.grant.after.quoteButtons, 0);
  assert.equal(r6Permissions.grant.draftAfter, null);
  assert.notEqual(r6Permissions.grant.after.costKnown, true, 'permission boundary: no customer result may acquire a cost basis by a raw-price grant');
  console.log('permission boundary: revoking travel.raw_price invalidates/removes a selected raw plan; customer results never expose internal comparison/quote controls before or after a raw-price grant');

  const r603 = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      selection: new Map(travelCompareSelection), quote: travelQuote, draft: aiDraft, conversationId: assistantConversationId,
      conversations: assistantConversations, activeView, run: runUnifiedAi, enabled: aiSettings.enabled,
      input: byId('aiAccountingText').value, statusText: byId('aiAccountingStatus').textContent,
      statusClass: byId('aiAccountingStatus').className, aiDraftMatch: aiDraftMatch,
    };
    const out = {};
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      assistantConversationId = 'rework-A';
      const base = { rate_plan_id: 'RP-SHARED', room_name: '双卧套房', average_price: 1200, customer_total_price: 5136, customer_average_price: 1284, currency: 'CNY', meal_plan: '含双早', cancel_policy: '不可取消', is_on_request: false, price_nature: 'channel_cost_reference', cost_basis_available: true, inventory_status: 'known', inventory_remaining: 10, hotel_id: 'H1', hotel_name: '示例酒店', check_in: '2027-03-11', check_out: '2027-03-13', nights: 2, rooms: 2, retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: 'rework-A', scope: 'base' };
      travelCompareSelection.clear();
      travelCompareSelection.set('A', { ...base, rate_plan_id: 'A', account_id: currentUser.id, conversation_id: 'rework-A', hotel_name: 'A 酒店', room_name: 'A 房型', scope: 'A' });
      travelCompareSelection.set('B', { ...base, rate_plan_id: 'B', account_id: currentUser.id, conversation_id: 'rework-A', hotel_name: 'B 酒店', room_name: 'B 房型', scope: 'B' });
      byId('travelQuoteDialog').close();
      travelQuote = null;
      openTravelQuoteDialog();
      await sleep(0);
      out.multi = {
        quotePlan: travelQuote?.plan?.rate_plan_id || null,
        dialogOpen: byId('travelQuoteDialog').open,
        pickerText: byId('travelQuotePicker')?.innerText || '',
        pickerButtons: byId('travelQuotePicker')?.querySelectorAll('[data-select-travel-quote]').length || 0,
      };
      byId('travelQuotePicker')?.querySelectorAll('[data-select-travel-quote]')[1]?.click();
      await sleep(0);
      out.multiPicked = { quotePlan: travelQuote?.plan?.rate_plan_id || null, hotel: travelQuote?.plan?.hotel_name || '', pickerHidden: byId('travelQuotePicker').hidden, formHidden: byId('travelQuoteForm').hidden };
      byId('travelQuoteDialog').close();
      travelQuote = null;
      travelCompareSelection.clear();
      travelCompareSelection.set('other', { ...base, rate_plan_id: 'OTHER', account_id: currentUser.id, conversation_id: 'other-conversation', hotel_name: '另一会话酒店', scope: 'other' });
      openTravelQuoteDialog();
      await sleep(0);
      out.otherConversation = { quotePlan: travelQuote?.plan?.rate_plan_id || null, dialogOpen: byId('travelQuoteDialog').open };
      byId('travelQuoteDialog').close();
      aiDraft = null;

      const future = travelQuoteDefaultValidUntil();
      travelQuote = { plan: { ...base, check_in: '2025-02-01', check_out: '2025-02-03', retrieved_at: '2025-01-01T00:00:00Z' }, price: 2000, currency: 'CNY', validUntil: future, note: '' };
      out.pastStay = currentTravelQuoteView();
      travelQuote = { plan: { ...base, check_in: '2027-03-11', retrieved_at: '2025-01-01T00:00:00Z' }, price: 2000, currency: 'CNY', validUntil: future, note: '' };
      out.oldPrice = currentTravelQuoteView();

      const rateResult = {
        kind: 'hotel_rate_plans', hotel_id: '102906', hotel_name: '示例酒店', check_in: '2027-03-11', check_out: '2027-03-13', nights: 2, rooms: 3,
        guests: 3, children: 1, child_ages: [5], meal_type_filter: 'NO_MEAL', cancelable_filter: 'NON_CANCELABLE', room_keyword_filter: '双卧',
        retrieved_at: new Date().toISOString(), channel_id: 'rollinggo', channel_label: '奢隐主渠道',
        rates: [{ rate_plan_id: 'RP-REQ', room_name: '双卧套房', average_price: 1200, currency: 'CNY', meal_plan: '含双早', cancel_policy: '不可取消' }],
      };
      const oldMessageRate = { ...rateResult, retrieved_at: '2025-01-01T00:00:00Z' };
      container.innerHTML = renderAssistantTravelResults([oldMessageRate]);
      travelCompareSelection.clear();
      container.querySelector('[data-compare-travel-rate]')?.click();
      await sleep(0);
      container.querySelector('[data-open-travel-quote]')?.click();
      await sleep(0);
      if (travelQuote) {
        byId('travelQuotePrice').value = '2000';
        byId('travelQuotePrice').dispatchEvent(new Event('input', { bubbles: true }));
      }
      out.reopenedOld = {
        planRetrievedAt: travelQuote?.plan?.retrieved_at || '',
        defaultValidity: travelQuote?.validUntil || '',
        view: currentTravelQuoteView(),
        draftBefore: aiDraft,
      };
      await createOrderDraftFromTravelQuote();
      await sleep(0);
      out.reopenedOld.draftAfter = aiDraft;
      out.reopenedOld.status = byId('aiAccountingStatus').textContent;
      byId('travelQuoteDialog').close();
      const firstDate = { ...rateResult, check_in: '2027-03-11', check_out: '2027-03-13' };
      const secondDate = { ...rateResult, check_in: '2027-03-20', check_out: '2027-03-22', retrieved_at: new Date().toISOString() };
      container.innerHTML = renderAssistantTravelResults([firstDate]) + renderAssistantTravelResults([secondDate]);
      travelCompareSelection.clear();
      const dateButtons = [...container.querySelectorAll('[data-compare-travel-rate]')];
      dateButtons[0].click(); dateButtons[1].click();
      await sleep(0);
      out.samePlanDates = { size: travelCompareSelection.size, dates: [...travelCompareSelection.values()].map(entry => entry.check_in), keysUnique: new Set([...travelCompareSelection.keys()]).size === travelCompareSelection.size };
      container.innerHTML = renderAssistantTravelResults([rateResult]);
      let prompts = [];
      aiSettings.enabled = true;
      runUnifiedAi = async () => { prompts.push(byId('aiAccountingText').value); };
      container.querySelector('[data-requery-travel]').click();
      await sleep(0);
      out.requery = { prompts };
      runUnifiedAi = saved.run;
    } finally {
      runUnifiedAi = saved.run;
      aiSettings.enabled = saved.enabled;
      travelCompareSelection.clear();
      for (const [key, value] of saved.selection) travelCompareSelection.set(key, value);
      travelQuote = saved.quote; aiDraft = saved.draft; aiDraftMatch = saved.aiDraftMatch;
      assistantConversationId = saved.conversationId; assistantConversations = saved.conversations; activeView = saved.activeView;
      byId('aiAccountingText').value = saved.input;
      byId('aiAccountingStatus').textContent = saved.statusText; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteDialog')?.close();
      container.remove();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
      showView(saved.activeView);
    }
    return out;
  });
  assert.equal(r603.multi.quotePlan, null, 'R6-03: multiple selected plans must not silently use the first one');
  assert.equal(r603.multi.dialogOpen, true, 'R6-03: a multi-select quote must open an explicit picker');
  assert.match(r603.multi.pickerText, /A 酒店/);
  assert.match(r603.multi.pickerText, /B 酒店/);
  assert.equal(r603.multi.pickerButtons, 2, 'R6-03: each selected plan must be explicitly selectable');
  assert.equal(r603.multiPicked.quotePlan, 'B', 'R6-03: choosing the second selected plan must quote that plan');
  assert.equal(r603.multiPicked.hotel, 'B 酒店');
  assert.equal(r603.multiPicked.pickerHidden, true);
  assert.equal(r603.multiPicked.formHidden, false);
  assert.equal(r603.otherConversation.quotePlan, null, 'R6-03: another conversation selection must not be used');
  assert.equal(r603.otherConversation.dialogOpen, false, 'R6-03: another conversation selection must not open a quote');
  assert.equal(r603.pastStay.ok, false, 'R6-03: a past check-in plan cannot become valid by editing quote dates');
  assert.equal(r603.oldPrice.ok, false, 'R6-03: an old supplier query cannot become valid by only changing the user validity date');
  assert.equal(r603.reopenedOld.view.ok, false, 'R6-03: reopening an old message must not revive its supplier price');
  assert.match(r603.reopenedOld.view.error || '', /24 小时|查价时间/, 'R6-03: old-message rejection must identify the stale query time');
  assert.equal(r603.reopenedOld.planRetrievedAt, '2025-01-01T00:00:00Z', 'R6-03: the reopened plan must retain its original supplier query time');
  assert.ok(r603.reopenedOld.defaultValidity > '2026-01-01', 'R6-03: a fresh user validity date must still be shown separately');
  assert.equal(r603.reopenedOld.draftAfter, null, 'R6-03: an old message must not create or replace a draft');
  assert.equal(r603.requery.prompts.length, 1, 'R6-03: requery must send one request');
  assert.match(r603.requery.prompts[0], /成人\s*3/);
  assert.match(r603.requery.prompts[0], /儿童\s*1/);
  assert.match(r603.requery.prompts[0], /年龄\s*5/);
  assert.match(r603.requery.prompts[0], /NO_MEAL/);
  assert.match(r603.requery.prompts[0], /NON_CANCELABLE/);
  assert.equal(r603.samePlanDates.size, 2, 'R6-03: the same rate plan on different dates must be separate selections');
  assert.equal(r603.samePlanDates.keysUnique, true);
  assert.match(r603.samePlanDates.dates.join(','), /2027-03-11/);
  assert.match(r603.samePlanDates.dates.join(','), /2027-03-20/);
  console.log('R6-03 rework: multi-select picker, conversation isolation, stale quote/date checks and full requery conditions passed');

  const r603Extra = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      quote: travelQuote, draft: aiDraft, conversationId: assistantConversationId, confirm: window.confirm,
      status: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      toBlob: HTMLCanvasElement.prototype.toBlob, fillText: CanvasRenderingContext2D.prototype.fillText,
      createUrl: URL.createObjectURL, anchorClick: HTMLAnchorElement.prototype.click,
    };
    const out = {};
    const base = { rate_plan_id: 'RP-EXTRA', room_name: '双卧套房', average_price: 500, currency: 'CNY', meal_plan: '含双早', cancel_policy: '不可取消', is_on_request: false, price_nature: 'channel_cost_reference', cost_basis_available: true, inventory_status: 'known', inventory_remaining: 10, hotel_id: 'H2', hotel_name: '新报价酒店', check_in: '2027-03-11', check_out: '2027-03-13', nights: 2, rooms: 1, retrieved_at: new Date().toISOString(), account_id: currentUser.id, conversation_id: 'rework-A', scope: 'extra' };
    try {
      assistantConversationId = 'rework-A';
      const future = travelQuoteDefaultValidUntil();
      let confirms = 0;
      window.confirm = () => { confirms += 1; return false; };
      aiDraft = { id: null, data: { intent: 'order', order: { type: 'hotel', supplier: '旧草稿酒店' } } };
      travelQuote = { plan: { ...base }, price: 1000, currency: 'CNY', validUntil: future, note: '' };
      out.confirmFalse = { created: await createOrderDraftFromTravelQuote(), supplier: aiDraft?.data?.order?.supplier, confirms };
      let secondConfirms = 0;
      window.confirm = () => { secondConfirms += 1; return true; };
      out.confirmTrue = { created: await createOrderDraftFromTravelQuote(), supplier: aiDraft?.data?.order?.supplier, confirms: secondConfirms };

      const longCancel = '入住前7天可免费取消；入住前3天取消收取首晚房费；入住前1天取消收取全部房费；未入住收取全部房费；节假日不可退款。'.repeat(3);
      travelQuote = { plan: { ...base, cancel_policy: longCancel }, price: 1000, currency: 'CNY', validUntil: future, note: '' };
      const current = currentTravelQuoteView();
      if (!current.ok) throw new Error(current.error);
      const drawn = [];
      let blob = null, download = '';
      CanvasRenderingContext2D.prototype.fillText = function fillText(text, ...rest) {
        if (this.canvas?.width === 1240) drawn.push(String(text));
        return saved.fillText.call(this, text, ...rest);
      };
      HTMLCanvasElement.prototype.toBlob = function toBlob(callback) { callback(new Blob(['synthetic-png'], { type: 'image/png' })); };
      URL.createObjectURL = value => { blob = value; return 'blob:rework-quote'; };
      HTMLAnchorElement.prototype.click = function click() { download = this.download; };
      const ok = await downloadTravelQuoteImage(current.view);
      out.image = { ok, download, blobType: blob?.type || '', hasEnd: drawn.join('').includes('节假日不可退款。'), length: drawn.join('').length };
    } finally {
      window.confirm = saved.confirm;
      CanvasRenderingContext2D.prototype.fillText = saved.fillText;
      HTMLCanvasElement.prototype.toBlob = saved.toBlob;
      URL.createObjectURL = saved.createUrl;
      HTMLAnchorElement.prototype.click = saved.anchorClick;
      travelQuote = saved.quote; aiDraft = saved.draft; assistantConversationId = saved.conversationId;
      byId('aiAccountingStatus').textContent = saved.status; byId('aiAccountingStatus').className = saved.statusClass;
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  });
  assert.equal(r603Extra.confirmFalse.created, false, 'R6-03: an existing draft must require confirmation before replacement');
  assert.equal(r603Extra.confirmFalse.supplier, '旧草稿酒店', 'R6-03: declining confirmation must preserve the existing draft');
  assert.equal(r603Extra.confirmFalse.confirms, 1);
  assert.equal(r603Extra.confirmTrue.created, true);
  assert.equal(r603Extra.confirmTrue.supplier, '新报价酒店', 'R6-03: confirming may replace the draft with the quoted plan');
  assert.equal(r603Extra.confirmTrue.confirms, 1);
  assert.equal(r603Extra.image.ok, true);
  assert.match(r603Extra.image.download, /^customer-quote-\d{8}\.png$/);
  assert.equal(r603Extra.image.blobType, 'image/png');
  assert.equal(r603Extra.image.hasEnd, true, 'R6-03: long cancellation terms must wrap, not be truncated at 46 characters');
  assert.ok(r603Extra.image.length > 120);
  console.log('R6-03 rework: existing draft confirmation and full-length wrapped cancellation image passed');

  const r605 = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      orders, from: supabaseClient.from, functions: Object.getOwnPropertyDescriptor(supabaseClient, 'functions'),
      activeView, now: Date.now,
    };
    const cityNorm = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/市$/, '');
    const matchKey = (city, name) => JSON.stringify([cityNorm(city), String(name || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')]);
    const profiles = [
      { match_key: matchKey('上海', '手动酒店'), provider_id: '10', city: '上海', hotel_name: '手动酒店', aliases: [], manual_cover: 'https://images.example.test/manual-broken.jpg', cover_until: '2099-12-31', cover_authorized: true },
      { match_key: matchKey('上海', '破损酒店'), provider_id: '20', city: '上海', hotel_name: '破损酒店', aliases: [], cover_until: '' },
    ];
    const base = orders.find(order => order.type === 'hotel') || { id: 'base', type: 'hotel', customer: '合成', serviceDate: chinaToday(), location: '上海', supplier: '基库', gmv: 100, cost: 80, received: 100, status: 'confirmed' };
    const row = (id, location, supplier) => ({ ...base, id, type: 'hotel', location, supplier, serviceDate: chinaToday(), customer: '合成客户', gmv: 100, cost: 80, received: 100, status: 'confirmed', version: 0 });
    const calls = {};
    let fakeNow = Date.now();
    const stubFrom = table => ({
      select() { return this; }, eq() { return this; }, order() { return this; },
      range(from) { return Promise.resolve({ data: table === 'hotel_profiles' ? profiles.slice(from, from + 200) : [], error: null }); },
      upsert() { return Promise.resolve({ error: null }); },
    });
    const stubFunctions = {
      invoke: async (name, options) => {
        const id = String(options.body.id);
        calls[id] = (calls[id] || 0) + 1;
        if (id === '10') return { data: { hotels: [{ hotel_name: '手动酒店', city: '上海', provider_id: '10', cover: 'https://image-cdn.rollinggo.cn/manual-fallback.jpg' }] } };
        if (id === '20') return { data: { hotels: [{ hotel_name: '破损酒店', city: '上海', provider_id: '20', cover: calls[id] === 1 ? 'https://image-cdn.rollinggo.cn/broken.jpg' : 'https://image-cdn.rollinggo.cn/good.jpg' }] } };
        return { data: { hotels: [] } };
      },
    };
    const out = {};
    try {
      hotels.reset();
      supabaseClient.from = stubFrom;
      Object.defineProperty(supabaseClient, 'functions', { configurable: true, value: stubFunctions });
      await hotels.load();
      activeView = 'dashboard';
      Date.now = () => fakeNow;
      const manualRow = row('rework-manual', '上海', '手动酒店');
      const manualHolder = document.createElement('div');
      manualHolder.innerHTML = hotels.cover(manualRow);
      document.body.appendChild(manualHolder);
      manualHolder.querySelector('img')?.dispatchEvent(new Event('error'));
      manualHolder.remove();
      const manualRows = Array.from({ length: 10 }, (_, index) => row('rework-manual-' + index, '上海', '手动酒店'));
      hotels.ensureCovers(manualRows);
      await sleep(150);
      out.manual = { calls: calls['10'] || 0, cover: hotels.cover(manualRow), manualSetting: profiles[0].manual_cover };

      const brokenRow = row('rework-broken', '上海', '破损酒店');
      hotels.ensureCovers([brokenRow]);
      await sleep(150);
      const firstCover = hotels.cover(brokenRow);
      const brokenHolder = document.createElement('div');
      brokenHolder.innerHTML = firstCover;
      document.body.appendChild(brokenHolder);
      brokenHolder.querySelector('img')?.dispatchEvent(new Event('error'));
      brokenHolder.remove();
      const afterError = hotels.cover(brokenRow);
      hotels.ensureCovers([brokenRow]);
      await sleep(30);
      const callsImmediate = calls['20'] || 0;
      fakeNow += 61000;
      hotels.ensureCovers([brokenRow]);
      await sleep(120);
      const afterRetry = hotels.cover(brokenRow);
      const callsAfterRetry = calls['20'] || 0;

      const lateHolder = document.createElement('div');
      lateHolder.innerHTML = '<img alt="" data-cover-provider="20" data-cover-source="supplier" src="https://image-cdn.rollinggo.cn/broken.jpg">';
      document.body.appendChild(lateHolder);
      lateHolder.querySelector('img')?.dispatchEvent(new Event('error'));
      lateHolder.remove();
      const afterLateError = hotels.cover(brokenRow);
      hotels.reset();
      await hotels.load();
      const beforeReentry = calls['20'] || 0;
      hotels.ensureCovers([brokenRow]);
      await sleep(150);
      out.supplier = {
        firstCover, afterError, callsImmediate, callsAfterRetry, afterRetry, afterLateError,
        reentryCalls: (calls['20'] || 0) - beforeReentry, reentryCover: hotels.cover(brokenRow),
      };
    } finally {
      Date.now = saved.now;
      supabaseClient.from = saved.from;
      if (saved.functions) Object.defineProperty(supabaseClient, 'functions', saved.functions);
      orders = saved.orders;
      activeView = saved.activeView;
      hotels.reset();
      try { await hotels.load(); } catch {}
      renderAll();
      showView(saved.activeView);
    }
    return out;
  });
  assert.equal(r605.manual.calls, 1, 'R6-05: ten orders for one confirmed hotel must make one fallback request');
  assert.match(r605.manual.cover, /manual-fallback\.jpg/, 'R6-05: a broken manual image must temporarily fall back to the authorized supplier cover');
  assert.equal(r605.manual.cover.includes('manual-broken.jpg'), false);
  assert.equal(r605.manual.manualSetting, 'https://images.example.test/manual-broken.jpg', 'R6-05: the manual setting must be preserved in the hotel record');
  assert.match(r605.supplier.firstCover, /broken\.jpg/);
  assert.equal(r605.supplier.afterError.includes('broken.jpg'), false, 'R6-05: a failed supplier image must be removed from the current cover');
  assert.equal(r605.supplier.callsImmediate, 1, 'R6-05: a failed supplier image must not be retried immediately');
  assert.equal(r605.supplier.callsAfterRetry, 2, 'R6-05: a failed image must be retryable after the bounded backoff');
  assert.match(r605.supplier.afterRetry, /good\.jpg/);
  assert.match(r605.supplier.afterLateError, /good\.jpg/, 'R6-05: a late error for an old image must not delete a newer cached cover');
  assert.equal(r605.supplier.reentryCalls, 1, 'R6-05: re-entering after reset must be able to refresh a failed cover once');
  assert.match(r605.supplier.reentryCover, /good\.jpg/);
  console.log('R6-05 rework: broken manual/supplier images invalidate by URL, fall back, back off, preserve manual settings and survive re-entry');

  const r607 = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      conversations: assistantConversations, conversationId: assistantConversationId, messages: assistantMessages,
      context: assistantContext, pending: assistantPendingAction, materials: assistantMaterials,
      workspace: assistantWorkspaceAvailable, input: byId('aiAccountingText').value, activeView,
      from: supabaseClient.from, hasMore: assistantMessageHasMore, loadingEarlier: assistantMessageLoadingEarlier,
      statusText: byId('aiAccountingStatus').textContent, statusClass: byId('aiAccountingStatus').className,
      cache: new Map(assistantConversationCache), composer: new Map(assistantComposerDrafts),
    };
    const out = {};
    const createStableStub = rows => {
      const sorted = rows.slice().sort((a, b) => String(b.id).localeCompare(String(a.id)) || String(b.created_at).localeCompare(String(a.created_at)));
      return table => {
        const q = { conversationId: '', orders: [], limitArg: null, rangeArg: null };
        const chain = {
          select() { return chain; },
          eq(column, value) { if (column === 'conversation_id') q.conversationId = value; return chain; },
          order(column, options = {}) { q.orders.push({ column, ascending: options.ascending !== false }); return chain; },
          limit(count) {
            q.limitArg = Number(count);
            if (table === 'assistant_messages') return Promise.resolve({ data: sorted.slice(0, q.limitArg), error: null });
            return chain;
          },
          range(from, to) {
            q.rangeArg = [Number(from), Number(to)];
            if (table === 'assistant_messages') return Promise.resolve({ data: sorted.slice(q.rangeArg[0], q.rangeArg[1] + 1), error: null });
            return chain;
          },
          maybeSingle() { return Promise.resolve({ data: null, error: null }); },
          single() { return Promise.resolve({ data: null, error: null }); },
          gt() { return chain; }, lt() { return chain; }, in() { return Promise.resolve({ data: [], error: null }); },
          then(resolve, reject) { return Promise.resolve({ data: [], error: null }).then(resolve, reject); },
        };
        return chain;
      };
    };
    const createABAStub = () => {
      const deferred = [];
      let aCalls = 0;
      const oldA = [{ id: 'old-a', role: 'user', content: '旧 A 快照', metadata: {}, created_at: '2027-01-01T00:00:01Z' }];
      const newA = [{ id: 'new-a', role: 'user', content: '新 A 快照', metadata: {}, created_at: '2027-01-01T00:00:02Z' }];
      const bRows = [{ id: 'b-message', role: 'user', content: 'B 会话', metadata: {}, created_at: '2027-01-01T00:00:03Z' }];
      const from = table => {
        const q = { conv: '', order: 0 };
        const chain = {
          select() { return chain; }, eq(column, value) { if (column === 'conversation_id') q.conv = value; return chain; },
          order() { return chain; }, range() { return chain; }, gt() { return chain; }, lt() { return chain; }, in() { return Promise.resolve({ data: [], error: null }); },
          maybeSingle() { return Promise.resolve({ data: null, error: null }); }, single() { return Promise.resolve({ data: null, error: null }); },
          limit() {
            if (table !== 'assistant_messages') return chain;
            if (q.conv === 'conv-B') return Promise.resolve({ data: bRows, error: null });
            if (q.conv === 'conv-A') {
              aCalls += 1;
              if (aCalls === 1) return new Promise(resolve => deferred.push(() => resolve({ data: oldA, error: null })));
              return Promise.resolve({ data: newA, error: null });
            }
            return Promise.resolve({ data: [], error: null });
          },
          then(resolve, reject) { return Promise.resolve({ data: [], error: null }).then(resolve, reject); },
        };
        return chain;
      };
      return { from, deferred, oldA, newA, bRows };
    };
    try {
      showView('ai'); assistantWorkspaceAvailable = true;
      // 31 messages with the exact same created_at must page by unique id, not created_at < oldest.
      const sameTime = Array.from({ length: 31 }, (_, index) => ({
        id: `m-${String(index + 1).padStart(2, '0')}`, conversation_id: 'stable', role: index % 2 ? 'assistant' : 'user',
        content: `同一时间消息 ${index + 1}`, metadata: {}, created_at: '2027-01-01T00:00:00Z',
      }));
      assistantConversationId = 'stable'; assistantMessages = []; assistantContext = {}; assistantPendingAction = null; assistantMaterials = [];
      assistantConversationCache.clear(); assistantMessageHasMore = false; assistantMessageLoadingEarlier = false;
      supabaseClient.from = createStableStub(sameTime);
      await loadAssistantConversationData('stable');
      const firstPage = assistantMessages.map(message => message.id);
      const hasMoreAfterFirst = assistantMessageHasMore;
      await loadEarlierAssistantMessages();
      const allIds = assistantMessages.map(message => message.id);
      out.sameTime = { firstPage, hasMoreAfterFirst, allIds, unique: new Set(allIds).size, hasMore: assistantMessageHasMore };

      // A→B→A: an older A read must not overwrite the newer A snapshot or poison later switches.
      const stub = createABAStub();
      assistantConversations = [
        { id: 'conv-A', title: '会话 A', status: 'active', summary: '' },
        { id: 'conv-B', title: '会话 B', status: 'active', summary: '' },
      ];
      assistantConversationId = 'conv-A'; assistantMessages = []; assistantContext = {}; assistantConversationCache.clear();
      supabaseClient.from = stub.from;
      const oldLoad = loadAssistantConversationData('conv-A');
      await sleep(0);
      await switchAssistantConversation('conv-B');
      await switchAssistantConversation('conv-A');
      for (const release of stub.deferred.splice(0)) release();
      await oldLoad;
      await sleep(20);
      const cacheAfterOld = assistantConversationCache.get(assistantCacheKey(currentUser.id, 'conv-A'))?.messages?.map(message => message.id) || [];
      await switchAssistantConversation('conv-B');
      await switchAssistantConversation('conv-A');
      await sleep(20);
      out.aba = { cacheAfterOld, current: assistantMessages.map(message => message.id), active: assistantConversationId, cacheNow: assistantConversationCache.get(assistantCacheKey(currentUser.id, 'conv-A'))?.messages?.map(message => message.id) || [] };
    } finally {
      supabaseClient.from = saved.from;
      assistantConversations = saved.conversations; assistantConversationId = saved.conversationId; assistantMessages = saved.messages;
      assistantContext = saved.context; assistantPendingAction = saved.pending; assistantMaterials = saved.materials; assistantWorkspaceAvailable = saved.workspace;
      byId('aiAccountingText').value = saved.input;
      byId('aiAccountingStatus').textContent = saved.statusText; byId('aiAccountingStatus').className = saved.statusClass;
      assistantMessageHasMore = saved.hasMore; assistantMessageLoadingEarlier = saved.loadingEarlier;
      assistantConversationCache.clear(); for (const [key, value] of saved.cache) assistantConversationCache.set(key, value);
      assistantComposerDrafts.clear(); for (const [key, value] of saved.composer) assistantComposerDrafts.set(key, value);
      renderAssistantConversation(); renderAssistantConversationHistory(); showView(saved.activeView);
    }
    return out;
  });
  assert.equal(r607.sameTime.firstPage.length, 30, 'R6-07: the initial page must stop at 30 messages');
  assert.equal(r607.sameTime.hasMoreAfterFirst, true);
  assert.equal(r607.sameTime.unique, 31, 'R6-07: 31 same-time messages must page without loss or duplication');
  assert.deepEqual([...r607.sameTime.allIds].sort(), Array.from({ length: 31 }, (_, index) => `m-${String(index + 1).padStart(2, '0')}`).sort());
  assert.equal(r607.sameTime.hasMore, false, 'R6-07: the final short page must clear the older-message flag');
  assert.deepEqual(r607.aba.cacheAfterOld, ['new-a'], 'R6-07: a late old A response must not overwrite the newer A cache');
  assert.deepEqual(r607.aba.current, ['new-a'], 'R6-07: switching back to A must show the newer snapshot');
  assert.deepEqual(r607.aba.cacheNow, ['new-a']);
  console.log('R6-07 rework: 31 same-time messages page by id and late A responses cannot poison A→B→A');
  await page.evaluate(snapshot => {
    currentProfile = snapshot.profile;
    currentFeatures = new Set(snapshot.features);
  }, reworkPermissionSnapshot);
}
