import assert from 'node:assert/strict';

const rateResult = {
  kind: 'hotel_rate_plans', provider: 'rollinggo', live: true, retrieved_at: '2027-01-01T02:00:00.000Z',
  hotel_id: '102906', hotel_name: '杭州西溪示例酒店', booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
  check_in: '2027-03-11', check_out: '2027-03-12', nights: 1, rooms: 1,
  // Internal raw-price view: this fixture exercises the internal comparison
  // table. Customer-priced results deliberately hide that table under the
  // Round 7 rework isolation rules.
  channel_id: 'rollinggo', channel_label: '奢隐主渠道', customer_pricing: false, booking_disabled: false,
  channels: [
    { id: 'rollinggo', label: '奢隐主渠道', kind: 'hotel', state: 'available', enabled: true, reason: '已配置只读参考价；不是锁定价。', commissionRule: '' },
    { id: 'trivago', label: '公开住宿价渠道一', kind: 'hotel', state: 'not_implemented', enabled: false, reason: '当前没有已确认的官方服务端接口或授权，未启用。', commissionRule: '' },
    { id: 'mytour', label: '权益价渠道一', kind: 'hotel', state: 'missing_authorization', enabled: false, reason: '需要本人授权，授权完成前不查询权益价。', commissionRule: '' },
  ],
  rates: [
    { rate_plan_id: 'RP_1', room_name: '双卧套房', average_price: 6243, currency: 'CNY', meal_plan: '含双早', cancel_policy: '入住前 1 天可免费取消', is_on_request: false },
    { rate_plan_id: 'RP_2', room_name: '酒店起价房型', average_price: 2447.33, currency: 'CNY', meal_plan: '无早', cancel_policy: '不可取消', is_on_request: true },
  ],
};

export async function checkRound6Stage3(page) {
  const result = await page.evaluate(async rateResult => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const input = byId('aiAccountingText'), status = byId('aiAccountingStatus');
    const saved = { enabled: aiSettings.enabled, input: input.value, statusText: status.textContent, statusClass: status.className, run: runUnifiedAi };
    const container = document.createElement('div');
    container.id = 'round6-travel-compare-fixture';
    document.body.appendChild(container);
    const out = {};
    try {
      container.innerHTML = renderAssistantTravelResults([rateResult]);
      const compare = container.querySelector('.travel-channel-compare');
      const requery = container.querySelector('[data-requery-travel]');
      const compareButtons = [...container.querySelectorAll('[data-compare-travel-rate]')];
      out.render = {
        compare: Boolean(compare),
        rows: compare?.querySelectorAll(':scope > .assistant-table-box tbody tr').length || 0,
        statusRows: compare?.querySelectorAll('.travel-channel-status tbody tr').length || 0,
        text: compare?.innerText || '',
        requeryPayload: requery ? JSON.parse(requery.dataset.requeryTravel || '{}') : null,
        compareButtons: compareButtons.length,
        cards: container.querySelectorAll('.travel-rate-card').length,
      };
      travelCompareSelection.clear();
      compareButtons[0].click();
      await sleep(0);
      out.compareAdd = { size: travelCompareSelection.size, pressed: compareButtons[0].getAttribute('aria-pressed'), text: compareButtons[0].textContent, status: status.textContent };
      compareButtons[0].click();
      await sleep(0);
      out.compareRemove = { size: travelCompareSelection.size, pressed: compareButtons[0].getAttribute('aria-pressed'), text: compareButtons[0].textContent };

      aiSettings.enabled = false;
      input.value = '原输入';
      requery.click();
      out.requeryDisabled = { input: input.value, status: status.textContent, isError: status.className.includes('error') };

      aiSettings.enabled = true;
      let calls = 0;
      runUnifiedAi = async () => { calls += 1; };
      requery.click();
      await sleep(0);
      out.requeryEnabled = { calls, input: input.value };
    } finally {
      runUnifiedAi = saved.run;
      aiSettings.enabled = saved.enabled;
      input.value = saved.input;
      status.textContent = saved.statusText;
      status.className = saved.statusClass;
      travelCompareSelection.clear();
      container.remove();
    }
    return out;
  }, rateResult);

  assert.equal(result.render.compare, true, 'the rate board must render the internal channel comparison');
  assert.equal(result.render.rows, 2, 'comparison rows must correspond to returned rate plans');
  assert.ok(result.render.statusRows >= 2, 'unavailable channels must be disclosed separately');
  assert.match(result.render.text, /全程预估（1 晚 · 1 间）/);
  assert.match(result.render.text, /未知（未配置规则）/);
  assert.match(result.render.text, /缺授权/);
  assert.match(result.render.text, /未实现/);
  assert.equal(result.render.requeryPayload.hotel_id, '102906');
  assert.equal(result.render.requeryPayload.check_in, '2027-03-11');
  assert.equal(result.render.compareButtons, 2);
  assert.equal(result.render.cards, 2);
  assert.equal(result.compareAdd.size, 1);
  assert.equal(result.compareAdd.pressed, 'true');
  assert.match(result.compareAdd.text, /已加入比较/);
  assert.equal(result.compareRemove.size, 0);
  assert.equal(result.compareRemove.pressed, 'false');
  assert.equal(result.requeryDisabled.input, '原输入', 'requery must not send when the model is disabled');
  assert.match(result.requeryDisabled.status, /请先在设置中启用模型配置/);
  assert.equal(result.requeryDisabled.isError, true);
  assert.equal(result.requeryEnabled.calls, 1, 'an enabled requery button must send one request');
  assert.match(result.requeryEnabled.input, /请重新查询酒店/);
  console.log('R6 3 browser: channel comparison table, full-stay estimate, commission disclosure, compare selection and requery passed');
}
