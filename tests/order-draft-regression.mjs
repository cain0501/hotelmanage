import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_EDITABLE_ORDER_FIELDS,
  discardActiveOrderDraft,
  extractOrderDraftChanges,
  loadActiveOrderDraft,
  mergeOrderDraftChanges,
  saveActiveOrderDraft,
} from '../supabase/functions/ai-accounting/order-draft.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
const functionSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');
const migrationSource = await readFile(resolve(root, 'supabase/migrations/20261216120000_order_intake_drafts.sql'), 'utf8');
const NOW = new Date('2026-12-16T00:00:00.000Z');

function makeFakeClient(rows = [], { missingTable = false } = {}) {
  const state = {
    rows: rows.map((row) => ({ ...row })),
    sequence: rows.length + 1,
    missingTable,
    inserts: 0,
    updates: 0,
  };

  class Query {
    constructor() {
      this.operation = 'select';
      this.filters = [];
      this.payload = null;
      this.orderField = null;
      this.orderAscending = true;
      this.limitCount = null;
    }

    select() { return this; }
    insert(payload) { this.operation = 'insert'; this.payload = payload; return this; }
    update(payload) { this.operation = 'update'; this.payload = payload; return this; }
    eq(field, value) { this.filters.push(['eq', field, value]); return this; }
    gt(field, value) { this.filters.push(['gt', field, value]); return this; }
    order(field, options = {}) { this.orderField = field; this.orderAscending = options.ascending !== false; return this; }
    limit(count) { this.limitCount = count; return this; }

    matches(row) {
      return this.filters.every(([kind, field, value]) => {
        if (kind === 'eq') return String(row[field] ?? '') === String(value);
        if (kind === 'gt') return String(row[field] ?? '') > String(value);
        return true;
      });
    }

    execute() {
      if (state.missingTable) return { data: null, error: { code: '42P01', status: 404, message: 'relation does not exist' } };
      if (this.operation === 'insert') {
        state.inserts += 1;
        const created = {
          id: `draft-${state.sequence++}`,
          created_at: '2026-12-16T00:00:00.000Z',
          updated_at: '2026-12-16T00:00:00.000Z',
          ...this.payload,
        };
        state.rows.push(created);
        return { data: created, error: null };
      }
      if (this.operation === 'update') {
        state.updates += 1;
        const matched = state.rows.filter((row) => this.matches(row));
        for (const row of matched) Object.assign(row, this.payload);
        return { data: matched[0] || null, error: null };
      }
      let matched = state.rows.filter((row) => this.matches(row));
      if (this.orderField) {
        matched = [...matched].sort((a, b) => {
          const left = String(a[this.orderField] ?? '');
          const right = String(b[this.orderField] ?? '');
          return this.orderAscending ? left.localeCompare(right) : right.localeCompare(left);
        });
      }
      if (this.limitCount !== null) matched = matched.slice(0, this.limitCount);
      return { data: matched, error: null };
    }

    maybeSingle() {
      return Promise.resolve().then(() => {
        const result = this.execute();
        if (result.error) return { data: null, error: result.error };
        if (this.operation === 'select') return { data: result.data?.[0] || null, error: null };
        return { data: result.data || null, error: null };
      });
    }

    single() {
      return Promise.resolve().then(() => {
        const result = this.execute();
        if (result.error) return { data: null, error: result.error };
        if (this.operation === 'select') {
          const row = result.data?.[0] || null;
          return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } };
        }
        return result.data ? { data: result.data, error: null } : { data: null, error: { code: 'PGRST116' } };
      });
    }

    then(resolveFn, rejectFn) {
      return Promise.resolve().then(() => {
        const result = this.execute();
        if (result.error) return { data: null, error: result.error };
        if (this.operation === 'select') return { data: result.data, error: null };
        return { data: result.data, error: null };
      }).then(resolveFn, rejectFn);
    }
  }

  return {
    state,
    client: { from: () => new Query() },
  };
}

