import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'public/app.js'), 'utf8');
const coreSource = await readFile(resolve(root, 'public/shared/import-core.js'), 'utf8');
const realtimeMigration = await readFile(resolve(root, 'supabase/migrations/20261023130000_enable_realtime_sync.sql'), 'utf8');
const html = await readFile(resolve(root, 'public/index.html'), 'utf8');
const previewStart = source.indexOf('async function importExcelPreview(');
const importExcelPreview = source.slice(previewStart, source.indexOf("byId('periodSelect')", previewStart));
const commitPendingImport = source.slice(source.indexOf('async function commitPendingImport('), source.indexOf('function renderImportPreview('));
const renderImportPreview = source.slice(source.indexOf('function renderImportPreview('), source.indexOf('function importBlockReasonText('));
const revertImportBatch = source.slice(source.indexOf('async function revertImportBatch('), source.indexOf('async function importExcelPreview('));

assert.match(source, /const importCore = globalThis\.HotelOperationsImport/, 'the app must use the shared import rules');
assert.match(source, /importBatchId: row\.import_batch_id \|\| ''/, 'cloud rows must retain the import batch id');
assert.match(source, /sourceRow: row\.source_row \|\| null/, 'cloud rows must retain the source row');
assert.match(source, /async function findExistingImportBatch\(file,knownFingerprint=''\)/, 'preview duplicate lookup must be read-only and reuse the computed fingerprint');
assert.match(source, /\.eq\('status','active'\)\.maybeSingle\(\)/, 'preview duplicate lookup must only find the current active import batch');
assert.match(source, /pendingImport\.duplicate=existingBatch\?\.status==='active'\?existingBatch:null/, 'active import batches must be reported without reactivating or writing a batch');
assert.doesNotMatch(source, /from\('import_batches'\)\s*\.(insert|update|delete)\(/, 'the app must not write import batch rows directly');
assert.match(source, /ledgerTransactions=ledgerTransactions\.map\(item=>\(\{\.\.\.item,kind:escapeHtml/, 'order detail ledger text must be escaped before HTML insertion');
assert.match(source, /const importFingerprint = async file =>/, 'import duplicate detection must hash file content');
assert.doesNotMatch(source, /importExcelFixed=importExcelPreview|importExcelFixed\(file\)/, 'the unsafe legacy import entry point must be removed');
assert.doesNotMatch(source, /await saveOrdersBatch\(\)/, 'the import path must not upsert all cached orders');
assert.doesNotMatch(source, /orders=\[\.\.\.prepared,\.\.\.orders\.filter/, 'the import path must not merge and overwrite existing orders');
assert.doesNotMatch(source, /from\('ledger_transactions'\)\s*\.insert\(/, 'the app must not bypass the atomic RPC with direct ledger inserts');
assert.match(source, /byId\('excelFile'\)\.addEventListener\('change',event=>\{const \[file\]=event\.target\.files;if\(file\)importExcelPreview\(file\);\}\)/, 'file selection must enter the preview path only');
assert.match(importExcelPreview, /importCore\.findImportHeader\(matrix\)/, 'the preview must use the tested header detector');
assert.match(importExcelPreview, /importCore\.extractImportOrders\(found\.matrix,found\)/, 'the preview must use the tested row extractor');
assert.match(importExcelPreview, /importCore\.planImportBatch\(\{candidates:imported,batch,existingOrders:orders\}\)/, 'preview must use the module-bound default UUID generator for a new isolated batch');
assert.doesNotMatch(importExcelPreview, /idGenerator:globalThis\.crypto\?\.randomUUID/, 'preview must not pass an unbound crypto.randomUUID');
assert.match(importExcelPreview, /importCore\.importRowBlockReason\(order\)/, 'preview must flag payment contradictions before enabling commit');
assert.match(importExcelPreview, /findExistingImportBatch\(file,fingerprint\)/, 'preview duplicate checks must use the read-only batch lookup');
assert.match(importExcelPreview, /sheet_name:found\.sheetName,file_name:file\.name,file_fingerprint:fingerprint,row_count:imported\.length/, 'preview must prepare the batch metadata for the transaction RPC');
assert.match(commitPendingImport, /supabaseClient\.rpc\('commit_import_batch'/, 'confirmed import must call the atomic import RPC');
assert.match(commitPendingImport, /p_batch:batchPayload,p_orders:payload,p_request_id:batchPayload\.id/, 'the commit must send one batch payload, one order payload and a stable request id');
assert.match(commitPendingImport, /if\(duplicate\|\|blockingRows\.length\|\|plan\.conflicts\.length\)/, 'payment problems, conflicts or duplicate active batches must block the client before the RPC');
assert.match(commitPendingImport, /data-revert-import=/, 'a successful commit must expose the batch revert action');
assert.match(commitPendingImport, /导入提交结果未知/, 'an uncertain import response must not advise starting a new batch');
assert.doesNotMatch(commitPendingImport, /from\('orders'\)|from\('import_batches'\)|saveLedgerTransaction/, 'the commit path must not write orders, batches or ledger rows directly');
assert.match(renderImportPreview, /const canCommit=!duplicate&&!blockingRows\.length&&!plan\.conflicts\.length/, 'the confirm control must depend on server-side input checks');
assert.match(renderImportPreview, /data-confirm-import \$\{canCommit\?'':'disabled'\}/, 'the preview must enable commit only when the plan is clean');
assert.match(renderImportPreview, /同一个数据库事务中写入当前批次的订单和流水/, 'the preview must explain the atomic import scope');
assert.match(revertImportBatch, /supabaseClient\.rpc\('preview_import_batch_revert'/, 'revert must first request the server-side impact/change assessment');
assert.match(revertImportBatch, /supabaseClient\.rpc\('revert_import_batch'/, 'revert must execute through the server-side transaction RPC');
assert.match(revertImportBatch, /assessment\.order_count/, 'revert confirmation must show the affected order count');
assert.match(revertImportBatch, /assessment\.ledger_count/, 'revert confirmation must show the affected ledger count');
assert.match(revertImportBatch, /assessment\.total_received/, 'revert confirmation must show the affected customer receipt amount');
assert.match(revertImportBatch, /importBlockReasonText\(assessment\)/, 'blocked revert must list orders needing manual review');
assert.match(coreSource, /function importRowBlockReason\(/, 'import blockers must be a shared behavior rule');
assert.match(coreSource, /function planImportBatch\(/, 'the batch planner must prepare only new records for the current batch');
assert.match(coreSource, /reason: 'primary_key_conflict'/, 'unexpected primary key collisions must stop a batch');
assert.match(coreSource, /existingIds\.has\(id\)/, 'collision checks must include existing orders from other batches');
assert.match(coreSource, /importBatchId: batchId/, 'prepared rows must carry their own batch id');
assert.match(coreSource, /sourceRow/, 'prepared rows must preserve their worksheet row number');
assert.match(realtimeMigration, /pg_publication_tables/, 'Realtime migration must be idempotent');
assert.match(realtimeMigration, /ledger_transactions/, 'Realtime migration must include ledger transactions');
assert.ok(
  html.indexOf('shared/import-core.js') >= 0
  && html.indexOf('shared/import-core.js') < html.indexOf('app.js?v='),
  'the shared import rules must load before app.js',
);

console.log('Import preview, atomic commit and revert contract tests passed');
