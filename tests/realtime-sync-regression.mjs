import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [moduleSource, appSource, html] = await Promise.all([
  readFile(resolve(root, 'public/shared/realtime-sync.js'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);
const context = {};
vm.createContext(context);
vm.runInContext(moduleSource, context);
const module = context.HotelOperationsRealtimeSync;
assert.equal(typeof module?.createRealtimeSync, 'function', 'realtime sync module must load in the browser runtime');
assert.match(html, /shared\/realtime-sync\.js\?v=/, 'realtime sync must load as a shared script');
assert.match(html, /shared\/realtime-batch\.js\?v=/, 'realtime batch scheduling must remain a separate shared script');
assert.ok(html.indexOf('shared/realtime-sync.js') < html.indexOf('app.js?v='), 'realtime sync must load before app.js');
assert.doesNotMatch(appSource, /function mergeOrderRecord\(|function mergeIncomeRecord\(|function mergeLedgerRecord\(|function buildSnapshotWithRealtime\(/, 'merge rules must not remain duplicated in the main app');
assert.doesNotMatch(appSource, /orderSyncMeta|incomeSyncMeta|ledgerSyncMeta|pendingRealtimeEvents|realtimeEventSequence|activeCloudLoads|latestCloudLoadByUser|realtimeDirtyOrders|realtimeDirtyIncomes|realtimeDirtyLedger/, 'sync metadata, load batches, pending events and dirty flags must not remain in the main app');
assert.match(appSource, /realtimeSyncModule\.createRealtimeSync\(\{/, 'the app must create a sync instance per session');
assert.match(appSource, /sync\.beginLoad\(\{ userId, epoch \}\)/, 'the app must start a tracked load batch');
assert.match(appSource, /sync\.mergeSnapshot\(\{table:'orders',rawRows:orderRows,currentRows:orders,loadId\}\)/, 'the app must merge snapshots through the sync module');
assert.match(appSource, /realtimeSync\.destroy\(\);/, 'session cleanup must destroy the sync instance');
assert.doesNotMatch(moduleSource, /document\.|localStorage|sessionStorage|supabaseClient|fetch\(/, 'the sync module must not access the page, network or local cache');

const plain = value => JSON.parse(JSON.stringify(value));
const ids = list => Array.from(list, item => String(item.id));
const converters = {
  orders: row => ({
    id: String(row.id), orderCode: row.order_code || String(row.id), booker: row.booker || '',
    customer: row.customer || '', status: row.status || 'confirmed', version: Number(row.version || 0),
  }),
  other_income: row => ({
    id: String(row.id), date: row.income_date || '', name: row.name || '', amount: Number(row.amount || 0),
    expense: Number(row.expense || 0), updatedAt: row.updated_at ?? row.updatedAt ?? '',
  }),
  ledger_transactions: row => ({
    id: String(row.id), orderId: row.order_id || '', kind: row.kind || '', amount: Number(row.amount || 0),
    note: row.note || '', createdAt: row.created_at ?? row.createdAt ?? '',
  }),
};
const createSync = () => module.createRealtimeSync({ converters });
const metaEntry = (sync, table, id) => plain(sync.state()).tables[table].find(entry => entry.id === String(id));
const orderRow = (id, version, booker = `booker-${version}`, overrides = {}) => ({
  id, user_id: 'user-a', order_code: `ORD-${id}`, type: 'hotel', customer: '合成客户', booker,
  order_date: '2026-12-28', service_date: '2026-12-29', gmv: 100, cost: 80, received: 100,
  payment_status: 'paid', customer_payment_status: 'paid', supplier_paid: 80,
  supplier_payment_status: 'paid', settlement_mode: 'agency_pay', version, ...overrides,
});
const orderUpdate = (sync, list, rawRow) => sync.receiveEvent({ table: 'orders', eventType: 'UPDATE', rawRow, list });
const incomeRow = (id, updatedAt, name = `income-${updatedAt}`, overrides = {}) => ({
  id, user_id: 'user-a', income_date: '2026-12-28', name, payer: '付款方', payee: '收款方',
  order_id: '', amount: 100, expense: 0, created_at: '2026-12-01T00:00:00Z', updated_at: updatedAt, ...overrides,
});
const ledgerRow = (id, createdAt, note = `ledger-${createdAt}`, overrides = {}) => ({
  id, user_id: 'user-a', order_id: 'HT-1', kind: 'customer_receipt', amount: 10, occurred_at: '2026-12-28',
  note, source: 'manual', created_at: createdAt, ...overrides,
});

// 1. 同一订单 v8 先到、v7 后到；较早版本不能覆盖已生效的新版本。
{
  const sync = createSync();
  let list = [converters.orders(orderRow('HT-ORDER-OOO', 7, 'v7'))];
  const accepted = orderUpdate(sync, list, orderRow('HT-ORDER-OOO', 8, 'v8'));
  assert.equal(accepted.applied, true);
  list = accepted.list;
  assert.equal(list[0].version, 8);
  assert.equal(list[0].booker, 'v8');
  const stale = orderUpdate(sync, list, orderRow('HT-ORDER-OOO', 7, 'v7-stale'));
  assert.equal(stale.applied, false, 'stale order v7 must be rejected after v8');
  assert.equal(stale.dirty, false, 'a rejected event must not mark caches dirty');
  assert.deepEqual(ids(stale.list), ['HT-ORDER-OOO']);
  assert.equal(stale.list[0].version, 8);
  assert.equal(stale.list[0].booker, 'v8');
  assert.equal(metaEntry(sync, 'orders', 'HT-ORDER-OOO').version, 8, 'the rejected event must not roll the version back');
  const acceptedNext = orderUpdate(sync, list, orderRow('HT-ORDER-OOO', 9, 'v9'));
  assert.equal(acceptedNext.applied, true);
  list = acceptedNext.list;
  assert.equal(list[0].version, 9);
  assert.equal(acceptedNext.dirty, true);
  assert.deepEqual(plain(sync.consumeDirty()), { orders: true, otherIncome: false, ledger: false });
  assert.deepEqual(plain(sync.consumeDirty()), { orders: false, otherIncome: false, ledger: false }, 'dirty flags must be consumed once');
}

// 2. 刷新请求重叠：旧请求的响应晚到时既不能提交，也不能用旧版本覆盖新值。
{
  const sync = createSync();
  let list = [converters.orders(orderRow('HT-REFRESH', 7, 'v7'))];
  const oldLoad = sync.beginLoad({ userId: 'user-a', epoch: 1 });
  const newLoad = sync.beginLoad({ userId: 'user-a', epoch: 1 });
  const during = orderUpdate(sync, list, orderRow('HT-REFRESH', 8, 'during-v8'));
  assert.equal(during.applied, true);
  list = during.list;
  assert.equal(plain(sync.state()).pendingEvents.length, 1, 'a realtime event received during loading must be queued for replay');
  assert.ok(newLoad.loadId > oldLoad.loadId);
  assert.equal(sync.isLatestLoad('user-a', oldLoad.loadId), false, 'the older overlapping load must lose its commit right');
  assert.equal(sync.isLatestLoad('user-a', newLoad.loadId), true, 'the newest load must own the commit right');
  const newSnapshot = sync.mergeSnapshot({ table: 'orders', rawRows: [orderRow('HT-REFRESH', 7, 'snapshot-v7')], currentRows: list, loadId: newLoad.loadId });
  assert.equal(newSnapshot[0].version, 8);
  assert.equal(newSnapshot[0].booker, 'during-v8', 'a pending v8 received during loading must stay newer than an older snapshot copy');
  // 即使调用方误把旧响应交给合并函数，版本守卫也必须保留当前 v8。
  const accidentallyMergedOld = sync.mergeSnapshot({ table: 'orders', rawRows: [orderRow('HT-REFRESH', 7, 'old-snapshot-v7')], currentRows: newSnapshot, loadId: oldLoad.loadId });
  assert.equal(accidentallyMergedOld[0].version, 8, 'an older snapshot must never overwrite an already effective newer row');
  assert.equal(accidentallyMergedOld[0].booker, 'during-v8');
  assert.equal(sync.finishLoad(newLoad.loadId), true);
  assert.equal(sync.finishLoad(oldLoad.loadId), true);
  assert.deepEqual(ids(newSnapshot), ['HT-REFRESH']);
}

// 3. 缺失版本与版本 0 是两件事；主键删除只带 id 时必须进入待确认，重复删除幂等，迟到更新不能复活。
{
  const versioned = createSync();
  const versionZeroRow = orderRow('HT-V0-EXPLICIT', 0, 'v0');
  let list = [converters.orders(versionZeroRow)];
  const deletedV0 = versioned.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: 'HT-V0-EXPLICIT', version: 0 }, list });
  assert.equal(deletedV0.applied, true, 'an explicit version 0 delete is a real versioned delete');
  assert.equal(deletedV0.needsDeleteConfirmation, false, 'explicit version 0 must not be treated as a missing version');
  assert.deepEqual(ids(deletedV0.list), []);
  const metaV0 = metaEntry(versioned, 'orders', 'HT-V0-EXPLICIT');
  assert.equal(metaV0.deleted, true);
  assert.equal(metaV0.versionUnknown, false);
  assert.equal(metaV0.version, 0);
  assert.equal(versioned.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: 'HT-V0-EXPLICIT', version: 0 }, list: deletedV0.list }).applied, false, 'duplicate explicit delete must be idempotent');
  assert.equal(orderUpdate(versioned, deletedV0.list, orderRow('HT-V0-EXPLICIT', 0, 'late-v0')).applied, false, 'late update at the deleted version must not resurrect the row');

  const primaryKey = createSync();
  let rows = [converters.orders(orderRow('HT-PK-V0', 0)), converters.orders(orderRow('HT-PK-V7', 7))];
  const deleteV0 = primaryKey.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: 'HT-PK-V0', user_id: 'user-a' }, list: rows });
  rows = deleteV0.list;
  const deleteV7 = primaryKey.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: 'HT-PK-V7', user_id: 'user-a' }, list: rows });
  rows = deleteV7.list;
  assert.equal(deleteV0.applied && deleteV0.needsDeleteConfirmation, true);
  assert.equal(deleteV7.applied && deleteV7.needsDeleteConfirmation, true);
  assert.deepEqual(ids(rows), [], 'primary-key deletes must remove both v0 and v7 immediately');
  assert.equal(metaEntry(primaryKey, 'orders', 'HT-PK-V0').versionUnknown, true, 'missing version must be recorded as unknown even when the previous version was 0');
  assert.equal(metaEntry(primaryKey, 'orders', 'HT-PK-V7').versionUnknown, true);
  const duplicate = primaryKey.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: 'HT-PK-V7', user_id: 'user-a' }, list: rows });
  assert.equal(duplicate.applied, false, 'duplicate primary-key delete must be idempotent');
  assert.equal(orderUpdate(primaryKey, rows, orderRow('HT-PK-V0', 0, 'late-v0-after-delete')).applied, false, 'delayed v0 update must not restore a deleted v0 row');
  assert.equal(orderUpdate(primaryKey, rows, orderRow('HT-PK-V7', 7, 'late-v7-after-delete')).applied, false, 'delayed v7 update must not restore a deleted v7 row');
  assert.equal(orderUpdate(primaryKey, rows, orderRow('HT-PK-V7', 99, 'late-v99-after-delete')).applied, false, 'a delete with unknown version blocks delayed updates until confirmation');
  assert.equal(primaryKey.confirmDeleteAbsent({ table: 'orders', id: 'HT-PK-V0', seq: deleteV0.seq }), true);
  assert.equal(primaryKey.confirmDeleteAbsent({ table: 'orders', id: 'HT-PK-V7', seq: deleteV7.seq }), true);
  const complete = primaryKey.mergeSnapshot({ table: 'orders', rawRows: [], currentRows: rows, loadId: undefined });
  assert.deepEqual(ids(complete), []);
  assert.equal(metaEntry(primaryKey, 'orders', 'HT-PK-V7').confirmedAbsent, true);
  assert.equal(orderUpdate(primaryKey, complete, orderRow('HT-PK-V7', 7, 'late-after-complete-refresh')).applied, false, 'even after a complete empty refresh, delayed old updates must stay blocked');
}

