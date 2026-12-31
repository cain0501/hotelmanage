import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const rateResult = {
  kind: 'hotel_rate_plans', provider: 'rollinggo', live: true, retrieved_at: '2027-01-01T02:00:00.000Z',
  hotel_id: '102906', hotel_name: '杭州西溪示例酒店', booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
  check_in: '2027-03-11', check_out: '2027-03-12', nights: 1, rooms: 1,
  channel_id: 'rollinggo', channel_label: '奢隐主渠道', customer_pricing: false, booking_disabled: false,
  channels: [{ id: 'rollinggo', label: '奢隐主渠道', kind: 'hotel', state: 'available', enabled: true, reason: '只读参考价', commissionRule: '' }],
  rates: [
    { rate_plan_id: 'RP_1', room_name: '双卧套房', average_price: 6243, currency: 'CNY', meal_plan: '含双早', cancel_policy: '入住前 1 天可免费取消', is_on_request: false, price_nature: 'channel_cost_reference', cost_basis_available: true, inventory_status: 'known', inventory_remaining: 5, customer_total_price: 6680.01, customer_average_price: 6680.01 },
    { rate_plan_id: 'RP_2', room_name: '酒店起价房型', average_price: 2447.33, currency: 'CNY', meal_plan: '无早', cancel_policy: '不可取消', is_on_request: true, price_nature: 'channel_cost_reference', cost_basis_available: true, inventory_status: 'unknown', inventory_remaining: null, customer_total_price: 2618.64, customer_average_price: 2618.64 },
  ],
};

