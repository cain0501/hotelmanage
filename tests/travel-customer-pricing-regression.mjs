import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CUSTOMER_TRAVEL_MARKUP_RATE,
  TRAVEL_RAW_PRICE_FEATURE,
  applyCustomerTravelHotel,
  applyCustomerTravelRate,
  customerTravelAmount,
  shapeTravelRateResult,
  travelRatePriceBasis,
  travelReferenceViewFlags,
} from '../supabase/functions/ai-accounting/travel-customer-pricing.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

assert.equal(TRAVEL_RAW_PRICE_FEATURE, 'travel.raw_price');
assert.equal(CUSTOMER_TRAVEL_MARKUP_RATE, 0.07);
assert.equal(customerTravelAmount(2445.33), 2616.5, 'search reference prices use 7% with two-decimal rounding');
assert.equal(customerTravelAmount(5982), 6400.74, 'room rate 5,982 is displayed as 6,400.74');
assert.equal(customerTravelAmount(6243), 6680.01, 'room rate 6,243 is displayed as 6,680.01');
assert.equal(customerTravelAmount(7758), 8301.06, 'room rate 7,758 is displayed as 8,301.06');
assert.equal(Number.isNaN(customerTravelAmount(Number.NaN)), true, 'invalid amounts are not converted into fake prices');

const hotel = {
  provider: 'example',
  providerHotelId: '1',
  name: '示例酒店',
  bookingUrl: 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1',
  miniProgramInfo: { url: 'https://rollinggo.cn/mini' },
  imageUrl: 'https://image-cdn.rollinggo.cn/hotel.jpg',
  referencePrice: {
    hasPrice: true,
    amount: 2445.33,
    currency: 'CNY',
    isFinalPrice: false,
    priceType: 'nightly_reference',
    capturedAt: '2026-12-29T00:00:00.000Z',
  },
};

const customerHotel = applyCustomerTravelHotel(hotel);
assert.equal(customerHotel.referencePrice.amount, 2616.5);
assert.equal(customerHotel.referencePrice.currency, 'CNY');
assert.equal(customerHotel.bookingUrl, undefined, 'customer hotel results must not carry a booking URL');
assert.equal(customerHotel.miniProgramInfo, undefined, 'customer hotel results must not carry a mini-program booking URL');
assert.equal('bookingUrl' in customerHotel, false, 'the booking URL key must be removed, not merely blanked');
assert.equal(customerHotel.imageUrl, hotel.imageUrl, 'non-booking media stays available');
assert.equal(hotel.referencePrice.amount, 2445.33, 'the source hotel price must not be mutated');
assert.equal(hotel.bookingUrl, 'https://rollinggo.cn/pages/hotel/detail/index?hotelId=1', 'the source booking URL must not be mutated');

const rate = {
  providerRateId: 'rate-1',
  hotel,
  roomName: '特级别墅, 2 间卧室',
  ratePlanName: '含双早',
  currency: 'CNY',
  amount: 5982,
  isFinalPrice: false,
};
const customerRate = applyCustomerTravelRate(rate);
assert.equal(customerRate.amount, 6400.74);
assert.equal(customerRate.hotel.bookingUrl, undefined);
assert.equal(customerRate.hotel.referencePrice.amount, 2616.5);
assert.equal(rate.amount, 5982, 'the source rate must not be mutated');

const customerShaped = shapeTravelRateResult(customerRate, true);
assert.equal(customerShaped.average_price, 6400.74, 'customer view keeps the marked-up visible reference');
assert.equal(customerShaped.price_nature, 'customer_reference');
assert.equal(customerShaped.cost_basis_available, false, 'a customer reference is not a channel cost basis');
assert.equal(customerShaped.is_on_request, null, 'a missing is_on_request must stay unknown, not become false');
assert.equal(customerShaped.inventory_status, 'unknown');
assert.equal(customerShaped.inventory_remaining, null, 'unknown inventory must not become zero');

