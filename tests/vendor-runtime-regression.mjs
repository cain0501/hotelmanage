import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = await readFile(resolve(root, 'public/index.html'), 'utf8');

const vendors = [
  'vendor/supabase/supabase-js.min.js',
  'vendor/xlsx/xlsx.full.min.js',
  'vendor/mammoth/mammoth.browser.min.js',
  'vendor/echarts/echarts.min.js',
];

for (const vendor of vendors) {
  assert.ok(html.includes(`<script src="${vendor}`), `index.html must load ${vendor} locally`);
  const info = await stat(resolve(root, 'public', vendor));
  assert.ok(info.size > 100000, `${vendor} must contain the full browser bundle`);
}

assert.doesNotMatch(html, /<script[^>]+src="https?:\/\//, 'runtime scripts must not depend on external CDNs');
assert.doesNotMatch(html, /script-src[^;]*https?:\/\//, 'CSP script-src must only allow local scripts');

console.log('Vendor runtime regression tests passed');
