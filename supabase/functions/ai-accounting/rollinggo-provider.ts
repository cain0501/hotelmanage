/**
 * RollingGo (道旅) hotel MCP adapter.
 *
 * The current API Key / redirect mode is read-only and exposes:
 *   searchHotels, getHotelDetail, getHotelStaticInfo, getHotelSearchTags.
 *
 * The neutral TravelProvider interface maps them as follows:
 *   searchHotels        -> RollingGo searchHotels
 *   getHotelSearchTags  -> RollingGo getHotelSearchTags
 *   getHotelStaticInfo  -> RollingGo getHotelStaticInfo (hotel profile, no dates required)
 *   checkAvailability   -> RollingGo getHotelDetail (room plans and reference rates)
 *
 * Price lock, booking, order lookup and cancellation require the OAuth
 * closed-loop agreement. They intentionally return a clear disabled result so
 * that an accidental tool call can never create or modify a real booking.
 */

import type {
  TravelBooking,
  TravelHotel,
  TravelMiniProgramInfo,
  TravelProvider,
  TravelProviderResult,
  TravelRate,
  TravelReferencePrice,
  TravelRoomInfo,
  TravelSearchRequest,
  TravelSearchTag,
} from './travel-provider.ts';
import { McpHttpClient } from './mcp-http-client.ts';
import type { McpToolCallResult } from './mcp-http-client.ts';
import { safeTravelHint, TravelProviderError } from './travel-errors.ts';

export type RollingGoTravelProviderOptions = {
  apiKey: string;
  mcpUrl?: string;
  timeoutMs?: number;
  protocolVersion?: string;
  rateLimitQps?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

const PROVIDER = 'rollinggo';
const DEFAULT_MCP_URL = 'https://mcp.rollinggo.cn/mcp';
const READ_ONLY_WARNING = '当前只开放 H5 跳转模式的只读查询；锁价、预订、订单和取消需要闭环授权，尚未启用。';
const MAX_SEARCH_NIGHTS = 28;
const MAX_SEARCH_SIZE = 10;
const STATIC_CATEGORIES = ['basic', 'location', 'policy', 'facilities', 'images', 'tags'] as const;

type Rec = Record<string, unknown>;

const isRecord = (value: unknown): value is Rec => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};
const asNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};
const asBoolean = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);
const asStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean);
  return list.length ? list : undefined;
};

const parseMaybeJson = (text: string): unknown => {
  const trimmed = text.trim();
  if (!trimmed) throw new TravelProviderError('INVALID_RESPONSE', '奢隐返回内容为空');
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  for (const candidate of [trimmed, fenced]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next shape.
    }
  }
  const start = trimmed.search(/[{[]/);
  const last = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
  if (start >= 0 && last > start) {
    try {
      return JSON.parse(trimmed.slice(start, last + 1));
    } catch {
      // Fall through to the explicit error below.
    }
  }
  throw new TravelProviderError('INVALID_RESPONSE', '奢隐返回内容无法解析');
};

const extractToolPayload = (result: McpToolCallResult): unknown => {
  if (result.isError) {
    throw new TravelProviderError('TOOL_ERROR', '奢隐工具返回错误');
  }
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    return result.structuredContent;
  }
  const text = (result.content || [])
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => String(item.text))
    .join('\n');
  if (!text.trim()) throw new TravelProviderError('INVALID_RESPONSE', '奢隐工具返回内容为空');
  return parseMaybeJson(text);
};

const assertBusinessSuccess = (payload: unknown): unknown => {
  if (isRecord(payload) && payload.success === false) {
    throw new TravelProviderError('BUSINESS_ERROR', '奢隐返回业务失败');
  }
  return payload;
};

const utcDay = (date: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [year, month, day] = date.split('-').map(Number);
  const value = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(value)) return null;
  const check = new Date(value);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return Math.round(value / 86400000);
};

const stayNights = (checkIn: string, checkOut: string): number | null => {
  const start = utcDay(checkIn);
  const end = utcDay(checkOut);
  if (start === null || end === null) return null;
  return end - start;
};

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = asNumber(value);
  if (parsed === undefined) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
};

