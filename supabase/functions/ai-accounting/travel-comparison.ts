/**
 * Unified read-only travel comparison service.
 *
 * Admin preferences decide which channels participate by default. Adapters run
 * in parallel for the requested service. A requested channel that fails or is
 * missing input still keeps its own row, so "no result" is never silently
 * omitted. Prices stay labeled with their commercial nature and are never
 * converted into orders, GMV or supplier payments.
 */
import { runtimeEnv } from './travel-provider.ts';
import type { EnvReader, TravelHotel, TravelRate, TravelSearchRequest } from './travel-provider.ts';
import { RollingGoTravelProvider } from './rollinggo-provider.ts';
import { travelChannelStatuses } from './travel-channels.ts';
import type { TravelChannelAdminView, TravelChannelSettingRow } from './travel-channel-settings.ts';
import { mergeTravelChannelSettings } from './travel-channel-settings.ts';
import { loadTravelChannelSettings } from './travel-channel-settings.ts';
import type { TravelChannelObservation } from './travel-channel-settings.ts';
import { resolveActiveOAuthToken } from './travel-channel-token-store.ts';
import type { StoredOAuthToken } from './travel-channel-token-store.ts';
import { customerTravelAmount } from './travel-customer-pricing.ts';
import {
  clampInt,
  elapsed,
  failureResult,
  hotelNameMatchScore,
  isRecord,
  needsInputResult,
  nightsBetween,
  notFoundResult,
  nowMs,
  okResult,
  pickBestHotelMatch,
} from './travel-adapter-common.ts';
import type {
  ActivityOffer,
  AdapterResult,
  FlightItinerary,
  TravelOffer,
} from './travel-adapter-common.ts';
import {
  queryKiwiFlights,
  querySkiplaggedFlights,
  querySkiplaggedHotel,
  queryTrivagoHotel,
  queryViatorActivities,
} from './travel-keyless-providers.ts';
import {
  queryCtripWendao,
  queryDirectRateAward,
  queryFlyBestHotel,
  queryLiteApiHotel,
} from './travel-keyed-providers.ts';
import type {
  CtripWendaoInput,
  DirectRateAwardInput,
  FlyBestHotelInput,
  LiteApiHotelInput,
} from './travel-keyed-providers.ts';

export type TravelComparisonContext = {
  env?: EnvReader;
  /** Service-role query result; safe preference metadata only. */
  rows?: TravelChannelSettingRow[];
  /** OAuth grant loaded from the server-only token store. */
  flybestToken?: Pick<StoredOAuthToken, 'accessToken' | 'expiresAt'> | null;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  customerTravelView?: boolean;
  /** Optional service-role telemetry sink. Failures never affect query results. */
  observe?: (observations: TravelChannelObservation[]) => Promise<void> | void;
};

export type HotelComparisonRequest = {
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
  channels?: string[];
  roomKeyword?: string;
  directrateChain?: string;
  directrateHotelCode?: string;
};

export type FlightComparisonRequest = {
  origin: string;
  destination: string;
  departureDate: string;
  returnDate?: string;
  adults: number;
  children?: number;
  infants?: number;
  cabinClass?: string;
  currency?: string;
  channels?: string[];
  limit?: number;
};

export type ActivityComparisonRequest = {
  searchTerm: string;
  startDate: string;
  endDate?: string;
  currency?: string;
  locale?: string;
  limit?: number;
  channels?: string[];
};

export type ComparisonRowStatus = 'ok' | 'not_found' | 'needs_input' | 'unavailable' | 'disabled' | 'error' | 'not_applicable';

export type ComparisonOffer = {
  price_kind: 'cash' | 'points' | 'perks' | 'reference_text';
  currency?: string;
  price_per_night?: number;
  total_price?: number;
  tax_included?: boolean | null;
  room_name?: string;
  bed_type?: string;
  meal_plan?: string;
  cancel_policy?: string;
  refundable?: boolean | null;
  points_per_night?: number;
  points_total?: number;
  cash_copay?: number;
  award_type?: string;
  cents_per_point?: number;
  lowest_cash?: number;
  lowest_cash_currency?: string;
  inventory_status?: 'known' | 'unknown';
  inventory_remaining?: number | null;
  is_on_request?: boolean | null;
  is_sandbox?: boolean;
  price_note?: string;
  reference_text?: string;
  is_customer_price?: boolean;
};

export type HotelComparisonRow = {
  channel_id: string;
  channel_label: string;
  status: ComparisonRowStatus;
  message: string;
  retrieved_at: string;
  latency_ms: number;
  offers: ComparisonOffer[];
};

export type HotelComparisonResult = {
  kind: 'hotel_channel_comparison';
  query: {
    hotel_name: string;
    city: string | null;
    country: string | null;
    check_in: string;
    check_out: string;
    nights: number;
    rooms: number;
    adults_per_room: number;
    children: number;
    child_ages: number[];
    currency: string;
    channels_mode: 'default' | 'requested' | 'all';
    requested_channels: string[];
    room_keyword: string | null;
  };
  retrieved_at: string;
  rows: HotelComparisonRow[];
  comparable_groups: Array<{
    basis: string;
    currency: string;
    lowest_price_per_night: number;
    offers: Array<{
      channel_id: string;
      channel_label: string;
      price_per_night: number;
      total_price?: number;
      room_name?: string;
      bed_type?: string;
      meal_plan?: string;
      cancel_policy?: string;
    }>;
  }>;
  customer_pricing: boolean;
  read_only: true;
  notes: string[];
};

export type FlightComparisonRow = {
  channel_id: string;
  channel_label: string;
  status: ComparisonRowStatus;
  message: string;
  retrieved_at: string;
  latency_ms: number;
  itineraries: Array<{
    title?: string;
    airline?: string;
    flight_numbers?: string[];
    origin?: string;
    destination?: string;
    departure_time?: string;
    arrival_time?: string;
    return_departure_time?: string;
    return_arrival_time?: string;
    duration_seconds?: number;
    duration_text?: string;
    stops?: number | null;
    cabin_class?: string;
    baggage?: { personalItem?: number; cabinBag?: number; checkedBag?: number };
    price?: number;
    currency?: string;
    price_formatted?: string;
    trip_type?: string;
    price_note?: string;
    is_customer_price?: boolean;
  }>;
};

