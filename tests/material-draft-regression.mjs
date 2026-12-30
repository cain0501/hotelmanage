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
const materialIntentSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/material-intent.ts'), 'utf8');
const routingSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/chat-routing.ts'), 'utf8');

assert.equal(isMaterialOrderDraftRequest('请根据已上传的订单材料生成订单草稿，销售字段保持留空。', 1, ''), true, 'explicit material order wording must request a draft');
assert.equal(isMaterialOrderDraftRequest('帮我根据材料建单', 2, ''), true, 'material order intent must request a draft');
assert.equal(isMaterialOrderDraftRequest('本月酒店业务赚了多少钱？', 1, ''), false, 'business queries must not force a material draft');
assert.equal(isMaterialOrderDraftRequest('材料里的订单号是什么？', 1, ''), false, 'material questions must not force a draft');
assert.equal(isMaterialOrderDraftRequest('帮我读取材料，不要建单', 1, ''), false, 'explicit read-only intent must not force a draft');
assert.equal(isMaterialOrderDraftRequest('不要生成草稿', 1, ''), false, 'explicit refusal wording must not force a material draft');
assert.equal(isMaterialOrderDraftRequest('新增订单前先查重', 1, ''), false, 'a duplicate-check precondition must not force a material draft');
assert.equal(isMaterialOrderDraftRequest('请生成订单草稿', 0, MATERIAL_ORDER_DRAFT_ACTION), false, 'no material means no material draft');
assert.equal(isMaterialOrderDraftRequest('请生成订单草稿', 1, MATERIAL_ORDER_DRAFT_ACTION), true, 'explicit action must force a draft with material');
assert.equal(isMaterialOrderDraftRequest('不要建单，只分析', 1, MATERIAL_ORDER_DRAFT_ACTION), false, 'the shared read-only decision also overrides an explicit material action');
const fieldSheetWithReadOnlyValues = `入住酒店：只读测试酒店
入住日期：2027-01-04
离店日期：2027-01-10
入住房型：双卧套房
备注：只读，仅分析`;
assert.equal(isMaterialOrderDraftRequest(`请生成订单草稿\n${fieldSheetWithReadOnlyValues}`, 1, ''), true, 'hotel-name/remark values in a pasted sheet must not become read-only user commands');
assert.equal(isMaterialOrderDraftRequest(`只读\n${fieldSheetWithReadOnlyValues}`, 1, ''), false, 'a real read-only directive outside the field sheet must still block material drafting');

const rewritten = rewriteDraftSaveClaim('已整理字段，确认后我再提交保存。');
assert.match(rewritten, /填入对应表单/, 'draft wording must point to the fill-form action');
assert.doesNotMatch(rewritten, /我再提交保存/, 'draft wording must not claim the model will save');
assert.equal(rewriteDraftSaveClaim('草稿不会自动保存，请核对后填入表单。'), '草稿不会自动保存，请核对后填入表单。', 'correct draft wording must remain unchanged');

