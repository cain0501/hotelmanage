import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'public/shared/assistant-markdown.js'), 'utf8');
const context = { URL, console };
context.globalThis = context;
context.window = context;
vm.runInNewContext(source, context, { filename: 'assistant-markdown.js' });
const markdown = context.AssistantMarkdown;
assert.ok(markdown, 'the safe markdown module must initialize');

const hostile = markdown.render('<img src=x onerror="alert(1)"> <script>alert(2)</script>');
assert.doesNotMatch(hostile, /<img|<script| onerror="/i, 'raw model HTML must never be inserted as markup');
assert.match(hostile, /&lt;img/);

const badLink = markdown.render('[点击](javascript:alert(1)) [数据](data:text/html,boom)');
assert.doesNotMatch(badLink, /href=|javascript:|data:text/i, 'unsafe link schemes must not become anchors');
assert.match(badLink, /点击/);

const quotedLink = markdown.render('[链接](https://example.test/a?x=1&y="2")');
assert.match(quotedLink, /<a href="https:\/\/example\.test\/a\?x=1&amp;y=/);
assert.match(quotedLink, /target="_blank" rel="noopener noreferrer"/);
assert.doesNotMatch(quotedLink, /"2"/, 'quotes inside a URL must be escaped');

const bare = markdown.render('查询 https://example.test/path?x=1&y=2。');
assert.match(bare, /<a href="https:\/\/example\.test\/path\?x=1&amp;y=2"/);
assert.match(bare, /。<\/p>/);

const table = markdown.render([
  '## 酒店比较',
  '',
  '| 酒店 | 金额 | 备注 |',
  '|---|---:|---|',
  '| 甲 | 1,200 | **不可取消** |',
  '| 乙 | -300 | <img src=x> |',
  '| 丙 | | |',
  '',
  '- 第一项',
  '- 第二项',
  '',
  '1. 步骤一',
  '2. 步骤二',
].join('\n'));
assert.match(table, /<h4 class="assistant-md-heading">酒店比较<\/h4>/);
assert.match(table, /<table class="assistant-md-table/);
assert.match(table, /class="align-right"/);
assert.match(table, /data-numeric="true"/);
assert.match(table, /<strong>不可取消<\/strong>/);
assert.match(table, /&lt;img src=x&gt;/);
assert.doesNotMatch(table, /<img/);
assert.match(table, /<span class="assistant-missing">—<\/span>/);
assert.match(table, /<ul><li>第一项<\/li><li>第二项<\/li><\/ul>/);
assert.match(table, /<ol><li>步骤一<\/li><li>步骤二<\/li><\/ol>/);
assert.match(table, /data-copy-table/);
assert.match(table, /data-export-table/);

const escapedPipe = markdown.render('| 名称 | 说明 |\n|---|---|\n| A\\|B | 含 \\| 竖线 |');
assert.match(escapedPipe, /A\|B/);
assert.match(escapedPipe, /含 \| 竖线/);

const structured = markdown.tableHtml({
  headers: ['订单号', 'GMV', '待收 / 待返'],
  rows: [['ORD-1', '¥1,200', '待收 ¥200'], ['', '¥-50', '—']],
  totalRow: ['本表合计', '¥1,150', '¥200'],
  aligns: ['left', 'right', 'right'],
  label: '订单查询',
  exportAllowed: true,
});
assert.match(structured, /<tfoot>/);
assert.match(structured, /本表合计/);
assert.match(structured, /class="assistant-table-scroll"/);
assert.match(structured, /aria-label="订单查询，可横向滚动"/);

for (const value of ['=1+1', '+cmd', '-2+3', '@SUM(A1)', '\t=1', '\r=1']) {
  assert.equal(markdown.spreadsheetSafe(value), `'${value}`, `formula trigger must be neutralized: ${value}`);
}
assert.equal(markdown.spreadsheetSafe('123.45'), '123.45');
assert.equal(markdown.spreadsheetSafe('正常文本'), '正常文本');

console.log('Round 6 safe assistant markdown, tables and spreadsheet-cell regression tests passed');
