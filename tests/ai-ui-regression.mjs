import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = (await readFile(resolve(root, 'public/app.js'), 'utf8')).replace(/\r\n/g, '\n');
const indexSource = await readFile(resolve(root, 'public/index.html'), 'utf8');
assert.match(source, /function linkifyAssistantText\(value(?:,inline=false)?\)\{/, 'assistant answers must turn raw booking URLs into links');
assert.match(source, /linkifyAssistantText\(message\.content\|\|analysis\.answer/, 'analysis answers must use the safe link renderer');
assert.match(source, /linkifyAssistantText\((?:message\.content\|\|''|content)\)/, 'assistant answers must use the safe link renderer');
assert.match(indexSource, /\.assistant-message p a\{/, 'booking links need readable link styling');
assert.match(source, /if\(Array\.isArray\(data\.travel_results\)&&data\.travel_results\.length\)assistantMessageMetadata\.travel_results=data\.travel_results/, 'assistant messages must persist non-empty structured travel results');
assert.doesNotMatch(source, /travel_results:data\.travel_results\|\|\[\]/, 'ordinary answers must not persist an empty travel_results key');
assert.match(source, /function renderAssistantTravelResults\(/, 'the workbench must render structured travel cards');
assert.match(source, /function bindAssistantTravelImages\(/, 'travel card images must degrade to a fallback on load errors');
assert.match(source, /assistant-has-travel/, 'messages with travel cards need the wide card layout');
assert.match(indexSource, /\.travel-card\{/, 'travel card styling must exist');
assert.match(indexSource, /\.assistant-message\.assistant\.assistant-has-travel(?:,|{)/, 'messages with travel cards need the wide layout rule');
assert.match(indexSource, /\.ai-entry-panel>\.assistant-toolbar,\.ai-entry-panel>\.assistant-history\{order:1\}/, 'the conversation toolbar must sit below the workspace title');
assert.match(source, /aiChangeTargetFields=\{channel:'channel'/, 'AI change targets must expose order channel');
assert.match(source, /function internalTravelChannelText\(value,metadata\)\{/, 'admin internal travel summaries need the real channel-name mapping');
assert.match(source, /item\.customer_pricing!==true/, 'real channel names must only be mapped for internal travel results');
assert.doesNotMatch(indexSource, /道旅|RollingGo/, 'user-facing page copy must not expose the upstream travel brand');
assert.match(source, /奢隐参考/, 'travel cards must use the public luxury brand');
assert.match(source, /aiChangeTargetLabels=\{channel:'订单渠道'/, 'AI change labels must expose order channel');
assert.doesNotMatch(indexSource, /id="upstreamName"/, 'upstream input should be removed from the order form');
assert.doesNotMatch(source, /byId\('upstreamName'\)/, 'removed upstream input must not be accessed by the form code');
assert.match(source, /upstreamName:existing\?\.upstreamName\|\|''/, 'editing an old order must preserve its upstream value');
const helperStart = source.indexOf('function aiValue');
const helperEnd = source.indexOf('function renderAiDraft', helperStart);
assert.notEqual(helperStart, -1, 'AI draft normalization helpers must exist');
assert.notEqual(helperEnd, -1, 'AI draft normalization helper boundary must remain discoverable');
const helpers = vm.runInNewContext(`${source.slice(helperStart, helperEnd)};({ aiSettlementMode, aiCommissionStatus, aiPaymentStatus, aiOrderStatus, aiInvoiceStatus, aiCancelPolicy, aiChannel, aiSplitMealPlan, resolveMaterialOrderMatch })`);
assert.equal(helpers.aiSettlementMode({ settlement_mode: 'guest_pay_commission' }), 'guest_pay_commission');
assert.equal(helpers.aiSettlementMode({ commission_expected: 132.21, commission_platform: '游虾' }), 'guest_pay_commission', 'commission fields should imply guest-pay settlement');
assert.equal(helpers.aiSettlementMode({ gmv: 1926.98, cost: 1800 }), 'agency_pay');
assert.equal(helpers.aiCommissionStatus({ commission_expected: 132.21, commission_received: 0 }), 'pending');
assert.equal(helpers.aiCommissionStatus({ commission_expected: 132.21, commission_received: 132.21 }), 'received');
assert.equal(helpers.aiPaymentStatus('已付款'), 'paid');
assert.equal(helpers.aiPaymentStatus('已收款'), 'paid');
assert.equal(helpers.aiPaymentStatus('未付款'), 'unpaid');
assert.equal(helpers.aiPaymentStatus('部分收款'), 'partial');
assert.equal(helpers.aiPaymentStatus(''), 'unknown');
assert.equal(helpers.aiOrderStatus('已确认'), 'confirmed');
assert.equal(helpers.aiInvoiceStatus('未开票'), 'unissued');
assert.equal(helpers.aiInvoiceStatus('无发票'), 'no_invoice');
assert.equal(helpers.aiCancelPolicy('不可取消'), 'non_refundable');
assert.equal(helpers.aiChannel('同行'), 'booking_desk');
const splitMeal = helpers.aiSplitMealPlan('海景大床房双早');
assert.equal(splitMeal.product, '海景大床房');
assert.equal(splitMeal.mealPlan, '双早');
assert.match(source, /byId\('customer'\)\.value=customer\|\|guest/, 'guest-only orders should reuse guest as customer');
assert.match(source, /guestNamesDifferent'\)\.checked=Boolean\(customer&&guest&&customer!==guest\)/, 'same customer and guest should not be marked different');
assert.match(source, /const data=aiDraft\?\.data\|\|aiDraft\|\|\{},order=data\.order\|\|\{};\n  fillFromAiDraftWithExplicitLabels/, 'AI draft fields must be captured before clearing the draft preview');
assert.match(source, /assistantMaterialPayload\(\)\.length>0&&Boolean\(guestNames/, 'regular text orders must not use material-only blanking rules');
const existingOrders = [
  { id: 'order-platform', orderCode: 'ORD-001', type: 'hotel', platformOrderNo: 'S228007514940', confirmation: 'C-001', supplier: '厦门W酒店', serviceDate: '2026-11-10', guestNames: '谭作明', location: '厦门', upstreamName: '道旅' },
  { id: 'order-extension', orderCode: 'ORD-002', type: 'hotel', platformOrderNo: '', confirmation: 'C-001', supplier: '厦门W酒店', serviceDate: '2026-11-11', guestNames: '谭作明', location: '厦门' },
];
const platformMatch = helpers.resolveMaterialOrderMatch({ type: 'hotel', platform_order_no: 'S228007514940', service_date: '2026-11-10' }, existingOrders);
assert.equal(platformMatch.status, 'matched', 'material with an exact platform order number should update the existing order');
assert.equal(platformMatch.order.id, 'order-platform');
const extensionMatch = helpers.resolveMaterialOrderMatch({ type: 'hotel', confirmation: 'C-001', supplier: '厦门W酒店', service_date: '2026-11-12' }, existingOrders);
assert.equal(extensionMatch.status, 'ambiguous', 'same confirmation across different dates must not be auto-merged');
const roomCardMatch = helpers.resolveMaterialOrderMatch({ type: 'hotel', supplier: '厦门W酒店', location: '厦门', service_date: '2026-11-10', guest_names: '谭作明', upstream_name: '道旅' }, existingOrders);
assert.equal(roomCardMatch.status, 'matched', 'room-card material should use the hotel, date, guest and upstream fingerprint');
const newMatch = helpers.resolveMaterialOrderMatch({ type: 'hotel', platform_order_no: 'NEW-1', confirmation: 'NEW-C', service_date: '2026-12-01', supplier: '广州瑰丽' }, existingOrders);
assert.equal(newMatch.status, 'new', 'unmatched material should remain a new order');
const comparisonStart = source.indexOf('function normalizedOrderMatchValue');
const comparisonEnd = source.indexOf('function renderAiDraftMatchTable', comparisonStart);
assert.notEqual(comparisonStart, -1, 'material comparison helpers must exist');
assert.notEqual(comparisonEnd, -1, 'material comparison helper boundary must remain discoverable');
const comparisonHelpers = vm.runInNewContext(`${source.slice(comparisonStart, comparisonEnd)};({ materialComparison })`);
const comparison = comparisonHelpers.materialComparison(existingOrders[0], { platform_order_no: 'S228007514940', supplier: '新酒店名', service_date: '2026-11-10' });
assert.equal(comparison.find(item => item.key === 'supplier')?.changed, true, 'changed material fields must be marked for review');
assert.equal(comparison.find(item => item.key === 'platform_order_no')?.changed, false, 'unchanged material fields must not be selected as changes');
assert.match(source, /data-ai-material-field/, 'matched material must render field-level update checkboxes');
assert.match(source, /填入选中字段/, 'matched material must use an explicit selected-fields action');
assert.match(source, /byId\('settlementMode'\)\.value=mode/, 'AI fill must apply settlement mode');
assert.match(source, /byId\('commissionExpected'\)\.value=mode==='guest_pay_commission'/, 'AI fill must apply expected commission');
assert.match(source, /byId\('commissionStatus'\)\.value=mode==='guest_pay_commission'/, 'AI fill must apply commission status');
assert.match(source, /byId\('received'\)\.value=/, 'AI fill must apply customer received amount');
assert.match(source, /customer_payment_status/, 'AI fill must prefer explicit customer payment status');
assert.match(source, /byId\('supplierPaymentStatus'\)\.value=/, 'AI fill must apply supplier payment status');
assert.match(source, /supplierPaidValue>=supplierCost\?'paid':'partial'/, 'AI fill must infer supplier status from paid amount when the draft omits it');
assert.match(source, /byId\('platformOrderNo'\)\.value=aiValue\(order\.platform_order_no\)/, 'AI fill must apply platform order number separately');
assert.match(source, /byId\('guestCount'\)\.value=order\.guest_count/, 'AI fill must apply guest count');
assert.match(source, /byId\('mealPlan'\)\.value=aiValue\(order\.meal_plan\)/, 'AI fill must apply meal plan');
assert.match(source, /byId\('checkOutDate'\)\.value=aiValue\(order\.check_out_date\)/, 'AI fill must apply checkout date');
assert.match(source, /fillMatchedMaterialDraft\(aiDraftMatch\.order,data\.order\|\|\{\}\)/, 'matched material must open the existing order instead of creating a duplicate');
assert.match(source, /aiDraftExistingOrder/, 'ambiguous material matches must require an explicit order choice');
assert.match(source, /function cleanMaterialText\(value\)/, 'browser must clean sensitive text before sending PDF material');
assert.match(source, /function extractPdfMaterial\(file\)/, 'browser must extract PDF text locally');
assert.match(source, /vendor\/pdfjs\/pdf\.min\.mjs/, 'PDF.js must be self-hosted');
const materialStart = source.indexOf('const materialEmailPattern');
const materialEnd = source.indexOf('function renderAssistantMaterials', materialStart);
assert.notEqual(materialStart, -1, 'material privacy helpers must exist');
const materialHelpers = vm.runInNewContext(`${source.slice(materialStart, materialEnd)};({ cleanMaterialText })`);
const cleanedMaterial = materialHelpers.cleanMaterialText('酒店电话 020-88888888，手机 13812345678，邮箱 test@example.com');
assert.equal(cleanedMaterial.text.includes('020-88888888'), false, 'PDF text must remove landline numbers');
assert.equal(cleanedMaterial.text.includes('13812345678'), false, 'PDF text must remove mobile numbers');
assert.equal(cleanedMaterial.text.includes('test@example.com'), false, 'PDF text must remove email addresses');

const start = source.indexOf('function clearAiDraftPreview');
const end = source.indexOf('\nfunction fillFromAiDraft', start);
assert.notEqual(start, -1, 'clearAiDraftPreview must exist');
assert.notEqual(end, -1, 'clearAiDraftPreview boundary must remain discoverable');

const elements = {
  aiDraftPanel: { hidden: false, innerHTML: '<static-draft-controls />' },
  analysisResult: { hidden: false },
  aiAccountingStatus: { textContent: '', className: '' },
};
const context = {
  aiDraft: { data: { intent: 'order' } },
  byId: id => elements[id] || null,
  clearPendingAction: () => {},
};
vm.runInNewContext(`${source.slice(start, end)};clearAiDraftPreview`, context);

context.clearAiDraftPreview('已填入表单，请核对后保存。');
assert.equal(elements.aiDraftPanel.hidden, true, 'draft panel should be hidden after filling');
assert.equal(elements.aiDraftPanel.innerHTML, '<static-draft-controls />', 'draft controls must remain mounted for the next AI draft');
assert.equal(elements.analysisResult.hidden, true, 'analysis result should be hidden');
assert.equal(elements.aiAccountingStatus.className, 'ai-status success', 'status should report a successful fill');

console.log('AI UI regression tests passed');
