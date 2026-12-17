import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');
const orderQueryMigration = await readFile(resolve(root, 'supabase/migrations/20261216130000_ai_order_query_rpc.sql'), 'utf8');
const orderQueryModule = await readFile(resolve(root, 'supabase/functions/ai-accounting/order-query.ts'), 'utf8');

// These checks protect the routing and trust-boundary contracts that cannot be
// safely tested by asking a live model to produce a particular answer.
assert.match(source, /date_field === 'service_date' \? 'service_date' : 'order_date'/, 'date queries must select one explicit date field');
assert.match(orderQueryModule, /client\.rpc\('ai_order_query'/, 'order queries must use the server-side RPC');
assert.match(orderQueryMigration, /o\.status in \('cancelled', 'refunded'\)/, 'failed orders must be excluded by default in the RPC view');
assert.match(orderQueryMigration, /not o\.ai_is_failed/, 'RPC queries must exclude failed orders by default');
assert.match(source, /includeFailed/, 'queries must have an explicit include-failed override');
assert.match(source, /draft_data_change/, 'existing-order changes must use a preview tool');
assert.match(source, /target: \{ type: 'string', enum: \['channel'/, 'batch change tool must support channel');
assert.match(source, /normalizeChannelValue/, 'channel labels must normalize to enum values');
assert.match(source, /const batchAll = target === 'channel'/, 'channel batches must support replacing all matched current values');
assert.match(source, /text\.toLowerCase\(\) !== 'all'/, 'channel batches must not treat an all-type default as a scope');
assert.match(source, /from_value: batchAll \? '__ANY__'/, 'channel batch preview must use a wildcard source value');
const confirmationSource = await readFile(resolve(root, 'supabase/assistant-action-confirmation-migration.sql'), 'utf8');
assert.match(confirmationSource, /'channel'/, 'confirmation flow must allow channel');
assert.match(confirmationSource, /from_value = '__ANY__'/, 'confirmation flow must allow wildcard channel batches');
assert.match(source, /pending_action/, 'high-risk changes must persist a pending action');
assert.match(source, /confirm_action/, 'high-risk changes must require confirmation');
assert.match(source, /profile\.account_status !== 'approved'/, 'AI must reject unapproved accounts');
assert.match(source, /required_feature: 'ai\.use'/, 'AI must enforce the assigned feature permission');
assert.match(source, /user_id: userId/, 'server-side AI records must use the authenticated user id');
assert.match(source, /settlement_mode: 'agency_pay \| guest_pay_commission \| no_funds'/, 'accounting drafts must expose settlement mode');
assert.match(source, /settlement_mode: \{ type: 'string', enum: \['agency_pay', 'guest_pay_commission', 'no_funds'\] \}/, 'draft tool must accept commission settlement mode');
assert.match(source, /commission_status: \{ type: 'string', enum: \['pending', 'partial', 'received', 'none'\] \}/, 'draft tool must expose commission status');
assert.match(orderQueryMigration, /function public\.ai_business_summary/, 'AI summaries must run in Postgres');
assert.match(orderQueryMigration, /o\.commission_platform/, 'AI summaries must resolve commission platforms');
assert.match(orderQueryMigration, /when 'payment_platform' then coalesce\(/, 'AI platform grouping must resolve the platform by settlement mode');
assert.match(orderQueryMigration, /case when o\.ai_is_commission then o\.commission_platform else o\.payment_platform end/, 'AI platform grouping must include commission platforms');
assert.match(source, /received: 'number', customer_received: 'number'/, 'accounting drafts must expose customer receipt amounts');
assert.match(source, /customer_payment_status 和 payment_status 设为 paid/, 'accounting prompt must keep customer and supplier payment facts separate');
assert.match(source, /platform_order_no/, 'accounting drafts must expose platform order number separately from hotel confirmation');
assert.match(source, /guest_names: order\.guest_names \|\| ''/, 'AI order detail rows must return guest names');
assert.match(orderQueryMigration, /b\.platform_order_no/, 'order detail search must include platform order number');
assert.match(orderQueryMigration, /ai_search_text_detail/, 'order detail search must use the platform-order-aware search text');
assert.match(source, /materials are present and the user asks to match/, 'material matching chat must extract a draft before claiming a match');
assert.match(source, /check_out_date/, 'material drafts must expose checkout date');
assert.match(source, /guest_count.*meal_plan/, 'material drafts must expose guest count and meal plan');
assert.match(source, /order\.customer = ''/, 'material drafts must leave salesperson-owned customer blank');
assert.match(source, /order\.booker = ''/, 'material drafts must leave salesperson-owned booker blank');
assert.match(source, /order\.gmv = undefined/, 'material drafts must leave salesperson-owned GMV blank');
assert.match(source, /Hotel Confirmation Code/, 'material prompt must distinguish hotel confirmation code from platform order number');
assert.match(source, /function cleanMaterialText/, 'server must clean sensitive text from PDF material payloads');
assert.match(source, /materialEmailPattern/, 'server must remove email addresses from material text');
assert.match(source, /materialMobilePattern/, 'server must remove mobile numbers from material text');
assert.match(source, /history:.*materials/, 'chat prompt must include cleaned material context');
assert.match(source, /accountingFieldRoutingRule/, 'accounting drafts must route explicitly labelled fields');
assert.match(source, /normalizeAccountingDraftFromText/, 'accounting drafts must be corrected from labelled user text');
assert.match(source, /const mealSuffix = productText\.match/, 'room type and meal suffix should be parsed separately');
assert.match(source, /order\.product = mealSuffix\[1\]\.trim\(\)/, 'meal suffix should be removed from room type');
assert.match(source, /order\.cancel_policy = \/不可取消/, 'cancellation policy should normalize from Chinese labels');
assert.match(source, /order\.customer_payment_status = 'unknown'/, 'missing customer payment status must not default to paid');
assert.match(source, /function normalizeStructuredOrder/, 'all AI order paths must normalize structured field values');
assert.match(source, /normalized\.invoice_status = 'no_invoice'/, 'no invoice must normalize to the no_invoice enum');
assert.match(source, /invoice_status: \{ type: 'string', enum: \['unissued', 'issued', 'no_invoice'\] \}/, 'draft tool must expose invoice status');
assert.match(source, /toolName === 'draft_accounting' \? normalizeAccountingDraftFromText\(args, text, today\)/, 'chat drafts must apply labelled text normalization with the current date');

const dateInRange = (value, start, end) => {
  const date = String(value || '');
  if (!start && !end) return true;
  return Boolean(date) && (!start || date >= start) && (!end || date <= end);
};
const isFailed = order => ['cancelled', 'refunded'].includes(String(order.status || ''));
const matches = (order, args, includeFailed = false) => {
  const field = args.date_field === 'service_date' ? 'service_date' : 'order_date';
  if (!includeFailed && isFailed(order)) return false;
  if (!dateInRange(order[field], args.start || '', args.end || '')) return false;
  if (args.type !== 'all' && order.type !== args.type) return false;
  return true;
};

const fixture = {
  type: 'hotel',
  order_date: '2026-10-01',
  service_date: '2026-11-03',
  status: 'confirmed',
};
assert.equal(matches(fixture, { date_field: 'service_date', start: '2026-11-01', end: '2026-11-30', type: 'hotel' }), true, '入住日期筛选 should match service_date');
assert.equal(matches(fixture, { date_field: 'order_date', start: '2026-11-01', end: '2026-11-30', type: 'hotel' }), false, '下单日期筛选 should not use service_date');
assert.equal(matches({ ...fixture, status: 'refunded' }, { date_field: 'service_date', start: '', end: '', type: 'all' }), false, 'refunded orders excluded by default');
assert.equal(matches({ ...fixture, status: 'refunded' }, { date_field: 'service_date', start: '', end: '', type: 'all' }, true), true, 'include_failed explicitly includes refunded orders');

console.log('AI regression contract tests passed');
