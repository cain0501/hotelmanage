import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [source, appSource, html] = await Promise.all([
  readFile(resolve(root, 'public/shared/realtime-batch.js'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);
const context = { console };
vm.createContext(context);
vm.runInContext(source, context);
const createBatcher = context.HotelOperationsRealtimeBatch?.createRealtimeBatcher;
assert.equal(typeof createBatcher, 'function', 'realtime batch module must load');

{
  const tasks = [];
  const canceled = [];
  let flushes = 0;
  let nextHandle = 1;
  const batcher = createBatcher({
    flush: () => { flushes += 1; },
    schedule: callback => {
      const handle = nextHandle;
      nextHandle += 1;
      tasks.push({ handle, callback });
      return handle;
    },
    cancel: handle => canceled.push(handle),
  });
  assert.equal(batcher.request(), true, 'the first notification must schedule a batch');
  assert.equal(batcher.request(), false, 'subsequent notifications in the same window must reuse the batch');
  assert.equal(batcher.request(), false);
  assert.equal(tasks.length, 1, 'only one timer may be scheduled for a burst');
  assert.equal(batcher.isPending(), true);
  assert.equal(flushes, 0, 'no render may happen before the batch callback runs');
  tasks[0].callback();
  assert.equal(flushes, 1, 'a burst of three notifications must flush once');
  assert.equal(batcher.isPending(), false, 'the batch must clear its pending handle after running');
  assert.equal(batcher.request(), true, 'a later notification must start a new batch');
  tasks[1].callback();
  assert.equal(flushes, 2);
}

{
  const tasks = new Map();
  let nextHandle = 1;
  let flushes = 0;
  const batcher = createBatcher({
    flush: () => { flushes += 1; },
    schedule: callback => {
      const handle = nextHandle;
      nextHandle += 1;
      tasks.set(handle, { callback, canceled: false });
      return handle;
    },
    cancel: handle => { const task = tasks.get(handle); if (task) task.canceled = true; },
  });
  const fire = handle => { const task = tasks.get(handle); if (task && !task.canceled) task.callback(); };
  batcher.request();
  const firstHandle = [...tasks.keys()].at(-1);
  batcher.flushNow();
  assert.equal(flushes, 1, 'flushNow must run a pending batch immediately');
  assert.equal(tasks.get(firstHandle).canceled, true, 'flushNow must cancel the original timer');
  fire(firstHandle);
  assert.equal(flushes, 1, 'the canceled timer must not cause a second flush');
  batcher.request();
  const secondHandle = [...tasks.keys()].at(-1);
  batcher.cancel();
  assert.equal(tasks.get(secondHandle).canceled, true);
  fire(secondHandle);
  assert.equal(flushes, 1, 'a canceled batch must not render later');
  assert.equal(batcher.isPending(), false);
  batcher.request();
  const thirdHandle = [...tasks.keys()].at(-1);
  fire(thirdHandle);
  assert.equal(flushes, 2, 'a later notification must start a fresh batch');
}

{
  let errors = 0;
  const batcher = createBatcher({
    flush: () => { throw new Error('synthetic flush failure'); },
    schedule: callback => { callback(); return 1; },
    cancel: () => {},
    onError: error => { assert.match(error.message, /synthetic flush failure/); errors += 1; },
  });
  const request = batcher.request();
  assert.equal(request, true);
  assert.equal(errors, 1, 'flush failures must be reported to the onError callback');
}

assert.throws(() => createBatcher({}), /缺少 flush/);
assert.throws(() => createBatcher({ flush: () => {}, delayMs: -1 }), /延迟必须为非负数/);

assert.match(html, /shared\/realtime-batch\.js\?v=/, 'the realtime batch module must be loaded before app.js');
assert.ok(html.indexOf('shared/realtime-batch.js') < html.indexOf('app.js?v='), 'the realtime batch module must load before the app');
assert.match(appSource, /realtimeBatch\.request\(\)/, 'realtime handlers must use the shared batch scheduler');
assert.match(appSource, /function flushRealtimeUpdates\(\)\{[\s\S]{0,500}renderAll\(\);/, 'the batch flush must merge cache writes and render the active view once');
assert.match(appSource, /if\(dirtyOrders\)saveLocalOrders\(\);\s*if\(dirtyIncomes\)saveLocalOtherIncomes\(\);\s*renderAll\(\);/, 'cache writes must be coalesced by dirty flags before one render');
assert.match(appSource, /realtimeBatch\.cancel\(\);/, 'account switches must cancel pending realtime batches');
assert.match(appSource, /function applyRealtimeOrderChange[\s\S]{0,700}sync\.receiveEvent\(\{table:'orders',eventType:payload\.eventType,rawRow:row,list:orders\}\);[\s\S]{0,350}realtimeBatch\.request\(\);/, 'order realtime events must delegate state merging and only schedule a batch');
assert.doesNotMatch(appSource, /function applyRealtimeOrderChange[\s\S]{0,900}saveLocalOrders\(\);\s*renderAll\(\);/, 'order realtime events must not write and render synchronously for every notification');

console.log('Realtime batch regression tests passed');
