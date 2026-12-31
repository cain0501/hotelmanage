/**
 * Read-only adapters for the five keyless MCP travel sources (plus MYTOUR as
 * an identity helper). Only allowlisted read-only tools are called.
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
  bestHotelNameMatchScore,
  hotelNameMatchScore,
  isRecord,
  needsInputResult,
  normalizeBedLabel,
  normalizeMealLabel,
  notFoundResult,
  nowMs,
  okResult,
  parseLocalizedAmount,
  safeHttpUrl,
  toDdMmYyyy,
  clampInt,
  nightsBetween,
  pickSupplierHotelName,
} from './travel-adapter-common.ts';
import type {
  ActivityOffer,
  AdapterResult,
  FlightItinerary,
  HotelIdentityMatch,
  TravelOffer,
} from './travel-adapter-common.ts';
import { safeTravelDiagnostic, safeTravelHint, TravelProviderError } from './travel-errors.ts';

const TRIVAGO_URL = 'https://mcp.trivago.com/mcp';
const SKIPLAGGED_URL = 'https://mcp.skiplagged.com/mcp';
const KIWI_URL = 'https://mcp.kiwi.com';
const VIATOR_URL = 'https://exp-app-mcp.prod.ep.viator.com/mcp';
const MYTOUR_URL = 'https://mytour.travel/mcp';

function clientFor(url: string, fetchImpl?: typeof fetch, timeoutMs = 25000): McpHttpClient {
  return new McpHttpClient({
    url,
    timeoutMs,
    clientName: 'shayin-travel-readonly',
    clientVersion: '1.0.0',
    fetchImpl,
  });
}

export type HotelSearchInput = {
  hotelName: string;
  /** Verified English/alias names from the user's hotel profile, used for matching. */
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
};

export type FlightSearchInput = {
  origin: string;
  destination: string;
  departureDate: string;
  returnDate?: string;
  adults: number;
  children?: number;
  infants?: number;
  cabinClass?: string;
  currency?: string;
  limit?: number;
};

export type ActivitySearchInput = {
  searchTerm: string;
  startDate: string;
  endDate?: string;
  currency?: string;
  locale?: string;
  limit?: number;
};

function validHotelSearch(input: HotelSearchInput): string | null {
  if (!asString(input.hotelName)) return '缺少酒店名称';
  if (!asString(input.checkIn) || !asString(input.checkOut)) return '需要入住和退房日期';
  const nights = nightsBetween(input.checkIn, input.checkOut);
  if (!nights) return '入住/退房日期无效，退房必须晚于入住';
  if (nights > 30) return '入住晚数不能超过 30 晚';
  return null;
}

function offerFromTrivagoDeal(deal: Record<string, unknown>, accommodation: Record<string, unknown>, nights: number, requestedCurrency: string): TravelOffer | null {
  const nightly = parseLocalizedAmount(deal.price_per_night);
  const stay = parseLocalizedAmount(deal.price_per_stay);
  const pricePerNight = nightly.amount;
  if (pricePerNight === undefined || !(pricePerNight > 0)) return null;
  const currency = asString(deal.currency) || nightly.currency || requestedCurrency;
  const attributes = Array.isArray(deal.price_attributes)
    ? deal.price_attributes.filter(isRecord).map(item => String(item.id || item.name || '').toLowerCase()).filter(Boolean)
    : [];
  const breakfast = attributes.some(item => /breakfast/.test(item));
  const nonRefundable = attributes.some(item => /non.?refund|nonrefund/.test(item));
  const freeCancel = attributes.some(item => /free.?cancel|refundable/.test(item));
  const payAtProperty = attributes.some(item => /pay.?at.?property/.test(item));
  const refundable = nonRefundable ? false : freeCancel ? true : null;
  const mealPlan = breakfast ? '含早餐（广告商标注）' : undefined;
  return {
    priceKind: 'cash',
    currency,
    pricePerNight,
    totalPrice: stay.amount ?? Math.round(pricePerNight * nights * 100) / 100,
    totalIsEstimate: stay.amount === undefined,
    priceBasis: 'public_price',
    taxIncluded: null,
    roomName: undefined,
    mealPlan,
    cancellationPolicy: nonRefundable ? '不可取消（广告商标注）' : freeCancel ? '可免费取消（广告商标注，截止时间未返回）' : undefined,
    refundable,
    inventoryStatus: 'unknown',
    isOnRequest: null,
    hotelName: asString(accommodation.accommodation_name),
    providerHotelId: asString(accommodation.accommodation_id),
    bookingUrl: safeHttpUrl(deal.deal_url),
    priceNote: [
      '公开住宿价，房型细节未返回，税费口径需到广告商页面核对',
      payAtProperty ? '可能需到店付款' : '',
    ].filter(Boolean).join('；'),
    rawDetails: {
      advertiser: asString(deal.advertiser),
      priceAttributes: attributes,
    },
  };
}

