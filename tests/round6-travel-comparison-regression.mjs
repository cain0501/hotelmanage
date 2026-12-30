import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [source, markdownSource] = await Promise.all([
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/shared/assistant-markdown.js'), 'utf8'),
]);
const markdownContext = { URL, console };
markdownContext.globalThis = markdownContext;
markdownContext.window = markdownContext;
vm.runInNewContext(markdownSource, markdownContext);
globalThis.AssistantMarkdown = markdownContext.AssistantMarkdown;

const start = source.indexOf('function travelSafeUrl(');
const end = source.indexOf('function renderAssistantFeedback(', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const helpers = new Function('escapeHtml', `${source.slice(start, end)}\nreturn { travelRateBoard, travelRateComparisonHtml, travelNightCount };`)(escapeHtml);

const result = {
  kind: 'hotel_rate_plans', live: true, retrieved_at: '2027-01-01T02:00:00.000Z',
  hotel_id: '102906', hotel_name: '杭州示例酒店', check_in: '2027-03-11', check_out: '2027-03-13',
  nights: 2, rooms: 3, channel_id: 'rollinggo', channel_label: '奢隐主渠道',
  booking_url: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=102906',
  channels: [
    { id: 'rollinggo', label: '奢隐主渠道', state: 'available', enabled: true, reason: '只读参考价', commissionRule: '' },
    { id: 'mytour', label: '权益价渠道一', state: 'missing_authorization', enabled: false, reason: '需要本人授权', commissionRule: '' },
    { id: 'trivago', label: '公开住宿价渠道一', state: 'not_implemented', enabled: false, reason: '没有官方服务端接口', commissionRule: '' },
  ],
  rates: [
    { rate_plan_id: 'RP_1', room_name: '双卧套房', average_price: 2447.33, currency: 'CNY', meal_plan: '含双早', cancel_policy: '入住前 1 天可免费取消', is_on_request: false },
    { rate_plan_id: 'RP_2', room_name: '酒店起价房型', average_price: 6243, currency: 'CNY', meal_plan: '无早', cancel_policy: '不可取消', is_on_request: true },
  ],
};
assert.equal(helpers.travelNightCount(result), 2);
assert.equal(helpers.travelNightCount({ check_in: '2027-01-01', check_out: '2027-01-03' }), 2);

const html = helpers.travelRateBoard(result);
assert.match(html, /渠道状态与参考价（内部）/);
assert.match(html, /奢隐主渠道/);
assert.match(html, /全程预估（2 晚 · 3 间）/);
assert.match(html, /¥14,683\.98/, 'the full-stay estimate must multiply average × nights × rooms');
assert.match(html, /未知（未配置规则）/, 'unknown commission must be shown, not as zero');
assert.doesNotMatch(html, /佣金[^<]{0,20}¥0/, 'commission must not be filled with zero');
assert.match(html, /权益价渠道一/);
assert.match(html, /缺授权/);
assert.match(html, /公开住宿价渠道一/);
assert.match(html, /未实现/);
assert.match(html, /data-requery-travel="[^"]*102906/);
assert.match(html, /data-compare-travel-rate="[^"]*RP_1"/);
assert.match(html, /需人工确认，不能当作可订/);
assert.match(html, /不是多源比价结论/);
assert.match(html, /多源比价请查看同一条回答中的多源对比卡片/);
assert.doesNotMatch(html, /RollingGo|道旅/, 'user-facing comparison copy must not expose the upstream brand');
assert.doesNotMatch(html, /¥0<\/b>/, 'unknown or missing amounts must not be shown as zero');

console.log('Round 6 travel comparison table, full-stay estimate and channel disclosure regression tests passed');
