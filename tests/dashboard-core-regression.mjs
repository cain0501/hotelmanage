import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [domainSource, coreSource, appSource, html] = await Promise.all([
  readFile(resolve(root, 'public/shared/domain.js'), 'utf8'),
  readFile(resolve(root, 'public/shared/dashboard-core.js'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);
const context = {};
vm.createContext(context);
vm.runInContext(domainSource, context);
vm.runInContext(coreSource, context);
const domain = context.HotelOperationsDomain;
const factory = context.HotelOperationsDashboardCore?.createDashboardCore;
assert.equal(typeof factory, 'function', 'dashboard core module must expose its factory');

const cents = value => Math.round(Number(value) * 100);
const plain = value => JSON.parse(JSON.stringify(value));
const idList = list => Array.from(list, item => String(item.id));

const agency = (id, orderDate, serviceDate, overrides = {}) => ({
  id, type: 'hotel', status: 'confirmed', settlementMode: 'agency_pay',
  orderDate, serviceDate, customer: '合成客户', supplier: '合成酒店', product: '合成房型', booker: '测试',
  gmv: 0, cost: 0, received: 0, paymentStatus: 'unpaid', customerPaymentStatus: 'unpaid',
  supplierPaymentStatus: 'unpaid', supplierPaid: 0, commissionExpected: 0, commissionReceived: 0,
  commissionStatus: 'none', directCost: 0, profitOverride: null, ...overrides,
});
const commission = (id, orderDate, serviceDate, overrides = {}) => ({
  id, type: 'hotel', status: 'confirmed', settlementMode: 'guest_pay_commission',
  orderDate, serviceDate, customer: '合成客户', supplier: '合成酒店', product: '合成房型', booker: '测试',
  gmv: 0, cost: 0, received: 0, paymentStatus: 'not_applicable', customerPaymentStatus: 'not_applicable',
  supplierPaymentStatus: 'not_required', supplierPaid: 0, commissionExpected: 0, commissionReceived: 0,
  commissionStatus: 'pending', directCost: 0, profitOverride: null, ...overrides,
});
const orders = [
  agency('HT-2025-12-31', '2025-12-31', '2026-01-02', { gmv: 1000, cost: 600, received: 400, paymentStatus: 'partial', customerPaymentStatus: 'partial', supplierPaymentStatus: 'partial', supplierPaid: 200 }),
  agency('HT-2026-01-31', '2026-01-31', '2026-02-05', { gmv: 2000, cost: 1500 }),
  agency('HT-2026-02-28', '2026-02-28', '2026-03-01', { gmv: 700, cost: 400, received: 700, paymentStatus: 'paid', customerPaymentStatus: 'paid', supplierPaymentStatus: 'paid', supplierPaid: 400 }),
  agency('HT-2026-06-CANCELLED', '2026-06-15', '2026-06-16', { status: 'cancelled', gmv: 5000, cost: 3000, received: 1000, paymentStatus: 'partial', customerPaymentStatus: 'partial', supplierPaymentStatus: 'partial', supplierPaid: 500 }),
  agency('HT-2026-06-REFUNDED', '2026-06-20', '2026-06-21', { status: 'refunded', gmv: 9000, cost: 7000, received: 0, paymentStatus: 'refunded', customerPaymentStatus: 'refunded', supplierPaymentStatus: 'unpaid' }),
  agency('HT-2026-11-30', '2026-11-30', '2026-12-02', { gmv: 1200, cost: 900, received: 1200, paymentStatus: 'paid', customerPaymentStatus: 'paid', supplierPaymentStatus: 'paid', supplierPaid: 900 }),
  agency('HT-2026-12-01', '2026-12-01', '2026-12-02', { gmv: 1000, cost: 800, received: 1000, paymentStatus: 'paid', customerPaymentStatus: 'paid', supplierPaymentStatus: 'unpaid' }),
  agency('HT-2026-12-15', '2026-12-15', '2026-12-16', { status: 'confirming', gmv: 3000, cost: 2000, received: 1000, paymentStatus: 'partial', customerPaymentStatus: 'partial', supplierPaymentStatus: 'partial', supplierPaid: 300 }),
  commission('HT-2026-12-31-COMM', '2026-12-31', '2027-01-01', { commissionExpected: 500, commissionReceived: 200, commissionStatus: 'partial', directCost: 30 }),
  agency('HT-2026-12-20-NOFUNDS', '2026-12-20', '2026-12-21', { settlementMode: 'no_funds', gmv: 500, cost: 0, received: 0, paymentStatus: 'not_applicable', customerPaymentStatus: 'not_applicable', supplierPaymentStatus: 'not_required' }),
  agency('HT-2027-01-01', '2027-01-01', '2027-01-02', { gmv: 4000, cost: 3200, received: 4000, paymentStatus: 'paid', customerPaymentStatus: 'paid', supplierPaymentStatus: 'paid', supplierPaid: 3200 }),
  agency('HT-2027-01-15', '2027-01-15', '2027-01-16', { status: 'booked', gmv: 1600, cost: 1200 }),
  agency('HT-2027-01-31', '2027-01-31', '2027-02-01', { gmv: 2500, cost: 2000, received: 2500, paymentStatus: 'paid', customerPaymentStatus: 'paid', supplierPaymentStatus: 'paid', supplierPaid: 2000 }),
  commission('HT-2027-02-01-COMM', '2027-02-01', '2027-02-02', { commissionExpected: 800, commissionReceived: 0, commissionStatus: 'pending', directCost: 50 }),
  agency('HT-2028-02-29', '2028-02-29', '2028-03-01', { gmv: 5000, cost: 4000, received: 2500, paymentStatus: 'partial', customerPaymentStatus: 'partial', supplierPaymentStatus: 'partial', supplierPaid: 1000 }),
  agency('HT-2028-03-01-REFUNDED', '2028-03-01', '2028-03-02', { status: 'refunded', gmv: 9000, cost: 7000, received: 1000, paymentStatus: 'refunded', customerPaymentStatus: 'refunded', supplierPaymentStatus: 'unpaid' }),
  agency('HT-2027-01-20-OVERRIDE', '2027-01-20', '2027-01-21', { gmv: 1000, cost: 600, received: 1000, paymentStatus: 'paid', customerPaymentStatus: 'paid', supplierPaymentStatus: 'paid', supplierPaid: 600, profitOverride: 250 }),
  agency('HT-2028-02-01', '2028-02-01', '2028-02-02', { gmv: 600, cost: 400, received: 600, paymentStatus: 'paid', customerPaymentStatus: 'paid', supplierPaymentStatus: 'paid', supplierPaid: 400 }),
];
const otherIncomes = [
  { id: 'OI-2026-11-30', date: '2026-11-30', name: '其它收入A', amount: 200, expense: 50 },
  { id: 'OI-2026-12-15', date: '2026-12-15', name: '其它支出B', amount: 0, expense: 100 },
  { id: 'OI-2026-12-31', date: '2026-12-31', name: '其它收入C', amount: 1000, expense: 0 },
  { id: 'OI-2027-01-01', date: '2027-01-01', name: '其它收入D', amount: 500, expense: 50 },
  { id: 'OI-2027-01-31', date: '2027-01-31', name: '零净额E', amount: 0, expense: 0 },
  { id: 'OI-2028-02-29', date: '2028-02-29', name: '其它收入F', amount: 300, expense: 20 },
  { id: 'OI-2026-06-30', date: '2026-06-30', name: '其它收入G', amount: 100, expense: 0 },
];

const state = { today: '2026-12-31' };
const business = {
  profit: domain.orderProfit,
  isFailedOrder: domain.isFailedOrder,
  isCommissionOrder: domain.isCommissionOrder,
  commissionOutstanding: domain.commissionOutstanding,
  directCost: domain.directCost,
  isReceivable: domain.isReceivable,
  isPayable: domain.isPayable,
  supplierPaid: order => domain.isCommissionOrder(order) || domain.settlementMode(order) === 'no_funds' ? 0 : (Number.isFinite(Number(order.supplierPaid)) ? Number(order.supplierPaid) : 0),
  otherIncomeNet: item => Number(item.amount || 0) - Number(item.expense || 0),
};
const core = factory({ today: () => state.today, business, dateField: 'orderDate' });

assert.match(html, /shared\/dashboard-core\.js\?v=/, 'dashboard core must load as a shared browser script');
assert.ok(html.indexOf('shared/domain.js') < html.indexOf('shared/dashboard-core.js'), 'dashboard core must load after domain rules');
assert.ok(html.indexOf('shared/dashboard-core.js') < html.indexOf('app.js?v='), 'dashboard core must load before app.js');
assert.match(appSource, /dashboardCoreModule\.createDashboardCore\(/, 'the app must create the dashboard core with explicit inputs');
assert.match(appSource, /dashboardCore\.dashboardSnapshot\(\{orders,incomes:otherIncomes,window,dateField:dashboardDateField\}\)/, 'the app snapshot wrapper must delegate to the shared core');
assert.doesNotMatch(appSource, /const orderProfit=orderData\.reduce\(/, 'the app must not keep a second snapshot formula');
assert.throws(() => factory({ business }), /工作台计算缺少北京时间/, 'Beijing time must be supplied explicitly');
assert.throws(() => factory({ today: '2026-12-31', business: { profit: domain.orderProfit } }), /缺少业务规则/, 'business calculations must be supplied explicitly');

// 以下期望值由拆分前的 public/app.js 在同一固定样本上计算得到，金额统一换算为“分”。
const EXPECTED = {
  'empty-2025-10': {
    orderIds: [], incomeIds: [], receivableOrderIds: [], payableOrderIds: [], commissionOrderIds: [],
    amountsCents: { orderProfit: 0, otherNet: 0, net: 0, receivable: 0, payable: 0, commission: 0, orderRevenue: 0, supplierCost: 0, directCost: 0 },
  },
  'current-2026-12': {
    orderIds: ['HT-2026-12-01', 'HT-2026-12-15', 'HT-2026-12-31-COMM', 'HT-2026-12-20-NOFUNDS'],
    incomeIds: ['OI-2026-12-15', 'OI-2026-12-31'],
    receivableOrderIds: ['HT-2026-12-15'],
    payableOrderIds: ['HT-2026-12-01', 'HT-2026-12-15'],
    commissionOrderIds: ['HT-2026-12-31-COMM'],
    amountsCents: { orderProfit: 187000, otherNet: 90000, net: 277000, receivable: 200000, payable: 250000, commission: 30000, orderRevenue: 470000, supplierCost: 280000, directCost: 3000 },
  },
  'previous-2026-11': {
    orderIds: ['HT-2026-11-30'], incomeIds: ['OI-2026-11-30'],
    receivableOrderIds: [], payableOrderIds: [], commissionOrderIds: [],
    amountsCents: { orderProfit: 30000, otherNet: 15000, net: 45000, receivable: 0, payable: 0, commission: 0, orderRevenue: 120000, supplierCost: 90000, directCost: 0 },
  },
  'custom-2026-01': {
    orderIds: ['HT-2026-01-31'], incomeIds: [],
    receivableOrderIds: ['HT-2026-01-31'], payableOrderIds: ['HT-2026-01-31'], commissionOrderIds: [],
    amountsCents: { orderProfit: 50000, otherNet: 0, net: 50000, receivable: 200000, payable: 150000, commission: 0, orderRevenue: 200000, supplierCost: 150000, directCost: 0 },
  },
  'custom-2026-02': {
    orderIds: ['HT-2026-02-28'], incomeIds: [],
    receivableOrderIds: [], payableOrderIds: [], commissionOrderIds: [],
    amountsCents: { orderProfit: 30000, otherNet: 0, net: 30000, receivable: 0, payable: 0, commission: 0, orderRevenue: 70000, supplierCost: 40000, directCost: 0 },
  },
  'custom-2026-06-failed-only': {
    orderIds: [], incomeIds: ['OI-2026-06-30'],
    receivableOrderIds: [], payableOrderIds: [], commissionOrderIds: [],
    amountsCents: { orderProfit: 0, otherNet: 10000, net: 10000, receivable: 0, payable: 0, commission: 0, orderRevenue: 0, supplierCost: 0, directCost: 0 },
  },
  'custom-2027-01': {
    orderIds: ['HT-2027-01-01', 'HT-2027-01-15', 'HT-2027-01-31', 'HT-2027-01-20-OVERRIDE'],
    incomeIds: ['OI-2027-01-01', 'OI-2027-01-31'],
    receivableOrderIds: ['HT-2027-01-15'], payableOrderIds: ['HT-2027-01-15'], commissionOrderIds: [],
    amountsCents: { orderProfit: 195000, otherNet: 45000, net: 240000, receivable: 160000, payable: 120000, commission: 0, orderRevenue: 895000, supplierCost: 700000, directCost: 0 },
  },
  'custom-2027-02-serviceDate': {
    orderIds: ['HT-2027-01-31', 'HT-2027-02-01-COMM'], incomeIds: [],
    receivableOrderIds: [], payableOrderIds: [], commissionOrderIds: ['HT-2027-02-01-COMM'],
    amountsCents: { orderProfit: 45000, otherNet: 0, net: 45000, receivable: 0, payable: 0, commission: 80000, orderRevenue: 250000, supplierCost: 200000, directCost: 5000 },
  },
  'custom-2028-02-leap': {
    orderIds: ['HT-2028-02-29', 'HT-2028-02-01'], incomeIds: ['OI-2028-02-29'],
    receivableOrderIds: ['HT-2028-02-29'], payableOrderIds: ['HT-2028-02-29'], commissionOrderIds: [],
    amountsCents: { orderProfit: 120000, otherNet: 28000, net: 148000, receivable: 250000, payable: 300000, commission: 0, orderRevenue: 560000, supplierCost: 440000, directCost: 0 },
  },
  'custom-2028-03-refunded-only': {
    orderIds: [], incomeIds: [], receivableOrderIds: [], payableOrderIds: [], commissionOrderIds: [],
    amountsCents: { orderProfit: 0, otherNet: 0, net: 0, receivable: 0, payable: 0, commission: 0, orderRevenue: 0, supplierCost: 0, directCost: 0 },
  },
  all: {
    orderIds: ['HT-2025-12-31', 'HT-2026-01-31', 'HT-2026-02-28', 'HT-2026-11-30', 'HT-2026-12-01', 'HT-2026-12-15', 'HT-2026-12-31-COMM', 'HT-2026-12-20-NOFUNDS', 'HT-2027-01-01', 'HT-2027-01-15', 'HT-2027-01-31', 'HT-2027-02-01-COMM', 'HT-2028-02-29', 'HT-2027-01-20-OVERRIDE', 'HT-2028-02-01'],
    incomeIds: ['OI-2026-11-30', 'OI-2026-12-15', 'OI-2026-12-31', 'OI-2027-01-01', 'OI-2027-01-31', 'OI-2028-02-29', 'OI-2026-06-30'],
    receivableOrderIds: ['HT-2025-12-31', 'HT-2026-01-31', 'HT-2026-12-15', 'HT-2027-01-15', 'HT-2028-02-29'],
    payableOrderIds: ['HT-2025-12-31', 'HT-2026-01-31', 'HT-2026-12-01', 'HT-2026-12-15', 'HT-2027-01-15', 'HT-2028-02-29'],
    commissionOrderIds: ['HT-2026-12-31-COMM', 'HT-2027-02-01-COMM'],
    amountsCents: { orderProfit: 647000, otherNet: 188000, net: 835000, receivable: 870000, payable: 860000, commission: 110000, orderRevenue: 2415000, supplierCost: 1760000, directCost: 8000 },
  },
};

const inputsBefore = JSON.stringify({ orders, otherIncomes });
const cases = [
  ['empty-2025-10', { period: 'custom', month: '2025-10', dateField: 'orderDate', today: '2026-12-31' }],
  ['current-2026-12', { period: 'current', month: '2026-12', dateField: 'orderDate', today: '2026-12-31' }],
  ['previous-2026-11', { period: 'custom', month: '2026-11', dateField: 'orderDate', today: '2026-12-31' }],
  ['custom-2026-01', { period: 'custom', month: '2026-01', dateField: 'orderDate', today: '2026-12-31' }],
  ['custom-2026-02', { period: 'custom', month: '2026-02', dateField: 'orderDate', today: '2026-12-31' }],
  ['custom-2026-06-failed-only', { period: 'custom', month: '2026-06', dateField: 'orderDate', today: '2026-12-31' }],
  ['custom-2027-01', { period: 'custom', month: '2027-01', dateField: 'orderDate', today: '2026-12-31' }],
  ['custom-2027-02-serviceDate', { period: 'custom', month: '2027-02', dateField: 'serviceDate', today: '2026-12-31' }],
  ['custom-2028-02-leap', { period: 'custom', month: '2028-02', dateField: 'orderDate', today: '2026-12-31' }],
  ['custom-2028-03-refunded-only', { period: 'custom', month: '2028-03', dateField: 'orderDate', today: '2026-12-31' }],
  ['all', { period: 'all', month: '2026-12', dateField: 'orderDate', today: '2026-12-31' }],
];

for (const [label, inputs] of cases) {
  state.today = inputs.today;
  const window = core.periodWindow(inputs.period, inputs.month);
  const snapshot = core.dashboardSnapshot({ orders, incomes: otherIncomes, window, dateField: inputs.dateField });
  const expected = EXPECTED[label];
  assert.deepEqual(idList(snapshot.orders), expected.orderIds, `${label}: order IDs and their existing order must be preserved`);
  assert.deepEqual(idList(snapshot.incomes), expected.incomeIds, `${label}: other-income IDs must be preserved`);
  assert.deepEqual(idList(snapshot.receivableOrders), expected.receivableOrderIds, `${label}: receivable detail must match the receivable KPI`);
  assert.deepEqual(idList(snapshot.payableOrders), expected.payableOrderIds, `${label}: payable detail must match the payable KPI`);
  assert.deepEqual(idList(snapshot.commissionOrders), expected.commissionOrderIds, `${label}: commission detail must match the commission KPI`);
  const actualAmounts = Object.fromEntries(Object.keys(expected.amountsCents).map(key => [key, cents(snapshot[key])]));
  assert.deepEqual(actualAmounts, expected.amountsCents, `${label}: metric amounts must match the pre-split implementation`);

  // 点击后的明细来自同一份快照：金额与订单集合必须能相互回算。
  assert.equal(cents(snapshot.receivableOrders.reduce((sum, order) => sum + Math.max(0, Number(order.gmv || 0) - Number(order.received || 0)), 0)), cents(snapshot.receivable), `${label}: receivable KPI must equal its detail sum`);
  assert.equal(cents(snapshot.payableOrders.reduce((sum, order) => sum + Math.max(0, Number(order.cost || 0) - business.supplierPaid(order)), 0)), cents(snapshot.payable), `${label}: payable KPI must equal its detail sum`);
  assert.equal(cents(snapshot.commissionOrders.reduce((sum, order) => sum + business.commissionOutstanding(order), 0)), cents(snapshot.commission), `${label}: commission KPI must equal its detail sum`);
  assert.equal(cents(snapshot.net), cents(snapshot.orderProfit + snapshot.otherNet), `${label}: combined net must equal order profit plus other-income net`);
  const clickSets = {
    receivable: idList(snapshot.orders.filter(order => business.isReceivable(order))),
    payable: idList(snapshot.orders.filter(order => business.isPayable(order))),
    commission: idList(snapshot.orders.filter(order => business.isCommissionOrder(order) && business.commissionOutstanding(order) > 0)),
    hotel: idList(snapshot.orders.filter(order => order.type === 'hotel')),
    flight: idList(snapshot.orders.filter(order => order.type === 'flight')),
  };
  assert.deepEqual(clickSets.receivable, expected.receivableOrderIds, `${label}: receivable click detail must use the same order set`);
  assert.deepEqual(clickSets.payable, expected.payableOrderIds, `${label}: payable click detail must use the same order set`);
  assert.deepEqual(clickSets.commission, expected.commissionOrderIds, `${label}: commission click detail must use outstanding commission orders`);
  assert.equal(clickSets.hotel.length + clickSets.flight.length, snapshot.orders.length, `${label}: hotel and flight detail counts must add up to all active orders`);
}

state.today = '2026-12-31';
const windows = [
  ['current', '2026-12', { start: '2026-12-01', end: '2026-12-31', month: '2026-12' }, { start: '2026-11-01', end: '2026-11-30', month: '2026-11' }],
  ['custom', '2026-01', { start: '2026-01-01', end: '2026-01-31', month: '2026-01' }, { start: '2025-12-01', end: '2025-12-31', month: '2025-12' }],
  ['custom', '2028-03', { start: '2028-03-01', end: '2028-03-31', month: '2028-03' }, { start: '2028-02-01', end: '2028-02-29', month: '2028-02' }],
  ['custom', '2028-02', { start: '2028-02-01', end: '2028-02-29', month: '2028-02' }, { start: '2028-01-01', end: '2028-01-31', month: '2028-01' }],
  ['custom', '', { start: '2026-12-01', end: '2026-12-31', month: '2026-12' }, { start: '2026-11-01', end: '2026-11-30', month: '2026-11' }],
];
for (const [period, month, expected, expectedPrevious] of windows) {
  const window = core.periodWindow(period, month);
  assert.deepEqual(plain(window), expected, `${period}/${month || '<empty>'}: window bounds must be preserved`);
  assert.deepEqual(plain(core.previousWindow(window)), expectedPrevious, `${period}/${month || '<empty>'}: previous natural month must include month-end and leap-day boundaries`);
}
assert.equal(core.periodWindow('all', '2026-12'), null, 'all periods must not impose a date window');
assert.equal(core.previousWindow(null), null, 'all periods must not have a previous window');
state.today = '2027-01-01';
assert.deepEqual(plain(core.periodWindow('current', '2026-12')), { start: '2027-01-01', end: '2027-01-31', month: '2027-01' }, 'current month must use the injected Beijing date after midnight');
state.today = '2026-12-31';

// 各月窗口必须无重叠地覆盖全部有效订单，失败订单不进入任何月份。
const seen = [];
const partitionIds = {};
for (let year = 2025; year <= 2028; year += 1) {
  for (let month = 1; month <= 12; month += 1) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    const window = core.periodWindow('custom', key);
    const ids = idList(core.ordersForWindow({ orders, window, dateField: 'orderDate' }));
    if (ids.length) partitionIds[key] = ids;
    seen.push(...ids);
  }
}
assert.deepEqual(partitionIds, {
  '2025-12': ['HT-2025-12-31'],
  '2026-01': ['HT-2026-01-31'],
  '2026-02': ['HT-2026-02-28'],
  '2026-11': ['HT-2026-11-30'],
  '2026-12': ['HT-2026-12-01', 'HT-2026-12-15', 'HT-2026-12-31-COMM', 'HT-2026-12-20-NOFUNDS'],
  '2027-01': ['HT-2027-01-01', 'HT-2027-01-15', 'HT-2027-01-31', 'HT-2027-01-20-OVERRIDE'],
  '2027-02': ['HT-2027-02-01-COMM'],
  '2028-02': ['HT-2028-02-29', 'HT-2028-02-01'],
}, 'every calendar-month window must contain the same orders as before the split');
assert.equal(new Set(seen).size, seen.length, 'calendar-month windows must not overlap');
assert.deepEqual(new Set(seen), new Set(idList(core.ordersForWindow({ orders, window: null }))), 'all valid orders must belong to exactly one month window');
assert.ok(!seen.includes('HT-2026-06-CANCELLED') && !seen.includes('HT-2026-06-REFUNDED') && !seen.includes('HT-2028-03-01-REFUNDED'), 'failed orders must never enter a period aggregate');

assert.deepEqual(plain(core.periodDelta({ current: 450, previous: 0 })), { text: '↑ 新增', className: 'is-good' }, 'zero previous period must render the new-increase label');
assert.deepEqual(plain(core.periodDelta({ current: 450, previous: 0, inverse: true })), { text: '↑ 新增', className: 'is-bad' }, 'zero previous period must respect inverse metrics');
assert.deepEqual(plain(core.periodDelta({ current: 0, previous: 0 })), { text: '—', className: '' }, 'zero to zero must render a dash');
assert.deepEqual(plain(core.periodDelta({ current: 150, previous: 100 })), { text: '↑ 50.0%', className: 'is-good' });
assert.deepEqual(plain(core.periodDelta({ current: 80, previous: 100, inverse: true })), { text: '↓ 20.0%', className: 'is-good' });
assert.deepEqual(plain(core.periodDelta({ current: 80, previous: 100 })), { text: '↓ 20.0%', className: 'is-bad' });
assert.deepEqual(plain(core.periodDelta({ current: 120, previous: 100, inverse: true })), { text: '↑ 20.0%', className: 'is-bad' });
assert.deepEqual(plain(core.periodDelta({ current: 120, previous: null })), { text: '—', className: '' });
assert.deepEqual(plain(core.periodDelta({ current: 120, previous: 100, hasPeriod: false })), { text: '—', className: '' }, 'the all-period view must keep the dash instead of comparing to a previous window');

// 旧口径记录：订单收入按“利润 + 成本 + 直接费用”倒推；有利润覆盖值时会低于 GMV。
state.today = '2026-12-31';
const overrideSnapshot = core.dashboardSnapshot({ orders, incomes: otherIncomes, window: core.periodWindow('custom', '2027-01'), dateField: 'orderDate' });
assert.equal(cents(overrideSnapshot.orderRevenue), 895000, 'profit override changes derived order revenue');
assert.equal(cents(overrideSnapshot.orders.reduce((sum, order) => sum + Number(order.gmv || 0), 0)), 910000, 'GMV and derived order revenue differ when profitOverride is present');
// 旧口径记录：日期字段缺失时工作台快照会回退到 orderDate/serviceDate；这是待另行评审的既有口径。
const fallbackOrder = agency('HT-FALLBACK-2026-12', '', '2026-12-30', { gmv: 100, cost: 60, received: 100, paymentStatus: 'paid', customerPaymentStatus: 'paid', supplierPaymentStatus: 'paid', supplierPaid: 60 });
const fallbackSnapshot = core.dashboardSnapshot({ orders: [...orders, fallbackOrder], incomes: otherIncomes, window: core.periodWindow('custom', '2026-12'), dateField: 'orderDate' });
assert.ok(idList(fallbackSnapshot.orders).includes(fallbackOrder.id), 'the legacy snapshot date fallback must remain unchanged');
assert.equal(fallbackSnapshot.orders.some(order => order.id === fallbackOrder.id && !order.orderDate), true, 'fallback must not mutate the original order');

assert.equal(JSON.stringify({ orders, otherIncomes }), inputsBefore, 'dashboard calculations must not mutate their inputs');
assert.equal(orders.length, 18, 'the original order array must remain intact');
assert.equal(otherIncomes.length, 7, 'the original income array must remain intact');
console.log('Dashboard core regression tests passed');