assert.match(functionSource, /from '\.\/material-intent\.ts'/, 'AI function must use the tested material-intent helper');
assert.match(functionSource, /const forceMaterialDraft = isMaterialOrderDraftRequest/, 'chat request must compute the forced material draft flag');
assert.match(functionSource, /if \(!draft && forceMaterialDraft && !route\.writeBlocked\)/, 'chat must backfill a missing material draft only when the read-only decision allows it');
assert.match(functionSource, /route\.writeBlocked && DRAFT_WRITE_TOOL_NAMES\.includes\(toolName\)/, 'write tools must be rejected at dispatch when the route forbids writes');
assert.match(materialIntentSource, /resolveReadOnlyIntent/, 'material intent must consume the shared read-only decision');
assert.doesNotMatch(materialIntentSource, /READ_ONLY_REQUEST_PATTERN/, 'material intent must not maintain a second read-only expression list');
assert.match(routingSource, /resolveReadOnlyIntent/, 'ordinary chat routing must consume the same shared read-only decision');
assert.doesNotMatch(routingSource, /const (?:NO_WRITE_QUERY|PRECONDITION_CHECK|DUPLICATE_QUERY|READ_ONLY_REQUEST_PATTERN)/, 'ordinary chat routing must not keep parallel read-only regex rules');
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

  const firstOrder = module.normalizeAccountingDraftFromText(
    { intent: 'order', order: { type: 'hotel' } },
    `预定日期：12月15
入住酒店：广州瑰丽酒店
入住日期：12.17-12.18一晚
入住房型：广州塔景尊贵客房/双早
预定姓名：蓝安琪
成本3600，卖价3700
确认号：9731659`,
  );
  assert.equal(firstOrder.order.supplier, '广州瑰丽酒店');
  assert.ok(firstOrder.order.order_date.endsWith('-12-15'));
  assert.ok(firstOrder.order.service_date.endsWith('-12-17'));
  assert.ok(firstOrder.order.check_out_date.endsWith('-12-18'));
  assert.equal(firstOrder.order.nights, 1);
  assert.equal(firstOrder.order.product, '广州塔景尊贵客房');
  assert.equal(firstOrder.order.meal_plan, '双早');
  assert.equal(firstOrder.order.guest_names, '蓝安琪');
  assert.equal(firstOrder.order.confirmation, '9731659');
  assert.equal(firstOrder.order.cost, 3600);
  assert.equal(firstOrder.order.gmv, 3700);

  const pastedOrder = module.normalizeAccountingDraftFromText(
    { intent: 'order', order: { type: 'hotel' } },
    `入住酒店：示例府邸
预定日期：2026年12月29日
入住日期：2027年1月4日
离店日期：2027年1月10日
入住房型：开放式江景公寓
间数：3
餐型：单早
入住人：甲、乙、丙
取消政策：不可取消
GMV / 售价：24300
成本金额：22667
供应商 / 平台已付金额：22667
客户已收金额：24300
结算模式：我方代付
开票状态：未开票`,
    '2026-12-30',
  );
  assert.equal(pastedOrder.order.supplier, '示例府邸');
  assert.equal(pastedOrder.order.order_date, '2026-12-29');
  assert.equal(pastedOrder.order.service_date, '2027-01-04');
  assert.equal(pastedOrder.order.check_out_date, '2027-01-10');
  assert.equal(pastedOrder.order.nights, 6);
  assert.equal(pastedOrder.order.rooms, 3, '间数 must be parsed independently');
  assert.equal(pastedOrder.order.guest_names, '甲、乙、丙');
  assert.equal(pastedOrder.order.gmv, 24300, 'GMV is the stated order total, not rooms × nights × nightly rate');
  assert.equal(pastedOrder.order.cost, 22667);
  assert.equal(pastedOrder.order.supplier_paid, 22667);
  assert.equal(pastedOrder.order.received, 24300);
  assert.equal(pastedOrder.order.customer_payment_status, 'unknown', 'an explicit received amount without a payment-status label must not invent a status');
  assert.equal(pastedOrder.order.payment_status, 'unknown');
  assert.equal(pastedOrder.order.settlement_mode, 'agency_pay');
  assert.equal(pastedOrder.order.cancel_policy, 'non_refundable');
  assert.equal(pastedOrder.order.invoice_status, 'unissued');

  const followup = module.normalizeAccountingDraftFromText(
    { intent: 'order', order: { type: 'hotel' } },
    `1. “入住人：蓝安琪”，预定人：域见
2. 客户付款状态：已付、供应商/平台付款状态：已付。
3. 订单渠道（同行）、预定平台（如酒店官网/供应商直付）。
4. 订单状态（是否已确认）：已确认、取消政策：不可取消
5. 是否开票及开票公司（未开票）。
6. 入住人数：2`,
  );
  assert.equal(followup.order.guest_names, '蓝安琪');
  assert.equal(followup.order.booker, '域见');
  assert.equal(followup.order.customer_payment_status, 'paid');
  assert.equal(followup.order.supplier_payment_status, 'paid');
  assert.equal(followup.order.channel, 'booking_desk');
  assert.equal(followup.order.payment_platform, '酒店官网/供应商直付');
  assert.equal(followup.order.status, 'confirmed');
  assert.equal(followup.order.cancel_policy, 'non_refundable');
  assert.equal(followup.order.invoice_status, 'unissued');
  assert.equal(followup.order.guest_count, 2);
}

console.log('Material draft regression tests passed');
