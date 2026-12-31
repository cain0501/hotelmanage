/**
 * Read-only adapters for API-key / token / OAuth travel sources.
 *
 * Keys and OAuth tokens are supplied by trusted server code only. No function
 * in this file logs or returns a credential. Booking and payment tools are not
 * present in any allowlist.
 */
import { McpHttpClient } from './mcp-http-client.ts';
import {
  asBoolean,
  asNumber,
  asString,
  assertBusinessSuccess,
  bestHotelNameMatchScore,
  cleanSupplierText,
  decideHotelMatch,
  elapsed,
  extractMcpJson,
  failureResult,
  isRecord,
  needsInputResult,
  normalizeMealLabel,
  notFoundResult,
  nowMs,
  okResult,
  parseJsonText,
  parseLocalizedAmount,
  pickSupplierHotelName,
  safeHttpUrl,
} from './travel-adapter-common.ts';
import type { AdapterResult, TravelOffer } from './travel-adapter-common.ts';
import { findMyTourHotel } from './travel-keyless-providers.ts';
import { safeTravelDiagnostic, safeTravelHint, TravelProviderError } from './travel-errors.ts';

const LITEAPI_URL = 'https://mcp.connect.nuitee.com/api/mcp';
const DIRECTRATE_URL = 'https://api.directrate.dev/mcp';
const FLYBEST_URL = 'https://ai.flybest.org/mcp';
const CTRIP_WENDAO_URL = 'https://wendao-skill-prod.ctrip.com/skill/query';

export type LiteApiHotelInput = {
  hotelName: string;
  /** Verified English/alias names from the user's hotel profile. */
  hotelNameAliases?: string[];
  city?: string;
  country?: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  rooms: number;
  children?: number;
  childAges?: number[];
  currency?: string;
  /** Preferred confirmed mapping, when a hotel profile already has a LiteAPI id. */
  providerHotelId?: string;
};

export type DirectRateAwardInput = {
  hotelName: string;
  /** English/alias names used to resolve the Directrate hotel code. */
  hotelNameAliases?: string[];
  city?: string;
  country?: string;
  chain?: string;
  hotelCode?: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  rooms: number;
  childAges?: number[];
  currency?: string;
};

export type CtripWendaoInput = {
  hotelName: string;
  city?: string;
  checkIn?: string;
  checkOut?: string;
  adults?: number;
  rooms?: number;
  children?: number;
  roomType?: string;
  mealPlan?: string;
  currency?: string;
};

export type FlyBestHotelInput = {
  hotelName: string;
  /** Verified English/alias names from the user's hotel profile. */
  hotelNameAliases?: string[];
  city?: string;
  /** ISO country code used when FlyBest's own hotel search is needed. */
  country?: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  currency?: string;
  /** Verified Sabre codes from the hotel profile; when present MyTour is not called again. */
  chainCode?: string;
  hotelCode?: string;
  sabreCode?: string;
};

const nightsFrom = (checkIn: string, checkOut: string): number | null => {
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const nights = Math.round((end - start) / 86400000);
  return nights > 0 ? nights : null;
};

const compactMcp = (url: string, headers: Record<string, string>, fetchImpl?: typeof fetch, timeoutMs = 30000) =>
  new McpHttpClient({
    url,
    headers,
    timeoutMs,
    clientName: 'shayin-travel-readonly',
    clientVersion: '1.0.0',
    fetchImpl,
  });

const LITEAPI_ROOM_NET_TOTAL_FIELDS = ['netTotal', 'net_total', 'totalNet', 'total_net'];
const LITEAPI_RATE_NET_FIELDS = ['netPrice', 'net_price', 'netTotal', 'net_total'];

type LiteApiMoneyReading = {
  amount?: number;
  currency?: string;
  present: boolean;
  invalid: boolean;
  conflict: boolean;
};

function normalizeLiteApiCurrency(value: unknown): string | undefined {
  const code = asString(value);
  if (!code) return undefined;
  const upper = code.trim().toUpperCase();
  return upper === 'RMB' ? 'CNY' : upper;
}

type LiteApiMoneyValue = { amount?: number; currency?: string; conflict?: boolean };

function liteApiTextCurrencies(text: string): Set<string> {
  const currencies = new Set<string>();
  for (const code of text.match(/CNY|RMB|USD|EUR|GBP|HKD|JPY|SGD|THB/gi) || []) {
    const currency = normalizeLiteApiCurrency(code);
    if (currency) currencies.add(currency);
  }
  for (const [symbol, currency] of [['¥', 'CNY'], ['￥', 'CNY'], ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP']] as const) {
    if (text.includes(symbol)) currencies.add(currency);
  }
  return currencies;
}

/**
 * Strict parser for LiteAPI net fields. It must never truncate a localized
 * amount at its first digits. Only fully consumed, unambiguous numeric
 * formats are accepted; currency markers inside the string are collected so
 * an outer currency cannot mask them.
 */
function liteApiParseText(value: string): LiteApiMoneyValue {
  const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!text) return {};
  const currencies = liteApiTextCurrencies(text);
  if (currencies.size > 1) return { conflict: true };
  const numeric = text
    .replace(/CNY|RMB|USD|EUR|GBP|HKD|JPY|SGD|THB/gi, ' ')
    .replace(/[¥￥$€£]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let amount: number | undefined;
  if (/^\d+(?:\.\d+)?$/.test(numeric)) {
    // A single dot before exactly three digits is ambiguous (1.000 could be
    // one or one thousand). Require grouping or a non-ambiguous decimal.
    if (!/^\d+\.\d{3}$/.test(numeric)) amount = Number(numeric);
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(numeric)) {
    amount = Number(numeric.replace(/,/g, ''));
  } else if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(numeric)) {
    const [integer, decimals] = numeric.split(',');
    amount = Number(integer.replace(/\./g, '') + (decimals !== undefined ? `.${decimals}` : ''));
  } else if (/^\d{1,3}(?: \d{3})+(?:[.,]\d+)?$/.test(numeric)) {
    const compact = numeric.replace(/ /g, '');
    const parsed = compact.match(/^(\d+)(?:[.,](\d+))?$/);
    if (parsed) amount = Number(parsed[1] + (parsed[2] !== undefined ? `.${parsed[2]}` : ''));
  }
  if (amount === undefined || !Number.isFinite(amount)) {
    return { ...(currencies.size === 1 ? { currency: Array.from(currencies)[0] } : {}) };
  }
  return {
    amount,
    ...(currencies.size === 1 ? { currency: Array.from(currencies)[0] } : {}),
  };
}

function liteApiMoney(value: unknown): LiteApiMoneyValue {
  if (isRecord(value)) {
    const raw = value.amount ?? value.value ?? value.total;
    const parsed = liteApiMoney(raw);
    const outer = new Set<string>();
    for (const key of ['currency', 'currencyCode', 'currency_code', 'priceCurrency']) {
      const currency = normalizeLiteApiCurrency(value[key]);
      if (currency) outer.add(currency);
    }
    const currencies = new Set(outer);
    if (parsed.currency) currencies.add(parsed.currency);
    if (parsed.conflict || currencies.size > 1) {
      return {
        ...(parsed.amount !== undefined ? { amount: parsed.amount } : {}),
        conflict: true,
      };
    }
    return {
      ...(typeof parsed.amount === 'number' && Number.isFinite(parsed.amount) ? { amount: parsed.amount } : {}),
      ...(currencies.size === 1 ? { currency: Array.from(currencies)[0] } : {}),
    };
  }
  if (typeof value === 'string') return liteApiParseText(value);
  if (typeof value === 'number' && Number.isFinite(value)) return { amount: value };
  return {};
}

/**
 * Read explicit net-named fields from one container. Multiple present net
 * fields must agree; zero/negative/NaN amounts and differing currencies are
 * conflicts. Retail prices and commission fields are deliberately never read.
 */
