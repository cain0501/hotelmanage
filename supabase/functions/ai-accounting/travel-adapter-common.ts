/**
 * Shared parsing and normalization helpers for read-only travel adapters.
 * Supplier text is untrusted data: adapter code extracts typed fields only and
 * never follows instructions embedded in tool results.
 */
import type { McpToolCallResult } from './mcp-http-client.ts';
import { TravelProviderError } from './travel-errors.ts';

export type AdapterStatus = 'ok' | 'not_found' | 'needs_input' | 'error';
export type TravelOfferPriceKind = 'cash' | 'points' | 'perks' | 'reference_text';
export type TravelOfferPriceBasis =
  | 'channel_reference'
  | 'public_price'
  | 'net_estimate'
  | 'perks_rate'
  | 'points_award'
  | 'natural_language_reference'
  | 'identity_only'
  | 'unavailable'
  | 'unknown';

export type TravelOffer = {
  priceKind: TravelOfferPriceKind;
  currency?: string;
  pricePerNight?: number;
  totalPrice?: number;
  /** The supplier total is derived (nightly × nights), not a supplier-stated consecutive total. */
  totalIsEstimate?: boolean;
  priceBasis?: TravelOfferPriceBasis;
  /** Explicit internal commission information. Unknown must never become zero. */
  commissionKnown?: boolean;
  pretaxRoomTotal?: number;
  pretaxCurrency?: string;
  commissionAmount?: number;
  commissionCurrency?: string;
  commissionRatePercent?: number;
  commissionBasis?: string;
  /**
   * Internal FlyBest estimate rate. 8% for card-held/guarantee rows, 9% only
   * when the supplier explicitly shows the full amount is paid at booking.
   * Never a supplier-promised commission.
   */
  flyBestEstimateRate?: number;
  /** Supplier-stated net cost (legacy net-price fields; no commission assumption). */
  netTotalPrice?: number;
  netKnown?: boolean;
  /** Safe structured perks only (never commission or cancellation text). */
  perks?: string[];
  cancelDeadline?: string;
  cancelPenalty?: string;
  /** null explicitly means the source did not state the tax basis. */
  taxIncluded?: boolean | null;
  roomName?: string;
  roomNameEn?: string;
  /** Internal-only rate-plan name; never copied into customer-facing text. */
  ratePlanName?: string;
  bedType?: string;
  mealPlan?: string;
  /** Explicit meal/breakfast count from the supplier, when available. */
  mealAmount?: number;
  cancellationPolicy?: string;
  refundable?: boolean | null;
  pointsPerNight?: number;
  pointsTotal?: number;
  cashCopay?: number;
  awardType?: string;
  centsPerPoint?: number;
  lowestCash?: number;
  lowestCashCurrency?: string;
  /** Award program id (for example marriott/ihg/hyatt); never a live currency rate. */
  awardProgram?: string;
  /** Explicit additional cash fees for an award booking, when returned. */
  cashFees?: number;
  inventoryStatus?: 'known' | 'unknown';
  inventoryRemaining?: number | null;
  isOnRequest?: boolean | null;
  isSandbox?: boolean;
  priceNote?: string;
  /** Natural-language supplier answer (for example Ctrip Wendao); never treated as a structured rate. */
  referenceText?: string;
  hotelName?: string;
  providerHotelId?: string;
  /** Kept out of model prompts by the travel result sanitizer. */
  bookingUrl?: string;
  rawDetails?: Record<string, unknown>;
  /**
   * Round 10: stable identifier of the actual supplier row this offer was
   * parsed from. It is derived from the original row position + normalized
   * fields, never from price or room alone. Replaying the same sample keeps
   * the same id.
   */
  sourceRowId?: string;
  /** Original zero-based row/block index in the supplier response. */
  rawIndex?: number;
  /** Parsing outcome; only parsed offers may enter customer quotes. */
  parseStatus?: 'parsed' | 'pending' | 'unbookable' | 'unknown';
  /** Stable reasons for pending/unbookable/unknown rows. */
  parseReasons?: string[];
  /** Field-level evidence labels (for example taxIncluded=priceLine). */
  fieldBasis?: Record<string, string>;
};

export type AdapterResult<T = TravelOffer> = {
  channelId: string;
  status: AdapterStatus;
  offers: T[];
  message?: string;
  /** Safe diagnostic code only; never supplier message text. */
  errorCode?: string;
  retrievedAt: string;
  latencyMs: number;
  metadata?: Record<string, unknown>;
};

