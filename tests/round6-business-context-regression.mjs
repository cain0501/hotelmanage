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
assert.match(functionSource, /verified_business_context: modelBusinessContext/, 'the server must pass only its verified visible context, not raw browser hints');
assert.match(functionSource, /const \{ guard: rejectedContextGuard, \.\.\.modelBusinessContext \} = verifiedBusinessContext;/, 'server-only rejected-object guard metadata must be stripped before the model sees the context');
assert.match(functionSource, /rejectedBusinessContextBlocksToolCall\(\{/, 'the tool dispatch boundary must enforce a rejected selected-order context even when the model insists');
assert.match(functionSource, /verifyBusinessContext\(\{/, 'the server must verify ownership, version and permissions before passing context');
assert.match(functionSource, /verified_business_context 只包含服务端已复核归属、权限和版本的当前可见页面/, 'the server prompt must treat verified context as non-authoritative to tool queries');
assert.match(appSource, /function travelQuotePlainText\(view\)/, 'customer quote text must be built from the explicit whitelist view');
assert.match(appSource, /const preview=byId\('travelQuotePreview'\)/, 'the customer preview must render separately from internal tables');
assert.match(appSource, /customer-quote-\$\{view\.generated_at\.replace\(\/-\/g,''\)\}\.png/, 'image exports must use a generic filename without customer or internal ids');
assert.match(appSource, /createOrderDraftFromTravelQuote\(\)/, 'the quote must have an explicit internal draft action');
assert.doesNotMatch(indexHtml, /travelQuotePrice[^>]*value="[^"]*"/, 'the selling price must start blank and require explicit confirmation');

console.log('Round 6 business context and customer quote structural regression tests passed');