function liteApiReadNetFields(container: Record<string, unknown>, keys: string[]): LiteApiMoneyReading {
  const amounts: number[] = [];
  const currencies = new Set<string>();
  let present = false;
  let invalid = false;
  let conflict = false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(container, key)) continue;
    const raw = container[key];
    if (raw === undefined || raw === null || raw === '') continue;
    present = true;
    const parsed = liteApiMoney(raw);
    if (parsed.conflict) {
      conflict = true;
      invalid = true;
    }
    if (parsed.currency) currencies.add(parsed.currency);
    if (parsed.amount === undefined || !Number.isFinite(parsed.amount) || parsed.amount <= 0) {
      invalid = true;
      continue;
    }
    if (!parsed.conflict) amounts.push(Math.round((parsed.amount + Number.EPSILON) * 100) / 100);
  }
  if (!amounts.length) {
    return {
      ...(currencies.size === 1 ? { currency: Array.from(currencies)[0] } : {}),
      present,
      invalid,
      conflict: conflict || currencies.size > 1,
    };
  }
  const amount = amounts[0];
  conflict = conflict || amounts.some(item => Math.abs(item - amount) > 0.01) || currencies.size > 1;
  return {
    amount,
    ...(currencies.size === 1 ? { currency: Array.from(currencies)[0] } : {}),
    present,
    invalid,
    conflict,
  };
}

function liteApiDeclaredCurrencies(
  roomType: Record<string, unknown>,
  rates: Record<string, unknown>[],
): Set<string> {
  const currencies = new Set<string>();
  const add = (value: unknown) => {
    const currency = normalizeLiteApiCurrency(value);
    if (currency) currencies.add(currency);
  };
  const addMoney = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) addMoney(item);
      return;
    }
    if (isRecord(value)) {
      add(value.currency);
      add(value.currencyCode);
      add(value.currency_code);
      add(value.priceCurrency);
      add(liteApiMoney(value).currency);
      return;
    }
    if (typeof value === 'string') add(liteApiMoney(value).currency);
  };
  for (const container of [roomType, ...rates]) {
    add(container.currency);
    add(container.currencyCode);
    add(container.currency_code);
    add(container.priceCurrency);
    addMoney(container.offerRetailRate);
    const retail = isRecord(container.retailRate) ? container.retailRate : null;
    if (retail) {
      add(retail.currency);
      add(retail.currencyCode);
      add(retail.currency_code);
      add(retail.priceCurrency);
      addMoney(retail.total);
    }
  }
  return currencies;
}

/**
 * Tax inclusion needs explicit boolean evidence for every returned room and
 * every returned tax item. A missing list, an empty list for any room, or an
 * omitted `included` makes the tax basis unknown; it is never treated as
 * included. This prevents a room with no tax items from making the whole
 * booking look tax-included by vacuous `every()`.
 */
function liteApiTaxIncluded(rates: Record<string, unknown>[]): boolean | null {
  let allIncluded = true;
  let itemCount = 0;
  for (const rate of rates) {
    const retail = isRecord(rate.retailRate) ? rate.retailRate : null;
    if (!retail || !Array.isArray(retail.taxesAndFees)) return null;
    if (!retail.taxesAndFees.length) return null;
    for (const item of retail.taxesAndFees) {
      if (!isRecord(item)) return null;
      if (typeof item.included !== 'boolean') return null;
      itemCount += 1;
      if (item.included !== true) allIncluded = false;
    }
  }
  return itemCount > 0 ? allIncluded : null;
}

const roundMoney = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

function liteApiHotelList(payload: Record<string, unknown>): Record<string, unknown>[] {
  const direct = payload.data;
  if (Array.isArray(direct)) return direct.filter(isRecord);
  if (isRecord(direct)) {
    for (const key of ['rates', 'hotels', 'data']) {
      if (Array.isArray(direct[key])) return (direct[key] as unknown[]).filter(isRecord);
    }
    if (direct.hotelId) return [direct];
  }
  if (Array.isArray(payload.rates)) return payload.rates.filter(isRecord);
  if (Array.isArray(payload.hotels)) return payload.hotels.filter(isRecord);
  return [];
}

function liteApiHotelNames(payload: Record<string, unknown>): Map<string, string> {
  const map = new Map<string, string>();
  const containers: unknown[] = [payload.hotels, payload.data, payload.rates];
  for (const container of containers) {
    const list = Array.isArray(container)
      ? container
      : isRecord(container) && Array.isArray(container.hotels) ? container.hotels : [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const id = asString(item.id) || asString(item.hotelId);
      const name = asString(item.name) || asString(item.hotelName);
      if (id && name) map.set(id, name);
    }
  }
  return map;
}

type LiteApiCancellationView = {
  refundable: boolean | null;
  text?: string;
  signature: string;
  tag: string;
};

function cancellationFromLiteApi(rate: Record<string, unknown>): LiteApiCancellationView {
  const policy = isRecord(rate.cancellationPolicies) ? rate.cancellationPolicies : {};
  const rawTag = asString(policy.refundableTag) || '';
  const tag = rawTag.trim().toUpperCase();
  const refundable = tag === 'RFN' ? true : tag === 'NRFN' ? false : null;
  const rawInfos = Array.isArray(policy.cancelPolicyInfos) ? policy.cancelPolicyInfos : [];
  const infos = rawInfos.filter(isRecord);
  const key = (value: unknown) => (asString(value) || '').trim().toLowerCase().replace(/\s+/g, ' ');
  // Compare the complete structured ladder — every tier's time, amount,
  // currency and billing type plus the refundable tag — before any display
  // text is shortened to two summary rows.
  const signature = JSON.stringify({
    tag,
    invalidTiers: rawInfos.length - infos.length,
    tiers: infos.map(info => ({
      time: key(info.cancelTime),
      amount: (() => {
        const value = asNumber(info.amount);
        return value !== undefined && Number.isFinite(value) ? String(value) : '';
      })(),
      currency: normalizeLiteApiCurrency(info.currency) || '',
      type: key(info.type),
    })),
  });
  const parts = infos.slice(0, 2).map((info) => {
    const time = asString(info.cancelTime);
    const amount = asNumber(info.amount);
    const currency = asString(info.currency);
    const type = asString(info.type);
    const penalty = amount === undefined ? '' : type === 'percentage' ? `${amount}%` : `${currency || ''}${amount}`.trim();
    return [time ? `${time} 前` : '', penalty ? `取消扣费 ${penalty}` : ''].filter(Boolean).join(' ');
  }).filter(Boolean);
  if (refundable === false && !parts.length) parts.unshift('不可退款');
  const hiddenTiers = Math.max(0, rawInfos.length - 2);
  if (hiddenTiers > 0) parts.push(`还有 ${hiddenTiers} 档取消条款待查看`);
  return {
    refundable,
    tag,
    signature,
    ...(parts.length ? { text: parts.join('；') } : tag ? { text: tag === 'RFN' ? '可退款' : tag === 'NRFN' ? '不可退款' : rawTag.trim() } : {}),
  };
}