const mapMiniProgramInfo = (value: unknown): TravelMiniProgramInfo | undefined => {
  if (!isRecord(value)) return undefined;
  const result: TravelMiniProgramInfo = {
    type: asString(value.type),
    url: asString(value.url),
    appId: asString(value.appId),
    path: asString(value.path),
    query: asString(value.query),
  };
  return Object.values(result).some(Boolean) ? result : undefined;
};

const mapRoomInfo = (value: unknown): TravelRoomInfo | undefined => {
  if (!isRecord(value)) return undefined;
  const result: TravelRoomInfo = {
    hasWifi: asBoolean(value.hasWifi),
    hasWindow: asBoolean(value.hasWindow),
    maxOccupancy: asNumber(value.maxOccupancy),
    size: asString(value.size),
    smoking: asString(value.smoking),
    imageUrl: asString(value.images) || asString(value.imageUrl),
  };
  return Object.values(result).some((item) => item !== undefined) ? result : undefined;
};

const mapSearchHotel = (item: Rec, capturedAt: string): TravelHotel | null => {
  const id = item.hotelId ?? item.id ?? item.hotelID;
  const name = asString(item.name) ?? asString(item.hotelName) ?? asString(item.nameEn);
  if (id === undefined && !name) return null;

  const priceRaw = isRecord(item.price) ? item.price : isRecord(item.priceInfo) ? item.priceInfo : undefined;
  const amount = asNumber(priceRaw?.lowestPrice ?? priceRaw?.minPrice);
  const currency = asString(priceRaw?.currency);
  const referencePrice: TravelReferencePrice | undefined = priceRaw
    ? {
        hasPrice: asBoolean(priceRaw.hasPrice) ?? amount !== undefined,
        amount,
        currency,
        isFinalPrice: false,
        priceType: 'nightly_reference',
        capturedAt,
      }
    : undefined;

  return {
    provider: PROVIDER,
    providerHotelId: String(id ?? ''),
    name: name || '未命名酒店',
    nameEn: asString(item.nameEn),
    brand: asString(item.brand),
    city: asString(item.city) ?? asString(item.cityName),
    country: asString(item.country),
    countryCode: asString(item.areaCode),
    address: asString(item.address),
    starRating: asNumber(item.starRating),
    latitude: asNumber(item.latitude),
    longitude: asNumber(item.longitude),
    distanceInMeters: asNumber(item.distanceInMeters),
    facilities: asStringArray(item.hotelAmenities) ?? asStringArray(item.facilities),
    tags: asStringArray(item.tags),
    bookingUrl: asString(item.bookingUrl),
    miniProgramInfo: mapMiniProgramInfo(item.miniProgramInfo),
    imageUrl: asString(item.imageUrl),
    description: asString(item.description),
    referencePrice,
  };
};

const mapStaticHotel = (payload: unknown, fallbackHotelId: string): TravelHotel => {
  if (!isRecord(payload)) throw new Error('奢隐返回缺少酒店静态信息');
  const info = isRecord(payload.hotelStaticInfo) ? payload.hotelStaticInfo : payload;
  const basic = isRecord(info.basic) ? info.basic : {};
  const location = isRecord(info.location) ? info.location : {};
  const policyRaw = isRecord(info.policy) ? info.policy : {};
  const images = Array.isArray(info.images) ? info.images.filter(isRecord) : [];
  const image = images.find((item) => item.isDefault === true) || images[0];
  const extraInfoList = Array.isArray(policyRaw.extraInfoList)
    ? policyRaw.extraInfoList.filter(isRecord).map((item) => ({
        type: asString(item.type),
        description: asString(item.description),
        value: asString(item.value),
      })).filter((item) => item.type || item.description || item.value)
    : undefined;
  const policy = {
    description: asString(policyRaw.description),
    checkinFrom: asString(policyRaw.checkinFrom),
    checkoutTo: asString(policyRaw.checkoutTo),
    extraInfoList,
  };
  const imageUrls = images.map((item) => asString(item.url)).filter((item): item is string => Boolean(item));

  return {
    provider: PROVIDER,
    providerHotelId: String(payload.hotelId ?? fallbackHotelId),
    name: asString(basic.name) ?? asString(payload.name) ?? '未命名酒店',
    nameEn: asString(basic.nameEn) ?? asString(payload.nameEn),
    brand: asString(basic.brand),
    city: asString(basic.city),
    country: asString(basic.country),
    address: asString(location.address) ?? asString(basic.address),
    starRating: asNumber(basic.starRating),
    facilities: asStringArray(info.facilities),
    tags: asStringArray(info.tags),
    latitude: asNumber(location.latitude),
    longitude: asNumber(location.longitude),
    businessDistrict: asString(location.businessDistrict),
    phone: asString(basic.phone),
    description: asString(basic.description),
    policy: Object.values(policy).some((item) => item !== undefined) ? policy : undefined,
    images: imageUrls.length ? imageUrls : undefined,
    imageUrl: image ? asString(image.url) : undefined,
    bookingUrl: asString(payload.bookingUrl),
  };
};