export async function queryTrivagoHotel(
  input: HotelSearchInput,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AdapterResult<TravelOffer>> {
  const startedAt = nowMs();
  const invalid = validHotelSearch(input);
  if (invalid) return needsInputResult('trivago', startedAt, invalid);
  const nights = nightsBetween(input.checkIn, input.checkOut)!;
  try {
    const client = clientFor(TRIVAGO_URL, options.fetchImpl, options.timeoutMs ?? 25000);
    const supplierHotelName = pickSupplierHotelName(input.hotelName, input.hotelNameAliases);
    const rooms = Math.trunc(Number(input.rooms) || 1);
    const adultsPerRoom = Math.trunc(Number(input.adults) || 2);
    if (rooms < 1 || rooms > 6) return needsInputResult('trivago', startedAt, 'Trivago 仅支持 1-6 间房，请调整间数后重试。');
    if (adultsPerRoom < 1 || adultsPerRoom > 16) return needsInputResult('trivago', startedAt, 'Trivago 每间房仅支持 1-16 位成人，请调整人数后重试。');
    const totalAdults = adultsPerRoom * rooms;
    if (totalAdults > 16) return needsInputResult('trivago', startedAt, 'Trivago 一次查询最多支持 16 位成人（间数 × 每间成人），未减少人数或继续查询。');
    const args: Record<string, unknown> = {
      query: input.city && !supplierHotelName.toLowerCase().includes(input.city.toLowerCase())
        ? `${supplierHotelName}, ${input.city}`
        : supplierHotelName,
      arrival: input.checkIn,
      departure: input.checkOut,
      adults: totalAdults,
      rooms,
      country: String(input.country || 'CN').toUpperCase().slice(0, 2),
      currency: String(input.currency || 'CNY').toUpperCase(),
      language: 'ZH_HANS_CN',
    };
    const childCount = Math.trunc(Number(input.children) || 0);
    if (childCount < 0 || childCount > 8) return needsInputResult('trivago', startedAt, 'Trivago 仅支持 0-8 位儿童，请调整人数后重试。');
    if (childCount > 0) {
      if (!Array.isArray(input.childAges) || input.childAges.length !== childCount) {
        return needsInputResult('trivago', startedAt, '携带儿童时必须提供与儿童人数一致的年龄列表。');
      }
      args.children = childCount;
      args.children_ages = input.childAges.map(age => Math.trunc(Number(age))).join('-');
    }
    const payload = assertBusinessSuccess(extractMcpJson(
      await client.callTool('trivago-accommodation-search', args),
      'Trivago',
    ), 'Trivago');
    let data = payload;
    if (isRecord(data) && typeof data.output === 'string') {
      try {
        const parsedOutput = JSON.parse(data.output);
        if (parsedOutput && typeof parsedOutput === 'object') data = parsedOutput;
      } catch {
        // Keep the outer structured payload.
      }
    }
    if (!isRecord(data)) throw new Error('Trivago 返回格式无法识别');
    const accommodations = Array.isArray(data.accommodations)
      ? data.accommodations.filter(isRecord)
      : [];
    if (!accommodations.length) return notFoundResult('trivago', startedAt, 'Trivago 未返回住宿结果', { query: args.query });
    let selected: { item: Record<string, unknown>; score: number } | null = null;
    for (const accommodation of accommodations) {
      const name = asString(accommodation.accommodation_name) || '';
      const score = bestHotelNameMatchScore(input.hotelName, name, input.hotelNameAliases);
      if (score >= 0.9 && (!selected || score > selected.score)) selected = { item: accommodation, score };
    }
    // Do not accept an unrelated single result. A single hit from a typo or
    // broad-region query is not proof that it is the requested property.
    const matchMode = 'name';
    if (!selected) return notFoundResult('trivago', startedAt, `Trivago 返回 ${accommodations.length} 家住宿，但未匹配到目标酒店`, { query: args.query });
    const deals = Array.isArray(selected.item.deals) ? selected.item.deals.filter(isRecord) : [];
    const offers = deals
      .map(deal => offerFromTrivagoDeal(deal, selected!.item, nights, args.currency as string))
      .filter((offer): offer is TravelOffer => offer !== null)
      .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity));
    return okResult('trivago', startedAt, offers, {
      query: args.query,
      selected_hotel_name: asString(selected.item.accommodation_name),
      match_mode: matchMode,
      match_score: selected.score,
      result_count: accommodations.length,
      note: 'Trivago 返回广告商展示价；房型、税费与取消条款可能不完整。',
    });
  } catch (error) {
    return failureResult('trivago', startedAt, safeTravelHint('Trivago', error), undefined, safeTravelDiagnostic(error));
  }
}