export type FlightComparisonResult = {
  kind: 'flight_channel_comparison';
  query: {
    origin: string;
    destination: string;
    departure_date: string;
    return_date: string | null;
    adults: number;
    children: number;
    infants: number;
    cabin_class: string | null;
    currency: string;
    channels_mode: 'default' | 'requested' | 'all';
    requested_channels: string[];
  };
  retrieved_at: string;
  rows: FlightComparisonRow[];
  customer_pricing: boolean;
  read_only: true;
  notes: string[];
};

export type ActivityComparisonRow = {
  channel_id: string;
  channel_label: string;
  status: ComparisonRowStatus;
  message: string;
  retrieved_at: string;
  latency_ms: number;
  experiences: Array<{
    title: string;
    code?: string;
    from_price?: number;
    currency?: string;
    rating?: number;
    review_count?: number;
    duration_minutes?: number;
    free_cancellation?: boolean;
    category?: string;
    price_note?: string;
    is_customer_price?: boolean;
  }>;
};

export type ActivityComparisonResult = {
  kind: 'activity_channel_comparison';
  query: {
    search_term: string;
    start_date: string;
    end_date: string;
    currency: string;
    locale: string;
    channels_mode: 'default' | 'requested' | 'all';
    requested_channels: string[];
  };
  retrieved_at: string;
  rows: ActivityComparisonRow[];
  customer_pricing: boolean;
  read_only: true;
  notes: string[];
};

const CHANNEL_ALIASES: Record<string, string> = {
  rollinggo: 'rollinggo',
  dida: 'rollinggo',
  '道旅': 'rollinggo',
  '主渠道': 'rollinggo',
  '奢隐主渠道': 'rollinggo',
  'rollinggo道旅': 'rollinggo',
  trivago: 'trivago',
  '公开住宿价渠道一': 'trivago',
  skiplagged: 'skiplagged',
  '公开住宿价渠道二': 'skiplagged',
  mytour: 'mytour',
  '权益价渠道一': 'mytour',
  svami: 'mytour',
  'mytour/svami': 'mytour',
  'svami/mytour': 'mytour',
  flybest: 'flybest',
  '权益价渠道二': 'flybest',
  liteapi: 'liteapi',
  '净价渠道': 'liteapi',
  'liteapi/nuitee': 'liteapi',
  nuitee: 'liteapi',
  'nuitée': 'liteapi',
  directrate: 'directrate',
  '积分渠道': 'directrate',
  ctrip: 'ctrip',
  '独立授权渠道一': 'ctrip',
  wendao: 'ctrip',
  'ctrip-wendao': 'ctrip',
  '携程': 'ctrip',
  '携程问道': 'ctrip',
  '问道': 'ctrip',
  tripdeals: 'tripdeals',
  '独立授权渠道二': 'tripdeals',
  'trip-deals': 'tripdeals',
  trip: 'tripdeals',
  'trip deals': 'tripdeals',
  kiwi: 'kiwi',
  '机票渠道': 'kiwi',
  viator: 'viator',
  '活动渠道': 'viator',
};

const BRAND_PATTERNS: Array<[RegExp, string]> = [
  [/RollingGo/gi, '主渠道'],
  [/道旅/g, '主渠道'],
  [/Trivago/gi, '公开住宿价渠道'],
  [/Skiplagged/gi, '公开住宿价渠道'],
  [/LiteAPI/gi, '净价渠道'],
  [/Nuitee|Nuitée/gi, '净价渠道'],
  [/Directrate/gi, '积分渠道'],
  [/FlyBest/gi, '权益价渠道'],
  [/MyTour/gi, '酒店身份渠道'],
  [/SVAMI/gi, '酒店身份渠道'],
  [/携程问道/g, '独立授权渠道'],
  [/携程/g, '独立授权渠道'],
  [/问道/g, '独立授权渠道'],
  [/Trip\s*Deals/gi, '独立授权渠道'],
  [/Trip\.com/gi, '独立授权渠道'],
  [/Kiwi/gi, '机票渠道'],
  [/Viator/gi, '活动渠道'],
];

function neutralized(text: string | undefined, label: string): string | undefined {
  if (!text) return text;
  let result = text;
  for (const [pattern, replacement] of BRAND_PATTERNS) result = result.replace(pattern, replacement || label);
  return result;
}

function desiredAvailabilityMessage(view: TravelChannelAdminView): string {
  if (view.state === 'disabled') return '该渠道当前已停用，未发送查询。';
  if (view.state === 'missing_authorization') return '该渠道尚未完成授权，未发送查询。';
  if (view.state === 'missing_credentials') return '该渠道尚未完成服务端配置，未发送查询。';
  if (view.state === 'unavailable') return view.id === 'tripdeals' ? '该渠道当前服务暂停。' : '该渠道当前不可用，未发送查询。';
  if (view.state === 'not_implemented' || view.state === 'missing_interface') return '该渠道尚未完成接入，未发送查询。';
  return '该渠道当前不可用，未发送查询。';
}

function activePriceCapability(view: TravelChannelAdminView, kind: 'hotel' | 'flight' | 'activity'): boolean {
  if (kind === 'hotel') {
    return view.capabilities.some(capability => [
      'hotel_rates', 'hotel_public_price', 'hotel_net_rate', 'hotel_award', 'hotel_perks', 'hotel_nl_reference',
    ].includes(capability));
  }
  if (kind === 'flight') return view.capabilities.includes('flight_search');
  return view.capabilities.includes('activity_search');
}

function normalizeRequestedChannels(input: string[] | undefined): string[] {
  return (Array.isArray(input) ? input : [])
    .map(item => String(item || '').trim().toLowerCase())
    .filter(Boolean);
}

