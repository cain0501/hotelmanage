import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [domainSource, source] = await Promise.all([
  readFile(resolve(root, 'public/shared/domain.js'), 'utf8'),
  readFile(resolve(root, 'public/shared/import-core.js'), 'utf8'),
]);
const context = {};
context.crypto = globalThis.crypto;
vm.createContext(context);
vm.runInContext(domainSource, context);
vm.runInContext(source, context);
const core = context.HotelOperationsImport;
const plain = value => JSON.parse(JSON.stringify(value));
assert.ok(core, 'shared import module must load in the browser runtime');

const makeRow = ({
  orderDate = '2026-12-01', serviceDate = '2026-12-02', location = '广州', supplier = '测试酒店',
  product = 'Deluxe King', count = '1', confirmation = 'CONF-001', traveler = '虚构客户',
  cost = '300', booker = '预订员', invoice = '', paymentStatus = '已收款', platform = '微信支付',
  received = '', gmv = '800', profit = '',
} = {}) => [orderDate, serviceDate, location, supplier, product, count, confirmation, traveler, cost, booker, invoice, paymentStatus, platform, received, gmv, profit];
const map = (overrides = {}) => core.mapExcelRow(makeRow(overrides), { sourceRow: 7 });

{
  const blankStatus = map({ paymentStatus: '' });
  assert.equal(blankStatus.paymentStatus, 'unknown', 'blank payment status must not default to paid');
  assert.equal(blankStatus.received, 0);
  assert.ok(blankStatus.issues.some(issue => issue.includes('付款状态为空')));

  const unknownText = map({ paymentStatus: '待定状态' });
  assert.equal(unknownText.paymentStatus, 'unknown');
  assert.equal(unknownText.received, 0);
  assert.ok(unknownText.issues.some(issue => issue.includes('无法识别')));

  const unpaidSettlement = map({ paymentStatus: '未结清', received: '', gmv: '100' });
  assert.equal(unpaidSettlement.paymentStatus, 'unknown', '未结清 must not be treated as fully paid or fully unpaid');
  assert.equal(unpaidSettlement.received, 0);
  assert.equal(unpaidSettlement.rawPaymentStatus, '未结清');
  assert.ok(unpaidSettlement.issues.some(issue => issue.includes('需核对实际收款')));

  for (const pendingText of ['是否已收待核对', '已收待确认', '已收待核对', '是否已收']) {
    const pending = map({ paymentStatus: pendingText, received: '', gmv: '100' });
    assert.equal(pending.paymentStatus, 'unknown', `${pendingText} must stay unknown instead of falling back to paid`);
    assert.equal(pending.received, 0, `${pendingText} must not create an automatic full receipt`);
    assert.ok(pending.issues.some(issue => issue.includes('待核对')), `${pendingText} must be flagged for review`);
  }

  assert.equal(map({ paymentStatus: '已收款', received: '', gmv: '100' }).paymentStatus, 'paid');
  assert.equal(map({ paymentStatus: '已结清', received: '', gmv: '100' }).paymentStatus, 'paid');
  assert.equal(core.parseImportPaymentStatus('已收款（现金）').recognized, false, 'only exact whitelisted phrases may be treated as paid');
  assert.equal(core.parseImportPaymentStatus('已收款（现金）').status, 'unknown');

  const refunded = map({ paymentStatus: '已退款' });
  assert.equal(refunded.paymentStatus, 'refunded');
  assert.equal(refunded.received, 0);
  assert.ok(refunded.issues.some(issue => issue.includes('退款金额')));

  const zero = map({ gmv: '0' });
  assert.equal(zero.paymentStatus, 'unknown', 'zero amount with a paid label must not be treated as paid');
  assert.equal(zero.received, 0);
  assert.ok(zero.issues.some(issue => issue.includes('收款金额为 0')));

  const negative = map({ gmv: '-100' });
  assert.equal(negative.paymentStatus, 'unknown', 'negative amount must not be treated as paid');
  assert.equal(negative.received, 0);
  assert.ok(negative.issues.some(issue => issue.includes('收款金额为负数')));

  const fullPaid = map({ received: '', gmv: '100' });
  assert.equal(fullPaid.paymentStatus, 'paid');
  assert.equal(fullPaid.received, 100);
  assert.equal(fullPaid.issues.length, 0, 'a normal fully-paid row must keep its amount and have no new blocking issue');

  const partialExplicit = map({ paymentStatus: '部分收款', received: '40', gmv: '100' });
  assert.equal(partialExplicit.paymentStatus, 'partial', 'explicit received amount must drive a consistent payment status');
  assert.equal(partialExplicit.received, 40);
  assert.equal(partialExplicit.gmv - partialExplicit.received, 60, 'total 100 with 40 collected must leave 60 outstanding');
  assert.equal(partialExplicit.issues.length, 0);

  for (const [status, received] of [
    ['未收款', '100'],
    ['未结清', '100'],
    ['部分收款', '100'],
    ['已收款', '40'],
    ['未收款', '40'],
    ['部分收款', '0'],
  ]) {
    const conflictRow = map({ paymentStatus: status, received, gmv: '100' });
    assert.equal(conflictRow.paymentStatus, 'unknown', `${status}+${received} must not auto-confirm a payment status`);
    assert.equal(conflictRow.received, 0, `${status}+${received} must not create an automatic receipt`);
    assert.equal(conflictRow.rawPaymentStatus, status, 'the original status text must be preserved for review');
    assert.equal(conflictRow.rawReceived, received, 'the original received text must be preserved for review');
    assert.equal(conflictRow.paymentStatusConflict, true, `${status}+${received} must be marked as a conflict`);
    assert.ok(conflictRow.issues.some(issue => issue.includes('待核对') || issue.includes('需核对')));
  }

  for (const [status, received] of [['', '100'], ['是否已收待核对', '40'], ['待定状态', '100']]) {
    const unresolved = map({ paymentStatus: status, received, gmv: '100' });
    assert.equal(unresolved.paymentStatus, 'unknown');
    assert.equal(unresolved.received, 0, 'unresolved status must not generate an automatic receipt');
    assert.equal(unresolved.rawReceived, received);
    assert.ok(unresolved.issues.some(issue => issue.includes('原始实收金额')));
  }

  for (const received of ['1e2', '0x10', '81.555']) {
    const invalidFormat = map({ paymentStatus: '已收款', received, gmv: '100' });
    assert.equal(invalidFormat.paymentStatus, 'unknown', `${received} is not an acceptable financial input`);
    assert.equal(invalidFormat.received, 0);
    assert.equal(invalidFormat.rawReceived, received);
    assert.ok(invalidFormat.issues.some(issue => issue.includes('实收金额无效')));
  }

  for (const gmv of ['1e2', '0x10', '100.555']) {
    const invalidGmv = map({ paymentStatus: '已收款', received: '', gmv });
    assert.equal(invalidGmv.paymentStatus, 'unknown', `${gmv} must not be silently converted into a receipt`);
    assert.equal(invalidGmv.gmv, 0);
    assert.ok(invalidGmv.issues.some(issue => issue.includes('收款金额无效')));
  }

  const partialMissing = map({ paymentStatus: '部分收款', received: '', gmv: '100' });
  assert.equal(partialMissing.paymentStatus, 'partial');
  assert.equal(partialMissing.received, 0);
  assert.ok(partialMissing.issues.some(issue => issue.includes('部分收款缺少实际收款金额')));

  const unpaid = map({ paymentStatus: '未收款', gmv: '100' });
  assert.equal(unpaid.paymentStatus, 'unpaid');
  assert.equal(unpaid.received, 0);

  const invalidReceived = map({ received: 'abc', gmv: '100' });
  assert.equal(invalidReceived.paymentStatus, 'unknown', 'invalid actual received text must not fall back to paid');
  assert.equal(invalidReceived.received, 0);
  assert.ok(invalidReceived.issues.some(issue => issue.includes('实收金额无效')));

  assert.equal(map({ paymentStatus: '无需收款', received: '', gmv: '100' }).paymentStatus, 'not_applicable');
  assert.equal(map({ paymentStatus: '已付款', received: '', gmv: '100' }).paymentStatus, 'paid');
  assert.equal(fullPaid.sourceRow, 7, 'the mapper must retain the caller supplied source row');
  assert.equal(fullPaid.id, undefined, 'the row mapper must not invent a legacy IM- order id');
  assert.equal(fullPaid.orderCode, undefined, 'the row mapper must leave display codes to the batch step');
}

