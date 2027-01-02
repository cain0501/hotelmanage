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
import { travelBreakfastCount } from './travel-room-match.ts';
import { flyBestAmountsMatchFull, flyBestFullPrepaymentText } from './travel-pricing.ts';
import { travelStableId } from './travel-identity.ts';
import {
  buildVerifiedFlyBestIdentity,
  flyBestResponseHotelCode,
  formatSabreCode,
  isExplicitInvalidSabreError,
  normalizeSabreChain,
  normalizeSabreHotelCode,
  type VerifiedFlyBestIdentity,
} from './travel-sabre-identity.ts';

const DIRECTRATE_URL = 'https://api.directrate.dev/mcp';
const FLYBEST_URL = 'https://ai.flybest.org/mcp';
const CTRIP_WENDAO_URL = 'https://wendao-skill-prod.ctrip.com/skill/query';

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
  /** False when the MyTour helper channel is disabled or explicitly excluded. */
  allowMytour?: boolean;
  identitySource?: string;
  identityVerifiedAt?: string;
  identityAid?: string;
  identityManualLock?: boolean;
  identityStatus?: string;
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

function flyBestOfferFromRecord(
  record: Record<string, unknown>,
  nights: number,
  requestedCurrency: string,
  hotelName: string,
  rawIndex = 0,
): TravelOffer | null {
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
  const sourceRowId = travelStableId('fbstruct', [
    rawIndex,
    rateName || '',
    room || '',
    currency || requestedCurrency,
    total ?? perNight,
  ]);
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
    // FlyBest's own commission field belongs to the advisor. 游虾's expected
    // commission is calculated only from the verified pretax base (8%, or 9%
    // for a clearly full-prepaid row) by buildInternalHotelOffer.
    commissionKnown: false,
    sourceRowId,
    rawIndex,
    parseStatus: 'parsed',
    ...(room ? {} : { parseStatus: 'pending' as const, parseReasons: ['room_name_unresolved'] }),
    fieldBasis: {
      amount: total !== undefined ? 'totalPrice' : 'pricePerNightDerived',
      currency: currency ? 'recordCurrency' : 'requestedCurrencyFallback',
      taxBasis: 'notStated',
      roomName: room ? 'roomName' : 'unresolved',
      mealPlan: meal ? 'mealPlan' : 'notStated',
      benefits: perks.length ? 'perksField' : 'notStated',
    },
    ...(verifiedBase ? { pretaxRoomTotal:base.amount, pretaxCurrency:baseCurrency } : {}),
    priceNote: [
      'FlyBest 权益价，只查价不在该渠道下单',
      rateName ? `方案：${rateName}` : '',
      '权益与取消条款单独列出，以权益条款为准',
    ].filter(Boolean).join('；'),
    rawDetails: {
      ...(rateName ? { rateName } : {}),
      sourceRowId,
      rawIndex,
      parseStatus: room ? 'parsed' : 'pending',
    },
  };
}

/**
 * The same supplier row can appear once in structuredContent and once in the
 * text rendering. Match only on the actual row amount/currency/room/plan and
 * require a unique counterpart. Never merge two same-price rows or carry
 * benefits from one row onto another.
 */
function flyBestReconciliationKey(offer: TravelOffer): string {
  return [
    String(offer.currency || '').toUpperCase(),
    offer.totalPrice ?? '',
    normalizeFlyBestLine(offer.roomName).toLowerCase(),
    normalizeFlyBestLine(offer.ratePlanName).toLowerCase(),
  ].join('|');
}

function flyBestMergeStructuredAndText(
  structured: TravelOffer[],
  text: TravelOffer[],
): { offers: TravelOffer[]; mapped: number; textOnly: number; conflicts: number } {
  const textByKey = new Map<string, TravelOffer[]>();
  for (const offer of text) {
    const key = flyBestReconciliationKey(offer);
    textByKey.set(key, [...(textByKey.get(key) || []), offer]);
  }
  const consumed = new Set<TravelOffer>();
  const merged: TravelOffer[] = [];
  let mapped = 0;
  let conflicts = 0;
  for (const offer of structured) {
    const key = flyBestReconciliationKey(offer);
    const counterparts = (textByKey.get(key) || []).filter(candidate => !consumed.has(candidate));
    if (counterparts.length === 1) {
      const counterpart = counterparts[0];
      consumed.add(counterpart);
      mapped += 1;
      // Structured fields win, but a missing tax basis can be filled from the
      // uniquely mapped text row. A contradictory tax basis stays pending.
      const taxConflict = offer.taxIncluded !== null && offer.taxIncluded !== undefined
        && counterpart.taxIncluded !== null && counterpart.taxIncluded !== undefined
        && offer.taxIncluded !== counterpart.taxIncluded;
      if (taxConflict) conflicts += 1;
      merged.push({
        ...offer,
        ...(offer.taxIncluded === null || offer.taxIncluded === undefined
          ? { taxIncluded: counterpart.taxIncluded }
          : {}),
        ...(taxConflict
          ? {
              parseStatus: 'pending' as const,
              parseReasons: Array.from(new Set([...(offer.parseReasons || []), 'structured_text_source_conflict'])),
            }
          : {}),
        rawDetails: {
          ...(offer.rawDetails || {}),
          sourceMappedFrom: 'structured+text',
          textCounterpartRowId: counterpart.sourceRowId,
        },
      });
    } else if (counterparts.length > 1) {
      consumed.add(counterparts[0]);
      conflicts += 1;
      merged.push({
        ...offer,
        parseStatus: 'pending' as const,
        parseReasons: Array.from(new Set([...(offer.parseReasons || []), 'structured_text_ambiguous_mapping'])),
      });
    } else {
      merged.push(offer);
    }
  }
  let textOnly = 0;
  for (const offer of text) {
    if (consumed.has(offer)) continue;
    if (offer.parseStatus && offer.parseStatus !== 'parsed') continue;
    textOnly += 1;
    merged.push({
      ...offer,
      rawDetails: { ...(offer.rawDetails || {}), sourceMappedFrom: 'text_supplement' },
    });
  }
  return { offers: merged, mapped, textOnly, conflicts };
}

type FlyBestTextBlock = {
  index: number;
  planName: string;
  lines: string[];
};

export type FlyBestRowDiagnostic = {
  sourceRowId: string;
  rawIndex: number;
  planName: string;
  status: 'parsed' | 'pending' | 'unbookable' | 'unknown';
  reasons: string[];
  advisor: boolean;
  currency?: string;
  total?: number;
  taxIncluded?: boolean;
  roomName?: string;
  ratePlan?: string;
  mealPlan?: string;
  benefitStatus?: 'listed' | 'checked_none' | 'not_queried';
  rawEvidence: { planName: string; priceLine: string };
};

type FlyBestTextOfferMeta = {
  offers: TravelOffer[];
  rateBlocks: number;
  unbookableSkipped: number;
  noPriceSkipped: number;
  advertisedRates: number;
  truncated: boolean;
  declaredRows: number;
  receivedRows: number;
  missingRows: number;
  pendingRows: number;
  unrecognizedRows: number;
  rows: FlyBestRowDiagnostic[];
  advisorRates: number;
  publicRates: number;
};

function flyBestTextBlocks(text: string): { header: string[]; blocks: FlyBestTextBlock[] } {
  const header: string[] = [];
  const blocks: FlyBestTextBlock[] = [];
  let current: FlyBestTextBlock | null = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    // NFKC converts full-width brackets/numbers/spaces before block detection,
    // so a supplier that renders "［０］" is still the same row format.
    const line = normalizeFlyBestLine(raw);
    const match = line.match(/^\[(\d+)\]\s+(.+)$/);
    if (match) {
      if (current) blocks.push(current);
      current = { index: Number(match[1]), planName: match[2].trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    } else {
      header.push(line);
    }
  }
  if (current) blocks.push(current);
  return { header, blocks };
}

function flyBestNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value.replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function flyBestDeadlineLabel(value: string): string {
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/);
  if (!match) return value;
  const zone = match[3] === 'Z' ? 'UTC' : match[3] ? `UTC${match[3]}` : '当地时间';
  return `${match[1]} ${match[2]}（${zone}）`;
}

