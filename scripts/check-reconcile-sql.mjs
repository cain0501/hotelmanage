import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = resolve(root, 'tests/sql/00-reconcile-sample.sql');
const reportPath = resolve(root, 'scripts/supabase-reconcile-readonly.sql');
const [fixture, report] = await Promise.all([readFile(fixturePath, 'utf8'), readFile(reportPath, 'utf8')]);

const db = new PGlite();
await db.exec(fixture);
const rawResults = await db.exec(report);
const results = rawResults.filter((result) => Array.isArray(result.fields) && result.fields.length > 0);
const fieldsOf = (result) => (result.fields || []).map((field) => field.name);
const byField = (name) => results.find((result) => fieldsOf(result).includes(name));
const numeric = (value) => Number(value);
const cents = (value) => BigInt(value ?? 0);

const summary = byField('difference_order_count');
const exceptions = byField('classification');
const refund = byField('original_receipt_cents');
const anomalies = byField('anomaly_type');
const duplicateIds = byField('identifier_kind');
const suspected = byField('supplier_key');
const batches = byField('declared_rows');
const legacy = byField('import_batch_id');
assert.ok(summary && exceptions && refund && anomalies && duplicateIds && suspected && batches && legacy, 'all report sections must return result sets');

const u1 = '11111111-1111-1111-1111-111111111111';
const u2 = '22222222-2222-2222-2222-222222222222';
const summaryRow = (userId, orderGroup, category) => summary.rows.find((row) =>
  row.user_id === userId && row.order_group === orderGroup && row.category === category
);

const cancelledTotal = summaryRow(u1, 'cancelled', 'ALL');
assert.equal(numeric(cancelledTotal.order_count), 3);
assert.equal(numeric(cancelledTotal.difference_order_count), 1);
assert.equal(cents(cancelledTotal.absolute_difference_cents), 130000n);
assert.equal(numeric(cancelledTotal.missing_flow_count), 1);
assert.equal(numeric(cancelledTotal.no_flow_count), 3);
assert.equal(numeric(cancelledTotal.matched_count), 2);

const normalTotal = summaryRow(u1, 'normal', 'ALL');
assert.equal(numeric(normalTotal.net_zero_match_count), 1, 'the two offset receipt rows must produce one net-zero order category, not a no-flow row');

const cancel1300 = exceptions.rows.find((row) => row.order_id === 'U1-CANCEL-1300' && row.category === 'supplier_payment');
assert.equal(cancel1300.classification, 'missing_flow');
assert.equal(numeric(cancel1300.order_cents), 130000);
assert.equal(numeric(cancel1300.ledger_cents), 0);
assert.equal(numeric(cancel1300.difference_cents), -130000);
assert.equal(cancel1300.review_reason, '订单金额有值但无资金流水');

const offset = exceptions.rows.find((row) => row.order_id === 'U1-OFFSET' && row.category === 'customer_receipt');
assert.equal(offset.classification, 'net_zero_match');
assert.equal(numeric(offset.order_cents), 0);
assert.equal(numeric(offset.ledger_cents), 0);
assert.equal(numeric(offset.flow_count), 2);

const refundRow = refund.rows.find((row) => row.order_id === 'U1-REFUND');
assert.equal(numeric(refundRow.original_receipt_cents), 1000000);
assert.equal(numeric(refundRow.refund_cents), -800000);
assert.equal(numeric(refundRow.net_customer_cents), 200000);
assert.equal(numeric(refundRow.pending_refund_cents), 200000);

const heldRow = refund.rows.find((row) => row.order_id === 'U1-CANCEL-RECEIPT');
assert.equal(numeric(heldRow.original_receipt_cents), 50000);
assert.equal(numeric(heldRow.refund_cents), 0);
assert.equal(numeric(heldRow.net_customer_cents), 50000);
assert.equal(numeric(heldRow.pending_refund_cents), 50000);

assert.deepEqual(
  anomalies.rows.map((row) => row.anomaly_type).sort(),
  ['orphan_order', 'unlinked_order'],
  'both unlinked and orphan ledger rows must be listed',
);
assert.deepEqual(
  duplicateIds.rows.map((row) => [row.user_id, row.identifier_value, row.record_count]),
  [[u2, 'S-DUP-U2', 2]],
  'duplicate identifier reporting must be scoped per account and must not flag the shared number used by two accounts',
);
assert.equal(duplicateIds.rows.some((row) => row.identifier_value === 'S-SHARED-001'), false);

assert.equal(suspected.rows.length, 1);
assert.equal(suspected.rows[0].order_ids, 'U1-SPLIT-1, U1-SPLIT-2');
assert.equal(numeric(suspected.rows[0].record_count), 2);
assert.match(suspected.rows[0].review_reason, /禁止自动合并/);

const batchA = batches.rows.find((row) => row.batch_id === 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
const batchB = batches.rows.find((row) => row.batch_id === 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
assert.equal(numeric(batchA.declared_rows), 2);
assert.equal(numeric(batchA.actual_rows), 2);
assert.equal(numeric(batchA.row_difference), 0);
assert.equal(numeric(batchB.declared_rows), 3);
assert.equal(numeric(batchB.actual_rows), 1);
assert.equal(numeric(batchB.row_difference), 2);

assert.deepEqual(legacy.rows.map((row) => row.order_id), ['IM-0002']);
assert.equal(legacy.rows[0].import_batch_id, null, 'legacy IM ids must not be assigned an inferred batch');

await db.close();
console.log('Reconciliation SQL isolated PGlite test passed');