const rawShaped = shapeTravelRateResult(rate, false);
assert.equal(rawShaped.average_price, 5982, 'permissioned raw view keeps the supplier amount');
assert.equal(rawShaped.price_nature, 'channel_cost_reference');
assert.equal(rawShaped.cost_basis_available, true);
const knownStock = shapeTravelRateResult({ ...rate, inventoryStatus: 'known', inventoryRemaining: 3 }, false);
assert.equal(knownStock.inventory_status, 'known');
assert.equal(knownStock.inventory_remaining, 3);
const incompleteStock = shapeTravelRateResult({ ...rate, inventoryStatus: 'known' }, false);
assert.equal(incompleteStock.inventory_status, 'unknown', 'a known status without an integer count is still unknown');
assert.equal(incompleteStock.inventory_remaining, null);
assert.deepEqual(travelRatePriceBasis(true), { price_nature: 'customer_reference', cost_basis_available: false });
assert.deepEqual(travelRatePriceBasis(false), { price_nature: 'channel_cost_reference', cost_basis_available: true });

const functionSource = await readFile(resolve(root, 'supabase/functions/ai-accounting/index.ts'), 'utf8');
assert.match(functionSource, /shapeTravelRateResult\(rate, customerTravelView\)/, 'rate results must carry the server-decided price nature');
assert.match(functionSource, /price_nature=channel_cost_reference.*cost_basis_available=true/, 'the tool prompt must distinguish cost references from customer references');

assert.deepEqual(travelReferenceViewFlags(true), { customer_pricing: true, booking_disabled: true });
assert.deepEqual(travelReferenceViewFlags(false), { customer_pricing: false, booking_disabled: false });

const migration = await readFile(resolve(root, 'supabase/migrations/20261229130000_travel_raw_price_permission.sql'), 'utf8');
assert.match(migration, /'travel\.raw_price'/, 'the permission must be registered in the feature catalog');
assert.match(migration, /'旅行原始报价'/, 'the permission must have an admin-visible label');
assert.match(migration, /default_enabled, sort_order/, 'the permission catalog row must be grantable by default off');