{
  const changes = extractOrderDraftChanges({ service_date: '2027-01-10', guest_names: '张三', customer: '李四', gmv: 1000 });
  assert.deepEqual(changes.allowed, { service_date: '2027-01-10', guest_names: '张三' });
  assert.deepEqual(changes.rejected, ['customer', 'gmv']);
  assert.equal(AI_EDITABLE_ORDER_FIELDS.has('customer'), false, 'sales fields must not be AI editable');
  assert.equal(AI_EDITABLE_ORDER_FIELDS.has('gmv'), false, 'financial fields must not be AI editable');

  const nested = extractOrderDraftChanges({ order: { rooms: 2, supplier: '某酒店' } });
  assert.deepEqual(nested.allowed, { rooms: 2, supplier: '某酒店' });

  const merged = mergeOrderDraftChanges(
    { intent: 'order', order: { customer: '王先生', service_date: '2027-01-10', guest_names: '张三' } },
    { service_date: '2027-01-11', rooms: 2 },
  );
  assert.equal(merged.order.customer, '王先生', 'non-editable sales fields must be preserved');
  assert.equal(merged.order.service_date, '2027-01-11');
  assert.equal(merged.order.guest_names, '张三');
  assert.equal(merged.order.rooms, 2);
}

{
  const { client, state } = makeFakeClient([
    {
      id: 'draft-existing',
      user_id: 'user-1',
      conversation_id: 'conv-1',
      status: 'pending',
      intent: 'order',
      normalized_payload: { intent: 'order', order: { supplier: '旧酒店' } },
      expires_at: '2099-01-01T00:00:00.000Z',
      updated_at: '2026-12-15T00:00:00.000Z',
    },
  ]);

  const loaded = await loadActiveOrderDraft(client, 'conv-1', NOW);
  assert.equal(loaded?.id, 'draft-existing');

  const saved = await saveActiveOrderDraft(client, {
    userId: 'user-1',
    conversationId: 'conv-1',
    draft: { intent: 'order', order: { supplier: '新酒店', service_date: '2027-01-10' } },
    materialNames: ['材料.pdf'],
  });
  assert.equal(saved?.id, 'draft-existing', 'saving an existing conversation draft must update it');
  assert.equal(state.inserts, 0, 'an existing active draft must not be duplicated');
  assert.equal(state.rows.length, 1);
  assert.equal(state.rows[0].normalized_payload.order.supplier, '新酒店');
  assert.equal(state.rows[0].normalized_payload.material_order, true, 'material drafts must remain identifiable after reload');
  assert.deepEqual(state.rows[0].source_material_names, ['材料.pdf']);

  const edited = await saveActiveOrderDraft(client, {
    userId: 'user-1',
    conversationId: 'conv-1',
    draft: { intent: 'order', order: { guest_names: '张三' } },
  });
  assert.equal(edited?.draft.material_order, true, 'in-place editing must preserve the material source');
  assert.deepEqual(state.rows[0].source_material_names, ['材料.pdf']);

  const plainText = await saveActiveOrderDraft(client, {
    userId: 'user-1',
    conversationId: 'conv-1',
    draft: { intent: 'order', order: { supplier: '文本新建酒店' } },
    replaceMaterialSource: true,
  });
  assert.equal(plainText?.draft.material_order, undefined, 'a new plain-text draft must not inherit the old material flag');
  assert.deepEqual(state.rows[0].source_material_names, []);

  const second = await saveActiveOrderDraft(client, {
    userId: 'user-2',
    conversationId: 'conv-2',
    draft: { intent: 'order', order: { supplier: '另一家酒店' } },
  });
  assert.ok(second?.id);
  assert.equal(state.rows.length, 2);
  assert.equal(state.rows[1].user_id, 'user-2');

  const discarded = await discardActiveOrderDraft(client, 'user-1', 'conv-1', NOW);
  assert.equal(discarded?.id, 'draft-existing');
  assert.equal(state.rows[0].status, 'discarded');
  assert.equal(await loadActiveOrderDraft(client, 'conv-1', NOW), null);

  const ignoredIncome = await saveActiveOrderDraft(client, {
    userId: 'user-1',
    conversationId: 'conv-3',
    draft: { intent: 'other_income', income: { amount: 10 } },
  });
  assert.equal(ignoredIncome, null);
}

{
  const { client, state } = makeFakeClient([
    {
      id: 'draft-expired',
      user_id: 'user-1',
      conversation_id: 'conv-expired',
      status: 'pending',
      intent: 'order',
      normalized_payload: { intent: 'order', order: { supplier: '过期酒店' } },
      expires_at: '2020-01-01T00:00:00.000Z',
      updated_at: '2020-01-01T00:00:00.000Z',
    },
  ]);
  assert.equal(await loadActiveOrderDraft(client, 'conv-expired', NOW), null);
  assert.equal(state.rows[0].status, 'expired');
  const saved = await saveActiveOrderDraft(client, {
    userId: 'user-1',
    conversationId: 'conv-expired',
    draft: { intent: 'order', order: { supplier: '新酒店' } },
  });
  assert.ok(saved?.id);
  assert.equal(state.rows.length, 2, 'an expired draft must not block a new draft');
}

