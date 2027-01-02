#!/usr/bin/env node
/**
 * Round 10 local offline replay.
 *
 * Usage:
 *   node --experimental-strip-types scripts/replay-travel-trace.mjs \
 *     --file output/trace-export.json [--role internal|customer|vip] \
 *     [--at 2027-01-02T00:00:00Z] [--output output/replay-result.json]
 *
 * Input is the JSON exported by the admin diagnostics page (or a saved replay
 * sample with the same { trace, channels, offers } shape). The command never
 * imports a supplier client, never reads credentials, never sends a network
 * request, and never writes orders, channel statistics, cache or hotel
 * profiles. Only reviewed/redacted samples with sample_allowed=true can be
 * replayed; otherwise the command exits non-zero and explains the missing
 * layer.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  buildOriginalResult,
  replayRequestFromTrace,
} from '../supabase/functions/admin-travel-diagnostics/handler.ts';
import { replayTravelComparison } from '../supabase/functions/ai-accounting/travel-diagnostics.ts';

function arg(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const file = arg('--file');
if (!file) {
  console.error('用法：node --experimental-strip-types scripts/replay-travel-trace.mjs --file <导出JSON> [--role internal|customer|vip] [--at ISO] [--output 结果JSON]');
  process.exit(2);
}
const raw = JSON.parse(await readFile(resolve(file), 'utf8'));
const payload = raw?.data && raw.data.trace ? raw.data : raw;
const trace = payload.trace;
if (!trace || !trace.trace_id) {
  console.error('输入文件缺少 trace 对象。请使用管理员“导出 JSON”的输出。');
  process.exit(2);
}
if (trace.sample_allowed !== true || !trace.samples || typeof trace.samples !== 'object' || !Object.keys(trace.samples).length) {
  console.error(`查询 ${trace.trace_id} 没有可重放的脱敏样本（${trace.sample_storage || 'unknown'}）。只能查看原记录，不能重放到解析层；不会自动回源供应商。`);
  process.exit(3);
}
const views = trace.config_snapshot?.effective_views;
if (!Array.isArray(views) || !views.length) {
  console.error(`查询 ${trace.trace_id} 缺少有效配置快照，无法安全重放。`);
  process.exit(3);
}
const role = String(arg('--role', '')).toLowerCase();
const permission = trace.permission_snapshot || {};
const customerView = role ? role !== 'internal' : permission.customer_view === true;
const customerPointsView = role ? role === 'vip' : permission.customer_points_view === true;
const fixedAt = arg('--at', String(trace.completed_at || trace.started_at || ''));
const fixedNow = new Date(fixedAt);
if (Number.isNaN(fixedNow.getTime())) {
  console.error(`重放时间无效：${fixedAt}`);
  process.exit(2);
}
const original = buildOriginalResult(trace, payload.channels || [], payload.offers || []);
const selectedChannelIds = Array.isArray(trace.decision?.effective_selected_channels)
  ? trace.decision.effective_selected_channels.map(item => String(item.channel_id || '')).filter(Boolean)
  : undefined;
try {
  const replay = await replayTravelComparison({
    query: replayRequestFromTrace(trace),
    customerView,
    customerPointsView,
    views,
    currencyRates: trace.config_snapshot?.currency_rates || undefined,
    samples: trace.samples,
    fixedNow,
    traceId: trace.trace_id,
    original,
    settingsReady: trace.config_snapshot?.settings_ready !== false,
    ...(selectedChannelIds ? { selectedChannelIds } : {}),
  });
  const output = {
    trace_id: trace.trace_id,
    replayed_at: fixedNow.toISOString(),
    role: customerView ? (customerPointsView ? 'vip' : 'customer') : 'internal',
    offline: true,
    external_requests: 0,
    limitations: replay.limitations,
    diff: replay.diff,
    result: replay.result,
  };
  const text = JSON.stringify(output, null, 2);
  const outputFile = arg('--output');
  if (outputFile) await writeFile(resolve(outputFile), text, 'utf8');
  console.log(JSON.stringify({
    trace_id: trace.trace_id,
    replayed_at: output.replayed_at,
    role: output.role,
    external_requests: 0,
    limitations: replay.limitations,
    summary: replay.diff.summary,
    ...(outputFile ? { output: outputFile } : {}),
  }, null, 2));
} catch (error) {
  console.error(`离线重放失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