const header = ['下单日期', '入住日期/飞行日期', '城市', '酒店/机票', '房型', '晚数/张数', '确认号/票号', '入住人/乘机人', '成本金额', '预订人', '发票', '收款状态', '付款平台', '实收金额', '收款金额', '利润'];
const matrix = [
  ['说明：以下为合成测试数据'],
  ['第二行说明'],
  header,
  makeRow({ confirmation: 'CONF-A', paymentStatus: '已收款', received: '800', gmv: '800' }),
  [],
  makeRow({ confirmation: 'CONF-B', paymentStatus: '部分收款', received: '400', gmv: '1000' }),
];
const foundHeader = core.findImportHeader(matrix);
assert.equal(foundHeader.headerRow, 2);
assert.equal(foundHeader.columns.received, 13, 'the actual received column must be discoverable');
const extracted = core.extractImportOrders(matrix, foundHeader);
assert.equal(extracted.length, 2);
assert.deepEqual(Array.from(extracted, order => order.sourceRow), [4, 6], 'source rows must count from the worksheet before blank-row filtering');
assert.equal(extracted[0].paymentStatus, 'paid');
assert.equal(extracted[0].received, 800);
assert.equal(extracted[1].paymentStatus, 'partial');
assert.equal(extracted[1].received, 400);