function liteApiOfferFromRoomType(
  roomType: Record<string, unknown>,
  hotelId: string | undefined,
  nights: number,
  rooms: number,
  sandbox: boolean,
): TravelOffer | null {
  const rates = Array.isArray(roomType.rates) ? roomType.rates.filter(isRecord) : [];
  if (!rates.length) return null;
  const roomTotal = liteApiReadNetFields(roomType, LITEAPI_ROOM_NET_TOTAL_FIELDS);
  const rateReadings = rates.map((rate) => {
    const occupancy = asNumber(rate.occupancyNumber);
    return {
      reading: liteApiReadNetFields(rate, LITEAPI_RATE_NET_FIELDS),
      occupancy: occupancy !== undefined && Number.isInteger(occupancy) ? occupancy : undefined,
    };
  });
  const currencies = liteApiDeclaredCurrencies(roomType, rates);
  if (roomTotal.currency) currencies.add(roomTotal.currency);
  for (const item of rateReadings) {
    if (item.reading.currency) currencies.add(item.reading.currency);
  }
  const currency = currencies.size === 1 ? Array.from(currencies)[0] : undefined;
  const rateInvalid = rateReadings.some(item => item.reading.invalid || item.reading.conflict);
  const allRatesHaveNet = rateReadings.every(item =>
    item.reading.present && item.reading.amount !== undefined && !item.reading.invalid && !item.reading.conflict);
  const roomOccupancies = rateReadings.map(item => item.occupancy);
  let roomDetailsComplete = false;
  if (rooms === 1) {
    roomDetailsComplete = rateReadings.length === 1
      && (roomOccupancies[0] === undefined || roomOccupancies[0] === 1);
  } else {
    roomDetailsComplete = rateReadings.length === rooms
      && roomOccupancies.every(value => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= rooms)
      && new Set(roomOccupancies).size === rooms;
  }
  // Net-price coverage additionally requires a verified per-room net amount.
  // Room-condition/tax coverage only needs an unambiguous one-entry-per-room
  // mapping, so a supplier full-stay total with room details but no per-room
  // net fields can still keep the room conditions below.
  const coverageComplete = allRatesHaveNet && roomDetailsComplete;
  const componentSum = coverageComplete
    ? roundMoney(rateReadings.reduce((sum, item) => sum + (item.reading.amount as number), 0))
    : undefined;
  const totalValid = roomTotal.present && !roomTotal.invalid && !roomTotal.conflict && roomTotal.amount !== undefined;
  let netTotal: number | undefined;
  let netSource: 'room_total' | 'rate_sum' | undefined;
  if (currencies.size !== 1 || rateInvalid) {
    // An inconsistent or partial response must not become a definite cost.
    netTotal = undefined;
  } else if (totalValid) {
    // The explicit full-stay net total wins. If every room has a verified
    // component, it must agree with the total; otherwise the price is pending.
    if (coverageComplete && componentSum !== undefined && Math.abs(componentSum - (roomTotal.amount as number)) > 0.01) {
      netTotal = undefined;
    } else {
      netTotal = roundMoney(roomTotal.amount as number);
      netSource = 'room_total';
    }
  } else if (!roomTotal.present && coverageComplete && componentSum !== undefined) {
    // Only sum components when they cover every room exactly once.
    netTotal = componentSum;
    netSource = 'rate_sum';
  }
  const netKnown = netTotal !== undefined && Boolean(currency);
  const pricePerNight = netKnown
    ? roundMoney((netTotal as number) / Math.max(1, nights) / Math.max(1, rooms))
    : undefined;
  // A roomType can contain one rate entry per room. Only keep a single
  // room/meal/cancellation promise for the whole stay when every room agrees;
  // otherwise mark the conflicting field as pending instead of copying the
  // first room's conditions onto the entire booking.
  const LITEAPI_ROOM_CONDITION_CONFLICT = '各房条件不同，待核实';
  const roomNames = rates.map(rate => asString(rate.name) || '');
  const roomNameConflict = new Set(roomNames.map(value => value.trim().toLowerCase())).size > 1;
  const roomName = !roomDetailsComplete || roomNameConflict
    ? LITEAPI_ROOM_CONDITION_CONFLICT
    : (roomNames.map(value => value.trim()).find(Boolean) || asString(roomType.name) || '房型名称未返回');

  const boardNames = rates.map(rate => asString(rate.boardName) || asString(rate.boardType) || '');
  const boardConflict = new Set(boardNames.map(value => value.trim().toLowerCase())).size > 1;
  const commonBoard = boardNames.map(value => value.trim()).find(Boolean) || '';
  const boardName = !roomDetailsComplete || boardConflict ? LITEAPI_ROOM_CONDITION_CONFLICT : commonBoard;
  const mealPlan = !roomDetailsComplete || boardConflict ? LITEAPI_ROOM_CONDITION_CONFLICT : normalizeMealLabel(commonBoard);

  const cancelViews = rates.map(rate => cancellationFromLiteApi(rate));
  const cancelConflict = new Set(cancelViews.map(view => view.signature)).size > 1;
  const cancellationPolicy = !roomDetailsComplete || cancelConflict ? LITEAPI_ROOM_CONDITION_CONFLICT : cancelViews[0]?.text;
  const refundable = !roomDetailsComplete || cancelConflict ? null : (cancelViews[0]?.refundable ?? null);
  const commonRefundableTag = roomDetailsComplete && !cancelConflict && cancelViews.every(view => view.tag === cancelViews[0]?.tag)
    ? cancelViews[0]?.tag
    : undefined;
  const taxIncluded = roomDetailsComplete ? liteApiTaxIncluded(rates) : null;
  return {
    priceKind: 'cash',
    currency,
    pricePerNight,
    totalPrice: netTotal,
    totalIsEstimate: false,
    priceBasis: 'net_estimate',
    taxIncluded,
    roomName,
    roomNameEn: roomName,
    mealPlan,
    cancellationPolicy,
    refundable,
    inventoryStatus: 'unknown',
    isOnRequest: null,
    isSandbox: sandbox,
    netTotalPrice: netTotal,
    netKnown,
    hotelName: undefined,
    providerHotelId: hotelId,
    priceNote: [
      'LiteAPI 供应商净价，净价即成本',
      netKnown
        ? `全程净价 ${roundMoney(netTotal as number)}${currency ? ` ${currency}` : ''}（${nights} 晚 × ${rooms} 间，${netSource === 'room_total' ? '供应商全程净总价' : '按完整房间净价合计'}）`
        : '净价金额、币种或覆盖范围无法核实，待核价，不对客报价',
      sandbox ? '沙盒价格，不承诺真实可订' : '请以预订/确认时价格为准',
      boardName ? `餐食：${boardName}` : '',
    ].filter(Boolean).join('；'),
    ...(commonRefundableTag
      ? { rawDetails: { refundableTag: commonRefundableTag } }
      : {}),
  } satisfies TravelOffer;
}