export type FlightItinerary = {
  title?: string;
  airline?: string;
  flightNumbers?: string[];
  origin?: string;
  destination?: string;
  departureTime?: string;
  arrivalTime?: string;
  returnDepartureTime?: string;
  returnArrivalTime?: string;
  durationSeconds?: number;
  durationText?: string;
  stops?: number | null;
  cabinClass?: string;
  baggage?: { personalItem?: number; cabinBag?: number; checkedBag?: number };
  price?: number;
  currency?: string;
  priceFormatted?: string;
  tripType?: string;
  bookingUrl?: string;
  priceNote?: string;
  rawDetails?: Record<string, unknown>;
};

export type ActivityOffer = {
  title: string;
  code?: string;
  fromPrice?: number;
  currency?: string;
  rating?: number;
  reviewCount?: number;
  durationMinutes?: number;
  durationText?: string;
  freeCancellation?: boolean;
  category?: string;
  productUrl?: string;
  thumbnail?: string;
  priceNote?: string;
  rawDetails?: Record<string, unknown>;
};

export type HotelIdentityMatch = {
  name: string;
  city?: string;
  country?: string;
  aid?: string;
  sabreCode?: string;
  chainCode?: string;
  hotelCode?: string;
  url?: string;
  matchedOn?: string[];
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const asString = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

export const asNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const cleaned = value.replace(/[,\s]/g, '');
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

export const asBoolean = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);

export const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
};

export const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
export const elapsed = (startedAt: number) => Math.max(0, Math.round(nowMs() - startedAt));

export function parseIsoDate(value: unknown): string | undefined {
  const text = asString(value);
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) return undefined;
  return text;
}

export function nightsBetween(checkIn: string, checkOut: string): number | null {
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const nights = Math.round((end - start) / 86400000);
  return nights > 0 ? nights : null;
}

