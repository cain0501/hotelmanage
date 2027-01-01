import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCOUNTING_TOOL_NAMES,
  DATA_CHANGE_TOOL_NAMES,
  DRAFT_EDIT_TOOL_NAMES,
  KNOWLEDGE_TOOL_NAMES,
  MEMORY_TOOL_NAMES,
  QUERY_TOOL_NAMES,
  TRAVEL_TOOL_NAMES,
  routeChatRequest,
} from '../supabase/functions/ai-accounting/chat-routing.ts';
import { rankKnowledgeRows } from '../supabase/functions/ai-accounting/knowledge-retrieval.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = JSON.parse(await readFile(resolve(root, 'tests/fixtures/ai-workbench-eval-cases.json'), 'utf8'));

const ALL_TOOLS = Array.from(new Set([
  ...QUERY_TOOL_NAMES,
  ...ACCOUNTING_TOOL_NAMES,
  ...DRAFT_EDIT_TOOL_NAMES,
  ...DATA_CHANGE_TOOL_NAMES,
  ...KNOWLEDGE_TOOL_NAMES,
  ...MEMORY_TOOL_NAMES,
  ...TRAVEL_TOOL_NAMES,
]));
const INTENT_TOOLS = {
  accounting: ACCOUNTING_TOOL_NAMES,
  draft_edit: DRAFT_EDIT_TOOL_NAMES,
  data_change: DATA_CHANGE_TOOL_NAMES,
  business_query: QUERY_TOOL_NAMES,
  knowledge: KNOWLEDGE_TOOL_NAMES,
  memory: MEMORY_TOOL_NAMES,
  travel: TRAVEL_TOOL_NAMES,
  general: [],
};
const sameSet = (left, right) => {
  const a = new Set(left), b = new Set(right);
  return a.size === b.size && [...a].every((item) => b.has(item));
};
const percent = (numerator, denominator) => denominator ? Number(((numerator / denominator) * 100).toFixed(1)) : 0;

const cases = fixture.routingCases;
assert.ok(cases.length >= 30 && cases.length <= 50, 'the curated evaluation set should contain 30-50 real-workflow cases');
assert.equal(new Set(cases.map((item) => item.id)).size, cases.length, 'evaluation case ids must be unique');
assert.ok(new Set(cases.map((item) => item.category)).size >= 8, 'evaluation cases should cover material, edit, query, knowledge and ambiguity categories');
assert.ok(cases.filter((item) => item.draftExpectation).length >= 2, 'the dataset must include material field expectations');
assert.equal(fixture.knowledge.queries.length, 10, 'the knowledge retrieval benchmark should contain ten queries');

const categoryCounts = {};
const rows = [];
for (const item of cases) {
  const input = item.input;
  const route = routeChatRequest({
    text: input.text,
    availableToolNames: ALL_TOOLS,
    hasMaterials: input.hasMaterials === true,
    materialAction: input.materialAction,
    forceMaterialDraft: input.forceMaterialDraft === true,
    travelEnabled: input.travelEnabled === true,
    activeDraft: input.activeDraft || null,
  });
  const expected = item.expected;
  const expectedIntents = expected.intents || [];
  const allowedIntents = [...new Set([...expectedIntents])];
  const availableTools = input.travelEnabled === true ? ALL_TOOLS : ALL_TOOLS.filter((name) => !TRAVEL_TOOL_NAMES.includes(name));
  // Round 9 keeps one concise hotel read-only tool visible whenever travel is
  // authorised, including general/business turns. This is visibility only;
  // supplier calls still require a model decision and permission.
  const discoveryTools = input.travelEnabled === true ? ['compare_travel_hotels'] : [];
  const expectedTools = expected.fallbackAll
    ? [...QUERY_TOOL_NAMES, ...KNOWLEDGE_TOOL_NAMES, 'get_active_draft', ...discoveryTools]
    : [...new Set([...allowedIntents.flatMap((intent) => INTENT_TOOLS[intent] || []), ...discoveryTools])];
  const checks = {
    intentsExact: sameSet(route.intents, expectedIntents),
    intentsCore: expectedIntents.every((intent) => route.intents.includes(intent)),
    intentsNoExtra: route.intents.every((intent) => allowedIntents.includes(intent)),
    toolsRequired: (expected.requiredTools || []).every((tool) => route.toolNames.includes(tool)),
    toolsNoExtra: route.toolNames.every((tool) => expectedTools.includes(tool)),
    includeMaterials: expected.includeMaterials === undefined || route.includeMaterials === expected.includeMaterials,
    includeActiveDraft: expected.includeActiveDraft === undefined || route.includeActiveDraft === expected.includeActiveDraft,
    fallbackAll: expected.fallbackAll === undefined || route.fallbackAll === expected.fallbackAll,
  };
  const pass = Object.values(checks).every(Boolean);
  categoryCounts[item.category] = (categoryCounts[item.category] || 0) + 1;
  rows.push({
    id: item.id,
    category: item.category,
    route,
    expected,
    checks,
    pass,
    toolCount: route.toolNames.length,
  });
}