{
  const mappedFor = (sourceRow, confirmation, gmv = '800') =>
    core.mapExcelRow(makeRow({ confirmation, gmv, paymentStatus: '已收款', received: '' }), { sourceRow });
  const aRows = [mappedFor(4, 'CONF-A'), mappedFor(6, 'CONF-A2')];
  const bRows = [mappedFor(3, 'CONF-B'), mappedFor(5, 'CONF-B2')];
  const batchA = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', user_id: 'u1', sheet_name: '酒店销售' };
  const batchB = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'u1', sheet_name: '酒店销售' };
  const state = { orders: [], ledger: [] };
  const applyPlan = (plan, batch) => {
    for (const order of plan.newOrders) {
      state.orders.push(order);
      if (order.received) state.ledger.push({ orderId: order.id, kind: 'customer_receipt', amount: order.received, batchId: batch.id });
    }
  };
  const planA = core.planImportBatch({ candidates: aRows, batch: batchA, existingOrders: state.orders, idGenerator: randomUUID });
  assert.equal(planA.conflicts.length, 0);
  assert.equal(planA.newOrders.length, 2);
  applyPlan(planA, batchA);
  const snapshotA = structuredClone({ orders: state.orders, ledger: state.ledger });

  const planB = core.planImportBatch({ candidates: bRows, batch: batchB, existingOrders: state.orders, idGenerator: randomUUID });
  assert.equal(planB.conflicts.length, 0);
  assert.equal(planB.newOrders.length, 2);
  applyPlan(planB, batchB);
  assert.equal(state.orders.length, 4, 'two files with two different orders each must produce four orders');
  assert.deepEqual(plain({ orders: state.orders.slice(0, 2), ledger: state.ledger.slice(0, 2) }), snapshotA, 'file B must not overwrite A fields or ledger rows');
  for (const order of planB.newOrders) {
    assert.match(order.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[8-9a-f][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(order.id.startsWith('IM-'), false, 'new imports must use UUID ids, not the colliding IM- numbers');
    assert.equal(order.importBatchId, batchB.id);
  }
  assert.equal(planB.newOrders[0].orderCode, `IMP-bbbbbbbb-00003`);
  assert.equal(planB.newOrders[1].sourceRow, 5);

  const beforeRetry = structuredClone(state);
  const retryB = core.planImportBatch({ candidates: bRows, batch: batchB, existingOrders: state.orders, idGenerator: randomUUID });
  assert.equal(retryB.newOrders.length, 0, 'retrying the same batch and source rows must not create new orders');
  assert.equal(retryB.retries.length, 2);
  assert.equal(retryB.conflicts.length, 0);
  applyPlan(retryB, batchB);
  assert.deepEqual(plain(state), beforeRetry, 'retrying B must not change orders or ledger rows');

  const newRound = core.planImportBatch({
    candidates: bRows,
    batch: { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', user_id: 'u1', sheet_name: '酒店销售' },
    existingOrders: state.orders,
    idGenerator: randomUUID,
  });
  assert.equal(newRound.newOrders.length, 2, 'a new import round with a new batch id must be distinguishable from a retry');
  assert.equal(newRound.retries.length, 0);

  const beforeConflict = structuredClone(state);
  const conflict = core.planImportBatch({
    candidates: [{ ...bRows[0], sourceRow: 20 }],
    batch: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', user_id: 'u1', sheet_name: '酒店销售' },
    existingOrders: state.orders,
    idGenerator: () => state.orders[0].id,
  });
  assert.equal(conflict.newOrders.length, 0, 'an unexpected primary key collision must abort the batch');
  assert.equal(conflict.conflicts.length, 1);
  assert.equal(conflict.conflicts[0].reason, 'primary_key_conflict');
  assert.deepEqual(plain(state), beforeConflict, 'a conflicted batch must not overwrite existing orders');

  const duplicateSource = core.planImportBatch({
    candidates: [{ ...bRows[0], sourceRow: 30 }, { ...bRows[1], sourceRow: 30 }],
    batch: { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', user_id: 'u1', sheet_name: '酒店销售' },
    existingOrders: state.orders,
    idGenerator: randomUUID,
  });
  assert.equal(duplicateSource.conflicts[0].reason, 'duplicate_source_row');
  assert.equal(duplicateSource.newOrders.length, 1);
}

assert.notEqual(
  core.importOrderIdentity({ userId: 'u1', batchId: 'b1', sheetName: '酒店销售', sourceRow: 4 }),
  core.importOrderIdentity({ userId: 'u2', batchId: 'b1', sheetName: '酒店销售', sourceRow: 4 }),
  'the import identity must include the owning account',
);
assert.notEqual(
  core.importOrderIdentity({ userId: 'u1', batchId: 'b1', sheetName: '酒店销售', sourceRow: 4 }),
  core.importOrderIdentity({ userId: 'u1', batchId: 'b1', sheetName: '另一个工作表', sourceRow: 4 }),
  'the import identity must include the worksheet',
);

assert.equal(core.importRowBlockReason(map({ paymentStatus: '已收款', received: '', gmv: '100' })), '', 'a consistent paid row is committable');
assert.match(core.importRowBlockReason(map({ paymentStatus: '未结清', received: '100', gmv: '100' })), /矛盾|待核对/);
assert.match(core.importRowBlockReason(map({ paymentStatus: '已退款', received: '', gmv: '100' })), /退款/);
assert.match(core.importRowBlockReason(map({ paymentStatus: '部分收款', received: '', gmv: '100' })), /部分收款/);
assert.match(core.importRowBlockReason(map({ paymentStatus: '未收款', received: '40', gmv: '100' })), /矛盾/);

{
  const batch = { id: 'abababab-abab-4bab-8bab-abababababab', user_id: 'u1', sheet_name: '酒店销售' };
  const candidate = core.mapExcelRow(makeRow({ confirmation: 'CONF-UUID', paymentStatus: '已收款', received: '800', gmv: '800' }), { sourceRow: 4 });
  const plan = core.planImportBatch({ candidates: [candidate], batch, existingOrders: [] });
  assert.equal(plan.conflicts.length, 0);
  assert.equal(plan.newOrders.length, 1);
  assert.match(plan.newOrders[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, 'the module-bound default generator must produce a UUID in the real call path');
}

console.log('Import mapping and batch isolation regression tests passed');
