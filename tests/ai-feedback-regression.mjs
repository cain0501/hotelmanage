import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
const htmlSource = await readFile(resolve(root, 'public/index.html'), 'utf8');

assert.match(appSource, /function renderAssistantFeedback\(message\)\{/, 'assistant messages must render a feedback control');
assert.match(appSource, /data-ai-feedback="helpful"/, 'feedback UI must offer a positive rating');
assert.match(appSource, /data-ai-feedback="incorrect"/, 'feedback UI must offer a correction rating');
assert.match(appSource, /renderAssistantFeedback\(message\)/, 'assistant messages must attach the feedback control');
assert.match(appSource, /async function saveAssistantFeedback\(messageId,rating,correction=''\)/, 'feedback must be persisted through a dedicated helper');
assert.match(appSource, /metadata=\{\.\.\.assistantMessageMetadata\(local\),feedback:/, 'feedback must update assistant message metadata without dropping existing metadata');
assert.match(appSource, /feedback:\{rating,correction:String\(correction\|\|''\)\.trim\(\)\.slice\(0,2000\)/, 'feedback must store a bounded correction record');
assert.match(appSource, /const messageId=globalThis\.crypto\?\.randomUUID\?\.\(\)\|\|''/, 'assistant messages need a stable id for immediate feedback');
assert.match(appSource, /assistant_messages'\)\.insert\(\{\.\.\.\(messageId\?\{id:messageId\}:\{\}\)/, 'message ids must be written when available');
assert.match(appSource, /assistantMessages\.find\(message=>message\.id===messageId\)/, 'feedback must resolve the visible assistant message');
assert.match(appSource, /window\.prompt\('请写下需要纠正的地方/, 'the correction action must collect user correction text');
assert.match(appSource, /chat_route:data\.chat_route\|\|null/, 'assistant message metadata must retain the routing record');
assert.match(htmlSource, /\.assistant-feedback\{/, 'feedback controls need a compact style');
assert.match(htmlSource, /\.assistant-feedback \.ai-feedback-btn\.active\{/, 'selected feedback needs a visible active state');
assert.match(htmlSource, /\.assistant-analysis \.assistant-feedback \.ai-feedback-btn\.active\{/, 'analysis messages need a dark-theme feedback state');

console.log('AI feedback regression tests passed');
