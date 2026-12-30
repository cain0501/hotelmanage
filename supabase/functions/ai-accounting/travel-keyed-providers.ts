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
  cleanSupplierText,
  elapsed,
  extractMcpJson,
  failureResult,
  hotelNameMatchScore,
  isRecord,
  needsInputResult,
  normalizeMealLabel,
  notFoundResult,
  nowMs,
  okResult,
  parseJsonText,
  parseLocalizedAmount,
  safeHttpUrl,
} from './travel-adapter-common.ts';
import type { AdapterResult, TravelOffer } from './travel-adapter-common.ts';
import { findMyTourHotel } from './travel-keyless-providers.ts';

const LITEAPI_URL = 'https://mcp.connect.nuitee.com/api/mcp';
const DIRECTRATE_URL = 'https://api.directrate.dev/mcp';
const FLYBEST_URL = 'https://ai.flybest.org/mcp';
const CTRIP_WENDAO_URL = 'https://wendao-skill-prod.ctrip.com/skill/query';

export type LiteApiHotelInput = {
  hotelName: string;
  city?: string;
  country?: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  rooms: number;
  children?: number;
  childAges?: number[];
  currency?: string;
};

export type DirectRateAwardInput = {
  hotelName: string;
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
  city?: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  currency?: string;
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

function firstAmount(value: unknown): { amount?: number; currency?: string } {
  if (Array.isArray(value)) {
    for (const item of value) {
      const parsed = firstAmount(item);
      if (parsed.amount !== undefined) return parsed;
    }
    return {};
  }
  if (isRecord(value)) {
    const amount = asNumber(value.amount ?? value.value ?? value.total);
    return {
      ...(amount !== undefined ? { amount } : {}),
      ...(asString(value.currency) ? { currency: asString(value.currency) } : {}),
    };
  }
  const amount = asNumber(value);
  return amount !== undefined ? { amount } : {};
}

function sumAmounts(value: unknown): { amount: number; currency?: string } | null {
  if (!Array.isArray(value)) return null;
  let total = 0;
  let currency: string | undefined;
  let found = false;
  for (const item of value) {
    const parsed = firstAmount(item);
    if (parsed.amount === undefined) continue;
    if (currency && parsed.currency && parsed.currency !== currency) continue;
    currency = currency || parsed.currency;
    total += parsed.amount;
    found = true;
  }
  return found ? { amount: total, currency } : null;
}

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

function cancellationFromLiteApi(rate: Record<string, unknown>): { refundable?: boolean | null; text?: string } {
  const policy = isRecord(rate.cancellationPolicies) ? rate.cancellationPolicies : {};
  const tag = asString(policy.refundableTag);
  const refundable = tag === 'RFN' ? true : tag === 'NRFN' ? false : null;
  const infos = Array.isArray(policy.cancelPolicyInfos) ? policy.cancelPolicyInfos.filter(isRecord) : [];
  const parts = infos.slice(0, 2).map((info) => {
    const time = asString(info.cancelTime);
    const amount = asNumber(info.amount);
    const currency = asString(info.currency);
    const type = asString(info.type);
    const penalty = amount === undefined ? '' : type === 'percentage' ? `${amount}%` : `${currency || ''}${amount}`.trim();
    return [time ? `${time} 前` : '', penalty ? `取消扣费 ${penalty}` : ''].filter(Boolean).join(' ');
  }).filter(Boolean);
  if (refundable === false && !parts.length) parts.unshift('不可退款');
  return {
    refundable,
    ...(parts.length ? { text: parts.join('；') } : tag ? { text: tag === 'RFN' ? '可退款' : tag === 'NRFN' ? '不可退款' : tag } : {}),
  };
}

function liteApiOfferFromRoomType(
  roomType: Record<string, unknown>,
  hotelId: string | undefined,
  nights: number,
  rooms: number,
  requestedCurrency: string,
  sandbox: boolean,
): TravelOffer | null {
  const rates = Array.isArray(roomType.rates) ? roomType.rates.filter(isRecord) : [];
  if (!rates.length) return null;
  const first = rates[0];
  const offerRetail = firstAmount(roomType.offerRetailRate);
  let grossTotal = offerRetail.amount;
  let grossCurrency = offerRetail.currency;
  if (grossTotal === undefined) {
    const summed = rates
      .map(rate => sumAmounts(isRecord(rate.retailRate) ? rate.retailRate.total : undefined))
      .filter((item): item is { amount: number; currency?: string } => Boolean(item));
    if (!summed.length) return null;
    grossTotal = summed.reduce((sum, item) => sum + item.amount, 0);
    grossCurrency = summed.find(item => item.currency)?.currency;
  }
  if (!(grossTotal > 0)) return null;
  let commissionTotal = 0;
  let commissionCurrency: string | undefined;
  for (const rate of rates) {
    const commission = sumAmounts(rate.commission);
    if (commission) {
      if (commissionCurrency && commission.currency && commission.currency !== commissionCurrency) continue;
      commissionCurrency = commission.currency || commissionCurrency;
      commissionTotal += commission.amount;
    }
  }
  const safeCommission = commissionCurrency && grossCurrency && commissionCurrency !== grossCurrency ? 0 : commissionTotal;
  const netTotal = Math.max(0, grossTotal - safeCommission);
  const currency = grossCurrency || commissionCurrency || requestedCurrency;
  const pricePerNight = Math.round((netTotal / Math.max(1, nights) / Math.max(1, rooms)) * 100) / 100;
  const name = asString(first.name);
  const boardName = asString(first.boardName) || asString(first.boardType);
  const taxLists = rates.map(rate => {
    const retail = isRecord(rate.retailRate) ? rate.retailRate : {};
    return Array.isArray(retail.taxesAndFees) ? retail.taxesAndFees.filter(isRecord) : null;
  });
  let taxIncluded: boolean | null = null;
  const knownTaxLists = taxLists.filter((item): item is Record<string, unknown>[] => item !== null);
  if (knownTaxLists.length) {
    taxIncluded = knownTaxLists.every(list => list.every(item => item.included !== false || Number(item.amount) === 0));
  }
  const cancel = cancellationFromLiteApi(first);
  return {
    priceKind: 'cash',
    currency,
    pricePerNight,
    totalPrice: Math.round(netTotal * 100) / 100,
    taxIncluded,
    roomName: name || asString(first.name) || '房型名称未返回',
    roomNameEn: name,
    mealPlan: normalizeMealLabel(boardName),
    cancellationPolicy: cancel.text,
    refundable: cancel.refundable ?? null,
    inventoryStatus: 'unknown',
    isOnRequest: null,
    isSandbox: sandbox,
    hotelName: undefined,
    providerHotelId: hotelId,
    priceNote: [
      'LiteAPI 渠道价',
      safeCommission > 0
        ? `报价总额 ${grossTotal} 含佣，已按总额减佣金 ${safeCommission} 估算净价（${currency}）`
        : '返回报价未包含可扣除佣金，按返回总额计',
      sandbox ? '沙盒价格，不承诺真实可订' : '请以预订/确认时价格为准',
      boardName ? `餐食：${boardName}` : '',
    ].filter(Boolean).join('；'),
    rawDetails: {
      grossTotal,
      commissionTotal: safeCommission,
      netTotal,
      boardType: asString(first.boardType),
      refundableTag: asString(first.cancellationPolicies && isRecord(first.cancellationPolicies) ? first.cancellationPolicies.refundableTag : undefined),
      offerId: asString(roomType.offerId),
      rateId: asString(first.rateId),
      occupancyNumber: asNumber(first.occupancyNumber),
    },
  };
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
  const rooms = Math.min(8, Math.max(1, Math.trunc(Number(input.rooms) || 1)));
  const adults = Math.min(16, Math.max(1, Math.trunc(Number(input.adults) || 2)));
  const childAges = Array.isArray(input.childAges) ? input.childAges.map(age => Math.min(17, Math.max(0, Math.trunc(age)))) : [];
  const childCount = Math.max(0, Math.trunc(Number(input.children) || 0));
  if (childCount > 0 && childAges.length === 0) return needsInputResult('liteapi', startedAt, '携带儿童时需要提供儿童年龄数组');
  const occupancies = Array.from({ length: rooms }, (_, index) => ({
    adults,
    ...(index === 0 && childAges.length ? { children: childAges } : {}),
  }));
  try {
    const client = compactMcp(LITEAPI_URL, { 'X-API-Key': options.apiKey }, options.fetchImpl, options.timeoutMs ?? 40000);
    const args: Record<string, unknown> = {
      hotelName: input.hotelName,
      ...(input.city ? { cityName: input.city } : {}),
      ...(input.country ? { countryCode: String(input.country).toUpperCase().slice(0, 2) } : {}),
      checkin: input.checkIn,
      checkout: input.checkOut,
      occupancies,
      currency: String(input.currency || 'CNY').toUpperCase(),
      guestNationality: 'CN',
      timeout: 12,
      maxRatesPerHotel: 5,
      roomMapping: true,
      includeHotelData: true,
    };
    const payloadRaw = assertBusinessSuccess(extractMcpJson(await client.callTool('post_hotels_rates', args), 'LiteAPI'), 'LiteAPI');
    if (!isRecord(payloadRaw)) throw new Error('LiteAPI 返回格式无法识别');
    const payload = payloadRaw;
    const hotelList = liteApiHotelList(payload);
    if (!hotelList.length) return notFoundResult('liteapi', startedAt, 'LiteAPI 未返回匹配酒店的房型价格');
    const nameMap = liteApiHotelNames(payload);
    let selected: Record<string, unknown> | null = null;
    let selectedName = '';
    if (hotelList.length === 1) {
      selected = hotelList[0];
      const id = asString(selected.hotelId) || '';
      selectedName = nameMap.get(id) || asString(selected.hotelName) || asString(selected.name) || input.hotelName;
    } else {
      let bestScore = 0;
      for (const hotel of hotelList) {
        const id = asString(hotel.hotelId) || '';
        const name = nameMap.get(id) || asString(hotel.hotelName) || asString(hotel.name) || '';
        const score = hotelNameMatchScore(input.hotelName, name);
        if (score > bestScore) {
          bestScore = score;
          selected = hotel;
          selectedName = name;
        }
      }
    }
    if (!selected) return notFoundResult('liteapi', startedAt, `LiteAPI 返回 ${hotelList.length} 家酒店但未匹配到目标酒店`, { requested: input.hotelName });
    const roomTypes = Array.isArray(selected.roomTypes) ? selected.roomTypes.filter(isRecord) : [];
    const sandbox = Boolean(payload.sandbox === true || selected.sandbox === true || /^sand_/i.test(options.apiKey));
    const offers = roomTypes
      .map(roomType => liteApiOfferFromRoomType(roomType, asString(selected!.hotelId), nights, rooms, String(args.currency), sandbox))
      .filter((offer): offer is TravelOffer => offer !== null)
      .map(offer => ({ ...offer, hotelName: selectedName || input.hotelName }))
      .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity))
      .slice(0, 8);
    return okResult('liteapi', startedAt, offers, {
      selected_hotel_name: selectedName,
      provider_hotel_id: asString(selected.hotelId),
      sandbox,
      commission_adjusted: true,
      note: sandbox
        ? 'LiteAPI 沙盒价格，不是真实可订报价；仅用于接口验证。'
        : 'LiteAPI 返回的含佣报价已折算净价；实际扣佣与税费以预订为准。',
    });
  } catch (error) {
    return failureResult('liteapi', startedAt, `LiteAPI 查询失败：${cleanSupplierText(error instanceof Error ? error.message : error, 300)}`);
  }
}

