import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [report, fixture, checklist] = await Promise.all([
  readFile(resolve(root, 'scripts/supabase-reconcile-readonly.sql'), 'utf8'),
  readFile(resolve(root, 'tests/sql/00-reconcile-sample.sql'), 'utf8'),
  readFile(resolve(root, 'docs/reconciliation-manual-review.md'), 'utf8'),
]);
const statements = report
  .split(/\r?\n/)
  .map((line) => line.replace(/--.*$/, ''))
  .join('\n');

assert.match(statements, /^\s*begin\s+read\s+only\s*;/i, 'the reconciliation report must start a read-only transaction');
assert.match(statements, /set\s+local\s+statement_timeout\s*=\s*'30s'/i, 'the report must set a statement timeout');
assert.match(statements, /^\s*rollback\s*;\s*$/im, 'the report must explicitly end with rollback');
assert.doesNotMatch(statements, /\b(insert|update|delete|truncate|create|alter|drop|grant|revoke|copy)\b/i, 'the report must not contain data or schema writes');
assert.doesNotMatch(report, /\b(guest_names|booker|email|phone|passport|id_number)\b/i, 'the report must not select traveler identity fields');
assert.doesNotMatch(report, /select\s+o\.customer\b/i, 'the report must not output raw customer names');
for (const category of ['customer_receipt', 'supplier_payment', 'commission_receipt', 'direct_cost', 'refund', 'no_flow', 'missing_flow', 'net_zero_match', 'net_zero_difference']) {
  assert.match(report, new RegExp(category), `the reconciliation report must cover ${category}`);
}
assert.match(report, /grouping sets/i, 'the summary must include both per-category and overall rows');
assert.match(report, /import_batch_id\s*=\s*b\.id/, 'batch rows must be compared with imported orders');
assert.match(report, /o\.id\s*~\s*'\^IM-\[0-9\]\+\$'/, 'legacy IM ids must be listed without inferring a batch');

for (const sample of ['U1-CANCEL-1300', 'U1-OFFSET', 'U1-REFUND', 'U1-SPLIT-1', 'U1-SPLIT-2', 'S-SHARED-001', 'S-DUP-U2', 'IM-0002', 'MISSING-ORDER']) {
  assert.match(fixture, new RegExp(sample), `the synthetic fixture must cover ${sample}`);
}
assert.doesNotMatch(fixture, /\b(zzljb|@qq\.com|@hotmail\.com)\b/i, 'test fixtures must not contain production account data');

assert.match(checklist, /1,300/, 'the manual checklist must record the 1,300 yuan discrepancy');
assert.match(checklist, /待核实/, 'manual items must stay unverified until the owner confirms them');
assert.match(checklist, /不自动合并|禁止自动合并/, 'suspected duplicates must require manual review');

console.log('Reconciliation SQL contract tests passed');
