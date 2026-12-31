/**
 * Internal supplier boundary for live travel integrations.
 *
 * The AI and ledger layers must depend on these neutral contracts, never on a
 * supplier's hotelId/ratePlanId/referenceNo field names. The default provider
 * deliberately returns "not configured" instead of fake availability, prices,
 * or booking results.
 *
 * Current implementation status:
 * - RollingGo API Key mode (redirect mode) is read-only: search, search tags,
 *   static hotel information, and live room-rate lookup.
 * - Price lock, booking, order lookup and cancellation need the RollingGo
 *   OAuth closed-loop agreement and are intentionally left disabled.
 */

import { RollingGoTravelProvider } from './rollinggo-provider.ts';

export type TravelSearchRequest = {
  destination: string;
  checkIn?: string;
  checkOut?: string;
  /** Adults per room. RollingGo calls this field adultCount. */
  guests?: number;
  rooms?: number;
  /** Additional children and their ages; zero/empty must be preserved for requery. */
  children?: number;
  childAges?: number[];
  currency?: string;
  /** Domestic node: 城市/景点/酒店/机场/火车站/地铁站/区/县/详细地址. */
  placeType?: string;
  limit?: number;
  nextPageToken?: string;
  starRatings?: number[];
  maxPricePerNight?: number;
  /** Optional search tags returned by getHotelSearchTags. */
  requiredTags?: string[];
  preferredBrands?: string[];
  distanceInMeters?: number;
  /** Rate-detail filters. Standard Dida enums or Chinese aliases are accepted by the adapter. */
  mealType?: string;
  cancelable?: string;
};

export type TravelSearchTag = {
  name: string;
  category?: string;
};

export type TravelPolicyInfo = {
  description?: string;
  checkinFrom?: string;
  checkoutTo?: string;
  extraInfoList?: Array<{ type?: string; description?: string; value?: string }>;
};

export type TravelReferencePrice = {
  hasPrice: boolean;
  amount?: number;
  currency?: string;
  message?: string;
  /** Search and detail prices are reference prices. They are not a locked quote. */
  isFinalPrice: false;
  priceType: 'nightly_reference';
  capturedAt: string;
};

export type TravelMiniProgramInfo = {
  type?: string;
  url?: string;
  appId?: string;
  path?: string;
  query?: string;
};

export type TravelHotel = {
  provider: string;
  providerHotelId: string;
  name: string;
  nameEn?: string;
  brand?: string;
  city?: string;
  country?: string;
  countryCode?: string;
  address?: string;
  starRating?: number;
  facilities?: string[];
  tags?: string[];
  latitude?: number;
  longitude?: number;
  distanceInMeters?: number;
  bookingUrl?: string;
  miniProgramInfo?: TravelMiniProgramInfo;
  imageUrl?: string;
  description?: string;
  phone?: string;
  businessDistrict?: string;
  policy?: TravelPolicyInfo;
  images?: string[];
  referencePrice?: TravelReferencePrice;
};

export type TravelRoomInfo = {
  hasWifi?: boolean;
  hasWindow?: boolean;
  maxOccupancy?: number;
  size?: string;
  smoking?: string;
  imageUrl?: string;
};

export type TravelRate = {
  providerRateId: string;
  hotel: TravelHotel;
  roomName: string;
  roomNameCn?: string;
  ratePlanName?: string;
  bedTypeDescription?: string;
  mealPlan?: string;
  mealAmount?: number;
  cancellationPolicy?: string;
  currency: string;
  amount: number;
  isFinalPrice: boolean;
  isOnRequest?: boolean;
  /**
   * Supplier inventory, when explicitly returned. Current RollingGo room-rate
   * responses do not include a room count, so callers must leave this unknown.
   * `inventoryStatus: 'known'` without an integer remaining count is still unknown.
   */
  inventoryStatus?: 'known' | 'unknown';
  inventoryRemaining?: number;
  roomInfo?: TravelRoomInfo;
  expiresAt?: string;
  /** Derived by the shared room matcher; optional for raw supplier rates. */
  bedClass?: 'two_bedroom' | 'king' | 'twin' | 'double' | 'single' | 'unknown';
  breakfastCount?: number | null;
  cancellationClass?: 'non_refundable' | 'free_cancel' | 'conditional' | 'unknown';
};

export type TravelBooking = {
  provider: string;
  providerBookingId: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'failed';
  hotel: TravelHotel;
  rate?: TravelRate;
  confirmation?: string;
  createdAt: string;
};

export type TravelProviderResult<T> = {
  ok: boolean;
  provider: string;
  live: boolean;
  data?: T;
  warning?: string;
  requestId?: string;
  retrievedAt: string;
  usageGuide?: { tagUsage?: string; exampleRequest?: string };
  page?: {
    nextPageToken?: string | null;
    size?: number;
  };
};

