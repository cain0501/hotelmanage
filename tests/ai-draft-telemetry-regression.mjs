import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
const migrationSource = await readFile(resolve(root, 'supabase/migrations/20261216140000_order_draft_applied_field_changes.sql'), 'utf8');
const schemaSource = await readFile(resolve(root, 'supabase-schema.sql'), 'utf8');

assert.match(appSource, /function aiDraftFormSnapshot\(\)\{/, 'AI draft application must snapshot the form fields');
assert.match(appSource, /function aiDraftFormChanges\(\)\{/, 'the workbench must compare the AI-filled form with the saved form');
assert.match(appSource, /dataset\.aiDraftSnapshot=JSON\.stringify\(aiDraftFormSnapshot\(\)\)/, 'the snapshot must be captured after filling an order draft');
assert.match(appSource, /const aiDraftDiff=form\.dataset\.aiDraftId\?aiDraftFormChanges\(\):null;/, 'the save path must compute the human edit count');
assert.match(appSource, /markOrderDraftApplied\(savedAiDraftId,aiDraftDiff\)/, 'the applied draft must receive the edit telemetry');
assert.match(appSource, /applied_field_changes=Number\(appliedDiff\.count\)\|\|0/, 'the count must be persisted on the draft');
assert.match(appSource, /applied_changed_fields=Array\.isArray\(appliedDiff\.fields\)\?appliedDiff\.fields\.slice\(0,100\):\[\]/, 'only field ids, not raw material text, are stored');
assert.match(appSource, /delete byId\('orderForm'\)\.dataset\.aiDraftSnapshot;/, 'starting or editing another order must clear the old snapshot');
assert.match(appSource, /delete form\.dataset\.aiDraftSnapshot;/, 'a successful save must clear the snapshot');
assert.match(migrationSource, /applied_field_changes integer not null default 0/, 'the migration must add the edit count');
assert.match(migrationSource, /applied_changed_fields jsonb not null default '\[\]'::jsonb/, 'the migration must add the changed-field list');
assert.match(migrationSource, /source material text\s+is not stored/, 'the telemetry migration must document the privacy boundary');
assert.match(schemaSource, /applied_field_changes integer not null default 0/, 'the base schema must include the edit count');
assert.match(schemaSource, /applied_changed_fields jsonb not null default '\[\]'::jsonb/, 'the base schema must include the changed-field list');
assert.match(schemaSource, /20261216140000_order_draft_applied_field_changes\.sql/, 'the schema migration notes must include the telemetry migration');

{
  const start = appSource.indexOf('function aiDraftFormSnapshot(){');
  const end = appSource.indexOf('async function markOrderDraftApplied(', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const buildHelpers = new Function('byId', `${appSource.slice(start, end)}\nreturn { aiDraftFormSnapshot, aiDraftFormChanges };`);
  const elements = [
    { id: 'supplier', type: 'text', value: '厦门示例酒店' },
    { id: 'customer', type: 'text', value: '客户甲' },
    { id: 'rooms', type: 'number', value: '1' },
    { id: 'gmv', type: 'number', value: '0' },
    { id: 'check', type: 'checkbox', checked: true },
    { id: 'hidden', type: 'hidden', value: 'ignored' },
    { id: 'button', type: 'button', value: 'ignored' },
  ];
  const form = {
    dataset: { aiDraftSnapshot: JSON.stringify({ supplier: '厦门示例酒店', customer: '', rooms: '1', gmv: '0', check: false }) },
    querySelectorAll: () => elements,
  };
  const helpers = buildHelpers((id) => (id === 'orderForm' ? form : null));
  const snapshot = helpers.aiDraftFormSnapshot();
  assert.equal(snapshot.hidden, undefined, 'hidden inputs must not be counted as manual field edits');
  assert.equal(snapshot.button, undefined, 'buttons must not be counted as manual field edits');
  assert.equal(snapshot.check, true, 'checkbox state must be captured');
  const changes = helpers.aiDraftFormChanges();
  assert.deepEqual(changes, { count: 2, fields: ['check', 'customer'] });
  form.dataset.aiDraftSnapshot = 'not-json';
  assert.deepEqual(helpers.aiDraftFormChanges(), { count: 0, fields: [] });
}

console.log('AI draft telemetry regression tests passed');
