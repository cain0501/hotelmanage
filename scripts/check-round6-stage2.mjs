import assert from 'node:assert/strict';

// Round 6 stage 2 browser behaviour: searchable/grouped history, safe markdown,
// table copy/export, IME-safe composer and the task drawer.
export async function checkRound6Stage2(page) {
  const ui = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      conversations: assistantConversations,
      conversationId: assistantConversationId,
      messages: assistantMessages,
      historyQuery: assistantHistoryQuery,
      historyOpen: assistantHistoryOpen,
      materials: assistantMaterials,
      aiDraft,
      input: byId('aiAccountingText').value,
      activeView,
      features: new Set(currentFeatures),
      copy: copyAssistantText,
      run: runUnifiedAi,
      hasMore: assistantMessageHasMore,
      aiEnabled: aiSettings.enabled,
      fetch: window.fetch,
    };
    const out = {};
    let originalCreate, originalClick, originalRun = runUnifiedAi;
    try {
      showView('ai');
      const now = new Date();
      const todayIso = now.toISOString();
      const yesterdayIso = new Date(now.getTime() - 86400000).toISOString();
      const olderIso = new Date(now.getTime() - 8 * 86400000).toISOString();
      assistantConversations = [
        { id: 'hist-1', title: '广州瑰丽 · 明日入住', summary: '核对 2027-01-02 的入住和尾款', status: 'active', updated_at: todayIso, created_at: todayIso },
        { id: 'hist-2', title: '酒店跟进', summary: '杭州 1 月 3 日待确认', status: 'active', updated_at: todayIso, created_at: todayIso },
        { id: 'hist-3', title: '酒店跟进', summary: '上海 1 月 4 日改价', status: 'active', updated_at: yesterdayIso, created_at: yesterdayIso },
        { id: 'hist-4', title: '上周报表复核', summary: '', status: 'active', updated_at: olderIso, created_at: olderIso },
        { id: 'hist-5', title: '已归档测试', summary: '', status: 'archived', updated_at: olderIso, created_at: olderIso },
      ];
      assistantConversationId = 'hist-1';
      assistantHistoryOpen = true;
      assistantHistoryQuery = '';
      renderAssistantConversationHistory();
      const panel = byId('assistantConversationHistory');
      out.history = {
        groups: [...panel.querySelectorAll('.assistant-history-date')].map(node => node.textContent),
        count: panel.querySelectorAll('.assistant-history-open').length,
        duplicateHint: [...panel.querySelectorAll('.assistant-history-open')].filter(node => node.title.startsWith('酒店跟进')).map(node => node.title),
        searchValue: byId('assistantHistorySearch').value,
        firstTitleAttribute: panel.querySelector('.assistant-history-open')?.getAttribute('title') || '',
      };
      const search = byId('assistantHistorySearch');
      search.value = '杭州';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      out.search = {
        text: panel.innerText,
        count: panel.querySelectorAll('.assistant-history-open').length,
        emptySearch: (() => {
          search.value = '完全不存在的关键词';
          search.dispatchEvent(new Event('input', { bubbles: true }));
          return panel.innerText;
        })(),
      };
      search.value = '';
      search.dispatchEvent(new Event('input', { bubbles: true }));

      const longTail = '这是用于验证长回复折叠和最后一条消息可回看的合成文本。'.repeat(80);
      assistantMessages = [{
        id: 'md-1', role: 'assistant', created_at: todayIso, metadata: {},
        content: '## 房态核对\n\n<img src=x onerror="alert(1)"> <script>alert(2)</script>\n\n[危险](javascript:alert(3)) [安全链接](https://example.test/a?x=1&y=2)\n\n| 项目 | 金额 | 备注 |\n|---|---:|---|\n| 甲 | -300 | **不可取消** |\n| 乙 | | <b>原始 HTML</b> |\n\n- 列表一\n- 列表二\n\n1. 第一步\n2. 第二步\n\n' + longTail,
      }];
      assistantMessageHasMore = false;
      renderAssistantConversation();
      const thread = byId('assistantConversation');
      out.markdown = {
        img: thread.querySelectorAll('img').length,
        script: thread.querySelectorAll('script').length,
        unsafeHref: [...thread.querySelectorAll('a')].filter(link => /^(javascript|data):/i.test(link.getAttribute('href') || '')).length,
        safeHref: thread.querySelector('a[href^="https://example.test/"]')?.getAttribute('href') || '',
        table: Boolean(thread.querySelector('.assistant-md-table')),
        rightAligned: thread.querySelectorAll('.assistant-md-table .align-right').length,
        missing: thread.querySelectorAll('.assistant-missing').length,
        list: Boolean(thread.querySelector('.assistant-md ul li')) && Boolean(thread.querySelector('.assistant-md ol li')),
        details: Boolean(thread.querySelector('details.assistant-long-content')),
        copyButton: Boolean(thread.querySelector('[data-copy-assistant-message]')),
        rawScriptText: thread.innerText.includes('<script>'),
      };

      let copied = '';
      copyAssistantText = async text => { copied = String(text); return true; };
      thread.querySelector('[data-copy-assistant-message]').click();
      await sleep(0);
      out.copyMessage = { copiedStart: copied.slice(0, 18), matches: copied === assistantMessages[0].content };

      const queryHtml = renderAssistantQueryResults([{
        kind: 'orders', title: '订单查询', matched_count: 2, start: '2027-01-01', end: '2027-01-31',
        orders: [
          { order_code: '=1+1', customer: '合成客户甲', supplier: '合成酒店', service_date: '2027-01-01', payment_status: 'unpaid', payment_status_label: '未收款', gmv: 1200, received: 200 },
          { order_code: 'ORD-2', customer: '合成客户乙', supplier: '', service_date: '2027-01-02', payment_status: 'paid', payment_status_label: '已收款', gmv: null, received: null },
        ],
      }]);
      const holder = document.createElement('div');
      holder.innerHTML = queryHtml;
      document.body.appendChild(holder);
      out.query = {
        card: holder.querySelectorAll('.assistant-query-card').length,
        table: holder.querySelectorAll('.assistant-md-table').length,
        total: holder.innerText.includes('本表合计'),
        missing: holder.querySelectorAll('.assistant-missing').length,
        numeric: holder.querySelectorAll('[data-numeric="true"]').length,
        exportButtons: holder.querySelectorAll('[data-export-table]').length,
      };

      let tableCopied = '';
      copyAssistantText = async text => { tableCopied = String(text); return true; };
      holder.querySelector('[data-copy-table]').click();
      await sleep(0);
      out.copyTable = { text: tableCopied };

      const originalCreate = URL.createObjectURL;
      const originalAnchorClick = HTMLAnchorElement.prototype.click;
      let blob = null, download = '';
      URL.createObjectURL = value => { blob = value; return 'blob:round6'; };
      HTMLAnchorElement.prototype.click = function click() { download = this.download; };
      holder.querySelector('[data-export-table]').click();
      await sleep(0);
      const csv = blob ? await blob.text() : '';
      URL.createObjectURL = originalCreate;
      HTMLAnchorElement.prototype.click = originalAnchorClick;
      out.csv = { download, csv };

      currentFeatures = new Set([...currentFeatures].filter(feature => feature !== 'orders.view'));
      const denied = document.createElement('div');
      denied.innerHTML = renderAssistantQueryResults([{ kind: 'orders', title: '无权限导出', matched_count: 1, orders: [{ order_code: 'ORD-3', gmv: 10 }] }]);
      out.permission = { exportButtons: denied.querySelectorAll('[data-export-table]').length, copyButtons: denied.querySelectorAll('[data-copy-table]').length };
      currentFeatures = saved.features;
      holder.remove();

      const input = byId('aiAccountingText');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const baseHeight = parseFloat(input.style.height || '0');
      input.value = Array.from({ length: 9 }, () => '需要自动增高的长文本').join('\n');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      out.composer = { baseHeight, grownHeight: parseFloat(input.style.height || '0') };

      let sends = 0;
      originalRun = runUnifiedAi;
      runUnifiedAi = async () => { sends += 1; };
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
      const composingFlag = sends;
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const composingEvent = sends;
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
      const shiftEnter = sends;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      out.ime = { composingFlag, composingEvent, shiftEnter, plainEnter: sends };
      runUnifiedAi = originalRun;

      assistantMaterials = [
        { name: 'a.pdf', pages: 1, redactions: 2, text: '材料甲' },
        { name: 'b.pdf', pages: 2, redactions: 1, text: '材料乙' },
      ];
      renderAssistantMaterials();
      byId('assistantMaterialList').querySelector('[data-remove-assistant-material="0"]').click();
      out.materials = { names: assistantMaterials.map(item => item.name), list: byId('assistantMaterialList').innerText };

      aiSettings.enabled = true;
      let fetches = 0, firstSignal = null;
      window.fetch = (url, options) => {
        if (!String(url).includes('/functions/v1/ai-accounting')) return saved.fetch(url, options);
        fetches += 1;
        if (fetches === 1) {
          firstSignal = options?.signal || null;
          return new Promise((resolve, reject) => {
            options?.signal?.addEventListener('abort', () => {
              const error = new Error('aborted'); error.name = 'AbortError'; reject(error);
            });
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({ data: { answer: '重试成功' }, tool_calls: [] }) });
      };
      const stopRun = runAssistantChat('停止与重试测试', '', { conversationId: assistantConversationId, userId: currentUser.id, epoch: sessionEpoch });
      await sleep(20);
      const stopVisible = !byId('aiStopButton').hidden;
      byId('aiStopButton').click();
      await stopRun;
      await sleep(10);
      const stopped = {
        status: byId('aiAccountingStatus').textContent,
        retryVisible: !byId('aiRetryButton').hidden,
        processStatus: assistantActiveProcess?.status || '',
        signalAborted: Boolean(firstSignal?.aborted),
      };
      byId('aiRetryButton').click();
      await sleep(80);
      out.stopRetry = {
        stopVisible, stopped, fetches, retryStatus: byId('aiAccountingStatus').textContent,
        retryVisible: !byId('aiRetryButton').hidden,
        retryMessage: assistantMessages.some(message => message.content === '重试成功'),
        retryProcessActive: Boolean(assistantActiveProcess),
      };
    } finally {
      if (originalCreate) URL.createObjectURL = originalCreate;
      if (originalClick) HTMLAnchorElement.prototype.click = originalClick;
      runUnifiedAi = originalRun;
      copyAssistantText = saved.copy;
      window.fetch = saved.fetch;
      aiSettings.enabled = saved.aiEnabled;
      assistantConversations = saved.conversations;
      assistantConversationId = saved.conversationId;
      assistantMessages = saved.messages;
      assistantHistoryQuery = saved.historyQuery;
      assistantHistoryOpen = saved.historyOpen;
      assistantMaterials = saved.materials;
      aiDraft = saved.aiDraft;
      currentFeatures = saved.features;
      assistantMessageHasMore = saved.hasMore;
      byId('aiAccountingText').value = saved.input;
      syncAiComposerHeight();
      renderAssistantMaterials();
      renderAssistantConversationHistory();
      renderAssistantConversation();
      showView(saved.activeView);
    }
    return out;
  });

  assert.equal(ui.history.groups.length, 3, 'history must group by Beijing calendar day');
  assert.equal(ui.history.groups[0], '今天');
  assert.equal(ui.history.groups[1], '昨天');
  assert.match(ui.history.groups[2], /^\d{2}\/\d{2}$/);
  assert.equal(ui.history.count, 5);
  assert.equal(ui.history.duplicateHint.length, 2, 'duplicate titles must expose a second context line');
  assert.ok(ui.history.duplicateHint.every(title => title.includes('酒店跟进') && /(\d{2}:\d{2}|\d{2}-\d{2}|\d{2}\/\d{2})/.test(title)), 'duplicate context must contain a date/time and summary');
  assert.match(ui.history.firstTitleAttribute, /广州瑰丽 · 明日入住/);
  assert.match(ui.search.text, /杭州/);
  assert.doesNotMatch(ui.search.text, /广州瑰丽|上周报表/);
  assert.equal(ui.search.count, 1, 'history search must filter conversations');
  assert.match(ui.search.emptySearch, /没有匹配的会话/);
  assert.equal(ui.markdown.img, 0, 'model HTML images must not be inserted');
  assert.equal(ui.markdown.script, 0, 'model script HTML must not be inserted');
  assert.equal(ui.markdown.unsafeHref, 0, 'dangerous link schemes must not be clickable');
  assert.match(ui.markdown.safeHref, /https:\/\/example\.test\/a\?x=1&y=2/);
  assert.equal(ui.markdown.table, true);
  assert.ok(ui.markdown.rightAligned > 0, 'amount columns must be right aligned');
  assert.ok(ui.markdown.missing > 0, 'missing values must be visibly marked');
  assert.equal(ui.markdown.list, true, 'ordered and unordered lists must render');
  assert.equal(ui.markdown.details, true, 'long messages must be collapsible');
  assert.equal(ui.markdown.copyButton, true);
  assert.equal(ui.markdown.rawScriptText, true, 'escaped hostile markup may remain visible as text only');
  assert.equal(ui.copyMessage.matches, true, 'copy must use the original message content');
  assert.equal(ui.query.card, 1);
  assert.equal(ui.query.table, 1, 'structured query results must render as a table');
  assert.equal(ui.query.total, true, 'the table must show an explicit total row');
  assert.ok(ui.query.missing > 0, 'missing structured values must be clear');
  assert.match(ui.copyTable.text, /=1\+1/, 'table copy must include the visible cells');
  assert.match(ui.copyTable.text, /\t/, 'table copy must be tab separated');
  assert.match(ui.csv.download, /^assistant-table-\d{8}\.csv$/);
  assert.match(ui.csv.csv, /"'=1\+1"/, 'exported formula-like cells must be prefixed with an apostrophe');
  assert.doesNotMatch(ui.csv.csv, /"(?:=|\+|-|@)1\+1"/);
  assert.equal(ui.permission.exportButtons, 0, 'accounts without orders.view must not see export');
  assert.equal(ui.permission.copyButtons, 1, 'copy remains available for visible content');
  assert.ok(ui.composer.grownHeight > ui.composer.baseHeight, 'the composer must grow with content');
  assert.equal(ui.ime.composingFlag, 0, 'an Enter during IME composition must not send');
  assert.equal(ui.ime.composingEvent, 0, 'the composition flag must also suppress send');
  assert.equal(ui.ime.shiftEnter, 0, 'Shift+Enter must insert a newline, not send');
  assert.equal(ui.ime.plainEnter, 1, 'a plain Enter after composition must send once');
  assert.deepEqual(ui.materials.names, ['b.pdf'], 'attachments must be removable one by one');
  assert.match(ui.materials.list, /b\.pdf/);
  assert.equal(ui.stopRetry.stopVisible, true, 'processing must expose a stop control');
  assert.equal(ui.stopRetry.stopped.signalAborted, true, 'stop must abort the in-flight request');
  assert.match(ui.stopRetry.stopped.status, /已停止/);
  assert.equal(ui.stopRetry.stopped.processStatus, 'cancelled');
  assert.equal(ui.stopRetry.stopped.retryVisible, true, 'a stopped/failed request must keep a retry control');
  assert.equal(ui.stopRetry.fetches, 2, 'retry must send exactly one new request');
  assert.match(ui.stopRetry.retryStatus, /回答完成/);
  assert.equal(ui.stopRetry.retryVisible, false, 'a successful retry must hide retry');
  assert.equal(ui.stopRetry.retryMessage, true, 'a successful retry must add its answer to the same conversation');
  assert.equal(ui.stopRetry.retryProcessActive, false);
  console.log('R6 2 browser: grouped/searchable history, safe markdown, tables/copy/export policy, auto-grow composer, IME and attachment removal passed');

  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await page.evaluate(() => {
    window.__stage2TaskBackup = {
      aiDraft, conversations: assistantConversations, conversationId: assistantConversationId,
      activeView, messages: assistantMessages,
    };
    showView('ai');
    assistantConversations = [{ id: 'task-mobile', title: '任务抽屉测试', status: 'active', summary: '' }];
    assistantConversationId = 'task-mobile';
    assistantMessages = [];
    aiDraft = { id: 'draft-mobile', data: { intent: 'order', order: { type: 'hotel', supplier: '测试酒店', service_date: '2027-01-02', gmv: 1200, cost: 900 } } };
    renderAiDraft();
    document.getAnimations?.().forEach(animation => animation.finish());
    const inspector = byId('aiInspector');
    const panel = byId('aiDraftPanel');
    const rect = inspector.getBoundingClientRect();
    return {
      inspectorHidden: inspector.hidden,
      panelHidden: panel.hidden,
      position: getComputedStyle(inspector).position,
      bottom: Math.round(rect.bottom),
      viewport: window.innerHeight,
      label: byId('aiDraftIntent').textContent,
    };
  });
  assert.equal(mobile.inspectorHidden, false, 'a task draft must open the mobile task drawer');
  assert.equal(mobile.panelHidden, false);
  assert.equal(mobile.position, 'fixed', 'on mobile the task area must be a bottom drawer');
  assert.ok(mobile.bottom >= mobile.viewport - 2, 'the bottom drawer must sit at the viewport bottom');
  assert.match(mobile.label, /订单/);

  await page.setViewportSize({ width: 1366, height: 900 });
  const desktop = await page.evaluate(() => {
    renderAiDraft();
    const inspector = byId('aiInspector');
    const rect = inspector.getBoundingClientRect();
    return { hidden: inspector.hidden, position: getComputedStyle(inspector).position, rightGap: Math.round(window.innerWidth - rect.right) };
  });
  assert.equal(desktop.hidden, false, 'the desktop task inspector must open when a draft exists');
  assert.notEqual(desktop.position, 'fixed', 'desktop tasks belong to the right column, not the mobile drawer');

  const taskReset = await page.evaluate(() => {
    resetAiDraftUi();
    const hidden = byId('aiInspector').hidden;
    const backup = window.__stage2TaskBackup;
    assistantConversations = backup.conversations;
    assistantConversationId = backup.conversationId;
    assistantMessages = backup.messages;
    aiDraft = backup.aiDraft;
    renderAssistantConversationHistory();
    showView(backup.activeView);
    delete window.__stage2TaskBackup;
    return { hidden };
  });
  assert.equal(taskReset.hidden, true, 'the task area must be hidden when there is no task');
  console.log('R6 2 browser: task area appears only with a task; desktop right column and mobile bottom drawer passed');
}
