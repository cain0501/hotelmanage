import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregateMaterialScores, scoreMaterialDraft } from './ai-material-eval-lib.mjs';

const DEFAULT_SUPABASE_URL = 'https://onomizgpzhqrmiuqeikf.supabase.co';

export async function runMaterialEvaluation({ cases, accessToken, supabaseUrl, fetchImpl = fetch, timeoutMs = 120000 }) {
  if (!accessToken) throw new Error('EVAL_ACCESS_TOKEN is required');
  const selected = (cases || []).filter((item) => item.draftExpectation && item.input?.materials?.length);
  if (!selected.length) throw new Error('no material cases with draft expectations were found');
  const baseUrl = String(supabaseUrl || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/functions/v1/ai-accounting`;
  const runs = [];
  for (const item of selected) {
    const input = item.input;
    const body = {
      mode: 'chat',
      text: input.text,
      conversation_id: null,
      materials: input.materials,
    };
    if (input.materialAction) body.material_action = input.materialAction;
    const started = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      const elapsedMs = Date.now() - started;
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        runs.push({
          id: item.id,
          status: 'http_error',
          httpStatus: response.status,
          elapsedMs,
          error: detail.slice(0, 500),
          score: null,
        });
        continue;
      }
      const payload = await response.json();
      const data = payload?.data || {};
      const order = data?.draft?.order;
      if (!order || typeof order !== 'object') {
        runs.push({
          id: item.id,
          status: 'no_draft',
          elapsedMs,
          route: data?.chat_route || null,
          toolCalls: Array.isArray(payload?.tool_calls) ? payload.tool_calls.map((call) => call?.name).filter(Boolean) : [],
          error: 'the function returned no draft.order',
          score: null,
        });
        continue;
      }
      const score = scoreMaterialDraft(order, item.draftExpectation);
      runs.push({
        id: item.id,
        status: 'ok',
        elapsedMs,
        route: data?.chat_route || null,
        routeAccounting: Array.isArray(data?.chat_route?.intents) && data.chat_route.intents.includes('accounting'),
        usedDraftAccounting: Array.isArray(payload?.tool_calls) && payload.tool_calls.some((call) => call?.name === 'draft_accounting'),
        toolCalls: Array.isArray(payload?.tool_calls) ? payload.tool_calls.map((call) => call?.name).filter(Boolean) : [],
        score,
      });
    } catch (error) {
      runs.push({
        id: item.id,
        status: 'failed',
        elapsedMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
        score: null,
      });
    }
  }
  const aggregate = aggregateMaterialScores(runs);
  const scoredRuns = runs.filter((run) => run.score);
  const averageElapsedMs = runs.length ? runs.reduce((sum, run) => sum + Number(run.elapsedMs || 0), 0) / runs.length : 0;
  const averageScoredElapsedMs = scoredRuns.length ? scoredRuns.reduce((sum, run) => sum + Number(run.elapsedMs || 0), 0) / scoredRuns.length : 0;
  return {
    endpoint,
    ...aggregate,
    routeAccountingAccuracy: scoredRuns.length ? scoredRuns.filter((run) => run.routeAccounting).length / scoredRuns.length : 0,
    averageResponseMs: Number(averageElapsedMs.toFixed(0)),
    averageScoredResponseMs: Number(averageScoredElapsedMs.toFixed(0)),
    runs,
  };
}

async function main() {
  const accessToken = process.env.EVAL_ACCESS_TOKEN;
  if (!accessToken) {
    console.error('缺少 EVAL_ACCESS_TOKEN。请从已登录的工作台获取当前用户 access token，并只在本地环境变量中使用；不要提交到仓库。');
    process.exitCode = 1;
    return;
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const fixture = JSON.parse(await readFile(resolve(root, 'tests/fixtures/ai-workbench-eval-cases.json'), 'utf8'));
  const result = await runMaterialEvaluation({
    cases: fixture.routingCases,
    accessToken,
    supabaseUrl: process.env.EVAL_SUPABASE_URL || DEFAULT_SUPABASE_URL,
  });
  console.log(JSON.stringify(result, null, 2));
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  await main();
}