// 4. 删除发生在途快照/完整快照缺失：旧快照、重复删除和迟到更新都不能让记录回来。
{
  const sync = createSync();
  const oldRow = converters.orders(orderRow('HT-DELETE-DURING-LOAD', 7, 'before-delete'));
  const load = sync.beginLoad({ userId: 'user-a', epoch: 1 });
  const deleted = sync.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: oldRow.id, user_id: 'user-a' }, list: [oldRow] });
  assert.equal(deleted.applied, true);
  assert.equal(deleted.needsDeleteConfirmation, true);
  const merged = sync.mergeSnapshot({
    table: 'orders', rawRows: [orderRow('HT-DELETE-DURING-LOAD', 7, 'old-snapshot-row')], currentRows: deleted.list, loadId: load.loadId,
  });
  assert.deepEqual(ids(merged), [], 'an in-flight snapshot that still contains the deleted order must not restore it');
  assert.equal(metaEntry(sync, 'orders', 'HT-DELETE-DURING-LOAD').deleted, true);
  assert.equal(metaEntry(sync, 'orders', 'HT-DELETE-DURING-LOAD').versionUnknown, true);
  sync.finishLoad(load.loadId);
  assert.equal(orderUpdate(sync, merged, orderRow('HT-DELETE-DURING-LOAD', 7, 'late-after-load')).applied, false, 'late events after load completion must still respect the tombstone');
  assert.deepEqual(ids(merged), []);

  const absent = createSync();
  const current = [converters.orders(orderRow('HT-SNAPSHOT-MISSING', 7, 'before-missing'))];
  const missingLoad = absent.beginLoad({ userId: 'user-a', epoch: 2 });
  const afterEmptySnapshot = absent.mergeSnapshot({ table: 'orders', rawRows: [], currentRows: current, loadId: missingLoad.loadId });
  assert.deepEqual(ids(afterEmptySnapshot), [], 'a complete snapshot without the row must remove it from memory');
  const missingMeta = metaEntry(absent, 'orders', 'HT-SNAPSHOT-MISSING');
  assert.equal(missingMeta.deleted, true);
  assert.equal(missingMeta.versionUnknown, true, 'an unexplained snapshot absence must require confirmation rather than pretending the version is known');
  assert.equal(missingMeta.confirmedAbsent, true, 'a complete successful snapshot is proof of absence');
  assert.equal(orderUpdate(absent, afterEmptySnapshot, orderRow('HT-SNAPSHOT-MISSING', 7, 'delayed-after-snapshot')).applied, false, 'a delayed update must not restore an order confirmed absent by a complete snapshot');
  assert.equal(orderUpdate(absent, afterEmptySnapshot, orderRow('HT-SNAPSHOT-MISSING', 8, 'newer-after-snapshot')).applied, false);
  absent.finishLoad(missingLoad.loadId);
}