/**
 * Normalize FlyBest/Sabre meal shorthands before using the shared breakfast
 * parser. Observed forms include BFAST, BFST, BKFST, FOR 2PP and bare 2PPL.
 * The displayed fallback stays generic ("含早"); an explicit count is kept
 * separately for matching/filtering.
 */
function normalizeFlyBestMealText(value: string): string {
  return String(value || '')
    .replace(/\b(?:BFAST|BFST|BKFST)\b/gi, 'BREAKFAST')
    .replace(/\bFOR\s+(?:UP\s+TO\s+)?(2|TWO|4|FOUR|1|ONE)\s*(?:PP|PPL|PEOPLE|PERSONS|GUESTS?)\b/gi, 'FOR $1')
    .replace(/\b(2|TWO|4|FOUR|1|ONE)\s*(?:PP|PPL|PEOPLE|PERSONS|GUESTS?)\b/gi, 'FOR $1');
}

/**
 * Expanded benefit shorthands returned by FlyBest for negotiated rows, for
 * example "COMP BKFST 2PPL DAILY,100USD HC PSTAY,WIFI,UPG/ECI/LCO IF AVA".
 */
function normalizeFlyBestBenefitText(value: string): string {
  return normalizeFlyBestMealText(value)
    .replace(/\bUPG\b/gi, 'UPGRADE')
    .replace(/\bECI\b/gi, 'EARLY CHECK-IN')
    .replace(/\bLCO\b/gi, 'LATE CHECK-OUT')
    .replace(/\bHC\b/gi, 'HOTEL CREDIT')
    .replace(/\bPSTAY\b/gi, 'PER STAY')
    .replace(/\bDBL\s+POINTS?\b/gi, 'DOUBLE POINTS');
}

function flyBestPromotionLabels(planName: string, benefitRaw: string): string[] {
  const source = `${planName}\n${benefitRaw}`.toUpperCase();
  const labels: string[] = [];
  if (/\b3RD\s+(?:NT|NIGHT)\s+FREE\b|\bTHIRD\s+NIGHT\s+FREE\b|\bSTAY\s+3\s+PAY\s+2\b/.test(source)) {
    labels.push('住三付二');
  }
  if (/\b4TH\s+(?:NT|NIGHT)\s+FREE\b|\bFOURTH\s+NIGHT\s+FREE\b|\bSTAY\s+4\s+PAY\s+3\b/.test(source)) {
    labels.push('住四付三');
  }
  return labels;
}

function flyBestBenefitLabels(items: string[], fullRaw: string, currency = ''): string[] {
  const normalizedRaw = normalizeFlyBestBenefitText(fullRaw);
  const text = normalizeFlyBestBenefitText(`${items.join('\n')}\n${fullRaw}`).toUpperCase();
  const labels: string[] = [];
  const add = (value: string) => {
    const clean = value.trim();
    if (clean && !labels.includes(clean)) labels.push(clean);
  };
  if (/BREAKFAST/.test(text)) {
    const count = travelBreakfastCount(undefined, text);
    add(count === 2 ? '每日双人早餐' : count === 4 ? '每日四人早餐' : '早餐');
  }
  const credit = /HOTEL CREDIT/.test(text)
    || /\b(?:MONETARY\s+)?AMENITY\s+CREDIT\b/.test(text)
    || /\bHOTEL\s+\d[\d,]*\s*CR\b/.test(text)
    || /\bUS\s*\d[\d,]*\s*CR\b/.test(text)
    || /FOOD & BEVERAGE CREDIT|SERVICES CREDIT|DINING CREDIT/.test(text)
    || /(?:\$|£|€)\s*\d[\d,]*\s*(?:[A-Z &/]{0,30})CREDIT/.test(text)
    // FlyBest also writes the currency as a code on either side of the
    // amount, for example "A 100 USD CREDIT PER STAY" (Ritz-Carlton New York,
    // NoMad) or "USD 100 CREDIT". The earlier branches only recognized a
    // branded credit such as HOTEL CREDIT / AMENITY CREDIT or a currency
    // symbol, so these real rows lost the USD 100 benefit entirely.
    || /\b(?:USD|GBP|EUR|CNY|HKD|SGD|JPY|AUD|CAD|CHF|THB|KRW)\s*\d[\d,]*(?:\.\d+)?\b[^.\n]{0,80}?\bCREDIT\b/.test(text)
    || /\b\d[\d,]*(?:\.\d+)?\s*(?:USD|GBP|EUR|CNY|HKD|SGD|JPY|AUD|CAD|CHF|THB|KRW)\b[^.\n]{0,80}?\bCREDIT\b/.test(text);
  if (credit) {
    const symbolMatch = normalizedRaw.match(/(?:\$|£|€)\s*(\d[\d,]*(?:\.\d+)?)/);
    const codeMatch = normalizedRaw.match(/\b(USD|GBP|EUR|CNY|HKD|SGD|JPY|AUD|CAD|CHF|THB|KRW)\s*(\d[\d,]*(?:\.\d+)?)/i);
    const currencySymbols: Record<string, string> = { USD: '$', GBP: '£', EUR: '€', CNY: '¥', HKD: 'HK$', JPY: '¥', SGD: 'S$', AUD: 'A$', CAD: 'C$' };
    const usAbbreviation = normalizedRaw.match(/\bUS\s*(\d[\d,]*(?:\.\d+)?)\s*CR\b/i);
    const hotelAbbreviation = normalizedRaw.match(/\bHOTEL\s*(\d[\d,]*(?:\.\d+)?)\s*CR\b/i);
    const numberBeforeCredit = normalizedRaw.match(/\b(\d[\d,]*(?:\.\d+)?)\s+HOTEL\s+CREDIT\b/i);
    const amountBeforeCode = normalizedRaw.match(/\b(\d[\d,]*(?:\.\d+)?)\s*(USD|GBP|EUR|CNY|HKD|SGD|JPY|AUD|CAD|CHF|THB|KRW)\b[^.\n]{0,80}?\bCREDIT\b/i);
    const quoteCurrency = String(currency || '').toUpperCase();
    const fallbackSymbol = currencySymbols[quoteCurrency]
      || (quoteCurrency && quoteCurrency !== 'USD' ? `${quoteCurrency} ` : '$');
    const amount = symbolMatch
      ? symbolMatch[0].trim()
      : codeMatch
        ? `${currencySymbols[codeMatch[1].toUpperCase()] || `${codeMatch[1].toUpperCase()} `}${codeMatch[2]}`
        : usAbbreviation
          ? `$${usAbbreviation[1]}`
          : amountBeforeCode
            ? `${currencySymbols[amountBeforeCode[2].toUpperCase()] || `${amountBeforeCode[2].toUpperCase()} `}${amountBeforeCode[1]}`
            : hotelAbbreviation
              ? `${fallbackSymbol}${hotelAbbreviation[1]}`
              : numberBeforeCredit
                ? `${fallbackSymbol}${numberBeforeCredit[1]}`
                : '';
    const kinds: string[] = [];
    // Classify the credit type only when the credit itself is branded that
    // way. A general hotel/resort credit commonly lists its eligible outlets
    // ("...for incidentals at ... The Ritz-Carlton Spa"), and that mention
    // must not turn the whole credit into a SPA-only credit.
    if (/\bFOOD(?:\s*(?:&|AND)\s*BEVERAGE)?\s+CREDIT\b|\bDINING\s+CREDIT\b|\bF&B\s+CREDIT\b/.test(text)) kinds.push('餐饮');
    if (/\bSPA\s+CREDIT\b/.test(text)) kinds.push('SPA');
    const kind = kinds.length ? kinds.join('/') : '消费';
    const perRoomStay = /PER ROOM/.test(text) && /PER STAY/.test(text) ? '（每间每次入住）' : '';
    add(amount ? `${amount} ${kind}额度${perRoomStay}` : '酒店消费额度（金额未列明）');
  }
  if (/WIFI|WIRELESS INTERNET|HIGH SPEED INTERNET|INTERNET CONNECTION/.test(text)) add('免费 WiFi');
  if (/UPGRADE/.test(text)) {
    add(/ALREADY REFLECTED/.test(text) ? '房型升级（已体现在价格中，套房不适用）' : '视房态升级房型');
  }
  if (/EARLY CHECK-IN/.test(text) && /LATE CHECK-OUT/.test(text)) add('视房态提前入住/延迟退房');
  else if (/EARLY CHECK-IN/.test(text)) add('视房态提前入住');
  else if (/LATE CHECK-OUT/.test(text)) add('视房态延迟退房');
  if (/WELCOME/.test(text)) add('欢迎礼遇及欢迎信');
  if (/LUXURIOUS ACCOMMODATIONS/.test(text)) add('豪华住宿');
  if (/\bDOUBLE\s+POINTS?\b/.test(text)) add('双倍积分');
  // Keep genuinely unknown benefit items, but do not turn a room description
  // (some programme rows only echo the room text) into a benefit.
  for (const item of items) {
    const fullItem = String(item || '').trim();
    if (!fullItem) continue;
    // Check the full source item BEFORE truncation. The room description is
    // often a single long sentence and its breakfast/credit markers occur
    // beyond the first 160 characters; truncating first made the skip checks
    // miss them and turned the whole room paragraph into a giant perk chip.
    const upper = normalizeFlyBestBenefitText(fullItem).toUpperCase();
    if (/BREAKFAST|BFAST|BFST|BKFST|HOTEL CREDIT|\bCREDIT\b|\bUS\s*\d[\d,]*\s*CR\b|\bHOTEL\s+\d[\d,]*\s*CR\b|WIFI|WIRELESS INTERNET|HIGH SPEED INTERNET|INTERNET CONNECTION|UPGRADE|EARLY CHECK-IN|LATE CHECK-OUT|WELCOME|LUXURIOUS ACCOMMODATIONS|DOUBLE POINTS|3RD\s+(?:NT|NIGHT)\s+FREE|4TH\s+(?:NT|NIGHT)\s+FREE|STAYPAY/.test(upper)) continue;
    if (/^(?:VIRTUOSO|HYATT PRIVE|ELITE|STARS)\b/.test(upper)) continue;
    if (/^(?:\d+\s+)?(?:KING|QUEEN|TWIN|DOUBLE|SUITE|ROOM|BEDROOM|GARDEN|CITY|RIVER|DELUXE|PREMIER|EXECUTIVE)\b/.test(upper) && fullItem.length > 30) continue;
    // A dash inside a supplier room/rate description can leave a long trailing
    // paragraph that starts with words such as "UP TO 30 PERCENT OFF". It is
    // not a guest benefit. Short real benefits that mention a room remain
    // eligible.
    if (fullItem.length > 60 && /\b(?:ROOM|SUITE|GUEST|BEDROOM|KING|DOUBLE|OCCUPANCY|SQFT|SQM|FLOOR)\b/.test(upper)) continue;
    const cleaned = cleanSupplierText(fullItem, 160);
    if (!cleaned) continue;
    // These are payment/availability conditions, not guest benefits. They are
    // produced when FlyBest separates the room description into dash-delimited
    // fragments (for example "VIRTUOSO - PREPAY - SAVE - ..."). Keep the real
    // conditions above (prepayment and cancellation stay in their own fields)
    // rather than showing them as perk chips.
    if (/^(?:PREPAY|PREPAYMENT|SAVE|PREPAID|SUBJECT TO AVAILABILITY|BASED UPON AVAILABILITY|IF AVAILABLE)[.!]?$/i.test(cleaned)) continue;
    add(cleaned);
  }
  return labels;
}

