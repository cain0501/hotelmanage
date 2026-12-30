import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [domainSource, ledgerSource, realtimeSyncSource, appSource] = await Promise.all([
  readFile(resolve(root, 'public/shared/domain.js'), 'utf8'),
  readFile(resolve(root, 'public/shared/ledger-core.js'), 'utf8'),
  readFile(resolve(root, 'public/shared/realtime-sync.js'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
]);
const context = {};
vm.createContext(context);
vm.runInContext(domainSource, context);
vm.runInContext(ledgerSource, context);
const ledger = context.HotelOperationsLedger;
assert.ok(ledger, 'shared ledger module must load in the browser runtime');

const paidOrder = {
  id: 'HT-CASH-1',
  status: 'confirmed',
  paymentStatus: 'paid',
  settlementMode: 'agency_pay',
  type: 'hotel',
  customer: '虚构客户',
  supplier: '测试酒店',
  confirmation: 'CONF-CASH',
  orderDate: '2026-12-01',
  serviceDate: '2026-12-02',
  gmv: 10000,
  cost: 0,
  received: 10000,
  supplierPaid: 0,
  commissionReceived: 0,
  directCost: 0,
};
const receiptRows = [{
  id: 'L1',
  orderId: 'HT-CASH-1',
  kind: 'customer_receipt',
  amount: 10000,
  date: '2026-12-01',
  note: '订单收款 · CONF-CASH',
  source: 'manual',
}];

{
  const rows = ledger.orderCashRows({ orders: [paidOrder], ledgerTransactions: receiptRows, ledgerAvailable: true });
  assert.equal(rows.length, 1, 'real ledger rows must be used once when ledger is available');
  assert.equal(rows[0].amount, 10000);
}

const cancelledOrder = { ...paidOrder, status: 'cancelled' };
{
  const changes = ledger.buildOrderLedgerChanges({
    before: paidOrder,
    after: cancelledOrder,
    mutationKey: 'cancel-attempt-1',
    date: '2026-12-29',
  });
  assert.equal(changes.length, 0, 'cancelling an order must not create or reverse cash movements');
  const rows = ledger.orderCashRows({ orders: [cancelledOrder], ledgerTransactions: receiptRows, ledgerAvailable: true });
  assert.equal(rows.length, 1, 'cancelling an order must not hide the original receipt');
  assert.equal(rows[0].amount, 10000);
  assert.equal(ledger.pendingRefundAmount({ orders: [cancelledOrder], ledgerTransactions: receiptRows, ledgerAvailable: true }), 10000);
}

{
  const fallbackRows = ledger.orderCashRows({ orders: [cancelledOrder], ledgerTransactions: [], ledgerAvailable: false });
  assert.equal(fallbackRows.length, 1, 'historical snapshot fallback must still include cancelled-order receipts');
  assert.equal(fallbackRows[0].amount, 10000);
}

{
  const loadErrorRows = ledger.orderCashRows({ orders: [cancelledOrder], ledgerTransactions: receiptRows, ledgerAvailable: false, dataMode: 'error' });
  assert.equal(loadErrorRows.length, 0, 'a ledger load failure must not silently fall back to order snapshots');
  assert.equal(
    ledger.pendingRefundAmount({ orders: [cancelledOrder], ledgerTransactions: receiptRows, ledgerAvailable: false, dataMode: 'error' }),
    null,
    'pending refunds must be unavailable instead of being estimated from incomplete data',
  );
  const unavailable = ledger.customerCashForOrder({ order: cancelledOrder, ledgerTransactions: receiptRows, ledgerAvailable: false, dataMode: 'error' });
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.netCents, null);
  assert.throws(
    () => ledger.assertRefundWithinNet({ order: cancelledOrder, ledgerTransactions: receiptRows, ledgerAvailable: false, dataMode: 'error', amount: 1 }),
    /无法校验客户已收净额/,
  );

  const refundRows = [...receiptRows, {
    id: 'R1',
    orderId: cancelledOrder.id,
    kind: 'refund',
    amount: -8000,
    date: '2026-12-03',
    note: '客户退款',
    source: 'manual',
    mutationKey: 'refund:mode-test',
  }];
  const readyRows = ledger.orderCashRows({ orders: [cancelledOrder], ledgerTransactions: refundRows, ledgerAvailable: true, dataMode: 'ready' });
  assert.equal(readyRows.length, 2);
  assert.equal(readyRows.filter(row => row.ledgerKind === 'refund').length, 1);
  assert.equal(
    ledger.pendingRefundAmount({ orders: [cancelledOrder], ledgerTransactions: refundRows, ledgerAvailable: true, dataMode: 'ready' }),
    2000,
  );
  const legacyRows = ledger.orderCashRows({ orders: [cancelledOrder], ledgerTransactions: refundRows, ledgerAvailable: false, dataMode: 'legacy' });
  assert.equal(legacyRows.length, 1, 'legacy compatibility mode is the only snapshot fallback');
  assert.equal(legacyRows.some(row => row.ledgerKind === 'refund'), false);
  const legacyCash = ledger.customerCashForOrder({ order: cancelledOrder, ledgerTransactions: refundRows, ledgerAvailable: false, dataMode: 'legacy' });
  assert.equal(legacyCash.available, true);
  assert.equal(legacyCash.complete, false);
  assert.match(ledger.ledgerDataNotice({ dataMode: 'legacy' }), /可能遗漏退款/);
  assert.match(ledger.ledgerDataNotice({ dataMode: 'error' }), /加载失败/);
  assert.equal(ledger.ledgerDataNotice({ dataMode: 'ready' }), '');
}

let ledgerRows = [...receiptRows];
{
  assert.throws(
    () => ledger.assertRefundWithinNet({ order: cancelledOrder, ledgerTransactions: ledgerRows, ledgerAvailable: true, amount: 10001 }),
    /不能超过客户已收净额/,
    'a refund may not exceed the customer net receipt',
  );
  const refund = ledger.buildRefundLedgerRecord({
    orderId: cancelledOrder.id,
    amount: 8000,
    date: '2026-12-29',
    operationKey: 'refund:op-1',
    note: '客户退款',
  });
  assert.equal(refund.kind, 'refund');
  assert.equal(refund.amount, -8000);
  assert.equal(refund.mutationKey, 'refund:op-1');
  ledgerRows = [...ledgerRows, {
    id: 'L2',
    orderId: refund.orderId,
    kind: refund.kind,
    amount: refund.amount,
    date: refund.date,
    note: refund.note,
    source: 'manual',
    mutationKey: refund.mutationKey,
  }];
  const rows = ledger.orderCashRows({ orders: [cancelledOrder], ledgerTransactions: ledgerRows, ledgerAvailable: true });
  assert.equal(rows.length, 2, 'the original receipt and the refund must both remain visible');
  assert.equal(rows.reduce((sum, row) => sum + row.amount, 0), 2000, 'customer-side net inflow must be 2000');
  assert.equal(ledger.pendingRefundAmount({ orders: [cancelledOrder], ledgerTransactions: ledgerRows, ledgerAvailable: true }), 2000);

  const intended = {
    order_id: refund.orderId,
    kind: refund.kind,
    amount: refund.amount,
    occurred_at: refund.date,
    note: refund.note,
    source: 'manual',
  };
  const existing = {
    id: 'L2',
    order_id: 'HT-CASH-1',
    kind: 'refund',
    amount: -8000,
    occurred_at: '2026-12-29',
    note: '客户退款',
    source: 'manual',
  };
  assert.equal(ledger.ledgerRowMatchesRetry(existing, intended), true, 'a retry with the same operation id and content must be idempotent');
  assert.equal(ledger.ledgerRowMatchesRetry({ ...existing, amount: -7000 }, intended), false, 'the same key with different content must conflict');
  const uniqueByKey = new Map([['refund:op-1', existing]]);
  const beforeSize = uniqueByKey.size;
  if (!uniqueByKey.has(refund.mutationKey)) uniqueByKey.set(refund.mutationKey, existing);
  assert.equal(uniqueByKey.size, beforeSize, 'a repeated refund operation must not create a second ledger entry');

  const restoredOrder = { ...cancelledOrder, status: 'confirmed' };
  assert.equal(
    ledger.buildOrderLedgerChanges({ before: cancelledOrder, after: restoredOrder, mutationKey: 'restore-attempt-1', date: '2026-12-30' }).length,
    0,
    'restoring an order must calculate from existing facts instead of booking the cash again',
  );
  assert.equal(ledger.pendingRefundAmount({ orders: [restoredOrder], ledgerTransactions: ledgerRows, ledgerAvailable: true }), 0);
  assert.equal(ledger.orderCashRows({ orders: [restoredOrder], ledgerTransactions: ledgerRows, ledgerAvailable: true }).length, 2);
}

{
  const before = { ...paidOrder, received: 0, supplierPaid: 0 };
  const after = { ...paidOrder, received: 10000, supplierPaid: 2500 };
  const changes = ledger.buildOrderLedgerChanges({ before, after, mutationKey: 'receipt-attempt-1', date: '2026-12-01' });
  assert.deepEqual(
    Array.from(changes, change => [change.kind, change.amount]),
    [['customer_receipt', 10000], ['supplier_payment', -2500]],
    'customer receipts keep their sign and supplier payments are reversible from their signed ledger amount',
  );
  assert.equal(
    ledger.buildOrderLedgerChanges({ before: after, after, mutationKey: 'receipt-attempt-1', date: '2026-12-01' }).length,
    0,
    'a normal repeat save must not append ledger rows',
  );
  assert.equal(ledger.orderHasCashFacts(paidOrder), true);
  assert.equal(ledger.orderHasCashFacts({ ...paidOrder, received: 0, supplierPaid: 0 }), false);
  assert.throws(() => ledger.buildRefundLedgerRecord({ orderId: '', amount: 1, date: '2026-12-29', operationKey: 'k' }), /必须关联订单/);
  assert.throws(() => ledger.buildRefundLedgerRecord({ orderId: 'HT-CASH-1', amount: 0, date: '2026-12-29', operationKey: 'k' }), /必须大于 0/);
  assert.throws(() => ledger.buildRefundLedgerRecord({ orderId: 'HT-CASH-1', amount: 1, date: '12-29', operationKey: 'k' }), /YYYY-MM-DD/);
  assert.throws(() => ledger.buildRefundLedgerRecord({ orderId: 'HT-CASH-1', amount: 1, date: '2026-12-29', operationKey: '' }), /唯一操作标识/);
  assert.throws(() => ledger.buildRefundLedgerRecord({ orderId: 'HT-CASH-1', amount: '80.555', date: '2026-12-29', operationKey: 'k' }), /两位小数/);
  assert.throws(() => ledger.buildRefundLedgerRecord({ orderId: 'HT-CASH-1', amount: '8e1', date: '2026-12-29', operationKey: 'k' }), /科学计数法/);
  assert.throws(() => ledger.buildRefundLedgerRecord({ orderId: 'HT-CASH-1', amount: '0x50', date: '2026-12-29', operationKey: 'k' }), /十六进制/);
  assert.equal(ledger.buildRefundLedgerRecord({ orderId: 'HT-CASH-1', amount: '80.50', date: '2026-12-29', operationKey: 'k' }).amount, -80.5);
}

{
  // Two independent devices both read the same 100 yuan receipt before either
  // refund is visible. Different operation keys must not be treated as retries.
  const receipt100 = { ...receiptRows[0], amount: 100 };
  const refundableOrder = { ...paidOrder, gmv: 100, received: 100, status: 'cancelled' };
  const staleClientRows = [receipt100];
  const operationA = 'refund:device-a-operation-1';
  const operationB = 'refund:device-b-operation-2';
  assert.notEqual(operationA, operationB);
  const checkA = ledger.assertRefundWithinNet({ order: refundableOrder, ledgerTransactions: staleClientRows, ledgerAvailable: true, dataMode: 'ready', amount: 80 });
  const checkB = ledger.assertRefundWithinNet({ order: refundableOrder, ledgerTransactions: staleClientRows, ledgerAvailable: true, dataMode: 'ready', amount: 80 });
  assert.equal(checkA.netCents, 10000);
  assert.equal(checkB.netCents, 10000, 'both stale clients can pass the frontend-only balance check');
  const refundA = ledger.buildRefundLedgerRecord({ orderId: refundableOrder.id, amount: 80, date: '2026-12-29', operationKey: operationA });
  const refundB = ledger.buildRefundLedgerRecord({ orderId: refundableOrder.id, amount: 80, date: '2026-12-30', operationKey: operationB });
  assert.notEqual(refundA.mutationKey, refundB.mutationKey);
  assert.equal(refundA.amount, -80);
  assert.equal(refundB.amount, -80);

  const afterBothRefunds = [...staleClientRows,
    { id: 'RA', orderId: refundableOrder.id, kind: 'refund', amount: refundA.amount, date: refundA.date, note: refundA.note, source: 'manual', mutationKey: refundA.mutationKey },
    { id: 'RB', orderId: refundableOrder.id, kind: 'refund', amount: refundB.amount, date: refundB.date, note: refundB.note, source: 'manual', mutationKey: refundB.mutationKey },
  ];
  const distinctRefunds = afterBothRefunds.filter(row => row.kind === 'refund');
  assert.equal(distinctRefunds.length, 2, 'two different operation ids are stored as two refund records');
  assert.notEqual(distinctRefunds[0].mutationKey, distinctRefunds[1].mutationKey);
  const overdrawn = ledger.customerCashForOrder({ order: refundableOrder, ledgerTransactions: afterBothRefunds, ledgerAvailable: true, dataMode: 'ready' });
  assert.equal(overdrawn.netCents, -6000, 'frontend-only validation cannot prevent two distinct-key refunds from overdrawing the receipt');
  assert.throws(
    () => ledger.assertRefundWithinNet({ order: refundableOrder, ledgerTransactions: afterBothRefunds, ledgerAvailable: true, dataMode: 'ready', amount: 1 }),
    /不能超过客户已收净额/,
    'after the shared ledger refreshes, any further refund is rejected',
  );
  const uniqueByKey = new Map();
  for (const row of [...afterBothRefunds, { ...distinctRefunds[0], id: 'RA-retry' }]) uniqueByKey.set(row.mutationKey || row.id, row);
  assert.equal(uniqueByKey.size, 3, 'repeating the same operation key remains idempotent while different keys remain two operations');
}

{
  const receiptOrder = { ...paidOrder, gmv: 100, received: 40, paymentStatus: 'partial' };
  const validReceipt = ledger.planRegisterEntry({ order: receiptOrder, kind: 'customer_receipt', value: '60' });
  assert.equal(validReceipt.ok, true);
  assert.equal(validReceipt.amount, 60);
  assert.equal(validReceipt.nextAmount, 100);
  assert.equal(validReceipt.nextStatus, 'paid');
  for (const [value, pattern, reason] of [
    ['', /请输入金额/, 'empty'],
    ['abc', /有效数字/, 'invalid'],
    ['Infinity', /有效数字/, 'invalid'],
    ['1e999', /有效数字/, 'invalid'],
    ['NaN', /有效数字/, 'invalid'],
    ['0x10', /十六进制/, 'invalid'],
    ['1e2', /科学计数法/, 'invalid'],
    ['60.555', /两位小数/, 'invalid'],
    ['60.', /普通十进制/, 'invalid'],
    ['+60', /普通十进制/, 'invalid'],
    ['0', /大于 0/, 'non_positive'],
    ['-100', /大于 0/, 'non_positive'],
    ['60.01', /不能超过可登记金额/, 'exceeds'],
  ]) {
    const result = ledger.planRegisterEntry({ order: receiptOrder, kind: 'customer_receipt', value });
    assert.equal(result.ok, false, `${value} must be rejected for receipt registration`);
    assert.equal(result.reason, reason);
    assert.match(result.message, pattern);
    assert.equal(receiptOrder.received, 40, 'a rejected registration must not mutate the order');
  }
  assert.equal(ledger.validateRegisterAmount({ value: '60', outstanding: 60 }).ok, true, 'the exact outstanding boundary is allowed');
  assert.equal(ledger.validateRegisterAmount({ value: '60.50', outstanding: 60.5 }).ok, true, 'two decimal places are preserved exactly');
  assert.equal(ledger.validateRegisterAmount({ value: '60.555', outstanding: 100 }).reason, 'invalid', 'more than two decimals must be rejected, never rounded');
  assert.equal(ledger.validateRegisterAmount({ value: '1', outstanding: 0 }).reason, 'no_outstanding');
  assert.equal(ledger.validateRegisterAmount({ value: '1', outstanding: Number.NaN }).reason, 'invalid_outstanding');

  const commissionOrder = {
    ...paidOrder,
    settlementMode: 'guest_pay_commission',
    commissionExpected: 300,
    commissionReceived: 100,
    commissionStatus: 'partial',
    directCost: 0,
  };
  const validCommission = ledger.planRegisterEntry({ order: commissionOrder, kind: 'commission_receipt', value: '200' });
  assert.equal(validCommission.ok, true);
  assert.equal(validCommission.nextAmount, 300);
  assert.equal(validCommission.nextStatus, 'received');
  assert.equal(ledger.planRegisterEntry({ order: commissionOrder, kind: 'commission_receipt', value: '200.01' }).reason, 'exceeds');
  assert.equal(ledger.planRegisterEntry({ order: commissionOrder, kind: 'commission_receipt', value: '0' }).reason, 'non_positive');
  assert.equal(ledger.planRegisterEntry({ order: commissionOrder, kind: 'commission_receipt', value: '-1' }).reason, 'non_positive');
  assert.equal(commissionOrder.commissionReceived, 100, 'rejected commission entries must not mutate the order');
}

{
  const noCashOrder = { ...paidOrder, received: 0, supplierPaid: 0, commissionReceived: 0, directCost: 0 };
  const loadErrorGuard = ledger.orderDeletionGuard({ order: noCashOrder, ledgerTransactions: [], ledgerAvailable: false, dataMode: 'error' });
  assert.equal(loadErrorGuard.allowed, false, 'a ledger load failure must block order deletion');
  assert.equal(loadErrorGuard.reason, 'ledger_unavailable');
  const legacyGuard = ledger.orderDeletionGuard({ order: noCashOrder, ledgerTransactions: [], ledgerAvailable: false, dataMode: 'legacy' });
  assert.equal(legacyGuard.allowed, false, 'snapshot compatibility mode is not enough to prove that no ledger rows exist');
  assert.equal(legacyGuard.reason, 'ledger_unavailable');
  assert.equal(
    ledger.orderDeletionGuard({ order: noCashOrder, ledgerTransactions: [], ledgerAvailable: false, dataMode: 'ready' }).reason,
    'ledger_unavailable',
    'an unavailable ledger must block deletion even if a stale mode flag says ready',
  );
  const cacheOnlyGuard = ledger.orderDeletionGuard({ order: noCashOrder, ledgerTransactions: [], ledgerAvailable: true, dataMode: 'ready' });
  assert.equal(cacheOnlyGuard.allowed, false, 'local cache alone can never authorize final deletion');
  assert.equal(cacheOnlyGuard.reason, 'server_consistency_required');
  assert.equal(
    ledger.orderDeletionGuard({ order: paidOrder, ledgerTransactions: [], ledgerAvailable: true, dataMode: 'ready' }).reason,
    'cash_facts_present',
  );
  assert.equal(
    ledger.orderDeletionGuard({ order: noCashOrder, ledgerTransactions: receiptRows, ledgerAvailable: true, dataMode: 'ready' }).reason,
    'ledger_rows_present',
  );
  assert.equal(
    ledger.orderDeletionGuard({ order: noCashOrder, ledgerTransactions: [], ledgerAvailable: true, dataMode: 'ready', serverConsistencyAvailable: true }).allowed,
    true,
    'only an explicit server-side consistency guarantee can open deletion',
  );
}

{
  const start = appSource.indexOf('async function registerOrderRefund(');
  const end = appSource.indexOf('function handleDocumentClick(', start);
  assert.ok(start >= 0 && end > start, 'the refund entry point must exist');
  const refundSource = appSource.slice(start, end);
  assert.doesNotMatch(refundSource, /saveLedgerTransaction|from\('ledger_transactions'\)/, 'formal refund writes must stay paused');
  const alerts = [];
  const refundContext = { orders: [cancelledOrder], window: { alert: message => alerts.push(message) } };
  vm.createContext(refundContext);
  vm.runInContext(`${refundSource}\nthis.__registerRefund = registerOrderRefund;`, refundContext);
  await refundContext.__registerRefund(cancelledOrder.id);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /暂未开放/);
  assert.match(alerts[0], /不会写入退款流水或修改订单/);
}