// 5. 删除确认的三种结果：仍存在、查无记录、查询失败。确认只在原待确认序号有效时生效。
{
  // 仍存在：恢复有效行，并替换加载期间的待重放 DELETE。
  const exists = createSync();
  const row = converters.orders(orderRow('HT-CONFIRM-EXISTS', 7, 'old-delete-row'));
  let load = exists.beginLoad({ userId: 'user-a', epoch: 1 });
  const deleted = exists.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: row.id, user_id: 'user-a' }, list: [row] });
  assert.equal(exists.hasPendingDeleteConfirmation({ table: 'orders', id: row.id, seq: deleted.seq }), true);
  assert.equal(exists.hasPendingDeleteConfirmation({ table: 'orders', id: row.id, seq: deleted.seq + 1 }), false, 'confirmation for another event sequence must be ignored');
  const restored = exists.acceptDeleteConfirmation({ table: 'orders', id: row.id, seq: deleted.seq, rawRow: orderRow('HT-CONFIRM-EXISTS', 7, 'server-still-has-row') });
  assert.equal(restored.applied, true);
  assert.equal(restored.row.booker, 'server-still-has-row', 'confirmation must return the converted authoritative server row');
  assert.ok(restored.seq > deleted.seq, 'a confirmation during active loading must allocate a new replay sequence');
  const liveMeta = metaEntry(exists, 'orders', 'HT-CONFIRM-EXISTS');
  assert.equal(liveMeta.deleted, false);
  assert.equal(liveMeta.versionUnknown, false);
  assert.equal(liveMeta.version, 7);
  const liveState = plain(exists.state());
  assert.equal(liveState.pendingEvents.some(event => event.eventType === 'DELETE' && event.table === 'orders' && event.row.id === 'HT-CONFIRM-EXISTS'), false, 'the obsolete pending DELETE must be removed');
  assert.equal(liveState.pendingEvents.some(event => event.eventType === 'UPDATE' && event.seq === restored.seq && event.row.booker === 'server-still-has-row'), true, 'the restored row must be queued for the in-flight snapshot');
  assert.deepEqual(plain(exists.consumeDirty()), { orders: true, otherIncome: false, ledger: false });
  const merged = exists.mergeSnapshot({ table: 'orders', rawRows: [orderRow('HT-CONFIRM-EXISTS', 7, 'older-snapshot-copy')], currentRows: [restored.row], loadId: load.loadId });
  assert.equal(merged[0].booker, 'server-still-has-row', 'the restored authoritative row must survive the in-flight snapshot');
  assert.equal(orderUpdate(exists, merged, orderRow('HT-CONFIRM-EXISTS', 6, 'too-old')).applied, false, 'rows older than the restored version must still be rejected');
  exists.finishLoad(load.loadId);

  // 查无记录：保留删除标记并确认不存在，迟到更新仍被挡住。
  const absent = createSync();
  const absentRow = converters.orders(orderRow('HT-CONFIRM-ABSENT', 7));
  const deletedAbsent = absent.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: absentRow.id, user_id: 'user-a' }, list: [absentRow] });
  assert.equal(absent.confirmDeleteAbsent({ table: 'orders', id: absentRow.id, seq: deletedAbsent.seq }), true);
  const absentMeta = metaEntry(absent, 'orders', 'HT-CONFIRM-ABSENT');
  assert.equal(absentMeta.deleted, true);
  assert.equal(absentMeta.confirmedAbsent, true);
  assert.equal(orderUpdate(absent, deletedAbsent.list, orderRow('HT-CONFIRM-ABSENT', 7, 'late-after-absent-confirm')).applied, false);
  assert.equal(absent.confirmDeleteAbsent({ table: 'orders', id: 'missing-id', seq: deletedAbsent.seq }), false, 'confirmation must be rejected for a non-pending id');

  // 查询失败：不调用模块确认结果，待确认状态必须保留；随后可重试。
  const failed = createSync();
  const failedRow = converters.orders(orderRow('HT-CONFIRM-FAIL', 7));
  const deletedFailed = failed.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: failedRow.id, user_id: 'user-a' }, list: [failedRow] });
  // 模拟 Supabase 查询抛错：主程序不调用 confirmDeleteAbsent / acceptDeleteConfirmation。
  const failedMeta = metaEntry(failed, 'orders', 'HT-CONFIRM-FAIL');
  assert.equal(failedMeta.deleted, true);
  assert.equal(failedMeta.versionUnknown, true);
  assert.equal(failedMeta.confirmedAbsent, false, 'a failed confirmation query must never be treated as proof of absence');
  assert.equal(failed.hasPendingDeleteConfirmation({ table: 'orders', id: failedRow.id, seq: deletedFailed.seq }), true, 'a failed confirmation must remain retryable');
  assert.equal(failed.confirmDeleteAbsent({ table: 'orders', id: failedRow.id, seq: deletedFailed.seq }), true, 'retry after a failed query may confirm absence');
  assert.equal(metaEntry(failed, 'orders', 'HT-CONFIRM-FAIL').confirmedAbsent, true);

  // 查询失败后，另一条成功的完整刷新也能恢复为服务端真实状态。
  const refresh = createSync();
  const refreshRow = converters.orders(orderRow('HT-CONFIRM-REFRESH', 7));
  refresh.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: refreshRow.id, user_id: 'user-a' }, list: [refreshRow] });
  const refreshLoad = refresh.beginLoad({ userId: 'user-a', epoch: 3 });
  const refreshed = refresh.mergeSnapshot({ table: 'orders', rawRows: [orderRow('HT-CONFIRM-REFRESH', 7, 'server-refresh-restored')], currentRows: [], loadId: refreshLoad.loadId });
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].booker, 'server-refresh-restored', 'a successful refresh can restore a row that still exists on the server');
  assert.equal(metaEntry(refresh, 'orders', 'HT-CONFIRM-REFRESH').deleted, false);
  refresh.finishLoad(refreshLoad.loadId);
}

