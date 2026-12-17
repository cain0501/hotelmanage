import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
const htmlSource = await readFile(resolve(root, 'public/index.html'), 'utf8');
const functionSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');

const start = appSource.indexOf('function assistantFormatProcessTime(');
const end = appSource.indexOf('function renderAssistantConversation(', start);
assert.notEqual(start, -1, 'process helper block must exist');
assert.notEqual(end, -1, 'process helper boundary must remain discoverable');
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const helpers = new Function('escapeHtml', `${appSource.slice(start, end)}\nreturn { assistantFormatProcessTime, assistantProcessToolLabel, assistantBuildFinalProcess, assistantBuildActiveProcess, renderAssistantProcess };`)(escapeHtml);

assert.equal(helpers.assistantFormatProcessTime(999), '1 秒');
assert.equal(helpers.assistantFormatProcessTime(61000), '1 分 1 秒');
assert.equal(helpers.assistantProcessToolLabel('draft_accounting'), '生成订单草稿');
assert.equal(helpers.assistantProcessToolLabel('search_travel_hotels'), '查询酒店');
assert.equal(helpers.assistantProcessToolLabel('unknown_tool'), '处理数据');

const finalProcess = helpers.assistantBuildFinalProcess([
  { name: 'get_order_detail', status: 'completed' },
  { name: 'draft_accounting', status: 'completed' },
  { name: 'get_order_detail', status: 'completed' },
], 12345, true);
assert.equal(finalProcess.status, 'done');
assert.deepEqual(finalProcess.steps.map((step) => step.label), ['理解问题', '查询订单', '生成订单草稿', '整理结果']);
assert.equal(helpers.assistantBuildFinalProcess([], 300, false), null);

const activeProcess = helpers.assistantBuildActiveProcess(
  { status: 'running', current_step: 'thinking' },
  [{ tool_name: 'get_order_detail', status: 'completed' }],
  8000,
);
assert.equal(activeProcess.status, 'running');
assert.equal(activeProcess.current_label, '梳理信息');
assert.ok(activeProcess.steps.some((step) => step.label === '查询订单' && step.status === 'done'));
assert.ok(activeProcess.steps.some((step) => step.label === '梳理信息' && step.status === 'running'));

const doneHtml = helpers.renderAssistantProcess(finalProcess, false);
assert.match(doneHtml, /<details class="assistant-process assistant-process-done"/);
assert.doesNotMatch(doneHtml, /<details class="assistant-process assistant-process-done" open/);
assert.match(doneHtml, /已完成/);
assert.match(doneHtml, /用时 12 秒/);
assert.match(doneHtml, /查询订单/);
assert.match(doneHtml, /生成订单草稿/);
assert.doesNotMatch(doneHtml, /get_order_detail|draft_accounting|tool:/, 'process UI must not expose internal tool names');
const runningHtml = helpers.renderAssistantProcess(activeProcess, true);
assert.match(runningHtml, /<details class="assistant-process assistant-process-running" open/);
assert.match(runningHtml, /处理中/);

assert.match(appSource, /client_run_id:runId\|\|undefined/, 'the chat request must send a client run id');
assert.match(appSource, /from\('assistant_runs'\)\.select\('status,current_step,error_message,completed_at'\)/, 'the frontend must poll user-owned run status');
assert.match(appSource, /from\('assistant_tool_calls'\)\.select\('id,tool_name,status,created_at'\)/, 'the frontend must poll tool steps without raw results');
assert.match(appSource, /process:finalProcess/, 'final process metadata must be saved with the assistant message');
assert.match(appSource, /function renderAssistantProcess/, 'the DOM process renderer must exist');
assert.match(appSource, /assistant-has-process/, 'messages with process rows need the wide layout class');
assert.match(htmlSource, /\.assistant-process\{/, 'process component styling must exist');
assert.match(htmlSource, /\.assistant-process\[open\]/, 'the process component must rotate its chevron when expanded');
assert.match(functionSource, /clientRunId/, 'the function must accept the client run id');
assert.match(functionSource, /current_step: 'thinking'/, 'the function must publish the thinking stage');
assert.match(functionSource, /current_step: `tool:\$\{toolName\}`/, 'the function must publish the current tool stage');
assert.match(functionSource, /current_step: 'finalizing'/, 'the function must publish the finalizing stage');

console.log('AI process UI regression tests passed');