export async function queryLiteApiHotel(
  input: LiteApiHotelInput,
  options: { apiKey: string; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<AdapterResult<TravelOffer>> {
  const startedAt = nowMs();
  if (!options.apiKey) return failureResult('liteapi', startedAt, '缺少服务端 LITEAPI_API_KEY');
  if (!asString(input.hotelName)) return needsInputResult('liteapi', startedAt, '需要酒店名称');
  const nights = nightsFrom(input.checkIn, input.checkOut);
  if (!nights) return needsInputResult('liteapi', startedAt, 'LiteAPI 查询需要有效的入住和退房日期');
  const requestedRooms = Math.trunc(Number(input.rooms) || 1);
  const requestedAdults = Math.trunc(Number(input.adults) || 2);
  const childAges = Array.isArray(input.childAges) ? input.childAges.map(age => Math.trunc(Number(age))) : [];
  const childCount = Math.max(0, Math.trunc(Number(input.children) || 0));
  if (requestedRooms < 1 || requestedRooms > 8) return needsInputResult('liteapi', startedAt, 'LiteAPI 仅支持 1-8 间房，请调整间数后重试。');
  if (requestedAdults < 1 || requestedAdults > 16) return needsInputResult('liteapi', startedAt, 'LiteAPI 每间房仅支持 1-16 位成人，请调整人数后重试。');
  if (childCount > 8 || childAges.some(age => !Number.isInteger(age) || age < 0 || age > 17)) {
    return needsInputResult('liteapi', startedAt, 'LiteAPI 儿童人数或年龄超出支持范围（0-17 岁，最多 8 位）。');
  }
  if (childCount > 0 && childAges.length === 0) return needsInputResult('liteapi', startedAt, '携带儿童时需要提供儿童年龄数组');
  if (childCount > 0 && childAges.length !== childCount) return needsInputResult('liteapi', startedAt, '儿童人数必须与儿童年龄数量一致，未减少人数或继续查询。');
  const rooms = requestedRooms;
  const adults = requestedAdults;
  const supplierHotelName = pickSupplierHotelName(input.hotelName, input.hotelNameAliases);
  const occupancies = Array.from({ length: rooms }, (_, index) => ({
    adults,
    ...(index === 0 && childAges.length ? { children: childAges } : {}),
  }));
  try {
    const client = compactMcp(LITEAPI_URL, { 'X-API-Key': options.apiKey }, options.fetchImpl, options.timeoutMs ?? 40000);
    const args: Record<string, unknown> = {
      hotelName: supplierHotelName,
      ...(input.city ? { cityName: input.city } : {}),
      // LiteAPI uses cityName + countryCode as its location search. The
      // product's default market is China when the model did not supply a
      // country; international queries should provide their own ISO code.
      countryCode: String(input.country || 'CN').toUpperCase().slice(0, 2),
      checkin: input.checkIn,
      checkout: input.checkOut,
      occupancies,
      currency: String(input.currency || 'CNY').toUpperCase(),
      guestNationality: 'CN',
      timeout: 12,
      // Vendor default is 100. The former value of 5 capped rates before our
      // room/meal/cancellation matching could see higher-priced plan types.
      // (The vendor may still reduce this for 50+ hotel searches.)
      maxRatesPerHotel: 100,
      roomMapping: true,
      includeHotelData: true,
    };
    const payloadRaw = assertBusinessSuccess(extractMcpJson(await client.callTool('post_hotels_rates', args), 'LiteAPI'), 'LiteAPI');
    if (!isRecord(payloadRaw)) throw new Error('LiteAPI 返回格式无法识别');
    const payload = payloadRaw;
    const hotelList = liteApiHotelList(payload);
    if (!hotelList.length) return notFoundResult('liteapi', startedAt, 'LiteAPI 未返回匹配酒店的房型价格');
    const nameMap = liteApiHotelNames(payload);
    const hotelIdOf = (item: Record<string, unknown>) => asString(item.hotelId) || asString(item.id);
    const hotelNameOf = (item: Record<string, unknown>) => {
      const id = hotelIdOf(item) || '';
      return nameMap.get(id) || asString(item.hotelName) || asString(item.name);
    };
    const hotelCityOf = (item: Record<string, unknown>) => {
      const hotelData = isRecord(item.hotelData) ? item.hotelData : {};
      const address = isRecord(item.address) ? item.address : {};
      return asString(item.city) || asString(item.cityName) || asString(hotelData.city)
        || asString(hotelData.cityName) || asString(address.city);
    };
    const identity = decideHotelMatch(hotelList, input.hotelName, {
      city: input.city,
      nameOf: hotelNameOf,
      cityOf: hotelCityOf,
      idOf: hotelIdOf,
      confirmedProviderId: input.providerHotelId,
      minimumScore: 0.9,
      alternateQueries: [supplierHotelName, ...(input.hotelNameAliases || [])],
    });
    if (identity.status === 'ambiguous') {
      return needsInputResult('liteapi', startedAt, 'LiteAPI 返回多家相近酒店，无法确认具体酒店；需人工确认酒店身份后再查询，未返回价格。');
    }
    if (identity.status !== 'matched') {
      return notFoundResult('liteapi', startedAt, `LiteAPI 返回 ${hotelList.length} 家酒店但未匹配到目标酒店（城市或酒店名不一致），未返回价格`);
    }
    const selected = identity.item;
    const selectedName = hotelNameOf(selected) || input.hotelName;
    const roomTypes = Array.isArray(selected.roomTypes) ? selected.roomTypes.filter(isRecord) : [];
    const sandbox = Boolean(
      payload.sandbox === true || payload.isSandbox === true
      || selected.sandbox === true || selected.isSandbox === true
      || /^sand_/i.test(options.apiKey),
    );
    const offers = roomTypes
      .map(roomType => liteApiOfferFromRoomType(roomType, asString(selected.hotelId), nights, rooms, sandbox))
      .filter((offer): offer is TravelOffer => offer !== null)
      .map(offer => ({ ...offer, hotelName: selectedName || input.hotelName }))
      .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity));
    return okResult('liteapi', startedAt, offers, {
      selected_hotel_name: selectedName,
      provider_hotel_id: asString(selected.hotelId),
      sandbox,
      net_cost_verified: offers.some(offer => offer.netKnown === true),
      net_cost_pending: offers.filter(offer => offer.netKnown !== true).length,
      identity_verified: true,
      ...(upstreamTruncatedFlag(payload) ? { upstream_truncated: true } : {}),
      note: sandbox
        ? 'LiteAPI 沙盒价格，不是真实可订报价；仅用于接口验证。'
        : 'LiteAPI 供应商净价即成本；净价金额、币种或房间覆盖范围不明确时显示待核价，实际以确认单为准。',
    });
  } catch (error) {
    return failureResult('liteapi', startedAt, safeTravelHint('LiteAPI', error), undefined, safeTravelDiagnostic(error));
  }
}

const DIRECTRATE_CHAINS = new Set([
  'marriott', 'hilton', 'hyatt', 'ihg', 'wyndham', 'choice', 'radisson', 'iprefer', 'melia',
  'premierinn', 'bestwestern', 'booking', 'expedia', 'hotelscom', 'ctrip', 'agoda',
]);

type DirectRateHotelCandidate = {
  code: string;
  name: string;
  brand?: string;
  city?: string;
};

/**
 * Resolve the chain's hotel code from its own hotels tool. This is an explicit
 * read-only lookup (one Directrate search credit) performed only after the
 * user's hotel query selected Directrate; the owner accepted that cost.
 */
async function findDirectRateHotelCandidates(
  client: McpHttpClient,
  chain: string,
  query: string,
): Promise<DirectRateHotelCandidate[]> {
  const result = await client.callTool('hotels', { chain, q: query, limit: 5 });
  const payload = assertBusinessSuccess(extractMcpJson(result, 'Directrate'), 'Directrate');
  const rows = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.hotels)
      ? payload.hotels
      : isRecord(payload) && Array.isArray(payload.results)
        ? payload.results
        : isRecord(payload) && Array.isArray(payload.items)
          ? payload.items
          : isRecord(payload) && Array.isArray(payload.data)
            ? payload.data
            : [];
  return rows.filter(isRecord).flatMap((row) => {
    const code = asString(row.code) || asString(row.hotel_code) || asString(row.hotelCode);
    const name = asString(row.name) || asString(row.hotel_name) || asString(row.hotelName);
    if (!code || !name) return [];
    return [{
      code,
      name,
      brand: asString(row.brand) || undefined,
      city: asString(row.city) || asString(row.city_name) || undefined,
    }];
  });
}