{
  const { client } = makeFakeClient([], { missingTable: true });
  assert.equal(await loadActiveOrderDraft(client, 'conv-missing', NOW), null);
  const saved = await saveActiveOrderDraft(client, {
    userId: 'user-1',
    conversationId: 'conv-missing',
    draft: { intent: 'order', order: { supplier: '酒店' } },
  });
  assert.equal(saved, null);
  assert.equal(await discardActiveOrderDraft(client, 'user-1', 'conv-missing', NOW), null);
}

assert.match(functionSource, /from '\.\/order-draft\.ts'/, 'AI function must use the shared order-draft module');
assert.match(functionSource, /name: 'update_active_draft'/, 'AI must expose update_active_draft');
assert.match(functionSource, /name: 'get_active_draft'/, 'AI must expose get_active_draft');
assert.match(functionSource, /name: 'discard_active_draft'/, 'AI must expose discard_active_draft');
assert.match(functionSource, /active_order_draft:/, 'chat context must include the active order draft');
assert.match(functionSource, /if \(toolName === 'update_active_draft'\)/, 'update_active_draft must have a server handler');
assert.match(functionSource, /AI 不能修改销售\/财务字段/, 'server must reject sales/financial edits through the AI tool');
assert.match(functionSource, /draft_id: persistedDraftId/, 'final response must include the persisted draft id');
assert.match(functionSource, /draft_discarded: discardedDraft/, 'final response must expose discarded drafts');
assert.match(functionSource, /replaceMaterialSource: true/, 'new drafts must replace the previous material source');
assert.doesNotMatch(functionSource, /\.from\('orders'\)\.insert/, 'AI draft tools must not create orders');

assert.match(appSource, /loadActiveOrderDraftForConversation/, 'front-end must load the active draft on conversation open');
assert.match(appSource, /data\.draft_id\|\|null/, 'front-end must keep the persisted draft id');
assert.match(appSource, /dataset\.aiDraftId=activeDraftId/, 'filling a draft must attach it to the order form');
assert.match(appSource, /const draftIdForSave=form\.dataset\.aiDraftId\|\|'';/, 'the draft is consumed only after the order form saves');
assert.match(appSource, /saveOrderAtomically\(\{order,expectedVersion:editId\?editVersion:null,requestId:mutationKey,draftId:draftIdForSave\|\|null,draftDiff:aiDraftDiff,financialDates\}\)/, 'saving an order must send the draft id, cash dates and edit telemetry inside the atomic RPC');
assert.match(appSource, /if\(draftIdForSave\)\{delete form\.dataset\.aiDraftId;delete form\.dataset\.aiDraftSnapshot;\}/, 'the draft is cleared only after the atomic save succeeds');
assert.doesNotMatch(appSource, /markOrderDraftApplied/, 'draft status must be changed by the server transaction, not a separate client update');
assert.match(appSource, /p_draft_field_changes: Number\(draftDiff\?\.count \|\| 0\)/, 'the RPC payload must include the human edit count');
assert.match(appSource, /p_draft_changed_fields: Array\.isArray\(draftDiff\?\.fields\)/, 'the RPC payload must include only changed field ids');
assert.match(appSource, /Boolean\(data\.material_order\)/, 'front-end must remember that a restored draft came from material');
assert.match(appSource, /source_material_names/, 'front-end must load the material source metadata');
assert.match(appSource, /if\(data\.draft_discarded\)\{resetAiDraftUi\(\);\}/, 'front-end must clear the draft panel after discard');
assert.match(appSource, /discardPendingOrderDraftsForConversation/, 'clearing a conversation must discard its pending draft');

assert.match(migrationSource, /create table if not exists public\.order_intake_drafts/, 'migration must create the draft table');
assert.match(migrationSource, /normalized_payload jsonb/, 'draft table must store the structured payload');
assert.match(migrationSource, /enable row level security/, 'draft table must enable RLS');
assert.match(migrationSource, /public\.has_feature\('ai\.use'\)/, 'draft access must respect the AI feature permission');
assert.match(migrationSource, /order_intake_drafts_active_conversation_idx/, 'drafts must be uniquely active per conversation');
assert.match(migrationSource, /order_intake_drafts_set_updated_at/, 'draft updates must maintain updated_at');

console.log('Order draft regression contract tests passed');