const mapRates = (payload: unknown, fallbackHotelId: string): TravelRate[] => {
  if (!isRecord(payload)) throw new Error('奢隐返回缺少房型信息');
  const plans = Array.isArray(payload.roomRatePlans) ? payload.roomRatePlans.filter(isRecord) : [];
  const hotel: TravelHotel = {
    provider: PROVIDER,
    providerHotelId: String(payload.hotelId ?? fallbackHotelId),
    name: asString(payload.name) ?? '未命名酒店',
    nameEn: asString(payload.nameEn),
    bookingUrl: asString(payload.bookingUrl),
  };

  return plans.flatMap((plan) => {
    const ratePlanId = asString(plan.ratePlanId) ?? (plan.ratePlanId !== undefined && plan.ratePlanId !== null ? String(plan.ratePlanId) : undefined);
    const amount = asNumber(plan.averagePrice);
    if (!ratePlanId || amount === undefined) return [];
    return [{
      providerRateId: ratePlanId,
      hotel,
      roomName: asString(plan.roomNameCn) ?? asString(plan.roomName) ?? '未知房型',
      roomNameCn: asString(plan.roomNameCn),
      ratePlanName: asString(plan.ratePlanName),
      bedTypeDescription: asString(plan.bedTypeDescription),
      mealPlan: asString(plan.mealTypeStr),
      mealAmount: asNumber(plan.mealAmount),
      cancellationPolicy: asString(plan.cancelPolicy),
      currency: asString(plan.currency) ?? '',
      amount,
      isFinalPrice: false,
      isOnRequest: asBoolean(plan.isOnRequest),
      roomInfo: mapRoomInfo(plan.roomInfo),
    }];
  });
};

const hotelListFrom = (payload: unknown): Rec[] => {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) throw new Error('奢隐返回格式无效');
  for (const key of ['hotelInformationList', 'hotelList', 'hotels', 'list', 'items']) {
    if (Array.isArray(payload[key])) return (payload[key] as unknown[]).filter(isRecord);
  }
  return [];
};

export class RollingGoTravelProvider implements TravelProvider {
  readonly provider = PROVIDER;
  private readonly client: McpHttpClient;
  private readonly international: boolean;
  private readonly now: () => Date;
  private readonly rateLimitQps: number;
  private nextCallAt = 0;

  constructor(options: RollingGoTravelProviderOptions) {
    const apiKey = String(options.apiKey || '').trim().replace(/^Bearer\s+/i, '');
    if (!apiKey) throw new Error('奢隐查询配置不完整');
    const mcpUrl = options.mcpUrl || DEFAULT_MCP_URL;
    let host = '';
    try {
      host = new URL(mcpUrl).hostname;
    } catch {
      host = '';
    }
    this.international = /(^|\.)rollinggo\.ai$/i.test(host);
    this.now = options.now || (() => new Date());
    const declaredQps = Number(options.rateLimitQps);
    this.rateLimitQps = Number.isFinite(declaredQps) && declaredQps > 0 ? Math.min(5, declaredQps) : 0;
    this.client = new McpHttpClient({
      url: mcpUrl,
      headers: { Authorization: `Bearer ${apiKey}` },
      timeoutMs: options.timeoutMs,
      protocolVersion: options.protocolVersion,
      fetchImpl: options.fetchImpl,
    });
  }

  private failure<T>(error: unknown, retrievedAt: string): TravelProviderResult<T> {
    return {
      ok: false,
      provider: PROVIDER,
      live: false,
      warning: safeTravelHint('奢隐', error),
      retrievedAt,
    };
  }