export async function queryDirectRateAward(
  input: DirectRateAwardInput,
  options: { apiKey: string; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<AdapterResult<TravelOffer>> {
  const startedAt = nowMs();
  if (!options.apiKey) return failureResult('directrate', startedAt, '缺少服务端 DIRECTRATE_API_KEY');
  const chain = String(input.chain || '').trim().toLowerCase();
  if (!chain) {
    return needsInputResult(
      'directrate',
      startedAt,
      'Directrate 积分房需要酒店集团（chain），如 marriott / hyatt / hilton / ihg。请告知酒店集团，或提供 Directrate 酒店代码；本系统不会猜测集团。',
    );
  }
  if (!DIRECTRATE_CHAINS.has(chain)) return needsInputResult('directrate', startedAt, `不支持的 Directrate 酒店集团：${chain}`);
  const nights = nightsFrom(input.checkIn, input.checkOut);
  if (!nights) return needsInputResult('directrate', startedAt, 'Directrate 查询需要有效的入住和退房日期');
  const rooms = Math.trunc(Number(input.rooms) || 1);
  const adults = Math.trunc(Number(input.adults) || 2);
  const childAges = Array.isArray(input.childAges)
    ? input.childAges.map(age => Math.trunc(Number(age)))
    : [];
  if (rooms < 1 || rooms > 8) return needsInputResult('directrate', startedAt, 'Directrate 仅支持 1-8 间房，请调整间数后重试。');
  if (adults < 1 || adults > 8) return needsInputResult('directrate', startedAt, 'Directrate 每间房仅支持 1-8 位成人，请调整人数后重试。');
  if (childAges.length > 8 || childAges.some(age => !Number.isInteger(age) || age < 0 || age > 17)) {
    return needsInputResult('directrate', startedAt, 'Directrate 儿童人数或年龄超出支持范围（0-17 岁，最多 8 位）。');
  }
  try {
    const client = compactMcp(DIRECTRATE_URL, { 'x-api-key': options.apiKey }, options.fetchImpl, options.timeoutMs ?? 35000);
    let hotelCode = asString(input.hotelCode);
    let providerResolutionUsed = false;
    if (!hotelCode) {
      const supplierHotelName = pickSupplierHotelName(input.hotelName, input.hotelNameAliases);
      const query = input.city && !supplierHotelName.toLowerCase().includes(input.city.toLowerCase())
        ? `${supplierHotelName}, ${input.city}`
        : supplierHotelName;
      const candidates = await findDirectRateHotelCandidates(client, chain, query);
      const aliases = [supplierHotelName, ...(input.hotelNameAliases || [])];
      const scored = candidates
        .map(candidate => ({
          candidate,
          score: bestHotelNameMatchScore(input.hotelName, candidate.name, aliases),
        }))
        .sort((left, right) => right.score - left.score);
      const best = scored[0];
      const second = scored[1];
      if (!best || best.score < 0.8) {
        return needsInputResult(
          'directrate',
          startedAt,
          candidates.length
            ? `Directrate 未匹配到目标酒店代码（返回 ${candidates.length} 家候选）；请确认酒店英文名或集团，或直接提供 Directrate 酒店代码。`
            : 'Directrate 未按酒店名/城市找到酒店代码；请确认酒店英文名或集团，或直接提供 Directrate 酒店代码。',
        );
      }
      if (second && Math.abs(best.score - second.score) < 0.05) {
        return needsInputResult(
          'directrate',
          startedAt,
          `Directrate 匹配到多家相近酒店（${candidates.slice(0, 5).map(candidate => candidate.name).join('、')}）；请确认具体酒店或提供 Directrate 酒店代码。`,
        );
      }
      hotelCode = best.candidate.code;
      providerResolutionUsed = true;
    }
    const occupancy = {
      adults,
      ...(childAges.length ? { children: childAges } : {}),
      rooms,
    };
    const payloadRaw = assertBusinessSuccess(extractMcpJson(await client.callTool('award', {
      chain,
      hotel_code: hotelCode,
      checkin: input.checkIn,
      los: nights,
      occupancy,
      currency: String(input.currency || 'CNY').toUpperCase(),
    }), 'Directrate'), 'Directrate');
    if (!isRecord(payloadRaw)) throw new Error('Directrate 积分返回格式无法识别');
    const payload = payloadRaw;
    const status = asString(payload.status) || '';
    const creditsCharged = asNumber(payload.credits_charged);
    const hotel = isRecord(payload.hotel) ? payload.hotel : {};
    const hotelName = asString(hotel.name) || input.hotelName;
    const cash = isRecord(payload.cash_comparison) ? payload.cash_comparison : {};
    const cashCurrency = asString(cash.currency);
    const lowestCash = asNumber(cash.lowest_cash_after_tax) ?? asNumber(cash.lowest_cash);
    const cpp = asNumber(payload.cpp);
    if (status && !['available', 'ok', 'success'].includes(status.toLowerCase())) {
      return notFoundResult('directrate', startedAt, 'Directrate 未返回可用积分房。', {
        chain, hotel_code: hotelCode, credits_charged: creditsCharged,
      });
    }
    const rawRates = Array.isArray(payload.award_rates) ? payload.award_rates.filter(isRecord) : [];
    let offers: TravelOffer[] = rawRates.map((rate): TravelOffer | null => {
      const pointsPerNight = asNumber(rate.points_per_night);
      if (pointsPerNight === undefined || !(pointsPerNight > 0)) return null;
      const currency = asString(rate.currency) || cashCurrency || String(input.currency || 'CNY');
      const roomsLeft = asNumber(rate.rooms_left);
      return {
        priceKind: 'points',
        currency,
        pointsPerNight,
        pointsTotal: asNumber(rate.points_total) ?? pointsPerNight * nights * rooms,
        cashCopay: asNumber(rate.cash_copay),
        cashFees: asNumber(rate.taxes_fees),
        awardType: asString(rate.award_type),
        centsPerPoint: cpp,
        lowestCash,
        lowestCashCurrency: cashCurrency,
        awardProgram: chain,
        roomName: asString(rate.room_name) || '积分房（房型未返回）',
        cancellationPolicy: undefined,
        refundable: null,
        inventoryStatus: typeof roomsLeft === 'number' && Number.isInteger(roomsLeft) && roomsLeft >= 0 ? 'known' : 'unknown',
        inventoryRemaining: typeof roomsLeft === 'number' && Number.isInteger(roomsLeft) && roomsLeft >= 0 ? roomsLeft : null,
        hotelName,
        providerHotelId: hotelCode,
        priceNote: `积分房：${pointsPerNight} 分/晚${asString(rate.award_type) ? `（${asString(rate.award_type)}）` : ''}；${typeof cpp === 'number' ? `约 ${cpp} 美分/积分估值；` : ''}取消与入住条款以酒店集团为准`,
        rawDetails: {
          room_code: asString(rate.room_code),
          rate_name: asString(rate.rate_name),
          taxes_fees: asNumber(rate.taxes_fees),
          cash_comparison: cash,
          credits_charged: creditsCharged,
        },
      } satisfies TravelOffer;
    }).filter((offer): offer is TravelOffer => offer !== null)
      .sort((a, b) => (a!.pointsPerNight || Infinity) - (b!.pointsPerNight || Infinity))
      ;
    if (!offers.length && payload.lowest_points !== null && payload.lowest_points !== undefined) {
      const lowestPoints = asNumber(payload.lowest_points);
      if (lowestPoints && lowestPoints > 0) {
        offers = [{
          priceKind: 'points',
          currency: cashCurrency || String(input.currency || 'CNY'),
          pointsPerNight: lowestPoints,
          pointsTotal: asNumber(payload.lowest_points_total) ?? lowestPoints * nights * rooms,
          cashCopay: asNumber(payload.cash_copay),
          cashFees: asNumber(payload.taxes_fees),
          awardType: 'lowest_points',
          centsPerPoint: cpp,
          lowestCash,
          lowestCashCurrency: cashCurrency,
          awardProgram: chain,
          roomName: '最低积分房（房型未返回）',
          refundable: null,
          inventoryStatus: 'unknown',
          isOnRequest: null,
          hotelName,
          providerHotelId: hotelCode,
          priceNote: '仅返回最低积分值，房型和取消条款未返回；以酒店集团规则为准',
          rawDetails: { cash_comparison: cash },
        }];
      }
    }
    return okResult('directrate', startedAt, offers, {
      chain,
      hotel_code: hotelCode,
      hotel_name: hotelName,
      provider_resolution_used: providerResolutionUsed,
      credits_charged: creditsCharged,
      note: 'Directrate 积分房只读参考；积分房会消耗账户 credits。',
    });
  } catch (error) {
    return failureResult('directrate', startedAt, safeTravelHint('Directrate', error), undefined, safeTravelDiagnostic(error));
  }
}

function narrativeText(value: unknown, maxLength = 4000): string {
  const text = String(value ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.slice(0, maxLength);
}

export async function queryCtripWendao(
  input: CtripWendaoInput,
  options: { token: string; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<AdapterResult<TravelOffer>> {
  const startedAt = nowMs();
  if (!options.token) return failureResult('ctrip', startedAt, '缺少服务端 CTRIP_WENDAO_TOKEN');
  if (!asString(input.hotelName)) return needsInputResult('ctrip', startedAt, '需要酒店名称');
  const rooms = input.rooms && input.rooms > 1 ? Math.trunc(input.rooms) : 1;
  const occupancyPart = rooms > 1
    ? `${rooms}间房，每间${input.adults || 2}位成人${input.children ? `，共${input.children}位儿童` : ''}`
    : `${input.rooms ? `${input.rooms}间房` : ''}${input.rooms && input.adults ? '、' : ''}${input.adults ? `${input.adults}位成人` : ''}${input.children ? `${input.adults ? '，' : ''}${input.children}位儿童` : ''}`;
  const queryParts = [
    `请查询${input.hotelName}${input.city ? `（${input.city}）` : ''}`,
    input.checkIn && input.checkOut ? `${input.checkIn}入住、${input.checkOut}离店` : '近期',
    occupancyPart,
    input.roomType ? `房型：${input.roomType}` : '',
    input.mealPlan ? `餐食：${input.mealPlan}` : '',
    '只查询公开价格参考，不预订、不下单；请说明房型、早餐、取消条款等已知条件以及价格口径。',
  ].filter(Boolean);
  const query = queryParts.join('，');
  const controller = new AbortController();
  const timeoutMs = Math.min(45000, Math.max(5000, options.timeoutMs || 40000));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await (options.fetchImpl || fetch)(CTRIP_WENDAO_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
      },
      body: JSON.stringify({ query }),
      signal: controller.signal,
      redirect: 'error',
    });
    const rawText = (await response.text()).slice(0, 60000);
    if (!response.ok) {
      throw new TravelProviderError(`HTTP_${response.status}`, '问道返回 HTTP 错误', response.status);
    }
    const trimmed = rawText.trim();
    if (!trimmed) throw new Error('问道返回空响应');
    let summary = trimmed;
    if (/^[\[{]/.test(trimmed)) {
      const parsed = parseJsonText(trimmed);
      if (isRecord(parsed)) {
        if (parsed.success === false || parsed.error || parsed.code && Number(parsed.code) >= 400) {
          throw new TravelProviderError('BUSINESS_ERROR', '问道返回错误');
        }
        const candidate = parsed.answer ?? parsed.content ?? parsed.data ?? parsed.result ?? parsed.message;
        if (typeof candidate === 'string' && candidate.trim()) summary = candidate;
        else if (isRecord(candidate)) {
          const nested = candidate.answer ?? candidate.content ?? candidate.text ?? candidate.summary;
          if (typeof nested === 'string' && nested.trim()) summary = nested;
          else summary = cleanSupplierText(JSON.stringify(candidate), 4000) || trimmed;
        }
      }
    }
    const text = narrativeText(summary, 4000);
    if (!text) throw new Error('问道返回内容为空');
    if (/invalid token|unauthorized|forbidden|expired/i.test(text.slice(0, 600)) && text.length < 1000) {
      throw new TravelProviderError('AUTH_UNAVAILABLE', '问道授权异常');
    }
    const offer: TravelOffer = {
      priceKind: 'reference_text',
      currency: String(input.currency || 'CNY').toUpperCase(),
      roomName: '自然语言摘要（非结构化报价）',
      refundable: null,
      inventoryStatus: 'unknown',
      isOnRequest: null,
      hotelName: input.hotelName,
      referenceText: text,
      priceNote: '携程问道自然语言摘要，不是结构化房型/餐食/取消条款报价；精确价格和条件需到携程酒店页面核对。',
    };
    return okResult('ctrip', startedAt, [offer], {
      query,
      structured: false,
      note: '问道只读查询；未从自然语言中提取或猜测结构化价格。',
    });
  } catch (error) {
    if (controller.signal.aborted) return failureResult('ctrip', startedAt, `问道查询超时（${timeoutMs}ms）`);
    return failureResult('ctrip', startedAt, safeTravelHint('问道', error), undefined, safeTravelDiagnostic(error));
  } finally {
    clearTimeout(timer);
  }
}

function flyBestPrice(value: unknown, currencyFromRecord?: string): { amount?: number; currency?: string } {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { amount: value };
  }
  if (typeof value === 'string') {
    const parsed = parseLocalizedAmount(value);
    if (parsed.amount === undefined) return {};
    return { amount: parsed.amount, currency: parsed.currency || currencyFromRecord };
  }
  if (isRecord(value)) {
    const amount = asNumber(value.amount ?? value.price ?? value.value ?? value.total);
    if (amount === undefined) return {};
    return { amount, currency: asString(value.currency) || currencyFromRecord };
  }
  return {};
}

function findFlyBestRateRecords(payload: unknown, depth = 0): Record<string, unknown>[] {
  if (!payload || depth > 6) return [];
  if (Array.isArray(payload)) {
    const records = payload.filter(isRecord);
    const priced = records.filter(record => {
      const keys = Object.keys(record).map(key => key.toLowerCase());
      return keys.some(key => /(price|total|amount|rate_value|nightly|night)/.test(key))
        && keys.some(key => /(room|rate|offer|plan|name|type)/.test(key));
    });
    if (priced.length) return priced;
    return records.flatMap(item => findFlyBestRateRecords(item, depth + 1));
  }
  if (!isRecord(payload)) return [];
  const arrays: Record<string, unknown>[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (!Array.isArray(value)) continue;
    if (!/(rate|offer|room|option|result|data|plan|hotel)/i.test(key)) continue;
    const found = findFlyBestRateRecords(value, depth + 1);
    if (found.length) arrays.push(...found);
  }
  if (arrays.length) return arrays;
  // Some tools wrap the useful object in `data`, `result` or `content`.
  for (const key of ['data', 'result', 'hotel', 'hotel_rates', 'rates']) {
    const nested = payload[key];
    if (nested && typeof nested === 'object') {
      const found = findFlyBestRateRecords(nested, depth + 1);
      if (found.length) return found;
    }
  }
  return [];
}

const FLYBEST_COMMISSION_AMOUNT_KEYS = [
  'commission', 'commission_amount', 'commissionAmount', 'supplier_commission', 'supplierCommission',
  'total_commission', 'totalCommission',
];
const FLYBEST_COMMISSION_RATE_KEYS = ['commission_rate', 'commissionRate', 'commission_percent', 'commissionPercent'];
const FLYBEST_COMMISSION_BASIS_KEYS = ['commission_basis', 'commissionBasis'];

/**
 * FlyBest commission is shown only when the supplier returns a structured
 * amount (or an explicit zero). Natural-language text, percentages without a
 * verified basis, and other channels' rates are never converted into an amount.
 */
function flyBestCommission(record: Record<string, unknown>): {
  known: boolean;
  amount?: number;
  currency?: string;
  ratePercent?: number;
  basis?: string;
} {
  let ratePercent: number | undefined;
  for (const key of FLYBEST_COMMISSION_RATE_KEYS) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      ratePercent = value;
      break;
    }
  }
  let basis: string | undefined;
  for (const key of FLYBEST_COMMISSION_BASIS_KEYS) {
    const value = asString(record[key]);
    if (value) {
      basis = value.slice(0, 80);
      break;
    }
  }
  const presentKeys = FLYBEST_COMMISSION_AMOUNT_KEYS.filter((key) => {
    const value = record[key];
    return value !== null && value !== undefined && value !== '';
  });
  if (!presentKeys.length) return { known: false, ...(ratePercent !== undefined ? { ratePercent } : {}), ...(basis ? { basis } : {}) };
  const parsed: Array<{ amount: number; currency?: string }> = [];
  for (const key of presentKeys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      parsed.push({
        amount: value,
        currency: asString(record.commission_currency) || asString(record.commissionCurrency),
      });
      continue;
    }
    if (isRecord(value)) {
      const amount = asNumber(value.amount ?? value.total ?? value.value);
      if (amount === undefined) continue;
      parsed.push({
        amount,
        currency: asString(value.currency) || asString(value.currency_code)
          || asString(record.commission_currency) || asString(record.commissionCurrency),
      });
      if (ratePercent === undefined) {
        const nestedRate = asNumber(value.rate ?? value.percent ?? value.percentage);
        if (nestedRate !== undefined) ratePercent = nestedRate;
      }
      if (!basis) {
        const nestedBasis = asString(value.basis) || asString(value.basis_type) || asString(value.applies_to);
        if (nestedBasis) basis = nestedBasis.slice(0, 80);
      }
      continue;
    }
    // A free-text string is not a verifiable structured commission field.
    return { known: false, ...(ratePercent !== undefined ? { ratePercent } : {}), ...(basis ? { basis } : {}) };
  }
  if (!parsed.length) return { known: false, ...(ratePercent !== undefined ? { ratePercent } : {}), ...(basis ? { basis } : {}) };
  const unique = new Map(parsed.map(item => [`${item.amount}|${item.currency || ''}`, item]));
  if (unique.size > 1) return { known: false, ...(ratePercent !== undefined ? { ratePercent } : {}), ...(basis ? { basis } : {}) };
  const only = Array.from(unique.values())[0];
  return {
    known: true,
    amount: only.amount,
    ...(only.currency ? { currency: only.currency } : {}),
    ...(ratePercent !== undefined ? { ratePercent } : {}),
    ...(basis ? { basis } : {}),
  };
}