const DIRECTRATE_CHAINS = new Set([
  'marriott', 'hilton', 'hyatt', 'ihg', 'wyndham', 'choice', 'radisson', 'iprefer', 'melia',
  'premierinn', 'bestwestern', 'booking', 'expedia', 'hotelscom', 'ctrip', 'agoda',
]);

function directRateHotelMatches(payload: Record<string, unknown>): Record<string, unknown>[] {
  if (Array.isArray(payload.hotels)) return payload.hotels.filter(isRecord);
  if (isRecord(payload.data) && Array.isArray(payload.data.hotels)) return payload.data.hotels.filter(isRecord);
  if (Array.isArray(payload.data)) return payload.data.filter(isRecord);
  return [];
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
  const rooms = Math.min(8, Math.max(1, Math.trunc(Number(input.rooms) || 1)));
  const adults = Math.min(8, Math.max(1, Math.trunc(Number(input.adults) || 2)));
  const childAges = Array.isArray(input.childAges)
    ? input.childAges.map(age => Math.min(17, Math.max(0, Math.trunc(age)))).slice(0, 8)
    : [];
  try {
    const client = compactMcp(DIRECTRATE_URL, { 'x-api-key': options.apiKey }, options.fetchImpl, options.timeoutMs ?? 35000);
    let hotelCode = asString(input.hotelCode);
    let resolvedName: string | undefined;
    let resolutionCredits: number | undefined;
    if (!hotelCode) {
      if (!asString(input.city)) {
        return needsInputResult('directrate', startedAt, '未提供 Directrate 酒店代码时，需要英文城市名以解析酒店代码；也可在参数中提供 directrate_hotel_code');
      }
      const lookup = assertBusinessSuccess(extractMcpJson(await client.callTool('hotels', {
        chain,
        q: input.city,
        ...(input.country ? { country: String(input.country).toUpperCase().slice(0, 2) } : {}),
      }), 'Directrate'), 'Directrate');
      if (isRecord(lookup)) resolutionCredits = asNumber(lookup.credits_charged);
      if (!isRecord(lookup)) throw new Error('Directrate 酒店代码解析返回格式无法识别');
      const matches = directRateHotelMatches(lookup);
      if (!matches.length) return notFoundResult('directrate', startedAt, `Directrate 未在 ${chain} 找到 ${input.city} 的酒店代码`, { chain });
      let best: { item: Record<string, unknown>; score: number } | null = null;
      for (const item of matches) {
        const score = hotelNameMatchScore(input.hotelName, asString(item.name) || '');
        if (score > 0 && (!best || score > best.score)) best = { item, score };
      }
      if (!best) {
        return notFoundResult('directrate', startedAt, `Directrate 返回 ${matches.length} 个 ${chain} 酒店代码，但未匹配到目标酒店；可在参数中提供 directrate_hotel_code`, { chain });
      }
      hotelCode = asString(best.item.code);
      resolvedName = asString(best.item.name);
      if (!hotelCode) return notFoundResult('directrate', startedAt, 'Directrate 匹配到酒店但没有返回可用代码', { chain });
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
    const hotelName = asString(hotel.name) || resolvedName || input.hotelName;
    const cash = isRecord(payload.cash_comparison) ? payload.cash_comparison : {};
    const cashCurrency = asString(cash.currency);
    const lowestCash = asNumber(cash.lowest_cash_after_tax) ?? asNumber(cash.lowest_cash);
    const cpp = asNumber(payload.cpp);
    if (status && !['available', 'ok', 'success'].includes(status.toLowerCase())) {
      return notFoundResult('directrate', startedAt, `Directrate 状态：${status}${asString(payload.note) ? `，${asString(payload.note)}` : ''}`, {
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
        awardType: asString(rate.award_type),
        centsPerPoint: cpp,
        lowestCash,
        lowestCashCurrency: cashCurrency,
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
      .slice(0, 6);
    if (!offers.length && payload.lowest_points !== null && payload.lowest_points !== undefined) {
      const lowestPoints = asNumber(payload.lowest_points);
      if (lowestPoints && lowestPoints > 0) {
        offers = [{
          priceKind: 'points',
          currency: cashCurrency || String(input.currency || 'CNY'),
          pointsPerNight: lowestPoints,
          pointsTotal: asNumber(payload.lowest_points_total) ?? lowestPoints * nights * rooms,
          cashCopay: asNumber(payload.cash_copay),
          awardType: 'lowest_points',
          centsPerPoint: cpp,
          lowestCash,
          lowestCashCurrency: cashCurrency,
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
      provider_resolution_used: !input.hotelCode,
      credits_charged: creditsCharged,
      resolution_credits: resolutionCredits,
      note: 'Directrate 积分房只读参考；积分房会消耗账户 credits。',
    });
  } catch (error) {
    return failureResult('directrate', startedAt, `Directrate 积分查询失败：${cleanSupplierText(error instanceof Error ? error.message : error, 300)}`);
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
      const preview = cleanSupplierText(rawText, 240);
      throw new Error(`问道返回 HTTP ${response.status}${preview ? `：${preview}` : ''}`);
    }
    const trimmed = rawText.trim();
    if (!trimmed) throw new Error('问道返回空响应');
    let summary = trimmed;
    if (/^[\[{]/.test(trimmed)) {
      const parsed = parseJsonText(trimmed);
      if (isRecord(parsed)) {
        if (parsed.success === false || parsed.error || parsed.code && Number(parsed.code) >= 400) {
          throw new Error(cleanSupplierText(parsed.message || parsed.error || parsed.msg || '问道返回错误', 240));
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
      throw new Error(`问道授权异常：${text.slice(0, 180)}`);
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
    return failureResult('ctrip', startedAt, `问道查询失败：${cleanSupplierText(error instanceof Error ? error.message : error, 300)}`);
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
  if (total === undefined && perNight !== undefined) total = Math.round(perNight * nights * 100) / 100;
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
  const perksSource = record.perks ?? record.benefits ?? record.amenities ?? record.inclusions;
  const perksText = Array.isArray(perksSource)
    ? perksSource.map(item => cleanSupplierText(isRecord(item) ? (item.name ?? item.description ?? item.title) : item, 100)).filter(Boolean)
    : typeof perksSource === 'string' ? [cleanSupplierText(perksSource, 200)].filter(Boolean) : [];
  const credit = record.hotel_credit ?? record.hotelCredit ?? record.credit;
  const upgrades = record.upgrade ?? record.room_upgrade ?? record.roomUpgrade;
  return {
    priceKind: 'perks',
    currency: currency || requestedCurrency,
    pricePerNight: perNight,
    totalPrice: total ?? Math.round(perNight * nights * 100) / 100,
    taxIncluded: null,
    roomName: room || rateName || '权益价方案',
    bedType: cleanSupplierText(record.bed_type ?? record.bedType, 100),
    mealPlan: normalizeMealLabel(meal) || (breakfast ? '含早餐' : undefined),
    cancellationPolicy: cleanSupplierText(record.cancellation_policy ?? record.cancellationPolicy ?? record.cancel_policy ?? record.cancelPolicy, 200),
    refundable,
    inventoryStatus: 'unknown',
    isOnRequest: null,
    hotelName,
    priceNote: [
      'FlyBest 权益价，只查价不在该渠道下单',
      rateName ? `方案：${rateName}` : '',
      ...perksText,
      credit ? `酒店消费额度：${cleanSupplierText(credit, 120)}` : '',
      upgrades ? `升级权益：${cleanSupplierText(upgrades, 120)}` : '',
      '价格通常含早餐及权益，具体以权益条款为准',
    ].filter(Boolean).join('；'),
    rawDetails: {
      rateName,
      refundableTag: refundableRaw,
      freeCancellation: freeCancel,
    },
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
    const identity = await findMyTourHotel({ hotelName: input.hotelName, city: input.city, limit: 5 }, { fetchImpl: options.fetchImpl, timeoutMs: 20000 });
    if (identity.status === 'error') {
      return failureResult('flybest', startedAt, `通过 MyTour 解析酒店代码失败：${identity.message || '未知错误'}`);
    }
    const match = identity.offers.find(item => Boolean(item.chainCode && item.hotelCode));
    if (!match || !match.chainCode || !match.hotelCode) {
      return notFoundResult('flybest', startedAt, '未通过 MyTour 解析到目标酒店的 Sabre 连锁/酒店代码，无法查询 FlyBest 权益价', {
        identity_status: identity.status,
        candidates: identity.offers.map(item => ({ name: item.name, city: item.city, sabre: item.sabreCode })),
      });
    }
    const client = compactMcp(FLYBEST_URL, { Authorization: `Bearer ${options.accessToken}` }, options.fetchImpl, options.timeoutMs ?? 40000);
    const toolResult = await client.callTool('sabre_hotel_rates_coded', {
      hotel_code: match.hotelCode,
      chain_code: match.chainCode,
      hotel_name: match.name || input.hotelName,
      check_in: input.checkIn,
      check_out: input.checkOut,
      adults: Math.min(8, Math.max(1, Math.trunc(Number(input.adults) || 2))),
      with_perks: true,
      cheapest_first: true,
      max_rows: 6,
      currency: String(input.currency || 'CNY').toUpperCase(),
    });
    const textContent = (toolResult.content || [])
      .filter(item => item && item.type === 'text' && typeof item.text === 'string')
      .map(item => String(item.text))
      .filter(Boolean);
    if (toolResult.isError) {
      throw new Error(`FlyBest 工具返回错误：${cleanSupplierText(textContent.join(' '), 300) || '未知错误'}`);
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
        note: 'FlyBest 需 OAuth 授权；当前使用只读工具，不在该渠道下单。',
      });
    }
    const records = findFlyBestRateRecords(payload);
    const offers = records
      .map(record => flyBestOfferFromRecord(record, nights, String(input.currency || 'CNY').toUpperCase(), match.name || input.hotelName))
      .filter((offer): offer is TravelOffer => offer !== null)
      .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity))
      .slice(0, 6);
    return okResult('flybest', startedAt, offers, {
      resolved_hotel: { name: match.name, chain_code: match.chainCode, hotel_code: match.hotelCode, sabre: match.sabreCode },
      parse_mode: 'structured',
      parser_unverified: true,
      note: 'FlyBest 权益价，只查价不在该渠道下单；价格结构在首次真实授权查询后仍需核对。',
    });
  } catch (error) {
    return failureResult('flybest', startedAt, `FlyBest 权益价查询失败：${cleanSupplierText(error instanceof Error ? error.message : error, 300)}`);
  }
}
