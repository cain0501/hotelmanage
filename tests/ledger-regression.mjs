import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [source, coreSource, realtimeSyncSource, migration, html] = await Promise.all([
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/shared/ledger-core.js'), 'utf8'),
  readFile(resolve(root, 'public/shared/realtime-sync.js'), 'utf8'),
  readFile(resolve(root, 'supabase/migrations/20261026120000_order_save_ledger_idempotency.sql'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);
const loadCloudData = source.slice(source.indexOf('async function loadCloudData('), source.indexOf('function applyRealtimeOrderChange('));
const realtimeLedger = source.slice(source.indexOf('function applyRealtimeLedgerChange('), source.indexOf('async function setupRealtime('));
const realtimeSetup = source.slice(source.indexOf('async function setupRealtime('), source.indexOf('function clearSessionScopedState('));

assert.match(source, /const ledgerCore = globalThis\.HotelOperationsLedger/, 'the app must use the shared ledger rules');
assert.match(source, /const saveOrderAtomically = async \(/, 'order saves must go through the atomic RPC helper');
assert.match(source, /supabaseClient\.rpc\('save_order_with_ledger'/, 'the atomic helper must call the server transaction RPC');
assert.match(source, /p_expected_version: expectedVersion/, 'the atomic save must send the optimistic version');
assert.match(source, /p_request_id: requestId/, 'the atomic save must send a stable request id');
assert.match(source, /p_draft_id: draftId \|\| null/, 'the atomic save must include the optional AI draft id');
assert.match(source, /p_draft_field_changes: Number\(draftDiff\?\.count \|\| 0\)/, 'the atomic save must send the draft edit count');
assert.match(source, /p_draft_changed_fields: Array\.isArray\(draftDiff\?\.fields\)/, 'the atomic save must send only draft field ids');
assert.doesNotMatch(source, /saveLedgerTransaction/, 'the client must not keep a direct ledger insert fallback');
assert.doesNotMatch(source, /const saveOrder = async/, 'the client must not keep a direct order upsert helper');
assert.doesNotMatch(source, /markOrderDraftApplied/, 'draft application must be committed inside the order RPC');
assert.doesNotMatch(realtimeLedger, /ledgerDataMode\s*=\s*'ready'|ledgerAvailable\s*=\s*true/, 'a single realtime event must not restore the ready state after a load failure');
assert.match(realtimeLedger, /只有 loadCloudData[\s\S]*完整查询成功才能把 ledgerAvailable\/ledgerDataMode 恢复为 ready/, 'the realtime path must document that only a complete load can restore ready');
assert.match(source, /form\.dataset\.saveMutationId/, 'order form must reuse its mutation key after a failed save');
assert.match(source, /draftId=editId\|\|form\.dataset\.draftId\|\|newOrderId\(type\)/, 'new orders must reuse their id across a retry');
assert.match(coreSource, /mutationKey: `\$\{mutation\}:\$\{kind\}`/, 'each ledger fact must derive a stable key from the save attempt');
assert.match(source, /const ledgerChanges=ledgerCore\.buildOrderLedgerChanges\(\{before:previous,after:order,mutationKey,date:/, 'order saves must calculate facts from the shared ledger rules');
assert.match(source, /ledgerCore\.assertNoCashFactReduction\(\{before:previous,after:order\}\)/, 'ordinary order editing must block reductions of registered cash facts');
assert.match(source, /saveOrderAtomically\(\{order,expectedVersion:editId\?editVersion:null,requestId:mutationKey,draftId:draftIdForSave\|\|null,draftDiff:aiDraftDiff,financialDates\}\)/, 'the form must submit order, captured version, request id, optional draft and cash dates together');
assert.match(source, /dataset\.editVersion=String\(Number\(o\.version\|\|0\)\)/, 'opening an edit form must capture the original version');
assert.match(source, /expectedVersion:editId\?editVersion:null/, 'submission must not read the latest in-memory version after realtime updates');
assert.match(source, /Object\.assign\(order,\{version:Number\(savedResult\?\.version/, 'a successful RPC result must update the local order version');
assert.match(source, /提交结果未知/, 'a network/unknown save result must be distinguished from a definite failure');
assert.match(source, /订单已保存到云端，但刷新数据失败/, 'a successful save followed by a failed refresh must not be reported as a failed save');
assert.doesNotMatch(source, /oldLedgerState/, 'reactivating an order must not rebuild the old ledger state from zero');
assert.doesNotMatch(source, /removeLedgerTransactionsForOrder|purgeFailedOrderLedgers/, 'reads and order saves must not delete failed-order ledger rows');
assert.doesNotMatch(source, /if\(isFailedOrder\(order\)\)await removeLedgerTransactionsForOrder/, 'saving a cancelled order must not clear its ledger rows');
assert.doesNotMatch(source, /from\('ledger_transactions'\)\s*\.(insert|delete)\(/, 'the client must not directly insert or delete ledger rows');
assert.doesNotMatch(source, /from\('orders'\)\s*\.delete\(/, 'the client must not delete orders directly');
assert.doesNotMatch(loadCloudData, /\.(insert|update|upsert|delete)\(|purgeFailedOrderLedgers/, 'loading cloud data must not write or delete cash records');
assert.match(source, /if\(cloudReady&&currentUser\)await loadCloudData\(\{allowMigration:false,silent:true\}\)/, 'a successful save must refresh the ledger from the server');
assert.match(realtimeSyncSource, /function mergeLedgerRecord\(list, eventType, rawRow, seq\)/, 'Realtime responses must keep a version-aware ledger merge path in the sync module');
assert.match(source, /sync\.receiveEvent\(\{table:'ledger_transactions',eventType:payload\.eventType,rawRow:row,list:ledgerTransactions\}\)/, 'Realtime ledger events must delegate merging to the sync module');
assert.match(realtimeSyncSource, /const versionMissing = rawRow\.version === undefined/, 'order deletion must distinguish a missing version from a real version 0');
assert.match(realtimeSyncSource, /versionUnknown: true/, 'missing-version deletes must record an unknown-version tombstone');
assert.match(source, /async function confirmMissingVersionDelete/, 'missing-version deletes must be checked against server state');
assert.match(realtimeSetup, /table:'ledger_transactions' \}, payload => applyRealtimeLedgerChange\(payload,context\)/, 'ledger DELETE must not use a user_id filter that default REPLICA IDENTITY old rows cannot satisfy');
assert.doesNotMatch(realtimeSetup, /table:'ledger_transactions', filter:/, 'ledger subscription must not filter DELETE old records by user_id');
assert.match(source, /version: Number\(row\.version \|\| 0\)/, 'cloud rows must carry the optimistic order version');
assert.match(coreSource, /function orderLedgerSnapshot\(order\)/, 'snapshot fallback must remain available in the shared ledger rules');
assert.match(coreSource, /function orderCashRows\(/, 'real ledger rows and snapshot fallback must be selected through one function');
assert.match(coreSource, /if \(mode === LEDGER_DATA_MODES\.ERROR\) return \[\]/, 'a ledger load failure must not fall back to order snapshots');
assert.match(coreSource, /if \(mode === LEDGER_DATA_MODES\.LEGACY\) return orders\.flatMap\(order => orderLedgerSnapshot\(order\)\)/, 'snapshots are limited to explicit legacy compatibility mode');
assert.match(source, /ledgerAvailable = false; ledgerTransactions = \[\]; ledgerDataMode = 'error'/, 'cloud loading must clear stale ledger data before querying');
assert.match(source, /ledgerDataMode = 'ready'/, 'a successful ledger query must switch to the real-row mode');
assert.match(source, /历史兼容模式：当前数据库没有资金流水表/, 'a missing ledger table must be labelled as legacy compatibility');
assert.match(source, /ledgerDataMode = 'error'/, 'network or query failures must be kept distinct from compatibility mode');
assert.match(source, /未使用订单快照替代，避免遗漏退款/, 'a ledger load failure must be visible and must not be replaced by snapshots');
assert.match(source, /ledgerCore\.orderCashRows\(\{orders,ledgerTransactions,ledgerAvailable,dataMode:ledgerDataMode\}\)/, 'cash rows must receive the explicit ledger data mode');
assert.match(source, /const pendingSupplier=dashboardOrders\(\)\.reduce/, 'unpaid supplier cost must be shown separately from cash outflow');
assert.match(source, /ledgerCore\.pendingRefundAmount\(\{orders,ledgerTransactions,ledgerAvailable,dataMode:ledgerDataMode\}\)/, 'cancelled/refunded customer net receipts must be shown separately as pending refund or review');
assert.match(html, /id="ledgerDataNotice"/, 'the ledger view must expose a data completeness notice');
assert.match(source, /ledgerCore\.orderDeletionGuard\(\{order,ledgerTransactions,ledgerAvailable,dataMode:ledgerDataMode,serverConsistencyAvailable:false\}\)/, 'deletion must use the shared guard and require a server consistency guarantee');
assert.match(coreSource, /function buildRefundLedgerRecord/, 'refund calculation and record building must be retained');
assert.match(coreSource, /function assertRefundWithinNet/, 'refund net checks must be retained for calculation and tests');
assert.match(source, /async function registerOrderPayment\(orderId,kind\)\{/, 'receipt and commission registration must share one validated entry point');
assert.match(source, /ledgerCore\.planRegisterEntry\(\{order:baseOrder,kind,value\}\)/, 'commission and receipt registration must use the validated amount plan against the opened order snapshot');
assert.match(source, /saveOrderAtomically\(\{order:nextOrder,expectedVersion:baseVersion,requestId,financialDates:\{\[kind\]:financialDate\}\}\)/, 'receipt/commission registration must use the same atomic RPC with an explicit cash date');
assert.match(source, /const previous=pendingPaymentOperations\.get\(operationKey\)/, 'receipt/commission retries must reuse the pending operation for the same order and kind');
assert.match(source, /previous\?\.signature===signature\?previous\.requestId:/, 'a retry with the same amount and version must reuse the original request id');
assert.match(source, /previous\?\.signature===signature\?previous\.financialDate:chinaToday\(\)/, 'a receipt/commission retry must reuse the original cash date instead of crossing midnight');
assert.match(source, /const chinaToday = \(\) => hotelDomain\.dateKeyInChina\(\);/, 'business dates must be resolved dynamically in Beijing time');
assert.doesNotMatch(source, /const today = hotelDomain\.dateKeyInChina\(\)/, 'the app must not freeze today at page load');
assert.match(source, /const gmv=financialValues\.gmv; let received=financialValues\.received;/, 'the order form must use strictly parsed financial values');
assert.match(source, /hotelDomain\.parseFinancialAmount\(raw,\{allowZero:true,field:label\}\)/, 'all order-form financial fields must use the shared decimal parser');
assert.match(source, /hotelDomain\.parseFinancialAmount\(byId\('otherIncomeAmount'\)\.value/, 'other income amounts must use the shared decimal parser');
assert.match(coreSource, /const parseFinancialAmount = domain\.parseFinancialAmount/, 'the ledger rules must reuse the shared decimal parser');
assert.match(coreSource, /function orderCashFactReductions/, 'cash fact reductions must be computed by a shared testable rule');
assert.match(coreSource, /function assertNoCashFactReduction/, 'ordinary order editing must have a shared reduction guard');
assert.doesNotMatch(source, /Math\.min\(order\.gmv,order\.received/, 'receipt registration must reject excess amounts instead of clamping them');
assert.doesNotMatch(source, /Math\.min\(commissionExpected\(order\),commissionReceived\(order\)/, 'commission registration must reject excess amounts instead of clamping them');
assert.match(source, /登记退款（待数据库校验）/, 'the refund button must disclose that database verification is pending');
assert.match(source, /登记退款暂未开放/, 'the formal refund write entry must be paused');
assert.match(source, /async function revertImportBatch\(batchId\)/, 'the import revert entry must exist for the second-round transaction flow');
assert.match(source, /supabaseClient\.rpc\('revert_import_batch'/, 'import revert must execute through the server transaction RPC');
assert.ok(
  html.indexOf('shared/domain.js') < html.indexOf('shared/ledger-core.js')
  && html.indexOf('shared/ledger-core.js') < html.indexOf('app.js?v='),
  'the shared ledger rules must load after the domain module and before app.js',
);
assert.match(migration, /add column if not exists transaction_key/, 'database must persist order-save mutation keys');
assert.match(migration, /ledger_transactions_transaction_key_unique_idx/, 'database must enforce mutation-key uniqueness per user');

console.log('Ledger retention, atomic save and retry regression tests passed');