function flyBestIncludedLabels(raw: string | undefined): string[] {
  if (!raw) return [];
  const labels: string[] = [];
  for (const item of raw.split(/\s*[,;]\s*/)) {
    const cleaned = cleanSupplierText(item, 120);
    if (!cleaned) continue;
    if (/WIFI|INTERNET/i.test(cleaned)) labels.push('免费 WiFi');
    else labels.push(cleaned);
  }
  return Array.from(new Set(labels));
}

/**
 * Some Sabre rate plans return a coarse room bucket ("Villa"/"Suite") while
 * the room description still starts with the real room type. Only use the
 * description as a fallback for those generic buckets, so verified, specific
 * supplier room names remain unchanged.
 */
function flyBestRoomTypeFromDescription(desc: string): string {
  const source = String(desc || '').trim().toUpperCase();
  if (!source) return '';
  const match = source.match(/^(.{0,80}?\b(?:ROOM|SUITES?|STE|VILLA|HOUSE|RESIDENCE|APARTMENT|STUDIO|COTTAGE|BUNGALOW|LOFT|PENTHOUSE)\b)(?=\s|[-/]|$)/);
  if (!match) return '';
  const digits: Record<string, string> = { '1': 'One', '2': 'Two', '3': 'Three', '4': 'Four' };
  const label = match[1]
    .toLowerCase()
    .replace(/\b([a-z])/g, (_all: string, char: string) => char.toUpperCase())
    .replace(/\bJr\b/g, 'Junior')
    .replace(/\bPrm\b|\bPrem\b/g, 'Premier')
    .replace(/\bBr\b/g, 'Bedroom')
    .replace(/\bSte\b/g, 'Suite')
    .replace(/\bAve\b/g, 'Avenue')
    .replace(/\b(1|2|3|4)\s+Bedroom\b/g, (_all: string, digit: string) => `${digits[digit] || digit} Bedroom`);
  return label.slice(0, 80);
}

function flyBestBedLabel(bedRaw: string, desc: string): string | undefined {
  const raw = bedRaw.trim();
  const source = raw && !/to be confirmed|unknown|未确认/i.test(raw) ? raw : '';
  if (source) {
    const upper = source.toUpperCase();
    const countMatch = upper.match(/\b(\d+)\s*[X×]\s*/);
    const count = countMatch ? countMatch[1] : '';
    const prefix = count ? `${count} 张` : '';
    if (/KING/.test(upper)) return `${prefix}特大床（King·大床）`;
    if (/\bTWIN\b|SINGLE BEDS?/.test(upper)) return `${prefix || '两张'}单人床（Twin·双床）`;
    if (/\bDOUBLE\b/.test(upper)) return count ? `${count} 张双人床（Double）` : '双人床（Double·大床）';
    if (/\bQUEEN\b/.test(upper)) return `${prefix}大床（Queen）`;
    if (/\bSINGLE\b/.test(upper)) return `${prefix}单人床（Single）`;
    return cleanSupplierText(source, 100);
  }
  const upper = desc.toUpperCase();
  if (/ONE KING BED|1 KING BED/.test(upper)) return '1 张特大床（King·大床）';
  if (/TWO (?:SINGLE|TWIN) BEDS|2 (?:SINGLE|TWIN) BEDS/.test(upper)) return '2 张单人床（Twin·双床）';
  if (/TWO DOUBLE BEDS|2 DOUBLE BEDS/.test(upper)) return '2 张双人床（Double）';
  if (/ONE DOUBLE BED|1 DOUBLE BED/.test(upper)) return '1 张双人床（Double·大床）';
  if (/KING BED/.test(upper)) return '特大床（King·大床）';
  if (/TWIN BED|SINGLE BEDS/.test(upper)) return '双床（Twin）';
  return undefined;
}