export function toDdMmYyyy(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

const ENTITY_DECODE: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

export function cleanSupplierText(value: unknown, maxLength = 500): string | undefined {
  let text = asString(value);
  if (!text) return undefined;
  text = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|apos|#39);/gi, (_match, entity: string) => ENTITY_DECODE[entity.toLowerCase()] || ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, maxLength) : undefined;
}

export function safeHttpUrl(value: unknown): string | undefined {
  const text = asString(value);
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function parseLocalizedAmount(value: unknown): { amount?: number; currency?: string } {
  if (typeof value === 'number' && Number.isFinite(value)) return { amount: value };
  const text = asString(value);
  if (!text) return {};
  const currency = /\b(CNY|RMB|USD|EUR|GBP|HKD|JPY|SGD|THB)\b/i.test(text)
    ? text.match(/\b(CNY|RMB|USD|EUR|GBP|HKD|JPY|SGD|THB)\b/i)![1].toUpperCase().replace('RMB', 'CNY')
    : /[¥￥]/.test(text) ? 'CNY'
      : /\$/.test(text) ? 'USD'
        : /€/.test(text) ? 'EUR'
          : /£/.test(text) ? 'GBP'
            : undefined;
  const match = text.match(/-?\d[\d,]*(?:\.\d+)?/);
  if (!match) return { ...(currency ? { currency } : {}) };
  const amount = Number(match[0].replace(/,/g, ''));
  return Number.isFinite(amount) ? { amount, ...(currency ? { currency } : {}) } : {};
}

export function parseJsonText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  for (const candidate of [trimmed, fenced]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try a JSON slice below.
    }
  }
  const start = trimmed.search(/[{[]/);
  const last = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
  if (start >= 0 && last > start) {
    try {
      return JSON.parse(trimmed.slice(start, last + 1));
    } catch {
      // Not JSON.
    }
  }
  return undefined;
}

/**
 * Extract the typed result from an MCP tools/call response. Prefer
 * structuredContent; only parse text items when they contain actual JSON.
 * Errors are contractual failures, never treated as an empty price result.
 */
export function extractMcpJson(result: McpToolCallResult, label = '奢隐查询'): unknown {
  const textContent = (result.content || [])
    .filter(item => item && item.type === 'text' && typeof item.text === 'string')
    .map(item => String(item.text))
    .filter(Boolean);
  if (result.isError) {
    throw new TravelProviderError('TOOL_ERROR', `${label}工具返回错误`);
  }
  if (result.structuredContent !== undefined && result.structuredContent !== null) return result.structuredContent;
  for (const item of textContent) {
    const parsed = parseJsonText(item);
    if (parsed !== undefined) return parsed;
  }
  throw new TravelProviderError('INVALID_RESPONSE', `${label}没有返回结构化结果`);
}

export function assertBusinessSuccess(payload: unknown, label = '奢隐查询'): unknown {
  if (isRecord(payload)) {
    if (payload.success === false) throw new TravelProviderError('BUSINESS_ERROR', `${label}返回业务失败`);
    if (typeof payload.error === 'string' && payload.error.trim()) throw new TravelProviderError('BUSINESS_ERROR', `${label}返回错误`);
    if (isRecord(payload.error)) throw new TravelProviderError('BUSINESS_ERROR', `${label}返回错误`);
  }
  return payload;
}

function normalizeHotelName(value: string): string {
  return value.normalize('NFKC').toLowerCase()
    .replace(/[\s\-_·•.,，。()（）[\]【】'"/\\]/g, '');
}

export function hotelPropertyTypes(value: string): Set<string> {
  const text = value.normalize('NFKC').toLowerCase();
  const types = new Set<string>();
  if (/酒店|饭店|宾馆|旅馆|\bhotel\b|\binn\b|\bhostel\b/.test(text)) types.add('hotel');
  if (/府邸|公寓|公馆|\bresidence\b|\bresidences\b|\bapartment\b|\bapartments\b|\bmansion\b/.test(text)) types.add('residence');
  if (/度假村|\bresort\b/.test(text)) types.add('resort');
  if (/别墅|\bvilla\b/.test(text)) types.add('villa');
  return types;
}

/**
 * Conservative hotel-name matching. Unlike the previous implementation this
 * keeps semantic property-type words (hotel / residence / resort / villa).
 * "广州瑰丽府邸" and "广州瑰丽酒店" therefore never match.
 */
export function hotelNameMatchScore(query: string, candidate: string): number {
  const q = normalizeHotelName(query);
  const c = normalizeHotelName(candidate);
  if (!q || !c) return 0;
  const qTypes = hotelPropertyTypes(query);
  const cTypes = hotelPropertyTypes(candidate);
  if (qTypes.size && cTypes.size && !Array.from(qTypes).some(type => cTypes.has(type))) return 0;
  if (q === c) return 1;
  if (q.length >= 4 && (c.includes(q) || q.includes(c))) return 0.92;
  const qTokens = query.normalize('NFKC').toLowerCase().split(/[\s\-_/·,，、()（）]+/).filter(token => token.length >= 2);
  const cText = candidate.normalize('NFKC').toLowerCase();
  if (qTokens.length >= 2) {
    const hit = qTokens.filter(token => cText.includes(token)).length;
    const score = hit / qTokens.length;
    if (score >= 0.6) return 0.75 + Math.min(0.15, score * 0.15);
  }
  return 0;
}

/** All distinct non-empty names for a hotel: the user's query plus profile aliases. */
export function hotelNameCandidates(primary: string, aliases: string[] = []): string[] {
  const candidates: string[] = [];
  for (const raw of [primary, ...(Array.isArray(aliases) ? aliases : [])]) {
    const value = String(raw || '').trim();
    if (value && !candidates.includes(value)) candidates.push(value);
  }
  return candidates;
}

/** Best match score across the query and any verified profile aliases. */
export function bestHotelNameMatchScore(primary: string, candidate: string, aliases: string[] = []): number {
  return hotelNameCandidates(primary, aliases)
    .reduce((best, name) => Math.max(best, hotelNameMatchScore(name, candidate)), 0);
}

/**
 * International suppliers index Latin-script hotel names. When the user query
 * is Chinese and the hotel profile carries an English/alias name, query with
 * the alias while keeping the original name for identity checks and display.
 */
export function pickSupplierHotelName(primary: string, aliases: string[] = []): string {
  if (!/[\u3400-\u9fff]/.test(primary)) return primary;
  return hotelNameCandidates(primary, aliases).find(name =>
    /\p{Script=Latin}/u.test(name) && !/[\u3400-\u9fff]/.test(name)
  ) || primary;
}

export function cityNamesCompatible(queryCity: string | undefined, candidateCity: string | undefined): boolean {
  const q = asString(queryCity)?.normalize('NFKC').toLowerCase().replace(/[\s,，]+/g, '') || '';
  const c = asString(candidateCity)?.normalize('NFKC').toLowerCase().replace(/[\s,，]+/g, '') || '';
  if (!q || !c) return true;
  return q === c || q.includes(c) || c.includes(q);
}

export type HotelMatchDecision<T> =
  | { status: 'matched'; item: T; score: number; cityVerified: boolean }
  | { status: 'ambiguous'; candidates: T[]; score: number }
  | { status: 'none' };

/**
 * Pick a single hotel identity or refuse. A single returned result is not
 * trusted without a verified name (and city when both sides provide it).
 * Multiple equally good candidates require manual confirmation.
 */
export function decideHotelMatch<T>(
  items: T[],
  query: string,
  options: {
    city?: string;
    nameOf: (item: T) => string | undefined;
    cityOf?: (item: T) => string | undefined;
    idOf?: (item: T) => string | undefined;
    confirmedProviderId?: string;
    minimumScore?: number;
    /** Extra names (for example the English profile name) accepted as the same hotel. */
    alternateQueries?: string[];
  },
): HotelMatchDecision<T> {
  if (!Array.isArray(items) || !items.length) return { status: 'none' };
  const minimum = options.minimumScore ?? 0.9;
  const confirmedId = asString(options.confirmedProviderId);
  if (confirmedId && options.idOf) {
    const confirmed = items.filter(item => asString(options.idOf!(item)) === confirmedId);
    if (confirmed.length === 1) {
      const candidateCity = options.cityOf ? options.cityOf(confirmed[0]) : undefined;
      if (cityNamesCompatible(options.city, candidateCity)) {
        return { status: 'matched', item: confirmed[0], score: 1, cityVerified: Boolean(asString(candidateCity)) };
      }
    }
  }
  const scored: Array<{ item: T; score: number; cityVerified: boolean }> = [];
  for (const item of items) {
    const name = options.nameOf(item) || '';
    const score = bestHotelNameMatchScore(query, name, options.alternateQueries);
    if (score < minimum) continue;
    const candidateCity = options.cityOf ? options.cityOf(item) : undefined;
    if (asString(options.city) && asString(candidateCity) && !cityNamesCompatible(options.city, candidateCity)) continue;
    // City absent from a supplier result is not proof of a match. Accept that
    // only when the complete normalized name is identical.
    if (asString(options.city) && !asString(candidateCity) && score < 0.99) continue;
    scored.push({ item, score, cityVerified: Boolean(asString(options.city) && asString(candidateCity)) });
  }
  if (!scored.length) return { status: 'none' };
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  const second = scored[1];
  if (second && Math.abs(best.score - second.score) < 0.05) {
    return { status: 'ambiguous', candidates: scored.map(entry => entry.item), score: best.score };
  }
  return { status: 'matched', item: best.item, score: best.score, cityVerified: best.cityVerified };
}

export function pickBestHotelMatch<T>(items: T[], query: string, nameOf: (item: T) => string | undefined): { item: T; score: number } | null {
  let best: { item: T; score: number } | null = null;
  for (const item of items) {
    const name = nameOf(item) || '';
    const score = hotelNameMatchScore(query, name);
    if (score > 0 && (!best || score > best.score)) best = { item, score };
  }
  return best;
}

export function normalizeMealLabel(value: unknown): string | undefined {
  const raw = cleanSupplierText(value, 120);
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (/room\s*only|no\s*meal|无早|无早餐/.test(lower)) return '无早';
  if (/all\s*inclusive|全包/.test(lower)) return '全包';
  if (/half\s*board|halfboard|半食|半餐/.test(lower)) return '半食宿';
  if (/full\s*board|fullboard|全食|全餐/.test(lower)) return '全食宿';
  if (/breakfast|含早|早餐/.test(lower)) return raw;
  return raw;
}

export function normalizeBedLabel(value: unknown): string | undefined {
  return cleanSupplierText(value, 100);
}

export function failureResult<T>(channelId: string, startedAt: number, message: string, metadata?: Record<string, unknown>, errorCode?: string): AdapterResult<T> {
  return {
    channelId,
    status: 'error',
    offers: [],
    message: message.slice(0, 400),
    ...(errorCode ? { errorCode: String(errorCode).slice(0, 40) } : {}),
    retrievedAt: new Date().toISOString(),
    latencyMs: elapsed(startedAt),
    ...(metadata ? { metadata } : {}),
  };
}

export function notFoundResult<T>(channelId: string, startedAt: number, message: string, metadata?: Record<string, unknown>): AdapterResult<T> {
  return {
    channelId,
    status: 'not_found',
    offers: [],
    message: message.slice(0, 400),
    retrievedAt: new Date().toISOString(),
    latencyMs: elapsed(startedAt),
    ...(metadata ? { metadata } : {}),
  };
}

export function okResult<T>(channelId: string, startedAt: number, offers: T[], metadata?: Record<string, unknown>): AdapterResult<T> {
  return {
    channelId,
    status: offers.length ? 'ok' : 'not_found',
    offers,
    ...(offers.length ? {} : { message: '供应商未返回符合条件的报价' }),
    retrievedAt: new Date().toISOString(),
    latencyMs: elapsed(startedAt),
    ...(metadata ? { metadata } : {}),
  };
}

export function needsInputResult<T>(channelId: string, startedAt: number, message: string): AdapterResult<T> {
  return {
    channelId,
    status: 'needs_input',
    offers: [],
    message,
    retrievedAt: new Date().toISOString(),
    latencyMs: elapsed(startedAt),
  };
}