{
  const before = { ...paidOrder, received: 100, supplierPaid: 80, commissionReceived: 70, directCost: 30 };
  const after = { ...before, received: 40 };
  const reductions = ledger.orderCashFactReductions({ before, after });
  assert.equal(reductions.length, 1);
  assert.equal(reductions[0].field, 'received');
  assert.equal(reductions[0].before, 100);
  assert.equal(reductions[0].after, 40);
  assert.equal(reductions[0].decrease, 60);
  assert.throws(
    () => ledger.assertNoCashFactReduction({ before, after }),
    /普通订单编辑不能减少已登记资金事实[\s\S]*客户已收金额 100 → 40/,
    'ordinary order editing must not reduce registered customer receipts',
  );
  for (const field of ['supplierPaid', 'commissionReceived', 'directCost']) {
    const reduced = { ...before, [field]: 1 };
    assert.equal(ledger.orderCashFactReductions({ before, after: reduced })[0].field, field);
    assert.throws(() => ledger.assertNoCashFactReduction({ before, after: reduced }), /不能减少已登记资金事实/);
  }
  assert.equal(
    ledger.orderCashFactReductions({ before, after: { ...before, received: 120, supplierPaid: 100, commissionReceived: 80, directCost: 40 } }).length,
    0,
    'increasing registered cash facts remains allowed',
  );
  assert.equal(ledger.assertNoCashFactReduction({ before, after: { ...before, received: 100 } }), true, 'unchanged facts are allowed');
  assert.equal(ledger.assertNoCashFactReduction({ before: null, after: { ...before } }), true, 'a new order has no prior cash facts');
}

