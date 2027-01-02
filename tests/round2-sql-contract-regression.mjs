import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [permissionSql, orderSql, importSql, appSource, auditSql, permissionAuditSql, migrationReview, permissionReview, packageJson, browserTest, concurrencyPlan, releasePlan, html] = await Promise.all([
  readFile(resolve(root, 'supabase/pending/20261230100000_round2_permission_and_order_guards.sql'), 'utf8'),
  readFile(resolve(root, 'supabase/pending/20261230110000_round2_order_atomic_save.sql'), 'utf8'),
  readFile(resolve(root, 'supabase/pending/20261230120000_round2_import_transaction.sql'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'scripts/supabase-round2-schema-audit-readonly.sql'), 'utf8'),
  readFile(resolve(root, 'scripts/supabase-round2-permissions-readonly.sql'), 'utf8'),
  readFile(resolve(root, 'docs/round2-migration-review.md'), 'utf8'),
  readFile(resolve(root, 'docs/round2-permissions-review.md'), 'utf8'),
  readFile(resolve(root, 'package.json'), 'utf8'),
  readFile(resolve(root, 'scripts/check-round2-browser.mjs'), 'utf8'),
  readFile(resolve(root, 'docs/round2-import-revert-concurrency.md'), 'utf8'),
  readFile(resolve(root, 'docs/round2-release-plan.md'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);
const migrationNames = (await readdir(resolve(root, 'supabase/migrations'))).filter(name => name.endsWith('.sql')).sort();
const pendingNames = (await readdir(resolve(root, 'supabase/pending'))).filter(name => name.endsWith('.sql')).sort();

assert.equal(migrationNames.length, 23, 'the circular local migration set must include travel-context protection, currency rates, VIP tier and the Round 10 Sabre/diagnostics migrations');
assert.equal(migrationNames.includes('20270102130000_sabre_identity_persistence.sql'), true, 'the Round 10 verified Sabre identity migration must stay in the applied migration set');
assert.equal(migrationNames.includes('20270102140000_travel_query_diagnostics.sql'), true, 'the Round 10 diagnostics/replay migration must stay in the applied migration set');
assert.equal(migrationNames.includes('20270101133000_currency_exchange_rates.sql'), true, 'the system exchange-rate migration must stay in the applied migration set');
assert.equal(migrationNames.includes('20270102110000_customer_vip_tier.sql'), true, 'the VIP customer tier migration must stay in the applied migration set');
assert.deepEqual(pendingNames, [
  '20261230100000_round2_permission_and_order_guards.sql',
  '20261230110000_round2_order_atomic_save.sql',
  '20261230120000_round2_import_transaction.sql',
  '20261230130000_hotel_profiles.sql',
]);
assert.equal(pendingNames.some(name => migrationNames.includes(name)), false, 'round-2 proposals must stay outside applied migration history');

assert.match(permissionSql, /ROUND 2 PENDING SQL/, 'permission SQL must be clearly marked pending');
assert.match(permissionSql, /'ledger\.record'.*false, 71/s, 'ledger.record must be default disabled');
assert.match(permissionSql, /'ledger\.adjust'.*false, 72/s, 'ledger.adjust must be default disabled');
assert.doesNotMatch(permissionSql, /insert into public\.user_feature_permissions|update public\.user_feature_permissions/i, 'pending SQL must not grant features to existing accounts');
assert.match(permissionSql, /add column if not exists version bigint not null default 0/, 'orders must get an optimistic version');
assert.match(permissionSql, /create table if not exists public\.order_save_requests/, 'request idempotency log table is required');
assert.match(permissionSql, /guard_order_financial_writes/, 'direct financial order writes need a database guard');
assert.match(permissionSql, /drop policy if exists ledger_transactions_insert_own/, 'direct ledger inserts must be revoked');
assert.match(permissionSql, /drop policy if exists ledger_transactions_update_own/, 'direct ledger updates must be revoked');
assert.match(permissionSql, /drop policy if exists ledger_transactions_delete_own/, 'direct ledger deletes must be revoked');
assert.match(permissionSql, /drop policy if exists orders_delete_own/, 'direct order deletion must stay closed');
assert.match(permissionSql, /has_feature\('orders\.edit'\)/, 'order writes must require orders.edit');
assert.match(permissionSql, /if not public\.has_feature\('ai\.use'\) or not public\.has_feature\('orders\.edit'\)/, 'AI confirmation must re-check AI and order edit permissions');
assert.match(permissionSql, /other_income\.manage/, 'other income direct writes must require other_income.manage');
assert.doesNotMatch(permissionSql, /grant execute on function public\.save_order_with_ledger/, 'permission SQL is not the owning migration for the order RPC grant');
assert.match(permissionSql, /旧付款状态与客户收款状态必须一致/, 'new and legacy payment status fields must agree for new writes');
assert.match(permissionSql, /待核对的供应商付款状态不能填写已付金额/, 'unknown supplier status must not hide a non-zero paid amount');
assert.match(permissionSql, /待返佣状态不能填写已收佣金/, 'pending commission must not carry a received amount');
assert.match(permissionSql, /部分返佣状态要求预计返佣大于 0 且已收佣金大于 0、小于预计返佣/, 'partial commission must match expected and received amounts');
assert.match(permissionSql, /已返佣状态要求预计返佣大于 0 且已收佣金等于预计返佣/, 'received commission must equal the expected amount');
assert.match(permissionSql, /返佣到账金额不能超过预计返佣，需先核对/, 'over-received commission must be rejected for explicit reconciliation');
assert.match(permissionSql, /无佣金状态不能填写预计返佣或已收佣金/, 'none commission must not carry expected or received amounts');

assert.match(orderSql, /ROUND 2 PENDING SQL/, 'order SQL must be clearly marked pending');
assert.match(orderSql, /create or replace function public\.save_order_with_ledger/, 'atomic order RPC must exist');
assert.match(orderSql, /p_order jsonb,\s*p_expected_version bigint default null,\s*p_request_id text default null,\s*p_draft_id uuid default null,\s*p_draft_field_changes integer default 0,\s*p_draft_changed_fields jsonb default '\[\]'::jsonb,\s*p_financial_dates jsonb default '\{\}'::jsonb/s, 'the SQL parameter list must match the client RPC payload');
assert.match(orderSql, /auth\.uid\(\)/, 'the RPC must scope to the authenticated user');
assert.match(orderSql, /perform pg_advisory_xact_lock/, 'the RPC must serialize the same request id');
assert.match(orderSql, /order_save_requests/, 'the RPC must persist request results for lost-response retries');
assert.match(orderSql, /同一请求编号携带了不同内容/, 'the RPC must reject conflicting content for the same request id');
assert.match(orderSql, /v_old\.version <> p_expected_version/, 'the RPC must compare the optimistic version');
assert.match(orderSql, /不能减少已登记的收付款事实/, 'the server RPC must reject cash fact reductions');
assert.match(orderSql, /Missing ledger\.record permission for payment changes/, 'financial changes must require ledger.record');
assert.match(orderSql, /ledger_transactions_transaction_key_unique_idx/, 'the RPC must reuse the unique transaction key');
assert.match(orderSql, /p_financial_dates jsonb default '\{\}'::jsonb/, 'the RPC must accept explicit per-kind cash dates');
assert.match(orderSql, /缺少资金发生日期：/, 'the RPC must reject a financial movement without an explicit cash date');
assert.match(orderSql, /v_occurred := v_date_text::date/, 'the ledger date must come from the explicit cash date');
assert.match(orderSql, /p_financial_dates::text/, 'the request hash must include the cash dates for retry consistency');
assert.doesNotMatch(orderSql, /coalesce\(v_saved\.order_date,\s*v_saved\.service_date/, 'the RPC must not default ledger dates to historical order/service dates');
assert.match(orderSql, /applied_field_changes = coalesce\(p_draft_field_changes, 0\)/, 'the RPC must persist draft telemetry atomically');
assert.match(orderSql, /insert into public\.order_save_requests/, 'the RPC must store the completed request result');
assert.match(orderSql, /security definer/, 'the atomic RPC must run as a controlled definer function');
assert.match(orderSql, /grant execute on function public\.save_order_with_ledger/, 'only authenticated callers should receive the RPC grant');
assert.match(orderSql, /from public, anon/, 'the RPC must be revoked from public/anon');

assert.match(importSql, /ROUND 2 PENDING SQL/, 'import SQL must be clearly marked pending');
assert.match(importSql, /drop index if exists public\.import_batches_user_fingerprint_idx/, 'the old global fingerprint index must be replaced');
assert.match(importSql, /create unique index if not exists import_batches_user_active_fingerprint_idx[\s\S]*status = 'active'/, 'only active batches may be unique per file');
assert.match(importSql, /create table if not exists public\.import_batch_items/, 'import snapshots for safe revert must be stored');
assert.match(importSql, /create or replace function public\.commit_import_batch/, 'atomic import commit RPC must exist');
assert.match(importSql, /create or replace function public\.commit_import_batch\(\s*p_batch jsonb,\s*p_orders jsonb,\s*p_request_id text default null/s, 'the import commit parameter list must match the client RPC payload');
assert.match(importSql, /create or replace function public\.preview_import_batch_revert/, 'revert impact preview RPC must exist');
assert.match(importSql, /create or replace function public\.revert_import_batch/, 'atomic revert RPC must exist');
assert.match(importSql, /create or replace function public\.preview_import_batch_revert\(p_batch_id uuid\)/, 'the revert preview parameter name must match the client RPC');
assert.match(importSql, /create or replace function public\.revert_import_batch\(p_batch_id uuid\)/, 'the revert parameter name must match the client RPC');
assert.match(importSql, /perform pg_advisory_xact_lock/, 'import commit/revert must serialize per account/file or batch');
assert.match(importSql, /order_changed_after_import/, 'revert must detect later order changes');
assert.match(importSql, /ledger_changed_after_import/, 'revert must detect later cash movements');
assert.match(importSql, /locked_orders/, 'revert must lock the associated orders in a fixed order before assessment');
assert.match(importSql, /locked_ledger/, 'revert must also lock existing ledger rows before assessment');
assert.match(importSql, /order by id\s+for update/, 'revert order locking must use a stable order');
assert.ok(
  importSql.indexOf('locked_orders') < importSql.indexOf('v_assessment := public.import_batch_revert_assessment'),
  'the revert assessment must run after the orders are locked',
);
assert.doesNotMatch(importSql, /coalesce\(v_saved\.order_date,\s*v_saved\.service_date/, 'import ledger rows must not default to the historical order date');
assert.match(importSql, /orders_deleted/, 'revert must report deleted order count');
assert.match(importSql, /source = 'import'/, 'revert must target imported ledger rows only');
assert.match(importSql, /Missing ledger\.adjust permission/, 'deleting imported ledger rows must require ledger.adjust');
assert.match(importSql, /Missing orders\.import or orders\.delete permission/, 'revert must require import and delete permissions');
assert.doesNotMatch(importSql, /delete from public\.import_batch_items/, 'revert must retain import snapshots for audit');
assert.match(importSql, /grant execute on function public\.commit_import_batch/, 'import commit must grant authenticated execution');
assert.match(importSql, /grant execute on function public\.revert_import_batch/, 'import revert must grant authenticated execution');

assert.match(appSource, /supabaseClient\.rpc\('save_order_with_ledger'/, 'app must use the atomic order RPC');
assert.match(appSource, /p_order: payload,\s*p_expected_version: expectedVersion,\s*p_request_id: requestId,\s*p_draft_id: draftId \|\| null,\s*p_draft_field_changes: Number\(draftDiff\?\.count \|\| 0\),\s*p_draft_changed_fields: Array\.isArray\(draftDiff\?\.fields\) \? draftDiff\.fields\.slice\(0,100\) : \[\],\s*p_financial_dates: financialDates \|\| \{\}/s, 'every client order RPC argument must match the SQL signature');
assert.match(appSource, /supabaseClient\.rpc\('commit_import_batch'/, 'app must use the atomic import RPC');
assert.match(appSource, /p_batch:batchPayload,p_orders:payload,p_request_id:batchPayload\.id/, 'the import RPC argument names must match the SQL signature');
assert.match(appSource, /supabaseClient\.rpc\('preview_import_batch_revert'/, 'app must preview revert through the server');
assert.match(appSource, /supabaseClient\.rpc\('preview_import_batch_revert',\{p_batch_id:batchId\}\)/, 'the revert preview argument name must match the SQL signature');
assert.match(appSource, /supabaseClient\.rpc\('revert_import_batch'/, 'app must revert through the server');
assert.match(appSource, /supabaseClient\.rpc\('revert_import_batch',\{p_batch_id:batchId\}\)/, 'the revert argument name must match the SQL signature');
assert.match(appSource, /p_financial_dates: financialDates \|\| \{\}/, 'the order RPC helper must send explicit cash dates');
assert.doesNotMatch(appSource, /idGenerator:globalThis\.crypto\?\.randomUUID/, 'the import planner must use its module-bound default UUID generator');
assert.match(appSource, /dataset\.editVersion=String\(Number\(o\.version\|\|0\)\)/, 'the edit form must capture the version when opened');
assert.match(appSource, /expectedVersion:editId\?editVersion:null/, 'submission must use the captured edit version, not the latest realtime version');
assert.match(appSource, /pendingImport\.errorMessage=/, 'a failed import must keep the pending preview and record an error message');
assert.match(appSource, /renderImportPreview\(\);\s+return;/, 'a failed import must re-render the preview with its retry button');
assert.doesNotMatch(appSource, /status\.textContent=definite\?`导入失败/, 'a failed import must not replace the preview DOM with plain status text');
assert.match(appSource, /const previousIncomes=otherIncomes\.map\(record=>\(\{\.\.\.record\}\)\);/, 'other income must snapshot local state before saving');
assert.match(appSource, /catch\(error\)\{if\(!isSessionCurrent\(otherIncomeUserId,otherIncomeEpoch\)\)return;otherIncomes=previousIncomes;saveLocalOtherIncomes\(\);renderAll\(\);/, 'a failed other-income save must restore memory and local storage only for the same account session');
assert.match(appSource, /function clearSessionScopedState\(\)\{\s+pendingImport=null;\s+pendingPaymentOperations\.clear\(\);/, 'account switches must clear the pending import preview and payment retry operations');
assert.match(appSource, /const importButton=byId\('importExcel'\);\s+if\(importButton\)\{importButton\.textContent='导入 Excel';importButton\.disabled=false;\}/, 'account switches must reset the import button busy state');
assert.match(appSource, /pendingImport=\{file,found,imported,batch,plan,blockingRows,ownerUserId:uploadUserId\}/, 'the import preview must record its owning account');
assert.match(appSource, /if\(pendingImport\.ownerUserId!==currentUser\.id\)\{pendingImport=null;/, 'commit must reject a preview owned by a different account');
assert.match(appSource, /finally\{if\(isSessionCurrent\(uploadUserId,uploadEpoch\)\)\{button\.textContent='导入 Excel'/, 'an old account import must not reset the new account DOM in its finally block');
assert.match(appSource, /adminUsers=\[\];selectedAdminUserId=null;/, 'account switches must clear in-memory admin user data');
assert.match(appSource, /const isSessionCurrent = \(userId, epoch\) => sessionEpoch === epoch && sessionUserId\(\) === userId;/, 'async work must be tied to both the session epoch and account id');
assert.match(appSource, /function handleSession[\s\S]{0,1500}sessionEpoch\+=1;\s+clearSessionScopedState\(\);/, 'every account switch must advance the session epoch and clear temporary state');
assert.match(appSource, /hotelDomain\.orderFinancialFieldsChanged\(previous,order\)/, 'the form must validate new orders and only financial edits');
assert.match(appSource, /hotelDomain\.orderFinancialConsistencyError\(order\)/, 'the frontend must mirror the commission and payment consistency rules');
assert.match(appSource, /preserveLegacyStatus/, 'historical legacy payment discrepancies must be preserved on non-financial edits');
assert.match(appSource, /订单财务数据未保存：/, 'frontend financial validation must stop the save with an explicit message');
assert.match(appSource, /cloudPaging\.fetchTablePages\(\{\.\.\.pagingOptions,table:'orders',select:'\*',orderBy:'order_date',ascending:false,verifyColumns:\['order_date','updated_at'\]\}\)/, 'orders must use cursor paging with sort-field verification');
assert.match(appSource, /verifyColumns:\['income_date','updated_at'\]/, 'other income must use cursor paging with sort-field verification');
assert.match(appSource, /verifyColumns:\['occurred_at','amount','order_id','kind','note','source'\]/, 'ledger must verify the fields used for its sort and cash totals');
assert.doesNotMatch(appSource, /saveLedgerTransaction/, 'app must not keep a direct ledger write fallback');
assert.doesNotMatch(appSource, /const saveOrder = async/, 'app must not keep a direct order upsert fallback');
assert.doesNotMatch(appSource, /from\('import_batches'\)\s*\.(insert|update|delete)\(/, 'app must not write import batches directly');

assert.match(auditSql, /begin read only;/i, 'schema audit must be read-only');
assert.match(auditSql, /rollback;/i, 'schema audit must roll back explicitly');
assert.match(permissionAuditSql, /begin read only;/i, 'permission audit must be read-only');
assert.match(permissionAuditSql, /rollback;/i, 'permission audit must roll back explicitly');
assert.doesNotMatch(auditSql, /^\s*(insert|update|delete|grant|revoke|create|alter|drop)\b/im, 'schema audit must not contain write DDL/DML statements');
assert.doesNotMatch(permissionAuditSql, /^\s*(insert|update|delete|grant|revoke|create|alter|drop)\b/im, 'permission audit must not contain write DDL/DML statements');

assert.match(migrationReview, /13 个/, 'migration review must record the 13 registered versions');
assert.match(migrationReview, /部分相同/, 'unverified definitions must stay marked partially matching');
assert.match(migrationReview, /未验证/, 'unverified deployment/authorization details must be explicit');
assert.match(migrationReview, /禁止整体重放所有本地迁移/, 'the review must forbid replaying all local migrations');
assert.match(permissionReview, /没有修改任何员工账号或功能授权/, 'permission review must preserve the no-account-change boundary');
assert.match(permissionReview, /待审方案/, 'permission changes must remain a review proposal');
assert.match(permissionReview, /ledger\.record/, 'the review must name the new record feature');
assert.match(permissionReview, /ledger\.adjust/, 'the review must name the new adjustment feature');
assert.match(packageJson, /"test:round2": "node scripts\/check-round2-sql\.mjs"/, 'round-2 isolated test script must be discoverable');
assert.match(packageJson, /"test:browser": "node scripts\/check-round2-browser\.mjs"/, 'browser end-to-end script must be discoverable');
assert.match(browserTest, /playwright-core/, 'the browser test must launch a real local browser');
assert.match(browserTest, /setInputFiles\('#excelFile'/, 'the browser test must select an actual Excel file');
assert.match(browserTest, /data-confirm-import/, 'the browser test must exercise preview/retry controls');
assert.match(browserTest, /applyRealtimeOrderChange/, 'the browser test must inject a realtime update while editing');
assert.match(browserTest, /p_financial_dates\.customer_receipt/, 'the browser test must assert the explicit receipt date');
assert.match(browserTest, /USER_A[\s\S]*USER_B/, 'the browser test must model two separate accounts');
assert.match(browserTest, /page\.clock\.install/, 'the browser test must control the Beijing clock');
assert.match(browserTest, /holdImportBatchLookup/, 'the browser test must delay an old account lookup across a switch');
assert.match(browserTest, /p_financial_dates\.commission_receipt/, 'the browser test must assert the explicit commission date');
assert.match(concurrencyPlan, /for update/, 'the revert concurrency plan must use row locks');
assert.match(concurrencyPlan, /55P03/, 'the concurrency plan must expect lock timeout evidence');
assert.match(concurrencyPlan, /import_batch_items/, 'the history retention policy must keep import snapshots');
assert.match(concurrencyPlan, /真实多会话结果本轮尚未取得/, 'unverified multi-session results must be explicit');
assert.match(releasePlan, /生产升级顺序/, 'the release plan must document the production upgrade order');
assert.match(releasePlan, /旧客户端兼容策略/, 'the release plan must document old-client behavior');
assert.match(releasePlan, /权限开通清单/, 'the release plan must include the per-account permission checklist');
assert.match(releasePlan, /失败回退方案/, 'the release plan must include failure rollback');
assert.match(releasePlan, /不得恢复 `ledger_transactions` 的 DELETE 删除策略/, 'rollback must never restore automatic ledger deletion');
assert.match(html, /app\.js\?v=20270102-1645/, 'the client cache version must be bumped for publish');

console.log('Round 2 SQL and permission contract tests passed');
