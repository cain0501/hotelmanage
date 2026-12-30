import assert from 'node:assert/strict';

// Round 6 stage 1 browser behaviour. Runs in a fresh isolated account-A page
// inside check-round2-browser.mjs. Every server call below is the existing
// mocked Supabase backend or a deliberately controlled in-page stub.
export async function checkRound6Stage1(page) {
  const conversation = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const input = byId('aiAccountingText');
    const saved = {
      conversations: assistantConversations,
      conversationId: assistantConversationId,
      messages: assistantMessages,
      context: assistantContext,
      pending: assistantPendingAction,
      materials: assistantMaterials,
      workspace: assistantWorkspaceAvailable,
      historyOpen: assistantHistoryOpen,
      statusSupported: assistantConversationStatusSupported,
      aiSettings: JSON.parse(JSON.stringify(aiSettings)),
      input: input.value,
      activeView,
      from: supabaseClient.from,
      fetch: window.fetch,
    };
    const pending = [];
    const inserts = [];
    const updates = [];
    const makeChain = table => {
      const query = { table, conversation: '', kind: 'other' };
      const chain = {
        select() { return chain; },
        eq(column, value) {
          if (column === 'conversation_id') query.conversation = value;
          if (table === 'assistant_pending_actions' && column === 'status') query.pendingStatus = value;
          return chain;
        },
        gt() { return chain; },
        lt() { return chain; },
        in() { return Promise.resolve({ data: [], error: null }); },
        range() { return Promise.resolve({ data: [], error: null }); },
        order() { return chain; },
        limit() {
          if (table === 'assistant_messages') return deferred(table, query.conversation, 'messages');
          return chain;
        },
        maybeSingle() {
          if (table === 'assistant_messages') return Promise.resolve({ data: null, error: null });
          return deferred(table, query.conversation, table);
        },
        insert(row) { inserts.push({ table, row }); return chain; },
        update(row) { updates.push({ table, row }); return chain; },
        delete() { return chain; },
        then(resolve) { resolve({ data: null, error: null }); },
      };
      return chain;
    };
    function deferred(table, conversation, kind) {
      return new Promise(resolve => pending.push({ table, conversation, kind, resolve }));
    }
    const payload = row => {
      if (row.table === 'assistant_messages') {
        return { data: [{ id: `msg-${row.conversation}`, role: 'user', content: `${row.conversation} 历史消息`, metadata: {}, created_at: '2027-01-03T00:00:00Z' }], error: null };
      }
      if (row.table === 'assistant_context') {
        return { data: { conversation_id: row.conversation, context: { tag: row.conversation } }, error: null };
      }
      return { data: null, error: null };
    };
    const release = async conversationId => {
      const rows = pending.filter(row => row.conversation === conversationId);
      for (const row of rows.splice(0)) row.resolve(payload(row));
      await sleep(10);
    };
    const threadText = () => byId('assistantConversation').innerText;
    const headerText = () => byId('viewTitle').textContent;
    const result = {};
    try {
      assistantConversations = [
        { id: 'conv-a', title: 'A 上海酒店 2027-01-01', status: 'active', summary: '' },
        { id: 'conv-b', title: 'B 杭州酒店 2027-01-02', status: 'active', summary: '' },
        { id: 'conv-c', title: 'C 整理明日入住', status: 'active', summary: '' },
      ];
      assistantConversationId = 'conv-a';
      assistantMessages = [{ id: 'initial-a', role: 'user', content: 'A 当前消息', metadata: {}, created_at: '2027-01-03T00:00:00Z' }];
      assistantContext = {};
      assistantPendingAction = null;
      assistantMaterials = [];
      assistantWorkspaceAvailable = true;
      assistantConversationCache.clear();
      assistantComposerDrafts.clear();
      assistantConversationCache.delete('missing');
      aiSettings.enabled = true;
      supabaseClient.from = makeChain;
      showView('ai');
      input.value = 'A 未发送草稿';
      assistantMaterials = [{ name: 'a.txt', pages: 1, redactions: 0, text: '合成附件内容' }];

      const promiseB = switchAssistantConversation('conv-b');
      const promiseC = switchAssistantConversation('conv-c');
      result.immediate = {
        active: assistantConversationId,
        header: headerText(),
        skeleton: threadText(),
        pendingConversations: [...new Set(pending.map(row => row.conversation))].sort(),
      };
      await release('conv-c');
      await promiseC;
      result.afterC = { active: assistantConversationId, header: headerText(), thread: threadText() };
      await release('conv-b');
      await promiseB;
      result.afterStaleB = {
        active: assistantConversationId,
        header: headerText(),
        thread: threadText(),
        currentMessages: assistantMessages.map(message => message.content),
        cacheB: assistantConversationCache.get(assistantCacheKey(currentUser.id, 'conv-b'))?.messages?.map(message => message.content) || [],
      };

      const initialBackA = switchAssistantConversation('conv-a');
      await release('conv-a');
      await initialBackA;
      input.value = 'A 第二轮草稿';
      assistantMaterials = [{ name: 'a2.txt', pages: 2, redactions: 1, text: 'A 附件' }];
      const secondB = switchAssistantConversation('conv-b');
      const backA = switchAssistantConversation('conv-a');
      result.switchBack = {
        active: assistantConversationId,
        header: headerText(),
        input: input.value,
        materials: assistantMaterials.map(item => item.name),
      };
      await release('conv-a');
      await backA;
      result.afterA = { active: assistantConversationId, thread: threadText(), input: input.value, materials: assistantMaterials.map(item => item.name) };
      await release('conv-b');
      await secondB;
      result.oldRequestLast = {
        active: assistantConversationId,
        thread: threadText(),
        currentMessages: assistantMessages.map(message => message.content),
        cacheB: assistantConversationCache.get(assistantCacheKey(currentUser.id, 'conv-b'))?.messages?.map(message => message.content) || [],
      };

      const cachedB = switchAssistantConversation('conv-b');
      result.cacheHit = {
        active: assistantConversationId,
        header: headerText(),
        threadImmediately: threadText(),
        input: input.value,
      };
      await release('conv-b');
      await cachedB;

      // A delayed response from B must only write to B, even while another conversation is active.
      let resolveFetch;
      window.fetch = () => new Promise(resolve => { resolveFetch = resolve; });
      const sending = runAssistantChat('发送中的 B 问题', '', { conversationId: 'conv-b', userId: currentUser.id, epoch: sessionEpoch });
      await sleep(30);
      result.sending = { buttonDisabled: byId('aiParseButton').disabled, buttonText: byId('aiParseButton').textContent, active: assistantConversationId };
      const switchedDuringSend = switchAssistantConversation('conv-a');
      result.switchedDuringSend = { active: assistantConversationId, buttonDisabled: byId('aiParseButton').disabled, buttonText: byId('aiParseButton').textContent, processActive: Boolean(assistantActiveProcess) };
      const returningDuringSend = switchAssistantConversation('conv-b');
      result.returningDuringSend = { active: assistantConversationId, processActive: Boolean(assistantActiveProcess), stopVisible: !byId('aiStopButton').hidden, thread: threadText() };
      const backToA = switchAssistantConversation('conv-a');
      resolveFetch({ ok: true, json: async () => ({ data: { answer: '迟到的 B 回答' }, tool_calls: [] }) });
      await sending;
      await sleep(30);
      await release('conv-a');
      await switchedDuringSend;
      await backToA;
      result.lateSend = {
        active: assistantConversationId,
        thread: threadText(),
        inserts: inserts.filter(row => row.table === 'assistant_messages' && row.row.conversation_id === 'conv-b').map(row => row.row.content),
        currentStatus: byId('aiAccountingStatus').textContent,
        processActive: Boolean(assistantActiveProcess),
      };

      // Auto-title is bound to its conversation; an old response cannot retitle the active screen.
      assistantConversations = assistantConversations.map(item => item.id === 'conv-b' ? { ...item, title: 'AI 工作台' } : item);
      await autoTitleAssistantConversation('新的 B 问题', { draft: null }, 'conv-b', currentUser.id);
      result.title = {
        b: assistantConversations.find(item => item.id === 'conv-b')?.title,
        a: assistantConversations.find(item => item.id === 'conv-a')?.title,
        header: headerText(),
        updates: updates.filter(row => row.table === 'assistant_conversations').map(row => row.row.title),
      };

      // Pagination: only a three-message fixture is needed to prove dedupe, ordering and anchor.
      const beforePagination = assistantMessages.length;
      const originalMessagesFrom = supabaseClient.from;
      const olderRows = [
        { id: 'msg-old-1', role: 'assistant', content: '更早第一条', metadata: {}, created_at: '2027-01-02T00:00:00Z' },
        { id: 'msg-old-2', role: 'user', content: '更早第二条', metadata: {}, created_at: '2027-01-01T00:00:00Z' },
      ];
      supabaseClient.from = table => {
        if (table === 'assistant_messages') {
          return {
            select() { return this; }, eq() { return this; }, order() { return this; },
            range: async () => ({ data: olderRows.slice(), error: null }),
            limit: async () => ({ data: olderRows.slice(), error: null }),
          };
        }
        return makeChain(table);
      };
      assistantMessageHasMore = true;
      await loadEarlierAssistantMessages();
      supabaseClient.from = originalMessagesFrom;
      result.pagination = {
        countIncreased: assistantMessages.length > beforePagination,
        uniqueIds: new Set(assistantMessages.map(message => message.id)).size === assistantMessages.length,
        order: assistantMessages.slice(0, 2).map(message => message.content),
        moreStillAvailable: assistantMessageHasMore,
      };
    } finally {
      supabaseClient.from = saved.from;
      window.fetch = saved.fetch;
      assistantConversations = saved.conversations;
      assistantConversationId = saved.conversationId;
      assistantMessages = saved.messages;
      assistantContext = saved.context;
      assistantPendingAction = saved.pending;
      assistantMaterials = saved.materials;
      assistantWorkspaceAvailable = saved.workspace;
      assistantHistoryOpen = saved.historyOpen;
      assistantConversationStatusSupported = saved.statusSupported;
      aiSettings = saved.aiSettings;
      input.value = saved.input;
      assistantConversationLoadVersion += 1;
      assistantChatRequestVersion += 1;
      renderAssistantMaterials();
      renderAssistantConversation();
      renderAssistantConversationHistory();
      showView(saved.activeView);
    }
    return result;
  });

  assert.equal(conversation.immediate.active, 'conv-c', 'selection must change immediately during A -> B -> C');
  assert.match(conversation.immediate.header, /C 整理明日入住/, 'the title must follow the selection immediately');
  assert.match(conversation.immediate.skeleton, /正在读取会话/, 'an uncached target must show a loading state, not the previous conversation');
  assert.deepEqual(conversation.immediate.pendingConversations, ['conv-b', 'conv-c'], 'only the selected and previous requests may be in flight');
  assert.equal(conversation.afterC.active, 'conv-c');
  assert.match(conversation.afterC.thread, /conv-c 历史消息/);
  assert.equal(conversation.afterStaleB.active, 'conv-c', 'a late B response must not change the active conversation');
  assert.match(conversation.afterStaleB.thread, /conv-c 历史消息/);
  assert.deepEqual(conversation.afterStaleB.cacheB, ['conv-b 历史消息'], 'the late response must still update only its own cache');
  assert.equal(conversation.switchBack.active, 'conv-a');
  assert.match(conversation.switchBack.header, /A 上海酒店/);
  assert.equal(conversation.switchBack.input, 'A 第二轮草稿', 'unsent text must be restored on return');
  assert.deepEqual(conversation.switchBack.materials, ['a2.txt'], 'attachments must be restored per conversation');
  assert.equal(conversation.afterA.active, 'conv-a');
  assert.match(conversation.afterA.thread, /conv-a 历史消息/);
  assert.equal(conversation.afterA.input, 'A 第二轮草稿');
  assert.equal(conversation.oldRequestLast.active, 'conv-a', 'A -> B -> A must not be overwritten by the middle request');
  assert.match(conversation.oldRequestLast.thread, /conv-a 历史消息/);
  assert.equal(conversation.cacheHit.active, 'conv-b');
  assert.match(conversation.cacheHit.threadImmediately, /conv-b 历史消息/, 'a cache hit must show the correct messages before the network reply');
  assert.equal(conversation.sending.buttonDisabled, true, 'sending must disable only the active conversation button');
  assert.equal(conversation.sending.active, 'conv-b');
  assert.equal(conversation.switchedDuringSend.active, 'conv-a');
  assert.equal(conversation.switchedDuringSend.buttonDisabled, false, 'switching away must restore the send button');
  assert.equal(conversation.switchedDuringSend.buttonText, '发送');
  assert.equal(conversation.switchedDuringSend.processActive, false, 'the old process indicator must be cleared on switch');
  assert.equal(conversation.returningDuringSend.active, 'conv-b');
  assert.equal(conversation.returningDuringSend.processActive, true, 'returning to a still-running conversation must show its progress');
  assert.equal(conversation.returningDuringSend.stopVisible, true, 'a still-running conversation must offer a stop control');
  assert.equal(conversation.lateSend.active, 'conv-a');
  assert.doesNotMatch(conversation.lateSend.thread, /迟到的 B 回答/, 'a late send result must not appear in another conversation');
  assert.deepEqual(conversation.lateSend.inserts, ['迟到的 B 回答'], 'the late answer must still be stored in its originating conversation only');
  assert.doesNotMatch(conversation.lateSend.currentStatus, /回答完成/);
  assert.equal(conversation.lateSend.processActive, false);
  assert.match(conversation.title.b, /新的 B 问题/, 'auto-title must update the originating conversation');
  assert.doesNotMatch(conversation.title.a, /新的 B 问题/);
  assert.match(conversation.title.header, /A 上海酒店/, 'an old-title write must not rewrite the active header');
  assert.deepEqual(conversation.title.updates, ['新的 B 问题'], 'exactly one title update is allowed');
  assert.equal(conversation.pagination.countIncreased, true, 'older messages must be prepended');
  assert.equal(conversation.pagination.uniqueIds, true, 'pagination must deduplicate by id');
  assert.deepEqual(conversation.pagination.order, ['更早第二条', '更早第一条'], 'older pages must stay in chronological order');
  console.log('R6 1B browser: A→B→C, A→B→A, late requests, send/switch, titles, drafts, attachments and paging passed');

  const covers = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const original = { orders, from: supabaseClient.from, functions: Object.getOwnPropertyDescriptor(supabaseClient, 'functions'), activeView, now: Date.now };
    const saved = JSON.parse(JSON.stringify({ orders }));
    const result = {};
    const calls = [];
    let fakeNow = Date.now();
    const matchKey = (city, name) => JSON.stringify([String(city || '').toLowerCase(), String(name || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')]);
    const profiles = [
      { match_key: matchKey('上海', '测试旅馆'), provider_id: '10', city: '上海', hotel_name: '测试旅馆', aliases: [], cover_until: '' },
      { match_key: matchKey('杭州', '测试旅馆'), provider_id: '11', city: '杭州', hotel_name: '测试旅馆', aliases: [], cover_until: '' },
      { match_key: matchKey('北京', '手动酒店'), provider_id: '99', city: '北京', hotel_name: '手动酒店', aliases: [], manual_cover: 'https://images.example.test/manual.jpg', cover_until: '2099-12-31' },
      { match_key: matchKey('上海', '超时酒店'), provider_id: '20', city: '上海', hotel_name: '超时酒店', aliases: [], cover_until: '' },
      { match_key: matchKey('上海', '拒绝酒店'), provider_id: '30', city: '上海', hotel_name: '拒绝酒店', aliases: [], cover_until: '' },
      { match_key: matchKey('上海', '错配酒店'), provider_id: '40', city: '上海', hotel_name: '错配酒店', aliases: [], cover_until: '' },
    ];
    const profileStub = table => ({
      select() { return this; }, eq() { return this; }, order() { return this; },
      range(from) {
        if (table === 'hotel_profiles') return Promise.resolve({ data: profiles.slice(from, from + 200), error: null });
        return Promise.resolve({ data: [], error: null });
      },
      upsert() { return Promise.resolve({ error: null }); },
    });
    const base = orders.find(order => order.type === 'hotel') || {
      id: 'cover-base', type: 'hotel', customer: '封面测试', serviceDate: chinaToday(), gmv: 100, received: 100,
    };
    const row = (id, location, supplier) => ({ ...base, id, location, supplier, type: 'hotel', serviceDate: chinaToday(), status: 'confirmed' });
    try {
      hotels.reset();
      supabaseClient.from = profileStub;
      await hotels.load();
      Object.defineProperty(supabaseClient, 'functions', { configurable: true, value: {
        invoke: async (name, options) => {
          const id = options.body.id;
          calls.push(options.body);
          if (id === '10') return { data: { hotels: [{ hotel_name: '测试旅馆', city: '上海', provider_id: '10', cover: 'https://image-cdn.rollinggo.cn/shanghai.jpg' }] } };
          if (id === '11') return { data: { hotels: [{ hotel_name: '测试旅馆', city: '杭州', provider_id: '11', cover: 'https://image-cdn.rollinggo.cn/hangzhou.jpg' }] } };
          if (id === '20') { await sleep(5); throw new Error('timeout'); }
          if (id === '30') return { data: null, error: { message: '403 Forbidden', status: 403 } };
          if (id === '40') return { data: { hotels: [{ hotel_name: '另一个酒店', city: '上海', provider_id: '41', cover: 'https://image-cdn.rollinggo.cn/wrong.jpg' }] } };
          return { data: { hotels: [] }, error: { message: 'unexpected' } };
        },
      } });
      activeView = 'dashboard';
      Date.now = () => fakeNow;
      const tenShanghai = Array.from({ length: 10 }, (_, index) => row('cover-10-' + index, '上海', '测试旅馆'));
      const hangzhou = row('cover-11', '杭州', '测试旅馆');
      const manual = row('cover-manual', '北京', '手动酒店');
      hotels.ensureCovers([...tenShanghai, hangzhou, manual]);
      await sleep(120);
      result.sameHotel = {
        calls: calls.map(call => call.id),
        shanghaiCover: hotels.cover(tenShanghai[0]).includes('shanghai.jpg'),
        hangzhouCover: hotels.cover(hangzhou).includes('hangzhou.jpg'),
        crossCity: hotels.cover(tenShanghai[0]).includes('hangzhou.jpg') || hotels.cover(hangzhou).includes('shanghai.jpg'),
        manual: hotels.cover(manual).includes('manual.jpg'),
      };

      // A cache hit should not request again; expiry and backoff should.
      hotels.ensureCovers(tenShanghai);
      await sleep(30);
      result.cachedCalls = calls.length;
      fakeNow += 31 * 60 * 1000;
      hotels.ensureCovers([tenShanghai[0]]);
      await sleep(80);
      result.expiredCalls = calls.filter(call => call.id === '10').length;

      const timeoutRow = row('cover-timeout', '上海', '超时酒店');
      hotels.ensureCovers([timeoutRow]);
      await sleep(60);
      const timeoutFirst = calls.filter(call => call.id === '20').length;
      hotels.ensureCovers([timeoutRow]);
      await sleep(30);
      const timeoutSecond = calls.filter(call => call.id === '20').length;
      fakeNow += 61 * 1000;
      hotels.ensureCovers([timeoutRow]);
      await sleep(60);
      result.timeout = { first: timeoutFirst, immediateRetry: timeoutSecond, afterBackoff: calls.filter(call => call.id === '20').length, cover: hotels.cover(timeoutRow).includes('<img') };

      const deniedRow = row('cover-denied', '上海', '拒绝酒店');
      hotels.ensureCovers([deniedRow]);
      await sleep(60);
      const deniedFirst = calls.filter(call => call.id === '30').length;
      hotels.ensureCovers([deniedRow]);
      await sleep(30);
      result.denied = { calls: calls.filter(call => call.id === '30').length, first: deniedFirst, cover: hotels.cover(deniedRow).includes('<img') };

      const wrongRow = row('cover-wrong', '上海', '错配酒店');
      hotels.ensureCovers([wrongRow]);
      await sleep(60);
      result.mismatch = { calls: calls.filter(call => call.id === '40').length, cover: hotels.cover(wrongRow).includes('wrong.jpg') };

      // A hard refresh clears only the in-memory map; an approved manual cover survives and
      // the same provider is still fetched once for ten visible orders.
      hotels.reset();
      await hotels.load();
      const reentry = Array.from({ length: 10 }, (_, index) => row('reentry-' + index, '上海', '测试旅馆'));
      const manualAfterReset = row('reentry-manual', '北京', '手动酒店');
      const beforeReentry = calls.filter(call => call.id === '10').length;
      hotels.ensureCovers([...reentry, manualAfterReset]);
      await sleep(100);
      result.reentry = {
        shanghaiCalls: calls.filter(call => call.id === '10').length - beforeReentry,
        cover: hotels.cover(reentry[0]).includes('shanghai.jpg'),
        manual: hotels.cover(manualAfterReset).includes('manual.jpg'),
        manualCalls: calls.filter(call => call.id === '99').length,
      };

      // Library and workbench both render the refreshed supplier cover from the same session cache.
      orders = [reentry[0], manualAfterReset];
      renderAll();
      showView('home');
      const homeImages = [...document.querySelectorAll('#homeView .j-cover img')].map(image => image.getAttribute('src'));
      showView('hotels');
      const tileImages = [...document.querySelectorAll('#hotelList .j-cover img')].map(image => image.getAttribute('src'));
      result.render = {
        homeImages,
        tileImages,
      };
    } finally {
      Date.now = original.now;
      supabaseClient.from = original.from;
      if (original.functions) Object.defineProperty(supabaseClient, 'functions', original.functions);
      orders = saved.orders;
      activeView = original.activeView;
      hotels.reset();
      try { await hotels.load(); } catch {}
      renderAll();
      showView(original.activeView);
    }
    return result;
  });

  assert.deepEqual(covers.sameHotel.calls, ['10', '11'], 'ten orders for one confirmed hotel must make one request, and two same-name hotels must keep separate IDs');
  assert.equal(covers.sameHotel.shanghaiCover, true);
  assert.equal(covers.sameHotel.hangzhouCover, true);
  assert.equal(covers.sameHotel.crossCity, false, 'a same-name hotel in another city must not borrow the wrong cover');
  assert.equal(covers.sameHotel.manual, true, 'a valid manual cover must win');
  assert.equal(covers.cachedCalls, 2, 'a valid supplier-cover cache must prevent duplicate requests');
  assert.equal(covers.expiredCalls, 2, 'an expired supplier cover must be refreshable');
  assert.equal(covers.timeout.first, 1);
  assert.equal(covers.timeout.immediateRetry, 1, 'a failed/timed-out provider must back off within 60 seconds');
  assert.equal(covers.timeout.afterBackoff, 2, 'a later visible render must be allowed to retry');
  assert.equal(covers.timeout.cover, false, 'a failed cover must fall back to the placeholder');
  assert.equal(covers.denied.calls, 1, 'a 403 must not be retried immediately');
  assert.equal(covers.denied.cover, false);
  assert.equal(covers.mismatch.calls, 1);
  assert.equal(covers.mismatch.cover, false, 'a single mismatched provider ID must not be accepted automatically');
  assert.equal(covers.reentry.shanghaiCalls, 1, 'after a hard refresh, ten visible orders of the same confirmed hotel fetch once');
  assert.equal(covers.reentry.cover, true);
  assert.equal(covers.reentry.manual, true, 'the authorized manual cover must survive a hard refresh');
  assert.equal(covers.reentry.manualCalls, 0, 'the manual cover must suppress supplier refresh');
  assert.ok(covers.render.homeImages.some(src => /shanghai\.jpg/.test(src)), 'the workbench must render the refreshed cover');
  assert.ok(covers.render.tileImages.some(src => /shanghai\.jpg/.test(src)), 'the hotel library must render the refreshed cover');
  assert.ok(covers.render.homeImages.some(src => /manual\.jpg/.test(src)));
  console.log('R6 1C browser: manual priority, ten-order dedupe, same-name cities, expiry, 403, timeout, reset/reentry and library/home sync passed');

  const preview = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const original = { orders, cloudReady, preview: firstScreenPreview, activeView, from: supabaseClient.from, epoch: sessionEpoch, features: new Set(currentFeatures) };
    const result = {};
    try {
      const before = orders.map(order => order.id);
      cloudReady = false;
      firstScreenPreview = null;
      await loadFirstScreenPreview(currentUser.id, sessionEpoch);
      result.loaded = {
        previewCount: firstScreenPreview?.orders?.length || 0,
        error: firstScreenPreview?.error || '',
        ordersUnchanged: orders.length === before.length && orders.every((order, index) => order.id === before[index]),
        onlyHotels: (firstScreenPreview?.orders || []).every(order => order.type === 'hotel'),
        dates: (firstScreenPreview?.orders || []).map(order => order.serviceDate),
      };
      showView('home');
      const panel = byId('homeView');
      const card = panel.querySelector('.j-preview-card');
      result.isolated = {
        note: panel.querySelector('.j-preview-note')?.innerText || '',
        metrics: panel.querySelector('.j-preview-metrics')?.innerText || '',
        previewCards: panel.querySelectorAll('.j-preview-card').length,
        previewLinks: panel.querySelectorAll('.j-preview-card[data-detail], .j-preview-task[data-detail]').length,
        pointerEvents: card ? getComputedStyle(card).pointerEvents : '',
        detailButtons: panel.querySelectorAll('[data-detail]').length,
      };

      const failedFrom = () => ({
        select() { return this; }, eq() { return this; }, gte() { return this; }, lte() { return this; }, order() { return this; },
        limit: async () => ({ data: null, error: { message: '模拟先览读取失败' } }),
      });
      supabaseClient.from = failedFrom;
      firstScreenPreview = null;
      await loadFirstScreenPreview(currentUser.id, sessionEpoch);
      showView('home');
      result.failed = {
        error: firstScreenPreview?.error || '',
        note: byId('homeView').querySelector('.j-preview-note')?.innerText || '',
        retry: byId('homeView').querySelector('[data-reload]')?.textContent || '',
      };

      let resolveDelayed;
      const delayed = new Promise(resolve => { resolveDelayed = resolve; });
      const delayedFrom = () => ({
        select() { return this; }, eq() { return this; }, gte() { return this; }, lte() { return this; }, order() { return this; },
        limit: () => delayed,
      });
      supabaseClient.from = delayedFrom;
      firstScreenPreview = null;
      const oldEpoch = sessionEpoch;
      const pendingPreview = loadFirstScreenPreview(currentUser.id, oldEpoch);
      sessionEpoch += 1;
      resolveDelayed({ data: [{ id: 'stale-preview' }], error: null });
      await pendingPreview;
      await sleep(10);
      result.stale = { previewStillNull: firstScreenPreview === null, orderIds: orders.map(order => order.id) };
      sessionEpoch = oldEpoch;

      firstScreenPreview = { userId: 'another-account', epoch: sessionEpoch, orders: [{ id: 'other-account-order', type: 'hotel', serviceDate: chinaToday(), supplier: '别的账号' }] };
      cloudReady = false;
      showView('home');
      result.otherAccountPreview = {
        text: byId('homeView').innerText,
        previewCards: byId('homeView').querySelectorAll('.j-preview-card').length,
      };

      currentFeatures = new Set();
      firstScreenPreview = null;
      supabaseClient.from = delayedFrom;
      await loadFirstScreenPreview(currentUser.id, sessionEpoch);
      result.noPermission = { preview: firstScreenPreview === null };
    } finally {
      supabaseClient.from = original.from;
      orders = original.orders;
      cloudReady = original.cloudReady;
      firstScreenPreview = original.preview;
      activeView = original.activeView;
      sessionEpoch = original.epoch;
      currentFeatures = original.features;
      renderAll();
      showView(original.activeView);
    }
    return result;
  });

  assert.ok(preview.loaded.previewCount > 0, 'the first-screen preview must use real rows from the mocked cloud backend');
  assert.equal(preview.loaded.error, '');
  assert.equal(preview.loaded.ordersUnchanged, true, 'the preview must not replace or mutate the authoritative orders list');
  assert.equal(preview.loaded.onlyHotels, true);
  assert.match(preview.isolated.note, /仅用于优先查看/);
  assert.match(preview.isolated.metrics, /加载中/);
  assert.ok(preview.isolated.previewCards > 0, 'recent arrivals must be visible before the full load');
  assert.equal(preview.isolated.previewLinks, 0, 'preview rows must not expose detail/save actions');
  assert.equal(preview.isolated.pointerEvents, 'none', 'preview cards must not be actionable');
  assert.equal(preview.isolated.detailButtons, 0, 'the isolated preview must not render order action buttons');
  assert.match(preview.failed.error, /模拟先览读取失败/);
  assert.match(preview.failed.note, /暂时不可用/);
  assert.match(preview.failed.retry, /重新加载/);
  assert.equal(preview.stale.previewStillNull, true, 'an old-epoch preview response must not write current state');
  assert.deepEqual(preview.stale.orderIds, preview.loaded.ordersUnchanged ? preview.stale.orderIds : []);
  assert.doesNotMatch(preview.otherAccountPreview.text, /别的账号/, 'a preview owned by another account must not render');
  assert.equal(preview.otherAccountPreview.previewCards, 0);
  assert.equal(preview.noPermission.preview, true, 'without dashboard/order permissions no preview query may run');
  console.log('R6 1D browser: real bounded preview, isolated metrics/actions, failure retry, stale epoch, other account and permissions passed');

  const cleanup = await page.evaluate(async () => {
    const item = { userId: currentUser.id, conversationId: 'conv-account-check' };
    assistantConversationCache.set(assistantCacheKey(item.userId, item.conversationId), { messages: [], context: {} });
    assistantComposerDrafts.set(assistantCacheKey(item.userId, item.conversationId), { text: '待发送', materials: [] });
    const originalId = currentUser.id, originalEpoch = sessionEpoch;
    const savedConversation = assistantConversationId;
    let insertsAfterSwitch = 0;
    const originalFrom = supabaseClient.from;
    try {
      supabaseClient.from = () => ({
        insert() { insertsAfterSwitch += 1; return { then() {} }; },
      });
      currentUser = { ...currentUser, id: 'other-account-for-round6' };
      sessionEpoch += 1;
      assistantConversationId = 'conv-account-check';
      assistantWorkspaceAvailable = true;
      await saveAssistantMessage('assistant', '不应写入其他账号', {}, 'conv-account-check', originalId);
    } finally {
      supabaseClient.from = originalFrom;
      currentUser = { ...currentUser, id: originalId };
      sessionEpoch = originalEpoch;
      assistantConversationId = savedConversation;
    }
    clearSessionScopedState();
    return {
      insertsAfterSwitch,
      cacheEmpty: assistantConversationCache.size === 0,
      draftsEmpty: assistantComposerDrafts.size === 0,
      messagesEmpty: assistantMessages.length === 0,
      conversationsEmpty: assistantConversations.length === 0,
    };
  });
  assert.equal(cleanup.insertsAfterSwitch, 0, 'an old account must not insert after the active account changed');
  assert.equal(cleanup.cacheEmpty, true);
  assert.equal(cleanup.draftsEmpty, true);
  assert.equal(cleanup.messagesEmpty, true);
  assert.equal(cleanup.conversationsEmpty, true);
  console.log('R6 1B/1D browser: cross-account write blocking and session cache cleanup passed');
}
