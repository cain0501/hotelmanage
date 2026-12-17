import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDraftAnswer, visibleQueryResultsForDraft } from '../supabase/functions/ai-accounting/draft-summary.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
const functionSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');

assert.equal(
  buildDraftAnswer({ intent: 'order' }, [{ kind: 'order_detail', matched_count: 0 }, { kind: 'order_detail', matched_count: 0 }]),
  '已生成订单草稿，尚未保存。未发现重复订单。请在下方草稿和表单中核对并补齐缺失字段，最终由你手动保存。',
);
assert.match(
  buildDraftAnswer({ intent: 'order' }, [{ kind: 'order_detail', matched_count: 2 }]),
  /发现可能重复的订单，请在下方核对/,
);
assert.match(buildDraftAnswer({ intent: 'other_income' }, []), /已生成其它收入草稿，尚未保存/);
assert.equal(buildDraftAnswer({ intent: 'unknown' }, []), '');

const zeroCard = { kind: 'order_detail', matched_count: 0 };
const duplicateCard = { kind: 'order_detail', matched_count: 2 };
const incomeCard = { kind: 'other_income', matched_count: 1 };
assert.deepEqual(visibleQueryResultsForDraft({ intent: 'order' }, [zeroCard, duplicateCard, incomeCard]), [duplicateCard, incomeCard]);
assert.deepEqual(visibleQueryResultsForDraft(null, [zeroCard]), [zeroCard]);

assert.match(functionSource, /buildDraftAnswer/, 'the function must build concise draft answers');
assert.match(functionSource, /visibleQueryResultsForDraft/, 'the function must hide empty duplicate-check cards for drafts');
assert.match(functionSource, /最终回答要短，先说结论和下一步/, 'the prompt must stop verbose process narration');
assert.match(functionSource, /query_results: visibleQueryResults/, 'the response must return filtered query results for drafts');

const start = appSource.indexOf('function assistantVisibleQueryResults(');
const end = appSource.indexOf('function renderAssistantConversation(', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);
const helpers = new Function(`${appSource.slice(start, end)}\nreturn { assistantVisibleQueryResults, assistantDisplayContent };`)();

const longDraftContent = `已生成待审核的订单新增草稿（draft_id：test），尚未写入订单表。\n\n**草稿字段（按工具返回原样列出）**\n- 类型：酒店；供应商/酒店：测试酒店。\n\n**仍需你在表单补填/确认的字段**\n1. 客户、预定人\n2. 付款状态`;
const compact = helpers.assistantDisplayContent(
  { role: 'assistant', content: longDraftContent },
  { intent: 'accounting_draft', query_results: [zeroCard, zeroCard] },
);
assert.equal(compact, '已生成订单草稿，尚未保存。未发现重复订单。请在下方草稿和表单中核对并补齐缺失字段，最终由你手动保存。');
assert.doesNotMatch(compact, /草稿字段|仍需你在表单|draft_id|TEXT/);
assert.equal(
  helpers.assistantDisplayContent(
    { role: 'assistant', content: '已生成订单草稿，尚未保存。' },
    { intent: 'accounting_draft', query_results: [] },
  ),
  '已生成订单草稿，尚未保存。',
  'new concise server answers must remain unchanged',
);
assert.deepEqual(
  helpers.assistantVisibleQueryResults({ intent: 'accounting_draft', query_results: [zeroCard, duplicateCard] }),
  [duplicateCard],
);
assert.deepEqual(
  helpers.assistantVisibleQueryResults({ intent: 'business_query', query_results: [zeroCard] }),
  [zeroCard],
  'explicit order queries must still show zero results',
);

console.log('AI result summary regression tests passed');