export function selectChannelsForKind(
  views: TravelChannelAdminView[],
  kind: 'hotel' | 'flight' | 'activity',
  requestedInput: string[] | undefined,
): { mode: 'default' | 'requested' | 'all'; requested: string[]; selected: TravelChannelAdminView[]; unknown: string[] } {
  const normalized = normalizeRequestedChannels(requestedInput);
  const allRequested = normalized.includes('all') || normalized.includes('全部');
  const requestedIds: string[] = [];
  const unknown: string[] = [];
  for (const raw of normalized) {
    if (raw === 'all' || raw === '全部') continue;
    const id = CHANNEL_ALIASES[raw];
    if (!id) unknown.push(raw);
    else if (!requestedIds.includes(id)) requestedIds.push(id);
  }
  if (unknown.length && !allRequested) return { mode: 'requested', requested: requestedIds, selected: [], unknown };
  const requestedSet = new Set(requestedIds);
  if (allRequested) {
    const selected = views.filter(view => !view.isHelper && activePriceCapability(view, kind) && !['unavailable', 'not_implemented', 'missing_interface', 'missing_authorization', 'missing_credentials', 'disabled'].includes(view.state));
    return { mode: 'all', requested: [], selected, unknown: [] };
  }
  if (requestedIds.length) {
    const selected = views.filter(view => requestedSet.has(view.id));
    return { mode: 'requested', requested: requestedIds, selected, unknown: [] };
  }
  const selected = views.filter(view => view.enabled && view.isDefault && !view.isHelper && activePriceCapability(view, kind));
  return { mode: 'default', requested: [], selected, unknown: [] };
}

function isViewCallable(view: TravelChannelAdminView): boolean {
  return view.enabled && view.state === 'available';
}

function rowStatusForView(view: TravelChannelAdminView): ComparisonRowStatus {
  if (view.state === 'disabled') return 'disabled';
  if (view.state === 'available') return 'ok';
  if (view.state === 'missing_authorization' || view.state === 'missing_credentials') return 'unavailable';
  if (view.state === 'not_implemented' || view.state === 'missing_interface') return 'unavailable';
  return 'unavailable';
}

function unavailableRow(view: TravelChannelAdminView, label: string): HotelComparisonRow {
  const nowIso = new Date().toISOString();
  return {
    channel_id: view.id,
    channel_label: label,
    status: rowStatusForView(view),
    message: desiredAvailabilityMessage(view),
    retrieved_at: nowIso,
    latency_ms: 0,
    offers: [],
  };
}

function refundableFromText(value: string | undefined): boolean | null {
  if (!value) return null;
  if (/(不可取消|不可退|不退款|non[-\s]?refundable)/i.test(value)) return false;
  if (/(免费取消|可取消|可免费退|refundable|free cancellation)/i.test(value)) return true;
  return null;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function mapRollingGoRate(rate: TravelRate, hotel: TravelHotel, nights: number, rooms: number): TravelOffer {
  return {
    priceKind: 'cash',
    currency: rate.currency,
    pricePerNight: rate.amount,
    totalPrice: Math.round(rate.amount * nights * rooms * 100) / 100,
    taxIncluded: true,
    roomName: rate.roomName,
    bedType: rate.bedTypeDescription,
    mealPlan: rate.mealPlan,
    cancellationPolicy: rate.cancellationPolicy,
    refundable: refundableFromText(rate.cancellationPolicy),
    inventoryStatus: rate.inventoryStatus === 'known' && typeof rate.inventoryRemaining === 'number' && Number.isInteger(rate.inventoryRemaining) && rate.inventoryRemaining >= 0 ? 'known' : 'unknown',
    inventoryRemaining: rate.inventoryStatus === 'known' && typeof rate.inventoryRemaining === 'number' && Number.isInteger(rate.inventoryRemaining) && rate.inventoryRemaining >= 0 ? rate.inventoryRemaining : null,
    isOnRequest: typeof rate.isOnRequest === 'boolean' ? rate.isOnRequest : null,
    isSandbox: false,
    hotelName: rate.hotel?.name || hotel.name,
    providerHotelId: hotel.providerHotelId,
    bookingUrl: rate.hotel?.bookingUrl || hotel.bookingUrl,
    priceNote: '只读券前参考价，不是锁定价；后台券后可能略低。未返回库存余量时库存未确认。',
  };
}

async function queryRollingGoHotel(
  input: HotelComparisonRequest,
  options: { apiKey: string; env: EnvReader; fetchImpl?: typeof fetch; now?: () => Date; nights: number; rooms: number },
): Promise<AdapterResult<TravelOffer>> {
  const startedAt = nowMs();
  if (!options.apiKey) return failureResult('rollinggo', startedAt, '缺少服务端 ROLLINGGO_API_KEY');
  try {
    const provider = new RollingGoTravelProvider({
      apiKey: options.apiKey,
      mcpUrl: options.env('ROLLINGGO_MCP_URL') || undefined,
      timeoutMs: (() => {
        const parsed = Number(options.env('ROLLINGGO_TIMEOUT_MS'));
        return Number.isFinite(parsed) && parsed > 0 ? Math.min(60000, Math.max(2000, Math.trunc(parsed))) : undefined;
      })(),
      protocolVersion: options.env('ROLLINGGO_MCP_PROTOCOL_VERSION') || undefined,
      rateLimitQps: (() => {
        const parsed = Number(options.env('ROLLINGGO_QPS'));
        return Number.isFinite(parsed) && parsed > 0 ? Math.min(5, Math.max(0.1, parsed)) : undefined;
      })(),
      fetchImpl: options.fetchImpl,
      now: options.now,
    });
    const searchRequest: TravelSearchRequest = {
      destination: input.hotelName,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      guests: input.adults,
      rooms: options.rooms,
      children: input.children || 0,
      childAges: input.childAges || [],
      currency: input.currency,
      placeType: '酒店',
      limit: 5,
    };
    const search = await provider.searchHotels(searchRequest);
    if (!search.ok) return failureResult('rollinggo', startedAt, search.warning || '主渠道酒店搜索失败');
    const hotels = search.data || [];
    let match = pickBestHotelMatch(hotels, input.hotelName, item => item.name);
    if (!match && hotels.length === 1) match = { item: hotels[0], score: 0.6 };
    if (!match) {
      return notFoundResult('rollinggo', startedAt, hotels.length
        ? `主渠道返回 ${hotels.length} 家候选酒店，但未匹配到目标酒店`
        : '主渠道未返回目标酒店', { candidates: hotels.slice(0, 5).map(item => item.name) });
    }
    const hotel = match.item;
    const rates = await provider.checkAvailability(hotel.providerHotelId, searchRequest);
    if (!rates.ok) return failureResult('rollinggo', startedAt, rates.warning || '主渠道房型查询失败');
    const offers = (rates.data || [])
      .filter(rate => rate.amount > 0)
      .map(rate => mapRollingGoRate(rate, hotel, options.nights, options.rooms))
      .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity))
      .slice(0, 8);
    return okResult('rollinggo', startedAt, offers, {
      selected_hotel_name: hotel.name,
      provider_hotel_id: hotel.providerHotelId,
      match_score: match.score,
    });
  } catch (error) {
    return failureResult('rollinggo', startedAt, `主渠道查询失败：${error instanceof Error ? error.message.slice(0, 300) : '未知错误'}`);
  }
}