{
  const start = appSource.indexOf('function applyRealtimeLedgerChange(');
  const end = appSource.indexOf('async function setupRealtime(', start);
  assert.ok(start >= 0 && end > start, 'the realtime ledger handler must exist');
  const realtimeSource = appSource.slice(start, end);
  assert.doesNotMatch(
    realtimeSource,
    /ledgerDataMode\s*=\s*'ready'|ledgerAvailable\s*=\s*true/,
    'a single realtime event must never mark the complete ledger as ready',
  );
  const baseRow = {
    id: 'L1',
    user_id: 'user-realtime',
    order_id: paidOrder.id,
    kind: 'customer_receipt',
    amount: 100,
    occurred_at: '2026-12-01',
    note: 'test',
    source: 'manual',
  };
  for (const eventType of ['INSERT', 'UPDATE', 'DELETE']) {
    const initialRows = eventType === 'INSERT' ? [] : [baseRow];
    const payload = eventType === 'DELETE'
      ? { eventType, old: baseRow }
      : { eventType, new: eventType === 'UPDATE' ? { ...baseRow, amount: 120 } : baseRow };
    const realtimeContext = { console };
    vm.createContext(realtimeContext);
    vm.runInContext(realtimeSyncSource, realtimeContext);
    vm.runInContext(`
      let currentUser = { id: 'user-realtime' };
      let ledgerTransactions = ${JSON.stringify(initialRows)};
      let ledgerAvailable = false;
      let ledgerDataMode = 'error';
      let ledgerDataMessage = '资金流水加载失败';
      let renderCount = 0;
      let realtimeRequests = 0;
      const realtimeBatch = { request(){ realtimeRequests += 1; return true; } };
      function saveLocalOrders(){}
      function saveLocalOtherIncomes(){}
      const rowToLedgerTransaction = row => ({ id: row.id, orderId: row.order_id || '', kind: row.kind || '', amount: Number(row.amount || 0), date: row.occurred_at || '', note: row.note || '', source: row.source || 'manual', createdAt: row.created_at || '' });
      const deleteConfirmations = [];
      function confirmMissingVersionDelete(table, id, seq){ deleteConfirmations.push({ table, id, seq }); }
      const realtimeSync = HotelOperationsRealtimeSync.createRealtimeSync({ converters: { orders: row => row, other_income: row => row, ledger_transactions: rowToLedgerTransaction } });
      function renderAll(){renderCount+=1;}
      ${realtimeSource}
      this.__applyRealtimeLedgerChange = applyRealtimeLedgerChange;
      this.__flushRealtime = () => flushRealtimeUpdates();
      this.__readRealtimeState = () => ({ rows: ledgerTransactions, ledgerAvailable, ledgerDataMode, ledgerDataMessage, renderCount, realtimeRequests, dirty: realtimeSync.state().dirty, deleteConfirmations });
    `, realtimeContext);
    realtimeContext.__applyRealtimeLedgerChange(payload);
    const state = realtimeContext.__readRealtimeState();
    assert.equal(state.ledgerAvailable, false, `${eventType} after load failure must not mark the ledger available`);
    assert.equal(state.ledgerDataMode, 'error', `${eventType} after load failure must keep the error mode`);
    assert.equal(state.ledgerDataMessage, '资金流水加载失败', `${eventType} must keep the incomplete-data notice`);
    assert.equal(state.renderCount, 0, `${eventType} must wait for the coalesced realtime batch before rendering`);
    assert.equal(state.realtimeRequests, 1, `${eventType} must schedule one realtime batch`);
    assert.equal(state.dirty.ledger, true, `${eventType} must mark the ledger cache dirty in the sync module`);
    if (eventType === 'DELETE') {
      assert.equal(state.rows.length, 0, 'DELETE still removes the matching cached row');
      assert.equal(state.deleteConfirmations.length, 1, 'a primary-key-only DELETE must request server confirmation through the main app');
    } else if (eventType === 'UPDATE') {
      assert.equal(state.rows.find(row => row.id === 'L1').amount, 120, 'UPDATE still updates the cached row');
    } else {
      assert.equal(state.rows.length, 1, 'INSERT still records the single cached row');
      assert.equal(state.rows[0].id, 'L1');
    }
    realtimeContext.__flushRealtime();
    const afterFlush = realtimeContext.__readRealtimeState();
    assert.equal(afterFlush.renderCount, 1, `${eventType} batch must render once when flushed`);
    assert.equal(afterFlush.dirty.ledger, false, `${eventType} flush must consume the dirty flag`);
  }
  const foreignContext = { console };
  vm.createContext(foreignContext);
  vm.runInContext(realtimeSyncSource, foreignContext);
  vm.runInContext(`
    let currentUser = { id: 'user-current' };
    let ledgerTransactions = [];
    let renderCount = 0;
    let realtimeRequests = 0;
    const realtimeBatch = { request(){ realtimeRequests += 1; return true; } };
    function saveLocalOrders(){}
    function saveLocalOtherIncomes(){}
    const rowToLedgerTransaction = row => ({ id: row.id, orderId: row.order_id || '', kind: row.kind || '', amount: Number(row.amount || 0), date: row.occurred_at || '', note: row.note || '', source: row.source || 'manual', createdAt: row.created_at || '' });
    function confirmMissingVersionDelete(){}
    const realtimeSync = HotelOperationsRealtimeSync.createRealtimeSync({ converters: { orders: row => row, other_income: row => row, ledger_transactions: rowToLedgerTransaction } });
    function renderAll(){renderCount+=1;}
    ${realtimeSource}
    this.__applyRealtimeLedgerChange = applyRealtimeLedgerChange;
    this.__readRealtimeState = () => ({ rows: ledgerTransactions, renderCount, realtimeRequests, dirty: realtimeSync.state().dirty });
  `, foreignContext);
  foreignContext.__applyRealtimeLedgerChange({ eventType: 'INSERT', new: { ...baseRow, user_id: 'user-other' } });
  assert.equal(foreignContext.__readRealtimeState().rows.length, 0, 'realtime events for a different user must be ignored');
  assert.equal(foreignContext.__readRealtimeState().renderCount, 0, 'ignored realtime events must not trigger a render');
  assert.equal(foreignContext.__readRealtimeState().realtimeRequests, 0, 'ignored realtime events must not schedule a batch');
  assert.equal(foreignContext.__readRealtimeState().dirty.ledger, false, 'ignored realtime events must not mark the sync state dirty');
}

console.log('Ledger cash retention regression tests passed');