// 6. 其它收入与流水：缺失版本删除、重复删除、合法新增及版本比较分别验证。
{
  const sync = createSync();
  let incomes = [];
  const newerIncome = incomeRow('OI-1', '2026-12-30T10:00:00Z', 'income-newer');
  const olderIncome = incomeRow('OI-1', '2026-12-30T09:00:00Z', 'income-older');
  let event = sync.receiveEvent({ table: 'other_income', eventType: 'INSERT', rawRow: newerIncome, list: incomes });
  assert.equal(event.applied, true);
  incomes = event.list;
  assert.equal(sync.receiveEvent({ table: 'other_income', eventType: 'UPDATE', rawRow: olderIncome, list: incomes }).applied, false, 'an older updated_at must not overwrite newer other income');
  assert.equal(incomes[0].name, 'income-newer');
  const incomeDelete = sync.receiveEvent({ table: 'other_income', eventType: 'DELETE', rawRow: { id: 'OI-1', user_id: 'user-a' }, list: incomes });
  assert.equal(incomeDelete.applied, true);
  assert.equal(incomeDelete.needsDeleteConfirmation, true, 'missing updated_at on delete must request confirmation');
  assert.deepEqual(ids(incomeDelete.list), []);
  assert.equal(sync.receiveEvent({ table: 'other_income', eventType: 'DELETE', rawRow: { id: 'OI-1', user_id: 'user-a' }, list: incomeDelete.list }).applied, false, 'duplicate other-income delete must be idempotent');
  assert.equal(sync.receiveEvent({ table: 'other_income', eventType: 'UPDATE', rawRow: incomeRow('OI-1', '2026-12-30T11:00:00Z', 'late-after-delete'), list: incomeDelete.list }).applied, false, 'delayed other-income update must not resurrect a tombstoned row');
  assert.equal(sync.confirmDeleteAbsent({ table: 'other_income', id: 'OI-1', seq: incomeDelete.seq }), true);
  const newIncome = incomeRow('OI-NEW', '2026-12-30T12:00:00Z', 'legitimate-new-income');
  const incomeInsert = sync.receiveEvent({ table: 'other_income', eventType: 'INSERT', rawRow: newIncome, list: incomeDelete.list });
  assert.equal(incomeInsert.applied, true, 'a legitimate new other-income id must still be accepted');
  assert.deepEqual(ids(incomeInsert.list), ['OI-NEW']);
  assert.equal(incomeInsert.dirty, true);
  assert.deepEqual(plain(sync.consumeDirty()), { orders: false, otherIncome: true, ledger: false }, 'an other-income event must only mark the other-income cache dirty');

  let ledger = [];
  const newerLedger = ledgerRow('L-1', '2026-12-30T10:00:00Z', 'ledger-newer');
  const olderLedger = ledgerRow('L-1', '2026-12-30T09:00:00Z', 'ledger-older');
  event = sync.receiveEvent({ table: 'ledger_transactions', eventType: 'INSERT', rawRow: newerLedger, list: ledger });
  assert.equal(event.applied, true);
  ledger = event.list;
  assert.equal(sync.receiveEvent({ table: 'ledger_transactions', eventType: 'UPDATE', rawRow: olderLedger, list: ledger }).applied, false, 'an older created_at must not overwrite newer ledger state');
  assert.equal(ledger[0].note, 'ledger-newer');
  const ledgerDelete = sync.receiveEvent({ table: 'ledger_transactions', eventType: 'DELETE', rawRow: { id: 'L-1' }, list: ledger });
  assert.equal(ledgerDelete.applied, true);
  assert.equal(ledgerDelete.needsDeleteConfirmation, true, 'missing created_at on ledger delete must request confirmation');
  assert.deepEqual(ids(ledgerDelete.list), []);
  assert.equal(sync.receiveEvent({ table: 'ledger_transactions', eventType: 'DELETE', rawRow: { id: 'L-1' }, list: ledgerDelete.list }).applied, false, 'duplicate ledger delete must be idempotent');
  assert.equal(sync.receiveEvent({ table: 'ledger_transactions', eventType: 'UPDATE', rawRow: ledgerRow('L-1', '2026-12-30T11:00:00Z', 'late-ledger-resurrected'), list: ledgerDelete.list }).applied, false, 'delayed ledger update must not resurrect a tombstoned row');
  assert.equal(sync.confirmDeleteAbsent({ table: 'ledger_transactions', id: 'L-1', seq: ledgerDelete.seq }), true);
  const newLedger = ledgerRow('L-NEW', '2026-12-30T12:00:00Z', 'legitimate-new-ledger');
  const ledgerInsert = sync.receiveEvent({ table: 'ledger_transactions', eventType: 'INSERT', rawRow: newLedger, list: ledgerDelete.list });
  assert.equal(ledgerInsert.applied, true, 'a legitimate new ledger id must still be accepted');
  assert.deepEqual(ids(ledgerInsert.list), ['L-NEW']);
  assert.equal(ledgerInsert.dirty, true);
  assert.deepEqual(plain(sync.consumeDirty()), { orders: false, otherIncome: false, ledger: true }, 'a ledger event must only mark the ledger cache dirty');
}