function flyBestPerks(record: Record<string, unknown>): string[] {
  const source = record.perks ?? record.benefits ?? record.inclusions ?? record.amenities;
  const raw: unknown[] = Array.isArray(source) ? source : source === undefined || source === null ? [] : [source];
  for (const extra of [record.hotel_credit ?? record.hotelCredit ?? record.credit, record.upgrade ?? record.room_upgrade ?? record.roomUpgrade]) {
    if (extra !== undefined && extra !== null) raw.push(extra);
  }
  const items: string[] = [];
  for (const entry of raw) {
    const text = cleanSupplierText(
      isRecord(entry) ? (entry.name ?? entry.description ?? entry.title) : entry,
      120,
    );
    if (!text) continue;
    // Never let commission or cost text masquerade as a guest benefit.
    if (/commission|佣金|返佣|返利|抽成|净价|成本|cost|net\s*rate/i.test(text)) continue;
    if (!items.includes(text)) items.push(text);
    if (items.length >= 12) break;
  }
  return items;
}

/** Supplier-reported row cap indicator, checked only at wrapper level. */
function upstreamTruncatedFlag(payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  if (payload.truncated === true) return true;
  for (const key of ['data', 'result', 'meta']) {
    const nested = payload[key];
    if (isRecord(nested) && nested.truncated === true) return true;
  }
  return false;
}