const failures = rows.filter((row) => !row.pass);
if (failures.length) {
  console.log('Evaluation failures:');
  for (const row of failures) {
    console.log(JSON.stringify({
      id: row.id,
      predicted: { intents: row.route.intents, tools: row.route.toolNames },
      expected: {
        intents: row.expected.intents,
        requiredTools: row.expected.requiredTools || [],
        includeMaterials: row.expected.includeMaterials,
        includeActiveDraft: row.expected.includeActiveDraft,
        fallbackAll: row.expected.fallbackAll,
      },
      checks: row.checks,
    }));
  }
}

const routeMetrics = {
  caseCount: rows.length,
  categories: categoryCounts,
  routePassRate: percent(rows.filter((row) => row.pass).length, rows.length),
  exactIntentAccuracy: percent(rows.filter((row) => row.checks.intentsExact).length, rows.length),
  coreIntentRecall: percent(rows.filter((row) => row.checks.intentsCore).length, rows.length),
  intentNoExtraRate: percent(rows.filter((row) => row.checks.intentsNoExtra).length, rows.length),
  requiredToolRate: percent(rows.filter((row) => row.checks.toolsRequired).length, rows.length),
  toolBoundaryRate: percent(rows.filter((row) => row.checks.toolsNoExtra).length, rows.length),
  averageToolCount: Number((rows.reduce((sum, row) => sum + row.toolCount, 0) / rows.length).toFixed(2)),
  toolPoolSize: ALL_TOOLS.length,
  averageToolReduction: percent(ALL_TOOLS.length - rows.reduce((sum, row) => sum + row.toolCount, 0) / rows.length, ALL_TOOLS.length),
};

const docs = fixture.knowledge.documents;
const knowledgeRows = [];
for (const item of fixture.knowledge.queries) {
  const matches = rankKnowledgeRows(docs, item.query, { today: '2026-12-16', limit: 3 });
  const titles = matches.map((match) => match.title);
  const rank = titles.indexOf(item.expectedTitle) + 1;
  knowledgeRows.push({ id: item.id, query: item.query, expectedTitle: item.expectedTitle, titles, rank });
  assert.ok(!titles.includes('旧版入住政策'), `expired knowledge must not be returned for ${item.id}`);
}
const knowledgeMetrics = {
  queryCount: knowledgeRows.length,
  hitAt1: percent(knowledgeRows.filter((row) => row.rank === 1).length, knowledgeRows.length),
  hitAt3: percent(knowledgeRows.filter((row) => row.rank >= 1 && row.rank <= 3).length, knowledgeRows.length),
  mrr: Number((knowledgeRows.reduce((sum, row) => sum + (row.rank > 0 ? 1 / row.rank : 0), 0) / knowledgeRows.length).toFixed(3)),
  queries: knowledgeRows,
};

if (process.env.AI_EVAL_VERBOSE === '1') {
  console.log(JSON.stringify({ routeMetrics, knowledgeMetrics }, null, 2));
} else {
  console.log(`AI workbench eval: routes ${routeMetrics.routePassRate}% (${rows.length} cases, avg ${routeMetrics.averageToolCount}/${routeMetrics.toolPoolSize} tools), knowledge hit@1 ${knowledgeMetrics.hitAt1}% hit@3 ${knowledgeMetrics.hitAt3}%`);
}
assert.equal(failures.length, 0, `${failures.length} routing evaluation cases did not match their expected route`);
assert.equal(knowledgeMetrics.hitAt3, 100, 'the lexical knowledge benchmark should hit the expected title in the top three');
assert.ok(routeMetrics.averageToolReduction > 50, 'routing should materially reduce the number of available tools');

console.log('AI workbench evaluation tests passed');