function skipIdToInteger(id: unknown): number | null {
  const text = asString(id);
  if (!text) return null;
  const stripped = text.replace(/^hotel_/i, '');
  if (!/^\d{1,10}$/.test(stripped)) return null;
  const parsed = Number(stripped);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 1000000000 ? parsed : null;
}

function bedTypeFromSkip(value: unknown): string | undefined {
  if (!Array.isArray(value)) return asString(value);
  const labels = value.map(item => {
    if (typeof item === 'string') return item;
    if (isRecord(item)) return asString(item.name) || asString(item.type) || asString(item.title);
    return undefined;
  }).filter(Boolean);
  return labels.length ? labels.join(' / ') : undefined;
}

export async function querySkiplaggedHotel(
  input: HotelSearchInput,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AdapterResult<TravelOffer>> {
  const startedAt = nowMs();
  const invalid = validHotelSearch(input);
  if (invalid) return needsInputResult('skiplagged', startedAt, invalid);
  if (!asString(input.city)) {
    return needsInputResult('skiplagged', startedAt, 'Skiplagged 酒店查询需要英文城市名（city）；仅凭酒店名无法定位同条件房价');
  }
  try {
    const client = clientFor(SKIPLAGGED_URL, options.fetchImpl, options.timeoutMs ?? 45000);
    const currency = String(input.currency || 'CNY').toUpperCase();
    const rooms = Math.trunc(Number(input.rooms) || 1);
    const adultsPerRoom = Math.trunc(Number(input.adults) || 2);
    if (rooms < 1 || rooms > 9) return needsInputResult('skiplagged', startedAt, 'Skiplagged 仅支持 1-9 间房，请调整间数后重试。');
    if (adultsPerRoom < 1 || adultsPerRoom > 10) return needsInputResult('skiplagged', startedAt, 'Skiplagged 每间房仅支持 1-10 位成人，请调整人数后重试。');
    const totalAdults = adultsPerRoom * rooms;
    if (totalAdults > 10) return needsInputResult('skiplagged', startedAt, 'Skiplagged 一次查询最多支持 10 位成人（间数 × 每间成人），未减少人数或继续查询。');
    const totalChildren = Math.trunc(Number(input.children) || 0);
    if (totalChildren < 0 || totalChildren > 10) return needsInputResult('skiplagged', startedAt, 'Skiplagged 仅支持 0-10 位儿童，请调整人数后重试。');
    if (totalChildren > 0 && (!Array.isArray(input.childAges) || input.childAges.length !== totalChildren)) {
      return needsInputResult('skiplagged', startedAt, '携带儿童时必须提供与儿童人数一致的年龄列表。');
    }
    const searchPayload = assertBusinessSuccess(extractMcpJson(await client.callTool('sk_hotels_search', {
      city: input.city,
      checkin: input.checkIn,
      checkout: input.checkOut,
      limit: 100,
      offset: 0,
      sort: 'ranking',
      currency,
      numRooms: rooms,
      numAdults: totalAdults,
      numChildren: totalChildren,
    }), 'Skiplagged'), 'Skiplagged');
    if (!isRecord(searchPayload)) throw new Error('Skiplagged 返回格式无法识别');
    const results = Array.isArray(searchPayload.results) ? searchPayload.results.filter(isRecord) : [];
    if (!results.length) return notFoundResult('skiplagged', startedAt, 'Skiplagged 未返回该城市的酒店结果');
    let selected: { item: Record<string, unknown>; score: number } | null = null;
    for (const result of results) {
      const score = bestHotelNameMatchScore(input.hotelName, asString(result.name) || '', input.hotelNameAliases);
      if (score >= 0.9 && (!selected || score > selected.score)) selected = { item: result, score };
    }
    if (!selected) {
      return notFoundResult('skiplagged', startedAt, `Skiplagged 仅返回该城市前 100 家酒店，未匹配到目标酒店；不能据此认为该酒店没有报价`, {
        checked_city: input.city,
        result_count: results.length,
        note: 'Skiplagged 只支持按城市检索，不支持按酒店名直达。',
      });
    }
    const hotel = selected.item;
    const hotelId = asString(hotel.id);
    const hotelName = asString(hotel.name) || input.hotelName;
    const nights = nightsBetween(input.checkIn, input.checkOut)!;
    let details: Record<string, unknown> | null = null;
    let detailsSkippedReason = '';
    const numericId = skipIdToInteger(hotelId);
    if (numericId) {
      try {
        const detailPayload = assertBusinessSuccess(extractMcpJson(await client.callTool('sk_hotel_details', {
          hotelId: numericId,
          checkin: input.checkIn,
          checkout: input.checkOut,
          live: true,
          currency,
          numRooms: rooms,
          numAdults: totalAdults,
          numChildren: totalChildren,
        }), 'Skiplagged'), 'Skiplagged');
        if (isRecord(detailPayload)) details = detailPayload;
      } catch (error) {
        detailsSkippedReason = '详情查询失败，退回搜索页起价';
      }
    } else {
      detailsSkippedReason = '搜索结果 ID 无法安全转换为详情接口要求格式，退回搜索页起价';
    }
    if (details) {
      const rawRooms = Array.isArray(details.rooms) ? details.rooms.filter(isRecord) : [];
      const detailCurrency = asString(details.priceCurrency) || 'USD';
      const offers = rawRooms.map((room): TravelOffer | null => {
        const pricePerNight = asNumber(room.pricePerNightInDollars);
        if (pricePerNight === undefined || !(pricePerNight > 0)) return null;
        const currencyCode = asString(room.currency) || detailCurrency;
        const freeCancel = asBoolean(room.freeCancellation);
        const refundable = asBoolean(room.refundable);
        return {
          priceKind: 'cash',
          currency: currencyCode,
          pricePerNight,
          totalPrice: asNumber(room.totalPriceInDollars) ?? Math.round(pricePerNight * nights * 100) / 100,
          totalIsEstimate: asNumber(room.totalPriceInDollars) === undefined,
          priceBasis: 'public_price',
          taxIncluded: null,
          roomName: asString(room.title) || '房型名称未返回',
          bedType: bedTypeFromSkip(room.bedTypes),
          mealPlan: normalizeMealLabel(room.mealPlan) || undefined,
          cancellationPolicy: freeCancel === true
            ? '可免费取消（截止时间未返回）'
            : refundable === false ? '不可取消' : undefined,
          refundable: freeCancel === true ? true : refundable ?? null,
          inventoryStatus: 'unknown',
          isOnRequest: null,
          hotelName,
          providerHotelId: asString(details.hotelId) || hotelId,
          bookingUrl: safeHttpUrl(room.bookingLink) || safeHttpUrl(details.bookingLink),
          priceNote: `Skiplagged 近似换算价（${detailCurrency} 为详情主币种，房型币种以实际返回为准）；税费未明确`,
          rawDetails: { occupancyLimit: asNumber(room.occupancyLimit), taxesAndFees: asNumber(room.taxesAndFeesInDollars) },
        } satisfies TravelOffer;
      }).filter((offer): offer is TravelOffer => offer !== null)
        .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity));
      if (offers.length) {
        return okResult('skiplagged', startedAt, offers, {
          selected_hotel_name: hotelName,
          provider_hotel_id: hotelId,
          match_score: selected.score,
          details_used: true,
          note: 'Skiplagged 酒店价为近似换算公开价；税费、取消截止时间可能未返回。',
        });
      }
      detailsSkippedReason = '详情未返回可用房型价格，退回搜索页起价';
    }
    const price = isRecord(hotel.price) ? hotel.price : {};
    const pricePerNight = asNumber(price.amount);
    if (pricePerNight === undefined || !(pricePerNight > 0)) {
      return notFoundResult('skiplagged', startedAt, detailsSkippedReason || 'Skiplagged 匹配到酒店但未返回可用价格', {
        selected_hotel_name: hotelName,
        provider_hotel_id: hotelId,
      });
    }
    const currencyCode = asString(price.currency) || currency;
    const offer: TravelOffer = {
      priceKind: 'cash',
      currency: currencyCode,
      pricePerNight,
      totalPrice: undefined,
      priceBasis: 'public_price',
      taxIncluded: null,
      roomName: '城市搜索最低价（房型未返回）',
      refundable: null,
      mealPlan: undefined,
      inventoryStatus: 'unknown',
      isOnRequest: null,
      hotelName,
      providerHotelId: hotelId,
      bookingUrl: safeHttpUrl(hotel.deepLink),
      priceNote: [detailsSkippedReason, '仅搜索卡片每晚上起价，房型、餐食、税费和取消条件未核对'].filter(Boolean).join('；'),
      rawDetails: { priceText: asString(price.text), currency: currencyCode },
    };
    return okResult('skiplagged', startedAt, [offer], {
      selected_hotel_name: hotelName,
      provider_hotel_id: hotelId,
      match_score: selected.score,
      details_used: false,
      note: 'Skiplagged 价格来自近似换算，且本次仅有搜索页起价。',
    });
  } catch (error) {
    return failureResult('skiplagged', startedAt, safeTravelHint('Skiplagged', error), undefined, safeTravelDiagnostic(error));
  }
}

