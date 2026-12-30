import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [loaderSource, appSource, html] = await Promise.all([
  readFile(resolve(root, 'public/shared/vendor-loader.js'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);

const appended = [];
const context = {
  URL,
  console,
  document: {
    baseURI: 'http://127.0.0.1:8080/',
    createElement() {
      const script = {
        src: '',
        async: false,
        dataset: {},
        removed: false,
        onload: null,
        onerror: null,
        remove() { this.removed = true; },
      };
      return script;
    },
    head: {
      appendChild(script) { appended.push(script); return script; },
    },
  },
};
vm.createContext(context);
vm.runInContext(loaderSource, context);
const loader = context.HotelOperationsVendorLoader;
assert.ok(loader, 'vendor loader module must load');
assert.equal(loader.manifest.xlsx.src, 'vendor/xlsx/xlsx.full.min.js');
assert.equal(loader.manifest.mammoth.src, 'vendor/mammoth/mammoth.browser.min.js');
assert.equal(loader.manifest.echarts.src, 'vendor/echarts/echarts.min.js');
assert.match(loader.resolveSrc('xlsx'), /^http:\/\/127\.0\.0\.1:8080\/vendor\/xlsx\/xlsx\.full\.min\.js$/);

{
  const first = loader.ensure('xlsx');
  const second = loader.ensure('xlsx');
  assert.equal(first, second, 'concurrent requests must share one script load');
  assert.equal(appended.length, 1, 'a vendor script must be appended only once');
  assert.equal(appended[0].dataset.vendor, 'xlsx');
  assert.equal(appended[0].async, true);
  assert.match(appended[0].src, /vendor\/xlsx\/xlsx\.full\.min\.js$/);
  context.XLSX = { read() {} };
  appended[0].onload();
  assert.equal(await first, context.XLSX);
  const ready = await loader.ensure('xlsx');
  assert.equal(ready, context.XLSX);
  assert.equal(appended.length, 1, 'an already loaded vendor must not be requested again');
}

{
  const first = loader.ensure('mammoth');
  assert.equal(appended.length, 2);
  const failedScript = appended[1];
  failedScript.onerror();
  await assert.rejects(first, /Word 解析组件加载失败/);
  assert.equal(failedScript.removed, true, 'a failed script tag must be removed before retry');
  const retry = loader.ensure('mammoth');
  assert.notEqual(retry, first, 'a failed load must allow a fresh retry promise');
  assert.equal(appended.length, 3, 'retry must append a fresh script tag');
  context.mammoth = { extractRawText() {} };
  appended[2].onload();
  assert.equal(await retry, context.mammoth);
  assert.equal(appended.length, 3);
}

{
  const failed = loader.ensure('echarts');
  appended.at(-1).onerror();
  await assert.rejects(failed, /图表组件加载失败/);
  const retry = loader.ensure('echarts');
  appended.at(-1).onload();
  await assert.rejects(retry, /加载后未完成初始化/, 'a script that does not initialize its global must fail and stay retryable');
  const retryAgain = loader.ensure('echarts');
  context.echarts = { init() {} };
  appended.at(-1).onload();
  assert.equal(await retryAgain, context.echarts, 'a later retry after initialization must succeed');
}

{
  await assert.rejects(loader.ensure('unknown-vendor'), /未知前端组件/);
  assert.equal(loader.isReady('xlsx'), true);
  assert.equal(loader.isReady('mammoth'), true);
  assert.equal(loader.isReady('echarts'), true);
}

assert.match(appSource, /await ensureVendor\('xlsx'\)/, 'Excel parsing must load XLSX on first use');
assert.match(appSource, /await ensureVendor\('mammoth'\)/, 'Word parsing must load Mammoth on first use');
assert.match(appSource, /ensureVendor\('echarts'\)/, 'dashboard charts must load ECharts on first dashboard use');
assert.doesNotMatch(html, /<script src="vendor\/xlsx\//, 'XLSX must not block the initial page load');
assert.doesNotMatch(html, /<script src="vendor\/mammoth\//, 'Mammoth must not block the initial page load');
assert.doesNotMatch(html, /<script src="vendor\/echarts\//, 'ECharts must not block the initial page load');
assert.match(html, /<script src="vendor\/supabase\/supabase-js\.min\.js\?v=/, 'Supabase auth remains a static runtime dependency');
assert.match(appSource, /globalThis\.HotelOperationsCloudPaging/, 'the app must use the shared cloud paging module');
assert.doesNotMatch(appSource, /cdn\.jsdelivr\.net\/npm\/pdfjs-dist/, 'knowledge PDF parsing must use the local vendored PDF runtime');
assert.match(appSource, /import\('\.\/vendor\/pdfjs\/pdf\.min\.mjs'\)/, 'knowledge PDF parsing must import the local vendored PDF runtime');
assert.match(appSource, /pdf\.worker\.min\.mjs/, 'knowledge PDF parsing must use the local PDF worker');

console.log('Lazy vendor and module loading regression tests passed');