function mealBucket(value: string | undefined): string | null {
  if (!value) return null;
  if (/(无早|room\s*only|no\s*meal)/i.test(value)) return 'room_only';
  if (/(全包|all\s*inclusive)/i.test(value)) return 'all_inclusive';
  if (/(半食|half\s*board)/i.test(value)) return 'half_board';
  if (/(全食|full\s*board)/i.test(value)) return 'full_board';
  if (/(早餐|breakfast|含早|双早|单早)/i.test(value)) return 'breakfast';
  return null;
}

function normalizeRoomComparable(value: string | undefined): string | null {
  if (!value) return null;
  const normalized = value.normalize('NFKC').toLowerCase().replace(/[\s\-_/·•.,，。()（）[\]【】]/g, '');
  return normalized.length >= 2 ? normalized : null;
}

function neutralizeOfferNote(offer: TravelOffer, label: string): string | undefined {
  return neutralized(offer.priceNote, label);
}

function shapeOfferForClient(offer: TravelOffer, label: string, customerView: boolean): ComparisonOffer | null {
  if (customerView) {
    if (offer.priceKind === 'points' || offer.priceKind === 'reference_text') return null;
    if (!(offer.pricePerNight && offer.pricePerNight > 0)) return null;
    return {
      price_kind: offer.priceKind,
      currency: offer.currency,
      price_per_night: customerTravelAmount(offer.pricePerNight),
      total_price: offer.totalPrice === undefined ? undefined : customerTravelAmount(offer.totalPrice),
      tax_included: offer.taxIncluded ?? null,
      room_name: offer.roomName,
      bed_type: offer.bedType,
      meal_plan: offer.mealPlan,
      cancel_policy: offer.cancellationPolicy,
      refundable: offer.refundable ?? null,
      inventory_status: offer.inventoryStatus || 'unknown',
      inventory_remaining: offer.inventoryRemaining ?? null,
      is_on_request: offer.isOnRequest ?? null,
      price_note: '对客参考价，最终以奢隐确认为准；不含订单、GMV 或收款含义。',
      is_customer_price: true,
    };
  }
  return {
    price_kind: offer.priceKind,
    currency: offer.currency,
    price_per_night: offer.pricePerNight,
    total_price: offer.totalPrice,
    tax_included: offer.taxIncluded ?? null,
    room_name: offer.roomName,
    bed_type: offer.bedType,
    meal_plan: offer.mealPlan,
    cancel_policy: offer.cancellationPolicy,
    refundable: offer.refundable ?? null,
    points_per_night: offer.pointsPerNight,
    points_total: offer.pointsTotal,
    cash_copay: offer.cashCopay,
    award_type: offer.awardType,
    cents_per_point: offer.centsPerPoint,
    lowest_cash: offer.lowestCash,
    lowest_cash_currency: offer.lowestCashCurrency,
    inventory_status: offer.inventoryStatus || 'unknown',
    inventory_remaining: offer.inventoryRemaining ?? null,
    is_on_request: offer.isOnRequest ?? null,
    is_sandbox: offer.isSandbox === true,
    price_note: neutralizeOfferNote(offer, label),
    reference_text: offer.referenceText ? neutralized(offer.referenceText, label) : undefined,
  };
}

function shapeRowForClient(
  view: TravelChannelAdminView | null,
  result: AdapterResult<TravelOffer>,
  label: string,
  customerView: boolean,
): HotelComparisonRow {
  const offers = result.offers
    .map(offer => shapeOfferForClient(offer, label, customerView))
    .filter((offer): offer is ComparisonOffer => offer !== null);
  let status: ComparisonRowStatus = result.status === 'ok' ? 'ok' : result.status;
  let message = result.message || '';
  if (customerView && result.offers.length && !offers.length) {
    status = 'unavailable';
    message = '当前对客视图不展示该渠道的原始价格或自然语言摘要。';
  }
  return {
    channel_id: result.channelId,
    channel_label: label,
    status,
    message: neutralized(message, label) || '',
    retrieved_at: result.retrievedAt,
    latency_ms: result.latencyMs,
    offers,
  };
}

function selectedViewResultMessage(view: TravelChannelAdminView, kind: 'hotel' | 'flight' | 'activity'): string {
  if (!activePriceCapability(view, kind)) return '该渠道不提供本服务，未查询。';
  if (!isViewCallable(view)) return desiredAvailabilityMessage(view);
  return '';
}

function roomKeywordVariants(keyword: string): string[] {
  const raw = keyword.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const variants = new Set<string>([raw]);
  if (/^(双卧|两卧|二卧|双卧室|两卧室|2间卧室|二间卧室)$/.test(raw)) {
    for (const item of ['双卧', '两卧', '二卧', '双卧室', '2bedroom', 'twobedroom', '2-bedroom', 'two-bedroom', '2bed', '2br', '2间卧室']) variants.add(item);
  }
  if (/^(双床|两张床)$/.test(raw)) {
    for (const item of ['双床', '两张床', 'twin', '2beds', 'two beds']) variants.add(item);
  }
  if (/^(大床|特大床)$/.test(raw)) {
    for (const item of ['大床', '特大床', 'king', '1张特大床', '1张双人床']) variants.add(item);
  }
  return Array.from(variants);
}

function filterPassByRoomKeyword(result: AdapterResult<TravelOffer>, keyword: string | undefined): AdapterResult<TravelOffer> {
  const rawKeyword = String(keyword || '').trim();
  if (!rawKeyword || !result.offers.length) return result;
  const variants = roomKeywordVariants(rawKeyword);
  const matched = result.offers.filter((offer) => {
    if (offer.priceKind === 'reference_text') return false;
    const searchable = `${offer.roomName || ''} ${offer.bedType || ''}`.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
    return variants.some(variant => searchable.includes(variant.replace(/\s+/g, '')));
  });
  if (matched.length) return { ...result, offers: matched };
  return {
    ...result,
    message: `${result.message ? `${result.message} ` : ''}当前返回的方案中未匹配到房型关键词「${rawKeyword}」，以下保留全部返回方案；这不代表该酒店没有此房型。`,
  };
}