function flyBestOfferFromRecord(record: Record<string, unknown>, nights: number, requestedCurrency: string, hotelName: string): TravelOffer | null {
  const currencyRecord = asString(record.currency) || asString(record.currency_code) || asString(record.currencyCode);
  const perNightKeys = ['price_per_night', 'pricePerNight', 'nightly_price', 'nightlyPrice', 'average_price', 'averagePrice', 'rate_per_night', 'lowest_price'];
  const totalKeys = ['total_price', 'totalPrice', 'total', 'price_total', 'priceTotal', 'amount_total', 'stay_total'];
  let perNight: number | undefined;
  let total: number | undefined;
  let currency: string | undefined;
  for (const key of perNightKeys) {
    const parsed = flyBestPrice(record[key], currencyRecord);
    if (parsed.amount !== undefined && parsed.amount > 0) {
      perNight = parsed.amount;
      currency = currency || parsed.currency;
      break;
    }
  }
  for (const key of totalKeys) {
    const parsed = flyBestPrice(record[key], currencyRecord);
    if (parsed.amount !== undefined && parsed.amount > 0) {
      total = parsed.amount;
      currency = currency || parsed.currency;
      break;
    }
  }
  let totalIsEstimate = false;
  if (total === undefined && perNight !== undefined) {
    total = Math.round(perNight * nights * 100) / 100;
    totalIsEstimate = true;
  }
  if (perNight === undefined && total !== undefined) perNight = Math.round((total / nights) * 100) / 100;
  if (perNight === undefined || !(perNight > 0)) return null;
  const room = cleanSupplierText(record.room_name ?? record.roomName ?? record.room_type ?? record.roomType ?? record.room ?? record.room_description, 180);
  const rateName = cleanSupplierText(record.rate_name ?? record.rateName ?? record.rate_plan ?? record.ratePlan ?? record.plan_name ?? record.name, 180);
  const meal = record.meal_plan ?? record.mealPlan ?? record.board_type ?? record.breakfast;
  const breakfast = record.breakfast_included === true || record.breakfastIncluded === true || /breakfast/i.test(String(meal || ''));
  const refundableRaw = record.refundable;
  const freeCancel = record.free_cancellation ?? record.freeCancellation;
  const refundable = typeof refundableRaw === 'boolean'
    ? refundableRaw
    : typeof freeCancel === 'boolean' ? freeCancel : null;
  const perks = flyBestPerks(record);
  const commission = flyBestCommission(record);
  const bases = ['pretax_room_total','room_total_before_tax','total_before_tax','totalBeforeTax','pre_tax_total']
    .filter(key => record[key] != null).map(key => {
      const raw = record[key];
      const value = isRecord(raw) ? raw.amount : raw;
      const code = isRecord(raw) ? asString(raw.currency) || currencyRecord : currencyRecord;
      if (typeof value === 'number') return {amount:value,currency:code};
      const match = typeof value === 'string' && value.trim().match(/^(?:([A-Z]{3})\s*)?(\d+(?:\.\d{1,2})?)$/);
      if (!match || (match[1] && code && match[1] !== code)) return {};
      return {amount:Number(match[2]),currency:match[1] || code};
    });
  const base = bases[0];
  const baseCurrency = base?.currency || currencyRecord;
  const verifiedBase = base?.amount && base.amount > 0 && baseCurrency &&
    (!currencyRecord || baseCurrency === currencyRecord) && (!currency || baseCurrency === currency) &&
    (total === undefined || base.amount <= total) &&
    bases.every(b => b.amount === base.amount && (b.currency || currencyRecord) === baseCurrency);
  const rawCancellation = cleanSupplierText(record.cancellation_policy ?? record.cancellationPolicy ?? record.cancel_policy ?? record.cancelPolicy, 200);
  const cancellationPolicy = rawCancellation && !/commission|佣金|返佣|抽成|净价|成本/i.test(rawCancellation)
    ? rawCancellation
    : undefined;
  return {
    priceKind: 'perks',
    currency: currency || requestedCurrency,
    pricePerNight: perNight,
    totalPrice: total ?? Math.round(perNight * nights * 100) / 100,
    totalIsEstimate,
    priceBasis: 'perks_rate',
    taxIncluded: null,
    // Internal room name; the rate plan name is kept separately and is never
    // used as customer-facing room text (it may contain commission or
    // supplier-program wording).
    roomName: room,
    ...(rateName ? { ratePlanName: rateName } : {}),
    bedType: cleanSupplierText(record.bed_type ?? record.bedType, 100),
    mealPlan: normalizeMealLabel(meal) || (breakfast ? '含早餐' : undefined),
    cancellationPolicy,
    refundable,
    inventoryStatus: 'unknown',
    isOnRequest: null,
    hotelName,
    perks,
    commissionKnown: commission.known,
    ...(verifiedBase ? { pretaxRoomTotal:base.amount, pretaxCurrency:baseCurrency } : {}),
    ...(commission.known && commission.amount !== undefined ? { commissionAmount: commission.amount } : {}),
    ...(commission.currency ? { commissionCurrency: commission.currency } : {}),
    ...(commission.ratePercent !== undefined ? { commissionRatePercent: commission.ratePercent } : {}),
    ...(commission.basis ? { commissionBasis: commission.basis } : {}),
    priceNote: [
      'FlyBest 权益价，只查价不在该渠道下单',
      rateName ? `方案：${rateName}` : '',
      '权益与取消条款单独列出，以权益条款为准',
    ].filter(Boolean).join('；'),
    ...(rateName ? { rawDetails: { rateName } } : {}),
  };
}

type FlyBestHotelCandidate = {
  name: string;
  chainCode: string;
  hotelCode: string;
  sabreCode?: string;
};

function flyBestCountryName(code: string | undefined): string {
  const value = (asString(code) || '').toUpperCase();
  if (!value) return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(value) || value;
  } catch {
    return value;
  }
}

function flyBestHotelCandidatesFromPayload(payload: unknown): FlyBestHotelCandidate[] {
  const rows = Array.isArray(payload)
    ? payload
    : isRecord(payload)
      ? [payload.hotels, payload.results, payload.properties, payload.data]
          .find((value): value is unknown[] => Array.isArray(value)) || []
      : [];
  return rows.filter(isRecord).flatMap((raw): FlyBestHotelCandidate[] => {
    const data = isRecord(raw.hotel) ? { ...raw.hotel, ...raw } : raw;
    const name = asString(data.hotel_name) || asString(data.name) || asString(data.hotelName) || asString(data.title);
    let chainCode = asString(data.chain_code) || asString(data.chainCode) || asString(data.chain);
    let hotelCode = asString(data.hotel_code) || asString(data.hotelCode) || asString(data.code);
    const sabreCode = asString(data.sabre_code) || asString(data.sabreCode) || asString(data.sabre) || '';
    const combined = sabreCode.match(/^([A-Za-z0-9]{2,3})\s*[:\- ]?\s*(\d{1,8})$/);
    if (combined) {
      chainCode = chainCode || combined[1].toUpperCase();
      hotelCode = hotelCode || combined[2];
    }
    if (!name || !chainCode || !hotelCode) return [];
    return [{
      name,
      chainCode: chainCode.toUpperCase(),
      hotelCode,
      ...(sabreCode ? { sabreCode } : { sabreCode: `${chainCode.toUpperCase()} ${hotelCode}` }),
    }];
  });
}

function flyBestHotelCandidatesFromText(text: string): FlyBestHotelCandidate[] {
  const candidates: FlyBestHotelCandidate[] = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    // Example row from FlyBest:
    //   106952  Sheraton Guangzhou Hotel   5.0★   3.71mi [SI] CNY 1,283 ... 👤Marriott Bonvoy
    const match = line.match(/^\s*(\d{2,})\s+(.+?)\s+\d[\d.]*★\s+.*?\[([A-Za-z0-9]{2,4})\]/);
    if (!match) continue;
    const chainCode = match[3].toUpperCase();
    candidates.push({
      hotelCode: match[1],
      name: match[2].trim(),
      chainCode,
      sabreCode: `${chainCode} ${match[1]}`,
    });
  }
  return candidates;
}

