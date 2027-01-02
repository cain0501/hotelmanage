import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [source, html] = await Promise.all([
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);

assert.match(html, /app\.js\?v=20270102-1645/, 'the performance round must publish a fresh app bundle version');
assert.match(html, /shared\/realtime-sync\.js\?v=20261230-121/, 'the round-four realtime sync module must share the fresh cache version');
assert.match(html, /shared\/realtime-batch\.js\?v=20261230-121/, 'the realtime batch scheduler must share the fresh cache version');

const viewWrapper = source.slice(source.indexOf('const dashboardShowViewBase=showView;'), source.indexOf('function resolveDashboardColors('));
assert.doesNotMatch(viewWrapper, /if\(view==='dashboard'\)\{renderDashboard\(\)/, 'dashboard re-entry must not call a duplicate full renderDashboard');
assert.match(viewWrapper, /globalThis\.echarts&&!dashboardCharts\.size\)renderDashboardCharts\(\)/, 'same-data dashboard re-entry must only replay charts when needed');
assert.match(viewWrapper, /if\(dashboardDateKey!==null&&dashboardDateKey!==today\)viewRender\.invalidate\(\)/, 'a Beijing date change must invalidate the cached dashboard before re-entry');
assert.match(source, /function renderDashboard\(\) \{\s*dashboardDateKey=chinaToday\(\);/, 'the dashboard date key must also be initialized by the initial scheduler render');
assert.match(source, /function showView\(view\)\{[\s\S]{0,1800}renderViewIfStale\(view\);[\s\S]{0,200}if\(view==='dashboard'\)ensureDashboardCharts\(\);/, 'the scheduler must remain the single owner of stale-view rendering');

assert.match(source, /function renderOrders\(\)\{ renderOrdersBase\(\); \}/, 'renderOrders must delegate once without a second DOM decoration pass');
const ordersBase = source.slice(source.indexOf('function renderOrdersBase() {'), source.indexOf('function renderLedger() {'));
assert.match(ordersBase, /if\(compactOrderLayout\)\{[\s\S]*mobileOrderList'\)\.innerHTML=pageList\.map\(mobileOrderCard\)/, 'mobile layout must render only visible mobile cards');
assert.match(ordersBase, /else\{[\s\S]*orderTable'\)\.innerHTML=pageList\.map\(desktopOrderRow\)/, 'desktop layout must render only visible table rows');
assert.match(ordersBase, /if\(table\.innerHTML\)table\.innerHTML='';/, 'desktop layout must clear stale hidden mobile cards');
assert.match(ordersBase, /if\(mobile\.innerHTML\)mobile\.innerHTML='';/, 'mobile layout must clear stale hidden desktop rows');
assert.match(source, /compactOrderLayoutQuery\.addEventListener\('change'/, 'breakpoint changes must refresh the active layout');

const loadFunction = source.slice(source.indexOf('async function loadCloudData('), source.indexOf('function applyRealtimeOrderChange('));
assert.match(loadFunction, /return \{ status: 'session-invalid' \}/, 'cloud loads must report an invalid session separately');
assert.match(loadFunction, /stoppedStatus=\(\)=>sync===realtimeSync&&isSessionCurrent\(userId,epoch\)\?'superseded':'session-invalid'/, 'superseded loads must be distinguished from invalid sessions');
assert.match(loadFunction, /return \{ status: 'committed', userId, epoch, loadId \}/, 'only a fully committed load may report committed');
assert.match(source, /let dataRefreshed=false;[\s\S]{0,650}refreshResult\?\.status==='committed'[\s\S]{0,200}cloudDataCommitRevision>refreshCommitBaseline/, 'a superseded save refresh may rely on a newer committed load');
assert.match(source, /if\(!dataRefreshed\)viewRender\.invalidate\(\);[\s\S]{0,120}showView\('orders'\); openDetails\(order\.id\);/, 'a save without an effective refresh must invalidate hidden views and render the saved value once');
assert.doesNotMatch(source, /orderTransactionsForDetail/, 'the unused second detail transaction implementation must be removed');
assert.match(source, /const dateFmtFormatter = new Intl\.DateTimeFormat/, 'date formatting must reuse one Intl formatter');
assert.match(source, /if \(\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(key\)\) return key\.slice\(5\);/, 'plain YYYY-MM-DD display must avoid Date/Intl work');

const formatterSource = source.slice(source.indexOf('const compactCurrency'), source.indexOf('const dateFmtFormatter'));
const formatterContext = { Intl, Date, Map };
vm.createContext(formatterContext);
vm.runInContext(`${formatterSource}\nthis.__fmt = { compactCurrency };`, formatterContext);
const { compactCurrency } = formatterContext.__fmt;
assert.equal(compactCurrency(1234.6), '¥1,235');
assert.equal(compactCurrency(0), '¥0');
const dateFormatterSource = source.slice(source.indexOf('const dateFmtFormatter'), source.indexOf('const hotelDomain'));
const dateFormatterContext = { Intl, Date, Map };
vm.createContext(dateFormatterContext);
vm.runInContext(`${dateFormatterSource}\nthis.__dateFmt = dateFmt;`, dateFormatterContext);
const dateFmt = dateFormatterContext.__dateFmt;
assert.equal(dateFmt('2026-12-05'), '12-05');
assert.equal(dateFmt(''), '—');
assert.equal(dateFmt('2026-12-05'), dateFmt('2026-12-05'), 'repeated dates must stay stable through cache');

const templateSource = source.slice(source.indexOf('function desktopOrderRow(order) {'), source.indexOf('function renderOrdersBase() {'));
const templateContext = {
  escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])),
  orderCode: order => order.orderCode || order.id,
  statusText: () => '已确认',
  dateFmt: value => value ? String(value).slice(5, 10) : '—',
  compactCurrency: value => `¥${Math.round(value)}`,
  profit: order => Number(order.gmv) - Number(order.cost),
  isCommissionOrder: order => order.settlementMode === 'guest_pay_commission',
  isFailedOrder: order => ['cancelled', 'refunded'].includes(order.status),
  payment: order => order.paymentStatus,
  paymentIssue: order => Boolean(order.issue),
  paymentText: () => '已收款',
  platformName: order => (order.settlementMode === 'guest_pay_commission' ? order.commissionPlatform : order.paymentPlatform) || '未填写',
  commissionStatusText: () => '部分返佣',
  settlementText: () => '我方代付',
  supplierPaymentText: () => '未付款',
  orderCostText: () => '成本：¥800',
  typeName: () => '酒店',
  roomNights: order => Number(order.rooms) * Number(order.nights),
  invoiceStatus: order => order.invoiceStatus || 'unissued',
  invoiceText: () => '未开票',
};
vm.createContext(templateContext);
vm.runInContext(`${templateSource}\nthis.__tpl = { desktopOrderRow, mobileOrderCard };`, templateContext);
const { desktopOrderRow, mobileOrderCard } = templateContext.__tpl;
const baseOrder = {
  id: 'HT-R5-1', orderCode: 'ORD-R5-1', type: 'hotel', customer: '客户A', booker: '预订人A',
  orderDate: '2026-12-01', serviceDate: '2026-12-02', location: '城市A', supplier: '酒店A', product: '房型A',
  confirmation: '', rooms: 1, nights: 2, tickets: 0, gmv: 1000, cost: 800, received: 1000,
  paymentPlatform: '微信', paymentStatus: 'paid', settlementMode: 'agency_pay', status: 'confirmed',
  invoiceStatus: 'unissued', invoiceCompany: '', cancelPolicy: 'unknown', issue: false,
};
const desktop = desktopOrderRow(baseOrder);
assert.match(desktop, /class="clickable" data-detail="HT-R5-1"/);
assert.match(desktop, /确认号：未填写/);
assert.match(desktop, /供应商：未付款/);
assert.match(desktop, /class="money gmv-cell">¥1000<small class="gmv-cost">成本：¥800<\/small>/);
assert.match(desktop, /<span class="payment-stack"><span class="status paid">已收款<\/span><small class="payment-platform">微信<\/small>/);
assert.match(desktop, /data-open-order="HT-R5-1">查看<\/button><button class="button quiet danger" data-delete-order="HT-R5-1">删除<\/button>/);
assert.doesNotMatch(desktop, /mobile-order-card/);

const mobile = mobileOrderCard(baseOrder);
assert.match(mobile, /class="mobile-order-card" data-detail="HT-R5-1"/);
assert.match(mobile, /确认号：未填写/);
assert.match(mobile, /<small class="gmv-cost">成本：¥800<\/small>/);
assert.match(mobile, /<small>客户：已收款<\/small><small>供应商：未付款 · 微信<\/small>/);
assert.match(mobile, /data-open-order="HT-R5-1">查看详情<\/button><button class="button quiet danger" data-delete-order="HT-R5-1">删除订单<\/button>/);
assert.doesNotMatch(mobile, /<tr|<td/);

const commission = { ...baseOrder, id: 'HT-R5-2', settlementMode: 'guest_pay_commission', gmv: 0, cost: 0, received: 0, paymentPlatform: '', commissionPlatform: '返佣平台A' };
const commissionDesktop = desktopOrderRow(commission);
assert.match(commissionDesktop, /返佣平台：返佣平台A/, 'desktop commission row keeps the shared platform resolver');
assert.match(commissionDesktop, /<span class="payment-stack">[\s\S]*<small class="payment-platform">返佣平台：返佣平台A<\/small><small class="settlement-badge">我方代付<\/small><\/span>/);
assert.match(mobileOrderCard(commission), /客人前台支付 · 平台返佣[\s\S]*返佣：部分返佣/);

const failed = { ...baseOrder, id: 'HT-R5-3', status: 'cancelled', cancelPolicy: 'non_refundable', issue: true };
const failedDesktop = desktopOrderRow(failed);
assert.match(failedDesktop, /class="clickable unpaid-order cancelled-order non-refundable-order"/);
assert.match(failedDesktop, /<small class="order-status cancelled">已确认<\/small>/);
assert.match(failedDesktop, /不可取消/);
const failedMobile = mobileOrderCard(failed);
assert.match(failedMobile, /class="mobile-order-card unpaid-order cancelled-order"/);
assert.match(failedMobile, /<small class="non-refundable-badge">不可取消<\/small>/);
assert.match(failedMobile, /<span class="status cancelled">已取消<\/span>/);

const escaped = desktopOrderRow({ ...baseOrder, customer: '<img src=x onerror=1>', supplier: 'A&B', product: 'x"y' });
assert.doesNotMatch(escaped, /<img src=x/);
assert.match(escaped, /&lt;img src=x onerror=1&gt;/);
assert.match(escaped, /A&amp;B/);
assert.match(escaped, /x&quot;y/);

console.log('Round 5 performance behavior regression tests passed');