async function runHotelAdapter(
  view: TravelChannelAdminView,
  input: HotelComparisonRequest,
  context: TravelComparisonContext,
  env: EnvReader,
  nights: number,
): Promise<AdapterResult<TravelOffer>> {
  const fetchImpl = context.fetchImpl;
  const now = context.now;
  const rooms = Math.max(1, Math.min(10, Math.trunc(input.rooms || 1)));
  const adults = Math.max(1, Math.min(16, Math.trunc(input.adults || 2)));
  switch (view.id) {
    case 'rollinggo':
      return queryRollingGoHotel(input, {
        apiKey: String(env('ROLLINGGO_API_KEY') || '').trim(),
        env,
        fetchImpl,
        now,
        nights,
        rooms,
      });
    case 'trivago':
      return queryTrivagoHotel({
        hotelName: input.hotelName,
        city: input.city,
        country: input.country,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        adults,
        rooms,
        children: input.children,
        childAges: input.childAges,
        currency: input.currency,
      }, { fetchImpl });
    case 'skiplagged':
      return querySkiplaggedHotel({
        hotelName: input.hotelName,
        city: input.city,
        country: input.country,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        adults,
        rooms,
        children: input.children,
        childAges: input.childAges,
        currency: input.currency,
      }, { fetchImpl });
    case 'liteapi':
      return queryLiteApiHotel({
        hotelName: input.hotelName,
        city: input.city,
        country: input.country,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        adults,
        rooms,
        children: input.children,
        childAges: input.childAges,
        currency: input.currency,
      } satisfies LiteApiHotelInput, {
        apiKey: String(env('LITEAPI_API_KEY') || '').trim(),
        fetchImpl,
      });
    case 'directrate':
      return queryDirectRateAward({
        hotelName: input.hotelName,
        city: input.city,
        country: input.country,
        chain: input.directrateChain,
        hotelCode: input.directrateHotelCode,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        adults,
        rooms,
        childAges: input.childAges,
        currency: input.currency,
      } satisfies DirectRateAwardInput, {
        apiKey: String(env('DIRECTRATE_API_KEY') || '').trim(),
        fetchImpl,
      });
    case 'ctrip':
      return queryCtripWendao({
        hotelName: input.hotelName,
        city: input.city,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        adults,
        rooms,
        children: input.children || 0,
        roomType: input.roomKeyword,
        currency: input.currency,
      } satisfies CtripWendaoInput, {
        token: String(env('CTRIP_WENDAO_TOKEN') || '').trim(),
        fetchImpl,
      });
    case 'flybest': {
      if (rooms > 1) {
        const startedAt = nowMs();
        return needsInputResult('flybest', startedAt, 'FlyBest 权益房接口当前只按单间入住人数查询，不能确认多间房总价；请改为 1 间房或单独核对。');
      }
      const token = context.flybestToken?.accessToken || String(env('FLYBEST_ACCESS_TOKEN') || '').trim();
      return queryFlyBestHotel({
        hotelName: input.hotelName,
        city: input.city,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        adults,
        currency: input.currency,
      } satisfies FlyBestHotelInput, { accessToken: token, fetchImpl });
    }
    case 'tripdeals':
      return failureResult('tripdeals', nowMs(), 'Trip Deals 当前工具列表为空（官方服务升级暂停），未发送查询。');
    default: {
      const startedAt = nowMs();
      return needsInputResult(view.id, startedAt, '该渠道没有已实现的酒店价格适配器。');
    }
  }
}

export async function runTravelHotelComparison(
  input: HotelComparisonRequest,
  context: TravelComparisonContext = {},
): Promise<HotelComparisonResult> {
  const env = context.env || runtimeEnv;
  const now = context.now || (() => new Date());
  const customerView = context.customerTravelView === true;
  const nights = nightsBetween(input.checkIn, input.checkOut);
  if (!nights) throw new Error('入住或退房日期无效，必须使用 YYYY-MM-DD 且退房晚于入住');
  const rooms = clampInt(input.rooms, 1, 1, 10);
  const adults = clampInt(input.adults, 2, 1, 16);
  const currency = String(input.currency || 'CNY').toUpperCase();
  const statuses = travelChannelStatuses(env, { authorized: context.flybestToken ? { flybest: true } : undefined });
  const views = mergeTravelChannelSettings(
    statuses,
    context.rows || [],
    now(),
    context.flybestToken?.expiresAt ? { flybest: context.flybestToken.expiresAt } : {},
  );
  const selection = selectChannelsForKind(views, 'hotel', input.channels);
  if (selection.unknown.length) throw new Error(`未知渠道：${selection.unknown.join('、')}`);
  // Directrate cannot price a property without chain/code context. Only include
  // it in default comparison when the caller supplied that context; otherwise
  // keep it out of normal result clutter. An explicit request still keeps a
  // needs-input row.
  let selectedViews = selection.selected;
  if (selection.mode === 'default') {
    selectedViews = selectedViews.filter(view => view.id !== 'directrate' || Boolean(input.directrateChain || input.directrateHotelCode));
  }
  const rows: HotelComparisonRow[] = [];
  const observations: TravelChannelObservation[] = [];
  const tasks: Array<Promise<void>> = [];
  const viewById = new Map(views.map(view => [view.id, view]));
  for (const view of selectedViews) {
    const label = view.label;
    const preflight = selectedViewResultMessage(view, 'hotel');
    if (preflight) {
      rows.push({
        channel_id: view.id,
        channel_label: label,
        status: activePriceCapability(view, 'hotel') ? rowStatusForView(view) : 'not_applicable',
        message: preflight,
        retrieved_at: now().toISOString(),
        latency_ms: 0,
        offers: [],
      });
      continue;
    }
    tasks.push((async () => {
      const result = filterPassByRoomKeyword(await runHotelAdapter(view, input, context, env, nights), input.roomKeyword);
      if (result.latencyMs > 0) {
        observations.push({
          channelId: view.id,
          status: result.status === 'error' ? 'failed' : 'success',
          latencyMs: result.latencyMs,
          checkedAt: result.retrievedAt,
          message: result.status === 'error' ? neutralized(result.message || '', label) || '' : '',
        });
      }
      rows.push(shapeRowForClient(view, result, label, customerView));
    })());
  }
  // Explicit names outside the catalogue-selected list are handled above. A
  // requested channel without a service capability still receives a row.
  if (selection.mode === 'requested') {
    for (const id of selection.requested) {
      if (selectedViews.some(view => view.id === id)) continue;
      const view = viewById.get(id);
      if (view) {
        rows.push({
          channel_id: view.id,
          channel_label: view.label,
          status: 'unavailable',
          message: desiredAvailabilityMessage(view),
          retrieved_at: now().toISOString(),
          latency_ms: 0,
          offers: [],
        });
      }
    }
  }
  await Promise.all(tasks);
  if (context.observe && observations.length) {
    try { await context.observe(observations); } catch { /* telemetry never blocks a price result */ }
  }
  const order = new Map(views.map((view, index) => [view.id, index]));
  rows.sort((a, b) => (order.get(a.channel_id) ?? 999) - (order.get(b.channel_id) ?? 999));

  const comparableGroups = customerView ? [] : findComparableOfferGroups(rows);

  const notes = [
    '只读参考价：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。',
    '不同渠道的房型名称、床型、餐食、取消条款和税费口径可能不同；只有“可直接比较的条件组”里条件完全一致的报价才可直接比较最低价，其余不得宣称最低或节省。',
    '沙盒价格、无库存/库存未确认、需人工确认等标记必须原样保留。',
    '显式指定的渠道若查不到或缺少输入，会保留对应行，不会静默省略。',
  ];
  if (!rows.length) notes.push('没有可用且启用的默认渠道；请在设置 → AI 渠道管理中启用渠道，或明确指定渠道。');
  return {
    kind: 'hotel_channel_comparison',
    query: {
      hotel_name: input.hotelName,
      city: input.city || null,
      country: input.country || null,
      check_in: input.checkIn,
      check_out: input.checkOut,
      nights,
      rooms,
      adults_per_room: adults,
      children: Math.max(0, Math.trunc(Number(input.children) || 0)),
      child_ages: Array.isArray(input.childAges) ? input.childAges : [],
      currency,
      channels_mode: selection.mode,
      requested_channels: selection.mode === 'requested' ? selection.requested : [],
      room_keyword: input.roomKeyword?.trim() || null,
    },
    retrieved_at: now().toISOString(),
    rows,
    comparable_groups: comparableGroups,
    customer_pricing: customerView,
    read_only: true,
    notes,
  };
}

