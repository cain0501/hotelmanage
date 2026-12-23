import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [html, app, css] = await Promise.all([
  readFile(resolve(root, 'public/index.html'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/data-pages.css'), 'utf8'),
]);

assert.match(html, /<link rel="stylesheet" href="data-pages\.css\?v=\d{8}-\d+" \/>/, 'data page stylesheet must load after the workbench shell');
assert.match(css, /body:not\(:has\(#aiView\.active\)\) \.main-content/, 'data pages must use the shared page frame');
assert.match(css, /\.topbar h1/, 'the shared topbar must define its own title style');
assert.match(app, /order-toolbar-only'\)\.forEach\([^)]*view!=='orders'/, 'Excel actions must only appear on the orders page');

assert.doesNotMatch(html, /class="earnings-grid"/, 'the duplicate earnings card grid must be removed');
assert.doesNotMatch(html, /class="metric-grid"/, 'the old ten-card metric grid must be removed');
for (const id of ['orderProfit', 'dashboardOtherIncomeNet', 'combinedNetProfit', 'otherIncomeHint']) {
  assert.doesNotMatch(html, new RegExp(`id="${id}"`), `dashboard duplicate #${id} must be removed`);
}
assert.match(html, /class="dashboard-money-grid"/, 'money status cards must be grouped');
assert.match(html, /class="dashboard-count-grid"/, 'business volume counters must be compact');
assert.match(html, /class="panel trend-panel dashboard-trend-panel"/, 'the trend must move into the first screen');
const moneyAt = html.indexOf('dashboard-money-grid');
const trendAt = html.indexOf('dashboard-trend-panel');
const countAt = html.indexOf('dashboard-count-grid');
assert.ok(moneyAt > 0 && trendAt > moneyAt && countAt > trendAt, 'first screen order must be money -> trend -> business counts');
assert.match(css, /\.dashboard-grid \.waterfall-panel\{grid-column:1!important;grid-row:1!important\}/, 'waterfall and action queue must lead the detail grid');
assert.match(css, /\.dashboard-grid \.bubble-panel\{grid-column:1\/-1!important;grid-row:2!important\}/, 'hotel portfolio must sit directly after the first detail row');
assert.match(css, /#dashboardView \.hero-strip\{[^}]*background:#123B34/, 'dashboard hero must use a flat surface');

for (const id of ['ordersFilters', 'otherIncomeFilters', 'qualityFilters']) {
  assert.match(html, new RegExp(`class="[^"]*is-collapsed" id="${id}"`), `#${id} must start collapsed`);
}
assert.match(html, /data-toggle-filter-panel="ordersFilters"/, 'orders filters need an explicit toggle');
assert.match(html, /data-toggle-filter-panel="otherIncomeFilters"/, 'other income filters need an explicit toggle');
assert.match(html, /data-toggle-filter-panel="qualityFilters"/, 'quality filters need an explicit toggle');
assert.match(app, /data-toggle-filter-panel/, 'the filter toggle must be wired in the click delegate');
assert.match(css, /\.filter-panel\.is-collapsed \.filter-grid/, 'collapsed filters must hide their fields');
assert.match(css, /\.quality-filter-panel\.is-collapsed \.quality-filter-grid/, 'collapsed quality filters must hide their fields');

assert.match(css, /#ordersView \.table-scroll\{[^}]*overflow-x:auto/, 'orders tables must scroll inside their panel instead of widening the page');
assert.match(css, /#ordersView table\{width:100%;min-width:1080px\}/, 'orders columns must have readable widths');
assert.match(css, /flex-direction:row!important/, 'mobile dashboard controls must stay on one row');
assert.match(css, /#ordersView th:last-child,#ordersView td:last-child\{position:sticky;right:0/, 'order actions must remain reachable');
assert.match(css, /#settingsView\.active\{[^}]*display:grid/, 'settings should use a two-column desktop layout');
assert.match(css, /#knowledgeView \.knowledge-panel>\.panel-head>div\{display:none\}/, 'knowledge panel must not repeat the page title');
assert.match(css, /#qualityToolsPanel\{background:transparent/, 'cleanup tools must not be nested inside another card');
assert.match(app, /memory:'AI 记忆'/, 'memory page title must match the sidebar label');
assert.doesNotMatch(css, /gradient/i, 'the Phase 2 surfaces must not introduce gradients');

console.log('Data page shell regression tests passed');