export async function checkRound6Stage4(page) {
  const context = await page.evaluate(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const cash = byId('cashFilter');
    const saved = {
      activeView, selectedOrderId, searchTerm, activeType, statusFilter, paymentFilter, supplierPaymentFilter,
      invoiceFilter, locationFilter, supplierFilter, dateField, dateStart, dateEnd,
      hotelSearch: byId('hotelSearch')?.value || '', contextEnabled: assistantBusinessContextEnabled,
      cash: cash ? Object.fromEntries([...cash.elements].filter(element => element.name).map(element => [element.name, element.value])) : {},
    };
    const out = {};
    try {
      showView('orders');
      searchTerm = '合成'; activeType = 'hotel'; statusFilter = 'unpaid'; paymentFilter = 'partial';
      supplierPaymentFilter = 'unpaid'; invoiceFilter = 'unissued'; locationFilter = '杭州'; supplierFilter = '示例酒店';
      dateField = 'serviceDate'; dateStart = '2027-01-01'; dateEnd = '2027-01-31';
      const order = orders.find(item => item.id === 'HT-E2E-EDIT') || orders[0];
      selectedOrderId = order?.id || null;
      renderAll();
      const ordersContext = currentBusinessContext();
      renderAssistantBusinessContext();
      out.orders = { context: ordersContext, chipText: byId('assistantBusinessContext').innerText };
      byId('assistantBusinessContext').querySelector('[data-toggle-business-context]').click();
      out.toggled = { context: currentBusinessContext(), chipText: byId('assistantBusinessContext').innerText };
      byId('assistantBusinessContext').querySelector('[data-toggle-business-context]').click();

      assistantBusinessContextEnabled = true;
      showView('ai');
      out.aiWithSelectedOrder = currentBusinessContext();
      showView('dashboard');
      out.dashboard = { context: currentBusinessContext(), selectedAfterSwitch: selectedOrderId };
      showView('ledger');
      if (cash?.elements) {
        if (cash.elements.link) cash.elements.link.value = 'order';
        if (cash.elements.keyword) cash.elements.keyword.value = '合成';
      }
      out.ledger = { context: currentBusinessContext() || null, activeView, cashExists: Boolean(cash), kindTag: cash?.elements?.kind?.tagName || '' };
      showView('calendar');
      out.calendar = { context: currentBusinessContext() || null, activeView };
      showView('hotels');
      if (byId('hotelSearch')) byId('hotelSearch').value = '示例';
      out.hotels = { context: currentBusinessContext() || null, activeView };
    } finally {
      activeView = saved.activeView;
      selectedOrderId = saved.selectedOrderId;
      searchTerm = saved.searchTerm; activeType = saved.activeType; statusFilter = saved.statusFilter;
      paymentFilter = saved.paymentFilter; supplierPaymentFilter = saved.supplierPaymentFilter;
      invoiceFilter = saved.invoiceFilter; locationFilter = saved.locationFilter; supplierFilter = saved.supplierFilter;
      dateField = saved.dateField; dateStart = saved.dateStart; dateEnd = saved.dateEnd;
      assistantBusinessContextEnabled = saved.contextEnabled;
      if (byId('hotelSearch')) byId('hotelSearch').value = saved.hotelSearch;
      if (cash?.elements) for (const [name, value] of Object.entries(saved.cash)) if (cash.elements[name]) cash.elements[name].value = value;
      showView(saved.activeView);
    }
    return out;
  });

  assert.equal(context.orders.context.view, 'orders');
  assert.equal(context.orders.context.filters.search, '合成');
  assert.equal(context.orders.context.filters.supplier, '示例酒店');
  assert.equal(context.orders.context.filters.date_start, '2027-01-01');
  assert.equal(context.orders.context.selected_order?.id !== undefined, true, 'the selected order must be visible in context when one exists');
  assert.match(context.orders.chipText, /页面：订单中心/);
  assert.match(context.orders.chipText, /订单：/);
  assert.match(context.orders.chipText, /筛选：/);
  assert.equal(context.toggled.context, null, 'removing context must stop sending business context');
  assert.match(context.toggled.chipText, /业务上下文已关闭/);
  assert.equal(context.aiWithSelectedOrder.selected_order?.id, context.orders.context.selected_order?.id, 'opening AI from an order must keep the explicitly selected order');
  assert.equal(context.dashboard.context.view, 'dashboard');
  assert.ok(context.dashboard.context.period && context.dashboard.context.period.start, 'dashboard period must be visible context');
  assert.equal(context.dashboard.selectedAfterSwitch, null, 'switching away from AI/order page must not keep a stale selected object');
  assert.ok(context.ledger.context, `ledger context missing (${JSON.stringify(context.ledger)})`);
  assert.equal(context.ledger.context.view, 'ledger');
  assert.equal(context.ledger.context.filters.keyword, '合成');
  assert.equal(context.ledger.context.filters.link, 'order');
  assert.equal(context.calendar.context.view, 'calendar');
  assert.ok(context.calendar.context.selected_date, 'calendar must expose the selected date');
  assert.equal(context.hotels.context.view, 'hotels');
  assert.equal(context.hotels.context.filters.search, '示例');
  console.log('R6 4 browser: visible/cancellable page, filters, dates and selected-order context passed');

  const quote = await page.evaluate(async rating => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const saved = {
      draft: aiDraft, quote: travelQuote, selection: new Map(travelCompareSelection), copy: copyAssistantText,
      profile: currentProfile ? { ...currentProfile } : null, features: new Set(currentFeatures),
      createUrl: URL.createObjectURL, anchorClick: HTMLAnchorElement.prototype.click,
      canvasToBlob: HTMLCanvasElement.prototype.toBlob, fillText: CanvasRenderingContext2D.prototype.fillText,
      input: byId('aiAccountingText').value, statusText: byId('aiAccountingStatus').textContent,
      statusClass: byId('aiAccountingStatus').className, quoteStatus: byId('travelQuoteStatus').textContent,
      quoteStatusClass: byId('travelQuoteStatus').className,
    };
    const container = document.createElement('div');
    container.id = 'round6-quote-fixture';
    document.body.appendChild(container);
    const out = {};
    currentProfile = { ...(currentProfile || {}), account_status: 'approved' };
    currentFeatures = new Set([...currentFeatures, 'orders.view', 'travel.raw_price']);
    try {
      container.innerHTML = renderAssistantTravelResults([rating]);
      const compareButtons = [...container.querySelectorAll('[data-compare-travel-rate]')];
      travelCompareSelection.clear();
      compareButtons[0].click();
      await sleep(0);
      const selectedPlan = travelCompareSelection.values().next().value;
      out.selected = { size: travelCompareSelection.size, hasPlan: Boolean(selectedPlan?.hotel_id) };
      container.querySelector('[data-open-travel-quote]').click();
      await sleep(0);
      out.dialogOpen = byId('travelQuoteDialog').open;
      out.defaultValidUntil = byId('travelQuoteValidUntil').value;
      byId('travelQuotePrice').value = '9999';
      byId('travelQuotePrice').dispatchEvent(new Event('input', { bubbles: true }));
      out.locked = { disabled: byId('travelQuotePrice').disabled, priceLocked: travelQuote?.priceLocked === true };
      const preview = byId('travelQuotePreview').innerText;
      out.preview = { text: preview, hasPrice: /6,680\.01/.test(preview), hasCost: /6,243|成本|佣金|利润|供应商|rate_plan_id|channel_label|平均价/.test(preview) };
      const quoteView = currentTravelQuoteView();
      out.quoteView = quoteView;
      out.plain = quoteView.ok ? travelQuotePlainText(quoteView.view) : '';
      const copied = [];
      copyAssistantText = async text => { copied.push(String(text)); return true; };
      byId('travelQuoteDialog').querySelector('[data-copy-travel-quote]').click();
      await sleep(0);
      out.copy = { count: copied.length, text: copied[0] || '' };

      let blob = null, download = '';
      URL.createObjectURL = value => { blob = value; return 'blob:quote-test'; };
      HTMLAnchorElement.prototype.click = function click() { download = this.download; };
      byId('travelQuoteDialog').querySelector('[data-export-travel-quote]').click();
      await sleep(0);
      out.export = { download, text: blob ? await blob.text() : '' };

      const drawn = [];
      CanvasRenderingContext2D.prototype.fillText = function fillText(text, ...rest) {
        if (this.canvas?.width === 1240) drawn.push(String(text));
        return saved.fillText.call(this, text, ...rest);
      };
      HTMLCanvasElement.prototype.toBlob = function toBlob(callback) { callback(new Blob(['synthetic-png'], { type: 'image/png' })); };
      download = '';
      blob = null;
      byId('travelQuoteDialog').querySelector('[data-download-travel-quote-image]').click();
      await sleep(20);
      out.image = { download, drawn: drawn.join('\n'), blobType: blob?.type || '' };
      CanvasRenderingContext2D.prototype.fillText = saved.fillText;
      HTMLCanvasElement.prototype.toBlob = saved.canvasToBlob;
      URL.createObjectURL = saved.createUrl;
      HTMLAnchorElement.prototype.click = saved.anchorClick;

      byId('travelQuoteDialog').querySelector('[data-draft-travel-quote]').click();
      await sleep(0);
      out.draft = {
        open: byId('travelQuoteDialog').open,
        id: aiDraft?.id,
        intent: aiDraft?.data?.intent,
        order: aiDraft?.data?.order || null,
      };
      // A draft is never auto-saved; the internal order form still owns the final save.
      out.draftSavedOrder = Boolean(document.querySelector('#orderForm[data-saving="true"]'));

      // Expired quote must block preview/copy/export/draft, and never create a new draft.
      const beforeExpiredDraft = aiDraft;
      travelQuote.validUntil = '2026-01-01';
      byId('travelQuoteValidUntil').value = '2026-01-01';
      out.expired = { view: currentTravelQuoteView(), previewText: (syncTravelQuoteFromForm(), byId('travelQuotePreview').innerText), draftUnchanged: aiDraft === beforeExpiredDraft };
      byId('travelQuoteDialog').querySelector('[data-draft-travel-quote]').click();
      out.expired.draftUnchangedAfterClick = aiDraft === beforeExpiredDraft;

      // A rate that still needs manual confirmation must not become a confirmed order draft.
      travelQuote.validUntil = travelQuoteDefaultValidUntil();
      travelQuote.plan.is_on_request = true;
      out.onRequest = { blockedText: (createOrderDraftFromTravelQuote(), byId('travelQuoteStatus').textContent), draftUnchanged: aiDraft === beforeExpiredDraft };
    } finally {
      copyAssistantText = saved.copy;
      currentProfile = saved.profile; currentFeatures = new Set(saved.features);
      URL.createObjectURL = saved.createUrl;
      HTMLAnchorElement.prototype.click = saved.anchorClick;
      HTMLCanvasElement.prototype.toBlob = saved.canvasToBlob;
      CanvasRenderingContext2D.prototype.fillText = saved.fillText;
      travelQuote = saved.quote;
      aiDraft = saved.draft;
      travelCompareSelection.clear();
      for (const [key, value] of saved.selection) travelCompareSelection.set(key, value);
      byId('travelQuoteDialog')?.close();
      byId('aiAccountingText').value = saved.input;
      byId('aiAccountingStatus').textContent = saved.statusText; byId('aiAccountingStatus').className = saved.statusClass;
      byId('travelQuoteStatus').textContent = saved.quoteStatus; byId('travelQuoteStatus').className = saved.quoteStatusClass;
      container.remove();
      if (aiDraft) renderAiDraft(); else resetAiDraftUi();
    }
    return out;
  }, rateResult);

  assert.equal(quote.selected.size, 1);
  assert.equal(quote.selected.hasPlan, true, 'selected comparison must carry the internal plan snapshot');
  assert.equal(quote.dialogOpen, true);
  assert.equal(quote.quoteView.ok, true, `the quote view must be valid for the selected plan: ${JSON.stringify(quote.quoteView)}`);
  assert.ok(quote.defaultValidUntil > '2026-01-01', 'a fresh quote must default to a future validity date');
  assert.equal(quote.preview.hasPrice, true, 'the customer preview must show the confirmed selling price');
  assert.equal(quote.preview.hasCost, false, `the customer preview must not contain cost, commission, supplier, profit, internal rate id or channel labels: ${quote.preview.text}`);
  assert.equal(quote.locked.disabled, true, 'an employee customer quote must lock the server-priced total');
  assert.equal(quote.locked.priceLocked, true);
  assert.match(quote.plain, /对客总价/);
  assert.doesNotMatch(quote.plain, /6,243|成本|佣金|利润|供应商|rate_plan_id|channel_label/);
  assert.equal(quote.copy.count, 1);
  assert.match(quote.copy.text, /6,680\.01/);
  assert.equal(quote.copy.text.includes('9,999'), false, 'manual override of a raw price must not enter the customer quote');
  assert.doesNotMatch(quote.copy.text, /6,243|成本|佣金|利润|供应商|rate_plan_id/);
  assert.match(quote.export.download, /^customer-quote-\d{8}\.txt$/);
  assert.match(quote.export.text, /6,680\.01/);
  assert.doesNotMatch(quote.export.text, /6,243|成本|佣金|利润|供应商|rate_plan_id/);
  assert.match(quote.image.download, /^customer-quote-\d{8}\.png$/);
  assert.match(quote.image.drawn, /对客总价 6,680\.01|对客总价 ¥6,680\.01/);
  assert.doesNotMatch(quote.image.drawn, /6,243|成本|佣金|利润|供应商|rate_plan_id/);
  assert.equal(quote.image.blobType, 'image/png');
  assert.equal(quote.draft.open, false, 'creating an order draft must close the quote dialog');
  assert.equal(quote.draft.intent, 'order');
  assert.equal(quote.draft.order.gmv, 6680.01, 'the order draft must use the server customer price as GMV');
  assert.equal(quote.draft.order.cost, 6243, 'the internal draft must carry cost separately');
  assert.equal(quote.draft.order.supplier, '杭州西溪示例酒店');
  assert.equal(quote.draft.order.product, '双卧套房');
  assert.equal(quote.draft.order.rooms, 1);
  assert.equal(quote.draft.order.nights, 1);
  assert.equal(quote.draft.order.service_date, '2027-03-11');
  assert.equal(quote.draft.id, null, 'the draft is not a saved order');
  assert.equal(quote.draftSavedOrder, false);
  assert.equal(quote.expired.view.ok, false);
  assert.match(quote.expired.view.error, /有效期已过/);
  assert.match(quote.expired.previewText, /有效期已过/);
  assert.equal(quote.expired.draftUnchanged, true, 'an expired quote must not replace the draft');
  assert.equal(quote.expired.draftUnchangedAfterClick, true);
  assert.match(quote.onRequest.blockedText, /需人工确认/);
  assert.equal(quote.onRequest.draftUnchanged, true, 'an on-request rate must not become a confirmed draft');
  console.log('R6 4 browser: plan selection, customer quote whitelist, copy/image/file export, expiry, on-request guard and order draft passed');
}

