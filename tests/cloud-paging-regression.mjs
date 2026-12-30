import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'public/shared/cloud-paging.js'), 'utf8');
const context = {};
vm.createContext(context);
vm.runInContext(source, context);
const paging = context.HotelOperationsCloudPaging;
assert.ok(paging, 'cloud paging module must load');

function createFakeClient(initialRows, {
  cap = Number.POSITIVE_INFINITY,
  failOn = null,
  mutateOn = null,
  omitCount = false,
  ignoreCursor = false,
} = {}) {
  const state = { rows: initialRows.map(row => ({ ...row })), calls: [] };
  const execute = call => {
    state.calls.push({
      table: call.table,
      select: call.select,
      countRequested: call.countRequested,
      order: call.order ? [...call.order] : null,
      limit: call.limit,
      gt: call.gt ? [...call.gt] : null,
    });
    if (mutateOn) mutateOn(call, state);
    if (failOn && failOn(call, state)) return { data: null, count: null, error: { message: '模拟分页读取失败' } };
    let rows = state.rows.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (call.gt && !ignoreCursor) rows = rows.filter(row => String(row[call.gt[0]] ?? '') > String(call.gt[1] ?? ''));
    const total = rows.length;
    const limit = Math.max(0, Math.min(Number(call.limit ?? total), cap));
    return {
      data: rows.slice(0, limit),
      count: call.countRequested && !omitCount ? total : null,
      error: null,
    };
  };
  const client = {
    from(table) {
      const call = { table, select: '*', countRequested: false, order: null, limit: 1000, gt: null };
      const query = {
        select(columns, options = {}) {
          call.select = columns;
          call.countRequested = options?.count === 'exact';
          return query;
        },
        order(column, options) {
          call.order = [column, options];
          return query;
        },
        limit(value) {
          call.limit = value;
          return query;
        },
        gt(column, value) {
          call.gt = [column, value];
          return query;
        },
        then(resolvePromise, rejectPromise) {
          return Promise.resolve().then(() => execute(call)).then(resolvePromise, rejectPromise);
        },
      };
      return query;
    },
  };
  return { client, state };
}

const makeRows = count => Array.from({ length: count }, (_, index) => ({
  id: `row-${String(index).padStart(5, '0')}`,
  order_date: index % 3 === 0 ? '2026-12-31' : '2026-12-30',
  updated_at: `u-${String(index).padStart(5, '0')}`,
  amount: index,
}));

{
  const rows = makeRows(2501);
  const { client, state } = createFakeClient(rows, { cap: 500 });
  const result = await paging.fetchTablePages({
    client, table: 'orders', select: '*', orderBy: 'order_date', ascending: false,
    tieBreaker: 'id', pageSize: 1000, verifyColumns: ['order_date', 'updated_at'],
  });
  assert.equal(result.length, 2501, 'all rows must be read even when the server caps each response at 500');
  assert.equal(new Set(result.map(row => row.id)).size, 2501, 'cursor pages must not duplicate rows');
  const primaryCalls = state.calls.filter(call => call.select === '*' && call.limit === 1000);
  assert.equal(primaryCalls.length, 7, '2501 rows at a server cap of 500 require five full pages, one partial page and one empty proof page');
  assert.deepEqual(primaryCalls.map(call => call.gt?.[1] ?? null).slice(0, 2), [null, 'row-00499'], 'the cursor must advance from the last returned row');
  assert.ok(primaryCalls.every(call => call.order?.[0] === 'id' && call.order?.[1]?.ascending === true), 'cursor reads must order by the immutable id, not the mutable business date');
  assert.ok(state.calls.some(call => call.select === 'id' && call.countRequested), 'the total must come from an exact database count, not from page length');
  const sortedIds = result.slice(0, 10).map(row => row.id);
  assert.ok(result.every((row, index) => index === 0 || String(row.order_date) < String(result[index - 1].order_date) || (row.order_date === result[index - 1].order_date && row.id > result[index - 1].id)), 'the final result must be sorted by date then id');
  assert.ok(sortedIds.length === 10 && sortedIds[0] === 'row-00000', 'same-date rows must use the id tie-breaker');
}

{
  const { client, state } = createFakeClient(makeRows(2000), { cap: 500 });
  const result = await paging.fetchTablePages({ client, table: 'orders', orderBy: 'order_date', pageSize: 1000 });
  assert.equal(result.length, 2000);
  assert.equal(state.calls.filter(call => call.select === '*' && call.limit === 1000).length, 5, 'an exact multiple of a low server cap still needs an empty proof page');
}

{
  let mutated = false;
  const { client } = createFakeClient(makeRows(1201), {
    cap: 500,
    mutateOn(call, state) {
      if (call.select === '*' && call.gt && !mutated) {
        mutated = true;
        state.rows.push({ id: 'row-00000a', order_date: '2026-12-31', updated_at: 'inserted' });
      }
    },
  });
  const result = await paging.fetchTablePages({
    client, table: 'orders', select: '*', orderBy: 'order_date', pageSize: 1000,
    verifyColumns: ['order_date', 'updated_at'], maxAttempts: 3,
  });
  assert.equal(result.length, 1202, 'an insert before the cursor must trigger a full retry and appear in the final result');
  assert.ok(result.some(row => row.id === 'row-00000a'));
}