  /** Space supplier tool calls below the documented 5 QPS quota. */
  private async throttle(): Promise<void> {
    if (!this.rateLimitQps) return;
    const interval = 1000 / this.rateLimitQps;
    const now = Date.now();
    const wait = Math.max(0, this.nextCallAt - now);
    this.nextCallAt = Math.max(now, this.nextCallAt) + interval;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    await this.throttle();
    return this.client.callTool(name, args);
  }

  private readOnly<T>(): TravelProviderResult<T> {
    return {
      ok: false,
      provider: PROVIDER,
      live: false,
      warning: READ_ONLY_WARNING,
      retrievedAt: this.now().toISOString(),
    };
  }

  /** Occupancy is never reduced to make an unsupported request fit. */
  private assertOccupancySupported(request: TravelSearchRequest): void {
    const rooms = Number(request.rooms ?? 1);
    if (!Number.isInteger(rooms) || rooms < 1 || rooms > 10) {
      throw new Error('主渠道仅支持 1-10 间房，未减少间数或继续查询');
    }
    const adults = Number(request.guests ?? 2);
    if (!Number.isInteger(adults) || adults < 1 || adults > 10) {
      throw new Error('主渠道每间房仅支持 1-10 位成人，未减少人数或继续查询');
    }
    const children = Number(request.children ?? 0);
    if (!Number.isInteger(children) || children < 0 || children > 8) {
      throw new Error('主渠道仅支持 0-8 位儿童，未减少人数或继续查询');
    }
    if (Array.isArray(request.childAges)
        && (request.childAges.length > 8
          || request.childAges.some(age => !Number.isInteger(age) || age < 0 || age > 17))) {
      throw new Error('主渠道儿童年龄需为 0-17 岁的整数，未减少人数或继续查询');
    }
  }

  private buildSearchArguments(request: TravelSearchRequest): Rec {
    this.assertOccupancySupported(request);
    const destination = String(request.destination || '').trim();
    if (!destination) throw new Error('缺少酒店搜索目的地');
    const checkIn = request.checkIn ? String(request.checkIn) : undefined;
    const checkOut = request.checkOut ? String(request.checkOut) : undefined;
    if ((checkIn && !checkOut) || (!checkIn && checkOut)) throw new Error('入住和退房日期需要同时提供');
    let nights: number | undefined;
    if (checkIn && checkOut) {
      const value = stayNights(checkIn, checkOut);
      if (value === null) throw new Error('入住或退房日期格式无效，应为 YYYY-MM-DD');
      if (value < 1 || value > MAX_SEARCH_NIGHTS) throw new Error(`入住晚数需在 1-${MAX_SEARCH_NIGHTS} 之间`);
      nights = value;
    }

    const adultCount = clampInt(request.guests, 2, 1, 10);
    const childCount = clampInt(request.children, 0, 0, 8);
    const argumentsObject: Rec = {
      originQuery: `${destination}，${checkIn || '近期'}${nights ? ` 入住 ${nights} 晚` : ''}，${adultCount} 位成人${request.rooms && request.rooms > 1 ? `，${request.rooms} 间房` : ''}`,
      place: destination,
      placeType: request.placeType || (this.international ? 'city' : '城市'),
    };
    if (checkIn && checkOut) {
      argumentsObject.checkInParam = {
        checkInDate: checkIn,
        stayNights: nights,
        adultCount,
        childCount,
      };
    }
    if (this.international && request.currency) {
      argumentsObject.localeParam = { language: 'zh', currency: request.currency };
    }

    const filterOptions: Rec = {};
    if (Array.isArray(request.starRatings) && request.starRatings.length) {
      const values = request.starRatings.map(asNumber).filter((item): item is number => item !== undefined && item >= 0 && item <= 5);
      if (values.length) filterOptions.starRatings = values;
    }
    if (request.distanceInMeters !== undefined) {
      const distance = asNumber(request.distanceInMeters);
      if (distance !== undefined && distance > 0) filterOptions.distanceInMeter = Math.min(50000, Math.max(1, Math.trunc(distance)));
    }
    if (Object.keys(filterOptions).length) argumentsObject.filterOptions = filterOptions;

    const hotelTags: Rec = {};
    if (request.maxPricePerNight !== undefined) {
      const maxPrice = asNumber(request.maxPricePerNight);
      if (maxPrice !== undefined && maxPrice > 0) hotelTags.maxPricePerNight = maxPrice;
    }
    const requiredTags = asStringArray(request.requiredTags);
    if (requiredTags?.length) hotelTags.requiredTags = requiredTags.slice(0, 10);
    const preferredBrands = asStringArray(request.preferredBrands);
    if (preferredBrands?.length) hotelTags.preferredBrands = preferredBrands.slice(0, 10);
    if (Object.keys(hotelTags).length) argumentsObject.hotelTags = hotelTags;

    argumentsObject.size = clampInt(request.limit, 5, 1, MAX_SEARCH_SIZE);
    if (request.nextPageToken) argumentsObject.nextPageToken = String(request.nextPageToken);
    return argumentsObject;
  }