export async function checkRound6Stage4Visual(page) {
  const capture = process.env.ROUND6_CAPTURE === '1';
  const captureDir = process.env.ROUND6_CAPTURE_DIR || '';
  if (capture) {
    assert.ok(captureDir, 'ROUND6_CAPTURE_DIR is required when ROUND6_CAPTURE=1');
    await mkdir(captureDir, { recursive: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const opened = await page.evaluate(async rating => {
    window.__round6Stage4VisualBackup = {
      selection: [...travelCompareSelection.entries()], quote: travelQuote, draft: aiDraft,
      profile: currentProfile ? { ...currentProfile } : null, features: [...currentFeatures],
      quoteStatus: byId('travelQuoteStatus').textContent, quoteStatusClass: byId('travelQuoteStatus').className,
    };
    currentProfile = { ...(currentProfile || {}), account_status: 'approved' };
    currentFeatures = new Set([...currentFeatures, 'orders.view', 'travel.raw_price']);
    const container = document.createElement('div');
    container.id = 'round6-stage4-visual-fixture';
    container.innerHTML = renderAssistantTravelResults([rating]);
    document.body.appendChild(container);
    travelCompareSelection.clear();
    container.querySelector('[data-compare-travel-rate]').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    container.querySelector('[data-open-travel-quote]').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    byId('travelQuotePrice').value = '9999';
    byId('travelQuotePrice').dispatchEvent(new Event('input', { bubbles: true }));
    document.getAnimations?.().forEach(animation => animation.finish());
    return {
      open: byId('travelQuoteDialog').open,
      preview: byId('travelQuotePreview').innerText,
      locked: byId('travelQuotePrice').disabled,
      documentWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    };
  }, rateResult);
  assert.equal(opened.open, true);
  assert.equal(opened.locked, true);
  assert.match(opened.preview, /6,680\.01/);
  assert.equal(opened.preview.includes('9,999'), false);
  assert.doesNotMatch(opened.preview, /6,243|成本|佣金|利润|供应商|rate_plan_id/);
  assert.ok(opened.documentWidth <= opened.viewport + 1, 'the customer quote must fit a 390px viewport');
  if (capture) await page.screenshot({ path: join(captureDir, 'customer-quote-390.png'), fullPage: false });
  await page.setViewportSize({ width: 1366, height: 900 });
  const desktop = await page.evaluate(() => {
    document.getAnimations?.().forEach(animation => animation.finish());
    return { open: byId('travelQuoteDialog').open, documentWidth: document.documentElement.scrollWidth, viewport: window.innerWidth };
  });
  assert.equal(desktop.open, true);
  assert.ok(desktop.documentWidth <= desktop.viewport + 1, 'the customer quote must fit the desktop viewport');
  if (capture) await page.screenshot({ path: join(captureDir, 'customer-quote-1366.png'), fullPage: false });
  await page.evaluate(() => {
    byId('travelQuoteDialog')?.close();
    document.getElementById('round6-stage4-visual-fixture')?.remove();
    const backup = window.__round6Stage4VisualBackup;
    currentProfile = backup.profile;
    currentFeatures = new Set(backup.features);
    travelQuote = backup.quote;
    aiDraft = backup.draft;
    travelCompareSelection.clear();
    for (const [key, value] of backup.selection) travelCompareSelection.set(key, value);
    byId('travelQuoteStatus').textContent = backup.quoteStatus;
    byId('travelQuoteStatus').className = backup.quoteStatusClass;
    delete window.__round6Stage4VisualBackup;
    if (aiDraft) renderAiDraft(); else resetAiDraftUi();
  });
  console.log('R6 4 visual: customer quote preview fits 390/1366px and exposes only whitelisted fields');
}