function mealBucketLabel(bucket: string): string {
  switch (bucket) {
    case 'room_only': return '无早';
    case 'breakfast': return '含早餐';
    case 'half_board': return '半食宿';
    case 'full_board': return '全食宿';
    case 'all_inclusive': return '全包';
    default: return bucket;
  }
}

/**
 * The only offers allowed into a "lowest price" conclusion. Both room name and
 * bed type must be explicitly present and equal (normalized), and meal,
 * cancellation, tax basis and currency must match exactly. A group needs at
 * least two distinct channels. No fuzzy or cross-language matching is applied.
 */
export function findComparableOfferGroups(rows: HotelComparisonRow[]): HotelComparisonResult['comparable_groups'] {
  if (!Array.isArray(rows) || !rows.length) return [];
  const candidates: Array<{ key: string; basis: string; currency: string; channelId: string; label: string; offer: ComparisonOffer }> = [];
  for (const row of rows) {
    for (const offer of row.offers) {
      if (offer.price_kind !== 'cash' || !offer.currency || !(offer.price_per_night && offer.price_per_night > 0)) continue;
      if (offer.refundable !== true && offer.refundable !== false) continue;
      if (offer.tax_included !== true && offer.tax_included !== false) continue;
      const meal = mealBucket(offer.meal_plan);
      const room = normalizeRoomComparable(offer.room_name);
      const bed = normalizeRoomComparable(offer.bed_type);
      if (!meal || !room || !bed) continue;
      const basis = `同房型名「${offer.room_name}」 · 同床型「${offer.bed_type}」 · ${mealBucketLabel(meal)} · ${offer.refundable ? '可退' : '不可退'} · ${offer.tax_included ? '含税' : '未含税'} · ${offer.currency}`;
      candidates.push({
        // The channel id must NOT be part of the condition key, otherwise two
        // channels could never form a comparable group.
        key: `${offer.currency}|${offer.refundable}|${offer.tax_included}|${meal}|${room}|${bed}`,
        basis,
        currency: offer.currency,
        channelId: row.channel_id,
        label: row.channel_label,
        offer,
      });
    }
  }
  const groups = new Map<string, { basis: string; currency: string; offers: Array<{ channelId: string; label: string; offer: ComparisonOffer }> }>();
  for (const candidate of candidates) {
    if (!groups.has(candidate.key)) groups.set(candidate.key, { basis: candidate.basis, currency: candidate.currency, offers: [] });
    groups.get(candidate.key)!.offers.push({ channelId: candidate.channelId, label: candidate.label, offer: candidate.offer });
  }
  return Array.from(groups.values())
    .filter(group => new Set(group.offers.map(item => item.channelId)).size >= 2)
    .map(group => {
      const lowest = Math.min(...group.offers.map(item => item.offer.price_per_night || Infinity));
      return {
        basis: group.basis,
        currency: group.currency,
        lowest_price_per_night: lowest,
        offers: group.offers.map(item => ({
          channel_id: item.channelId,
          channel_label: item.label,
          price_per_night: item.offer.price_per_night || 0,
          total_price: item.offer.total_price,
          room_name: item.offer.room_name,
          bed_type: item.offer.bed_type,
          meal_plan: item.offer.meal_plan,
          cancel_policy: item.offer.cancel_policy,
        })),
      };
    });
}