export interface TravelProvider {
  searchHotels(request: TravelSearchRequest): Promise<TravelProviderResult<TravelHotel[]>>;
  getHotelSearchTags(): Promise<TravelProviderResult<TravelSearchTag[]>>;
  getHotelStaticInfo(providerHotelId: string, categories?: string[]): Promise<TravelProviderResult<TravelHotel>>;
  checkAvailability(providerHotelId: string, request: TravelSearchRequest): Promise<TravelProviderResult<TravelRate[]>>;
  confirmPrice(providerRateId: string): Promise<TravelProviderResult<TravelRate>>;
  createBooking(providerRateId: string, guest: Record<string, unknown>): Promise<TravelProviderResult<TravelBooking>>;
  listOrders(): Promise<TravelProviderResult<TravelBooking[]>>;
  getOrderDetail(providerBookingId: string): Promise<TravelProviderResult<TravelBooking>>;
}

export const UNCONFIGURED_TRAVEL_WARNING = '尚未配置实时酒店查询，当前没有真实房态、价格或预订结果。';
export const READ_ONLY_TRAVEL_WARNING = '当前只开放 H5 跳转模式的只读查询；锁价、预订、订单和取消需要闭环授权，尚未启用。';

const nowIso = () => new Date().toISOString();

const unavailable = <T>(provider: string, warning: string): TravelProviderResult<T> => ({
  ok: false,
  provider,
  live: false,
  warning,
  retrievedAt: nowIso(),
});

export class UnavailableTravelProvider implements TravelProvider {
  readonly providerName: string;
  readonly warning: string;

  constructor(providerName = 'unconfigured', warning = UNCONFIGURED_TRAVEL_WARNING) {
    this.providerName = providerName;
    this.warning = warning;
  }

  private failed<T>() {
    return unavailable<T>(this.providerName, this.warning);
  }

  searchHotels(_request: TravelSearchRequest) { return Promise.resolve(this.failed<TravelHotel[]>()); }
  getHotelSearchTags() { return Promise.resolve(this.failed<TravelSearchTag[]>()); }
  getHotelStaticInfo(_providerHotelId: string, _categories?: string[]) { return Promise.resolve(this.failed<TravelHotel>()); }
  checkAvailability(_providerHotelId: string, _request: TravelSearchRequest) { return Promise.resolve(this.failed<TravelRate[]>()); }
  confirmPrice(_providerRateId: string) { return Promise.resolve(this.failed<TravelRate>()); }
  createBooking(_providerRateId: string, _guest: Record<string, unknown>) { return Promise.resolve(this.failed<TravelBooking>()); }
  listOrders() { return Promise.resolve(this.failed<TravelBooking[]>()); }
  getOrderDetail(_providerBookingId: string) { return Promise.resolve(this.failed<TravelBooking>()); }
}

export type EnvReader = (name: string) => string | undefined;

/** Reads Supabase Edge Function / Node environment without importing either runtime. */
export function runtimeEnv(name: string): string | undefined {
  const deno = (globalThis as { Deno?: { env?: { get?: (key: string) => string | undefined } } }).Deno;
  if (deno?.env?.get) return deno.env.get(name);
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.[name];
}

const normalizedProvider = (env: EnvReader) => String(env('TRAVEL_PROVIDER') || '').trim().toLowerCase();

const explicitlyDisabled = (env: EnvReader) => {
  const value = String(env('TRAVEL_SEARCH_ENABLED') || '').trim().toLowerCase();
  return value === 'false' || value === '0' || value === 'off';
};

/**
 * True only when a provider and its runtime credential are actually present.
 * This is what exposes the read-only travel tools to the model.
 */
export function isTravelProviderConfigured(env: EnvReader = runtimeEnv): boolean {
  if (explicitlyDisabled(env)) return false;
  const provider = normalizedProvider(env);
  if (provider === 'rollinggo') return Boolean(String(env('ROLLINGGO_API_KEY') || '').trim());
  return false;
}

function cleanTimeout(value: string | undefined): number | undefined {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.min(60000, Math.max(2000, Math.trunc(parsed)));
}

/** Dida documents a QPS quota of 5. Keep our own client below that ceiling. */
function cleanQps(value: string | undefined): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 5;
  return Math.min(5, Math.max(0.1, parsed));
}

export function createTravelProvider(env: EnvReader = runtimeEnv): TravelProvider {
  const provider = normalizedProvider(env);
  if (!provider || provider === 'unconfigured') return new UnavailableTravelProvider();

  if (explicitlyDisabled(env)) {
    return new UnavailableTravelProvider(provider, '实时旅行查询暂未开启。');
  }

  if (provider === 'rollinggo') {
    const apiKey = String(env('ROLLINGGO_API_KEY') || '').trim().replace(/^Bearer\s+/i, '');
    if (!apiKey) {
      return new UnavailableTravelProvider('rollinggo', '实时旅行查询配置不完整，请联系管理员。');
    }
    return new RollingGoTravelProvider({
      apiKey,
      mcpUrl: env('ROLLINGGO_MCP_URL') || undefined,
      timeoutMs: cleanTimeout(env('ROLLINGGO_TIMEOUT_MS')),
      protocolVersion: env('ROLLINGGO_MCP_PROTOCOL_VERSION') || undefined,
      rateLimitQps: cleanQps(env('ROLLINGGO_QPS')),
    });
  }

  return new UnavailableTravelProvider(provider, '实时旅行查询配置不可用。');
}
