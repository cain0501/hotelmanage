import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isMaterialOrderDraftRequest,
  MATERIAL_ORDER_DRAFT_ACTION,
  rewriteDraftSaveClaim,
} from '../supabase/functions/ai-accounting/material-intent.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
const htmlSource = await readFile(resolve(root, 'public/index.html'), 'utf8');
const functionSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');

assert.equal(isMaterialOrderDraftRequest('请根据已上传的订单材料生成订单草稿，销售字段保持留空。', 1, ''), true, 'explicit material order wording must request a draft');
assert.equal(isMaterialOrderDraftRequest('帮我根据材料建单', 2, ''), true, 'material order intent must request a draft');
assert.equal(isMaterialOrderDraftRequest('本月酒店业务赚了多少钱？', 1, ''), false, 'business queries must not force a material draft');
assert.equal(isMaterialOrderDraftRequest('材料里的订单号是什么？', 1, ''), false, 'material questions must not force a draft');
assert.equal(isMaterialOrderDraftRequest('帮我读取材料，不要建单', 1, ''), false, 'explicit read-only intent must not force a draft');
assert.equal(isMaterialOrderDraftRequest('请生成订单草稿', 0, MATERIAL_ORDER_DRAFT_ACTION), false, 'no material means no material draft');
assert.equal(isMaterialOrderDraftRequest('请生成订单草稿', 1, MATERIAL_ORDER_DRAFT_ACTION), true, 'explicit action must force a draft with material');
assert.equal(isMaterialOrderDraftRequest('不要建单，只分析', 1, MATERIAL_ORDER_DRAFT_ACTION), true, 'the explicit material action wins when the user clicks it');

const rewritten = rewriteDraftSaveClaim('已整理字段，确认后我再提交保存。');
assert.match(rewritten, /填入对应表单/, 'draft wording must point to the fill-form action');
assert.doesNotMatch(rewritten, /我再提交保存/, 'draft wording must not claim the model will save');
assert.equal(rewriteDraftSaveClaim('草稿不会自动保存，请核对后填入表单。'), '草稿不会自动保存，请核对后填入表单。', 'correct draft wording must remain unchanged');

assert.match(functionSource, /from '\.\/material-intent\.ts'/, 'AI function must use the tested material-intent helper');
assert.match(functionSource, /const forceMaterialDraft = isMaterialOrderDraftRequest/, 'chat request must compute the forced material draft flag');
assert.match(functionSource, /if \(!draft && forceMaterialDraft\)/, 'chat must backfill a missing material draft');
assert.match(functionSource, /extractMaterialOrderDraft\(/, 'a dedicated fallback extractor must exist');
assert.match(functionSource, /draft_source: 'material_fallback'/, 'fallback drafts must identify their source');
assert.match(functionSource, /if \(guestNames\) order\.guest_names = guestNames;/, 'labelled-text normalization must not wipe a guest name extracted from a material');
assert.match(functionSource, /最终由你手动保存/, 'assistant instructions must state that saving is manual');
assert.match(functionSource, /材料建单强制规则/, 'fallback extraction must carry a focused material-order instruction');
assert.doesNotMatch(functionSource, /function parseAiAccounting\(/, 'legacy AI entry points must be removed');

assert.match(appSource, /function clearAssistantMaterialContext\(/, 'front-end must centralize material context cleanup');
assert.match(appSource, /id="?generateMaterialDraft"?|generateMaterialDraft'\)\?\.addEventListener|generateMaterialDraft'\)\?addEventListener/, 'front-end must expose the material draft action');
assert.match(appSource, /material_action:materialAction\|\|undefined/, 'chat request must send the material action');
assert.match(appSource, /assistantMaterials=\[\];renderAssistantMaterials\(\)/, 'new/clear/switch conversation paths must reset materials');
assert.doesNotMatch(appSource, /function parseAiAccounting\(/, 'legacy accounting entry must be removed');
assert.doesNotMatch(appSource, /function runAssistantChatLegacy\(/, 'legacy chat entry must be removed');
assert.doesNotMatch(appSource, /function renderGeneralAssistant\(/, 'legacy general-answer renderer must be removed');

assert.match(htmlSource, /id="generateMaterialDraft"/, 'the material panel must have a draft action button');
assert.match(htmlSource, /草稿不会自动写入或保存/, 'the draft panel must state that nothing is saved automatically');
assert.match(htmlSource, /最终由你手动保存/, 'the draft panel must state that saving is manual');

{
  const start = functionSource.indexOf('function escapeRegex');
  const end = functionSource.indexOf('\nconst materialEmailPattern', start);
  assert.notEqual(start, -1, 'the labelled-text normalizer helper block must remain discoverable');
  assert.notEqual(end, -1, 'the labelled-text normalizer helper block boundary must remain discoverable');
  const extracted = `${functionSource.slice(start, end)}\nexport { normalizeAccountingDraftFromText };`;
  const module = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(extracted)).toString('base64')}`);
  const kept = module.normalizeAccountingDraftFromText(
    { intent: 'order', order: { type: 'hotel', guest_names: '张先生' } },
    '请根据材料生成订单草稿',
  );
  assert.equal(kept.order.guest_names, '张先生', 'a material-extracted guest name must survive labelled-text normalization');
  const labelled = module.normalizeAccountingDraftFromText(
    { intent: 'order', order: { guest_names: '旧名字' } },
    '入住人：新名字',
  );
  assert.equal(labelled.order.guest_names, '新名字', 'an explicit labelled guest name must still override the model value');
}

console.log('Material draft regression tests passed');