{
  let mutated = false;
  const { client } = createFakeClient(makeRows(1201), {
    cap: 500,
    mutateOn(call, state) {
      if (call.select === '*' && call.gt && !mutated) {
        mutated = true;
        state.rows = state.rows.filter(row => row.id !== 'row-01000');
      }
    },
  });
  const result = await paging.fetchTablePages({
    client, table: 'orders', select: '*', orderBy: 'order_date', pageSize: 1000,
    verifyColumns: ['order_date', 'updated_at'], maxAttempts: 3,
  });
  assert.equal(result.length, 1200, 'a delete during paging must trigger a retry instead of leaving the deleted row in cache');
  assert.ok(!result.some(row => row.id === 'row-01000'));
  assert.equal(new Set(result.map(row => row.id)).size, 1200);
}

{
  let mutated = false;
  const { client } = createFakeClient(makeRows(1201), {
    cap: 500,
    mutateOn(call, state) {
      if (call.select === '*' && call.gt && !mutated) {
        mutated = true;
        const row = state.rows.find(item => item.id === 'row-00000');
        row.order_date = '2030-01-01';
        row.updated_at = 'changed-sort-field';
      }
    },
  });
  const result = await paging.fetchTablePages({
    client, table: 'orders', select: '*', orderBy: 'order_date', pageSize: 1000,
    verifyColumns: ['order_date', 'updated_at'], maxAttempts: 3,
  });
  assert.equal(result.length, 1201);
  assert.equal(result.find(row => row.id === 'row-00000').order_date, '2030-01-01', 'a sort-field change on an already-read row must be detected and re-read');
  assert.equal(result[0].id, 'row-00000');
}

{
  const seen = [];
  const { client } = createFakeClient(makeRows(50), {
    cap: 10,
    failOn(call) {
      if (call.select === '*') {
        seen.push(call.gt);
        return seen.length === 2;
      }
      return false;
    },
  });
  let cache = ['完整旧缓存'];
  await assert.rejects(
    async () => { cache = await paging.fetchTablePages({ client, table: 'orders', select: '*', orderBy: 'order_date', pageSize: 1000 }); },
    error => error?.message === '模拟分页读取失败',
    'a failed page must reject without returning partial rows',
  );
  assert.deepEqual(cache, ['完整旧缓存'], 'a failed read must not replace the previous complete cache');
}

{
  const { client } = createFakeClient(makeRows(10), { omitCount: true });
  await assert.rejects(
    () => paging.fetchTablePages({ client, table: 'orders', orderBy: 'order_date', pageSize: 1000 }),
    /无法返回精确总数/,
    'a missing exact total must fail closed even if the first page looks short',
  );
}

{
  const { client } = createFakeClient(makeRows(5), { cap: 3, ignoreCursor: true });
  await assert.rejects(
    () => paging.fetchTablePages({ client, table: 'orders', orderBy: 'order_date', pageSize: 3, maxPages: 10 }),
    /重复记录：orders\/row-00000/,
    'a server that ignores the cursor must be detected through duplicate ids',
  );
}

{
  let inserted = 0;
  let mutatedThisAttempt = false;
  const { client } = createFakeClient(makeRows(1201), {
    cap: 500,
    mutateOn(call, state) {
      if (call.select === '*' && !call.gt) {
        mutatedThisAttempt = false;
      } else if (call.select === '*' && call.gt && !mutatedThisAttempt) {
        mutatedThisAttempt = true;
        inserted += 1;
        state.rows.push({ id: `row-00000-insert-${inserted}`, order_date: '2026-12-31', updated_at: `insert-${inserted}` });
      }
    },
  });
  await assert.rejects(
    () => paging.fetchTablePages({
      client, table: 'orders', select: '*', orderBy: 'order_date', pageSize: 1000,
      verifyColumns: ['order_date', 'updated_at'], maxAttempts: 2,
    }),
    /2 次尝试后仍不一致/,
    'continuous changes must exhaust retries and fail closed',
  );
  assert.equal(inserted, 2, 'each retry must start a fresh complete read');
}

{
  const { client } = createFakeClient(makeRows(2));
  await assert.rejects(() => paging.fetchTablePages({ client, table: 'orders', orderBy: 'order_date', pageSize: 0 }), /分页大小必须为正整数/);
  await assert.rejects(() => paging.fetchTablePages({ client, table: 'orders', pageSize: 1000 }), /必须提供合法的稳定排序字段/);
  await assert.rejects(() => paging.fetchTablePages({ table: 'orders', orderBy: 'order_date' }), /缺少 Supabase 客户端/);
  assert.equal(paging.DEFAULT_PAGE_SIZE, 1000);
  assert.equal(paging.DEFAULT_MAX_ATTEMPTS, 3);
}

console.log('Cloud paging regression tests passed');
