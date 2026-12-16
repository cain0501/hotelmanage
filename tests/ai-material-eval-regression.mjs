import assert from 'node:assert/strict';
import { aggregateMaterialScores, isBlankValue, isMissingValue, scoreMaterialDraft } from '../scripts/ai-material-eval-lib.mjs';
import { runMaterialEvaluation } from '../scripts/ai-material-eval.mjs';

const expectation = {
  present: { supplier: '厦门示例酒店', rooms: 1 },
  blank: ['customer', 'gmv'],
  missing: ['confirmation'],
};

{
  const score = scoreMaterialDraft({ supplier: '厦门示例酒店', rooms: '1', customer: '', gmv: 0 }, expectation);
  assert.equal(score.fieldAccuracy, 1);
  assert.equal(score.presentAccuracy, 1);
  assert.equal(score.blankAccuracy, 1);
  assert.equal(score.missingAccuracy, 1);
  assert.equal(score.allBlankFieldsClean, true);
  assert.equal(isBlankValue(undefined), true);
  assert.equal(isBlankValue(''), true);
  assert.equal(isBlankValue(0), true);
  assert.equal(isBlankValue('unknown'), false);
  assert.equal(isMissingValue(''), true);
  assert.equal(isMissingValue('C-1'), false);
}

{
  const score = scoreMaterialDraft({ supplier: '别的酒店', rooms: 1, customer: '客户甲', gmv: 100, confirmation: 'C-1' }, expectation);
  assert.equal(score.fieldAccuracy, 0.2);
  assert.equal(score.allBlankFieldsClean, false);
  assert.equal(score.checks.filter((check) => !check.passed).length, 4);
  const aggregate = aggregateMaterialScores([
    { score },
    { score: scoreMaterialDraft({ supplier: '厦门示例酒店', rooms: 1, customer: '', gmv: 0 }, expectation) },
  ]);
  assert.equal(aggregate.caseCount, 2);
  assert.equal(aggregate.successful, 2);
  assert.equal(aggregate.totalChecks, 10);
  assert.equal(aggregate.allBlankFieldsClean, false);
}

{
  const caseItem = {
    id: 'material-test',
    input: {
      text: '请根据材料生成订单草稿',
      materials: [{ name: 'test.pdf', pages: 1, text: '示例材料' }],
    },
    draftExpectation: expectation,
  };
  let request;
  const fakeFetch = async (url, init) => {
    request = { url, init, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          draft: { order: { supplier: '厦门示例酒店', rooms: 1, customer: '', gmv: 0 } },
          chat_route: { intents: ['accounting'], tools: ['draft_accounting', 'get_order_detail'] },
        },
        tool_calls: [{ name: 'draft_accounting' }],
      }),
    };
  };
  const result = await runMaterialEvaluation({
    cases: [caseItem],
    accessToken: 'test-token',
    supabaseUrl: 'https://example.test/',
    fetchImpl: fakeFetch,
  });
  assert.equal(request.url, 'https://example.test/functions/v1/ai-accounting');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.headers.Authorization, 'Bearer test-token');
  assert.equal(request.body.mode, 'chat');
  assert.equal(request.body.conversation_id, null);
  assert.equal(request.body.materials.length, 1);
  assert.equal(result.caseCount, 1);
  assert.equal(result.successful, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.fieldAccuracy, 1);
  assert.equal(result.routeAccountingAccuracy, 1);
  assert.equal(result.runs[0].usedDraftAccounting, true);
  assert.equal(result.runs[0].status, 'ok');
  assert.ok(result.averageResponseMs >= 0);
}

{
  const missingDraftFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ data: { chat_route: { intents: ['accounting'], tools: [] } }, tool_calls: [] }),
  });
  const result = await runMaterialEvaluation({
    cases: [{ id: 'material-no-draft', input: { text: '建单', materials: [{ name: 'x.pdf', pages: 1, text: 'x' }] }, draftExpectation: expectation }],
    accessToken: 'test-token',
    supabaseUrl: 'https://example.test',
    fetchImpl: missingDraftFetch,
  });
  assert.equal(result.successful, 0);
  assert.equal(result.failed, 1);
  assert.equal(result.runs[0].status, 'no_draft');
  assert.equal(result.fieldAccuracy, 0);
  assert.equal(result.allBlankFieldsClean, false);
}

await assert.rejects(
  () => runMaterialEvaluation({ cases: [], accessToken: '', supabaseUrl: 'https://example.test' }),
  /EVAL_ACCESS_TOKEN is required/,
);

console.log('AI material live-evaluation regression tests passed');