function shapeFlight(itinerary: FlightItinerary, customerView: boolean): FlightComparisonRow['itineraries'][number] | null {
  if (customerView && !(itinerary.price && itinerary.price > 0)) return null;
  return {
    title: itinerary.title,
    airline: itinerary.airline,
    flight_numbers: itinerary.flightNumbers,
    origin: itinerary.origin,
    destination: itinerary.destination,
    departure_time: itinerary.departureTime,
    arrival_time: itinerary.arrivalTime,
    return_departure_time: itinerary.returnDepartureTime,
    return_arrival_time: itinerary.returnArrivalTime,
    duration_seconds: itinerary.durationSeconds,
    duration_text: itinerary.durationText,
    stops: itinerary.stops ?? null,
    cabin_class: itinerary.cabinClass,
    baggage: itinerary.baggage,
    price: itinerary.price === undefined ? undefined : customerView ? customerTravelAmount(itinerary.price) : itinerary.price,
    currency: itinerary.currency,
    price_formatted: customerView ? undefined : itinerary.priceFormatted,
    trip_type: itinerary.tripType,
    price_note: customerView
      ? '对客参考价，最终以出票确认为准；不含订单、GMV 或收款含义。'
      : neutralized(itinerary.priceNote, '机票渠道'),
    is_customer_price: customerView || undefined,
  };
}

async function runFlightAdapter(
  view: TravelChannelAdminView,
  input: FlightComparisonRequest,
  context: TravelComparisonContext,
): Promise<AdapterResult<FlightItinerary>> {
  switch (view.id) {
    case 'skiplagged':
      return querySkiplaggedFlights({
        origin: input.origin,
        destination: input.destination,
        departureDate: input.departureDate,
        returnDate: input.returnDate,
        adults: input.adults,
        children: input.children,
        infants: input.infants,
        cabinClass: input.cabinClass,
        currency: input.currency,
        limit: input.limit,
      }, { fetchImpl: context.fetchImpl });
    case 'kiwi':
      return queryKiwiFlights({
        origin: input.origin,
        destination: input.destination,
        departureDate: input.departureDate,
        returnDate: input.returnDate,
        adults: input.adults,
        children: input.children,
        infants: input.infants,
        cabinClass: input.cabinClass,
        currency: input.currency,
        limit: input.limit,
      }, { fetchImpl: context.fetchImpl });
    case 'tripdeals':
      return failureResult('tripdeals', nowMs(), 'Trip Deals 当前工具列表为空（官方服务升级暂停），未发送查询。');
    default:
      return needsInputResult(view.id, nowMs(), '该渠道没有已实现的机票适配器。');
  }
}

export async function runTravelFlightComparison(
  input: FlightComparisonRequest,
  context: TravelComparisonContext = {},
): Promise<FlightComparisonResult> {
  const env = context.env || runtimeEnv;
  const now = context.now || (() => new Date());
  const customerView = context.customerTravelView === true;
  if (!input.origin || !input.destination || !input.departureDate) throw new Error('机票对比需要出发地、目的地和出发日期');
  if (input.returnDate && input.returnDate <= input.departureDate) throw new Error('返程日期必须晚于出发日期');
  const statuses = travelChannelStatuses(env, { authorized: context.flybestToken ? { flybest: true } : undefined });
  const views = mergeTravelChannelSettings(statuses, context.rows || [], now());
  const selection = selectChannelsForKind(views, 'flight', input.channels);
  if (selection.unknown.length) throw new Error(`未知渠道：${selection.unknown.join('、')}`);
  const rows: FlightComparisonRow[] = [];
  const observations: TravelChannelObservation[] = [];
  const tasks: Array<Promise<void>> = [];
  for (const view of selection.selected) {
    const preflight = selectedViewResultMessage(view, 'flight');
    if (preflight) {
      rows.push({
        channel_id: view.id,
        channel_label: view.label,
        status: activePriceCapability(view, 'flight') ? rowStatusForView(view) : 'not_applicable',
        message: preflight,
        retrieved_at: now().toISOString(),
        latency_ms: 0,
        itineraries: [],
      });
      continue;
    }
    tasks.push((async () => {
      const result = await runFlightAdapter(view, input, context);
      if (result.latencyMs > 0) {
        observations.push({
          channelId: view.id,
          status: result.status === 'error' ? 'failed' : 'success',
          latencyMs: result.latencyMs,
          checkedAt: result.retrievedAt,
          message: result.status === 'error' ? neutralized(result.message || '', view.label) || '' : '',
        });
      }
      const shaped = result.offers.map(item => shapeFlight(item, customerView)).filter((item): item is FlightComparisonRow['itineraries'][number] => item !== null);
      let status: ComparisonRowStatus = result.status === 'ok' ? 'ok' : result.status;
      let message = result.message || '';
      if (customerView && result.offers.length && !shaped.length) {
        status = 'unavailable';
        message = '当前对客视图不展示该渠道的原始价格。';
      }
      rows.push({
        channel_id: result.channelId,
        channel_label: view.label,
        status,
        message: neutralized(message, view.label) || '',
        retrieved_at: result.retrievedAt,
        latency_ms: result.latencyMs,
        itineraries: shaped,
      });
    })());
  }
  const viewById = new Map(views.map(view => [view.id, view]));
  if (selection.mode === 'requested') {
    for (const id of selection.requested) {
      if (selection.selected.some(view => view.id === id)) continue;
      const view = viewById.get(id);
      if (view) {
        rows.push({
          channel_id: view.id,
          channel_label: view.label,
          status: 'unavailable',
          message: desiredAvailabilityMessage(view),
          retrieved_at: now().toISOString(),
          latency_ms: 0,
          itineraries: [],
        });
      }
    }
  }
  await Promise.all(tasks);
  if (context.observe && observations.length) {
    try { await context.observe(observations); } catch { /* telemetry never blocks a price result */ }
  }
  const order = new Map(views.map((view, index) => [view.id, index]));
  rows.sort((a, b) => (order.get(a.channel_id) ?? 999) - (order.get(b.channel_id) ?? 999));
  const notes = [
    '只读机票现金价：不占位、不出票、不支付，也不写入订单、GMV 或收款。',
    '不同渠道的航司、时刻、行李、退改和是否联程不同，不能只按最低价判断同条件；请逐项核对。',
    '公开机票渠道已关闭隐藏城市票和虚拟联程；另一机票渠道只使用只读搜索工具，反馈/写入工具不在白名单。',
    '显式指定的渠道若查不到或缺少输入，会保留对应行。',
  ];
  if (!rows.length) notes.push('没有可用且启用的机票渠道；请在设置 → AI 渠道管理中启用渠道，或明确指定渠道。');
  return {
    kind: 'flight_channel_comparison',
    query: {
      origin: input.origin,
      destination: input.destination,
      departure_date: input.departureDate,
      return_date: input.returnDate || null,
      adults: clampInt(input.adults, 1, 1, 9),
      children: clampInt(input.children, 0, 0, 8),
      infants: clampInt(input.infants, 0, 0, 4),
      cabin_class: input.cabinClass || null,
      currency: String(input.currency || 'CNY').toUpperCase(),
      channels_mode: selection.mode,
      requested_channels: selection.mode === 'requested' ? selection.requested : [],
    },
    retrieved_at: now().toISOString(),
    rows,
    customer_pricing: customerView,
    read_only: true,
    notes,
  };
}