  private buildDetailArguments(request: TravelSearchRequest): Rec {
    this.assertOccupancySupported(request);
    const checkIn = request.checkIn ? String(request.checkIn) : undefined;
    const checkOut = request.checkOut ? String(request.checkOut) : undefined;
    if (!checkIn || !checkOut) throw new Error('查询房型需要提供入住和退房日期');
    const nights = stayNights(checkIn, checkOut);
    if (nights === null) throw new Error('入住或退房日期格式无效，应为 YYYY-MM-DD');
    if (nights < 1 || nights > 30) throw new Error('入住晚数需在 1-30 之间');

    const occupancyParam: Rec = {
      roomCount: clampInt(request.rooms, 1, 1, 10),
      adultCount: clampInt(request.guests, 2, 1, 10),
      childCount: clampInt(request.children, 0, 0, 8),
    };
    if (Array.isArray(request.childAges) && request.childAges.length) {
      occupancyParam.childAges = request.childAges
        .map(value => clampInt(value, -1, 0, 17))
        .filter(value => value >= 0)
        .slice(0, 8);
    }
    const args: Rec = {
      dateParam: { checkInDate: checkIn, checkOutDate: checkOut },
      occupancyParam,
    };
    if (this.international && request.currency) {
      args.localeParam = { language: 'zh', currency: request.currency };
    }
    const filter: Rec = {};
    const mealType = request.mealType ? String(request.mealType).trim() : '';
    const cancelPolicy = request.cancelable ? String(request.cancelable).trim() : '';
    // RollingGo getHotelDetail accepts WITH_BREAKFAST / SINGLE_BREAKFAST /
    // DOUBLE_BREAKFAST / NO_MEAL and a `cancelPolicy` filter. Keep accepting
    // the earlier local aliases, but send the live supplier field names.
    const liveMealType = mealType === 'BREAKFAST_INCLUDED' ? 'WITH_BREAKFAST' : mealType === 'ROOM_ONLY' ? 'NO_MEAL' : mealType;
    if (liveMealType) filter.mealType = liveMealType;
    if (cancelPolicy) filter.cancelPolicy = cancelPolicy;
    if (Object.keys(filter).length) args.filter = filter;
    return args;
  }

  private hotelIdentifier(providerHotelId: string): Rec {
    const id = String(providerHotelId || '').trim();
    if (!id) throw new Error('缺少酒店 ID');
    const numeric = Number(id);
    if (Number.isInteger(numeric) && numeric > 0) return { hotelId: numeric };
    return { name: id };
  }

  async searchHotels(request: TravelSearchRequest): Promise<TravelProviderResult<TravelHotel[]>> {
    const retrievedAt = this.now().toISOString();
    try {
      const toolResult = await this.callTool('searchHotels', this.buildSearchArguments(request));
      const payload = assertBusinessSuccess(extractToolPayload(toolResult));
      const hotels = hotelListFrom(payload).map((item) => mapSearchHotel(item, retrievedAt)).filter((item): item is TravelHotel => item !== null);
      const warnings: string[] = [];
      if (!this.international && request.currency && request.currency.toUpperCase() !== 'CNY') {
        warnings.push('国内节点固定使用人民币（CNY），已忽略传入币种。');
      }
      if (!hotels.length && isRecord(payload)) warnings.push('奢隐未返回符合条件的酒店。');
      const nextPageToken = isRecord(payload) && (typeof payload.nextPageToken === 'string' || payload.nextPageToken === null)
        ? payload.nextPageToken as string | null
        : undefined;
      return {
        ok: true,
        provider: PROVIDER,
        live: true,
        data: hotels,
        warning: warnings.length ? warnings.join(' ') : undefined,
        retrievedAt,
        page: nextPageToken !== undefined ? { nextPageToken, size: hotels.length } : undefined,
      };
    } catch (error) {
      return this.failure<TravelHotel[]>(error, retrievedAt);
    }
  }