function flyBestCancellation(block: FlyBestTextBlock): {
  refundable: boolean | null;
  deadline?: string;
  policy?: string;
  penalty?: string;
} {
  const all = block.lines.join('\n');
  const penaltyLine = block.lines.find(line => /^penalty\b/i.test(line));
  const quoted = penaltyLine?.match(/[“"]([^”"]+)[”"]/)?.[1];
  const penalty = quoted ? cleanSupplierText(quoted, 240) : undefined;
  const exactLine = block.lines.find(line => /^cancel exact\b/i.test(line));
  const exactMatch = exactLine?.match(/^cancel exact\s+([0-9T:+\-.]+)(?:\s+(hotel-local))?/i);
  const exactDeadline = exactMatch
    ? `${exactMatch[1]}${exactMatch[2] ? ` ${exactMatch[2]}` : ''}`
    : undefined;
  const freeUntil = all.match(/cancel_now=free until\s+([0-9T:+\-.]+)/i)
    || all.match(/free cancellation until\s+([0-9T:+\-.]+)/i);
  if (freeUntil) {
    // The "free cancellation until" timestamp in the price summary can differ
    // from the explicit cancel-exact hotel-local time (observed for Peninsula
    // New York: 2027-01-09 10:00Z vs 2027-01-10 18:00 hotel-local). The
    // explicit hotel-local line matches the property's own rate page, so keep
    // it as the authoritative display while still requiring free-until
    // evidence to mark the row refundable.
    const deadline = exactDeadline || freeUntil[1].replace(/[.,;]+$/, '');
    return { refundable: true, deadline, policy: `免费取消截止至 ${flyBestDeadlineLabel(deadline)}`, ...(penalty ? { penalty } : {}) };
  }
  const nonRefundable = Boolean(penalty && /NON[-\s]?REFUNDABLE/i.test(penalty));
  if (/no free cancellation now/i.test(all) || nonRefundable) {
    return {
      refundable: false,
      policy: nonRefundable ? '不可退款（供应商原文 NON-REFUNDABLE）' : '当前不可免费取消',
      ...(penalty ? { penalty } : {}),
    };
  }
  if (/cancel_now=non[-\s]?refundable/i.test(all)) {
    return { refundable: false, policy: '不可免费取消', ...(penalty ? { penalty } : {}) };
  }
  const relative = block.lines.find(line => /^cancel\s+(?!exact\b)/i.test(line));
  if (relative) {
    const text = cleanSupplierText(relative.replace(/^cancel\s+/i, ''), 180) || relative;
    return {
      refundable: null,
      policy: `${text}（未返回具体截止时刻，是否免费待核）`,
      ...(penalty ? { penalty } : {}),
    };
  }
  if (exactDeadline) {
    return {
      refundable: null,
      policy: `取消截止时刻 ${flyBestDeadlineLabel(exactDeadline)}（是否免费未注明）`,
      ...(penalty ? { penalty } : {}),
    };
  }
  return { refundable: null, policy: '取消条款未注明', ...(penalty ? { penalty } : {}) };
}

function flyBestPretaxBase(
  total: number,
  currency: string,
  taxAmounts: number[],
  feesIncluded: number,
): { base?: number; basis?: string; note?: string } {
  // Japan: the observed tax-in total is base × 1.265 (service charge and
  // consumption tax). The user's MUSE rule is to divide by 1.265.
  if (currency === 'JPY') {
    const base = Math.round((total / 1.265) * 100) / 100;
    if (Number.isFinite(base) && base > 0 && base <= total) {
      return { base, basis: 'japan_divide_1.265', note: '日本按含税总价 ÷ 1.265 估算税前基础房费' };
    }
  }
  const deductions = taxAmounts.reduce((sum, value) => sum + value, 0) + feesIncluded;
  if (deductions > 0) {
    const base = Math.round((total - deductions) * 100) / 100;
    if (Number.isFinite(base) && base > 0 && base <= total) {
      return { base, basis: 'tax_breakdown', note: '按供应商列明的税费与服务费拆出税前基础房费（估算）' };
    }
  }
  return {};
}

function flyBestAdvisorPlan(planName: string, blockText: string): boolean {
  if (/^MEMBER RATE\b/i.test(planName) || /MEMBERS?[-\s]ONLY|member_rate=true/i.test(blockText)) return false;
  // The diamond is a display icon, not part of the commercial meaning. A
  // supplier format change that removes/replaces the icon must not demote a
  // negotiated partner rate to a public cash row.
  if (/(?:💎\s*)?NEGOTIATED\s+PARTNER\s+RATE\b/i.test(blockText)) return true;
  return /\b(VIRTUOSO|STARS|PRIV[EÉ]|PEN\s*CLUB|PENCLUB|DESTINED|ELITE)\b/i.test(planName);
}

// FlyBest prints a placeholder such as "room —" when Sabre has no room code.
// The room type after the first separator is still real and must not fall back
// to the rate-plan name. Require only a non-empty identifier token.
const FLYBEST_ROOM_LINE = /^room\s+[^·]+\s*·\s*/i;

/** Normalize supplier display text without discarding the raw evidence. */
function normalizeFlyBestLine(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\u00a0/g, ' ')
    .trim();
}