function flyBestHotelCandidatesFromResult(result: {
  structuredContent?: unknown;
  content?: Array<{ type?: string; text?: string }>;
}): FlyBestHotelCandidate[] {
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    const structured = flyBestHotelCandidatesFromPayload(result.structuredContent);
    if (structured.length) return structured;
  }
  const textParts = (result.content || [])
    .filter(item => item && item.type === 'text' && typeof item.text === 'string')
    .map(item => String(item.text));
  for (const text of textParts) {
    const parsed = parseJsonText(text);
    if (parsed === undefined) continue;
    const candidates = flyBestHotelCandidatesFromPayload(parsed);
    if (candidates.length) return candidates;
  }
  return flyBestHotelCandidatesFromText(textParts.join('\n'));
}

export async function queryFlyBestHotel(
  input: FlyBestHotelInput,
  options: { accessToken: string; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<AdapterResult<TravelOffer>> {
  const startedAt = nowMs();
  if (!options.accessToken) return failureResult('flybest', startedAt, '缺少 FlyBest OAuth 授权');
  if (!asString(input.hotelName)) return needsInputResult('flybest', startedAt, '需要酒店名称');
  const nights = nightsFrom(input.checkIn, input.checkOut);
  if (!nights) return needsInputResult('flybest', startedAt, 'FlyBest 查询需要有效的入住和退房日期');
  if ((Number(input.adults) || 2) > 8) return needsInputResult('flybest', startedAt, 'FlyBest 权益房查询仅支持合理成人人数（1-8）');
  try {
    const client = compactMcp(FLYBEST_URL, { Authorization: `Bearer ${options.accessToken}` }, options.fetchImpl, options.timeoutMs ?? 40000);
    let match: { name: string; chainCode: string; hotelCode: string; sabreCode?: string; city?: string } | undefined;
    const verifiedChainCode = asString(input.chainCode);
    const verifiedHotelCode = asString(input.hotelCode);
    if (verifiedChainCode && verifiedHotelCode) {
      match = {
        name: input.hotelName,
        chainCode: verifiedChainCode,
        hotelCode: verifiedHotelCode,
        ...(input.sabreCode ? { sabreCode: input.sabreCode } : {}),
        ...(input.city ? { city: input.city } : {}),
      };
    } else {
      const supplierHotelName = pickSupplierHotelName(input.hotelName, input.hotelNameAliases);
      const aliases = [supplierHotelName, ...(input.hotelNameAliases || [])];
      const identity = await findMyTourHotel({
        hotelName: supplierHotelName,
        city: input.city,
        limit: 5,
      }, { fetchImpl: options.fetchImpl, timeoutMs: 20000 }).catch(() => null);
      const foundByMyTour = identity?.offers.find(item =>
        Boolean(item.chainCode && item.hotelCode)
        && bestHotelNameMatchScore(input.hotelName, item.name, aliases) >= 0.85);
      if (foundByMyTour?.chainCode && foundByMyTour.hotelCode) {
        match = {
          name: foundByMyTour.name,
          chainCode: foundByMyTour.chainCode,
          hotelCode: foundByMyTour.hotelCode,
          ...(foundByMyTour.sabreCode ? { sabreCode: foundByMyTour.sabreCode } : {}),
          ...(foundByMyTour.city ? { city: foundByMyTour.city } : {}),
        };
      } else {
        // MyTour coverage is incomplete (for example it does not return
        // Sheraton Guangzhou). FlyBest's own read-only hotel search returns
        // Sabre codes in lines like "106952 Sheraton Guangzhou Hotel ... [SI]".
        const location = [supplierHotelName, input.city, flyBestCountryName(input.country)].filter(Boolean).join(', ');
        const searchResult = await client.callTool('sabre_hotel_search', {
          location,
          check_in: input.checkIn,
          check_out: input.checkOut,
          adults: Math.min(8, Math.max(1, Math.trunc(Number(input.adults) || 2))),
        });
        if (searchResult.isError) {
          return failureResult('flybest', startedAt, 'FlyBest 酒店检索没有返回可用结果，请稍后再试。');
        }
        const candidates = flyBestHotelCandidatesFromResult(searchResult);
        const scored = candidates.map(candidate => ({
          candidate,
          score: bestHotelNameMatchScore(input.hotelName, candidate.name, aliases),
        })).sort((left, right) => right.score - left.score);
        const best = scored[0];
        const second = scored[1];
        if (!best || best.score < 0.85 || (second && Math.abs(best.score - second.score) < 0.05)) {
          return notFoundResult('flybest', startedAt, '未通过 MyTour 或 FlyBest 酒店检索解析到目标酒店的 Sabre 连锁/酒店代码，无法查询 FlyBest 权益价', {
            identity_status: identity?.status || 'unavailable',
            mytour_candidates: (identity?.offers || []).map(item => ({ name: item.name, city: item.city, sabre: item.sabreCode })),
            flybest_candidates: candidates.slice(0, 8).map(item => ({ name: item.name, chain_code: item.chainCode, hotel_code: item.hotelCode })),
          });
        }
        match = {
          name: best.candidate.name,
          chainCode: best.candidate.chainCode,
          hotelCode: best.candidate.hotelCode,
          ...(best.candidate.sabreCode ? { sabreCode: best.candidate.sabreCode } : {}),
          ...(input.city ? { city: input.city } : {}),
        };
      }
    }
    const toolResult = await client.callTool('sabre_hotel_rates_coded', {
      hotel_code: match.hotelCode,
      chain_code: match.chainCode,
      hotel_name: match.name || input.hotelName,
      check_in: input.checkIn,
      check_out: input.checkOut,
      adults: Math.min(8, Math.max(1, Math.trunc(Number(input.adults) || 2))),
      with_perks: true,
      cheapest_first: true,
      // Tool default is 60 and allows up to 400 rows, cheapest first. A cap of
      // 6 dropped suites/villas behind cheaper unrelated rooms before matching.
      max_rows: 400,
      currency: String(input.currency || 'CNY').toUpperCase(),
    });
    const textContent = (toolResult.content || [])
      .filter(item => item && item.type === 'text' && typeof item.text === 'string')
      .map(item => String(item.text))
      .filter(Boolean);
    if (toolResult.isError) {
      throw new TravelProviderError('TOOL_ERROR', 'FlyBest 工具返回错误');
    }
    let payload: unknown = toolResult.structuredContent;
    let referenceText: string | undefined;
    if (payload === undefined || payload === null) {
      for (const item of textContent) {
        const parsed = parseJsonText(item);
        if (parsed !== undefined) {
          payload = parsed;
          break;
        }
      }
      if (payload === undefined && textContent.length) {
        referenceText = narrativeText(textContent.join('\n'), 4000);
      }
    }
    if (referenceText) {
      return okResult('flybest', startedAt, [{
        priceKind: 'reference_text',
        currency: String(input.currency || 'CNY').toUpperCase(),
        roomName: '权益价摘要（未结构化）',
        refundable: null,
        inventoryStatus: 'unknown',
        isOnRequest: null,
        hotelName: match.name,
        referenceText,
        priceNote: 'FlyBest 返回文本摘要，未猜测结构化价格；需按权益条款核对。',
      }], {
        resolved_hotel: { name: match.name, chain_code: match.chainCode, hotel_code: match.hotelCode, sabre: match.sabreCode },
        parse_mode: 'text',
        parser_unverified: true,
        ...(upstreamTruncatedFlag(payload) ? { upstream_truncated: true } : {}),
        note: 'FlyBest 需 OAuth 授权；当前使用只读工具，不在该渠道下单。',
      });
    }
    const records = findFlyBestRateRecords(payload);
    const offers = records
      .map(record => flyBestOfferFromRecord(record, nights, String(input.currency || 'CNY').toUpperCase(), match.name || input.hotelName))
      .filter((offer): offer is TravelOffer => offer !== null)
      .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity));
    return okResult('flybest', startedAt, offers, {
      resolved_hotel: { name: match.name, chain_code: match.chainCode, hotel_code: match.hotelCode, sabre: match.sabreCode },
      parse_mode: 'structured',
      parser_unverified: true,
      ...(upstreamTruncatedFlag(payload) ? { upstream_truncated: true } : {}),
      note: 'FlyBest 权益价，只查价不在该渠道下单；价格结构在首次真实授权查询后仍需核对。',
    });
  } catch (error) {
    return failureResult('flybest', startedAt, safeTravelHint('FlyBest', error), undefined, safeTravelDiagnostic(error));
  }
}