  async getHotelSearchTags(): Promise<TravelProviderResult<TravelSearchTag[]>> {
    const retrievedAt = this.now().toISOString();
    try {
      const toolResult = await this.callTool('getHotelSearchTags', {});
      const payload = assertBusinessSuccess(extractToolPayload(toolResult));
      const payloadRecord = isRecord(payload) ? payload : {};
      const tags = Array.isArray(payloadRecord.tags)
        ? payloadRecord.tags.filter(isRecord).map((item) => ({
            name: asString(item.name) || '',
            category: asString(item.category),
          })).filter((item) => item.name)
        : [];
      const usage = isRecord(payloadRecord.usageGuide) ? {
        tagUsage: asString(payloadRecord.usageGuide.tagUsage),
        exampleRequest: asString(payloadRecord.usageGuide.exampleRequest),
      } : undefined;
      return {
        ok: true,
        provider: PROVIDER,
        live: true,
        data: tags,
        usageGuide: usage,
        retrievedAt,
      };
    } catch (error) {
      return this.failure<TravelSearchTag[]>(error, retrievedAt);
    }
  }

  async getHotelStaticInfo(providerHotelId: string, categories?: string[]): Promise<TravelProviderResult<TravelHotel>> {
    const retrievedAt = this.now().toISOString();
    try {
      const args = this.hotelIdentifier(providerHotelId);
      const allowed = new Set<string>(STATIC_CATEGORIES);
      const requested = Array.isArray(categories)
        ? categories.map((item) => String(item || '').trim()).filter((item) => allowed.has(item) || item === 'all')
        : [];
      args.categories = !requested.length || requested.includes('all')
        ? [...STATIC_CATEGORIES]
        : Array.from(new Set(requested));
      if (this.international) args.localeParam = { language: 'zh' };
      const toolResult = await this.callTool('getHotelStaticInfo', args);
      const payload = assertBusinessSuccess(extractToolPayload(toolResult));
      if (isRecord(payload) && payload.hotelStaticInfo === null) {
        throw new TravelProviderError('BUSINESS_ERROR', '未找到该酒店');
      }
      return {
        ok: true,
        provider: PROVIDER,
        live: true,
        data: mapStaticHotel(payload, String(providerHotelId)),
        retrievedAt,
      };
    } catch (error) {
      return this.failure<TravelHotel>(error, retrievedAt);
    }
  }

  async checkAvailability(providerHotelId: string, request: TravelSearchRequest): Promise<TravelProviderResult<TravelRate[]>> {
    const retrievedAt = this.now().toISOString();
    try {
      const args = { ...this.hotelIdentifier(providerHotelId), ...this.buildDetailArguments(request) };
      const toolResult = await this.callTool('getHotelDetail', args);
      const payload = assertBusinessSuccess(extractToolPayload(toolResult));
      const rates = mapRates(payload, String(providerHotelId));
      const warnings: string[] = [];
      if (!rates.length && isRecord(payload)) {
        warnings.push('奢隐未返回符合条件的房型。');
      }
      return {
        ok: true,
        provider: PROVIDER,
        live: true,
        data: rates,
        warning: warnings.length ? warnings.join(' ') : undefined,
        retrievedAt,
      };
    } catch (error) {
      return this.failure<TravelRate[]>(error, retrievedAt);
    }
  }

  confirmPrice(_providerRateId: string): Promise<TravelProviderResult<TravelRate>> {
    return Promise.resolve(this.readOnly<TravelRate>());
  }

  createBooking(_providerRateId: string, _guest: Record<string, unknown>): Promise<TravelProviderResult<TravelBooking>> {
    return Promise.resolve(this.readOnly<TravelBooking>());
  }

  listOrders(): Promise<TravelProviderResult<TravelBooking[]>> {
    return Promise.resolve(this.readOnly<TravelBooking[]>());
  }

  getOrderDetail(_providerBookingId: string): Promise<TravelProviderResult<TravelBooking>> {
    return Promise.resolve(this.readOnly<TravelBooking>());
  }
}