export function flyBestOffersFromText(
  text: string,
  nights: number,
  requestedCurrency: string,
  hotelName: string,
): FlyBestTextOfferMeta {
  const { header, blocks } = flyBestTextBlocks(text);
  const headerText = header.map(normalizeFlyBestLine).join('\n');
  const advertisedRates = Number(headerText.match(/\b(\d+)\s+rates?\s+for\s+hotel\b/i)?.[1] || 0);
  const showing = headerText.match(/SHOWING\s+(\d+)\s+OF\s+(\d+)\s+ROWS/i);
  const shownRows = showing ? Number(showing[1]) : undefined;
  const declaredRows = showing ? Number(showing[2]) : advertisedRates;
  const truncated = Boolean(showing && declaredRows > (shownRows || 0));
  const offers: TravelOffer[] = [];
  const rows: FlyBestRowDiagnostic[] = [];
  let unbookableSkipped = 0;
  let noPriceSkipped = 0;
  let advisorRates = 0;
  let publicRates = 0;
  let pendingRows = 0;
  let unrecognizedRows = 0;
  for (const block of blocks) {
    const normalizedPlanName = normalizeFlyBestLine(block.planName);
    const normalizedLines = block.lines.map(normalizeFlyBestLine);
    const blockText = [normalizedPlanName, ...normalizedLines].join('\n');
    const sourceRowId = travelStableId('fbrow', [
      block.index,
      normalizedPlanName.toUpperCase(),
      normalizedLines.find(line => /^[A-Za-z]{3}\s+[\d,]/.test(line)) || '',
    ]);
    const baseDiagnostic = {
      sourceRowId,
      rawIndex: block.index,
      planName: normalizedPlanName,
      rawEvidence: {
        planName: block.planName,
        priceLine: block.lines.find(line => /^[A-Za-z]{3}\s+[\d,]/.test(normalizeFlyBestLine(line))) || '',
      },
    };
    if (/bookable_now=false\b/i.test(blockText)) {
      unbookableSkipped += 1;
      rows.push({
        ...baseDiagnostic,
        status: 'unbookable',
        reasons: ['bookable_now=false'],
        advisor: false,
      });
      continue;
    }
    // Case and full-width punctuation are formatting, not a different price
    // basis. Accept "Tax-In", "TAX IN", "tax-included" and tax-excl variants.
    const priceLine = normalizedLines.find(line =>
      /^[A-Za-z]{3}\s+[\d,]+(?:\.\d+)?\s+(?:tax[-\s]?in(?:cluded)?|tax[-\s]?excl?(?:uded)?)\b/i.test(line));
    const priceMatch = priceLine?.match(/^([A-Za-z]{3})\s+([\d,]+(?:\.\d+)?)\s+(tax[-\s]?in(?:cluded)?|tax[-\s]?excl?(?:uded)?)\b/i);
    if (!priceLine || !priceMatch) {
      noPriceSkipped += 1;
      unrecognizedRows += 1;
      rows.push({
        ...baseDiagnostic,
        status: 'unknown',
        reasons: ['price_line_unrecognized'],
        advisor: false,
      });
      continue;
    }
    const currency = priceMatch[1].toUpperCase();
    const total = flyBestNumber(priceMatch[2]);
    if (!total) {
      noPriceSkipped += 1;
      unrecognizedRows += 1;
      rows.push({
        ...baseDiagnostic,
        status: 'unknown',
        reasons: ['price_not_positive'],
        advisor: false,
      });
      continue;
    }
    const perNightMatch = priceLine.match(/·\s*([\d,]+(?:\.\d+)?)\s*\/nt\b/i);
    const perNight = flyBestNumber(perNightMatch?.[1]) ?? Math.round((total / nights) * 100) / 100;
    const approxMatch = normalizedLines.find(line => /^≈\s*[A-Z]{3}\s+[\d,]/i.test(line))
      ?.match(/^≈\s*([A-Z]{3})\s+([\d,]+(?:\.\d+)?)/);
    const feesMatch = normalizedLines.find(line => /^\(already in the total:/i.test(line))
      ?.match(/\((?:already in the total|已包含在总价)[^)]*?([A-Z]{3})\s+([\d,]+(?:\.\d+)?)/i);
    const feesIncluded = flyBestNumber(feesMatch?.[2]) ?? 0;
    const taxLine = normalizedLines.find(line => /^tax breakdown:/i.test(line));
    const taxAmounts: number[] = [];
    if (taxLine) {
      for (const match of taxLine.matchAll(/\b[A-Z]{3}\s+([\d,]+(?:\.\d+)?)/g)) {
        const amount = flyBestNumber(match[1]);
        if (amount) taxAmounts.push(amount);
      }
    }
    const roomLine = normalizedLines.find(line => FLYBEST_ROOM_LINE.test(line));
    let roomName = '';
    let bedRaw = '';
    let mealRaw = '';
    if (roomLine) {
      const parts = roomLine.replace(FLYBEST_ROOM_LINE, '').split(/\s*·\s*/);
      roomName = cleanSupplierText(parts[0], 180) || '';
      for (const part of parts.slice(1)) {
        const bedMatch = part.match(/^bed\s+(.+)$/i);
        if (bedMatch) bedRaw = bedMatch[1].trim();
        const mealMatch = part.match(/^meals?\s+(.+)$/i);
        if (mealMatch) mealRaw = mealMatch[1].trim();
      }
    }
    const descLine = normalizedLines.find(line => /^desc\s+/i.test(line));
    const desc = descLine ? cleanSupplierText(descLine.replace(/^desc\s+/i, ''), 600) || '' : '';
    const descriptionRoomName = flyBestRoomTypeFromDescription(desc);
    const genericRoomName = !roomName || /^(?:villa|suite|room)$/i.test(roomName);
    const displayRoomName = genericRoomName && descriptionRoomName ? descriptionRoomName : roomName;
    const benefitsLine = normalizedLines.find(line => /^(?:✨\s*)?partner benefits/i.test(line));
    let benefitRaw = '';
    let benefitItems: string[] = [];
    if (benefitsLine) {
      benefitRaw = benefitsLine.replace(/^(?:✨\s*)?partner benefits[^:]*:\s*/i, '').trim();
      const terms = benefitRaw.search(/TERMS\s*&\s*CONDITIONS/i);
      if (terms >= 0) benefitRaw = benefitRaw.slice(0, terms).trim();
      benefitRaw = benefitRaw.replace(/^-[ \t]*/, '').trim();
      benefitRaw = benefitRaw.replace(/^WHAT'?S\s+INCLUDED\s*/i, '').trim();
      benefitItems = benefitRaw.split(/\s+-\s*(?=[A-Z0-9])/).map(item => item.replace(/^-+\s*/, '').trim()).filter(Boolean);
    }
    const includedLine = normalizedLines.find(line => /^(?:✅\s*)?included\b/i.test(line));
    const includedRaw = includedLine?.replace(/^(?:✅\s*)?included[^:]*:\s*/i, '').trim() || '';
    const benefitsChecked = Boolean(benefitsLine) || !normalizedLines.some(line => /^benefits not checked/i.test(line));
    const advisor = flyBestAdvisorPlan(normalizedPlanName, blockText);
    if (advisor) advisorRates += 1; else publicRates += 1;
    const benefits = advisor ? flyBestBenefitLabels(benefitItems, benefitRaw, currency) : [];
    const included = flyBestIncludedLabels(includedRaw);
    const knownPerks = Array.from(new Set([...benefits, ...included]));
    const promotionLabels = flyBestPromotionLabels(block.planName, benefitRaw);
    const perks = Array.from(new Set([...knownPerks, ...promotionLabels]));
    if (advisor && !knownPerks.length) {
      perks.push(benefitsChecked ? '权益内容未列明（需按权益条款核对）' : '权益描述未查询（需按权益条款核对）');
    }
    const searchText = normalizeFlyBestMealText([mealRaw, desc, benefitRaw, includedRaw].join(' '));
    const breakfastCount = travelBreakfastCount(undefined, searchText);
    let mealPlan: string | undefined;
    let mealAmount: number | undefined;
    if (/room\s*only|no\s+meal|no\s+breakfast|breakfast\s+not\s+included/i.test(`${mealRaw} ${desc}`)) {
      mealPlan = '无早';
      mealAmount = 0;
    } else if (breakfastCount !== null) {
      // "含早" is the honest label when breakfast is included: the actual
      // number follows the occupancy/rate rules, not a fixed "double" count.
      // The supplier count stays in mealAmount for filtering/matching.
      mealPlan = '含早';
      mealAmount = breakfastCount;
    } else if (/BREAKFAST|早餐/i.test(searchText)) {
      mealPlan = '含早';
    } else if (/public rate/i.test(priceLine)) {
      // FlyBest's public rows on the official rate page say "Public rate · no
      // benefits" and the tool text has no breakfast word. Treat that explicit
      // public, no-breakfast wording as room-only instead of "meal missing".
      // A public row that does mention breakfast still takes the branches
      // above (for example the Dali REGULAR RATE with meal Breakfast).
      mealPlan = '无早';
      mealAmount = 0;
    }
    const cancel = flyBestCancellation({
      index: block.index,
      planName: normalizedPlanName,
      lines: normalizedLines,
    });
    const pretax = flyBestPretaxBase(total, currency, taxAmounts, feesIncluded);
    const chargeLine = normalizedLines.find(line => /charge_at_booking=/i.test(line));
    const chargeMatch = chargeLine?.match(/charge_at_booking=(?:([A-Z]{3})\s*)?([\d,]+(?:\.\d+)?)/i);
    const chargeAtBooking = chargeMatch ? flyBestNumber(chargeMatch[2]) : undefined;
    const fullPrepayment = flyBestAmountsMatchFull(chargeAtBooking, total, chargeMatch?.[1] || currency, currency);
    const approx = approxMatch ? { currency: approxMatch[1], amount: flyBestNumber(approxMatch[2]) } : undefined;
    const noteParts: string[] = [
      advisor ? 'FlyBest 顾问权益价' : 'FlyBest 公开价（无顾问权益，不得包装成权益价）',
      `方案：${cleanSupplierText(block.planName, 160) || block.planName}`,
    ];
    if (approx?.amount) noteParts.push(`≈ ${approx.currency} ${approx.amount.toFixed(2)}（Sabre 汇率估算，非酒店收费币种）`);
    else if (currency !== requestedCurrency) noteParts.push('外币原始价，供应商未返回人民币换算估算');
    if (fullPrepayment) noteParts.push('预订时付清全款（供应商原文 charge_at_booking 等于总价）');
    if (advisor && !benefitsChecked) noteParts.push('权益描述未查询（FlyBest 只对最短价若干行查询权益）');
    if (advisor && !knownPerks.length && benefitsChecked) noteParts.push('权益描述未列明，需按权益条款核对');
    const priceNote = noteParts.filter(Boolean).join('；').slice(0, 420);
    const pendingReasons: string[] = [];
    if (!roomLine) pendingReasons.push('room_line_missing');
    if (!displayRoomName) pendingReasons.push('room_name_unresolved');
    if (advisor && !benefitsChecked) pendingReasons.push('benefits_not_checked');
    if (pendingReasons.length) pendingRows += 1;
    const parseStatus: TravelOffer['parseStatus'] = pendingReasons.length ? 'pending' : 'parsed';
    offers.push({
      priceKind: advisor ? 'perks' : 'cash',
      currency,
      pricePerNight: perNight,
      totalPrice: total,
      totalIsEstimate: false,
      priceBasis: advisor ? 'perks_rate' : 'public_price',
      taxIncluded: /tax[-\s]?in/i.test(priceMatch[3]) ? true : false,
      roomName: displayRoomName || block.planName,
      ratePlanName: block.planName,
      bedType: flyBestBedLabel(bedRaw, desc),
      mealPlan,
      ...(mealAmount !== undefined ? { mealAmount } : {}),
      perks,
      cancellationPolicy: cancel.policy,
      ...(cancel.deadline ? { cancelDeadline: cancel.deadline } : {}),
      ...(cancel.penalty ? { cancelPenalty: cancel.penalty } : {}),
      refundable: cancel.refundable,
      inventoryStatus: 'unknown',
      isOnRequest: null,
      hotelName,
      priceNote,
      commissionKnown: false,
      flyBestEstimateRate: fullPrepayment ? 9 : 8,
      sourceRowId,
      rawIndex: block.index,
      parseStatus,
      ...(pendingReasons.length ? { parseReasons: pendingReasons } : {}),
      fieldBasis: {
        amount: 'priceLine',
        currency: 'priceLine',
        taxBasis: 'priceLine',
        roomName: roomLine ? 'roomLine' : (descriptionRoomName ? 'description' : 'unresolved'),
        mealPlan: mealPlan ? 'mealOrDescription' : 'unresolved',
        cancellation: cancel.refundable === null ? 'unverified' : 'cancellationLine',
        benefits: benefitsChecked ? 'benefitsLine' : 'not_queried',
      },
      ...(pretax.base ? { pretaxRoomTotal: pretax.base, pretaxCurrency: currency } : {}),
      rawDetails: {
        ratePlan: block.planName,
        advisorRate: advisor,
        fullPrepayment,
        sourceRowId,
        rawIndex: block.index,
        parseStatus,
        ...(pendingReasons.length ? { parseReasons: pendingReasons } : {}),
        ...(pretax.basis ? { pretaxBasis: pretax.basis, pretaxNote: pretax.note } : {}),
        ...(approx?.amount ? { approxCurrency: approx.currency, approxTotal: approx.amount } : {}),
      },
    });
    rows.push({
      ...baseDiagnostic,
      status: parseStatus,
      reasons: pendingReasons,
      advisor,
      currency,
      total,
      taxIncluded: /tax[-\s]?in/i.test(priceMatch[3]),
      roomName: displayRoomName || normalizedPlanName,
      ratePlan: normalizedPlanName,
      mealPlan,
      benefitStatus: benefitsChecked ? (knownPerks.length ? 'listed' : 'checked_none') : 'not_queried',
    });
  }
  return {
    offers,
    rateBlocks: blocks.length,
    unbookableSkipped,
    noPriceSkipped,
    advertisedRates,
    truncated,
    declaredRows,
    receivedRows: blocks.length,
    missingRows: Math.max(0, declaredRows - blocks.length),
    pendingRows,
    unrecognizedRows,
    rows,
    advisorRates,
    publicRates,
  };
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
    let match: {
      name: string;
      chainCode: string;
      hotelCode: string;
      sabreCode?: string;
      city?: string;
      country?: string;
      aid?: string;
    } | undefined;
    let identityFromProfile = false;
    let candidateCount = 0;
    let identityAttempts: string[] = [];
    let identityAmbiguous = false;
    let resolveMytourMatch: undefined | ((maxVariants?: number) => Promise<{
      match: typeof match;
      candidateCount: number;
      ambiguous: boolean;
      attempts: string[];
    }>);
    const verifiedChainCode = asString(input.chainCode);
    const verifiedHotelCode = asString(input.hotelCode);
    if (verifiedChainCode && verifiedHotelCode) {
      match = {
        name: input.hotelName,
        chainCode: normalizeSabreChain(verifiedChainCode),
        hotelCode: normalizeSabreHotelCode(verifiedHotelCode),
        ...(input.sabreCode ? { sabreCode: input.sabreCode } : {}),
        ...(input.city ? { city: input.city } : {}),
        ...(input.identityAid ? { aid: input.identityAid } : {}),
      };
      identityFromProfile = true;
      candidateCount = 1;
    } else {
      const supplierHotelName = pickSupplierHotelName(input.hotelName, input.hotelNameAliases);
      const aliases = [supplierHotelName, ...(input.hotelNameAliases || [])];
      // MUSE resolves FlyBest's Sabre codes through SVAMI's find_hotel (q =
      // hotel name). It never uses the city-wide FlyBest search as a
      // substitute: that returns only the first 40 hotels and truncates the
      // requested property. Retry dropped/empty SVAMI responses and try the
      // English name, aliases, the original name and "name, city" forms.
      const variants: string[] = [];
      const addVariant = (value: string | undefined) => {
        const clean = (asString(value) || '').trim();
        if (!clean) return;
        if (!variants.some(existing => existing.toLowerCase() === clean.toLowerCase())) variants.push(clean);
      };
      addVariant(supplierHotelName);
      for (const alias of input.hotelNameAliases || []) addVariant(alias);
      addVariant(input.hotelName);
      const city = asString(input.city);
      if (city) {
        for (const base of [...variants]) {
          addVariant(`${base}, ${city}`);
        }
      }
      resolveMytourMatch = async (maxVariants?: number) => {
        const attempts: string[] = [];
        let seenCandidates = 0;
        let sawAmbiguous = false;
        const deadline = nowMs() + 30000;
        for (const variant of variants.slice(0, Math.max(1, Math.trunc(Number(maxVariants) || variants.length)))) {
          if (nowMs() > deadline) break;
          attempts.push(variant);
          const identity = await findMyTourHotel({
            hotelName: variant,
            limit: 10,
          }, {
            fetchImpl: options.fetchImpl,
            timeoutMs: 8000,
            // Recovery is one controlled lookup; do not multiply transport
            // retries on top of it. Initial identity resolution keeps its
            // existing dropped-connection retry.
            attempts: maxVariants === 1 ? 1 : 2,
          }).catch(() => null);
          const usable = (identity?.offers || []).filter(item => Boolean(
            normalizeSabreChain(item.chainCode) && normalizeSabreHotelCode(item.hotelCode),
          ));
          seenCandidates = Math.max(seenCandidates, usable.length);
          if (!usable.length) continue;
          const decision = decideHotelMatch(usable, input.hotelName, {
            city: input.city,
            nameOf: item => item.name,
            cityOf: item => item.city,
            alternateQueries: aliases,
            // A wrong city-mate can share "Guangzhou" and "Hotel" without the
            // brand (for example Four Seasons for a Sheraton query) and score
            // 0.85. FlyBest's identity lookup must require the stronger match.
            minimumScore: 0.9,
          });
          if (decision.status === 'matched') {
            return {
              match: {
                name: decision.item.name,
                chainCode: normalizeSabreChain(decision.item.chainCode),
                hotelCode: normalizeSabreHotelCode(decision.item.hotelCode),
                ...(decision.item.sabreCode ? { sabreCode: decision.item.sabreCode } : {}),
                ...(decision.item.city ? { city: decision.item.city } : {}),
                ...(decision.item.country ? { country: decision.item.country } : {}),
                ...(decision.item.aid ? { aid: decision.item.aid } : {}),
              },
              candidateCount: usable.length,
              ambiguous: false,
              attempts,
            };
          }
          if (decision.status === 'ambiguous') {
            sawAmbiguous = true;
            seenCandidates = Math.max(seenCandidates, decision.candidates.length);
          }
        }
        return { match: undefined, candidateCount: seenCandidates, ambiguous: sawAmbiguous, attempts };
      };
      const resolved = await resolveMytourMatch();
      identityAttempts = resolved.attempts;
      candidateCount = resolved.candidateCount;
      identityAmbiguous = resolved.ambiguous;
      match = resolved.match;
      if (!match) {
        return notFoundResult('flybest', startedAt, identityAmbiguous
          ? 'SVAMI/MyTour 返回多个同样匹配的酒店候选，酒店身份待确认；未查询 FlyBest 权益价，未选择任何编码。'
          : 'SVAMI/MyTour 未解析到目标酒店的 Sabre 连锁/酒店代码（已重试并尝试英文名、别名与加城市名）；无法确认 FlyBest 权益价，未使用城市搜索猜测。', {
          identity_attempts: identityAttempts,
          mytour_candidates_count: candidateCount,
          identity_status: identityAmbiguous ? 'ambiguous' : 'not_found',
          ...(identityAmbiguous ? { identity_ambiguous: true } : {}),
        });
      }
      candidateCount = Math.max(1, candidateCount);
    }
    if (!match.chainCode || !match.hotelCode) {
      return notFoundResult('flybest', startedAt, '酒店 Sabre 编码无效，未发送 FlyBest 查价。', { identity_status: 'invalid' });
    }
    const callRates = async (current: NonNullable<typeof match>) => {
      const toolResult = await client.callTool('sabre_hotel_rates_coded', {
        hotel_code: current.hotelCode,
        chain_code: current.chainCode,
        hotel_name: current.name || input.hotelName,
        check_in: input.checkIn,
        check_out: input.checkOut,
        adults: Math.min(8, Math.max(1, Math.trunc(Number(input.adults) || 2))),
        with_perks: true,
        // Ask for benefit text on more than the default cheapest five rows per
        // programme so negotiated plans further down the list still carry their
        // breakfast / credit / upgrade wording. FlyBest caps this at 10 and
        // returns HTTP 422 above it.
        perks_top_n: 10,
        negotiated_only: false,
        cheapest_first: true,
        // Tool default is 60 and allows up to 400 rows, cheapest first. A cap of
        // 6 dropped suites/villas behind cheaper rooms before matching.
        max_rows: 400,
        currency: String(input.currency || 'CNY').toUpperCase(),
      });
      const textContent = (toolResult.content || [])
        .filter(item => item && item.type === 'text' && typeof item.text === 'string')
        .map(item => String(item.text))
        .filter(Boolean);
      return { toolResult, textContent, fullText: textContent.join('\n') };
    };
    let rateCall = await callRates(match);
    let identityRecoveryAttempted = false;
    let identityRecoverySucceeded = false;
    let explicitInvalidOld = false;
    let identityInvalidReason = '';
    const invalidOldMetadata = () => ({
      identity_status: 'invalid',
      sabre_identity_invalid: true,
      sabre_identity_invalid_reason: identityInvalidReason || 'explicit_sabre_identity_invalid',
      identity_recovery: {
        attempted: identityRecoveryAttempted,
        succeeded: identityRecoverySucceeded,
      },
    });
    if (rateCall.toolResult.isError && isExplicitInvalidSabreError(rateCall.fullText)) {
      identityInvalidReason = 'explicit_sabre_identity_invalid';
      explicitInvalidOld = identityFromProfile;
      // Only an explicit invalid-code/identity response may pause the old
      // mapping. Timeout, rate limit, auth expiry, sold out and parse failures
      // never enter this branch.
      if (explicitInvalidOld && input.allowMytour !== false) {
        identityRecoveryAttempted = true;
        const recovery = resolveMytourMatch
          ? await resolveMytourMatch(1)
          : await (async () => {
              // Codes came from a saved profile, so the normal MyTour path did
              // not build variants. Recovery is still exactly one controlled
              // lookup using the best supplier-facing name.
              const supplierName = pickSupplierHotelName(input.hotelName, input.hotelNameAliases);
              const identity = await findMyTourHotel({
                hotelName: supplierName,
                limit: 10,
              }, { fetchImpl: options.fetchImpl, timeoutMs: 8000, attempts: 1 }).catch(() => null);
              const usable = (identity?.offers || []).filter(item => Boolean(
                normalizeSabreChain(item.chainCode) && normalizeSabreHotelCode(item.hotelCode),
              ));
              if (!usable.length) {
                return { match: undefined, candidateCount: 0, ambiguous: false, attempts: [supplierName] };
              }
              const decision = decideHotelMatch(usable, input.hotelName, {
                city: input.city,
                nameOf: item => item.name,
                cityOf: item => item.city,
                alternateQueries: [supplierName, ...(input.hotelNameAliases || [])],
                minimumScore: 0.9,
              });
              if (decision.status !== 'matched') {
                return {
                  match: undefined,
                  candidateCount: usable.length,
                  ambiguous: decision.status === 'ambiguous',
                  attempts: [supplierName],
                };
              }
              return {
                match: {
                  name: decision.item.name,
                  chainCode: normalizeSabreChain(decision.item.chainCode),
                  hotelCode: normalizeSabreHotelCode(decision.item.hotelCode),
                  ...(decision.item.sabreCode ? { sabreCode: decision.item.sabreCode } : {}),
                  ...(decision.item.city ? { city: decision.item.city } : {}),
                  ...(decision.item.country ? { country: decision.item.country } : {}),
                  ...(decision.item.aid ? { aid: decision.item.aid } : {}),
                },
                candidateCount: usable.length,
                ambiguous: false,
                attempts: [supplierName],
              };
            })();
        if (recovery.match) {
          const recoveredCall = await callRates(recovery.match);
          const recoveredInvalid = recoveredCall.toolResult.isError
            && isExplicitInvalidSabreError(recoveredCall.fullText);
          if (!recoveredInvalid) {
            match = recovery.match;
            rateCall = recoveredCall;
            candidateCount = Math.max(1, recovery.candidateCount);
            identityRecoverySucceeded = true;
            identityFromProfile = false;
          } else {
            return failureResult('flybest', startedAt, 'FlyBest 确认原 Sabre 编码无效，且重新查号并验证一次仍未通过；已保留原因供管理员处理，不再重复查号。', {
              ...invalidOldMetadata(),
              old_chain_code: formatSabreCode(verifiedChainCode, verifiedHotelCode),
              identity_candidate_ambiguous: recovery.ambiguous,
            }, 'IDENTITY_INVALID');
          }
        } else {
          return failureResult('flybest', startedAt, recovery.ambiguous
            ? 'FlyBest 确认原 Sabre 编码无效；重新查号存在多个匹配候选，已停止自动恢复并留待管理员确认。'
            : 'FlyBest 确认原 Sabre 编码无效；重新查号未得到唯一已核验身份，已停止自动恢复并留待管理员处理。', {
            ...invalidOldMetadata(),
            old_chain_code: formatSabreCode(verifiedChainCode, verifiedHotelCode),
            identity_candidate_ambiguous: recovery.ambiguous,
          }, recovery.ambiguous ? 'IDENTITY_AMBIGUOUS' : 'IDENTITY_INVALID');
        }
      } else if (explicitInvalidOld) {
        // MyTour helper disabled/excluded: still record the confirmed invalid
        // mapping, but never make a second supplier call.
        return failureResult('flybest', startedAt, 'FlyBest 确认酒店 Sabre 编码无效；酒店身份辅助渠道当前不可用，未自动重新查号。旧映射将暂停使用，等待管理员处理。', {
          ...invalidOldMetadata(),
          old_chain_code: formatSabreCode(verifiedChainCode, verifiedHotelCode),
        }, 'IDENTITY_INVALID');
      }
    }
    if (rateCall.toolResult.isError) {
      throw new TravelProviderError('TOOL_ERROR', 'FlyBest 工具返回错误');
    }
    if (!match) {
      return failureResult('flybest', startedAt, 'FlyBest 酒店身份未能确认，未解析价格。', { identity_status: 'unresolved' }, 'IDENTITY_UNRESOLVED');
    }
    const finalMatch = match;
    const { toolResult, textContent, fullText } = rateCall;
    const requestedCurrency = String(input.currency || 'CNY').toUpperCase();
    const resolvedHotel = { name: finalMatch.name, chain_code: finalMatch.chainCode, hotel_code: finalMatch.hotelCode, sabre: finalMatch.sabreCode };
    let payload: unknown = toolResult.structuredContent;
    if (payload === undefined || payload === null) {
      if (!/^\s*\d+\s+rates?\s+for\s+hotel\b/im.test(fullText)) {
        for (const item of textContent) {
          const parsed = parseJsonText(item);
          if (parsed !== undefined) {
            payload = parsed;
            break;
          }
        }
      }
    }
    const responseHotelCode = flyBestResponseHotelCode({
      payload,
      text: fullText,
      chainCode: finalMatch.chainCode,
    });
    const verifiedIdentity: VerifiedFlyBestIdentity | undefined = buildVerifiedFlyBestIdentity({
      chainCode: finalMatch.chainCode,
      hotelCode: finalMatch.hotelCode,
      aid: finalMatch.aid,
      source: identityFromProfile ? 'profile+flybest_response' : 'mytour+flybest_response',
      candidateCount,
      uniqueCandidate: true,
      candidateName: finalMatch.name || input.hotelName,
      candidateCity: finalMatch.city || input.city,
      candidateCountry: finalMatch.country,
      responseHotelCode,
      verifiedAt: new Date().toISOString(),
    });
    const identityMetadata = (): Record<string, unknown> => ({
      ...(verifiedIdentity ? { sabre_identity: verifiedIdentity } : {
        sabre_identity: {
          status: 'unverified',
          reason: 'identity_incomplete',
          chain_code: finalMatch.chainCode,
          hotel_code: finalMatch.hotelCode,
          response_hotel_code: responseHotelCode || null,
        },
      }),
      ...(explicitInvalidOld ? {
        sabre_identity_replaced_invalid: true,
        identity_recovery: {
          attempted: identityRecoveryAttempted,
          succeeded: identityRecoverySucceeded,
        },
      } : {}),
      ...(identityAttempts.length ? { identity_attempts: identityAttempts } : {}),
      ...(candidateCount ? { mytour_candidates_count: candidateCount } : {}),
    });
    if (verifiedIdentity && responseHotelCode && responseHotelCode !== finalMatch.hotelCode) {
      // The supplier answered for a different property: never present those
      // prices as the requested hotel, and mark the old pair for review.
      return notFoundResult('flybest', startedAt, 'FlyBest 回包中的酒店编号与请求不一致，已停止展示该价格并等待管理员核验身份。', {
        resolved_hotel: resolvedHotel,
        ...identityMetadata(),
        sabre_identity_mismatch: true,
        identity_recovery: { attempted: identityRecoveryAttempted, succeeded: identityRecoverySucceeded },
      });
    }
    // A one-block FlyBest text response contains "[0]" and can look like a
    // JSON number array to the generic JSON extractor. Treat the known
    // rate-text shape as text, not as structured content.
    const textRateShape = /(?:^|\n)\s*\[\d+\]\s+\S+/.test(fullText)
      && (/rates?\s+for\s+hotel\b/i.test(fullText)
        || /SHOWING\s+\d+\s+OF\s+\d+\s+ROWS/i.test(fullText)
        || /bookable_now\s*=/i.test(fullText));
    if (payload === undefined || payload === null) {
      const parsedText = flyBestOffersFromText(fullText, nights, requestedCurrency, finalMatch.name || input.hotelName);
      if (parsedText.rateBlocks > 0) {
        if (parsedText.offers.length) {
          return okResult('flybest', startedAt, parsedText.offers.sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity)), {
            resolved_hotel: resolvedHotel,
            ...identityMetadata(),
            parse_mode: 'text_rates',
            parser_unverified: true,
            ...(parsedText.truncated || upstreamTruncatedFlag(payload) ? { upstream_truncated: true } : {}),
            rate_blocks: parsedText.rateBlocks,
            advisor_rates: parsedText.advisorRates,
            public_rates: parsedText.publicRates,
            unbookable_skipped: parsedText.unbookableSkipped,
            no_price_skipped: parsedText.noPriceSkipped,
            advertised_rates: parsedText.advertisedRates,
            declared_rows: parsedText.declaredRows,
            received_rows: parsedText.receivedRows,
            missing_rows: parsedText.missingRows,
            pending_rows: parsedText.pendingRows,
            unrecognized_rows: parsedText.unrecognizedRows,
            row_diagnostics: parsedText.rows,
            note: 'FlyBest 直达查价：SVAMI/MyTour 查号 + sabre_hotel_rates_coded。权益价与公开价已分开；只查价不在该渠道下单。',
          });
        }
        return notFoundResult('flybest', startedAt, parsedText.unbookableSkipped > 0 && parsedText.noPriceSkipped === 0
          ? 'FlyBest 仅返回会员专属或当前不可预订的价格，未返回可对外展示的权益价/公开价'
          : 'FlyBest 未返回可解析的可订价格', {
          resolved_hotel: resolvedHotel,
          ...identityMetadata(),
          parse_mode: 'text_empty',
          parser_unverified: true,
          rate_blocks: parsedText.rateBlocks,
          unbookable_skipped: parsedText.unbookableSkipped,
          no_price_skipped: parsedText.noPriceSkipped,
          declared_rows: parsedText.declaredRows,
          received_rows: parsedText.receivedRows,
          missing_rows: parsedText.missingRows,
          pending_rows: parsedText.pendingRows,
          unrecognized_rows: parsedText.unrecognizedRows,
          row_diagnostics: parsedText.rows,
          ...(parsedText.truncated ? { upstream_truncated: true } : {}),
        });
      }
      if (/\b0\s+rates?\s+for\s+hotel\b/i.test(fullText) || /Sabre returned no priced rate rows/i.test(fullText)) {
        return notFoundResult('flybest', startedAt, 'FlyBest 直达查价未返回可订房价（可能售罄、日期无房或人数不适用）；不等于该酒店没有权益价', {
          resolved_hotel: resolvedHotel,
          ...identityMetadata(),
          parse_mode: 'text_empty',
          parser_unverified: true,
        });
      }
      if (textContent.length) {
        const referenceText = narrativeText(fullText, 4000);
        if (referenceText) {
          return okResult('flybest', startedAt, [{
            priceKind: 'reference_text',
            currency: requestedCurrency,
            roomName: 'FlyBest 文字摘要（未结构化）',
            refundable: null,
            inventoryStatus: 'unknown',
            isOnRequest: null,
            hotelName: finalMatch.name,
            referenceText,
            priceNote: 'FlyBest 返回文字摘要，未猜测结构化价格；需按权益条款核对。',
            flyBestEstimateRate: flyBestFullPrepaymentText(fullText, requestedCurrency) ? 9 : 8,
          }], {
            resolved_hotel: resolvedHotel,
            ...identityMetadata(),
            parse_mode: 'text',
            parser_unverified: true,
            ...(upstreamTruncatedFlag(payload) ? { upstream_truncated: true } : {}),
            note: 'FlyBest 需 OAuth 授权；当前使用只读工具，不在该渠道下单。',
          });
        }
      }
      return notFoundResult('flybest', startedAt, 'FlyBest 未返回可解析的价格', { resolved_hotel: resolvedHotel, ...identityMetadata(), parse_mode: 'text_empty', parser_unverified: true });
    }
    const records = findFlyBestRateRecords(payload);
    let offers = records
      .map((record, index) => flyBestOfferFromRecord(record, nights, requestedCurrency, finalMatch.name || input.hotelName, index))
      .filter((offer): offer is TravelOffer => offer !== null)
      .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity));
    // structuredContent is preferred, but an empty/partial structured payload
    // must not hide rows that are present in the text rendering.
    const textSupplement = textRateShape
      ? flyBestOffersFromText(fullText, nights, requestedCurrency, finalMatch.name || input.hotelName)
      : undefined;
    let mappedRows = 0;
    let textOnlyRows = 0;
    let sourceConflicts = 0;
    if (textSupplement && textSupplement.offers.length) {
      if (offers.length) {
        const merged = flyBestMergeStructuredAndText(offers, textSupplement.offers);
        offers = merged.offers;
        mappedRows = merged.mapped;
        textOnlyRows = merged.textOnly;
        sourceConflicts = merged.conflicts;
      } else {
        offers = textSupplement.offers
          .filter(offer => offer.parseStatus === 'parsed' || offer.parseStatus === undefined)
          .map(offer => ({
            ...offer,
            rawDetails: { ...(offer.rawDetails || {}), sourceMappedFrom: 'text_only_after_empty_structured' },
          }));
        textOnlyRows = offers.length;
      }
    }
    offers.sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity));
    return okResult('flybest', startedAt, offers, {
      resolved_hotel: resolvedHotel,
      ...identityMetadata(),
      parse_mode: textSupplement?.offers.length
        ? (records.length ? 'structured+text' : 'text_fallback')
        : 'structured',
      parser_unverified: true,
      structured_rows: records.length,
      text_rows: textSupplement?.offers.length || 0,
      mapped_rows: mappedRows,
      text_only_rows: textOnlyRows,
      source_conflicts: sourceConflicts,
      ...(textSupplement ? {
        declared_rows: textSupplement.declaredRows,
        received_rows: Math.max(textSupplement.receivedRows, records.length),
        missing_rows: textSupplement.missingRows,
        pending_rows: textSupplement.pendingRows + offers.filter(offer => offer.parseStatus === 'pending').length,
        unrecognized_rows: textSupplement.unrecognizedRows,
        row_diagnostics: textSupplement.rows,
      } : {}),
      ...(upstreamTruncatedFlag(payload) ? { upstream_truncated: true } : {}),
      note: 'FlyBest 权益价，只查价不在该渠道下单；价格结构在首次真实授权查询后仍需核对。',
    });
  } catch (error) {
    return failureResult('flybest', startedAt, safeTravelHint('FlyBest', error), undefined, safeTravelDiagnostic(error));
  }
}
