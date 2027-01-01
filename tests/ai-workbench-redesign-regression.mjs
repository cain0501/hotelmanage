import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = await readFile(resolve(root, 'public/index.html'), 'utf8');
const app = await readFile(resolve(root, 'public/app.js'), 'utf8');
const css = await readFile(resolve(root, 'public/ai-workbench.css'), 'utf8');

const count = (id) => (html.match(new RegExp(`id="${id}"`, 'g')) || []).length;
for (const id of [
  'aiView', 'aiWorkbench', 'aiInspector', 'aiDraftPanel', 'aiDraftSummary', 'aiDraftChips',
  'aiEntryBody', 'aiParseButton', 'aiFillButton', 'aiPendingActionPanel', 'aiMemoryDraftPanel',
  'assistantConversation', 'assistantConversationHistory', 'newAssistantConversation',
  'toggleAssistantHistory', 'archiveAssistantConversation', 'clearAssistantConversation',
]) {
  assert.equal(count(id), 1, `#${id} must appear exactly once`);
}

assert.match(html, /<link rel="stylesheet" href="ai-workbench\.css\?v=\d{8}-\d+" \/>/, 'the AI workbench stylesheet must load after legacy styles');
assert.match(html, /class="ai-workbench"/, 'the workbench shell must exist');
assert.match(html, /class="ai-chat-pane"/, 'the chat pane must exist');
assert.match(html, /class="ai-inspector"/, 'the draft inspector must exist');
assert.match(html, /id="assistantConversationHistory" class="assistant-history"/, 'conversation history must be mounted in the sidebar');
assert.match(html, /id="assistantConversation" class="assistant-conversation"/, 'the thread must be mounted in the chat pane');
assert.doesNotMatch(html, /class="assistant-toolbar"/, 'the old AI toolbar must be removed');
assert.doesNotMatch(html, /class="ai-hero"/, 'the old AI gradient hero must be removed');
assert.doesNotMatch(html, /class="ai-layout"/, 'the old AI layout wrapper must be removed');
assert.ok(html.indexOf('id="qualityView"') < html.indexOf('id="scanDataQuality"'), 'data cleanup must live under data quality');
assert.match(html, /id="aiView"[\s\S]*?<section class="assistant-sidebar"[\s\S]*?id="assistantConversationHistory"[\s\S]*?id="aiWorkbench"/, 'history must be in the AI sidebar before the chat workspace');
assert.match(html, /id="viewEyebrow"/, 'the topbar eyebrow must be addressable for AI session titles');

assert.match(app, /function renderAiDraftInspectorSummary\(/, 'draft fields must be grouped for the inspector');
assert.match(app, /function renderAssistantDraftArtifact\(/, 'chat must render a draft artifact card');
assert.match(app, /function assistantDraftArtifact\(/, 'draft artifact metadata must be built');
assert.match(app, /draft_artifact:draftArtifact/, 'draft artifact metadata must be persisted');
assert.match(app, /function openAiInspector\(/, 'the inspector must open on demand');
assert.match(app, /function discardActiveOrderDraft\(/, 'the inspector must allow discarding a draft');
assert.match(app, /function toggleAssistantMaterialTray\(/, 'materials must be behind an attachment toggle');
const labelStart = app.indexOf('function assistantConversationLabel');
const labelEnd = app.indexOf('function assistantConversationStatusLabel', labelStart);
assert.notEqual(labelStart, -1);
assert.notEqual(labelEnd, -1);
const conversationLabel = new Function(`${app.slice(labelStart, labelEnd)}; return assistantConversationLabel;`)();
assert.equal(conversationLabel({ title: '广州瑰丽 · 订单草稿' }), '广州瑰丽 · 订单草稿');
assert.equal(conversationLabel({ title: 'AI 工作台', summary: '这是旧会话的摘要' }), '这是旧会话的摘要');
const titleStart = app.indexOf('function assistantConversationTitleFromQuestion');
const titleEnd = app.indexOf('async function autoTitleAssistantConversation', titleStart);
assert.notEqual(titleStart, -1, 'the generated conversation title must be testable in isolation');
assert.notEqual(titleEnd, -1, 'the title helper must sit before the async title writer');
const titleFromQuestion = new Function(`${app.slice(titleStart, titleEnd)}; return assistantConversationTitleFromQuestion;`)();
assert.equal(titleFromQuestion('查广州瑰丽酒店，2027-01-10 入住，住 1'), '查广州瑰丽酒店', 'the date and room count must not be cut into the title');
assert.equal(titleFromQuestion('帮我查一下 2027-01-10 至 2027-01-11 广州瑰丽酒店'), '广州瑰丽酒店', 'date ranges and request fillers must be removed');
assert.equal(titleFromQuestion('北京王府半岛酒店查价，2027-02-14 入住，住 2 晚'), '北京王府半岛酒店查价', 'the first useful clause should title the session');
assert.equal(titleFromQuestion('帮我查广州瑰丽酒店', { draft: { intent: 'order', order: { supplier: '广州瑰丽' } } }), '广州瑰丽 · 订单草稿', 'order drafts must keep their supplier title');
assert.match(app, /function autoTitleAssistantConversation\(/, 'the first answer should title the session');
assert.match(app, /if\(firstUser\|\|titleDraft\)await autoTitleAssistantConversation\(/, 'old sessions should also be titled when opened');
assert.match(app, /data-open-ai-inspector/, 'the artifact card must open the inspector');
assert.match(app, /ai-topbar-only/, 'the AI topbar controls must be scoped to the AI view');
assert.match(app, /byId\('viewEyebrow'\)\.textContent=view==='ai'/, 'the topbar eyebrow must switch for the AI session');
assert.match(css, /body:has\(#aiView\.active\)\{overflow:hidden\}/, 'the AI workbench must own the viewport height');
assert.match(css, /\.ai-inspector:not\(:has\(#aiDraftPanel:not\(\[hidden\]\)\)\)\{display:none\}/, 'the inspector must hide when no draft exists');
assert.match(css, /width:calc\(100% - 64px\)/, 'the composer must be centered inside the chat pane');
assert.match(css, /#aiView:has\(#assistantConversation \.assistant-message:not\(\.empty\)\) \.ai-examples\{display:none\}/, 'quick prompts must only remain on an empty conversation');
assert.doesNotMatch(css, /gradient/i, 'the approved redesign uses flat color, not gradients');

console.log('AI workbench redesign regression tests passed');