export async function querySkiplaggedFlights(
  input: FlightSearchInput,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AdapterResult<FlightItinerary>> {
  const startedAt = nowMs();
  if (!asString(input.origin) || !asString(input.destination) || !asString(input.departureDate)) {
    return needsInputResult('skiplagged', startedAt, '机票查询需要出发地、目的地和出发日期');
  }
  if (!Number.isInteger(input.adults) || input.adults < 1 || input.adults > 9) {
    return needsInputResult('skiplagged', startedAt, 'Skiplagged 机票仅支持 1-9 位成人，请调整人数后重试。');
  }
  if ((input.children || 0) < 0 || (input.children || 0) > 8) {
    return needsInputResult('skiplagged', startedAt, 'Skiplagged 机票仅支持 0-8 位儿童，请调整人数后重试。');
  }
  if ((input.infants || 0) < 0 || (input.infants || 0) > 4) {
    return needsInputResult('skiplagged', startedAt, 'Skiplagged 机票仅支持 0-4 位婴儿，请调整人数后重试。');
  }
  try {
    const client = clientFor(SKIPLAGGED_URL, options.fetchImpl, options.timeoutMs ?? 45000);
    const cabin = /business/i.test(String(input.cabinClass || '')) ? 'business'
      : /first/i.test(String(input.cabinClass || '')) ? 'first'
        : /premium/i.test(String(input.cabinClass || '')) ? 'premium' : 'economy';
    const args: Record<string, unknown> = {
      origin: input.origin,
      destination: input.destination,
      departureDate: input.departureDate,
      limit: clampInt(input.limit, 10, 1, 20),
      sort: 'price',
      currency: String(input.currency || 'CNY').toUpperCase(),
      adults: input.adults,
      children: input.children || 0,
      infantsLap: input.infants || 0,
      fareClass: cabin,
      includeHiddenCity: false,
      includeVirtualInterlining: false,
      includeStandard: true,
    };
    if (input.returnDate) args.returnDate = input.returnDate;
    const payload = assertBusinessSuccess(extractMcpJson(await client.callTool('sk_flights_search', args), 'Skiplagged'), 'Skiplagged');
    if (!isRecord(payload)) throw new Error('Skiplagged 机票返回格式无法识别');
    const flights = Array.isArray(payload.flights) ? payload.flights.filter(isRecord) : [];
    if (!flights.length) return notFoundResult('skiplagged', startedAt, 'Skiplagged 未返回符合条件的经济舱现金机票');
    const itineraries = flights.map((flight) => {
      const priceRecord = isRecord(flight.price) ? flight.price : {};
      const departure = isRecord(flight.departure) ? flight.departure : {};
      const arrival = isRecord(flight.arrival) ? flight.arrival : {};
      const ret = isRecord(flight.returnFlight) ? flight.returnFlight : null;
      const retDeparture = ret && isRecord(ret.departure) ? ret.departure : null;
      const retArrival = ret && isRecord(ret.arrival) ? ret.arrival : null;
      const priceAmount = asNumber(priceRecord.amount);
      return {
        title: `${asString(flight.airlines) || '未知航司'} ${asString(departure.airport) || input.origin} → ${asString(arrival.airport) || input.destination}`,
        airline: asString(flight.airlines),
        origin: asString(departure.airport) || input.origin,
        destination: asString(arrival.airport) || input.destination,
        departureTime: asString(departure.dateTime),
        arrivalTime: asString(arrival.dateTime),
        returnDepartureTime: retDeparture ? asString(retDeparture.dateTime) : undefined,
        returnArrivalTime: retArrival ? asString(retArrival.dateTime) : undefined,
        durationText: asString(flight.duration),
        stops: asNumber(flight.layovers),
        cabinClass: cabin,
        price: priceAmount,
        currency: asString(priceRecord.currency) || String(args.currency),
        tripType: asString(flight.priceBasis) || (input.returnDate ? 'return' : 'oneway'),
        bookingUrl: safeHttpUrl(flight.deepLink),
        priceNote: `公开机票现金价${asString(flight.priceBasis) ? `（${asString(flight.priceBasis)}）` : ''}；已关闭隐藏城市票和虚拟联程，价格与行李规则以出票页为准`,
        rawDetails: {
          id: asString(flight.id),
          attributes: Array.isArray(flight.attributes) ? flight.attributes.filter(item => typeof item === 'string') : [],
        },
      } satisfies FlightItinerary;
    }).filter(item => typeof item.price === 'number' && item.price > 0)
      .sort((a, b) => (a.price || Infinity) - (b.price || Infinity))
      .slice(0, clampInt(input.limit, 10, 1, 20));
    return okResult('skiplagged', startedAt, itineraries, {
      total_returned: flights.length,
      note: 'Skiplagged 现金机票；未包含隐藏城市票/虚拟联程，避免航司条款风险。',
    });
  } catch (error) {
    return failureResult('skiplagged', startedAt, safeTravelHint('Skiplagged', error), undefined, safeTravelDiagnostic(error));
  }
}

export async function queryKiwiFlights(
  input: FlightSearchInput,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AdapterResult<FlightItinerary>> {
  const startedAt = nowMs();
  if (!asString(input.origin) || !asString(input.destination) || !/^\d{4}-\d{2}-\d{2}$/.test(String(input.departureDate || ''))) {
    return needsInputResult('kiwi', startedAt, 'Kiwi 机票查询需要出发地、目的地和 YYYY-MM-DD 出发日期');
  }
  if (!Number.isInteger(input.adults) || input.adults < 1 || input.adults > 9) {
    return needsInputResult('kiwi', startedAt, 'Kiwi 机票仅支持 1-9 位成人，请调整人数后重试。');
  }
  if ((input.children || 0) < 0 || (input.children || 0) > 8) {
    return needsInputResult('kiwi', startedAt, 'Kiwi 机票仅支持 0-8 位儿童，请调整人数后重试。');
  }
  if ((input.infants || 0) < 0 || (input.infants || 0) > 4) {
    return needsInputResult('kiwi', startedAt, 'Kiwi 机票仅支持 0-4 位婴儿，请调整人数后重试。');
  }
  const cabinMap: Record<string, string> = { economy: 'M', premium: 'W', premium_economy: 'W', business: 'C', first: 'F' };
  const requestedCabin = String(input.cabinClass || 'economy').toLowerCase();
  try {
    const client = clientFor(KIWI_URL, options.fetchImpl, options.timeoutMs ?? 30000);
    const args: Record<string, unknown> = {
      flyFrom: input.origin,
      flyTo: input.destination,
      departureDate: toDdMmYyyy(input.departureDate),
      adults: input.adults,
      children: input.children || 0,
      infants: input.infants || 0,
      cabinClass: cabinMap[requestedCabin] || 'M',
      currency: String(input.currency || 'CNY').toUpperCase(),
      locale: 'en',
      sort: 'price',
    };
    if (input.returnDate) args.returnDate = toDdMmYyyy(input.returnDate);
    const raw = assertBusinessSuccess(extractMcpJson(await client.callTool('search-flight', args), 'Kiwi'), 'Kiwi');
    if (!isRecord(raw)) throw new Error('Kiwi 返回格式无法识别');
    const providerError = asString(raw.error);
    if (providerError) throw new TravelProviderError('BUSINESS_ERROR', 'Kiwi 返回业务错误');
    const itineraries = Array.isArray(raw.itineraries) ? raw.itineraries.filter(isRecord) : [];
    if (!itineraries.length) return notFoundResult('kiwi', startedAt, 'Kiwi 未返回符合条件的经济舱机票');
    const responseCurrency = asString(raw.currency) || String(args.currency);
    const mapped = itineraries.map((itinerary) => {
      const outbound = isRecord(itinerary.outbound) ? itinerary.outbound : {};
      const inbound = isRecord(itinerary.inbound) ? itinerary.inbound : null;
      const segments = Array.isArray(outbound.segments) ? outbound.segments.filter(isRecord) : [];
      const carriers = Array.from(new Set(segments.map(segment => asString(segment.carrierName) || asString(segment.carrier)).filter(Boolean)));
      const flightNumbers = segments
        .map(segment => asString(segment.flightNumber))
        .filter((value): value is string => Boolean(value));
      const baggageRecord = isRecord(itinerary.baggage) ? itinerary.baggage : {};
      const baggage = {
        personalItem: asNumber(baggageRecord.personalItem),
        cabinBag: asNumber(baggageRecord.cabinBag),
        checkedBag: asNumber(baggageRecord.checkedBag),
      };
      const price = asNumber(itinerary.price);
      return {
        title: `${carriers.join(' / ') || '未知航司'} ${asString(outbound.from) || input.origin} → ${asString(outbound.to) || input.destination}`,
        airline: carriers.join(' / ') || undefined,
        flightNumbers,
        origin: asString(outbound.from) || input.origin,
        destination: asString(outbound.to) || input.destination,
        departureTime: asString(outbound.departureTime),
        arrivalTime: asString(outbound.arrivalTime),
        returnDepartureTime: inbound ? asString(inbound.departureTime) : undefined,
        returnArrivalTime: inbound ? asString(inbound.arrivalTime) : undefined,
        durationSeconds: asNumber(itinerary.totalDurationSeconds),
        stops: asNumber(outbound.stops),
        cabinClass: asString(outbound.cabinClass) || asString(segments[0]?.cabinClass),
        baggage,
        price,
        currency: responseCurrency,
        priceFormatted: asString(itinerary.priceFormatted),
        tripType: asString(itinerary.tripType) || (input.returnDate ? 'return' : 'oneway'),
        bookingUrl: safeHttpUrl(itinerary.bookingUrl),
        priceNote: 'Kiwi 公开机票现金价；行李额以返回 baggage 字段为准，最终以航司/出票页为准',
        rawDetails: { id: asString(itinerary.id) },
      } satisfies FlightItinerary;
    }).filter(item => typeof item.price === 'number' && item.price > 0)
      .sort((a, b) => (a.price || Infinity) - (b.price || Infinity))
      .slice(0, clampInt(input.limit, 10, 1, 20));
    return okResult('kiwi', startedAt, mapped, {
      results_count: asNumber(raw.resultsCount),
      currency: responseCurrency,
      note: 'Kiwi 现金机票；仅使用 search-flight 只读工具，feedback-to-devs 未列入白名单。',
    });
  } catch (error) {
    return failureResult('kiwi', startedAt, safeTravelHint('Kiwi', error), undefined, safeTravelDiagnostic(error));
  }
}

export async function queryViatorActivities(
  input: ActivitySearchInput,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AdapterResult<ActivityOffer>> {
  const startedAt = nowMs();
  const term = asString(input.searchTerm);
  if (!term || !asString(input.startDate)) return needsInputResult('viator', startedAt, 'Viator 活动查询需要活动关键词和开始日期');
  const endDate = asString(input.endDate) || input.startDate;
  try {
    const client = clientFor(VIATOR_URL, options.fetchImpl, options.timeoutMs ?? 25000);
    const currency = String(input.currency || 'CNY').toUpperCase();
    const payload = assertBusinessSuccess(extractMcpJson(await client.callTool('search_experiences', {
      searchTerm: term.slice(0, 500),
      startDate: input.startDate,
      endDate,
      currency,
      locale: input.locale || 'en-US',
      limit: clampInt(input.limit, 5, 1, 10),
    }), 'Viator'), 'Viator');
    if (!isRecord(payload)) throw new Error('Viator 返回格式无法识别');
    const experiences = Array.isArray(payload.experiences) ? payload.experiences.filter(isRecord) : [];
    if (!experiences.length) return notFoundResult('viator', startedAt, 'Viator 未返回符合条件的活动');
    const mapped = experiences.map((item) => {
      const durationRecord = isRecord(item.duration) ? item.duration : {};
      const durationMinutes = asNumber(durationRecord.fixedDurationInMinutes)
        ?? asNumber(durationRecord.variableDurationFromMinutes)
        ?? undefined;
      const keyAttributes = isRecord(item.keyAttributes) ? item.keyAttributes : {};
      const rawThumbnail = asString(item.thumbnail);
      return {
        title: asString(item.title) || '未命名活动',
        code: asString(item.code),
        fromPrice: asNumber(item.fromPrice),
        currency,
        rating: asNumber(item.rating),
        reviewCount: asNumber(item.reviewCount),
        durationMinutes,
        freeCancellation: asBoolean(item.freeCancellation),
        category: asString(keyAttributes.mainCategory),
        productUrl: safeHttpUrl(item.clickOffToLander),
        thumbnail: rawThumbnail ? rawThumbnail.replace('{w}x{h}', '480x270') : undefined,
        priceNote: 'Viator 活动起价，通常为每人起价；具体场次、人数、税费与取消条款以活动页为准',
        rawDetails: {},
      } satisfies ActivityOffer;
    }).filter(item => typeof item.fromPrice === 'number' && item.fromPrice > 0)
      .sort((a, b) => (a.fromPrice || Infinity) - (b.fromPrice || Infinity));
    return okResult('viator', startedAt, mapped, {
      currency,
      note: 'Viator 只返回搜索起价，未调用任何预订/占位工具。',
    });
  } catch (error) {
    return failureResult('viator', startedAt, safeTravelHint('Viator', error), undefined, safeTravelDiagnostic(error));
  }
}

export async function findMyTourHotel(
  input: { hotelName: string; city?: string; limit?: number },
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; attempts?: number } = {},
): Promise<AdapterResult<HotelIdentityMatch>> {
  const startedAt = nowMs();
  const hotelName = asString(input.hotelName);
  if (!hotelName) return needsInputResult('mytour', startedAt, '需要酒店名称才能解析酒店身份');
  try {
    const client = clientFor(MYTOUR_URL, options.fetchImpl, options.timeoutMs ?? 20000);
    // SVAMI/MyTour frequently closes a connection mid-request. The MUSE flow
    // retries the identity lookup, so do not turn one dropped connection into
    // "hotel not found". The query parameter is the hotel name (q); the city is
    // supplied inside q when needed rather than as a separate filter.
    const args: Record<string, unknown> = {
      q: hotelName,
      limit: clampInt(input.limit, 10, 1, 50),
    };
    const attempts = Math.max(1, Math.min(4, Math.trunc(Number(options.attempts) || 2)));
    let lastError: unknown;
    let lastEmpty = false;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const payload = assertBusinessSuccess(extractMcpJson(await client.callTool('find_hotel', args), 'MyTour'), 'MyTour');
        if (!isRecord(payload)) throw new Error('MyTour 返回格式无法识别');
        const candidates = Array.isArray(payload.candidates) ? payload.candidates.filter(isRecord) : [];
        if (candidates.length) {
          const mapped = candidates.map((item) => {
            const gds = isRecord(item.gds) ? item.gds : {};
            const sabre = asString(gds.sabre);
            const parts = sabre ? sabre.split(/\s+/).filter(Boolean) : [];
            const chainCode = parts.length >= 2 && /^[A-Za-z0-9]{2,3}$/.test(parts[0]) ? parts[0].toUpperCase() : undefined;
            const hotelCode = parts.length >= 2 ? parts[1] : undefined;
            return {
              name: asString(item.name) || '',
              city: asString(item.city),
              country: asString(item.country),
              aid: asString(item.aid),
              sabreCode: sabre,
              chainCode,
              hotelCode,
              url: safeHttpUrl(item.url),
              matchedOn: Array.isArray(item.matched_on) ? item.matched_on.filter(entry => typeof entry === 'string') : undefined,
            } satisfies HotelIdentityMatch;
          }).filter(item => item.name)
            .map(item => ({ item, score: hotelNameMatchScore(hotelName, item.name) }))
            .sort((a, b) => b.score - a.score)
            .map(entry => entry.item);
          return okResult('mytour', startedAt, mapped, {
            result_count: candidates.length,
            attempts: attempt,
            note: 'SVAMI/MyTour 只做酒店身份和 GDS 代码解析，不返回价格。',
          });
        }
        lastEmpty = true;
      } catch (error) {
        lastError = error;
      }
      if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, 250 * attempt));
    }
    if (lastEmpty) {
      return notFoundResult('mytour', startedAt, 'MyTour/SVAMI 未找到匹配的酒店身份（已重试）', { attempts });
    }
    throw lastError instanceof Error ? lastError : new Error('MyTour 查询失败');
  } catch (error) {
    return failureResult('mytour', startedAt, safeTravelHint('MyTour', error), undefined, safeTravelDiagnostic(error));
  }
}