function shapeActivity(item: ActivityOffer, customerView: boolean): ActivityComparisonRow['experiences'][number] | null {
  if (!(item.fromPrice && item.fromPrice > 0)) return null;
  return {
    title: item.title,
    code: item.code,
    from_price: customerView ? customerTravelAmount(item.fromPrice) : item.fromPrice,
    currency: item.currency,
    rating: item.rating,
    review_count: item.reviewCount,
    duration_minutes: item.durationMinutes,
    free_cancellation: item.freeCancellation,
    category: item.category,
    price_note: customerView
      ? '对客参考价；具体场次、人数和取消条款以活动确认为准。'
      : neutralized(item.priceNote, '活动渠道'),
    is_customer_price: customerView || undefined,
  };
}

export async function runTravelActivityComparison(
  input: ActivityComparisonRequest,
  context: TravelComparisonContext = {},
): Promise<ActivityComparisonResult> {
  const env = context.env || runtimeEnv;
  const now = context.now || (() => new Date());
  const customerView = context.customerTravelView === true;
  if (!input.searchTerm || !input.startDate) throw new Error('活动对比需要活动关键词和开始日期');
  const endDate = input.endDate || input.startDate;
  const statuses = travelChannelStatuses(env, { authorized: context.flybestToken ? { flybest: true } : undefined });
  const views = mergeTravelChannelSettings(statuses, context.rows || [], now());
  const selection = selectChannelsForKind(views, 'activity', input.channels);
  if (selection.unknown.length) throw new Error(`未知渠道：${selection.unknown.join('、')}`);
  const rows: ActivityComparisonRow[] = [];
  const observations: TravelChannelObservation[] = [];
  const tasks: Array<Promise<void>> = [];
  for (const view of selection.selected) {
    const preflight = selectedViewResultMessage(view, 'activity');
    if (preflight) {
      rows.push({
        channel_id: view.id,
        channel_label: view.label,
        status: activePriceCapability(view, 'activity') ? rowStatusForView(view) : 'not_applicable',
        message: preflight,
        retrieved_at: now().toISOString(),
        latency_ms: 0,
        experiences: [],
      });
      continue;
    }
    tasks.push((async () => {
      let result: AdapterResult<ActivityOffer>;
      if (view.id === 'viator') {
        result = await queryViatorActivities({
          searchTerm: input.searchTerm,
          startDate: input.startDate,
          endDate,
          currency: input.currency,
          locale: input.locale,
          limit: input.limit,
        }, { fetchImpl: context.fetchImpl });
      } else {
        result = failureResult(view.id, nowMs(), '该渠道没有已实现的活动适配器。');
      }
      if (result.latencyMs > 0) {
        observations.push({
          channelId: view.id,
          status: result.status === 'error' ? 'failed' : 'success',
          latencyMs: result.latencyMs,
          checkedAt: result.retrievedAt,
          message: result.status === 'error' ? neutralized(result.message || '', view.label) || '' : '',
        });
      }
      const shaped = result.offers.map(item => shapeActivity(item, customerView)).filter((item): item is ActivityComparisonRow['experiences'][number] => item !== null);
      rows.push({
        channel_id: result.channelId,
        channel_label: view.label,
        status: result.status,
        message: neutralized(result.message || '', view.label) || '',
        retrieved_at: result.retrievedAt,
        latency_ms: result.latencyMs,
        experiences: shaped,
      });
    })());
  }
  const viewById = new Map(views.map(view => [view.id, view]));
  if (selection.mode === 'requested') {
    for (const id of selection.requested) {
      if (selection.selected.some(view => view.id === id)) continue;
      const view = viewById.get(id);
      if (view) {
        rows.push({
          channel_id: view.id,
          channel_label: view.label,
          status: 'unavailable',
          message: desiredAvailabilityMessage(view),
          retrieved_at: now().toISOString(),
          latency_ms: 0,
          experiences: [],
        });
      }
    }
  }
  await Promise.all(tasks);
  if (context.observe && observations.length) {
    try { await context.observe(observations); } catch { /* telemetry never blocks a price result */ }
  }
  const order = new Map(views.map((view, index) => [view.id, index]));
  rows.sort((a, b) => (order.get(a.channel_id) ?? 999) - (order.get(b.channel_id) ?? 999));
  const notes = [
    '只读活动起价：不预订、不占位、不支付。',
    '不同活动的内容、时长、人数、税费与取消条款不同，起价不能直接当作同条件比较。',
    '显式指定的渠道若查不到或缺少输入，会保留对应行。',
  ];
  if (!rows.length) notes.push('没有可用且启用的活动渠道；请在设置 → AI 渠道管理中启用渠道，或明确指定渠道。');
  return {
    kind: 'activity_channel_comparison',
    query: {
      search_term: input.searchTerm,
      start_date: input.startDate,
      end_date: endDate,
      currency: String(input.currency || 'CNY').toUpperCase(),
      locale: input.locale || 'en-US',
      channels_mode: selection.mode,
      requested_channels: selection.mode === 'requested' ? selection.requested : [],
    },
    retrieved_at: now().toISOString(),
    rows,
    customer_pricing: customerView,
    read_only: true,
    notes,
  };
}

/**
 * Load runtime channel preferences and refresh an expiring OAuth token for the
 * current request. Requires a service-role client; never call it from browser.
 */
export async function loadTravelComparisonRuntime(
  adminClient: any,
  env: EnvReader = runtimeEnv,
): Promise<Pick<TravelComparisonContext, 'rows' | 'flybestToken'>> {
  const { rows } = await loadTravelChannelSettings(adminClient);
  if (!adminClient?.from) return { rows, flybestToken: null };
  const resolved = await resolveActiveOAuthToken(adminClient, 'flybest');
  return {
    rows,
    flybestToken: resolved.token ? { accessToken: resolved.token.accessToken, expiresAt: resolved.token.expiresAt } : null,
  };
}
