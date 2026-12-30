import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [source, appSource, html] = await Promise.all([
  readFile(resolve(root, 'public/shared/view-render.js'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);
const context = {};
vm.createContext(context);
vm.runInContext(source, context);
const factory = context.HotelOperationsViewRender?.createViewRenderScheduler;
assert.equal(typeof factory, 'function', 'view render scheduler must load');

{
  const counts = { dashboard: 0, orders: 0, ledger: 0 };
  let active = 'dashboard';
  const scheduler = factory({
    renderers: {
      dashboard: () => { counts.dashboard += 1; },
      orders: () => { counts.orders += 1; },
      ledger: () => { counts.ledger += 1; },
    },
    getActiveView: () => active,
  });
  assert.equal(scheduler.renderAll(), true);
  assert.equal(scheduler.renderAll(), true);
  assert.equal(counts.dashboard, 2, 'the visible view must render for each new data revision');
  assert.equal(counts.orders, 0, 'hidden views must not render on data changes');
  assert.equal(counts.ledger, 0);
  active = 'orders';
  assert.equal(scheduler.renderIfStale(), true);
  assert.equal(counts.orders, 1, 'a hidden view must render when first shown');
  assert.equal(scheduler.renderIfStale(), false);
  assert.equal(counts.orders, 1, 'the same revision must not re-render the same view');
  assert.equal(counts.dashboard, 2, 'switching back must not re-render an unchanged hidden view');
  active = 'dashboard';
  assert.equal(scheduler.renderIfStale(), false);
  active = 'orders';
  scheduler.invalidate();
  assert.equal(scheduler.renderIfStale(), true);
  assert.equal(counts.orders, 2, 'invalidation must mark a new data revision');
  assert.equal(counts.dashboard, 2);
  scheduler.reset();
  active = 'dashboard';
  assert.equal(scheduler.renderIfStale(), true);
  assert.equal(counts.dashboard, 3, 'reset (account switch) must force a render');
  active = 'unknown';
  assert.equal(scheduler.renderIfStale(), false, 'views without a renderer are ignored');
}

{
  let attempts = 0;
  let active = 'orders';
  const scheduler = factory({
    renderers: { orders: () => { attempts += 1; if (attempts === 1) throw new Error('synthetic render failure'); } },
    getActiveView: () => active,
  });
  assert.throws(() => scheduler.renderIfStale(), /synthetic render failure/);
  assert.equal(scheduler.renderIfStale(), true, 'a failed render must not be marked as rendered');
  assert.equal(attempts, 2);
  assert.equal(JSON.stringify(scheduler.state()), JSON.stringify({ revision: 0, rendered: ['orders'], renderCounts: { orders: 1 }, totalRenders: 1 }));
  active = 'dashboard';
}

assert.match(html, /shared\/view-render\.js\?v=/, 'the view render module must be loaded before app.js');
assert.match(html, /shared\/cloud-paging\.js\?v=/, 'the cloud paging module must be loaded before app.js');
assert.match(html, /shared\/vendor-loader\.js\?v=/, 'the vendor loader module must be loaded before app.js');
assert.ok(html.indexOf('shared/view-render.js') < html.indexOf('app.js?v='), 'view render module must load before the app');
assert.match(appSource, /viewRenderModule\.createViewRenderScheduler\(/, 'the app must use the shared view render scheduler');
assert.match(appSource, /function renderAll\(\)\{\s*viewRender\.renderAll\(\);/, 'renderAll must delegate to the visible-view scheduler');
assert.match(appSource, /renderViewIfStale\(view\);\s*if\(view==='dashboard'\)ensureDashboardCharts\(\);/, 'showView must render a hidden view on entry and trigger lazy charts');
assert.match(appSource, /viewRender\.reset\(\);/, 'account switches must reset all rendered view revisions');
assert.doesNotMatch(appSource, /function renderAll\(\)\{renderDashboard\(\);renderOrders\(\);renderLedger\(\);renderQuality\(\);renderOtherIncome\(\);\}/, 'renderAll must not eagerly redraw every hidden module');

console.log('View render scheduler regression tests passed');
