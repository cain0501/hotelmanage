import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [app, hotels, journal, html] = await Promise.all([
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/hotels.js'), 'utf8'),
  readFile(resolve(root, 'public/journal.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
]);

assert.match(html, /app\.js\?v=20270102-1642/, 'round-six app changes must publish a fresh cache version');
assert.match(html, /journal\.js\?v=20270102-1642/, 'round-six journal changes must publish a fresh cache version');
assert.match(html, /hotels\.js\?v=123/, 'round-six hotel cover changes must publish a fresh cache version');

assert.match(app, /const ASSISTANT_CACHE_LIMIT = 12;/);
assert.match(app, /assistantConversationCache\.size>ASSISTANT_CACHE_LIMIT/, 'conversation memory must have a bounded size');
assert.match(app, /assistantConversationLoadVersion/, 'conversation loads must be versioned');
assert.match(app, /const assistantCacheKey = \(userId, conversationId\)/, 'cache keys must include account and conversation');
assert.match(app, /saveAssistantComposerDraft\(userId,previous\)/, 'switching must preserve unsent text and attachments per conversation');
assert.match(app, /assistantConversationCache\.clear\(\);/, 'logout/account change must clear the conversation cache');
assert.match(app, /assistantComposerDrafts\.clear\(\);/, 'logout/account change must clear composer drafts');
assert.match(app, /select\([^)]*\)\.eq\('conversation_id',conversationId\)\.order\('created_at',\{ascending:false\}\)\.order\('id',\{ascending:false\}\)\.limit\(30\)/, 'conversation initial page must be bounded to 30 messages and have a stable unique-id order');
assert.match(app, /assistantConversationLoadVersion/, 'late message responses must be guarded by a request version');
assert.match(app, /const targetConversationId=target\.conversationId\|\|assistantConversationId/);
assert.match(app, /const targetUserId=target\.userId\|\|currentUser\?\.id/);
assert.match(app, /const stillActive=\(\)=>isSessionCurrent\(targetUserId,targetEpoch\)&&assistantConversationId===targetConversationId/);
assert.match(app, /if\(!isSessionCurrent\(targetUserId,targetEpoch\)\)return;/, 'late responses must be rejected after account change');
assert.match(app, /if\(active\)\{[\s\S]{0,500}renderPendingActionPreview/, 'late results must not update the active conversation');
assert.match(app, /saveAssistantMessage\([^;]*targetConversationId,targetUserId,clearVersion\)/, 'late assistant replies must persist to their originating conversation and clear version');
assert.match(app, /if\(conversationId===assistantConversationId&&userId===currentUser\?\.id\)\{renderAssistantConversationHistory\(\);updateAssistantConversationHeader\(\);\}/, 'late autotitle must not repaint another conversation');

assert.match(hotels, /coverTries=new Map\(\), brokenImages=new Map\(\)/, 'cover retry/attempt state must be account-scoped and resettable');
assert.match(hotels, /function ensureCovers\(rows\)/);
assert.match(hotels, /if\(!r\?\.provider_id\)continue;/, 'automatic cover refresh must use confirmed provider IDs only');
assert.match(hotels, /const manual=manualRaw&&!imageBroken\(manualRaw\)\?manualRaw:'';\s*if\(manual\)continue;/, 'valid manual cover must win; a broken manual image must permit supplier fallback');
assert.match(hotels, /brokenImages\.set\(url,\{until:Date\.now\(\)\+60000/, 'image failures must invalidate the exact URL with a bounded backoff');
assert.match(hotels, /if\(cached\?\.url===url\)covers\.delete\(providerId\)/, 'a late old image error must not delete a newer cached cover');
assert.match(hotels, /coverTries\.set\(r\.provider_id,Date\.now\(\)\)/, 'confirmed-ID cover requests must dedupe by provider');
assert.match(hotels, /Date\.now\(\)-lastTry<60000/, 'failed cover refresh must back off instead of retrying on every render');
assert.match(hotels, /queue=queue\.then\(async\(\)=>\{[\s\S]{0,600}hotel-catalog/, 'automatic cover refresh must be serialized through the existing queue');
assert.match(hotels, /source,updatedAt:new Date\(\)\.toISOString\(\)/, 'session cover cache entries must record source and refresh time');
assert.match(hotels, /until:Date\.now\(\)\+30\*60\*1000/, 'supplier cover cache must remain short-lived');
assert.match(journal, /hotels\.ensureCovers\(day\)/, 'calendar must refresh visible confirmed covers after rendering');
assert.match(journal, /hotels\.ensureCovers\(\[\.\.\.main/, 'home must refresh only its visible confirmed covers after rendering');
assert.equal((journal.match(/hotels\.ensureCovers\(/g) || []).length, 3, 'cover refresh must happen after full render and for the isolated first-screen preview');
assert.match(journal, /not used for|only for priority viewing|仅用于优先查看/i, 'the first-screen preview must be visibly isolated from totals');
assert.match(app, /let firstScreenPreview = null;/, 'first-screen arrivals must live outside the authoritative orders list');
assert.match(app, /\.eq\('user_id',userId\)\.eq\('type','hotel'\)[\s\S]{0,240}gte\('service_date',today\)\.lte\('service_date',until\)/, 'the preview query must be account scoped and date bounded');
assert.match(app, /firstScreenPreview=null;\s*cloudReady = true;/, 'the preview must be replaced once the full snapshot commits');

console.log('Round 6 conversation isolation and cover recovery structural regression tests passed');