// 7. 导入提交及撤回：完整快照能显示三表新增；撤回后缺失行被完整移除，旧事件不能复活。
{
  const sync = createSync();
  const importedOrder = orderRow('HT-IMPORT-1', 1, 'imported-order');
  const importedIncome = incomeRow('OI-IMPORT-1', '2026-12-30T13:00:00Z', 'imported-income');
  const importedLedger = ledgerRow('L-IMPORT-1', '2026-12-30T13:00:00Z', 'imported-ledger');
  const commit = sync.beginLoad({ userId: 'user-a', epoch: 7 });
  let orders = sync.mergeSnapshot({ table: 'orders', rawRows: [importedOrder], currentRows: [], loadId: commit.loadId });
  let incomes = sync.mergeSnapshot({ table: 'other_income', rawRows: [importedIncome], currentRows: [], loadId: commit.loadId });
  let ledger = sync.mergeSnapshot({ table: 'ledger_transactions', rawRows: [importedLedger], currentRows: [], loadId: commit.loadId });
  assert.deepEqual([ids(orders), ids(incomes), ids(ledger)], [['HT-IMPORT-1'], ['OI-IMPORT-1'], ['L-IMPORT-1']], 'a successful import refresh must display all three record types');
  sync.finishLoad(commit.loadId);
  const undo = sync.beginLoad({ userId: 'user-a', epoch: 8 });
  orders = sync.mergeSnapshot({ table: 'orders', rawRows: [], currentRows: orders, loadId: undo.loadId });
  incomes = sync.mergeSnapshot({ table: 'other_income', rawRows: [], currentRows: incomes, loadId: undo.loadId });
  ledger = sync.mergeSnapshot({ table: 'ledger_transactions', rawRows: [], currentRows: ledger, loadId: undo.loadId });
  assert.deepEqual([ids(orders), ids(incomes), ids(ledger)], [[], [], []], 'a successful undo refresh must remove all imported rows');
  assert.equal(metaEntry(sync, 'orders', 'HT-IMPORT-1').confirmedAbsent, true);
  assert.equal(metaEntry(sync, 'other_income', 'OI-IMPORT-1').confirmedAbsent, true);
  assert.equal(metaEntry(sync, 'ledger_transactions', 'L-IMPORT-1').confirmedAbsent, true);
  assert.equal(orderUpdate(sync, orders, orderRow('HT-IMPORT-1', 1, 'late-import-order')).applied, false, 'delayed order events after undo must not restore imported rows');
  assert.equal(sync.receiveEvent({ table: 'other_income', eventType: 'UPDATE', rawRow: incomeRow('OI-IMPORT-1', '2026-12-30T14:00:00Z', 'late-import-income'), list: incomes }).applied, false);
  assert.equal(sync.receiveEvent({ table: 'ledger_transactions', eventType: 'UPDATE', rawRow: ledgerRow('L-IMPORT-1', '2026-12-30T14:00:00Z', 'late-import-ledger'), list: ledger }).applied, false);
  sync.finishLoad(undo.loadId);
}

