/**
 * Round 7 browser regression: admin travel-channel manager, secret dialog,
 * preference save, live-test UI, FlyBest authorization hand-off, responsive
 * layout and the multi-source comparison cards.
 *
 * This focused harness runs the real travel-channels.js and travel-channels.css
 * with the real admin markup extracted from public/index.html. It stubs only
 * the surrounding Supabase auth/client and the admin Edge Function response.
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const evidenceDir = process.env.ROUND7_EVIDENCE_DIR || 'E:\\hotelmanage-round7-evidence';
const screenshotDir = resolve(evidenceDir, 'screenshots');
await mkdir(screenshotDir, { recursive: true });

const indexHtml = await readFile(resolve(root, 'public/index.html'), 'utf8');
const cssPath = resolve(root, 'public/travel-channels.css');
const jsPath = resolve(root, 'public/travel-channels.js');
const panelStart = indexHtml.indexOf('<section class="panel admin-only ai-channel-panel" id="aiChannelPanel"');
const panelEnd = indexHtml.indexOf('</section>', panelStart) + '</section>'.length;
assert.notEqual(panelStart, -1);
assert.notEqual(panelEnd, -1);
const panelMarkup = indexHtml.slice(panelStart, panelEnd);
const dialogStart = indexHtml.indexOf('<dialog id="channelSecretDialog"');
const dialogEnd = indexHtml.indexOf('</dialog>', dialogStart) + '</dialog>'.length;
assert.notEqual(dialogStart, -1);
assert.notEqual(dialogEnd, -1);
const dialogMarkup = indexHtml.slice(dialogStart, dialogEnd);

const baseCss = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;background:#f3efe5;color:#514b43;font-family:"Segoe UI","Microsoft YaHei",sans-serif}
body{padding:24px}
#settingsView{max-width:1240px;margin:0 auto}
.assistant-conversation{max-width:900px;margin:24px auto}
.assistant-travel{display:grid;gap:14px;width:100%;margin-top:13px;white-space:normal}
.travel-board-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
.travel-board-head>div{display:grid;gap:3px;min-width:0}
.travel-board-head span{font-size:10px;color:#8b8172;line-height:1.5}
.travel-board-head .travel-live{white-space:nowrap;color:#8b8172;font:10px "DM Mono",monospace}
.button{appearance:none;border:1px solid #d4c4a7;border-radius:9px;background:#fffdf8;color:#4f4638;padding:8px 12px;font:600 12px "Segoe UI","Microsoft YaHei",sans-serif;cursor:pointer}
.button.primary{background:#173f39;border-color:#173f39;color:#fffdf8}
.button.quiet{background:#fffdf8}
.button:disabled{opacity:.5;cursor:not-allowed}
.modal{padding:0;border:0;border-radius:14px;max-width:560px;width:calc(100vw - 32px);box-shadow:0 24px 80px rgba(20,59,54,.2)}
.modal .modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:20px 20px 0}
.modal .modal-head h2{margin:2px 0 0;color:#173f39;font:600 19px "Noto Serif SC","Microsoft YaHei",serif}
.modal .eyebrow{margin:0;color:#b99055;font:600 9px "DM Mono",monospace;letter-spacing:.16em}
.modal .icon-button{border:0;background:transparent;color:#7e7568;font-size:20px;line-height:1;cursor:pointer}
.modal .ai-channel-secret-shell{padding:20px}
.modal .ai-entry-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;margin-top:4px}
@media(max-width:760px){body{padding:12px}}
`;

function channel(overrides) {
  return {
    id: '', label: '', serviceName: '', kind: 'hotel',
    capabilities: ['hotel_public_price'], pricingNature: 'public_price',
    credentialKind: 'none', credentialEnvNames: [], docsUrl: '', setupUrl: '',
    isHelper: false, state: 'available', enabled: true, isDefault: true,
    defaultEnabled: true, testMayCharge: false,
    requirement: '', reason: '', adapterImplemented: true, interfaceConfirmed: true,
    credentialsConfigured: true, blockers: [], commissionRule: '',
    available: true, manageable: true, connection: 'configured_untested',
    lastTest: { status: 'never', message: '', latencyMs: null, checkedAt: null, successAt: null },
    lastQuery: { status: 'never', message: '', latencyMs: null, checkedAt: null, successAt: null },
    quota: null, authExpiresAt: null,
    authExpiry: { status: 'unknown', daysRemaining: null, message: '供应商未提供可读取的有效期' },
    updatedAt: null, sandbox: false,
    ...overrides,
  };
}

function connectedTest(at, latency = 812, message = '连接成功：已确认真实只读握手与必需工具。') {
  return {
    status: 'success', message, latencyMs: latency, checkedAt: at, successAt: at,
  };
}

function makeChannels() {
  return [
    channel({
      id: 'rollinggo', label: '奢隐主渠道', serviceName: '道旅 RollingGo', kind: 'hotel',
      capabilities: ['hotel_search', 'hotel_static', 'hotel_tags', 'hotel_rates'], pricingNature: 'channel_reference',
      credentialKind: 'api_key', credentialEnvNames: ['ROLLINGGO_API_KEY'], docsUrl: 'https://docs.rollinggo.store/zh/guides/redirect-mode', setupUrl: 'https://docs.rollinggo.store/zh/guides/redirect-mode',
      connection: 'configured_untested', lastQuery: { status: 'success', message: '', latencyMs: 680, checkedAt: '2026-12-31T02:45:00.000Z', successAt: '2026-12-31T02:45:00.000Z' },
      requirement: 'TRAVEL_PROVIDER=rollinggo 与 ROLLINGGO_API_KEY；仅只读参考价',
      reason: '已配置只读参考价；不是锁定价，预订/锁价/取消仍未启用。',
    }),
    channel({
      id: 'trivago', label: '公开住宿价渠道一', serviceName: 'Trivago', kind: 'hotel',
      docsUrl: 'https://mcp.trivago.com/mcp', setupUrl: 'https://mcp.trivago.com/mcp',
      connection: 'connected', lastTest: connectedTest('2026-12-31T02:51:00.000Z', 1790),
      lastQuery: { status: 'success', message: '', latencyMs: 1420, checkedAt: '2026-12-31T02:53:00.000Z', successAt: '2026-12-31T02:53:00.000Z' },
      requirement: '免 Key 的官方 MCP 接口；按酒店名查询公开住宿价',
      reason: '公开住宿价只读适配器已实现；价格可能不含税或随广告商变化，需核对页面。',
    }),
    channel({
      id: 'skiplagged', label: '公开住宿价渠道二', serviceName: 'Skiplagged', kind: 'hotel',
      capabilities: ['hotel_public_price', 'flight_search'], docsUrl: 'https://mcp.skiplagged.com/mcp', setupUrl: 'https://mcp.skiplagged.com/mcp',
      connection: 'connected', lastTest: connectedTest('2026-12-31T02:51:10.000Z', 13094),
      lastQuery: { status: 'failed', message: '该城市未匹配到目标酒店', latencyMs: 8800, checkedAt: '2026-12-31T02:54:00.000Z', successAt: '2026-12-31T02:52:10.000Z' },
      requirement: '免 Key 的官方 MCP 接口；酒店公开价与机票低价',
      reason: '公开住宿价与机票低价只读适配器已实现；酒店最低价必须按酒店和日期核对。',
    }),
    channel({
      id: 'mytour', label: '权益价渠道一', serviceName: 'SVAMI / MyTour', kind: 'hotel',
      capabilities: ['hotel_identity'], pricingNature: 'identity_only', isHelper: true, isDefault: false,
      docsUrl: 'https://mytour.travel/mcp', setupUrl: 'https://mytour.travel/mcp',
      connection: 'connected', lastTest: connectedTest('2026-12-31T02:51:20.000Z', 621),
      requirement: '免 Key 的 SVAMI MCP；只解析酒店身份和 GDS 代码，不报价',
      reason: '酒店身份解析适配器已实现；只作为权益价查询的辅助步骤，不参与价格排序。',
    }),
    channel({
      id: 'flybest', label: '权益价渠道二', serviceName: 'FlyBest', kind: 'hotel',
      capabilities: ['hotel_perks'], pricingNature: 'perks_rate', credentialKind: 'oauth', credentialEnvNames: ['FLYBEST_ACCESS_TOKEN'],
      docsUrl: 'https://ai.flybest.org/mcp', setupUrl: 'https://ai.flybest.org/mcp',
      state: 'missing_authorization', enabled: false, isDefault: false, adapterImplemented: true, interfaceConfirmed: true,
      credentialsConfigured: false, available: false, manageable: false, connection: 'missing_authorization',
      blockers: ['adapter', 'interface', 'authorization'], reason: '权益价只读适配器已实现；尚未完成 OAuth 授权，授权前不查询权益价。',
      requirement: 'FlyBest 的 OAuth 邮箱授权；只查权益价，不在该处下单',
    }),
    channel({
      id: 'liteapi', label: '净价渠道', serviceName: 'LiteAPI / Nuitée', kind: 'hotel',
      capabilities: ['hotel_net_rate', 'hotel_search'], pricingNature: 'channel_net', credentialKind: 'api_key', credentialEnvNames: ['LITEAPI_API_KEY'],
      docsUrl: 'https://docs.liteapi.travel/reference/mcp-for-ai-agents', setupUrl: 'https://docs.liteapi.travel/reference/mcp-for-ai-agents',
      connection: 'configured_untested', sandbox: true,
      requirement: 'LiteAPI 服务端密钥 LITEAPI_API_KEY；沙盒价单独标识',
      reason: '净价只读适配器已实现；沙盒价不承诺真实可订，需核对环境与取消条款。',
    }),
    channel({
      id: 'directrate', label: '积分渠道', serviceName: 'Directrate', kind: 'hotel',
      capabilities: ['hotel_award'], pricingNature: 'points_award', credentialKind: 'api_key', credentialEnvNames: ['DIRECTRATE_API_KEY'],
      docsUrl: 'https://directrate.dev/docs/mcp', setupUrl: 'https://directrate.dev/signup',
      connection: 'connected', lastTest: connectedTest('2026-12-31T02:51:30.000Z', 2110, '连接成功：4 个工具；仅执行只读握手/工具列表。 剩余额度：249 / 250 credits。'),
      quota: { remaining: 249, total: 250, used: 1, unit: 'credits', note: '来自供应商免费 usage 工具；具体扣费以供应商账单为准。' },
      lastQuery: { status: 'success', message: '', latencyMs: 1680, checkedAt: '2026-12-31T02:55:00.000Z', successAt: '2026-12-31T02:55:00.000Z' },
      requirement: 'Directrate 服务端密钥 DIRECTRATE_API_KEY；积分房查询会消耗额度',
      reason: '积分房只读适配器已实现；每次查询可能消耗 1 credit，免费额度按供应商规则。',
    }),
    channel({
      id: 'ctrip', label: '独立授权渠道一', serviceName: '携程问道', kind: 'hotel',
      capabilities: ['hotel_nl_reference'], pricingNature: 'natural_language_reference', credentialKind: 'token', credentialEnvNames: ['CTRIP_WENDAO_TOKEN'],
      docsUrl: 'https://wendao-skill-prod.ctrip.com/skill/query', setupUrl: 'https://ctrip.com/wendao/openclaw',
      connection: 'configured_untested', authExpiresAt: '2027-12-29T00:00:00.000Z',
      testMayCharge: true,
      authExpiry: { status: 'valid', daysRemaining: 363, message: '授权有效期剩余 363 天' },
      requirement: '携程问道 Bearer Token，配置名 CTRIP_WENDAO_TOKEN；返回自然语言摘要',
      reason: '问道只读适配器已实现；结果是自然语言摘要，不是结构化房型报价，精确条件需到携程页面核对。',
    }),
    channel({
      id: 'kiwi', label: '机票渠道', serviceName: 'Kiwi', kind: 'flight',
      capabilities: ['flight_search'], docsUrl: 'https://mcp.kiwi.com', setupUrl: 'https://mcp.kiwi.com',
      connection: 'connected', lastTest: connectedTest('2026-12-31T02:51:40.000Z', 2905),
      requirement: '免 Key 的 Kiwi MCP；仅查询机票，不修改或预订',
      reason: '机票只读适配器已实现；仅用于明确机票需求，不加入普通酒店询价。',
    }),
    channel({
      id: 'viator', label: '活动渠道', serviceName: 'Viator', kind: 'activity',
      capabilities: ['activity_search'], docsUrl: 'https://exp-app-mcp.prod.ep.viator.com/mcp', setupUrl: 'https://www.viator.com/',
      connection: 'connected', lastTest: connectedTest('2026-12-31T02:51:50.000Z', 951),
      requirement: '免 Key 的 Viator MCP；仅用于明确活动需求',
      reason: '活动只读适配器已实现；仅用于明确玩乐体验需求，不加入普通酒店询价。',
    }),
  ];
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function adminHtml(options = {}) {
  const activeView = options.activeView || 'settings';
  const role = options.role || 'admin';
  const stubs = `
let currentUser={id:'admin-1',email:'admin@example.com'};
let currentProfile={role:${JSON.stringify(role)},account_status:'approved'};
let sessionEpoch=1;
let activeView=${JSON.stringify(activeView)};
const SUPABASE_URL='https://test.supabase.co';
const supabaseClient={auth:{getSession:async()=>({data:{session:{access_token:'fake-admin-token'}},error:null})}};
function isSessionCurrent(userId,epoch){return epoch===sessionEpoch&&currentUser?.id===userId;}
function showView(view){activeView=view;}
function applyFeatureVisibility(){document.querySelectorAll('.admin-only').forEach(el=>{el.hidden=false;});}
function renderAssistantTravelResults(results){return Array.isArray(results)&&results.length?'<div class="legacy-stub">legacy</div>':'';}
window.__opened=[];
window.open=function(url){window.__opened.push(String(url));return null;};
`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Round 7 admin harness</title><style>${baseCss}</style></head><body>
    <section class="view settings-view active" id="settingsView">${panelMarkup}</section>
    ${dialogMarkup}
    <script>${stubs}</script>
  </body></html>`;
}

function comparisonSamples() {
  const hotelQuery = {
    hotel_name: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN',
    check_in: '2027-03-15', check_out: '2027-03-17', nights: 2, rooms: 1, adults_per_room: 2,
    children: 0, child_ages: [], currency: 'CNY', channels_mode: 'default', requested_channels: [], room_keyword: null,
  };
  const commonNote = '只读参考价：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。';
  const room = (extra) => ({
    price_kind: 'cash', currency: 'CNY', price_per_night: 5600, total_price: 11200, tax_included: true,
    room_name: '豪华大床房', bed_type: '1 张特大床', meal_plan: '含早餐', refundable: true,
    cancel_policy: '入住前 1 天可免费取消', inventory_status: 'unknown', inventory_remaining: null,
    is_on_request: null, is_sandbox: false, price_note: '公开价；税费口径需核对。', ...extra,
  });
  const hotel = {
    kind: 'hotel_channel_comparison', query: hotelQuery, retrieved_at: '2026-12-31T02:55:30.000Z',
    customer_pricing: false, read_only: true,
    notes: [commonNote, '只有条件完全一致的报价组才可直接比较最低价，其余不得宣称最低或节省。'],
    comparable_groups: [{
      basis: '同房型名「豪华大床房」 · 同床型「1 张特大床」 · 含早餐 · 可退 · 含税 · CNY',
      currency: 'CNY', lowest_price_per_night: 5600,
      offers: [
        { channel_id: 'rollinggo', channel_label: '奢隐主渠道', price_per_night: 5880, total_price: 11760, room_name: '豪华大床房', bed_type: '1 张特大床', meal_plan: '含双早', cancel_policy: '入住前 1 天可免费取消' },
        { channel_id: 'trivago', channel_label: '公开住宿价渠道一', price_per_night: 5600, total_price: 11200, room_name: '豪华大床房', bed_type: '1 张特大床', meal_plan: '含早餐', cancel_policy: '可免费取消' },
      ],
    }],
    rows: [
      {
        channel_id: 'rollinggo', channel_label: '奢隐主渠道', status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:20.000Z', latency_ms: 660,
        offers: [
          room({ price_per_night: 5880, total_price: 11760, room_name: '豪华大床房', bed_type: '1 张特大床', meal_plan: '含双早', cancel_policy: '入住前 1 天可免费取消', price_note: '只读参考价，不是锁定价；未返回库存余量时库存未确认。' }),
          room({ price_per_night: 6200, total_price: 12400, room_name: '江景大床房', meal_plan: '无早', refundable: false, cancel_policy: '不可取消', price_note: '另一方案。' }),
        ],
      },
      {
        channel_id: 'trivago', channel_label: '公开住宿价渠道一', status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:21.000Z', latency_ms: 1420,
        offers: [room({ meal_plan: '含早餐（广告商标注）', cancel_policy: '可免费取消（广告商标注，截止时间未返回）', price_note: '公开住宿价，房型细节未返回，税费口径需到广告商页面核对。' })],
      },
      {
        channel_id: 'skiplagged', channel_label: '公开住宿价渠道二', status: 'not_found', message: '仅返回该城市前 100 家酒店，未匹配到目标酒店；不能据此认为该酒店没有报价', retrieved_at: '2026-12-31T02:55:22.000Z', latency_ms: 8800, offers: [],
      },
      {
        channel_id: 'liteapi', channel_label: '净价渠道', status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:23.000Z', latency_ms: 2100,
        offers: [room({ price_per_night: 4999, total_price: 9998, room_name: 'Deluxe King Room', bed_type: 'King', meal_plan: 'Breakfast Included', is_sandbox: true, price_basis: 'net_estimate', net_total: 9998, net_known: true, price_note: '沙盒价格，不承诺真实可订；供应商净价，净价采购。' })],
      },
      {
        channel_id: 'directrate', channel_label: '积分渠道', status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:24.000Z', latency_ms: 1680,
        offers: [{
          price_kind: 'points', currency: 'USD', points_per_night: 56000, points_total: 112000, cash_copay: 0, award_type: 'standard',
          cents_per_point: 1.02, lowest_cash: 569.54, lowest_cash_currency: 'USD', room_name: '标准大床房', meal_plan: '',
          cancel_policy: '', refundable: null, inventory_status: 'known', inventory_remaining: 2, is_on_request: null,
          is_sandbox: false, price_note: '积分房；取消与入住条款以酒店集团为准。',
        }],
      },
      {
        channel_id: 'ctrip', channel_label: '独立授权渠道一', status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:25.000Z', latency_ms: 3200,
        offers: [{
          price_kind: 'reference_text', currency: 'CNY', room_name: '自然语言摘要（非结构化报价）', meal_plan: '',
          cancel_policy: '', refundable: null, inventory_status: 'unknown', is_on_request: null,
          price_note: '自然语言摘要，不是结构化房型/餐食/取消条款报价；精确条件需到页面核对。',
          reference_text: '公开参考价约 ¥5,800/晚；具体房型、早餐与取消条款需以酒店页面为准。',
        }],
      },
    ],
    customer_quotes: [{
      hotel_name: 'Rosewood Guangzhou', room_name: '豪华大床房', check_in: '2027-03-15', check_out: '2027-03-17',
      nights: 2, rooms: 1, currency: 'CNY', average_price: 5600, customer_total_price: 11200, customer_average_price: 5600,
      meal_plan: '含早餐', cancel_policy: '入住前 1 天可免费取消', retrieved_at: '2026-12-31T02:55:21.000Z',
      inventory_status: 'unknown', inventory_remaining: null, is_on_request: null,
      price_nature: 'customer_reference', cost_basis_available: false, price_locked: true, channel_label: '公开住宿价渠道一',
    }],
  };
  const flight = {
    kind: 'flight_channel_comparison',
    query: { origin: 'CAN', destination: 'BKK', departure_date: '2027-03-15', return_date: null, adults: 1, children: 0, infants: 0, cabin_class: 'economy', currency: 'CNY', channels_mode: 'default', requested_channels: [] },
    retrieved_at: '2026-12-31T02:56:00.000Z', customer_pricing: false, read_only: true,
    notes: ['只读机票现金价：不占位、不出票、不支付，也不写入订单、GMV 或收款。', '不同航司、时刻、行李和退改不同，不能只按最低价判断同条件。'],
    rows: [
      {
        channel_id: 'kiwi', channel_label: '机票渠道', status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:50.000Z', latency_ms: 2905,
        itineraries: [{
          title: 'Thai AirAsia CAN → DMK', airline: 'Thai AirAsia', flight_numbers: ['FD533'], origin: 'CAN', destination: 'DMK',
          departure_time: '2027-03-15T00:05:00', arrival_time: '2027-03-15T01:55:00', duration_seconds: 10200, stops: 0,
          cabin_class: 'Economy', baggage: { personalItem: 0, cabinBag: 1, checkedBag: 0 }, price: 639, currency: 'CNY',
          trip_type: 'oneway', price_note: '公开机票现金价；行李以返回 baggage 字段为准。',
        }],
      },
      {
        channel_id: 'skiplagged', channel_label: '公开住宿价渠道二', status: 'not_found', message: '该机票渠道未返回符合条件的现金机票。', retrieved_at: '2026-12-31T02:55:53.000Z', latency_ms: 9500, itineraries: [],
      },
    ],
  };
  const activity = {
    kind: 'activity_channel_comparison',
    query: { search_term: 'Guangzhou night tour', start_date: '2027-03-15', end_date: '2027-03-16', currency: 'CNY', locale: 'en-US', channels_mode: 'default', requested_channels: [] },
    retrieved_at: '2026-12-31T02:56:20.000Z', customer_pricing: false, read_only: true,
    notes: ['只读活动起价：不预订、不占位、不支付。', '不同活动内容、时长和取消条款不同，起价不能直接当同条件比较。'],
    rows: [
      {
        channel_id: 'viator', channel_label: '活动渠道', status: 'ok', message: '', retrieved_at: '2026-12-31T02:56:10.000Z', latency_ms: 951,
        experiences: [{
          title: 'Guangzhou Pearl River Night Cruise Ticket with Deck Access', code: '487780P88', from_price: 60.31, currency: 'CNY',
          rating: 5, review_count: 1, duration_minutes: 60, free_cancellation: true, category: 'Cruises',
          price_note: '活动起价，通常为每人起价；具体场次、人数、税费与取消条款以活动页为准。',
        }],
      },
    ],
  };
  return { hotel, flight, activity };
}

let channels = makeChannels();
const apiCalls = [];
async function handleAdminRoute(route) {
  const request = route.request();
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
    'access-control-allow-methods': 'POST, OPTIONS',
  };
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers, body: '' });
  if (request.method() !== 'POST') return route.fulfill({ status: 405, headers, body: JSON.stringify({ error: 'POST only' }) });
  if (request.headers().authorization !== 'Bearer fake-admin-token') return route.fulfill({ status: 401, headers, body: JSON.stringify({ error: '请先登录' }) });
  const body = JSON.parse(request.postData() || '{}');
  apiCalls.push({ action: body.action, body: clone(body), at: Date.now() });
  const ok = data => route.fulfill({ status: 200, headers, body: JSON.stringify({ data }) });
  if (body.action === 'trial_preview') return ok({label:'Rosewood Guangzhou'});
  if (body.action === 'trial') return ok({status:'ok',offers:[{currency:'CNY',total:800}]});
  if (body.action === 'list') return ok({ channels, schemaReady: true, schemaMessage: '', generatedAt: new Date().toISOString() });
  if (body.action === 'save') {
    const changes = Array.isArray(body.changes) ? body.changes : [];
    for (const change of changes) {
      const target = channels.find(item => item.id === change.id);
      if (!target) continue;
      if (!target.available) {
        target.enabled = false;
        target.isDefault = false;
        continue;
      }
      target.enabled = Boolean(change.enabled);
      target.isDefault = Boolean(change.enabled && change.isDefault && !target.isHelper);
      if (target.available && !target.enabled) {
        target.state = 'disabled';
        target.connection = 'disabled';
      } else if (target.available) {
        target.state = 'available';
        target.connection = target.lastTest?.status === 'success' ? 'connected' : target.lastTest?.status === 'failed' ? 'test_failed' : 'configured_untested';
      }
    }
    return ok({ channels, schemaReady: true, schemaMessage: '', generatedAt: new Date().toISOString() });
  }
  if (body.action === 'test') {
    const target = channels.find(item => item.id === body.channelId);
    if (!target) return route.fulfill({ status: 400, headers, body: JSON.stringify({ error: '未知渠道' }) });
    const checkedAt = new Date().toISOString();
    const isDirectrate = target.id === 'directrate';
    const result = {
      channelId: target.id, ok: true, latencyMs: isDirectrate ? 1870 : 420, checkedAt,
      message: isDirectrate
        ? '连接成功：4 个工具；仅执行只读握手/工具列表。 剩余额度：249 / 250 credits。'
        : '连接成功：已确认真实只读握手与必需工具；仅执行只读工具列表。',
      toolsCount: isDirectrate ? 4 : 2,
      requiredTools: [],
      missingTools: [],
      ...(isDirectrate ? { quota: { remaining: 249, total: 250, used: 1, unit: 'credits', note: '来自供应商免费 usage 工具；具体扣费以供应商账单为准。' } } : {}),
    };
    target.connection = 'connected';
    target.state = 'available';
    target.lastTest = { status: 'success', message: result.message, latencyMs: result.latencyMs, checkedAt, successAt: checkedAt };
    if (isDirectrate) target.quota = { remaining: 249, total: 250, used: 1, unit: 'credits', note: result.quota.note };
    return ok({ result, channel: target, channels, schemaReady: true, schemaMessage: '', persistenceWarning: '', generatedAt: new Date().toISOString() });
  }
  if (body.action === 'auth_start') {
    return ok({
      channelId: 'flybest',
      authorizationUrl: 'https://ai.flybest.org/authorize?response_type=code&client_id=fake-client&state=fake-state&code_challenge_method=S256&scope=mcp',
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      instructions: '请在新窗口完成 FlyBest 的邮箱验证授权；完成后回到本页面点击刷新状态。授权码不会返回浏览器。',
    });
  }
  if (body.action === 'auth_disconnect') {
    const target = channels.find(item => item.id === 'flybest');
    target.credentialsConfigured = false;
    target.connection = 'missing_authorization';
    target.state = 'missing_authorization';
    target.available = false;
    target.manageable = false;
    target.enabled = false;
    target.isDefault = false;
    return ok({ channels, schemaReady: true, schemaMessage: '', generatedAt: new Date().toISOString() });
  }
  return route.fulfill({ status: 400, headers, body: JSON.stringify({ error: '不支持的操作' }) });
}

const browser = await chromium.launch({ executablePath: edgePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const context = await browser.newContext({ viewport: { width: 1366, height: 1000 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
await context.route('https://test.supabase.co/functions/v1/admin-travel-channels', handleAdminRoute);
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', error => pageErrors.push(String(error)));
await page.setContent(adminHtml(), { waitUntil: 'load' });
await page.addStyleTag({ path: cssPath });
await page.addScriptTag({ path: jsPath });
await page.waitForFunction(() => document.querySelectorAll('.ai-channel-card').length === 10);
await page.evaluate(() => window.applyFeatureVisibility());
assert.equal(await page.locator('#aiChannelPanel').isVisible(), true, 'the admin panel must be visible to an admin');
assert.equal(await page.locator('.ai-channel-savebar').evaluate(el => getComputedStyle(el).position), 'sticky', 'the save bar must stay visible while scrolling the channel list');
assert.equal(await page.locator('.ai-channel-card').count(), 10, 'all 10 channels must be rendered');
const panelText = await page.locator('#aiChannelPanel').innerText();
assert.match(panelText, /AI 渠道管理/);
assert.match(panelText, /道旅 RollingGo/);
assert.match(panelText, /LiteAPI \/ Nuitée/);
assert.doesNotMatch(panelText, /Trip Deals/);
assert.match(panelText, /已连接/);
assert.match(panelText, /缺服务端密钥|未授权|服务暂停/);
assert.match(panelText, /最近查询/);
assert.match(panelText, /最近成功查询/);
assert.match(panelText, /授权有效期/);
const trivagoCardText = await page.locator('[data-channel-card="trivago"]').innerText();
for (const label of ['已配置', '测试结果', '启用', '默认参与']) {
  assert.equal(trivagoCardText.includes(label), true, `the admin card must show the independent state: ${label}`);
}
assert.equal(panelText.includes('fake-admin-token'), false, 'the browser must not expose the Supabase session token');
assert.equal(panelText.includes('fly_test_token'), false);

const summaryText = await page.locator('#travelChannelSummary').innerText();
assert.match(summaryText, /已连接/);
assert.match(summaryText, /6/);
assert.match(summaryText, /待配置 \/ 授权/);

// Secret dialog shows names and paths, never values.
await page.locator('[data-channel-action="config"][data-channel-id="liteapi"]').click();
assert.equal(await page.locator('#channelSecretDialog').evaluate(element => element.open), true, 'the secret configuration dialog must open');
const secretDialogText = await page.locator('#channelSecretDialog').innerText();
assert.match(secretDialogText, /LITEAPI_API_KEY/);
assert.match(secretDialogText, /Supabase/);
assert.equal(secretDialogText.includes('sand_'), false, 'no credential value may be rendered');
await page.evaluate(() => document.getElementById('channelSecretDialog').close());

// Toggle and save: the API must receive the explicit false preference.
const trivagoToggle = page.locator('label.ai-channel-switch:has([data-channel-enabled="trivago"])');
await trivagoToggle.click();
assert.equal(await page.locator('#saveTravelChannels').isEnabled(), true, 'saving must become available after a change');
assert.match(await page.locator('#travelChannelDirty').innerText(), /未保存/);
assert.equal(await page.locator('[data-channel-default="trivago"]').isDisabled(), true, 'disabled channels cannot stay in default comparison');
await page.locator('#saveTravelChannels').click();
await page.waitForFunction(() => document.querySelector('#travelChannelStatus')?.textContent?.includes('渠道设置已保存'));
const saveCall = apiCalls.find(call => call.action === 'save');
assert.ok(saveCall, 'saving must call the admin API');
const trivagoChange = saveCall.body.changes.find(change => change.id === 'trivago');
assert.deepEqual(trivagoChange, { id: 'trivago', enabled: false, isDefault: false });
assert.equal(saveCall.body.changes.every(change => typeof change.enabled === 'boolean' && typeof change.isDefault === 'boolean'), true);
assert.match(await page.locator('[data-channel-card="trivago"]').innerText(), /未启用/, 'an admin-disabled channel must read as not enabled, not as a failed/stopped service');

// A real test button round-trip must refresh last test/quota metadata.
const trialCard = page.locator('[data-channel-card="trivago"]');
await trialCard.getByText('单次试查').click();
await trialCard.locator('[data-channel-action="trial-cancel"]').click();
assert.equal(apiCalls.some(c=>c.action==='trial'),false);
await trialCard.getByText('单次试查').click();
await trialCard.locator('[data-channel-action="trial-confirm"]').dblclick();
await trialCard.getByText(/总价 CNY 800/).waitFor({timeout:4500});
assert.equal(apiCalls.filter(c=>c.action==='trial').length,1);
const chargeWarningBefore = apiCalls.filter(call => call.action === 'test').length;
page.once('dialog', async dialog => {
  assert.match(dialog.message(), /额度|费用/, 'a live-query test must warn about possible quota/cost');
  await dialog.dismiss();
});
await page.locator('[data-channel-action="test"][data-channel-id="ctrip"]').click();
await page.waitForTimeout(60);
assert.equal(apiCalls.filter(call => call.action === 'test').length, chargeWarningBefore, 'dismissing the cost warning must not send the live test');
const testCallsBefore = apiCalls.filter(call => call.action === 'test').length;
await page.locator('[data-channel-action="test"][data-channel-id="directrate"]').click();
await page.waitForFunction(() => document.querySelector('#travelChannelStatus')?.textContent?.includes('Directrate：连接成功'));
assert.equal(apiCalls.filter(call => call.action === 'test').length, testCallsBefore + 1);
assert.match(await page.locator('[data-channel-card="directrate"]').innerText(), /连接成功/);
assert.match(await page.locator('[data-channel-card="directrate"]').innerText(), /249 \/ 250 credits/);

// FlyBest authorization opens only the official host and shows a fallback link.
await page.locator('[data-channel-action="authorize"][data-channel-id="flybest"]').click();
await page.waitForFunction(() => window.__opened.length === 1);
const opened = await page.evaluate(() => window.__opened[0]);
assert.match(opened, /^https:\/\/ai\.flybest\.org\/authorize\?/);
assert.match(await page.locator('#travelChannelStatus').innerText(), /FlyBest 授权窗口/);
assert.equal(await page.locator('#travelChannelStatus a[href^="https://ai.flybest.org/authorize"]').count(), 1);

// No raw credential material is present anywhere in the rendered admin UI.
const html = await page.locator('#aiChannelPanel').innerHTML();
assert.equal(html.includes('sand_super_secret'), false);
assert.equal(html.includes('fly_test_token'), false);
assert.equal(html.includes('super-secret'), false);

await page.screenshot({ path: resolve(screenshotDir, 'channel-manager-desktop.png'), fullPage: true });
const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
assert.equal(desktopOverflow, 0, 'desktop admin panel must not overflow horizontally');
await page.setViewportSize({ width: 390, height: 900 });
await page.waitForTimeout(80);
const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const mobileOverflowOffenders = await page.evaluate(() => Array.from(document.querySelectorAll('body *')).map(element => {
  const rect = element.getBoundingClientRect();
  return { tag: element.tagName, className: String(element.className || ''), right: Math.round(rect.right), left: Math.round(rect.left), width: Math.round(rect.width) };
}).filter(item => item.right > window.innerWidth + 1 || item.left < -1).slice(0, 12));
assert.equal(mobileOverflow, 0, `mobile admin panel must not overflow horizontally: ${JSON.stringify(mobileOverflowOffenders)}`);
await page.screenshot({ path: resolve(screenshotDir, 'channel-manager-mobile.png'), fullPage: true });
assert.deepEqual(pageErrors, [], `the admin harness must not throw page errors: ${pageErrors.join('; ')}`);

// Comparison renderer on a second page without triggering the admin API.
{
  const viewer = await context.newPage();
  const errors = [];
  viewer.on('pageerror', error => errors.push(String(error)));
  const viewerStubs = `
let currentUser={id:'user-1'};
let currentProfile={role:'user',account_status:'approved'};
let sessionEpoch=1;
let activeView='home';
const SUPABASE_URL='https://test.supabase.co';
const supabaseClient={auth:{getSession:async()=>({data:{session:{access_token:'user-token'}},error:null})}};
function isSessionCurrent(userId,epoch){return epoch===sessionEpoch&&currentUser?.id===userId;}
function showView(view){activeView=view;}
function applyFeatureVisibility(){}
function canFeature(){return true;}
function renderAssistantTravelResults(results){return Array.isArray(results)&&results.length?'<div class="legacy-stub">legacy</div>':'';}
window.open=function(){return null;};
`;
  await viewer.setContent(`<!doctype html><html><head><style>${baseCss}</style></head><body><div id="aiChannelPanel" hidden></div><div class="assistant-conversation" id="assistantHost"></div><script>${viewerStubs}</script></body></html>`, { waitUntil: 'load' });
  await viewer.addStyleTag({ path: cssPath });
  await viewer.addScriptTag({ path: jsPath });
  const { hotel, flight, activity } = comparisonSamples();
  const preview = await viewer.evaluate(h => {
    const offer = {price_kind:'perks',price_basis:'perks_rate',currency:'CNY',total_price:3000,
      commission_estimate:200,commission_estimate_percent:8,commission_pretax_total:2500,commission_estimate_currency:'CNY'};
    h.rows = [{channel_id:'flybest',channel_label:'权益价渠道二',status:'ok',offers:[offer]}];
    return window.renderAssistantTravelResults([h]);
  },hotel);
  assert.match(preview,/预估 ¥200.*税前房费 ¥2,500 × 8%/);
  const rendered = await viewer.evaluate(({ hotel, flight, activity }) => {
    const output = window.renderAssistantTravelResults([hotel, flight, activity]);
    document.getElementById('assistantHost').innerHTML = output;
    return output;
  }, { hotel, flight, activity });
  assert.match(rendered, /奢隐 · 多源酒店参考价/);
  assert.match(rendered, /可直接比较的条件组/);
  assert.match(rendered, /组内最低 ¥5,600\/晚/);
  assert.match(rendered, /沙盒价格，不承诺真实可订/);
  assert.match(rendered, /自然语言摘要/);
  assert.match(rendered, /预计佣金/);
  assert.match(rendered, /生成客户报价（按普通用户规则）/);
  assert.match(rendered, /data-travel-price-quote=/);
  assert.match(rendered, /净价成本/);
  assert.match(rendered, /不适用（净价采购）/);
  assert.equal(rendered.includes('佣金未提供'), false, 'a LiteAPI internal card must not claim commission is unavailable');
  assert.equal(rendered.includes('含佣总价'), false, 'a LiteAPI internal card must not show a gross-minus-commission basis');
  assert.equal(rendered.includes('减佣金'), false);
  assert.match(rendered, /多源机票参考价/);
  assert.match(rendered, /多源活动参考价/);
  assert.match(rendered, /只读参考：不锁价、不预订、不支付/);
  assert.doesNotMatch(rendered, /Trivago|Skiplagged|LiteAPI|FlyBest|Directrate|携程问道|RollingGo|道旅|Viator|Kiwi/);
  assert.equal(/https?:\/\//.test(rendered), false, 'travel comparison cards must not expose booking URLs');
  assert.equal(rendered.includes('booking_url'), false);
  const customerHotel = {
    kind: 'hotel_channel_comparison',
    query: {
      hotel_name: 'Rosewood Guangzhou', city: 'Guangzhou', country: 'CN', check_in: '2027-03-15', check_out: '2027-03-17',
      nights: 2, rooms: 1, adults_per_room: 2, children: 0, child_ages: [], currency: 'CNY', room_keyword: null,
    },
    retrieved_at: '2026-12-31T02:55:30.000Z', customer_pricing: true, customer_sanitized: true, read_only: true,
    notes: ['只读参考价：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。'],
    comparable_groups: [],
    rows: [{
      channel_label: '公开住宿价渠道一', status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:21.000Z',
      offers: [{
        price_kind: 'cash', currency: 'CNY', price_per_night: 1000, total_price: 2000,
        price_per_room_per_night: 1000, price_all_rooms_per_night: 1000, tax_included: true,
        room_name: '豪华大床房', bed_type: '1 张特大床', meal_plan: '含双早', cancel_policy: '入住前 1 天可免费取消',
        refundable: true, perks: ['每日早餐'], inventory_status: 'known', inventory_remaining: 2, is_on_request: false,
        hotel_name: 'Rosewood Guangzhou', price_note: '对客参考价，最终以奢隐确认为准；不含订单、GMV 或收款含义。', is_customer_price: true,
      }],
    }],
  };
  const customerRendered = await viewer.evaluate(customer => window.renderAssistantTravelResults([customer]), customerHotel);
  assert.match(customerRendered, /对客参考/);
  assert.match(customerRendered, /双早/);
  assert.match(customerRendered, /海外公开价/, 'legacy customer-safe history must display the latest public channel name');
  assert.equal(customerRendered.includes('公开住宿价渠道一'), false, 'legacy internal channel labels must not reach customer cards');
  for (const forbidden of ['预计佣金', 'channel_id', 'data-travel-price-quote', '积分房', '自然语言摘要', '沙盒', '净价渠道', '公开住宿价渠道一', 'RollingGo', 'Trivago', 'latency_ms']) {
    assert.equal(customerRendered.includes(forbidden), false, `customer comparison card must not expose internal field/text: ${forbidden}`);
  }

  // Old customer-safe history: map every legacy label, remove Directrate rows
  // and offers, and drop any comparable group that may have used a hidden
  // channel's price as its "lowest".
  const safeOffer = customerHotel.rows[0].offers[0];
  const legacyRow = (extra) => ({
    status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:21.000Z',
    offers: [{ ...safeOffer, price_per_night: 1000, total_price: 2000, price_per_room_per_night: 1000, price_all_rooms_per_night: 1000 }],
    ...extra,
  });
  const legacyCustomerHistory = {
    ...customerHotel,
    customer_pricing: true,
    customer_sanitized: true,
    rows: [
      legacyRow({ channel_id: 'rollinggo', channel_label: '奢隐主渠道' }),
      legacyRow({ channel_id: 'trivago', channel_label: '公开住宿价渠道一' }),
      legacyRow({ channel_label: '净价渠道' }),
      legacyRow({ channel_label: '权益价渠道二' }),
      legacyRow({ channel_label: '独立授权渠道一' }),
      legacyRow({ channel_label: 'Trivago' }),
      legacyRow({ channel_label: 'LiteAPI' }),
      legacyRow({
        channel_label: 'FlyBest',
        offers: [{
          ...safeOffer,
          price_per_night: 1000, total_price: 2000, price_per_room_per_night: 1000, price_all_rooms_per_night: 1000,
          room_name: 'Deluxe Room - Commission 10%', bed_type: 'King - Net Rate',
          meal_plan: 'Breakfast - Commission 10%', cancel_policy: 'Free cancellation; FlyBest rate',
          perks: ['每日早餐', 'USD 100 酒店消费额度', 'FlyBest 专属礼遇', '佣金 300'],
          price_note: 'FlyBest 权益价，佣金 300',
        }],
      }),
      legacyRow({ channel_label: 'Directrate' }),
      {
        channel_id: 'directrate', channel_label: '积分渠道', status: 'ok', message: '', retrieved_at: '2026-12-31T02:55:24.000Z',
        offers: [{
          price_kind: 'points', currency: 'CNY', points_per_night: 56000, points_total: 112000, cash_copay: 0, award_type: 'standard',
          cents_per_point: 1.02, room_name: '标准大床房', meal_plan: '', cancel_policy: '', refundable: null,
          inventory_status: 'known', inventory_remaining: 2, is_on_request: null, price_note: '积分房',
        }],
      },
    ],
    comparable_groups: [
      {
        basis: '隐藏组 A', currency: 'CNY', lowest_price_per_night: 900,
        offers: [
          { channel_label: '公开住宿价渠道一', price_per_night: 900, total_price: 1800, room_name: '豪华大床房', meal_plan: '含早' },
          { channel_label: '积分渠道', price_per_night: 850, total_price: 1700, room_name: '豪华大床房', meal_plan: '含早' },
        ],
      },
      {
        basis: '可见组 B', currency: 'CNY', lowest_price_per_night: 1000,
        offers: [
          { channel_label: '净价渠道', price_per_night: 1000, total_price: 2000, room_name: '豪华大床房', meal_plan: '含早' },
          { channel_label: '权益价渠道二', price_per_night: 1050, total_price: 2100, room_name: '豪华大床房', meal_plan: '含早' },
        ],
      },
    ],
  };
  const legacyRendered = await viewer.evaluate(customer => window.renderAssistantTravelResults([customer]), legacyCustomerHistory);
  for (const label of ['奢隐', '海外公开价', '海外优惠价', '高端权益价', '携程问道']) {
    assert.equal(legacyRendered.includes(label), true, `legacy customer history must map to ${label}`);
  }
  for (const forbidden of [
    '奢隐主渠道', '公开住宿价渠道一', '净价渠道', '权益价渠道二', '独立授权渠道一', '积分渠道',
    'Directrate', 'directrate', 'Trivago', 'LiteAPI', 'FlyBest', 'Deluxe Room', 'Commission',
    '10%', 'King - Net Rate', 'Breakfast - Commission', '佣金 300', 'FlyBest 专属礼遇',
    '56,000 分', '56,000', '隐藏组 A',
  ]) {
    assert.equal(legacyRendered.includes(forbidden), false, `legacy customer history must not expose ${forbidden}`);
  }
  for (const placeholder of ['房型信息待核实', '床型待核实', '餐食以确认单为准', '取消条款以确认单为准']) {
    assert.equal(legacyRendered.includes(placeholder), true, `legacy customer history must show the safe placeholder: ${placeholder}`);
  }
  assert.match(legacyRendered, /可见组 B/);
  assert.match(legacyRendered, /组内最低 ¥1,000\/晚/);
  assert.equal(legacyRendered.includes('850'), false, 'a hidden Directrate price must not remain as a comparable lowest price');

  const directrateOnlyCustomer = {
    ...customerHotel,
    rows: [legacyCustomerHistory.rows.at(-1)],
    comparable_groups: [],
  };
  const directrateOnlyRendered = await viewer.evaluate(customer => window.renderAssistantTravelResults([customer]), directrateOnlyCustomer);
  assert.match(directrateOnlyRendered, /当前没有可用的对客酒店报价渠道/);
  for (const forbidden of ['Directrate', 'directrate', '积分渠道', '积分房', '56,000', '标准大床房']) {
    assert.equal(directrateOnlyRendered.includes(forbidden), false, `a Directrate-only customer result must not leave any hint or placeholder: ${forbidden}`);
  }

  // Multi-room condition conflicts must be shown as pending instead of
  // presenting the first room's room/breakfast/cancellation to the whole stay.
  const conditionConflictCustomer = {
    ...customerHotel,
    rows: [{
      ...customerHotel.rows[0],
      channel_label: '海外优惠价',
      offers: [{
        ...customerHotel.rows[0].offers[0],
        price_per_night: 535, total_price: 2140, price_per_room_per_night: 535, price_all_rooms_per_night: 1070,
        room_name: '各房条件不同，待核实', meal_plan: '各房条件不同，待核实', cancel_policy: '各房条件不同，待核实',
        bed_type: undefined,
      }],
    }],
  };
  const conflictRendered = await viewer.evaluate(customer => window.renderAssistantTravelResults([customer]), conditionConflictCustomer);
  assert.ok((conflictRendered.match(/各房条件不同，待核实/g) || []).length >= 3, 'multi-room conflict markers must appear for room, meal and cancellation');
  assert.match(conflictRendered, /2,140/);
  for (const forbidden of ['Standard', 'Breakfast for 2', 'No breakfast', '2027-01-16', '2027-01-15']) {
    assert.equal(conflictRendered.includes(forbidden), false, `multi-room conflict card must not promise the first room's conditions: ${forbidden}`);
  }

  // Cancellation ladders are compared beyond the two displayed tiers. With
  // only the cancellation field conflicting, the room and breakfast stay and
  // the card must show the pending marker instead of the first room's tiers.
  const cancellationLadderCustomer = {
    ...customerHotel,
    rows: [{
      ...customerHotel.rows[0],
      channel_label: '海外优惠价',
      offers: [{
        ...customerHotel.rows[0].offers[0],
        price_per_night: 535, total_price: 2140, price_per_room_per_night: 535, price_all_rooms_per_night: 1070,
        tax_included: true, room_name: 'Deluxe King Room', bed_type: undefined, meal_plan: 'Breakfast for 2',
        cancel_policy: '各房条件不同，待核实', refundable: null,
      }],
    }],
  };
  const ladderRendered = await viewer.evaluate(customer => window.renderAssistantTravelResults([customer]), cancellationLadderCustomer);
  assert.match(ladderRendered, /Deluxe King Room/);
  assert.match(ladderRendered, /Breakfast for 2/);
  assert.match(ladderRendered, /各房条件不同，待核实/);
  assert.match(ladderRendered, /2,140/);
  for (const forbidden of ['2027-01-10', '2027-01-12', '2027-01-15', '取消扣费', '可免费取消']) {
    assert.equal(ladderRendered.includes(forbidden), false, `cancellation-ladder conflict card must not show the first room's tier: ${forbidden}`);
  }

  // A long but identical ladder keeps the shared policy and explicitly warns
  // that one tier exists beyond the two summarized rows.
  const longPolicyCustomer = {
    ...customerHotel,
    rows: [{
      ...customerHotel.rows[0],
      channel_label: '海外优惠价',
      offers: [{
        ...customerHotel.rows[0].offers[0],
        price_per_night: 535, total_price: 2140, price_per_room_per_night: 535, price_all_rooms_per_night: 1070,
        tax_included: true, room_name: 'Deluxe King Room', bed_type: undefined, meal_plan: 'Breakfast for 2',
        cancel_policy: '2027-01-10 18:00 前 取消扣费 CNY0；2027-01-12 18:00 前 取消扣费 CNY200；还有 1 档取消条款待查看',
        refundable: true,
      }],
    }],
  };
  const longPolicyRendered = await viewer.evaluate(customer => window.renderAssistantTravelResults([customer]), longPolicyCustomer);
  assert.match(longPolicyRendered, /还有 1 档取消条款待查看/);
  assert.match(longPolicyRendered, /2027-01-10 18:00/);
  assert.match(longPolicyRendered, /2027-01-12 18:00/);
  assert.match(longPolicyRendered, /2,140/);
  assert.equal(longPolicyRendered.includes('2027-01-15 18:00'), false, 'the summarized third tier must not be presented as fully displayed');
  assert.equal(longPolicyRendered.includes('各房条件不同，待核实'), false, 'an identical long ladder is not a conflict');
  const text = await viewer.locator('#assistantHost').innerText();
  assert.match(text, /Rosewood Guangzhou/);
  assert.match(text, /2027-03-15 → 2027-03-17/);
  assert.match(text, /豪华大床房/);
  assert.match(text, /56,000 分/);
  assert.match(text, /公开住宿价渠道一/);
  assert.match(text, /积分渠道/, 'internal cards keep the real Directrate channel label for employees/admins');
  const desktopOverflow = await viewer.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(desktopOverflow, 0, 'desktop comparison cards must not overflow horizontally');
  await viewer.screenshot({ path: resolve(screenshotDir, 'channel-comparison-desktop.png'), fullPage: true });
  await viewer.setViewportSize({ width: 390, height: 900 });
  await viewer.waitForTimeout(80);
  const mobileOverflow = await viewer.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(mobileOverflow, 0, 'mobile comparison cards must not overflow horizontally');
  await viewer.screenshot({ path: resolve(screenshotDir, 'channel-comparison-mobile.png'), fullPage: true });
  assert.deepEqual(errors, [], `the comparison renderer must not throw page errors: ${errors.join('; ')}`);
  await viewer.close();
}

// View/permission hook compatibility with the existing app.js globals.
{
  const before = apiCalls.filter(call => call.action === 'list').length;
  const hookPage = await context.newPage();
  const errors = [];
  hookPage.on('pageerror', error => errors.push(String(error)));
  await hookPage.setContent(adminHtml({ activeView: 'home', role: 'admin' }), { waitUntil: 'load' });
  await hookPage.addStyleTag({ path: cssPath });
  await hookPage.addScriptTag({ path: jsPath });
  await hookPage.waitForTimeout(120);
  assert.equal(apiCalls.filter(call => call.action === 'list').length, before, 'the manager must not query the API before Settings is opened');
  await hookPage.evaluate(() => window.showView('settings'));
  await hookPage.waitForFunction(() => document.querySelectorAll('.ai-channel-card').length === 10);
  assert.equal(apiCalls.filter(call => call.action === 'list').length, before + 1, 'opening Settings as admin must trigger the channel API load');
  assert.deepEqual(errors, [], `showView hook must not throw: ${errors.join('; ')}`);
  await hookPage.close();
}

{
  const before = apiCalls.filter(call => call.action === 'list').length;
  const hookPage = await context.newPage();
  const errors = [];
  hookPage.on('pageerror', error => errors.push(String(error)));
  await hookPage.setContent(adminHtml({ activeView: 'settings', role: 'user' }), { waitUntil: 'load' });
  await hookPage.addStyleTag({ path: cssPath });
  await hookPage.addScriptTag({ path: jsPath });
  await hookPage.waitForTimeout(120);
  assert.equal(apiCalls.filter(call => call.action === 'list').length, before, 'non-admin users must never load channel management data');
  await hookPage.evaluate(() => {
    currentProfile = { role: 'admin', account_status: 'approved' };
    window.applyFeatureVisibility();
  });
  await hookPage.waitForFunction(() => document.querySelectorAll('.ai-channel-card').length === 10);
  assert.equal(apiCalls.filter(call => call.action === 'list').length, before + 1, 'admin permission becoming available while Settings is open must trigger the channel API load');
  assert.deepEqual(errors, [], `permission hook must not throw: ${errors.join('; ')}`);
  await hookPage.close();
}

await writeFile(resolve(evidenceDir, 'browser-assertions.json'), JSON.stringify({
  passed: true,
  generatedAt: new Date().toISOString(),
  apiActions: apiCalls.map(call => call.action),
  viewAndPermissionHooks: ['showView(settings)', 'applyFeatureVisibility(admin)'],
  screenshots: [
    'screenshots/channel-manager-desktop.png',
    'screenshots/channel-manager-mobile.png',
    'screenshots/channel-comparison-desktop.png',
    'screenshots/channel-comparison-mobile.png',
  ],
}, null, 2));
await page.close();
await browser.close();
console.log('Round 7 browser: admin channel manager, Secret-name-only dialog, save/test/auth hand-offs, responsive layout and multi-source comparison cards passed');