const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
assert.match(appSource, /function travelBookButton\(url,label='查看房型并预订',disabled=false\)/, 'the booking control must support a disabled customer state');
assert.match(appSource, /联系奢隐专员预定/, 'customer booking controls must use the contact label');
assert.match(appSource, /aria-disabled="true"/, 'the customer contact control must be marked non-clickable');
assert.doesNotMatch(appSource, /function travelBookButton[\s\S]{0,400}<a[^>]*disabled/, 'the disabled control must not be rendered as an anchor');
assert.match(appSource, /function assistantMessageHiddenFromTravelPricing/, 'legacy travel messages must be filtered for accounts without raw-price permission');
assert.match(appSource, /plan\.price_nature!=='channel_cost_reference'\|\|plan\.cost_basis_available!==true/, 'cost must require the server price-source marker');
assert.match(appSource, /plan\.inventory_status==='known'&&Number\.isInteger\(plan\.inventory_remaining\)/, 'inventory must require an explicit known count');
assert.match(appSource, /item\?\.customer_pricing!==true/, 'legacy messages without the customer-pricing marker must be treated as raw history');
assert.match(appSource, /assistantMessages\.filter\(message=>!assistantMessageHiddenFromTravelPricing\(message\)\);/, 'hidden travel history must not render, while loaded older messages remain reviewable');
assert.match(appSource, /visibleHistory=assistantMessages\.filter\(message=>\{const metadata=assistantMessageMetadata\(message\);return !assistantMessageHiddenFromTravelPricing\(message\)&&!metadata\.travel_results&&metadata\.travel_context_protected!==true;\}\)/, 'all travel-price and protected-context history must be excluded from model input and rolling summaries');
assert.match(appSource, /if\(metadata\.travel_context_protected===true\)return true;/, 'a protected no-tool reply must be hidden from accounts without raw-price permission');
assert.match(appSource, /if\(data\.travel_context_protected===true\)assistantMessageMetadata\.travel_context_protected=true;/, 'the server protection marker must be persisted with the assistant message');
assert.match(appSource, /if\(data\.travel_context_protected===true\)\{assistantConversations=assistantConversations\.map\(item=>item\.id===targetConversationId\?\{\.\.\.item,summary:''\}:item\)/, 'a protected reply must clear the local reusable summary');
assert.match(appSource, /if\(previousFeatures!==\[\.\.\.currentFeatures\]\.sort\(\)\.join\('\|'\)\|\|quoteChanged\)renderAssistantConversation\(\)/, 'a permission change must re-render history visibility and quote permissions');
assert.match(appSource, /function reconcileTravelQuotePermissions\(\)/, 'permission changes must reconcile selected travel plans');
assert.match(appSource, /travelPlanRequiresRawPermission\(plan\)&&!canFeature\('travel\.raw_price'\)/, 'draft creation must re-check current raw-price permission');

const hiddenStart = appSource.indexOf('function assistantMessageHiddenFromTravelPricing(');
const hiddenEnd = appSource.indexOf('\nconst memoryKindText', hiddenStart);
assert.notEqual(hiddenStart, -1, 'the legacy-history visibility helper must remain discoverable');
assert.notEqual(hiddenEnd, -1, 'the legacy-history visibility helper boundary must remain discoverable');
const hiddenSource = appSource.slice(hiddenStart, hiddenEnd);
const buildHiddenCheck = (canViewRaw) => new Function(
  'canFeature',
  'assistantMessageMetadata',
  `${hiddenSource}\nreturn assistantMessageHiddenFromTravelPricing;`,
)(() => canViewRaw, (message) => message.metadata || {});
const customerHidden = buildHiddenCheck(false);
const rawHidden = buildHiddenCheck(true);
const legacyRawMessage = { role: 'assistant', metadata: { travel_results: [{ kind: 'hotel_rate_plans', rates: [{ average_price: 5982 }] }] } };
const customerPricedMessage = { role: 'assistant', metadata: { travel_results: [{ kind: 'hotel_rate_plans', customer_pricing: true }] } };
const rawPricedMessage = { role: 'assistant', metadata: { travel_results: [{ kind: 'hotel_rate_plans', customer_pricing: false }] } };
assert.equal(customerHidden(legacyRawMessage), true, 'legacy raw travel messages must be hidden from accounts without raw-price permission');
assert.equal(customerHidden(customerPricedMessage), false, 'new customer-priced travel messages must stay visible');
assert.equal(customerHidden(rawPricedMessage), true, 'raw travel results must stay hidden from customer accounts');
assert.equal(customerHidden({ role: 'user', metadata: { travel_results: [{}] } }), false, 'user messages are not filtered by travel pricing');
assert.equal(customerHidden({ role: 'assistant', metadata: {} }), false, 'ordinary assistant messages must stay visible');
assert.equal(rawHidden(legacyRawMessage), false, 'accounts with raw-price permission keep legacy travel history');
assert.equal(rawHidden(rawPricedMessage), false, 'accounts with raw-price permission keep raw travel messages');
const protectedNoToolMessage = { role: 'assistant', metadata: { travel_context_protected: true } };
assert.equal(customerHidden(protectedNoToolMessage), true, 'a no-tool reply that used internal travel context must be hidden without raw-price permission');
assert.equal(rawHidden(protectedNoToolMessage), false, 'a raw-price account may still view its own protected reply on the current page; persistence is redacted by the database trigger');

const indexHtml = await readFile(resolve(root, 'public/index.html'), 'utf8');
assert.match(indexHtml, /app\.js\?v=20270102-1645/, 'the new customer UI must load a fresh client bundle');
const duskCss = await readFile(resolve(root, 'public/dusk.css'), 'utf8');
assert.match(duskCss, /\.travel-book-btn\.is-disabled/, 'the disabled customer control needs a non-clickable visual state');

console.log('Travel customer pricing regression tests passed');