// 8. 流水局部更新不能冒充全量加载完成：同步模块只暴露脏标记，完整加载状态仍只由主程序 loadCloudData 修改。
{
  const sync = createSync();
  const base = converters.ledger_transactions(ledgerRow('L-PARTIAL', '2026-12-30T10:00:00Z', 'original'));
  const updated = sync.receiveEvent({ table: 'ledger_transactions', eventType: 'UPDATE', rawRow: ledgerRow('L-PARTIAL', '2026-12-30T10:00:00Z', 'partial-note-change'), list: [base] });
  assert.equal(updated.applied, true);
  assert.equal(updated.list[0].note, 'partial-note-change');
  assert.deepEqual(plain(sync.consumeDirty()), { orders: false, otherIncome: false, ledger: true });
  const realtimeLedger = appSource.slice(appSource.indexOf('function applyRealtimeLedgerChange('), appSource.indexOf('function flushRealtimeUpdates('));
  assert.match(realtimeLedger, /sync\.receiveEvent\(\{table:'ledger_transactions'/, 'the ledger handler must delegate merging to the sync module');
  assert.doesNotMatch(realtimeLedger, /ledgerAvailable\s*=\s*true|ledgerDataMode\s*=\s*['"]ready['"]/, 'a single ledger event must never claim the full ledger load is ready');
  assert.match(appSource, /only loadCloudData|只有 loadCloudData/, 'the code must document that only a complete load restores the ready state');
}

// 9. 会话隔离：注销销毁 A 的实例；A 的迟到查询/确认/事件不能触碰 B 的实例。
{
  const syncA = createSync();
  const rowA = converters.orders(orderRow('HT-A-ONLY', 7, 'A-data', { user_id: 'user-a' }));
  let listA = [rowA];
  const loadA = syncA.beginLoad({ userId: 'user-a', epoch: 1 });
  const deleteA = syncA.receiveEvent({ table: 'orders', eventType: 'DELETE', rawRow: { id: 'HT-A-ONLY', user_id: 'user-a' }, list: listA });
  assert.equal(syncA.hasPendingDeleteConfirmation({ table: 'orders', id: 'HT-A-ONLY', seq: deleteA.seq }), true);
  syncA.destroy();
  assert.equal(plain(syncA.state()).destroyed, true);
  assert.equal(syncA.destroy(), undefined, 'destroy must be idempotent');
  const afterDestroy = plain(syncA.state());
  assert.deepEqual([afterDestroy.loads.length, afterDestroy.pendingEvents.length, afterDestroy.eventSequence, afterDestroy.dirty.orders], [0, 0, 0, false], 'destroy must clear every piece of session sync state');

  const syncB = createSync();
  const rowB = converters.orders(orderRow('HT-B-ONLY', 0, 'B-data', { user_id: 'user-b' }));
  let listB = syncB.receiveEvent({ table: 'orders', eventType: 'INSERT', rawRow: rowB, list: [] }).list;
  const loadB = syncB.beginLoad({ userId: 'user-b', epoch: 2 });
  const bBefore = JSON.stringify(plain(syncB.state()));
  // A 的旧加载/查询/确认回调晚到：对 A 实例的操作必须是空操作。
  assert.equal(syncA.isLatestLoad('user-a', loadA.loadId), false);
  assert.equal(syncA.finishLoad(loadA.loadId), false);
  const lateA = syncA.receiveEvent({ table: 'orders', eventType: 'UPDATE', rawRow: orderRow('HT-A-ONLY', 8, 'late-A', { user_id: 'user-a' }), list: listA });
  assert.equal(lateA.applied, false);
  assert.deepEqual(ids(lateA.list), ['HT-A-ONLY'], 'operations on a destroyed instance must not mutate even the stale list');
  assert.deepEqual(ids(syncA.mergeSnapshot({ table: 'orders', rawRows: [], currentRows: listA, loadId: loadA.loadId })), ['HT-A-ONLY']);
  assert.equal(syncA.acceptDeleteConfirmation({ table: 'orders', id: 'HT-A-ONLY', seq: deleteA.seq, rawRow: rowA }).applied, false);
  assert.equal(syncA.confirmDeleteAbsent({ table: 'orders', id: 'HT-A-ONLY', seq: deleteA.seq }), false);
  assert.deepEqual(plain(syncA.consumeDirty()), { orders: false, otherIncome: false, ledger: false });
  assert.equal(JSON.stringify(plain(syncB.state())), bBefore, 'late callbacks from session A must not change session B metadata');
  assert.equal(listB.length, 1);
  assert.equal(listB[0].id, 'HT-B-ONLY');
  assert.equal(syncB.isLatestLoad('user-b', loadB.loadId), true);
  assert.equal(syncB.consumeDirty().orders, true, 'session B must keep its own dirty state');
  syncB.finishLoad(loadB.loadId);
  listB = orderUpdate(syncB, listB, orderRow('HT-B-ONLY', 1, 'B-updated', { user_id: 'user-b' })).list;
  assert.equal(listB[0].booker, 'B-updated');
  assert.equal(listB.some(row => row.id === 'HT-A-ONLY'), false, 'A data must never leak into B instance');
}

// 10. R4-01：删除后发起的完整加载成功且行缺失时，作废更早的未完成单条确认（三表统一）。
{
  const tableCases = [
    ['orders', id => ({ id, version: 7, booker: 'old-order' })],
    ['other_income', id => ({ id, updated_at: '2026-12-01T00:00:00Z', name: 'old-income' })],
    ['ledger_transactions', id => ({ id, created_at: '2026-12-01T00:00:00Z', note: 'old-ledger' })],
  ];
  for (const [table, rawRowFor] of tableCases) {
    const sync = createSync();
    const oldRaw = rawRowFor('probe');
    const del = sync.receiveEvent({ table, eventType: 'DELETE', rawRow: { id: 'probe' }, list: [converters[table](oldRaw)] });
    assert.equal(del.applied, true, `${table}: missing-version delete must apply`);
    assert.equal(del.needsDeleteConfirmation, true, `${table}: missing-version delete must request confirmation`);
    const { loadId } = sync.beginLoad({ userId: 'A', epoch: 1 });
    const after = sync.mergeSnapshot({ table, rawRows: [], currentRows: del.list, loadId });
    sync.finishLoad(loadId);
    assert.equal(after.length, 0, `${table}: successful empty snapshot must keep the row absent`);
    const meta = metaEntry(sync, table, 'probe');
    assert.equal(meta.deleted, true, `${table}: tombstone must remain`);
    assert.equal(meta.versionUnknown, true, `${table}: tombstone version must remain unknown`);
    assert.equal(meta.confirmedAbsent, true, `${table}: successful complete snapshot must confirm absence`);
    assert.equal(sync.hasPendingDeleteConfirmation({ table, id: 'probe', seq: del.seq }), false, `${table}: earlier pending confirmation must be invalidated`);
    const late = sync.acceptDeleteConfirmation({ table, id: 'probe', seq: del.seq, rawRow: oldRaw });
    assert.equal(late.applied, false, `${table}: stale late confirmation must not restore a row confirmed absent by a complete snapshot`);
    assert.equal(sync.confirmDeleteAbsent({ table, id: 'probe', seq: del.seq }), false, `${table}: stale confirmation must also be rejected for absent result`);
    assert.equal(sync.state().tables[table].find(entry => entry.id === 'probe').deleted, true, `${table}: row must stay tombstoned after stale confirmation`);
  }
}

// 11. 相反时序：加载先开始、删除后发生，旧快照不能裁决后来的删除，待确认查询仍有效。
{
  const tableCases = [
    ['orders', id => ({ id, version: 7, booker: 'old-order' })],
    ['other_income', id => ({ id, updated_at: '2026-12-01T00:00:00Z', name: 'old-income' })],
    ['ledger_transactions', id => ({ id, created_at: '2026-12-01T00:00:00Z', note: 'old-ledger' })],
  ];
  for (const [table, rawRowFor] of tableCases) {
    for (const staleSnapshotRows of [[], [rawRowFor('probe')]]) {
      const sync = createSync();
      const oldRaw = rawRowFor('probe');
      const load = sync.beginLoad({ userId: 'A', epoch: 1 });
      const del = sync.receiveEvent({ table, eventType: 'DELETE', rawRow: { id: 'probe' }, list: [converters[table](oldRaw)] });
      assert.equal(del.applied, true);
      assert.equal(del.needsDeleteConfirmation, true);
      const after = sync.mergeSnapshot({ table, rawRows: staleSnapshotRows, currentRows: del.list, loadId: load.loadId });
      assert.equal(after.length, 0, `${table}: an old snapshot must not undo a delete received after the load started (snapshot rows=${staleSnapshotRows.length})`);
      const meta = metaEntry(sync, table, 'probe');
      assert.equal(meta.deleted, true, `${table}: later delete tombstone must survive the old snapshot`);
      assert.equal(meta.versionUnknown, true, `${table}: missing-version tombstone must stay unknown`);
      assert.equal(meta.confirmedAbsent, false, `${table}: snapshot started before the delete must not confirm absence`);
      assert.equal(sync.hasPendingDeleteConfirmation({ table, id: 'probe', seq: del.seq }), true, `${table}: later delete confirmation must remain pending`);
      sync.finishLoad(load.loadId);
      const restored = sync.acceptDeleteConfirmation({ table, id: 'probe', seq: del.seq, rawRow: oldRaw });
      assert.equal(restored.applied, true, `${table}: a valid confirmation that finds the row must still restore it`);
      assert.equal(restored.row.id, 'probe');
      assert.equal(metaEntry(sync, table, 'probe').deleted, false, `${table}: restored row must become live`);
    }
  }
}

// 12. 已由完整快照确认缺失的行，可由后续新的有效快照重新引入；旧确认仍被拒绝。
{
  const tableCases = [
    ['orders', id => ({ id, version: 7, booker: 'old-order' })],
    ['other_income', id => ({ id, updated_at: '2026-12-01T00:00:00Z', name: 'old-income' })],
    ['ledger_transactions', id => ({ id, created_at: '2026-12-01T00:00:00Z', note: 'old-ledger' })],
  ];
  for (const [table, rawRowFor] of tableCases) {
    const sync = createSync();
    const oldRaw = rawRowFor('reintroduced');
    const del = sync.receiveEvent({ table, eventType: 'DELETE', rawRow: { id: 'reintroduced' }, list: [converters[table](oldRaw)] });
    const absentLoad = sync.beginLoad({ userId: 'A', epoch: 1 });
    const absent = sync.mergeSnapshot({ table, rawRows: [], currentRows: del.list, loadId: absentLoad.loadId });
    sync.finishLoad(absentLoad.loadId);
    assert.equal(absent.length, 0);
    assert.equal(metaEntry(sync, table, 'reintroduced').confirmedAbsent, true);
    assert.equal(sync.acceptDeleteConfirmation({ table, id: 'reintroduced', seq: del.seq, rawRow: oldRaw }).applied, false, `${table}: old confirmation after absence stays invalid`);
    const reintroduceLoad = sync.beginLoad({ userId: 'A', epoch: 2 });
    const reintroduced = sync.mergeSnapshot({ table, rawRows: [oldRaw], currentRows: [], loadId: reintroduceLoad.loadId });
    sync.finishLoad(reintroduceLoad.loadId);
    assert.equal(reintroduced.length, 1, `${table}: a new valid snapshot may reintroduce a confirmed-absent row`);
    assert.equal(reintroduced[0].id, 'reintroduced');
    const liveMeta = metaEntry(sync, table, 'reintroduced');
    assert.equal(liveMeta.deleted, false, `${table}: reintroduced row must be live`);
    assert.equal(liveMeta.versionUnknown, false, `${table}: reintroduced row must have a known version`);
    assert.equal(liveMeta.confirmedAbsent, false, `${table}: reintroduced row must clear confirmedAbsent`);
    assert.equal(sync.acceptDeleteConfirmation({ table, id: 'reintroduced', seq: del.seq, rawRow: oldRaw }).applied, false, `${table}: earlier confirmation must remain stale after reintroduction`);
  }
}

console.log('Realtime sync regression tests passed');
