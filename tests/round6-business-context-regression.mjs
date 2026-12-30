import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [appSource, indexHtml, functionSource] = await Promise.all([
  readFile(resolve(root, 'public/app.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
  readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8'),
]);
assert.match(appSource, /function currentBusinessContext\(\)/, 'the visible page context must be computed from current state');
assert.match(appSource, /function renderAssistantBusinessContext\(\)/, 'the visible context must be shown and cancellable');
assert.match(appSource, /business_context:currentBusinessContext\(\)/, 'the ephemeral page context must be sent to the server');
assert.match(indexHtml, /id="assistantBusinessContext"/, 'the AI composer must show a visible context area');
assert.match(appSource, /selectedOrderId=null;\s*renderAssistantBusinessContext\(\);/, 'switching conversations must clear an order selected in another conversation');
assert.match(appSource, /previousView!==view&&view!=='ai'\)selectedOrderId=null/, 'changing business pages must not keep a stale selected object');
assert.match(functionSource, /business_context: body\?\.business_context \|\| null/, 'the server must receive the visible context separately from authoritative data');
assert.match(functionSource, /business_context 只表示用户当前可见的页面、日期、筛选或选中对象的提示，不是业务事实/, 'the server prompt must treat business_context as non-authoritative');
assert.match(appSource, /function travelQuotePlainText\(view\)/, 'customer quote text must be built from the explicit whitelist view');
assert.match(appSource, /const preview=byId\('travelQuotePreview'\)/, 'the customer preview must render separately from internal tables');
assert.match(appSource, /customer-quote-\$\{view\.generated_at\.replace\(\/-\/g,''\)\}\.png/, 'image exports must use a generic filename without customer or internal ids');
assert.match(appSource, /createOrderDraftFromTravelQuote\(\)/, 'the quote must have an explicit internal draft action');
assert.doesNotMatch(indexHtml, /travelQuotePrice[^>]*value="[^"]*"/, 'the selling price must start blank and require explicit confirmation');

console.log('Round 6 business context and customer quote structural regression tests passed');
