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
import { loadStoredOAuthToken, resolveActiveOAuthToken } from './travel-channel-token-store.ts';
import type { StoredOAuthToken } from './travel-channel-token-store.ts';
import {
  elapsed,
  decideHotelMatch,
  cityNamesCompatible,
  failureResult,
  hotelNameCandidates,
  hotelNameMatchScore,
  isRecord,
  needsInputResult,
  nightsBetween,
  notFoundResult,
  nowMs,
  okResult,
  pickSupplierHotelName,
} from './travel-adapter-common.ts';
import type {
  ActivityOffer,
  AdapterResult,
  FlightItinerary,
  TravelOffer,
} from './travel-adapter-common.ts';
import {
  customerActivityPrice,
  flyBestEstimate,
  flyBestTextBase,
  customerFlightPrice,
  customerHotelTotal,
  customerTravelChannelLabel,
  customerTravelText,
  isCustomerTravelTextUnsafe,
  roundTravelMoney,
  stayMoneyViews,
  travelChannelCustomerReferenceEligible,
  travelChannelCustomerEligible,
  travelChannelInternalBasis,
} from './travel-pricing.ts';
import {
  normalizeTravelRoomText,
  travelBreakfastCount,
  travelCancellationClass,
  travelOfferBedClass,
  travelOfferBreakfastCount,
  travelOfferCancellationClass,
  travelOfferGroupKey,
  travelOfferMatchesKeyword,
  type TravelBedClass,
  type TravelCancellationClass,
} from './travel-room-match.ts';
import { travelOfferId, travelRowId } from './travel-identity.ts';
import { travelQueryCache } from './travel-query-cache.ts';
import type { TravelQueryCache } from './travel-query-cache.ts';
import { safeTravelDiagnostic, safeTravelHint, TravelProviderError } from './travel-errors.ts';
import {
  queryKiwiFlights,
  queryTrivagoHotel,
  queryViatorActivities,
} from './travel-keyless-providers.ts';
import {
  queryCtripWendao,
  queryDirectRateAward,
  queryFlyBestHotel,
} from './travel-keyed-providers.ts';
import type {
  CtripWendaoInput,
  DirectRateAwardInput,
  FlyBestHotelInput,
} from './travel-keyed-providers.ts';
import { convertCurrencyToCny, exchangeRateToCny } from '../_shared/currency.ts';
import type { ExchangeRateBook } from '../_shared/currency.ts';
import { loadCurrencyExchangeRates } from './exchange-rates.ts';
import {
  resolveSabreCodes,
  sabreCodesFromProfile,
  sabreCodeState,
  type SabreCodeResolution,
  type VerifiedFlyBestIdentity,
} from './travel-sabre-identity.ts';

export type TravelComparisonContext = {
  env?: EnvReader;
  /** Service-role query result; safe preference metadata only. */
  rows?: TravelChannelSettingRow[];
  /** Admin-managed CNY exchange-rate snapshot loaded once per request. */
  currencyRates?: ExchangeRateBook;
  /** OAuth grant loaded from the server-only token store. */
  flybestToken?: Pick<StoredOAuthToken, 'accessToken' | 'expiresAt'> | null;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  customerTravelView?: boolean;
  /**
   * Only the server may set this for a VIP customer. It is never copied from
   * a browser payload and never true for an ordinary customer account.
   */
  customerPointsView?: boolean;
  /** False when the admin preference table could not be read. Fail closed. */
  settingsReady?: boolean;
  settingsError?: string;
  /** Service-role client used only to refresh an OAuth token when FlyBest is actually selected. */
  oauthClient?: any;
  /** Admin diagnostic only: allow sandbox offers to be displayed with an explicit marker. */
  allowSandboxTest?: boolean;
  /** Confirmed local hotel profiles (optionally loaded by the caller). */
  confirmedHotelProfiles?: ConfirmedHotelProfile[];
  /** Profile selected for this request after name + city matching. */
  hotelProfile?: ConfirmedHotelProfile;
  /** Stable request/session identifiers used by incremental delivery. */
  requestId?: string;
  conversationId?: string | null;
  /** Called before/after each channel task; failures must not break pricing. */
  onProgress?: (event: HotelComparisonProgressEvent) => void | Promise<void>;
  /** Client/session cancellation: stop launching new channel tasks. */
  signal?: AbortSignal;
  /** Optional per-instance short cache; disabled unless a scope id is supplied. */
  cache?: {
    scopeId?: string;
    version?: string;
    ttlMs?: number;
    refreshChannels?: string[];
    store?: TravelQueryCache;
  };
  /** MyTour helper is callable only when its own channel preference is enabled. */
  mytourHelperAvailable?: boolean;
  /** Optional service-role telemetry sink. Failures never affect query results. */
  observe?: (observations: TravelChannelObservation[]) => Promise<void> | void;
  /**
   * Round 10 trusted callback. Called only after FlyBest was selected for this
   * query, its response verified (or explicitly invalidated) the Sabre pair,
   * and the caller confirmed retention permission. Offline replay and
   * simulations never install this callback.
   */
  onSabreIdentity?: (event: SabreIdentityEvent) => Promise<void> | void;
  /** Offline replay: adapter results supplied from a retained/redacted sample. */
  offlineReplay?: boolean;
  replayAdapterResults?: Record<string, AdapterResult<TravelOffer>>;
  /** Offline replay uses the exact saved effective channel configuration. */
  channelViews?: TravelChannelAdminView[];
  /** Deterministic opaque ids for repeatable replay results. */
  deterministicIdSalt?: string;
  /** Trace recorder for round 10 diagnostics; failures must never block pricing. */
  trace?: TravelComparisonTraceSink;
};

export type SabreIdentityEvent = {
  kind: 'verified' | 'invalid' | 'response_unverified' | 'conflict';
  identity?: VerifiedFlyBestIdentity;
  chainCode?: string;
  hotelCode?: string;
  explicitInvalid?: boolean;
  /** The old pair was explicitly invalid; this verified pair may replace it. */
  replacedInvalidOld?: boolean;
  reason?: string;
  query: {
    hotelName: string;
    hotelNameEn?: string;
    city?: string;
    country?: string;
  };
  aliases?: string[];
  traceId?: string;
  occurredAt: string;
};

export type TravelComparisonTraceSink = {
  readonly traceId?: string;
  record?: (kind: string, payload: Record<string, unknown>) => void | Promise<void>;
  channelSample?: (channelId: string, result: AdapterResult<TravelOffer>) => void | Promise<void>;
  offer?: (offer: Record<string, unknown>) => void | Promise<void>;
  modelReference?: (offerIds: string[]) => void | Promise<void>;
  channelResult?: (entry: Record<string, unknown>) => void;
  setQuery?: (query: Record<string, unknown>) => void;
  setConfig?: (config: Record<string, unknown>) => void;
  setDecision?: (decision: Record<string, unknown>) => void;
  markStatus?: (status: string, warning?: Record<string, unknown>) => void;
  complete?: (
    result?: HotelComparisonResult | null,
    extra?: { status?: string; warning?: Record<string, unknown>; elapsedMs?: number },
  ) => Promise<void> | void;
};

export type ConfirmedHotelProfile = {
  city?: string;
  hotelName: string;
  hotelNameEn?: string;
  providerId?: string;
  aliases?: string[];
  /** Verified codes used to avoid an extra identity lookup. */
  chainCode?: string;
  hotelCode?: string;
  sabreCode?: string;
  directrateHotelCode?: string;
  /** Loyalty program id (marriott/ihg/hyatt/hilton/...), only a lead unless eligibility is confirmed. */
  loyaltyProgram?: string;
  pointsEligibility?: 'confirmed' | 'not_applicable' | 'unknown';
  perksEligibility?: 'confirmed' | 'not_applicable' | 'unknown';
  eligibilityVerifiedAt?: string;
  profileVerifiedAt?: string;
  /** Round 10 identity verification metadata stored on this profile row. */
  matchKey?: string;
  countryCode?: string;
  sabreIdentityStatus?: 'unverified' | 'verified' | 'pending_confirmation' | 'suspended';
  sabreIdentitySource?: string;
  sabreIdentityAid?: string;
  sabreVerifiedAt?: string;
  sabreValidationNote?: string;
  sabreManualLock?: boolean;
  identityVersion?: number;
};

const normalizeEligibility = (value: unknown): 'confirmed' | 'not_applicable' | 'unknown' => {
  const text = String(value || '').trim().toLowerCase();
  return text === 'confirmed' || text === 'not_applicable' ? text : 'unknown';
};

/** Reuse either explicit chain/hotel fields or a profile's combined Sabre code. */
export function sabreCodesForProfile(profile: ConfirmedHotelProfile | undefined): { chainCode?: string; hotelCode?: string } {
  // Suspended or conflicting mappings must not be used for another paid
  // query until an administrator or a verified recovery resolves them.
  if (profile?.sabreIdentityStatus === 'suspended' || profile?.sabreIdentityStatus === 'pending_confirmation') return {};
  return sabreCodesFromProfile(profile);
}

export function sabreResolutionForProfile(profile: ConfirmedHotelProfile | undefined): SabreCodeResolution {
  const resolution = resolveSabreCodes(profile);
  if (profile?.sabreIdentityStatus === 'suspended') {
    return { ...resolution, state: 'invalid', reasons: ['identity_suspended'] };
  }
  if (profile?.sabreIdentityStatus === 'pending_confirmation') {
    return { ...resolution, state: 'conflict', reasons: ['identity_pending_confirmation'] };
  }
  return resolution;
}

export { sabreCodeState };

function firstNonEmpty(values: Array<string | undefined>): string | undefined {
  return values.map(value => String(value || '').trim()).find(Boolean) || undefined;
}

function uniqueField(values: Array<string | undefined>): string | undefined {
  const unique = Array.from(new Set(values.map(value => String(value || '').trim()).filter(Boolean)));
  return unique.length === 1 ? unique[0] : undefined;
}

function latestDate(values: Array<string | undefined>): string | undefined {
  return values.map(value => String(value || '').trim()).filter(Boolean).sort().at(-1);
}

/**
 * hotel_profiles is keyed by (user_id, match_key), so the same physical hotel
 * can appear once per saved alias (for example "广州瑰丽" and "广州瑰丽酒店").
 * Collapse those equivalent rows; never merge two different hotels or cities.
 */
function profileIdentityKey(profile: ConfirmedHotelProfile): string {
  const providerId = String(profile.providerId || '').trim();
  if (providerId) return `provider:${providerId}`;
  const city = String(profile.city || '').trim().toLowerCase();
  const name = String(profile.hotelNameEn || profile.hotelName || '').normalize('NFKC').toLowerCase();
  return `${city}|${name}`;
}

function mergedEligibility(
  profiles: ConfirmedHotelProfile[],
  field: 'pointsEligibility' | 'perksEligibility',
): 'confirmed' | 'not_applicable' | 'unknown' {
  const values = profiles.map(profile => profile[field] || 'unknown');
  // Alias rows describe one hotel. A confirmed value on any alias row is the
  // hotel-level verification; unknown rows are simply unfilled duplicates.
  if (values.includes('confirmed')) return 'confirmed';
  if (values.includes('not_applicable')) return 'not_applicable';
  return 'unknown';
}

function mergeConfirmedHotelProfiles(profiles: ConfirmedHotelProfile[]): ConfirmedHotelProfile {
  const first = profiles[0];
  const pointsEligibility = mergedEligibility(profiles, 'pointsEligibility');
  const perksEligibility = mergedEligibility(profiles, 'perksEligibility');
  const verifiedAt = latestDate(profiles.flatMap(profile => {
    const pointsConfirmed = pointsEligibility === 'confirmed' && profile.pointsEligibility === 'confirmed';
    const perksConfirmed = perksEligibility === 'confirmed' && profile.perksEligibility === 'confirmed';
    return pointsConfirmed || perksConfirmed ? [profile.eligibilityVerifiedAt] : [];
  })) || uniqueField(profiles.map(profile => profile.eligibilityVerifiedAt));
  return {
    city: firstNonEmpty(profiles.map(profile => profile.city)),
    hotelName: firstNonEmpty(profiles.map(profile => profile.hotelName)) || first.hotelName,
    hotelNameEn: firstNonEmpty(profiles.map(profile => profile.hotelNameEn)),
    // provider_id comes from the hotel catalogue (RollingGo); it identifies
    // the hotel for this duplicate check only and is never reused as another
    // supplier's own hotel id.
    providerId: uniqueField(profiles.map(profile => profile.providerId)),
    aliases: Array.from(new Set(profiles.flatMap(profile => profile.aliases || []).filter(Boolean))),
    chainCode: uniqueField(profiles.map(profile => profile.chainCode)),
    hotelCode: uniqueField(profiles.map(profile => profile.hotelCode)),
    sabreCode: uniqueField(profiles.map(profile => profile.sabreCode)),
    directrateHotelCode: uniqueField(profiles.map(profile => profile.directrateHotelCode)),
    loyaltyProgram: uniqueField(profiles.map(profile => profile.loyaltyProgram)),
    pointsEligibility,
    perksEligibility,
    eligibilityVerifiedAt: verifiedAt,
    profileVerifiedAt: latestDate(profiles.map(profile => profile.profileVerifiedAt)),
    matchKey: firstNonEmpty(profiles.map(profile => profile.matchKey)),
    countryCode: firstNonEmpty(profiles.map(profile => profile.countryCode)),
    sabreIdentityStatus: (() => {
      const statuses = profiles.map(profile => profile.sabreIdentityStatus).filter(Boolean);
      if (statuses.includes('suspended')) return 'suspended';
      if (statuses.includes('pending_confirmation')) return 'pending_confirmation';
      if (statuses.includes('verified')) return 'verified';
      return statuses.length ? 'unverified' : undefined;
    })(),
    sabreIdentitySource: firstNonEmpty(profiles.map(profile => profile.sabreIdentitySource)),
    sabreIdentityAid: uniqueField(profiles.map(profile => profile.sabreIdentityAid)),
    sabreVerifiedAt: latestDate(profiles.map(profile => profile.sabreVerifiedAt)),
    sabreValidationNote: uniqueField(profiles.map(profile => profile.sabreValidationNote)),
    sabreManualLock: profiles.some(profile => profile.sabreManualLock === true),
    identityVersion: Math.max(...profiles.map(profile => Number(profile.identityVersion) || 0)),
  };
}

export function findConfirmedHotelProfile(
  input: Pick<HotelComparisonRequest, 'hotelName' | 'city' | 'hotelNameEn' | 'country'>,
  profiles: ConfirmedHotelProfile[] | undefined,
): ConfirmedHotelProfile | undefined {
  if (!Array.isArray(profiles) || !profiles.length) return undefined;
  const queryNames = [input.hotelName, input.hotelNameEn].filter(Boolean) as string[];
  const matches = profiles.filter((profile) => {
    const names = [profile.hotelName, profile.hotelNameEn, ...(profile.aliases || [])].filter(Boolean) as string[];
    const nameMatched = queryNames.some(queryName => names.some(name => hotelNameMatchScore(queryName, name) >= 0.9));
    if (!nameMatched) return false;
    if (input.country && profile.countryCode
      && String(input.country).normalize('NFKC').toLowerCase() !== String(profile.countryCode).normalize('NFKC').toLowerCase()) {
      return false;
    }
    if (!input.city || !profile.city) return true;
    if (cityNamesCompatible(input.city, profile.city)) return true;
    // The supplier/tool may use an English city ("Guangzhou") while the
    // saved profile stores the Chinese city ("广州"). The verified profile
    // name itself ("Rosewood Guangzhou") carries the city when it matches the
    // English query city; this is not a fuzzy match across other cities.
    const queryCity = String(input.city).normalize('NFKC').toLowerCase().replace(/[\s,，]+/g, '');
    return Boolean(queryCity) && names.some(name =>
      name.normalize('NFKC').toLowerCase().replace(/[\s,，]+/g, '').includes(queryCity)
    );
  });
  if (!matches.length) return undefined;
  const identities = new Set(matches.map(profileIdentityKey));
  if (identities.size === 1) return mergeConfirmedHotelProfiles(matches);
  // Same-name different-city (or different-provider) hotels must never be
  // merged silently. When the identity stays unresolved, callers must ask
  // for a hotel choice rather than guessing.
  return undefined;
}

export type HotelComparisonRequest = {
  hotelName: string;
  /** Optional English/alias name supplied by the model for identity resolution. */
  hotelNameEn?: string;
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
  /** Explicitly excluded channels. Exclusions are never silently re-added. */
  excludeChannels?: string[];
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
  offer_id?: string;
  price_kind: 'cash' | 'points' | 'perks' | 'reference_text';
  currency?: string;
  price_per_night?: number;
  total_price?: number;
  price_per_room_per_night?: number;
  price_all_rooms_per_night?: number;
  price_basis?: string;
  total_is_estimate?: boolean;
  tax_included?: boolean | null;
  room_name?: string;
  rate_plan_name?: string;
  bed_type?: string;
  bed_class?: TravelBedClass;
  meal_plan?: string;
  breakfast_count?: number | null;
  cancel_policy?: string;
  refundable?: boolean | null;
  cancellation_class?: TravelCancellationClass;
  cancel_deadline?: string;
  cancel_penalty?: string;
  perks?: string[];
  points_per_night?: number;
  points_total?: number;
  cash_copay?: number;
  cash_fees?: number;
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
  /** Supplier-currency amount and admin-rate CNY reference; both are source facts. */
  exchange_rate_to_cny?: number;
  price_per_night_cny?: number;
  total_price_cny?: number;
  price_per_room_per_night_cny?: number;
  price_all_rooms_per_night_cny?: number;
  commission_known?: boolean;
  commission_estimate_percent?: number;
  commission_pretax_total?: number;
  commission_estimate?: number;
  commission_estimate_currency?: string;
  commission_estimate_note?: string;
  commission_amount?: number;
  commission_currency?: string;
  commission_amount_cny?: number;
  commission_estimate_cny?: number;
  commission_pretax_total_cny?: number;
  commission_rate_percent?: number;
  commission_basis?: string;
  net_total?: number;
  net_known?: boolean;
  points_value_per_10k?: number;
  points_value_currency?: string;
  points_benchmark_per_10k?: number;
  points_benchmark_currency?: string;
  points_advantage?: boolean | null;
  points_cash_total?: number;
  points_cash_currency?: string;
  points_copay?: number;
  points_fees?: number;
  points_program?: string;
  points_value_basis?: string;
  hotel_name?: string;
  is_customer_price?: boolean;
  /** Round 10 source-line trace fields (internal diagnostics only). */
  source_row_id?: string;
  raw_index?: number;
  parse_status?: string;
  parse_reasons?: string[];
};

export type HotelMatchSummary = {
  total_offers: number;
  matched_offers: number;
  returned_offers: number;
  room_type_count: number;
  matched_room_type_count: number;
  returned_room_count: number;
  truncated: boolean;
  keyword: string | null;
  keyword_matched: boolean | null;
  fallback_used: boolean;
  /** Round 10: 20 is a page size, never a permanent truncation ceiling. */
  page_size?: number;
  first_page_visible?: number;
  /** True only when the supplier explicitly reported that its own row cap cut the list. */
  upstream_truncated?: boolean;
};

export type HotelComparisonRow = {
  /** Stable within one result; opaque for customer results. */
  row_id?: string;
  /** Internal-only; omitted from customer results. */
  channel_id?: string;
  channel_label: string;
  status: ComparisonRowStatus;
  message: string;
  retrieved_at: string;
  latency_ms?: number;
  error_code?: string;
  offers: ComparisonOffer[];
  match_summary?: HotelMatchSummary;
  cache_hit?: boolean;
};

export type CustomerQuotePlan = {
  offer_id?: string;
  hotel_name: string;
  room_name: string;
  check_in: string;
  check_out: string;
  nights: number;
  rooms: number;
  currency: string;
  average_price: number;
  customer_total_price: number;
  customer_average_price: number;
  average_price_cny?: number;
  customer_total_price_cny?: number;
  customer_average_price_cny?: number;
  exchange_rate_to_cny?: number;
  meal_plan: string;
  cancel_policy: string;
  perks?: string[];
  retrieved_at: string;
  inventory_status: 'known' | 'unknown';
  inventory_remaining: number | null;
  is_on_request: boolean | null;
  price_nature: 'customer_reference';
  cost_basis_available: false;
  price_locked: true;
  channel_label: string;
};

export type ComparisonGroupOffer = {
  offer_id?: string;
  row_id?: string;
  channel_id?: string;
  channel_label: string;
  price_per_night: number;
  total_price?: number;
  price_per_room_per_night?: number;
  price_all_rooms_per_night?: number;
  room_name?: string;
  bed_type?: string;
  meal_plan?: string;
  cancel_policy?: string;
  tax_included?: boolean | null;
  inventory_status?: 'known' | 'unknown';
  price_basis?: string;
  flags?: string[];
};

export type ComparisonGroup = {
  basis: string;
  currency: string;
  lowest_price_per_night: number;
  lowest_total_price?: number;
  offers: ComparisonGroupOffer[];
};

export type ReferenceComparisonGroup = ComparisonGroup & {
  is_reference: true;
  not_strict_lowest: true;
  offers: Array<ComparisonGroupOffer & { flags: string[] }>;
};

export type HotelComparisonResult = {
  kind: 'hotel_channel_comparison';
  query: {
    hotel_name: string;
    hotel_name_en?: string;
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
    channels_mode?: 'default' | 'requested' | 'all';
    requested_channels?: string[];
    excluded_channels?: string[];
    directrate_chain?: string;
    directrate_hotel_code?: string;
    room_keyword: string | null;
  };
  retrieved_at: string;
  rows: HotelComparisonRow[];
  comparable_groups: ComparisonGroup[];
  reference_groups: ReferenceComparisonGroup[];
  planning?: {
    mode: 'default' | 'requested' | 'all';
    requested_channels: string[];
    hotel: {
      name: string;
      city?: string;
      provider_hotel_id?: string;
      chain_code?: string;
      hotel_code?: string;
      sabre_code?: string;
      loyalty_program?: string;
      points_eligibility: 'confirmed' | 'not_applicable' | 'unknown';
      perks_eligibility: 'confirmed' | 'not_applicable' | 'unknown';
      eligibility_verified_at?: string;
      profile_verified_at?: string;
      profile_source: 'hotel_profile' | 'none';
    };
    selected: Array<{
      channel_id: string;
      channel_label: string;
      role: HotelChannelRole;
      selection: HotelPlanSelection['selection'];
    }>;
    helpers: Array<{ channel_id: string; channel_label: string; role: 'helper' }>;
    skipped: HotelPlanSkipped[];
    cache?: { hits: string[]; misses: string[] };
  };
  /** Opaque safe query number; ordinary users may copy it without diagnostics access. */
  trace_id?: string;
  customer_pricing: boolean;
  customer_sanitized?: boolean;
  customer_quotes?: CustomerQuotePlan[];
  currency_conversion?: {
    base_currency: 'CNY';
    rates: Record<string, number>;
    source_updated_at: string | null;
    note: string;
  };
  read_only: true;
  notes: string[];
};

export type FlightComparisonRow = {
  channel_id?: string;
  channel_label: string;
  status: ComparisonRowStatus;
  message: string;
  retrieved_at: string;
  latency_ms?: number;
  error_code?: string;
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
    channels_mode?: 'default' | 'requested' | 'all';
    requested_channels?: string[];
  };
  retrieved_at: string;
  rows: FlightComparisonRow[];
  customer_pricing: boolean;
  customer_sanitized?: boolean;
  read_only: true;
  notes: string[];
};

export type ActivityComparisonRow = {
  channel_id?: string;
  channel_label: string;
  status: ComparisonRowStatus;
  message: string;
  retrieved_at: string;
  latency_ms?: number;
  error_code?: string;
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
    channels_mode?: 'default' | 'requested' | 'all';
    requested_channels?: string[];
  };
  retrieved_at: string;
  rows: ActivityComparisonRow[];
  customer_pricing: boolean;
  customer_sanitized?: boolean;
  read_only: true;
  notes: string[];
};

const CHANNEL_ALIASES: Record<string, string> = {
  rollinggo: 'rollinggo',
  dida: 'rollinggo',
  '道旅': 'rollinggo',
  '主渠道': 'rollinggo',
  '奢隐主渠道': 'rollinggo',
  '奢隐': 'rollinggo',
  'rollinggo道旅': 'rollinggo',
  trivago: 'trivago',
  '公开住宿价渠道一': 'trivago',
  '海外公开价': 'trivago',
  mytour: 'mytour',
  '权益价渠道一': 'mytour',
  svami: 'mytour',
  'mytour/svami': 'mytour',
  'svami/mytour': 'mytour',
  flybest: 'flybest',
  '权益价渠道二': 'flybest',
  '高端权益价': 'flybest',
  directrate: 'directrate',
  '积分渠道': 'directrate',
  '积分兑换': 'directrate',
  ctrip: 'ctrip',
  '独立授权渠道一': 'ctrip',
  wendao: 'ctrip',
  'ctrip-wendao': 'ctrip',
  '携程': 'ctrip',
  '携程问道': 'ctrip',
  '问道': 'ctrip',
  kiwi: 'kiwi',
  '机票渠道': 'kiwi',
  viator: 'viator',
  '活动渠道': 'viator',
};

/** Resolve a user/model channel name to the internal channel id. */
export function resolveTravelChannelId(value: unknown): string | null {
  const raw = String(value ?? '').trim().toLowerCase();
  return CHANNEL_ALIASES[raw] || null;
}

// Legacy supplier names are neutralized in stored/streamed text; they are no
// longer registered channels or callable adapters.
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
  if (view.state === 'unavailable') return '该渠道当前不可用，未发送查询。';
  if (view.state === 'not_implemented' || view.state === 'missing_interface') return '该渠道尚未完成接入，未发送查询。';
  return '该渠道当前不可用，未发送查询。';
}

function activePriceCapability(view: TravelChannelAdminView, kind: 'hotel' | 'flight' | 'activity'): boolean {
  if (kind === 'hotel') {
    return view.capabilities.some(capability => [
      'hotel_rates', 'hotel_public_price', 'hotel_award', 'hotel_perks', 'hotel_nl_reference',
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

/**
 * Brand families used only when neither the request nor a verified hotel
 * profile supplies the points group. The lists follow the 2026 Marriott
 * Bonvoy, IHG and World of Hyatt brand portfolios (English and common
 * localized names), and remain brand families rather than a hotel whitelist.
 *
 * Deliberate exclusions: Bulgari does not participate in Marriott Bonvoy
 * points, and Marriott's Sonder licensing agreement ended in 2026. An
 * explicit request chain or a verified profile still wins, and conflicting
 * brand matches return nothing so a paid points lookup is never guessed.
 */
const LOYALTY_BRAND_FAMILIES: Array<[string, RegExp]> = [
  ['marriott', new RegExp([
    String.raw`\bsheraton\b`,
    String.raw`\bst\.?\s*regis\b`,
    String.raw`\britz[- ]?carlton\b`,
    String.raw`\bwestin\b`,
    String.raw`\ble m[ée]ridien\b`,
    String.raw`\bmarriott\b`,
    String.raw`\bautograph collection\b`,
    String.raw`\btribute portfolio\b`,
    String.raw`\bdesign hotels\b`,
    String.raw`\brenaissance\b`,
    String.raw`(?:^|\|)\s*courtyard\b`,
    String.raw`\bfour points\b`,
    String.raw`\bgaylord\s+(?:hotels?|opryland|palms|texan|national|rockies|pacific|resort)\b`,
    String.raw`\bspring ?hill suites\b`,
    String.raw`\bfairfield\s+(?:inn|by\s+marriott)\b`,
    String.raw`\bresidence inn\b`,
    String.raw`\btowne ?place suites\b`,
    String.raw`\bac hotels?\b`,
    String.raw`\baloft\b`,
    String.raw`(?:(?:^|\|)\s*element\b|\belement hotels?\b)`,
    String.raw`\bdelta hotels?\b`,
    String.raw`\bmoxy\b`,
    String.raw`\bluxury collection\b`,
    String.raw`\bedition\b`,
    String.raw`(?:^|\|)\s*(?:the\s+)?w\s+`,
    String.raw`\bw\s+hotels?\b`,
    String.raw`\bw\s*酒店`,
    String.raw`\bstudio ?res\b`,
    String.raw`\bprotea\b`,
    String.raw`\bcity express\b`,
    String.raw`\bmgm collection\b`,
    String.raw`\bpostcard cabins\b`,
    String.raw`\btrailborn\b`,
    String.raw`\boutdoor collection\b`,
    String.raw`喜来登|万豪|瑞吉|丽思卡尔顿|威斯汀|艾美|万丽|万怡|万枫|源宿|臻品之选|德尔塔|傲途格|豪华精选|艾迪逊|雅乐轩|春丘套房|福朋|AC酒店|W酒店`,
    String.raw`盖洛德(?:酒店|国家|奥普里兰|棕榈|德克萨斯|落基山|太平洋)`,
  ].join('|'), 'i')],
  ['hilton', /hilton|waldorf astoria|conrad|canopy by hilton|curio collection|tapestry collection|doubletree|embassy suites|homewood suites|home2 suites|tru by hilton|signia by hilton|lxr hotels|希尔顿|华尔道夫|康莱德|嘉悦里|逸林|欢朋|格芮|安泊|启缤|惠庭/i],
  ['hyatt', new RegExp([
    String.raw`\bhyatt\b`,
    String.raw`\bandaz\b`,
    String.raw`\balila\b`,
    String.raw`\bmiraval\b`,
    String.raw`\bziva\b`,
    String.raw`\bzilara\b`,
    String.raw`\bthompson\b`,
    String.raw`\bdream\b`,
    String.raw`\bdreams\b`,
    String.raw`\bthe standard\b`,
    String.raw`\bstandardx\b`,
    String.raw`\bbreathless\b`,
    String.raw`\bjdv\b`,
    String.raw`\bjoie de vivre\b`,
    String.raw`\bbunkhouse\b`,
    String.raw`\bme and all\b`,
    String.raw`\bsecrets\b`,
    String.raw`\bzo[eë]try\b`,
    String.raw`\balua\b`,
    String.raw`\baluasoul\b`,
    String.raw`\baluasun\b`,
    String.raw`\bsunscape\b`,
    String.raw`\bimpression by secrets\b`,
    String.raw`(?:^|\|)\s*impression\b`,
    String.raw`\bunbound collection\b`,
    String.raw`\burcove\b`,
    String.raw`凯悦|柏悦|君悦|安达仕|阿丽拉|逸扉|桐森`,
  ].join('|'), 'i')],
  ['ihg', new RegExp([
    String.raw`\bintercontinental\b`,
    String.raw`\bkimpton\b`,
    String.raw`\bhotel indigo\b`,
    String.raw`\bcrowne plaza\b`,
    String.raw`\bholiday inn\b`,
    String.raw`\bstaybridge suites?\b`,
    String.raw`\bcandlewood suites?\b`,
    String.raw`\beven hotels?\b`,
    String.raw`\bavid hotels?\b`,
    String.raw`\bvignette collection\b`,
    String.raw`\bgarner hotels?\b`,
    String.raw`\bsix senses\b`,
    String.raw`\bvoco\b`,
    String.raw`\bnoted collection\b`,
    String.raw`\bhualuxe\b`,
    String.raw`\batwell suites?\b`,
    String.raw`\biberostar\b`,
    String.raw`(?:^|\|)\s*(?:the\s+)?regent\b(?!\s+(?:street|st\.?|road|rd\.?|avenue|ave\.?|square|sq\.?|place|pl\.?|park|way|lane|ln\.?)\b)`,
    String.raw`\bregent hotels?\b`,
    String.raw`\bregent resorts?\b`,
    String.raw`(?:^|\|)\s*ruby\b(?!\s+(?:street|st\.?|road|rd\.?|avenue|ave\.?|square|sq\.?|place|pl\.?|park|way|lane|ln\.?)\b)`,
    String.raw`\bruby hotels?\b`,
    String.raw`\bruby resorts?\b`,
    String.raw`\bruby\s*酒店`,
    String.raw`洲际|英迪格|金普顿|洲至奢选|皇冠假日|智选假日|假日酒店|华邑|逸衡|丽晶|六善|佳阁|筑格|瑰宝酒店|伊贝罗斯塔|驻桥套房|烛木套房|avid酒店`,
  ].join('|'), 'i')],
];

export function inferLoyaltyChainFromHotelNames(names: Array<string | undefined>): string {
  const haystack = names
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' | ')
    .normalize('NFKC')
    .toLowerCase();
  if (!haystack) return '';
  const matched = LOYALTY_BRAND_FAMILIES
    .filter(([, pattern]) => pattern.test(haystack))
    .map(([chain]) => chain);
  return matched.length === 1 ? matched[0] : '';
}

function loyaltyNamesForHotel(
  input: Pick<HotelComparisonRequest, 'hotelName' | 'hotelNameEn'>,
  profile?: ConfirmedHotelProfile,
): Array<string | undefined> {
  return [
    input.hotelName,
    input.hotelNameEn,
    profile?.hotelName,
    profile?.hotelNameEn,
    ...(profile?.aliases || []),
  ];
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
  // Unknown names are always an invalid explicit scope, including a mixed
  // ["all", "bogus"] list. Never let an unknown value silently widen the query
  // to every channel.
  if (unknown.length) return { mode: 'requested', requested: requestedIds, selected: [], unknown };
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

export type HotelChannelRole = 'cash' | 'benefits' | 'points' | 'helper';
export type HotelPlanSelection = {
  view: TravelChannelAdminView;
  role: HotelChannelRole;
  selection: 'default_cash' | 'eligible_benefits' | 'eligible_points' | 'explicit_request' | 'all_eligible';
};
export type HotelPlanSkipped = {
  channel_id: string;
  channel_label: string;
  role: HotelChannelRole;
  reason_code: string;
  reason: string;
};
export type HotelChannelPlan = {
  mode: 'default' | 'requested' | 'all';
  requested: string[];
  selected: HotelPlanSelection[];
  helpers: TravelChannelAdminView[];
  skipped: HotelPlanSkipped[];
  profile?: ConfirmedHotelProfile;
  eligibility: { points: 'confirmed' | 'not_applicable' | 'unknown'; benefits: 'confirmed' | 'not_applicable' | 'unknown' };
};

export type CustomerHotelPlanView = {
  mode: 'default' | 'requested' | 'all';
  selected: Array<{ channel_label: string; role: HotelChannelRole }>;
};

export type HotelComparisonProgressEvent =
  | {
      type: 'query_started';
      query: HotelComparisonResult['query'];
      plan: HotelComparisonResult['planning'] | CustomerHotelPlanView;
      customer_pricing: boolean;
    }
  | {
      type: 'channel_started';
      row_id: string;
          channel_id?: string;
          channel_label: string;
          role: HotelChannelRole;
        }
  | { type: 'channel_result'; row_id: string; row: HotelComparisonRow };

function hotelChannelRole(view: TravelChannelAdminView): HotelChannelRole | null {
  if (view.isHelper || view.capabilities.includes('hotel_identity')) return 'helper';
  if (view.capabilities.includes('hotel_perks')) return 'benefits';
  if (view.capabilities.includes('hotel_award')) return 'points';
  if (view.capabilities.some(capability => ['hotel_rates', 'hotel_public_price', 'hotel_nl_reference'].includes(capability))) return 'cash';
  return null;
}

function viewStateReasonCode(view: TravelChannelAdminView): string {
  if (view.state === 'disabled' || !view.enabled) return 'disabled';
  if (view.state === 'missing_authorization') return 'missing_authorization';
  if (view.state === 'missing_credentials') return 'missing_credentials';
  if (view.state === 'unavailable') return 'unavailable';
  if (view.state === 'not_implemented') return 'not_implemented';
  if (view.state === 'missing_interface') return 'missing_interface';
  return 'unavailable';
}

const planSkipReason = (code: string, view: TravelChannelAdminView, role: HotelChannelRole, customerView: boolean): string => {
  if (code === 'eligibility_unknown') {
    return role === 'points'
      ? '酒店资料未确认积分资格，未盲查 Directrate。'
      : '酒店资料未确认权益资格，未盲查 FlyBest。';
  }
  if (code === 'eligibility_not_applicable') {
    return role === 'points' ? '酒店资料已确认不适用积分兑换。' : '酒店资料已确认不适用权益价。';
  }
  if (code === 'not_requested') {
    return view.id === 'ctrip' ? '携程问道默认不自动补查，未点名时不发送查询。' : '未点名该渠道，默认查询未自动加入。';
  }
  if (code === 'explicitly_excluded') return '用户明确排除该渠道，本次未发送查询，默认策略也不会补回。';
  if (code === 'not_default') return '该渠道非默认参与，本次未点名。';
  if (code === 'missing_points_chain') return '缺少可核实的酒店集团，未查询积分渠道。';
  if (code === 'missing_points_code') return '缺少已验证的 Directrate 酒店代码，未查询积分渠道。';
  if (code === 'unsupported_conditions') return '该渠道当前不支持本次儿童或间数条件，未发送查询。';
  if (code === 'helper_not_needed') return '当前无需辅助核实酒店身份或 Sabre 编码。';
  if (code === 'customer_hidden') return '普通用户不可见且不调用积分兑换。';
  return customerView ? '该渠道当前不可用或未返回对客报价。' : (view.reason || '该渠道当前不可用，未发送查询。');
};

/**
 * Shared planning rule for the model tool gate and the execution endpoint.
 * Cash channels are selected by the existing enabled/default/requested/all
 * contract. Benefits and points are selected by verified hotel eligibility
 * (or an explicit user request), never merely because an admin left them
 * enabled. Unknown eligibility never triggers a paid lookup.
 */
export function planHotelComparisonChannels(
  views: TravelChannelAdminView[],
  input: Pick<HotelComparisonRequest, 'hotelName' | 'hotelNameEn' | 'city' | 'channels' | 'excludeChannels' | 'children' | 'childAges' | 'rooms' | 'directrateChain' | 'directrateHotelCode'>,
  options: { customerView?: boolean; customerPointsView?: boolean; profile?: ConfirmedHotelProfile } = {},
): { unknown: string[]; plan: HotelChannelPlan } {
  const customerView = options.customerView === true;
  const customerPointsView = options.customerPointsView === true;
  const base = selectChannelsForKind(views, 'hotel', input.channels);
  const baseSelected = new Set(base.selected.map(view => view.id));
  const requestedSet = new Set(base.requested);
  const profile = options.profile;
  const eligibility = {
    points: profile?.pointsEligibility || 'unknown' as const,
    benefits: profile?.perksEligibility || 'unknown' as const,
  };
  const selected: HotelPlanSelection[] = [];
  const skipped: HotelPlanSkipped[] = [];
  const selectedIds = new Set<string>();
  const addSelected = (view: TravelChannelAdminView, role: HotelChannelRole, selection: HotelPlanSelection['selection']) => {
    if (selectedIds.has(view.id)) return;
    selectedIds.add(view.id);
    selected.push({ view, role, selection });
  };
  const addSkipped = (view: TravelChannelAdminView, role: HotelChannelRole, reasonCode: string, reason = '') => {
    if (selectedIds.has(view.id)) return;
    if (skipped.some(item => item.channel_id === view.id)) return;
    skipped.push({
      channel_id: view.id,
      channel_label: view.label,
      role,
      reason_code: reasonCode,
      reason: reason || planSkipReason(reasonCode, view, role, customerView),
    });
  };
  const mode = base.mode;
  const flyBestSupported = !(Number(input.children || 0) > 0 || (input.childAges?.length || 0) > 0 || Number(input.rooms || 1) > 1);
  const excludedIds = new Set<string>();
  for (const raw of normalizeRequestedChannels(input.excludeChannels)) {
    const id = CHANNEL_ALIASES[raw];
    if (id) excludedIds.add(id);
  }
  const inferredChain = inferLoyaltyChainFromHotelNames(loyaltyNamesForHotel(input, profile));
  const pointsChain = String(input.directrateChain || profile?.loyaltyProgram || inferredChain || '').trim();

  for (const view of views) {
    const role = hotelChannelRole(view);
    if (!role || role === 'helper') continue;
    const isRequested = mode === 'requested' && requestedSet.has(view.id);
    const isSelectedByBase = baseSelected.has(view.id);
    const callable = view.enabled && view.state === 'available';
    if (excludedIds.has(view.id)) {
      addSkipped(view, role, 'explicitly_excluded');
      continue;
    }

    if (role === 'cash') {
      // Ctrip is a natural-language reference, never an automatic default.
      // Customers may request it explicitly; internal defaults keep their
      // existing admin-opted-in behavior.
      if (view.id === 'ctrip' && customerView && !isRequested) {
        addSkipped(view, role, 'not_requested');
        continue;
      }
      if (isSelectedByBase) {
        const selectionName: HotelPlanSelection['selection'] = mode === 'requested'
          ? 'explicit_request'
          : mode === 'all' ? 'all_eligible' : 'default_cash';
        addSelected(view, role, selectionName);
      } else {
        const code = !callable ? viewStateReasonCode(view)
          : mode === 'default' ? (view.id === 'ctrip' ? 'not_requested' : 'not_default')
            : 'not_requested';
        addSkipped(view, role, code);
      }
      continue;
    }

    if (role === 'benefits') {
      if (mode === 'requested' && !isRequested) {
        addSkipped(view, role, 'not_requested');
        continue;
      }
      if (!callable) {
        if (isRequested) addSelected(view, role, 'explicit_request');
        else addSkipped(view, role, viewStateReasonCode(view));
        continue;
      }
      if (isRequested) {
        if (eligibility.benefits === 'not_applicable') addSkipped(view, role, 'eligibility_not_applicable');
        else addSelected(view, role, 'explicit_request');
        continue;
      }
      if (!flyBestSupported) {
        addSkipped(view, role, 'unsupported_conditions');
        continue;
      }
      if (eligibility.benefits === 'not_applicable') {
        addSkipped(view, role, 'eligibility_not_applicable');
        continue;
      }
      // Owner policy: ordinary customers may query the enabled/default
      // benefits channel too. Customer output is still rebuilt through the
      // explicit allow-list (perks only, FlyBest price unchanged, no
      // commission/cost/internal ids). An explicit not_applicable flag wins.
      if (mode === 'default' && !view.isDefault) {
        addSkipped(view, role, 'not_default');
        continue;
      }
      addSelected(view, role, mode === 'all' ? 'all_eligible' : 'eligible_benefits');
      continue;
    }

    if (role === 'points') {
      if (customerView && !customerPointsView) {
        addSkipped(view, role, 'customer_hidden');
        continue;
      }
      if (mode === 'requested' && !isRequested) {
        addSkipped(view, role, 'not_requested');
        continue;
      }
      if (!callable) {
        if (isRequested) addSelected(view, role, 'explicit_request');
        else addSkipped(view, role, viewStateReasonCode(view));
        continue;
      }
      if (eligibility.points === 'not_applicable') {
        addSkipped(view, role, 'eligibility_not_applicable');
        continue;
      }
      if (isRequested) {
        if (!pointsChain) addSkipped(view, role, 'missing_points_chain');
        else addSelected(view, role, 'explicit_request');
        continue;
      }
      if (mode === 'default' && !view.isDefault) {
        addSkipped(view, role, 'not_default');
        continue;
      }
      if (!pointsChain) {
        addSkipped(view, role, 'missing_points_chain');
        continue;
      }
      addSelected(view, role, mode === 'all' ? 'all_eligible' : 'eligible_points');
    }
  }

  const helpers: TravelChannelAdminView[] = [];
  const helperView = views.find(view => hotelChannelRole(view) === 'helper');
  const flyBestSelected = selectedIds.has('flybest');
  const sabreCodes = sabreCodesForProfile(profile);
  const verifiedSabre = Boolean(sabreCodes.chainCode && sabreCodes.hotelCode);
  if (helperView) {
    if (excludedIds.has(helperView.id)) {
      addSkipped(helperView, 'helper', 'explicitly_excluded');
    } else if (flyBestSelected && !verifiedSabre) {
      if (helperView.enabled && helperView.state === 'available') helpers.push(helperView);
      else addSkipped(helperView, 'helper', viewStateReasonCode(helperView));
    } else {
      addSkipped(helperView, 'helper', 'helper_not_needed');
    }
  }

  return {
    unknown: base.unknown,
    plan: { mode, requested: base.requested, selected, helpers, skipped, profile, eligibility },
  };
}

/**
 * RollingGo's legacy read-only tools can be chosen explicitly by the model
 * whenever that single channel is enabled and callable. "Default" is a query
 * planning preference, not a tool-permission boundary.
 */
export function legacyHotelChannelAvailable(views: TravelChannelAdminView[]): boolean {
  const view = views.find(item => item.id === 'rollinggo');
  return Boolean(
    view
    && view.enabled
    && view.state === 'available'
    && !view.isHelper
    && activePriceCapability(view, 'hotel'),
  );
}

export function legacyDefaultHotelChannelAvailable(views: TravelChannelAdminView[]): boolean {
  const view = views.find(item => item.id === 'rollinggo');
  return Boolean(view?.isDefault && legacyHotelChannelAvailable(views));
}

export function buildHotelPlanningView(
  plan: HotelChannelPlan,
  input: Pick<HotelComparisonRequest, 'hotelName' | 'city'>,
  cache: { hits: string[]; misses: string[] } = { hits: [], misses: plan.selected.map(item => item.view.id) },
): NonNullable<HotelComparisonResult['planning']> {
  const profile = plan.profile;
  return {
    mode: plan.mode,
    requested_channels: plan.requested,
    hotel: {
      name: input.hotelName,
      ...(input.city ? { city: input.city } : {}),
      ...(profile?.providerId ? { provider_hotel_id: profile.providerId } : {}),
      ...(profile?.chainCode ? { chain_code: profile.chainCode } : {}),
      ...(profile?.hotelCode ? { hotel_code: profile.hotelCode } : {}),
      ...(profile?.sabreCode ? { sabre_code: profile.sabreCode } : {}),
      ...(profile?.loyaltyProgram ? { loyalty_program: profile.loyaltyProgram } : {}),
      points_eligibility: plan.eligibility.points,
      perks_eligibility: plan.eligibility.benefits,
      ...(profile?.eligibilityVerifiedAt ? { eligibility_verified_at: profile.eligibilityVerifiedAt } : {}),
      ...(profile?.profileVerifiedAt ? { profile_verified_at: profile.profileVerifiedAt } : {}),
      profile_source: profile ? 'hotel_profile' : 'none',
    },
    selected: plan.selected.map(item => ({
      channel_id: item.view.id,
      channel_label: item.view.label,
      role: item.role,
      selection: item.selection,
    })),
    helpers: plan.helpers.map(view => ({ channel_id: view.id, channel_label: view.label, role: 'helper' as const })),
    skipped: plan.skipped,
    cache,
  };
}

export function customerHotelPlanView(
  plan: HotelChannelPlan,
  options: { customerPointsView?: boolean } = {},
): CustomerHotelPlanView {
  const allowPoints = options.customerPointsView === true;
  return {
    mode: plan.mode,
    selected: plan.selected.flatMap(item => {
      const label = customerTravelChannelLabel(item.view.id, item.view.label, { allowPoints });
      return label ? [{ channel_label: label, role: item.role }] : [];
    }),
  };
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
  const cancellationClass = travelCancellationClass(value);
  if (cancellationClass === 'non_refundable') return false;
  if (cancellationClass === 'free_cancel' || cancellationClass === 'conditional') return true;
  return null;
}

function extractCancelDeadline(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const iso = value.match(/\b(20\d{2}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2})(?::\d{2})?(Z|[+-]\d{2}:?\d{2})?)?/);
  if (iso) {
    const timezone = iso[3] ? iso[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2') : '';
    return `${iso[1]}${iso[2] ? `T${iso[2]}${timezone}` : ''}`;
  }
  const md = value.match(/\b(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](20\d{2}))?\b/);
  if (md) return md[3] ? `${md[3]}-${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}` : `${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}`;
  return undefined;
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
    totalIsEstimate: true,
    priceBasis: 'channel_reference',
    // RollingGo returns a reference nightly rate without a tax-basis field.
    // An unknown basis must never be reported as tax-included.
    taxIncluded: null,
    roomName: rate.roomName,
    bedType: rate.bedTypeDescription,
    mealPlan: rate.mealPlan,
    mealAmount: rate.mealAmount,
    cancellationPolicy: rate.cancellationPolicy,
    cancelDeadline: extractCancelDeadline(rate.cancellationPolicy),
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
  options: { apiKey: string; env: EnvReader; fetchImpl?: typeof fetch; now?: () => Date; nights: number; rooms: number; hotelNameAliases?: string[] },
): Promise<AdapterResult<TravelOffer>> {
  const startedAt = nowMs();
  if (!options.apiKey) return failureResult('rollinggo', startedAt, '缺少服务端 ROLLINGGO_API_KEY');
  if (Math.trunc(Number(input.adults) || 2) > 10) {
    return needsInputResult(
      'rollinggo',
      startedAt,
      '主渠道每间房仅支持 1-10 位成人，未减少人数或继续查询；请调整每间成人数或选择其他渠道。',
    );
  }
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
    const aliases = hotelNameCandidates(input.hotelName, [
      input.hotelNameEn || '',
      ...(options.hotelNameAliases || []),
    ].filter(Boolean));
    const preferredSearchName = pickSupplierHotelName(input.hotelName, aliases);
    const searchNames = hotelNameCandidates(preferredSearchName, aliases);
    const baseSearchRequest: TravelSearchRequest = {
      destination: preferredSearchName,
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
    let matched: { hotel: TravelHotel; score: number; searchName: string } | null = null;
    let lastWarning = '';
    let searched = false;
    let ambiguousHotels: TravelHotel[] = [];
    let unmatchedHotels: TravelHotel[] = [];
    // Use the effective Latin alias first when the model supplied one. Only
    // fall back to a second alias after an actual miss; never issue an extra
    // supplier request merely because a bilingual name was present.
    for (const searchName of searchNames) {
      const searchRequest: TravelSearchRequest = { ...baseSearchRequest, destination: searchName };
      const search = await provider.searchHotels(searchRequest);
      if (!search.ok) {
        lastWarning = search.warning || '主渠道酒店搜索失败';
        continue;
      }
      searched = true;
      const hotels = search.data || [];
      const identity = decideHotelMatch(hotels, input.hotelName, {
        city: input.city,
        nameOf: item => {
          const names = [item.name, item.nameEn].filter((name): name is string => Boolean(name));
          return names.find(name =>
            hotelNameMatchScore(input.hotelName, name) >= 0.9
            || aliases.some(alias => hotelNameMatchScore(alias, name) >= 0.9)
          ) || names[0] || '';
        },
        cityOf: item => item.city,
        minimumScore: 0.9,
        alternateQueries: aliases,
      });
      if (identity.status === 'matched') {
        matched = { hotel: identity.item, score: identity.score, searchName };
        break;
      }
      if (identity.status === 'ambiguous') {
        ambiguousHotels = identity.candidates;
        continue;
      }
      if (hotels.length) unmatchedHotels = hotels;
    }
    if (!matched) {
      if (!searched && lastWarning) return failureResult('rollinggo', startedAt, lastWarning);
      if (ambiguousHotels.length) {
        return needsInputResult('rollinggo', startedAt, '主渠道返回多家相近酒店，需人工确认具体酒店后再查询。');
      }
      const candidates = (ambiguousHotels.length ? ambiguousHotels : unmatchedHotels).slice(0, 5).map(item => item.name);
      return notFoundResult('rollinggo', startedAt, candidates.length
        ? `主渠道返回 ${candidates.length} 家候选酒店，但未匹配到目标酒店`
        : '主渠道未返回目标酒店', { candidates });
    }
    const hotel = matched.hotel;
    const rates = await provider.checkAvailability(hotel.providerHotelId, {
      ...baseSearchRequest,
      destination: matched.searchName,
    });
    if (!rates.ok) return failureResult('rollinggo', startedAt, rates.warning || '主渠道房型查询失败');
    const offers = (rates.data || [])
      .filter(rate => rate.amount > 0)
      .map(rate => mapRollingGoRate(rate, hotel, options.nights, options.rooms))
      .sort((a, b) => (a.pricePerNight || Infinity) - (b.pricePerNight || Infinity));
    return okResult('rollinggo', startedAt, offers, {
      selected_hotel_name: hotel.name,
      provider_hotel_id: hotel.providerHotelId,
      match_score: matched.score,
      search_name: matched.searchName,
    });
  } catch (error) {
    return failureResult('rollinggo', startedAt, safeTravelHint('主渠道', error), undefined, safeTravelDiagnostic(error));
  }
}

function mealComparableKey(value: string | undefined, breakfast: number | null): string | null {
  if (!value) return null;
  if (/(无早|不含早|room\s*only|no\s*meal|breakfast\s*not\s*included)/i.test(value)) return 'room_only';
  if (/(全包|all\s*inclusive)/i.test(value)) return 'all_inclusive';
  if (/(半食|half\s*board)/i.test(value)) return 'half_board';
  if (/(全食|full\s*board)/i.test(value)) return 'full_board';
  // Breakfast count is resolved by the shared matcher (mealAmount + meal plan
  // + rate-plan name) at the call site, not by a second parser here.
  if (/(早餐|breakfast|含早|双早|单早)/i.test(value)) {
    return breakfast === null ? null : `breakfast_${breakfast}`;
  }
  return null;
}

/**
 * Compatibility export: delegate to the single shared breakfast parser so
 * legacy callers and the comparison path cannot disagree.
 */
export function breakfastCount(value: string | undefined): number | null {
  return travelBreakfastCount(undefined, value);
}

function normalizeRoomComparable(value: string | undefined): string | null {
  if (!value) return null;
  const normalized = value.normalize('NFKC').toLowerCase().replace(/[\s\-_/·•.,，。()（）[\]【】]/g, '');
  return normalized.length >= 2 ? normalized : null;
}

function neutralizeOfferNote(offer: TravelOffer, label: string): string | undefined {
  return neutralized(offer.priceNote, label);
}

function safePerksForCustomer(perks: string[] | undefined): string[] | undefined {
  if (!Array.isArray(perks) || !perks.length) return undefined;
  const safe = perks
    .map(item => String(item || '').trim().slice(0, 120))
    .filter(Boolean)
    .filter(item => !isCustomerTravelTextUnsafe(item));
  return safe.length ? Array.from(new Set(safe)).slice(0, 12) : undefined;
}

function safeCustomerText(value: string | undefined): string | undefined {
  const text = String(value || '').trim();
  if (!text) return undefined;
  if (/commission|佣金|返佣|返利|抽成|净价|成本|profit|margin/i.test(text)) return undefined;
  return text.slice(0, 240);
}

/**
 * Ctrip Wendao is a natural-language reference, never a structured offer.
 * Remove other suppliers' brands and all internal cost/commission wording; a
 * short safe summary may be shown to a customer only when they explicitly
 * requested that channel. The channel itself is labelled by channel_label.
 */
function customerCtripReferenceText(value: string | undefined): string {
  const fallback = '自然语言参考摘要请以携程页面为准。';
  const masked = String(value || '')
    .replace(/RollingGo|道旅|Trivago|Skiplagged|LiteAPI|Nuitée|Nuitee|FlyBest|Directrate|MyTour|SVAMI|飞猪|去哪儿|美团|同程|艺龙|马蜂窝|驴妈妈|Trip\.com|TripAdvisor|Priceline|Kayak|Skyscanner|Hotelscombined|Hotels\.com|Agoda|Booking\.com|Expedia/gi, '其他渠道')
    .replace(/携程问道|携程/g, '__R8_CUSTOMER_TRIP__');
  const safe = customerTravelText(masked, fallback, { allowPercent: true });
  return safe === fallback ? fallback : safe.replace(/__R8_CUSTOMER_TRIP__/g, '携程');
}

const POINTS_BENCHMARK_PER_10K: Record<string, number> = {
  marriott: 410,
  ihg: 330,
  hyatt: 1000,
  hilton: 250,
};

function pointsValuation(offer: TravelOffer): Partial<ComparisonOffer> {
  if (offer.priceKind !== 'points') return {};
  const cash = offer.lowestCash;
  const copay = offer.cashCopay;
  const fees = offer.cashFees;
  const points = offer.pointsTotal;
  const currency = offer.lowestCashCurrency || offer.currency;
  if (![cash, copay, fees, points].every(value => typeof value === 'number' && Number.isFinite(value))
      || !currency || (points as number) <= 0) return {};
  const netCash = (cash as number) - (copay as number) - (fees as number);
  if (!(netCash > 0)) return {};
  const value = roundTravelMoney(netCash / (points as number) * 10000);
  const program = String(offer.awardProgram || '').trim().toLowerCase();
  const benchmark = POINTS_BENCHMARK_PER_10K[program];
  return {
    points_value_per_10k: value,
    points_value_currency: currency,
    points_cash_total: cash as number,
    points_cash_currency: currency,
    points_copay: copay as number,
    points_fees: fees as number,
    ...(program ? { points_program: program } : {}),
    points_value_basis: 'same_condition_cash_minus_copay_and_fees',
    ...(benchmark !== undefined && currency === 'CNY'
      ? {
          points_benchmark_per_10k: benchmark,
          points_benchmark_currency: 'CNY',
          points_advantage: value > benchmark,
        }
      : {}),
  };
}

/**
 * Build the internal Offer row from the adapter's typed offer. This is the
 * only place internal price bases, commission, points and supplier reference
 * text enter the comparison payload.
 */
export function buildInternalHotelOffer(
  offer: TravelOffer,
  channelId: string,
  nights: number,
  rooms: number,
  label: string,
  idSalt = '',
): ComparisonOffer | null {
  // FlyBest can return ordinary public (BAR/public) rows alongside advisor
  // partner rows. A public row must be labelled 公开价 internally, not 权益价.
  const basis = channelId === 'flybest' && offer.priceKind === 'cash'
    ? 'public_price'
    : travelChannelInternalBasis(channelId, 'hotel');
  const textBase = channelId === 'flybest' && offer.priceKind === 'reference_text'
    ? flyBestTextBase(offer.referenceText || '') : undefined;
  const rawEstimateBase = offer.pretaxRoomTotal ?? textBase?.amount;
  const rawEstimateCurrency = offer.pretaxCurrency ?? textBase?.currency;
  // The pre-tax room total must be the same offer and the same currency as the
  // quoted room price. A foreign-currency base is not converted or paired with
  // a differently denominated offer; the percentage stays, the amount waits
  // for a verified base.
  const estimateBaseMatchesCurrency = typeof rawEstimateBase === 'number'
    && Number.isFinite(rawEstimateBase)
    && rawEstimateBase > 0
    && Boolean(rawEstimateCurrency)
    && Boolean(offer.currency)
    && rawEstimateCurrency === offer.currency;
  const estimateBase = estimateBaseMatchesCurrency ? rawEstimateBase : undefined;
  const estimateCurrency = estimateBaseMatchesCurrency ? rawEstimateCurrency : undefined;
  const currencyMismatch = Boolean(
    rawEstimateBase !== undefined
    && rawEstimateCurrency
    && offer.currency
    && rawEstimateCurrency !== offer.currency,
  );
  const estimate: {
    commission_estimate_percent?: number;
    commission_pretax_total?: number;
    commission_estimate?: number;
    commission_estimate_currency?: string;
  } = channelId === 'flybest' && offer.commissionKnown !== true
    ? flyBestEstimate(estimateBase, estimateCurrency, offer.flyBestEstimateRate === 9 ? 9 : 8)
    : {};
  const estimateRate = offer.flyBestEstimateRate === 9 ? 9 : 8;
  const estimateWithNote = Object.keys(estimate).length
    ? {
        ...estimate,
        commission_estimate_note: estimate.commission_pretax_total !== undefined
          ? `预计佣金按全程税前房费 ${estimate.commission_estimate_currency || estimateCurrency} ${estimate.commission_pretax_total} × ${estimateRate}% 预估${estimateRate === 9 ? '（全款/预订时付清）' : ''}，不是平台承诺或已到账。`
          : currencyMismatch
            ? `税前房费币种与报价币种不一致，按税前房费 × ${estimateRate}% 预估，待核税前房费`
            : `按税前房费 × ${estimateRate}% 预估，待核税前房费${estimateRate === 9 ? '（全款/预订时付清）' : ''}`,
      }
    : {};
  const offerId = travelOfferId(channelId, offer, idSalt);
  const diagnosticFields = {
    ...(offer.sourceRowId ? { source_row_id: offer.sourceRowId } : {}),
    ...(typeof offer.rawIndex === 'number' ? { raw_index: offer.rawIndex } : {}),
    ...(offer.parseStatus ? { parse_status: offer.parseStatus } : {}),
    ...(offer.parseReasons?.length ? { parse_reasons: offer.parseReasons } : {}),
  };
  const bedClass = travelOfferBedClass(offer);
  // FlyBest sometimes returns a text summary instead of structured rates.
  // Its explicit meal wording (for example "含双人早餐") is still useful for
  // the meal filter; parse only the meal phrase, never the price or room text.
  const breakfastCount = offer.priceKind === 'reference_text'
    ? (travelOfferBreakfastCount(offer) ?? travelBreakfastCount(undefined, offer.referenceText))
    : travelOfferBreakfastCount(offer);
  const cancellationClass = travelOfferCancellationClass(offer);
  if (offer.priceKind === 'points') {
    return {
      offer_id: offerId,
      price_kind: 'points',
      currency: offer.currency,
      price_basis: basis,
      room_name: offer.roomName,
      ...(offer.ratePlanName ? { rate_plan_name: offer.ratePlanName } : {}),
      bed_type: offer.bedType,
      bed_class: bedClass,
      meal_plan: offer.mealPlan,
      breakfast_count: breakfastCount,
      cancel_policy: offer.cancellationPolicy,
      refundable: offer.refundable ?? null,
      cancellation_class: cancellationClass,
      points_per_night: offer.pointsPerNight,
      points_total: offer.pointsTotal,
      cash_copay: offer.cashCopay,
      award_type: offer.awardType,
      cents_per_point: offer.centsPerPoint,
      lowest_cash: offer.lowestCash,
      lowest_cash_currency: offer.lowestCashCurrency,
      ...(offer.awardProgram ? { points_program: offer.awardProgram } : {}),
      ...pointsValuation(offer),
      inventory_status: offer.inventoryStatus || 'unknown',
      inventory_remaining: offer.inventoryRemaining ?? null,
      is_on_request: offer.isOnRequest ?? null,
      price_note: neutralizeOfferNote(offer, label),
      hotel_name: offer.hotelName,
      ...diagnosticFields,
    };
  }
  if (offer.priceKind === 'reference_text') {
    return {
      offer_id: offerId,
      price_kind: 'reference_text',
      ...estimateWithNote,
      currency: offer.currency,
      price_basis: basis,
      room_name: offer.roomName,
      ...(offer.ratePlanName ? { rate_plan_name: offer.ratePlanName } : {}),
      bed_type: offer.bedType,
      bed_class: bedClass,
      meal_plan: offer.mealPlan,
      breakfast_count: breakfastCount,
      refundable: offer.refundable ?? null,
      cancellation_class: cancellationClass,
      inventory_status: 'unknown',
      is_on_request: offer.isOnRequest ?? null,
      price_note: neutralizeOfferNote(offer, label),
      reference_text: offer.referenceText ? neutralized(offer.referenceText, label) : undefined,
      hotel_name: offer.hotelName,
      ...diagnosticFields,
    };
  }
  const internalTotal: number | undefined = offer.totalPrice;
  const views = internalTotal !== undefined && Number.isFinite(internalTotal) && internalTotal > 0
    ? stayMoneyViews(internalTotal, nights, rooms)
    : null;
  return {
    offer_id: offerId,
    price_kind: offer.priceKind,
    currency: offer.currency,
    price_basis: basis,
    price_per_night: views?.roomNightPrice ?? offer.pricePerNight,
    total_price: views?.totalPrice,
    price_per_room_per_night: views?.roomNightPrice,
    price_all_rooms_per_night: views?.allRoomsNightPrice,
    total_is_estimate: offer.totalIsEstimate === true,
    tax_included: offer.taxIncluded ?? null,
    room_name: offer.roomName || offer.ratePlanName || '房型名称未返回',
    ...(offer.ratePlanName ? { rate_plan_name: offer.ratePlanName } : {}),
    bed_type: offer.bedType,
    bed_class: bedClass,
    meal_plan: offer.mealPlan,
    breakfast_count: breakfastCount,
    cancel_policy: offer.cancellationPolicy,
    cancel_deadline: offer.cancelDeadline,
    cancel_penalty: offer.cancelPenalty,
    refundable: offer.refundable ?? null,
    cancellation_class: cancellationClass,
    perks: offer.perks,
    inventory_status: offer.inventoryStatus || 'unknown',
    inventory_remaining: offer.inventoryRemaining ?? null,
    is_on_request: offer.isOnRequest ?? null,
    is_sandbox: offer.isSandbox === true,
    ...estimateWithNote,
    price_note: neutralizeOfferNote(offer, label),
    ...(offer.netTotalPrice !== undefined ? { net_total: offer.netTotalPrice } : {}),
    ...(offer.netKnown !== undefined ? { net_known: offer.netKnown } : {}),
    ...(offer.commissionKnown !== undefined ? { commission_known: offer.commissionKnown } : {}),
    ...(offer.commissionAmount !== undefined ? { commission_amount: offer.commissionAmount } : {}),
    ...(offer.commissionCurrency !== undefined ? { commission_currency: offer.commissionCurrency } : {}),
    ...(offer.commissionRatePercent !== undefined ? { commission_rate_percent: offer.commissionRatePercent } : {}),
    ...(offer.commissionBasis !== undefined ? { commission_basis: offer.commissionBasis } : {}),
    hotel_name: offer.hotelName,
    ...diagnosticFields,
  };
}

/**
 * Rebuild the customer-visible offer from an explicit allow-list. Nested
 * supplier text, internal ids, cost, points valuations, sandbox states and
 * booking links cannot pass through. The one explicit exception is the
 * server-calculated FlyBest estimated commission for a VIP customer; ordinary
 * customers and staff-generated cash quotes never receive it.
 */
export function buildCustomerHotelOffer(
  offer: TravelOffer,
  channelId: string,
  nights: number,
  rooms: number,
  idSalt = '',
  options: { allowPoints?: boolean; allowCommission?: boolean } = {},
): ComparisonOffer | null {
  if (channelId === 'ctrip' && offer.priceKind === 'reference_text') {
    if (offer.isSandbox === true) return null;
    return {
      offer_id: travelOfferId(channelId, offer, idSalt),
      price_kind: 'reference_text',
      currency: offer.currency || undefined,
      reference_text: customerCtripReferenceText(offer.referenceText),
      room_name: '自然语言参考',
      tax_included: offer.taxIncluded ?? null,
      refundable: offer.refundable ?? null,
      inventory_status: 'unknown',
      inventory_remaining: null,
      is_on_request: offer.isOnRequest ?? null,
      hotel_name: offer.hotelName,
      price_note: '自然语言参考摘要；不是结构化可订报价，精确条件以携程页面为准。',
      is_customer_price: true,
    };
  }
  if (!travelChannelCustomerEligible(channelId, 'hotel', { allowPoints: options.allowPoints })) return null;
  if (offer.priceKind === 'points') {
    // VIP customers may see the award rate itself, but never the internal
    // valuation (cents/point, lowest cash comparison, benchmark or advantage).
    if (options.allowPoints !== true || channelId !== 'directrate') return null;
    if (offer.isSandbox === true) return null;
    const positivePoints = (value: number | undefined): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
    const pointsPerNight = positivePoints(offer.pointsPerNight);
    const pointsTotal = positivePoints(offer.pointsTotal);
    if (pointsPerNight === undefined && pointsTotal === undefined) return null;
    const nonNegativeMoney = (value: number | undefined): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
    const cashCopay = nonNegativeMoney(offer.cashCopay);
    const cashFees = nonNegativeMoney(offer.cashFees);
    const program = String(offer.awardProgram || '').trim().toLowerCase();
    return {
      offer_id: travelOfferId(channelId, offer, idSalt),
      price_kind: 'points',
      ...(offer.currency && /^[A-Z]{3}$/i.test(offer.currency) ? { currency: offer.currency.toUpperCase() } : {}),
      room_name: customerTravelText(offer.roomName, '房型信息待核实'),
      ...(offer.bedType ? { bed_type: customerTravelText(offer.bedType, '床型待核实') } : {}),
      bed_class: travelOfferBedClass(offer),
      ...(offer.mealPlan ? { meal_plan: customerTravelText(offer.mealPlan, '餐食以确认单为准') } : {}),
      breakfast_count: travelOfferBreakfastCount(offer),
      ...(offer.cancellationPolicy
        ? { cancel_policy: customerTravelText(offer.cancellationPolicy, '取消条款以确认单为准', { allowPercent: true }) }
        : {}),
      refundable: offer.refundable ?? null,
      cancellation_class: travelOfferCancellationClass(offer),
      ...(pointsPerNight !== undefined ? { points_per_night: pointsPerNight } : {}),
      ...(pointsTotal !== undefined ? { points_total: pointsTotal } : {}),
      ...(cashCopay !== undefined ? { cash_copay: cashCopay } : {}),
      ...(cashFees !== undefined ? { cash_fees: cashFees } : {}),
      ...(/^(marriott|ihg|hyatt|hilton)$/.test(program) ? { points_program: program } : {}),
      tax_included: offer.taxIncluded ?? null,
      inventory_status: offer.inventoryStatus === 'known' ? 'known' : 'unknown',
      inventory_remaining: offer.inventoryStatus === 'known' && Number.isInteger(offer.inventoryRemaining)
        ? offer.inventoryRemaining
        : null,
      is_on_request: offer.isOnRequest ?? null,
      hotel_name: offer.hotelName,
      price_note: '积分房库存、房型和取消条款以酒店集团确认为准；仅展示积分及可能的现金补款。',
      is_customer_price: true,
    };
  }
  // FlyBest's customer channel is the advisor benefit channel. Public/BAR rows
  // returned beside a partner rate must never be presented as 权益价 to a
  // customer; they stay internal-only comparison data.
  if (channelId === 'flybest' && offer.priceKind !== 'perks') return null;
  if (offer.priceKind !== 'cash' && offer.priceKind !== 'perks') return null;
  if (offer.isSandbox === true) return null;
  if (offer.parseStatus === 'pending' || offer.parseStatus === 'unknown' || offer.parseStatus === 'unbookable') return null;
  if (!offer.currency) return null;
  const total = customerHotelTotal(channelId, {
    totalPrice: offer.totalPrice,
    netTotalPrice: offer.netTotalPrice,
    netKnown: offer.netKnown,
    currency: offer.currency,
  });
  if (total === null) return null;
  const views = stayMoneyViews(total, nights, rooms);
  // VIP customers may see the FlyBest estimated commission that the internal
  // view already calculates. Ordinary customers never receive these fields,
  // and staff-generated cash customer quotes keep them off as well.
  let vipCommission: Partial<ComparisonOffer> = {};
  if (channelId === 'flybest' && offer.priceKind === 'perks' && options.allowCommission === true && offer.commissionKnown !== true) {
    const rawEstimateBase = offer.pretaxRoomTotal;
    const rawEstimateCurrency = offer.pretaxCurrency;
    const estimateBaseMatchesCurrency = typeof rawEstimateBase === 'number'
      && Number.isFinite(rawEstimateBase)
      && rawEstimateBase > 0
      && Boolean(rawEstimateCurrency)
      && Boolean(offer.currency)
      && rawEstimateCurrency === offer.currency;
    const estimateBase = estimateBaseMatchesCurrency ? rawEstimateBase : undefined;
    const estimateCurrency = estimateBaseMatchesCurrency ? rawEstimateCurrency : undefined;
    const currencyMismatch = Boolean(
      rawEstimateBase !== undefined
      && rawEstimateCurrency
      && offer.currency
      && rawEstimateCurrency !== offer.currency,
    );
    const estimateRate = offer.flyBestEstimateRate === 9 ? 9 : 8;
    const estimate = flyBestEstimate(estimateBase, estimateCurrency, estimateRate);
    vipCommission = {
      ...estimate,
      commission_estimate_note: estimate.commission_pretax_total !== undefined
        ? `预计佣金按全程税前房费 ${estimate.commission_estimate_currency || estimateCurrency} ${estimate.commission_pretax_total} × ${estimateRate}% 预估${estimateRate === 9 ? '（全款/预订时付清）' : ''}，不是平台承诺或已到账。`
        : currencyMismatch
          ? `税前房费币种与报价币种不一致，按税前房费 × ${estimateRate}% 预估，待核税前房费`
          : `按税前房费 × ${estimateRate}% 预估，待核税前房费${estimateRate === 9 ? '（全款/预订时付清）' : ''}`,
    };
  }
  return {
    offer_id: travelOfferId(channelId, offer, idSalt),
    price_kind: offer.priceKind,
    currency: offer.currency,
    price_per_night: views.roomNightPrice,
    total_price: views.totalPrice,
    price_per_room_per_night: views.roomNightPrice,
    price_all_rooms_per_night: views.allRoomsNightPrice,
    tax_included: offer.taxIncluded ?? null,
    room_name: customerTravelText(offer.roomName, '房型信息待核实'),
    bed_type: offer.bedType ? customerTravelText(offer.bedType, '床型待核实') : undefined,
    bed_class: travelOfferBedClass(offer),
    meal_plan: offer.mealPlan ? customerTravelText(offer.mealPlan, '餐食以确认单为准') : undefined,
    breakfast_count: travelOfferBreakfastCount(offer),
    cancel_policy: offer.cancellationPolicy ? customerTravelText(offer.cancellationPolicy, '取消条款以确认单为准', { allowPercent: true }) : undefined,
    cancel_deadline: offer.cancelDeadline,
    refundable: offer.refundable ?? null,
    cancellation_class: travelOfferCancellationClass(offer),
    perks: safePerksForCustomer(offer.perks),
    inventory_status: offer.inventoryStatus === 'known' ? 'known' : 'unknown',
    inventory_remaining: offer.inventoryStatus === 'known' && Number.isInteger(offer.inventoryRemaining)
      ? offer.inventoryRemaining
      : null,
    is_on_request: offer.isOnRequest ?? null,
    ...vipCommission,
    hotel_name: offer.hotelName,
    price_note: '对客参考价，最终以奢隐确认为准；不含订单、GMV 或收款含义。',
    is_customer_price: true,
  };
}

export function customerRowMessage(status: ComparisonRowStatus, hadOffers = false): string {
  if (status === 'not_found') return '该渠道未返回符合条件的报价。';
  if (status === 'needs_input') return '该渠道需要补充查询条件，当前未返回对客报价。';
  if (status === 'ok') return '';
  if (hadOffers) return '该渠道当前报价待核价，暂不提供对客价格。';
  return '该渠道当前不可用或未返回对客报价。';
}

/**
 * Add a CNY reference without changing the supplier-currency quote. The
 * conversion is computed from the system rate table, never from a hard-coded
 * or supplier-proposed exchange rate.
 */
export function attachCnyReferenceToOffer(offer: ComparisonOffer, book: ExchangeRateBook | undefined): ComparisonOffer {
  if (!book?.schemaReady || !offer.currency || offer.currency === 'CNY') return offer;
  const rate = exchangeRateToCny(offer.currency, book.rates);
  if (rate === null) return offer;
  const cny = (amount: number | undefined, currency = offer.currency) => convertCurrencyToCny(amount, currency, book.rates);
  const pricePerNightCny = cny(offer.price_per_night);
  const totalPriceCny = cny(offer.total_price);
  const roomNightCny = cny(offer.price_per_room_per_night);
  const allRoomsNightCny = cny(offer.price_all_rooms_per_night);
  const commissionEstimateCny = cny(offer.commission_estimate, offer.commission_estimate_currency || offer.currency);
  const commissionPretaxCny = cny(offer.commission_pretax_total, offer.commission_estimate_currency || offer.currency);
  const commissionAmountCny = cny(offer.commission_amount, offer.commission_currency || offer.currency);
  return {
    ...offer,
    exchange_rate_to_cny: rate,
    ...(pricePerNightCny !== null ? { price_per_night_cny: pricePerNightCny } : {}),
    ...(totalPriceCny !== null ? { total_price_cny: totalPriceCny } : {}),
    ...(roomNightCny !== null ? { price_per_room_per_night_cny: roomNightCny } : {}),
    ...(allRoomsNightCny !== null ? { price_all_rooms_per_night_cny: allRoomsNightCny } : {}),
    ...(commissionEstimateCny !== null ? { commission_estimate_cny: commissionEstimateCny } : {}),
    ...(commissionPretaxCny !== null ? { commission_pretax_total_cny: commissionPretaxCny } : {}),
    ...(commissionAmountCny !== null ? { commission_amount_cny: commissionAmountCny } : {}),
  };
}

export function attachCnyReferenceToCustomerQuote(quote: CustomerQuotePlan, book: ExchangeRateBook | undefined): CustomerQuotePlan {
  if (!book?.schemaReady || !quote.currency || quote.currency === 'CNY') return quote;
  const rate = exchangeRateToCny(quote.currency, book.rates);
  if (rate === null) return quote;
  const averagePriceCny = convertCurrencyToCny(quote.average_price, quote.currency, book.rates);
  const customerTotalCny = convertCurrencyToCny(quote.customer_total_price, quote.currency, book.rates);
  const customerAverageCny = convertCurrencyToCny(quote.customer_average_price, quote.currency, book.rates);
  return {
    ...quote,
    exchange_rate_to_cny: rate,
    ...(averagePriceCny !== null ? { average_price_cny: averagePriceCny } : {}),
    ...(customerTotalCny !== null ? { customer_total_price_cny: customerTotalCny } : {}),
    ...(customerAverageCny !== null ? { customer_average_price_cny: customerAverageCny } : {}),
  };
}

function selectedViewResultMessage(view: TravelChannelAdminView, kind: 'hotel' | 'flight' | 'activity'): string {
  if (!activePriceCapability(view, kind)) return '该渠道不提供本服务，未查询。';
  if (!isViewCallable(view)) return desiredAvailabilityMessage(view);
  return '';
}

const HOTEL_OFFER_PAGE_SIZE = 20;
const HOTEL_FIRST_PAGE_OFFERS = 5;

function emptyMatchSummary(keyword: string | undefined): HotelMatchSummary {
  const rawKeyword = String(keyword || '').trim();
  return {
    total_offers: 0,
    matched_offers: 0,
    returned_offers: 0,
    room_type_count: 0,
    matched_room_type_count: 0,
    returned_room_count: 0,
    truncated: false,
    keyword: rawKeyword || null,
    keyword_matched: null,
    fallback_used: false,
  };
}

const offerPriceForKey = (offer: TravelOffer): number => {
  if (typeof offer.totalPrice === 'number' && Number.isFinite(offer.totalPrice)) return offer.totalPrice;
  if (typeof offer.pricePerNight === 'number' && Number.isFinite(offer.pricePerNight)) return offer.pricePerNight;
  return Number.POSITIVE_INFINITY;
};

const offerRoomKey = (offer: TravelOffer): string =>
  normalizeTravelRoomText(offer.roomName) || '未知房型';

/**
 * Match and group one channel's returned offers before any display limit is
 * applied. The old code truncated RollingGo to eight raw plans before the
 * keyword filter, which made matching double-bedroom villas disappear behind
 * cheaper unrelated rooms. Keyword matching now precedes grouping, grouping
 * keeps the lowest plan for each condition class, and only the final display
 * list is capped. Raw/matched/returned counts remain available to the UI.
 */
function summarizeHotelOffers(
  result: AdapterResult<TravelOffer>,
  keyword: string | undefined,
): { result: AdapterResult<TravelOffer>; stats: HotelMatchSummary; allOffers: TravelOffer[] } {
  const rawKeyword = String(keyword || '').trim();
  const raw = Array.isArray(result.offers) ? result.offers : [];
  const matched = rawKeyword
    ? raw.filter(offer => offer.priceKind !== 'reference_text' && travelOfferMatchesKeyword(offer, rawKeyword))
    : raw;
  // An empty/error response is not a keyword miss. Do not tell the user that
  // all returned plans were kept when there were none to begin with.
  const hasRaw = raw.length > 0;
  const keywordMatched = rawKeyword ? (hasRaw ? matched.length > 0 : null) : null;
  const fallbackUsed = Boolean(rawKeyword && hasRaw && matched.length === 0);
  const selected = fallbackUsed ? raw : matched;

  // Keep every original row. Similar rows are grouped for presentation and
  // strict comparison separately; grouping must not delete a distinct plan.
  const grouped: TravelOffer[] = [...selected];
  grouped.sort((a, b) => offerPriceForKey(a) - offerPriceForKey(b));
  // Round 10: keep every role-visible proposal. Five is the first-screen
  // preview and twenty is a page size; neither is a permanent truncation.
  const shown = grouped;

  const rawRooms = new Set(raw.map(offerRoomKey));
  const matchedRooms = new Set(selected.map(offerRoomKey));
  const returnedRooms = new Set(shown.map(offerRoomKey));
  const stats: HotelMatchSummary = {
    total_offers: raw.length,
    matched_offers: rawKeyword ? (keywordMatched ? matched.length : 0) : raw.length,
    returned_offers: shown.length,
    room_type_count: rawRooms.size,
    matched_room_type_count: rawKeyword ? (keywordMatched ? matchedRooms.size : 0) : rawRooms.size,
    returned_room_count: returnedRooms.size,
    truncated: false,
    keyword: rawKeyword || null,
    keyword_matched: keywordMatched,
    fallback_used: fallbackUsed,
    page_size: HOTEL_OFFER_PAGE_SIZE,
    first_page_visible: Math.min(HOTEL_FIRST_PAGE_OFFERS, shown.length),
    ...(result.metadata?.upstream_truncated === true ? { upstream_truncated: true } : {}),
  };
  let message = result.message;
  if (fallbackUsed) {
    message = `${message ? `${message} ` : ''}当前返回的方案中未匹配到房型关键词「${rawKeyword}」，以下保留全部返回方案；这不代表该酒店没有此房型。`;
  }
  return {
    result: { ...result, offers: shown, ...(message ? { message } : {}) },
    stats,
    allOffers: grouped,
  };
}

/**
 * Customer-visible counts must never reveal how many internal/role-hidden
 * rows were filtered. Keep only the customer projection's own totals and the
 * supplier's explicit truncation warning.
 */
function customerVisibleMatchSummary(
  summary: HotelMatchSummary,
  offers: ComparisonOffer[],
): HotelMatchSummary {
  const rooms = new Set(offers.map(offer => offerRoomKey({
    roomName: offer.room_name,
    priceKind: offer.price_kind,
  } as TravelOffer)));
  const visible = offers.length;
  return {
    ...summary,
    total_offers: visible,
    matched_offers: visible,
    returned_offers: visible,
    room_type_count: rooms.size,
    matched_room_type_count: rooms.size,
    returned_room_count: rooms.size,
    truncated: false,
    keyword_matched: summary.keyword ? (visible > 0) : null,
    first_page_visible: Math.min(5, visible),
  };
}

async function runHotelAdapter(
  view: TravelChannelAdminView,
  input: HotelComparisonRequest,
  context: TravelComparisonContext,
  env: EnvReader,
  nights: number,
): Promise<AdapterResult<TravelOffer>> {
  if (context.offlineReplay) {
    const saved = context.replayAdapterResults?.[view.id];
    if (saved && typeof saved === 'object') {
      return {
        ...saved,
        offers: Array.isArray(saved.offers) ? saved.offers.map(offer => ({ ...offer })) : [],
        metadata: { ...(saved.metadata || {}), replay_source: 'retained_sample' },
      };
    }
    return {
      ...failureResult<TravelOffer>(
        view.id,
        nowMs(),
        '离线样本未包含该渠道的解析输出，只能重放到当前层；未回源供应商。',
        { replay_missing_channel: true },
        'REPLAY_MISSING_CHANNEL',
      ),
    };
  }
  const fetchImpl = context.fetchImpl;
  const now = context.now;
  const rooms = Math.trunc(input.rooms || 1);
  const adults = Math.trunc(input.adults || 2);
  const hotelNameAliases = context.hotelProfile
    ? Array.from(new Set([
        input.hotelNameEn,
        context.hotelProfile.hotelNameEn,
        ...(context.hotelProfile.aliases || []),
      ].map(name => String(name || '').trim()).filter(name => name && name !== input.hotelName)))
    : Array.from(new Set([input.hotelNameEn]
      .map(name => String(name || '').trim()).filter(name => name && name !== input.hotelName)));
  switch (view.id) {
    case 'rollinggo':
      return queryRollingGoHotel({
        ...input,
        city: input.city || context.hotelProfile?.city,
      }, {
        apiKey: String(env('ROLLINGGO_API_KEY') || '').trim(),
        env,
        fetchImpl,
        now,
        nights,
        rooms,
        hotelNameAliases,
      });
    case 'trivago':
      return queryTrivagoHotel({
        hotelName: input.hotelName,
        hotelNameAliases,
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
    case 'directrate':
      return queryDirectRateAward({
        hotelName: input.hotelName,
        hotelNameAliases,
        city: input.city,
        country: input.country,
        chain: input.directrateChain
          || context.hotelProfile?.loyaltyProgram
          || inferLoyaltyChainFromHotelNames(loyaltyNamesForHotel(input, context.hotelProfile)),
        hotelCode: input.directrateHotelCode || context.hotelProfile?.directrateHotelCode,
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
      // The current FlyBest Sabre tool has no verified child-count/age field.
      // Never silently drop children: stop this channel before any MyTour
      // identity call or OAuth refresh and return no quote.
      if ((input.children || 0) > 0 || (input.childAges?.length || 0) > 0) {
        return needsInputResult(
          'flybest',
          nowMs(),
          'FlyBest 权益房接口当前未核实儿童人数和年龄字段，暂不支持携带儿童查询；未查询酒店身份、未刷新授权、未生成报价。',
        );
      }
      if (rooms > 1) {
        const startedAt = nowMs();
        return needsInputResult('flybest', startedAt, 'FlyBest 权益房接口当前只按单间入住人数查询，不能确认多间房总价；请改为 1 间房或单独核对。');
      }
      const resolvedSabre = sabreResolutionForProfile(context.hotelProfile);
      const verifiedSabre = resolvedSabre.state === 'valid' && Boolean(resolvedSabre.chainCode && resolvedSabre.hotelCode);
      if (!verifiedSabre && context.mytourHelperAvailable === false) {
        const reason = resolvedSabre.state === 'conflict'
          ? '酒店资料中的 Sabre 编码冲突或待管理员确认，酒店身份辅助渠道当前已停用；未查询 FlyBest 权益价，也未覆盖原编码。'
          : resolvedSabre.state === 'invalid'
            ? '酒店资料中的 Sabre 编码已暂停或无效，酒店身份辅助渠道当前已停用；未查询 FlyBest 权益价。'
            : '酒店身份辅助渠道当前已停用，未查询 FlyBest 权益价。';
        return needsInputResult('flybest', nowMs(), reason);
      }
      let token = '';
      if (context.oauthClient?.from) {
        // Refresh only after FlyBest has actually been selected and passed the
        // enabled/availability preflight for this query.
        const resolved = await resolveActiveOAuthToken(context.oauthClient, 'flybest', {
          fetchImpl,
          now,
        });
        if (!resolved.token) {
          return needsInputResult('flybest', nowMs(), 'FlyBest 授权已过期或暂不可用，请管理员在渠道管理中重新授权或测试连接。');
        }
        token = resolved.token.accessToken;
      } else {
        token = context.flybestToken?.accessToken || String(env('FLYBEST_ACCESS_TOKEN') || '').trim();
      }
      return queryFlyBestHotel({
        hotelName: input.hotelName,
        hotelNameAliases,
        city: input.city,
        country: input.country,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        adults,
        currency: input.currency,
        chainCode: resolvedSabre.chainCode,
        hotelCode: resolvedSabre.hotelCode,
        sabreCode: verifiedSabre ? resolvedSabre.sabreCode : undefined,
        allowMytour: context.mytourHelperAvailable !== false,
        identitySource: context.hotelProfile?.sabreIdentitySource,
        identityVerifiedAt: context.hotelProfile?.sabreVerifiedAt,
        identityAid: context.hotelProfile?.sabreIdentityAid,
        identityManualLock: context.hotelProfile?.sabreManualLock,
        identityStatus: context.hotelProfile?.sabreIdentityStatus,
      } satisfies FlyBestHotelInput, { accessToken: token, fetchImpl });
    }
    default: {
      const startedAt = nowMs();
      return needsInputResult(view.id, startedAt, '该渠道没有已实现的酒店价格适配器。');
    }
  }
}

export function validateHotelComparisonRequest(input: HotelComparisonRequest): {
  nights: number;
  rooms: number;
  adults: number;
  children: number;
  childAges: number[];
  currency: string;
} {
  const nights = nightsBetween(input.checkIn, input.checkOut);
  if (!nights) throw new Error('入住或退房日期无效，必须使用 YYYY-MM-DD 且退房晚于入住');
  if (nights > 30) throw new Error('单次酒店比价最多查询 30 晚，请拆分日期后重试');
  const rooms = Math.trunc(Number(input.rooms));
  const adults = Math.trunc(Number(input.adults));
  const children = Math.trunc(Number(input.children || 0));
  const childAges = Array.isArray(input.childAges) ? input.childAges.map(age => Number(age)) : [];
  if (!Number.isInteger(rooms) || rooms < 1 || rooms > 10) throw new Error('间数需为 1-10 的整数，系统不会静默减少间数');
  if (!Number.isInteger(adults) || adults < 1 || adults > 16) throw new Error('每间成人数需为 1-16 的整数，系统不会静默减少人数');
  if (!Number.isInteger(children) || children < 0 || children > 8) throw new Error('儿童人数需为 0-8 的整数，请补充准确人数');
  if (childAges.length !== children) throw new Error('儿童人数必须与儿童年龄数量一致，请补充每位儿童的年龄');
  if (childAges.some(age => !Number.isInteger(age) || age < 0 || age > 17)) throw new Error('儿童年龄需为 0-17 岁的整数');
  const currency = String(input.currency || 'CNY').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('币种需为三位 ISO 代码');
  return { nights, rooms, adults, children, childAges, currency };
}

/**
 * Validate the raw tool/HTTP arguments before the lenient request builder has
 * a chance to clamp them. Missing values keep their documented defaults, but
 * an explicitly invalid value (rooms=0, adults=17, child age=18, an overlong
 * channel list, a truncated currency) must fail instead of silently becoming
 * a different request.
 */
export function validateHotelComparisonQueryInput(raw: Record<string, unknown>): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('查询条件必须是对象');
  const integer = (value: unknown, label: string, min: number, max: number) => {
    if (value === undefined || value === null) return;
    if (typeof value === 'string' && !value.trim()) {
      throw new Error(`${label}需为 ${min}-${max} 的整数，系统不会静默改写或减少`);
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
      throw new Error(`${label}需为 ${min}-${max} 的整数，系统不会静默改写或减少`);
    }
  };
  integer(raw.rooms, '间数', 1, 10);
  integer(raw.adults, '每间成人数', 1, 16);
  integer(raw.children, '儿童人数', 0, 8);
  if (raw.child_ages !== undefined && raw.child_ages !== null) {
    if (!Array.isArray(raw.child_ages)) throw new Error('儿童年龄需为 0-17 岁的整数数组');
    for (const age of raw.child_ages) {
      if (age === undefined || age === null || (typeof age === 'string' && !age.trim())) {
        throw new Error('儿童年龄需为 0-17 岁的整数，请补充准确年龄');
      }
      const parsed = Number(age);
      if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0 || parsed > 17) {
        throw new Error('儿童年龄需为 0-17 岁的整数，请补充准确年龄');
      }
    }
  }
  if (raw.channels !== undefined && raw.channels !== null) {
    if (!Array.isArray(raw.channels)) throw new Error('channels 必须是渠道数组');
    if (raw.channels.length > 10) throw new Error('channels 一次最多指定 10 个渠道，系统不会静默丢弃');
    if (raw.channels.some(item => typeof item !== 'string')) throw new Error('channels 只能包含渠道名称字符串');
  }
  if (raw.exclude_channels !== undefined && raw.exclude_channels !== null) {
    if (!Array.isArray(raw.exclude_channels)) throw new Error('exclude_channels 必须是渠道数组');
    if (raw.exclude_channels.length > 10) throw new Error('exclude_channels 一次最多排除 10 个渠道，系统不会静默丢弃');
    if (raw.exclude_channels.some(item => typeof item !== 'string')) throw new Error('exclude_channels 只能包含渠道名称字符串');
  }
  if (raw.currency !== undefined && raw.currency !== null && String(raw.currency).trim() !== '') {
    if (typeof raw.currency !== 'string' || !/^[A-Za-z]{3}$/.test(raw.currency.trim())) {
      throw new Error('币种需为三位 ISO 代码，系统不会静默截断');
    }
  }
}

function hotelAdapterCacheKey(
  view: TravelChannelAdminView,
  input: HotelComparisonRequest,
  context: TravelComparisonContext,
  profile: ConfirmedHotelProfile | undefined,
): string {
  return JSON.stringify({
    scope: context.cache?.scopeId || '',
    version: context.cache?.version || '',
    audience: context.customerTravelView === true ? 'customer' : 'internal',
    channel: view.id,
    channelState: {
      state: view.state,
      enabled: view.enabled,
      isDefault: view.isDefault,
      sandbox: view.sandbox,
      authExpiresAt: view.authExpiresAt,
      helperAvailable: context.mytourHelperAvailable !== false,
      flybestTokenExpiresAt: context.flybestToken?.expiresAt,
      settingsReady: context.settingsReady !== false,
      allowSandboxTest: context.allowSandboxTest === true,
    },
    request: {
      hotelName: input.hotelName,
      hotelNameEn: input.hotelNameEn || '',
      city: input.city || '',
      country: input.country || '',
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      adults: input.adults,
      rooms: input.rooms,
      children: input.children || 0,
      childAges: input.childAges || [],
      currency: input.currency || 'CNY',
      roomKeyword: input.roomKeyword || '',
      directrateChain: input.directrateChain || '',
      directrateHotelCode: input.directrateHotelCode || '',
    },
    profile: profile ? {
      hotelName: profile.hotelName || '',
      hotelNameEn: profile.hotelNameEn || '',
      aliases: profile.aliases || [],
      providerId: profile.providerId || '',
      chainCode: profile.chainCode || '',
      hotelCode: profile.hotelCode || '',
      sabreCode: profile.sabreCode || '',
      loyaltyProgram: profile.loyaltyProgram || '',
      directrateHotelCode: profile.directrateHotelCode || '',
      pointsEligibility: profile.pointsEligibility || 'unknown',
      perksEligibility: profile.perksEligibility || 'unknown',
      eligibilityVerifiedAt: profile.eligibilityVerifiedAt || '',
      profileVerifiedAt: profile.profileVerifiedAt || '',
    } : null,
  });
}

export async function runTravelHotelComparison(
  input: HotelComparisonRequest,
  context: TravelComparisonContext = {},
): Promise<HotelComparisonResult> {
  const env = context.env || runtimeEnv;
  const now = context.now || (() => new Date());
  const customerView = context.customerTravelView === true;
  const customerPointsView = customerView && context.customerPointsView === true;
  // Per-request random salt keeps customer-facing opaque IDs from being a
  // stable lookup table for internal channel ids, while all events, rows and
  // customer quote references inside this request still share one identity.
  const idSalt = context.deterministicIdSalt
    || (typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `r8-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const { nights, rooms, adults, children, childAges, currency } = validateHotelComparisonRequest(input);
  const statuses = travelChannelStatuses(env, { authorized: context.flybestToken ? { flybest: true } : undefined });
  const mergedViews = mergeTravelChannelSettings(
    statuses,
    context.rows || [],
    now(),
    context.flybestToken?.expiresAt ? { flybest: context.flybestToken.expiresAt } : {},
  );
  const settingsReady = context.settingsReady !== false;
  // A failed preference read must never silently restore a disabled channel or
  // auto-spend on a paid one. Fail closed for every channel in this request.
  const views = settingsReady
    ? (Array.isArray(context.channelViews) && context.channelViews.length ? context.channelViews : mergedViews)
    : mergedViews.map(view => ({
        ...view,
        enabled: false,
        isDefault: false,
        state: 'disabled' as const,
        reason: '渠道配置读取失败，本次查询已暂停，请管理员检查配置后重试。',
      }));
  const selection = selectChannelsForKind(views, 'hotel', input.channels);
  if (selection.unknown.length) throw new Error(`未知渠道：${selection.unknown.join('、')}`);
  const hotelProfile = findConfirmedHotelProfile(input, context.confirmedHotelProfiles);
  const profileSabre = sabreCodesForProfile(hotelProfile);
  const inferredChain = inferLoyaltyChainFromHotelNames(loyaltyNamesForHotel(input, hotelProfile));
  const effectiveChain = String(input.directrateChain || hotelProfile?.loyaltyProgram || inferredChain || '').trim();
  const effectiveDirectrateCode = String(input.directrateHotelCode || hotelProfile?.directrateHotelCode || '').trim();
  if (!input.directrateChain && effectiveChain) input = { ...input, directrateChain: effectiveChain };
  const planned = planHotelComparisonChannels(views, input, {
    customerView,
    customerPointsView,
    profile: hotelProfile,
  });
  const customerPlan = customerHotelPlanView(planned.plan, { customerPointsView });
  const planning: HotelComparisonResult['planning'] = customerView ? undefined : buildHotelPlanningView(planned.plan, input);
  try {
    context.trace?.setConfig?.({
      settings_ready: settingsReady,
      channels: views.map(view => ({
        id: view.id,
        label: view.label,
        enabled: view.enabled,
        state: view.state,
        is_default: view.isDefault,
        is_helper: view.isHelper,
        available: view.available,
        reason: view.reason,
      })),
      currency_rates_schema_ready: context.currencyRates?.schemaReady === true,
      currency_rates: context.currencyRates?.schemaReady ? context.currencyRates : null,
      effective_views: views,
      mytour_helper_available: (() => {
        const helper = views.find(view => view.id === 'mytour');
        return Boolean(helper?.enabled && helper.state === 'available');
      })(),
      profile_identity: hotelProfile ? {
        chain_code: sabreResolutionForProfile(hotelProfile).chainCode || '',
        hotel_code: sabreResolutionForProfile(hotelProfile).hotelCode || '',
        sabre_state: sabreResolutionForProfile(hotelProfile).state,
        identity_status: hotelProfile.sabreIdentityStatus || 'unverified',
        source: hotelProfile.sabreIdentitySource || '',
        verified_at: hotelProfile.sabreVerifiedAt || null,
        manual_lock: hotelProfile.sabreManualLock === true,
      } : null,
    });
    context.trace?.setDecision?.({
      channels_mode: selection.mode,
      requested_channels: selection.requested,
      excluded_channels: input.excludeChannels || [],
      effective_selected_channels: planned.plan.selected.map(item => ({
        channel_id: item.view.id,
        role: item.role,
        selection: item.selection,
      })),
      helpers: planned.plan.helpers.map(view => view.id),
      skipped: planned.plan.skipped,
      hotel_identity_matched: Boolean(hotelProfile),
      identity_match_source: hotelProfile ? 'confirmed_hotel_profile' : 'none',
    });
    for (const item of planned.plan.selected) {
      context.trace?.channelResult?.({
        channel_id: item.view.id,
        channel_label: item.view.label,
        role: item.role,
        selection: item.selection,
        status: 'planned',
        requested: selection.mode === 'requested' && selection.requested.includes(item.view.id),
        enabled: item.view.enabled,
        state: item.view.state,
        message: '已选入本次查询',
      });
    }
    for (const helper of planned.plan.helpers) {
      context.trace?.channelResult?.({
        channel_id: helper.id,
        channel_label: helper.label,
        role: 'helper',
        selection: 'helper_needed',
        status: 'planned',
        enabled: helper.enabled,
        state: helper.state,
        message: 'FlyBest 缺已验证编码，按需辅助查号',
      });
    }
    for (const skipped of planned.plan.skipped) {
      context.trace?.channelResult?.({
        channel_id: skipped.channel_id,
        channel_label: skipped.channel_label,
        role: skipped.role,
        status: 'skipped',
        message: skipped.reason_code,
        requested: selection.mode === 'requested' && selection.requested.includes(skipped.channel_id),
      });
    }
  } catch { /* diagnostics never affect planning */ }
  const queryView: HotelComparisonResult['query'] = customerView
    ? {
        hotel_name: input.hotelName,
        ...(input.hotelNameEn ? { hotel_name_en: input.hotelNameEn } : {}),
        city: input.city || null,
        country: input.country || null,
        check_in: input.checkIn,
        check_out: input.checkOut,
        nights,
        rooms,
        adults_per_room: adults,
        children,
        child_ages: childAges,
        currency,
        room_keyword: input.roomKeyword?.trim() || null,
        ...(Array.isArray(input.excludeChannels) && input.excludeChannels.length
          ? {
              excluded_channels: Array.from(new Set(input.excludeChannels
                .map(item => {
                  const normalized = String(item || '').trim().toLowerCase();
                  const id = CHANNEL_ALIASES[normalized] || normalized;
                  return customerTravelChannelLabel(id, '');
                })
                .filter((label): label is string => Boolean(label)))),
            }
          : {}),
      }
    : {
        hotel_name: input.hotelName,
        ...(input.hotelNameEn ? { hotel_name_en: input.hotelNameEn } : {}),
        city: input.city || null,
        country: input.country || null,
        check_in: input.checkIn,
        check_out: input.checkOut,
        nights,
        rooms,
        adults_per_room: adults,
        children,
        child_ages: childAges,
        currency,
        channels_mode: selection.mode,
        requested_channels: selection.mode === 'requested' ? selection.requested : [],
        ...(effectiveChain ? { directrate_chain: effectiveChain } : {}),
        ...(effectiveDirectrateCode ? { directrate_hotel_code: effectiveDirectrateCode } : {}),
        ...(Array.isArray(input.excludeChannels) && input.excludeChannels.length
          ? {
              excluded_channels: Array.from(new Set(input.excludeChannels
                .map(item => CHANNEL_ALIASES[String(item || '').trim().toLowerCase()] || String(item || '').trim().toLowerCase())
                .filter(Boolean))),
            }
          : {}),
        room_keyword: input.roomKeyword?.trim() || null,
      };
  try { context.trace?.setQuery?.(queryView as unknown as Record<string, unknown>); } catch { /* diagnostics only */ }
  let resolvedDirectrateHotelCode = effectiveDirectrateCode;
  // Customer results never call points. Ctrip Wendao is an explicitly
  // requested natural-language reference only; it is never a price/quote.
  const selectedViews = planned.plan.selected
    .filter(item => !customerView || travelChannelCustomerReferenceEligible(item.view.id, 'hotel', { allowPoints: customerPointsView }))
    .map(item => item.view);
  const rows: HotelComparisonRow[] = [];
  const rowChannelIds = new Map<string, string>();
  const fullOffersByRowId = new Map<string, ComparisonOffer[]>();
  const customerQuotes: CustomerQuotePlan[] = [];
  const observations: TravelChannelObservation[] = [];
  const tasks: Array<Promise<void>> = [];
  const viewById = new Map(views.map(view => [view.id, view]));
  const excludedHotelChannelIds = new Set(
    (Array.isArray(input.excludeChannels) ? input.excludeChannels : [])
      .map(item => CHANNEL_ALIASES[String(item || '').trim().toLowerCase()] || String(item || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const helperContext: TravelComparisonContext = {
    ...context,
    hotelProfile,
    mytourHelperAvailable: (() => {
      if (excludedHotelChannelIds.has('mytour')) return false;
      const helper = viewById.get('mytour');
      return Boolean(helper && helper.enabled && helper.state === 'available');
    })(),
  };
  let progressBroken = false;
  const emitProgress = async (event: HotelComparisonProgressEvent): Promise<void> => {
    if (!context.onProgress || progressBroken) return;
    try {
      await context.onProgress(event);
    } catch {
      // A closed stream must not break the pricing result. The caller can
      // still persist the final snapshot for a later recovery.
      progressBroken = true;
    }
  };
  const roleByChannelId = new Map(planned.plan.selected.map(item => [item.view.id, item.role]));
  const startPlan: HotelComparisonResult['planning'] = planning
    ? (() => {
        const { cache: _cache, ...rest } = planning;
        return rest;
      })()
    : undefined;
  const cacheConfig = !context.offlineReplay && context.cache?.scopeId ? context.cache : undefined;
  const cacheStore = cacheConfig?.store || travelQueryCache;
  const cacheHits: string[] = [];
  const cacheMisses: string[] = [];
  await emitProgress({
    type: 'query_started',
    query: queryView,
    plan: customerView ? customerPlan : (startPlan as NonNullable<HotelComparisonResult['planning']>),
    customer_pricing: customerView,
  });
  for (const view of selectedViews) {
    if (context.signal?.aborted) break;
    const label = customerView
      ? (customerTravelChannelLabel(view.id, view.label, { allowPoints: customerPointsView }) || '渠道')
      : view.label;
    const preflight = selectedViewResultMessage(view, 'hotel');
    const rowId = travelRowId(view.id, idSalt);
    rowChannelIds.set(rowId, view.id);
    if (preflight) {
      const preflightStatus = activePriceCapability(view, 'hotel') ? rowStatusForView(view) : 'not_applicable';
      const row: HotelComparisonRow = {
        row_id: rowId,
        ...(customerView ? {} : { channel_id: view.id }),
        channel_label: label,
        status: preflightStatus,
        message: customerView ? customerRowMessage(preflightStatus) : preflight,
        retrieved_at: now().toISOString(),
        ...(customerView ? {} : { latency_ms: 0 }),
        offers: [],
        match_summary: emptyMatchSummary(input.roomKeyword),
      };
      rows.push(row);
      await emitProgress({ type: 'channel_result', row_id: rowId, row });
      continue;
    }
    tasks.push((async () => {
      if (context.signal?.aborted) return;
      let settled = false;
      let cacheHit = false;
      let cacheRecorded = false;
      let observationRecorded = false;
      try {
      await emitProgress({
        type: 'channel_started',
        row_id: rowId,
            ...(customerView ? {} : { channel_id: view.id }),
            channel_label: label,
            role: roleByChannelId.get(view.id) || 'cash',
          });
      const loadPrepared = async () => {
        const adapterResult = await runHotelAdapter(view, input, helperContext, env, nights);
        if (view.id === 'flybest' && context.onSabreIdentity && !context.offlineReplay
          && adapterResult.metadata?.sandbox !== true
          && !adapterResult.offers.some(offer => offer.isSandbox === true)) {
          const metadata = adapterResult.metadata || {};
          const identity = metadata.sabre_identity && typeof metadata.sabre_identity === 'object'
            ? metadata.sabre_identity as VerifiedFlyBestIdentity & { status?: string; verified?: boolean }
            : undefined;
          const invalid = metadata.sabre_identity_invalid === true
            || metadata.sabre_identity_mismatch === true
            || identity?.status === 'invalid';
          const verified = identity?.verified === true;
          const reason = metadata.sabre_identity_invalid_reason
            || identity?.reason
            || (metadata.sabre_identity_mismatch === true ? 'identity_mismatch' : undefined);
          try {
            await context.onSabreIdentity({
              kind: invalid
                ? 'invalid'
                : verified
                  ? 'verified'
                  : 'response_unverified',
              ...(identity ? { identity } : {}),
              chainCode: identity?.chainCode || profileSabre.chainCode || hotelProfile?.chainCode,
              hotelCode: identity?.hotelCode || profileSabre.hotelCode || hotelProfile?.hotelCode,
              ...(invalid ? { explicitInvalid: true } : {}),
              ...(metadata.sabre_identity_replaced_invalid === true ? { replacedInvalidOld: true } : {}),
              ...(reason ? { reason: String(reason) } : {}),
              query: {
                hotelName: input.hotelName,
                ...(input.hotelNameEn ? { hotelNameEn: input.hotelNameEn } : {}),
                ...(input.city ? { city: input.city } : {}),
                ...(input.country ? { country: input.country } : {}),
              },
              aliases: context.hotelProfile?.aliases,
              traceId: context.trace?.traceId || context.requestId,
              occurredAt: now().toISOString(),
            });
          } catch {
            // Identity persistence is an optimisation. A failed write must
            // never remove or block an otherwise valid quote; the caller's
            // diagnostic sink records the failure separately.
          }
        }
        if (context.trace?.channelSample && !context.offlineReplay) {
          try { await context.trace.channelSample(view.id, adapterResult); } catch { /* diagnostics only */ }
        }
        try {
          context.trace?.channelResult?.({
            channel_id: view.id,
            channel_label: label,
            role: roleByChannelId.get(view.id) || 'cash',
            status: adapterResult.status,
            message: adapterResult.message || '',
            retrieved_at: adapterResult.retrievedAt,
            latency_ms: adapterResult.latencyMs,
            error_code: adapterResult.errorCode || '',
            retries: 0,
            upstream_declared_rows: adapterResult.metadata?.declared_rows ?? adapterResult.metadata?.advertised_rates,
            upstream_received_rows: adapterResult.metadata?.received_rows ?? adapterResult.metadata?.rate_blocks,
            upstream_truncated: adapterResult.metadata?.upstream_truncated === true,
            identity_lookup: view.id === 'flybest'
              ? (() => {
                  const identity = adapterResult.metadata?.sabre_identity;
                  return identity && typeof identity === 'object'
                    ? String((identity as Record<string, unknown>).source || 'none')
                    : 'none';
                })()
              : '',
            metadata_safe: adapterResult.metadata || {},
          });
        } catch { /* diagnostics only */ }
        const prepared = summarizeHotelOffers(adapterResult, input.roomKeyword);
        if (view.id === 'directrate' && prepared.result.status === 'ok') {
          const resolvedCode = prepared.result.metadata?.hotel_code;
          if (typeof resolvedCode === 'string' && resolvedCode.trim()) resolvedDirectrateHotelCode = resolvedCode.trim();
        }
        observations.push({
          channelId: view.id,
          status: prepared.result.status === 'error' ? 'failed' : 'success',
          latencyMs: prepared.result.latencyMs,
          checkedAt: prepared.result.retrievedAt,
          message: prepared.result.status === 'error' ? (prepared.result.errorCode || 'QUERY_FAILED') : '',
        });
        observationRecorded = true;
        return {
          ...prepared,
          sourceTraceId: context.trace?.traceId || '',
          sourceRetrievedAt: prepared.result.retrievedAt,
        };
      };
      let prepared: Awaited<ReturnType<typeof loadPrepared>>;
      if (cacheConfig) {
        const key = hotelAdapterCacheKey(view, input, context, hotelProfile);
        const refreshRequested = (cacheConfig.refreshChannels || []).some(item => {
          const raw = String(item || '').trim().toLowerCase();
          return raw === 'all' || raw === '全部' || (CHANNEL_ALIASES[raw] || raw) === view.id;
        });
        if (refreshRequested) cacheStore.delete(key);
        const outcome = await cacheStore.getOrLoad(
          key,
          loadPrepared,
          value => value.result.status === 'ok'
            && value.result.offers.length > 0
            && value.result.metadata?.sandbox !== true
            && !value.result.offers.some(offer => offer.isSandbox === true),
          cacheConfig.ttlMs ?? 10 * 60 * 1000,
        );
        prepared = outcome.value;
        cacheHit = outcome.cacheHit || outcome.shared;
      } else {
        prepared = await loadPrepared();
      }
      if (cacheHit) cacheHits.push(view.id);
      else cacheMisses.push(view.id);
      cacheRecorded = true;
      try {
        context.trace?.channelResult?.({
          channel_id: view.id,
          channel_label: label,
          role: roleByChannelId.get(view.id) || 'cash',
          cache_hit: cacheHit,
          ...(cacheHit ? { cache_source_trace_id: (prepared as any).sourceTraceId || '' } : {}),
          requested: !cacheHit,
        });
      } catch { /* diagnostics only */ }
      const result: AdapterResult<TravelOffer> = prepared.result;
      const matchSummary = prepared.stats;
      const sandboxHit = result.metadata?.sandbox === true || result.offers.some(offer => offer.isSandbox === true);
      const allowSandboxTest = context.allowSandboxTest === true && !customerView;
      const allInternalOffers = prepared.allOffers
        .map(offer => buildInternalHotelOffer(offer, view.id, nights, rooms, label, idSalt))
        .filter((offer): offer is ComparisonOffer => offer !== null);
      const allCustomerOffers = sandboxHit && allowSandboxTest
        ? []
        : prepared.allOffers
            .map(offer => buildCustomerHotelOffer(offer, view.id, nights, rooms, idSalt, {
              allowPoints: customerPointsView,
              allowCommission: customerPointsView,
            }))
            .filter((offer): offer is ComparisonOffer => offer !== null);
      try {
        const internalBySource = new Map<string, ComparisonOffer>();
        for (const offer of allInternalOffers) {
          if (offer.source_row_id) internalBySource.set(offer.source_row_id, offer);
          if (offer.offer_id) internalBySource.set(offer.offer_id, offer);
        }
        const customerByOfferId = new Map<string, ComparisonOffer>();
        for (const offer of allCustomerOffers) {
          if (offer.offer_id) customerByOfferId.set(offer.offer_id, offer);
        }
        const groupKeys = new Map<string, ComparisonOffer>();
        prepared.allOffers.forEach((rawOffer, index) => {
          const rawId = rawOffer.sourceRowId
            || travelOfferId(view.id, rawOffer, idSalt);
          const internal = internalBySource.get(rawId) || internalBySource.get(travelOfferId(view.id, rawOffer, idSalt));
          const customer = internal?.offer_id ? customerByOfferId.get(internal.offer_id) : undefined;
          const reasons: string[] = [];
          if (rawOffer.parseStatus === 'pending') reasons.push(...(rawOffer.parseReasons || ['parse_pending']));
          if (rawOffer.parseStatus === 'unknown' || rawOffer.parseStatus === 'unbookable') reasons.push('not_quote_safe');
          if (sandboxHit && !allowSandboxTest) reasons.push('sandbox_or_test_credentials');
          if (!internal) reasons.push('internal_projection_rejected');
          if (!customer && !sandboxHit) {
            if (view.id === 'flybest' && rawOffer.priceKind !== 'perks') reasons.push('role_hidden_price_kind');
            else if (rawOffer.priceKind === 'points') reasons.push(customerPointsView ? 'customer_projection_rejected' : 'role_hidden_points');
            else if (rawOffer.priceKind === 'reference_text') reasons.push('non_quote_reference');
            else if (rawOffer.priceKind !== 'cash' && rawOffer.priceKind !== 'perks') reasons.push('role_hidden_price_kind');
            else if (!rawOffer.currency) reasons.push('missing_currency');
            else if (!(Number(rawOffer.totalPrice) > 0) && !(Number(rawOffer.pricePerNight) > 0)) reasons.push('missing_positive_amount');
          }
          const group = String(internal?.price_kind || rawOffer.priceKind) + '|' + String(rawOffer.roomName || '') + '|' + String(rawOffer.ratePlanName || '');
          const current = groupKeys.get(group);
          const groupRepresentative = !current || (Number(rawOffer.totalPrice) || Infinity) < (Number(current.total_price) || Infinity);
          if (groupRepresentative) groupKeys.set(group, internal || { price_kind: (rawOffer.priceKind === 'cash' ? 'cash' : 'perks') as ComparisonOffer['price_kind'], total_price: rawOffer.totalPrice });
          context.trace?.offer?.({
            source_row_id: rawOffer.sourceRowId || rawId,
            raw_index: rawOffer.rawIndex ?? index,
            channel_id: view.id,
            offer_id: internal?.offer_id,
            customer_offer_id: customer?.offer_id,
            price_kind: rawOffer.priceKind,
            parse_status: rawOffer.parseStatus || 'parsed',
            parse_reasons: rawOffer.parseReasons || [],
            field_basis: rawOffer.fieldBasis,
            classification: rawOffer.priceKind === 'perks' ? 'advisor_perks' : rawOffer.priceKind === 'cash' ? 'public_cash' : rawOffer.priceKind,
            visibility_internal: Boolean(internal),
            visibility_customer: Boolean(customer),
            filter_reasons: Array.from(new Set(reasons)),
            group_key: group,
            group_representative: groupRepresentative,
            page: Math.floor(index / 20) + 1,
            currency: rawOffer.currency,
            total_price: rawOffer.totalPrice,
            price_per_night: rawOffer.pricePerNight,
            tax_included: rawOffer.taxIncluded,
            room_name: rawOffer.roomName,
            rate_plan_name: rawOffer.ratePlanName,
            meal_plan: rawOffer.mealPlan,
            cancellation_summary: rawOffer.cancellationPolicy,
            benefits_summary: (rawOffer.perks || []).join('、').slice(0, 500),
          });
        });
      } catch { /* diagnostics only */ }
      if (sandboxHit && !allowSandboxTest) {
        const row: HotelComparisonRow = {
          row_id: rowId,
          ...(customerView ? {} : { channel_id: view.id }),
          channel_label: label,
          status: 'unavailable',
          message: customerView
            ? '该渠道当前无可用的真实报价。'
            : '该渠道当前使用沙盒或测试凭据，日常查询和客户报价不返回测试价格；仅管理员测试可查看并标记。',
          retrieved_at: result.retrievedAt,
          ...(customerView ? {} : { latency_ms: result.latencyMs, error_code: 'SANDBOX_BLOCKED' }),
          ...(customerView ? {} : { cache_hit: cacheHit }),
          offers: [],
          match_summary: customerView ? customerVisibleMatchSummary(matchSummary, []) : matchSummary,
        };
        rows.push(row);
        settled = true;
        await emitProgress({ type: 'channel_result', row_id: rowId, row });
        return;
      }
      const internalOffers = result.offers
        .map(offer => buildInternalHotelOffer(offer, view.id, nights, rooms, label, idSalt))
        .filter((offer): offer is ComparisonOffer => offer !== null);
      const customerOffers = sandboxHit && allowSandboxTest
        ? []
        : result.offers
            .map(offer => buildCustomerHotelOffer(offer, view.id, nights, rooms, idSalt, {
              allowPoints: customerPointsView,
              allowCommission: customerPointsView,
            }))
            .filter((offer): offer is ComparisonOffer => offer !== null);
      if (customerView) {
        let status: ComparisonRowStatus = result.status === 'ok'
          ? (customerOffers.length ? 'ok' : 'unavailable')
          : result.status === 'error' ? 'unavailable' : result.status;
        const row: HotelComparisonRow = {
          row_id: rowId,
          channel_label: label,
          status,
          message: customerRowMessage(status, result.offers.length > 0),
          retrieved_at: result.retrievedAt,
          offers: customerOffers,
          match_summary: customerVisibleMatchSummary(matchSummary, customerOffers),
        };
        rows.push(row);
        settled = true;
        fullOffersByRowId.set(rowId, allCustomerOffers);
        await emitProgress({ type: 'channel_result', row_id: rowId, row });
        return;
      }
      let status: ComparisonRowStatus = result.status;
      let message = neutralized(result.message || '', label) || '';
      if (sandboxHit && allowSandboxTest) {
        status = 'ok';
        message = '沙盒/测试价格，仅管理员测试可见并已标记；不是真实可订报价。';
      }
      const row: HotelComparisonRow = {
        row_id: rowId,
        channel_id: view.id,
        channel_label: label,
        status,
        message,
        retrieved_at: result.retrievedAt,
        latency_ms: result.latencyMs,
        ...(result.errorCode ? { error_code: result.errorCode } : {}),
        offers: internalOffers,
        match_summary: matchSummary,
        cache_hit: cacheHit,
      };
      rows.push(row);
      settled = true;
      if (!sandboxHit) fullOffersByRowId.set(rowId, allInternalOffers);
      await emitProgress({ type: 'channel_result', row_id: rowId, row });
      if (!sandboxHit) {
        for (const customerOffer of customerOffers) {
          if (!customerOffer.currency || !(customerOffer.total_price && customerOffer.total_price > 0) || !(customerOffer.price_per_night && customerOffer.price_per_night > 0)) continue;
          customerQuotes.push({
            ...(customerOffer.offer_id ? { offer_id: customerOffer.offer_id } : {}),
            hotel_name: input.hotelName,
            room_name: customerOffer.room_name || '房型待确认',
            check_in: input.checkIn,
            check_out: input.checkOut,
            nights,
            rooms,
            currency: customerOffer.currency,
            average_price: customerOffer.price_per_night,
            customer_total_price: customerOffer.total_price,
            customer_average_price: customerOffer.price_per_night,
            meal_plan: customerOffer.meal_plan || '以确认单为准',
            cancel_policy: customerOffer.cancel_policy || '以确认单为准',
            retrieved_at: result.retrievedAt,
            inventory_status: customerOffer.inventory_status || 'unknown',
            inventory_remaining: customerOffer.inventory_remaining ?? null,
            is_on_request: customerOffer.is_on_request ?? null,
            price_nature: 'customer_reference',
            cost_basis_available: false,
            price_locked: true,
            channel_label: customerTravelChannelLabel(view.id, label) || label,
            ...(customerOffer.perks && customerOffer.perks.length ? { perks: customerOffer.perks } : {}),
          });
        }
      }
      } catch {
        // A single channel adapter/processing exception must become one safe
        // failed row, never reject the whole comparison or lose already
        // successful rows. Already-issued supplier calls may still be billed.
        if (!cacheRecorded) {
          if (cacheHit) cacheHits.push(view.id);
          else cacheMisses.push(view.id);
        }
        if (!observationRecorded) {
          observations.push({
            channelId: view.id,
            status: 'failed',
            latencyMs: 0,
            checkedAt: now().toISOString(),
            message: 'QUERY_FAILED',
          });
        }
        if (!settled) {
          const failedRow: HotelComparisonRow = customerView
            ? {
                row_id: rowId,
                channel_label: label,
                status: 'unavailable',
                message: '该渠道暂时无法完成查询，请稍后再试。',
                retrieved_at: now().toISOString(),
                offers: [],
                match_summary: emptyMatchSummary(input.roomKeyword),
              }
            : {
                row_id: rowId,
                channel_id: view.id,
                channel_label: label,
                status: 'error',
                message: '该渠道查询暂时失败；其余渠道结果不受影响。',
                retrieved_at: now().toISOString(),
                latency_ms: 0,
                error_code: 'QUERY_FAILED',
                offers: [],
                match_summary: emptyMatchSummary(input.roomKeyword),
                cache_hit: cacheHit,
              };
          rows.push(failedRow);
          settled = true;
          await emitProgress({ type: 'channel_result', row_id: rowId, row: failedRow });
        }
      }
    })());
  }
  await Promise.allSettled(tasks);
  if (!customerView && resolvedDirectrateHotelCode) queryView.directrate_hotel_code = resolvedDirectrateHotelCode;
  if (planning) planning.cache = { hits: cacheHits, misses: cacheMisses };
  if (context.observe && observations.length && !context.offlineReplay) {
    try { await context.observe(observations); } catch { /* telemetry never blocks a price result */ }
  }
  const order = new Map(views.map((view, index) => [view.id, index]));
  rows.sort((a, b) => {
    const left = order.get((a.row_id && rowChannelIds.get(a.row_id)) || a.channel_id || '') ?? 999;
    const right = order.get((b.row_id && rowChannelIds.get(b.row_id)) || b.channel_id || '') ?? 999;
    return left - right;
  });
  if (context.currencyRates?.schemaReady) {
    for (const row of rows) {
      row.offers = row.offers.map(offer => attachCnyReferenceToOffer(offer, context.currencyRates));
    }
    for (const [rowId, offers] of fullOffersByRowId) {
      fullOffersByRowId.set(rowId, offers.map(offer => attachCnyReferenceToOffer(offer, context.currencyRates)));
    }
    for (let index = 0; index < customerQuotes.length; index += 1) {
      customerQuotes[index] = attachCnyReferenceToCustomerQuote(customerQuotes[index], context.currencyRates);
    }
  }

  // Strict/reference comparisons must see every matched condition class, not
  // only the 12 offers shown on the first screen. Group entries that fall
  // outside rows[].offers carry their own row_id/offer_id so the UI can still
  // bind them; the display list itself remains capped.
  const comparisonRows = rows.map((row) => {
    const full = row.row_id ? fullOffersByRowId.get(row.row_id) : undefined;
    return full && full.length ? { ...row, offers: full } : row;
  });

  const comparableGroups = findComparableOfferGroups(comparisonRows, {
    audience: customerView ? 'customer' : 'internal',
    nights,
    rooms,
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    adults,
    children,
    childAges,
  });
  const finalRows: HotelComparisonRow[] = customerView
    ? rows.map(({ channel_id: _channelId, latency_ms: _latency, error_code: _errorCode, ...row }) => row)
    : rows;
  const finalGroups = customerView
    ? comparableGroups.map(group => ({
        ...group,
        offers: group.offers.map(({ channel_id: _channelId, ...offer }) => offer),
      }))
    : comparableGroups;
  const referenceGroups = findReferenceOfferGroups(comparisonRows, {
    audience: customerView ? 'customer' : 'internal',
    nights,
    rooms,
    hotelName: input.hotelName,
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    adults,
    children,
    childAges,
  });

  const internalNotes = [
    '只读参考价：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。',
    '内部净价、公开零售价、渠道参考价、含权益售价和积分价值分别标明，不混排为同口径最低价。',
    '只有“可直接比较的条件组”里酒店、日期、人数/间数、币种、价格口径、房型、床型、早餐份数、税费、权益及取消扣款条件完全一致时才比较最低价。',
    '参考比较（reference_groups）只用于并列参考，不是严格最低价；未知税费、库存和需人工确认的条件会单独标记。',
    '沙盒、无房、库存未确认、需人工确认、关键条件未知和非现金估值不进入最低价；显式指定的渠道仍保留说明行，不会静默省略。',
  ];
  const customerNotes = [
    '只读参考价：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。',
    '不同渠道的房型、早餐份数、税费、权益和取消条件可能不同；只有同一条件组内的报价才可直接比较，其余不得宣称最低。',
    '参考比较仅用于帮助核对，不等同于严格同条件最低价；税费、库存或需确认的条件未知时会单独提示。',
    '对客报价最终以奢隐确认为准；库存未确认或需人工确认时会明确提示。',
  ];
  if (!finalRows.length) {
    internalNotes.push('没有可用且启用的默认渠道；请在设置 → AI 渠道管理中启用渠道，或明确指定渠道。');
    customerNotes.push('当前没有可用的对客酒店报价渠道。');
  }
  const result: HotelComparisonResult = {
    kind: 'hotel_channel_comparison',
    query: queryView,
    retrieved_at: now().toISOString(),
    rows: finalRows,
    comparable_groups: finalGroups,
    reference_groups: referenceGroups,
    ...(planning ? { planning } : {}),
    customer_pricing: customerView,
    ...(context.currencyRates?.schemaReady ? {
      currency_conversion: {
        base_currency: 'CNY' as const,
        rates: context.currencyRates.rates,
        source_updated_at: context.currencyRates.sourceUpdatedAt ?? null,
        note: '人民币金额按系统设置汇率折算，仅供参考；原币金额来自供应商。',
      },
    } : {}),
    read_only: true,
    notes: customerView ? customerNotes : internalNotes,
    ...(customerView ? { customer_sanitized: true } : { customer_quotes: customerQuotes }),
    ...(context.trace?.traceId ? { trace_id: context.trace.traceId } : {}),
  };
  if (context.trace?.complete) {
    try {
      await context.trace.complete(result, { status: 'completed' });
    } catch { /* diagnostics must never block a quote */ }
  }
  return result;
}

function mealBucketLabel(bucket: string): string {
  switch (bucket) {
    case 'room_only': return '无早';
    case 'breakfast_1': return '单早';
    case 'breakfast_2': return '双早';
    case 'breakfast_4': return '早餐 4 份';
    case 'half_board': return '半食宿';
    case 'full_board': return '全食宿';
    case 'all_inclusive': return '全包';
    default: return bucket;
  }
}

export type ComparableGroupOptions = {
  audience: 'internal' | 'customer';
  nights: number;
  rooms: number;
  hotelName?: string;
  checkIn?: string;
  checkOut?: string;
  adults?: number;
  children?: number;
  childAges?: number[];
};

function cancelDeadlineKnown(offer: ComparisonOffer): boolean {
  if (offer.refundable === false) return true;
  const text = offer.cancel_policy || '';
  if (/未返回|未知|未提供|not\s*returned|unknown/i.test(text)) return false;
  return Boolean(offer.cancel_deadline || extractCancelDeadline(text));
}

function perksComparableKey(offer: ComparisonOffer): string {
  const list = Array.isArray(offer.perks) ? offer.perks : [];
  return list
    .map(item => normalizeRoomComparable(item) || '')
    .filter(Boolean)
    .sort()
    .join('|');
}

/**
 * The only offers allowed into a "lowest price" conclusion. Both room name and
 * bed type, the same hotel, dates/occupancy, currency, price basis, breakfast
 * count, taxes, perks, cancellation deadline and deduction terms must all be
 * explicitly known and equal. Sandbox, unknown inventory, on-request/unknown
 * confirmation, points and natural-language references are excluded. A group
 * needs at least two distinct channels. No fuzzy or cross-language matching.
 */
export function findComparableOfferGroups(
  rows: HotelComparisonRow[],
  options: ComparableGroupOptions,
): HotelComparisonResult['comparable_groups'] {
  if (!Array.isArray(rows) || !rows.length) return [];
  const candidates: Array<{ key: string; basis: string; currency: string; rowId?: string; channelId: string; label: string; offer: ComparisonOffer; total: number; roomNight: number }> = [];
  for (const row of rows) {
    const rowChannelId = row.channel_id || row.channel_label;
    if (row.status !== 'ok' || !rowChannelId) continue;
    for (const offer of row.offers) {
      if (offer.price_kind !== 'cash' && offer.price_kind !== 'perks') continue;
      if (!offer.currency || offer.is_sandbox === true) continue;
      if (!(offer.total_price && offer.total_price > 0)) continue;
      const roomNight = offer.price_per_room_per_night ?? offer.price_per_night;
      if (!(roomNight && roomNight > 0)) continue;
      if (offer.refundable !== true && offer.refundable !== false) continue;
      if (offer.tax_included !== true && offer.tax_included !== false) continue;
      if (offer.inventory_status !== 'known' || !Number.isInteger(offer.inventory_remaining) || (offer.inventory_remaining as number) < options.rooms) continue;
      if (offer.is_on_request !== false) continue;
      if (!cancelDeadlineKnown(offer)) continue;
      const cancelText = normalizeRoomComparable(offer.cancel_policy);
      if (!cancelText) continue;
      const sharedBreakfast = typeof offer.breakfast_count === 'number'
        ? offer.breakfast_count
        : travelOfferBreakfastCount({ mealPlan: offer.meal_plan, ratePlanName: offer.rate_plan_name });
      const meal = mealComparableKey(offer.meal_plan, sharedBreakfast);
      const room = normalizeRoomComparable(offer.room_name);
      const bed = normalizeRoomComparable(offer.bed_type);
      const hotel = normalizeRoomComparable(offer.hotel_name);
      const priceBasis = options.audience === 'customer' ? 'customer' : (offer.price_basis || '');
      if (!meal || !room || !bed || !hotel || !priceBasis || priceBasis === 'unknown') continue;
      const cancelDeadline = offer.cancel_deadline || extractCancelDeadline(offer.cancel_policy) || '不可退（无截止时间）';
      const basis = `同酒店「${offer.hotel_name}」 · ${options.checkIn || ''}→${options.checkOut || ''} · 入住 ${options.adults ?? ''} 成人/${options.children ?? 0} 儿童 · ${options.rooms} 间 · ${options.nights} 晚 · 同房型「${offer.room_name}」 · 同床型「${offer.bed_type}」 · ${mealBucketLabel(meal)} · ${offer.refundable ? `可退至 ${cancelDeadline}` : '不可退'} · ${offer.tax_included ? '含税' : '未含税'} · 权益：${offer.perks?.length ? offer.perks.join('、') : '无'} · 扣款条件：${offer.cancel_policy} · 价格口径：${priceBasis} · ${offer.currency}`;
      candidates.push({
        // The channel id must NOT be part of the condition key, otherwise two
        // channels could never form a comparable group.
        key: [
          hotel, options.checkIn || '', options.checkOut || '', options.adults ?? '', options.children ?? 0,
          (options.childAges || []).join(','), options.rooms, options.nights, priceBasis,
          offer.currency, offer.price_kind, room, bed, meal, offer.tax_included,
          offer.refundable, cancelDeadline, cancelText, perksComparableKey(offer),
        ].join('|'),
        basis,
        currency: offer.currency,
        rowId: row.row_id,
        channelId: rowChannelId,
        label: row.channel_label,
        offer,
        total: offer.total_price,
        roomNight,
      });
    }
  }
  const groups = new Map<string, { basis: string; currency: string; offers: Array<{ rowId?: string; channelId: string; label: string; offer: ComparisonOffer; total: number; roomNight: number }> }>();
  for (const candidate of candidates) {
    if (!groups.has(candidate.key)) groups.set(candidate.key, { basis: candidate.basis, currency: candidate.currency, offers: [] });
    groups.get(candidate.key)!.offers.push({ rowId: candidate.rowId, channelId: candidate.channelId, label: candidate.label, offer: candidate.offer, total: candidate.total, roomNight: candidate.roomNight });
  }
  return Array.from(groups.values())
    .filter(group => new Set(group.offers.map(item => item.channelId)).size >= 2)
    .map(group => {
      const winner = group.offers.slice().sort((a, b) => a.total - b.total || a.roomNight - b.roomNight)[0];
      return {
        basis: group.basis,
        currency: group.currency,
        lowest_price_per_night: winner.roomNight,
        lowest_total_price: winner.total,
        offers: group.offers.map(item => ({
          ...(item.offer.offer_id ? { offer_id: item.offer.offer_id } : {}),
          ...(item.rowId ? { row_id: item.rowId } : {}),
          ...(options.audience === 'internal' ? { channel_id: item.channelId } : {}),
          channel_label: item.label,
          price_per_night: item.roomNight,
          total_price: item.total,
          price_per_room_per_night: item.roomNight,
          price_all_rooms_per_night: item.offer.price_all_rooms_per_night,
          room_name: item.offer.room_name,
          bed_type: item.offer.bed_type,
          meal_plan: item.offer.meal_plan,
          cancel_policy: item.offer.cancel_policy,
        })),
      };
    });
}

const REFERENCE_GROUP_BASIS = '同酒店、同日期与入住条件；房型/床型可对应、早餐份数相同、取消大类一致、同币种、同一价格口径。仅作参考比较，不是严格最低价。';

function referenceFlagsForOffer(offer: ComparisonOffer): string[] {
  const flags: string[] = [];
  if (offer.tax_included !== true && offer.tax_included !== false) flags.push('tax_included_unknown');
  if (offer.inventory_status !== 'known' || !Number.isInteger(offer.inventory_remaining)) flags.push('inventory_unknown');
  if (offer.is_on_request === true) flags.push('on_request');
  if (offer.is_on_request !== true && offer.is_on_request !== false) flags.push('on_request_unknown');
  if (offer.is_sandbox === true) flags.push('is_sandbox');
  return flags;
}

/**
 * Looser "reference comparison" groups. They are explicitly not strict lowest
 * prices: room/bed correspondence, breakfast count, cancellation class and
 * currency/price basis must still line up, while unknown tax/inventory are
 * allowed and flagged. Strict comparable_groups stay untouched.
 */
export function findReferenceOfferGroups(
  rows: HotelComparisonRow[],
  options: ComparableGroupOptions,
): ReferenceComparisonGroup[] {
  if (!Array.isArray(rows) || !rows.length) return [];
  const candidates: Array<{
    key: string;
    currency: string;
    priceBasis: string;
    rowId?: string;
    channelId: string;
    label: string;
    offer: ComparisonOffer;
    total: number;
    roomNight: number;
  }> = [];
  for (const row of rows) {
    if (row.status !== 'ok' || !row.offers?.length) continue;
    for (const offer of row.offers) {
      if (offer.price_kind !== 'cash' && offer.price_kind !== 'perks') continue;
      if (!offer.currency || offer.is_sandbox === true) continue;
      if (!(offer.total_price && offer.total_price > 0)) continue;
      const roomNight = offer.price_per_room_per_night ?? offer.price_per_night;
      if (!(roomNight && roomNight > 0)) continue;
      // Known inventory below the requested room count cannot be a reference
      // comparison candidate. Unknown inventory stays allowed and flagged.
      if (offer.inventory_status === 'known'
          && (!Number.isInteger(offer.inventory_remaining) || (offer.inventory_remaining as number) < options.rooms)) continue;
      const room = normalizeRoomComparable(offer.room_name);
      const bedClass = offer.bed_class ?? travelOfferBedClass({
        roomName: offer.room_name,
        bedType: offer.bed_type,
        ratePlanName: offer.rate_plan_name,
      });
      const breakfastCount = typeof offer.breakfast_count === 'number'
        ? offer.breakfast_count
        : travelOfferBreakfastCount({ mealPlan: offer.meal_plan, ratePlanName: offer.rate_plan_name });
      const cancellationClass = offer.cancellation_class ?? travelOfferCancellationClass({
        cancellationPolicy: offer.cancel_policy,
        refundable: offer.refundable,
      });
      if (!room || bedClass === 'unknown' || breakfastCount === null || cancellationClass === 'unknown') continue;
      const priceBasis = options.audience === 'customer' ? 'customer' : String(offer.price_basis || '');
      if (!priceBasis || priceBasis === 'unknown') continue;
      const hotel = normalizeRoomComparable(offer.hotel_name || options.hotelName || '');
      const channelId = row.channel_id || row.channel_label;
      if (!hotel || !channelId) continue;
      const key = [
        hotel,
        options.checkIn || '', options.checkOut || '',
        options.adults ?? '', options.children ?? 0, (options.childAges || []).join(','),
        options.rooms, options.nights,
        priceBasis, offer.currency, offer.price_kind,
        room, bedClass, breakfastCount, cancellationClass,
      ].join('|');
      candidates.push({ key, currency: offer.currency, priceBasis, rowId: row.row_id, channelId, label: row.channel_label, offer, total: offer.total_price, roomNight });
    }
  }
  const groups = new Map<string, { currency: string; priceBasis: string; offers: typeof candidates }>();
  for (const candidate of candidates) {
    let group = groups.get(candidate.key);
    if (!group) {
      group = { currency: candidate.currency, priceBasis: candidate.priceBasis, offers: [] };
      groups.set(candidate.key, group);
    }
    group.offers.push(candidate);
  }
  return Array.from(groups.values())
    .filter(group => new Set(group.offers.map(item => item.channelId)).size >= 2)
    .map((group) => {
      const sorted = group.offers.slice().sort((left, right) => left.total - right.total || left.roomNight - right.roomNight);
      const winner = sorted[0];
      return {
        is_reference: true as const,
        not_strict_lowest: true as const,
        basis: REFERENCE_GROUP_BASIS,
        currency: group.currency,
        lowest_price_per_night: winner.roomNight,
        lowest_total_price: winner.total,
        offers: sorted.map(item => ({
          ...(item.offer.offer_id ? { offer_id: item.offer.offer_id } : {}),
          ...(item.rowId ? { row_id: item.rowId } : {}),
          ...(options.audience === 'internal' ? { channel_id: item.channelId } : {}),
          channel_label: item.label,
          price_per_night: item.roomNight,
          total_price: item.total,
          price_per_room_per_night: item.roomNight,
          price_all_rooms_per_night: item.offer.price_all_rooms_per_night,
          room_name: item.offer.room_name,
          bed_type: item.offer.bed_type,
          meal_plan: item.offer.meal_plan,
          cancel_policy: item.offer.cancel_policy,
          tax_included: item.offer.tax_included ?? null,
          inventory_status: item.offer.inventory_status || 'unknown',
          ...(options.audience === 'internal' ? { price_basis: group.priceBasis } : {}),
          flags: referenceFlagsForOffer(item.offer),
        })),
      };
    });
}

function buildInternalFlight(itinerary: FlightItinerary): FlightComparisonRow['itineraries'][number] {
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
    price: itinerary.price,
    currency: itinerary.currency,
    price_formatted: itinerary.priceFormatted,
    trip_type: itinerary.tripType,
    price_note: neutralized(itinerary.priceNote, '机票渠道'),
  };
}

function buildCustomerFlight(
  itinerary: FlightItinerary,
  channelId: string,
): FlightComparisonRow['itineraries'][number] | null {
  if (!itinerary.currency) return null;
  const price = customerFlightPrice(channelId, itinerary.price);
  if (price === null) return null;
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
    price,
    currency: itinerary.currency,
    trip_type: itinerary.tripType,
    price_note: '对客参考价，最终以出票确认为准；不含订单、GMV 或收款含义。',
    is_customer_price: true,
  };
}

async function runFlightAdapter(
  view: TravelChannelAdminView,
  input: FlightComparisonRequest,
  context: TravelComparisonContext,
): Promise<AdapterResult<FlightItinerary>> {
  switch (view.id) {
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
  const adults = Math.trunc(Number(input.adults));
  const children = Math.trunc(Number(input.children || 0));
  const infants = Math.trunc(Number(input.infants || 0));
  if (!Number.isInteger(adults) || adults < 1 || adults > 9) throw new Error('机票成人数需为 1-9 的整数，系统不会静默减少人数');
  if (!Number.isInteger(children) || children < 0 || children > 8) throw new Error('机票儿童人数需为 0-8 的整数');
  if (!Number.isInteger(infants) || infants < 0 || infants > 4) throw new Error('机票婴儿人数需为 0-4 的整数');
  const currency = String(input.currency || 'CNY').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('币种需为三位 ISO 代码');
  const statuses = travelChannelStatuses(env, { authorized: context.flybestToken ? { flybest: true } : undefined });
  const mergedViews = mergeTravelChannelSettings(statuses, context.rows || [], now());
  const settingsReady = context.settingsReady !== false;
  const views = settingsReady
    ? mergedViews
    : mergedViews.map(view => ({
        ...view,
        enabled: false,
        isDefault: false,
        state: 'disabled' as const,
        reason: '渠道配置读取失败，本次查询已暂停，请管理员检查配置后重试。',
      }));
  const selection = selectChannelsForKind(views, 'flight', input.channels);
  if (selection.unknown.length) throw new Error(`未知渠道：${selection.unknown.join('、')}`);
  const selectedViews = selection.selected.filter(view => !customerView || travelChannelCustomerEligible(view.id, 'flight'));
  const rows: FlightComparisonRow[] = [];
  const observations: TravelChannelObservation[] = [];
  const tasks: Array<Promise<void>> = [];
  for (const view of selectedViews) {
    const label = customerView
      ? (customerTravelChannelLabel(view.id, view.label) || view.label)
      : view.label;
    const preflight = selectedViewResultMessage(view, 'flight');
    if (preflight) {
      const preflightStatus = activePriceCapability(view, 'flight') ? rowStatusForView(view) : 'not_applicable';
      rows.push({
        ...(customerView ? {} : { channel_id: view.id }),
        channel_label: label,
        status: preflightStatus,
        message: customerView ? customerRowMessage(preflightStatus) : preflight,
        retrieved_at: now().toISOString(),
        ...(customerView ? {} : { latency_ms: 0 }),
        itineraries: [],
      });
      continue;
    }
    tasks.push((async () => {
      const result = await runFlightAdapter(view, input, context);
      observations.push({
          channelId: view.id,
          status: result.status === 'error' ? 'failed' : 'success',
          latencyMs: result.latencyMs,
          checkedAt: result.retrievedAt,
          message: result.status === 'error' ? (result.errorCode || 'QUERY_FAILED') : '',
      });
      if (customerView) {
        const shaped = result.offers.map(item => buildCustomerFlight(item, view.id)).filter((item): item is FlightComparisonRow['itineraries'][number] => item !== null);
        const status: ComparisonRowStatus = result.status === 'ok'
          ? (shaped.length ? 'ok' : 'unavailable')
          : result.status === 'error' ? 'unavailable' : result.status;
        rows.push({
          channel_id: view.id,
          channel_label: label,
          status,
          message: customerRowMessage(status, result.offers.length > 0),
          retrieved_at: result.retrievedAt,
          itineraries: shaped,
        });
        return;
      }
      const shaped = result.offers.map(buildInternalFlight);
      rows.push({
        channel_id: view.id,
        channel_label: label,
        status: result.status,
        message: neutralized(result.message || '', view.label) || '',
        retrieved_at: result.retrievedAt,
        latency_ms: result.latencyMs,
        ...(result.errorCode ? { error_code: result.errorCode } : {}),
        itineraries: shaped,
      });
    })());
  }
  const viewById = new Map(views.map(view => [view.id, view]));
  if (selection.mode === 'requested' && !customerView) {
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
  rows.sort((a, b) => (order.get(a.channel_id || '') ?? 999) - (order.get(b.channel_id || '') ?? 999));
  const finalRows: FlightComparisonRow[] = customerView
    ? rows.map(({ channel_id: _channelId, latency_ms: _latency, error_code: _errorCode, ...row }) => row)
    : rows;
  const internalNotes = [
    '只读机票现金价：不占位、不出票、不支付，也不写入订单、GMV 或收款。',
    '不同渠道的航司、时刻、行李、退改和是否联程不同，不能只按最低价判断同条件；请逐项核对。',
    '公开机票渠道已关闭隐藏城市票和虚拟联程；另一机票渠道只使用只读搜索工具，反馈/写入工具不在白名单。',
    '显式指定的渠道若查不到或缺少输入，会保留对应行。',
  ];
  const customerNotes = [
    '只读机票参考价：不占位、不出票、不支付，也不写入订单、GMV 或收款。',
    '不同渠道的航司、时刻、行李和退改条件可能不同，请逐项核对，不要只按最低价判断同条件。',
    '对客报价最终以出票确认为准。',
  ];
  if (!finalRows.length) {
    internalNotes.push('没有可用且启用的机票渠道；请在设置 → AI 渠道管理中启用渠道，或明确指定渠道。');
    customerNotes.push('当前没有可用的对客机票渠道。');
  }
  return {
    kind: 'flight_channel_comparison',
    query: customerView ? {
      origin: input.origin,
      destination: input.destination,
      departure_date: input.departureDate,
      return_date: input.returnDate || null,
      adults,
      children,
      infants,
      cabin_class: input.cabinClass || null,
      currency,
    } : {
      origin: input.origin,
      destination: input.destination,
      departure_date: input.departureDate,
      return_date: input.returnDate || null,
      adults,
      children,
      infants,
      cabin_class: input.cabinClass || null,
      currency,
      channels_mode: selection.mode,
      requested_channels: selection.mode === 'requested' ? selection.requested : [],
    },
    retrieved_at: now().toISOString(),
    rows: finalRows,
    customer_pricing: customerView,
    read_only: true,
    notes: customerView ? customerNotes : internalNotes,
    ...(customerView ? { customer_sanitized: true } : {}),
  };
}

function buildInternalActivity(item: ActivityOffer): ActivityComparisonRow['experiences'][number] | null {
  if (!(item.fromPrice && item.fromPrice > 0)) return null;
  return {
    title: item.title,
    code: item.code,
    from_price: item.fromPrice,
    currency: item.currency,
    rating: item.rating,
    review_count: item.reviewCount,
    duration_minutes: item.durationMinutes,
    free_cancellation: item.freeCancellation,
    category: item.category,
    price_note: neutralized(item.priceNote, '活动渠道'),
  };
}

function buildCustomerActivity(item: ActivityOffer, channelId: string): ActivityComparisonRow['experiences'][number] | null {
  if (!item.currency) return null;
  const fromPrice = customerActivityPrice(channelId, item.fromPrice);
  if (fromPrice === null) return null;
  return {
    title: item.title,
    from_price: fromPrice,
    currency: item.currency,
    rating: item.rating,
    review_count: item.reviewCount,
    duration_minutes: item.durationMinutes,
    free_cancellation: item.freeCancellation,
    category: item.category,
    price_note: '对客参考价；具体场次、人数和取消条款以活动确认为准。',
    is_customer_price: true,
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
  const currency = String(input.currency || 'CNY').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('币种需为三位 ISO 代码');
  const statuses = travelChannelStatuses(env, { authorized: context.flybestToken ? { flybest: true } : undefined });
  const mergedViews = mergeTravelChannelSettings(statuses, context.rows || [], now());
  const settingsReady = context.settingsReady !== false;
  const views = settingsReady
    ? mergedViews
    : mergedViews.map(view => ({
        ...view,
        enabled: false,
        isDefault: false,
        state: 'disabled' as const,
        reason: '渠道配置读取失败，本次查询已暂停，请管理员检查配置后重试。',
      }));
  const selection = selectChannelsForKind(views, 'activity', input.channels);
  if (selection.unknown.length) throw new Error(`未知渠道：${selection.unknown.join('、')}`);
  const selectedViews = selection.selected.filter(view => !customerView || travelChannelCustomerEligible(view.id, 'activity'));
  const rows: ActivityComparisonRow[] = [];
  const observations: TravelChannelObservation[] = [];
  const tasks: Array<Promise<void>> = [];
  for (const view of selectedViews) {
    const label = customerView
      ? (customerTravelChannelLabel(view.id, view.label) || view.label)
      : view.label;
    const preflight = selectedViewResultMessage(view, 'activity');
    if (preflight) {
      const preflightStatus = activePriceCapability(view, 'activity') ? rowStatusForView(view) : 'not_applicable';
      rows.push({
        ...(customerView ? {} : { channel_id: view.id }),
        channel_label: label,
        status: preflightStatus,
        message: customerView ? customerRowMessage(preflightStatus) : preflight,
        retrieved_at: now().toISOString(),
        ...(customerView ? {} : { latency_ms: 0 }),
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
      observations.push({
          channelId: view.id,
          status: result.status === 'error' ? 'failed' : 'success',
          latencyMs: result.latencyMs,
          checkedAt: result.retrievedAt,
          message: result.status === 'error' ? (result.errorCode || 'QUERY_FAILED') : '',
      });
      if (customerView) {
        const shaped = result.offers.map(item => buildCustomerActivity(item, view.id)).filter((item): item is ActivityComparisonRow['experiences'][number] => item !== null);
        const status: ComparisonRowStatus = result.status === 'ok'
          ? (shaped.length ? 'ok' : 'unavailable')
          : result.status === 'error' ? 'unavailable' : result.status;
        rows.push({
          channel_id: view.id,
          channel_label: label,
          status,
          message: customerRowMessage(status, result.offers.length > 0),
          retrieved_at: result.retrievedAt,
          experiences: shaped,
        });
        return;
      }
      const shaped = result.offers.map(buildInternalActivity).filter((item): item is ActivityComparisonRow['experiences'][number] => item !== null);
      rows.push({
        channel_id: view.id,
        channel_label: label,
        status: result.status,
        message: neutralized(result.message || '', view.label) || '',
        retrieved_at: result.retrievedAt,
        latency_ms: result.latencyMs,
        ...(result.errorCode ? { error_code: result.errorCode } : {}),
        experiences: shaped,
      });
    })());
  }
  const viewById = new Map(views.map(view => [view.id, view]));
  if (selection.mode === 'requested' && !customerView) {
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
  rows.sort((a, b) => (order.get(a.channel_id || '') ?? 999) - (order.get(b.channel_id || '') ?? 999));
  const finalRows: ActivityComparisonRow[] = customerView
    ? rows.map(({ channel_id: _channelId, latency_ms: _latency, error_code: _errorCode, ...row }) => row)
    : rows;
  const internalNotes = [
    '只读活动起价：不预订、不占位、不支付。',
    '不同活动的内容、时长、人数、税费与取消条款不同，起价不能直接当作同条件比较。',
    '显式指定的渠道若查不到或缺少输入，会保留对应行。',
  ];
  const customerNotes = [
    '只读活动起价：不预订、不占位、不支付。',
    '不同活动的内容、时长、人数、税费与取消条款不同，起价不能直接当作同条件比较。',
    '对客报价最终以奢隐确认为准。',
  ];
  if (!finalRows.length) {
    internalNotes.push('没有可用且启用的活动渠道；请在设置 → AI 渠道管理中启用渠道，或明确指定渠道。');
    customerNotes.push('当前没有可用的对客活动渠道。');
  }
  return {
    kind: 'activity_channel_comparison',
    query: customerView ? {
      search_term: input.searchTerm,
      start_date: input.startDate,
      end_date: endDate,
      currency,
      locale: input.locale || 'en-US',
    } : {
      search_term: input.searchTerm,
      start_date: input.startDate,
      end_date: endDate,
      currency,
      locale: input.locale || 'en-US',
      channels_mode: selection.mode,
      requested_channels: selection.mode === 'requested' ? selection.requested : [],
    },
    retrieved_at: now().toISOString(),
    rows: finalRows,
    customer_pricing: customerView,
    read_only: true,
    notes: customerView ? customerNotes : internalNotes,
    ...(customerView ? { customer_sanitized: true } : {}),
  };
}

/**
 * Load runtime channel preferences for one request. Requires a service-role
 * client; never call it from browser. OAuth tokens are read here only to know
 * whether FlyBest is authorized. Refresh happens lazily inside the FlyBest
 * adapter after it has been selected and passed the enabled preflight.
 */
export async function loadTravelComparisonRuntime(
  adminClient: any,
  env: EnvReader = runtimeEnv,
  options: { userId?: string } = {},
): Promise<Pick<TravelComparisonContext, 'rows' | 'flybestToken' | 'settingsReady' | 'settingsError' | 'confirmedHotelProfiles' | 'currencyRates'>> {
  const settings = await loadTravelChannelSettings(adminClient);
  if (!adminClient?.from) {
    return {
      rows: settings.rows,
      flybestToken: null,
      settingsReady: false,
      settingsError: settings.error || '数据库客户端不可用',
      confirmedHotelProfiles: [],
      currencyRates: await loadCurrencyExchangeRates(adminClient),
    };
  }
  const stored = await loadStoredOAuthToken(adminClient, 'flybest');
  const currencyRates = await loadCurrencyExchangeRates(adminClient);
  let confirmedHotelProfiles: ConfirmedHotelProfile[] = [];
  if (options.userId) {
    try {
      const { data, error } = await adminClient
        .from('hotel_profiles')
        .select('*')
        .eq('user_id', options.userId);
      if (!error && Array.isArray(data)) {
        confirmedHotelProfiles = data
          .filter((row: unknown) => Boolean(row) && typeof row === 'object')
          .map((row: Record<string, unknown>) => ({
            city: typeof row.city === 'string' ? row.city : undefined,
            hotelName: String(row.hotel_name || '').trim(),
            hotelNameEn: typeof row.hotel_name_en === 'string' ? row.hotel_name_en : undefined,
                providerId: typeof row.provider_id === 'string' && row.provider_id.trim() ? row.provider_id.trim() : undefined,
                aliases: Array.isArray(row.aliases) ? row.aliases.map((item: unknown) => String(item)).filter(Boolean) : [],
                chainCode: typeof row.chain_code === 'string' && row.chain_code.trim() ? row.chain_code.trim() : undefined,
                hotelCode: typeof row.hotel_code === 'string' && row.hotel_code.trim() ? row.hotel_code.trim() : undefined,
                sabreCode: typeof row.sabre_code === 'string' && row.sabre_code.trim() ? row.sabre_code.trim() : undefined,
                directrateHotelCode: typeof row.directrate_hotel_code === 'string' && row.directrate_hotel_code.trim()
                  ? row.directrate_hotel_code.trim()
                  : undefined,
                loyaltyProgram: typeof row.loyalty_program === 'string' && row.loyalty_program.trim()
                  ? row.loyalty_program.trim().toLowerCase()
                  : undefined,
                pointsEligibility: normalizeEligibility(row.points_eligibility),
                perksEligibility: normalizeEligibility(row.perks_eligibility),
                eligibilityVerifiedAt: typeof row.eligibility_verified_at === 'string' ? row.eligibility_verified_at : undefined,
                profileVerifiedAt: typeof row.profile_verified_at === 'string' ? row.profile_verified_at : undefined,
                matchKey: typeof row.match_key === 'string' ? row.match_key : undefined,
                countryCode: typeof row.country_code === 'string' && row.country_code.trim() ? row.country_code.trim() : undefined,
                sabreIdentityStatus: ['unverified', 'verified', 'pending_confirmation', 'suspended'].includes(String(row.sabre_identity_status))
                  ? String(row.sabre_identity_status) as ConfirmedHotelProfile['sabreIdentityStatus']
                  : undefined,
                sabreIdentitySource: typeof row.sabre_identity_source === 'string' && row.sabre_identity_source.trim()
                  ? row.sabre_identity_source.trim()
                  : undefined,
                sabreIdentityAid: typeof row.sabre_identity_aid === 'string' && row.sabre_identity_aid.trim()
                  ? row.sabre_identity_aid.trim()
                  : undefined,
                sabreVerifiedAt: typeof row.sabre_verified_at === 'string' ? row.sabre_verified_at : undefined,
                sabreValidationNote: typeof row.sabre_validation_note === 'string' && row.sabre_validation_note.trim()
                  ? row.sabre_validation_note.trim()
                  : undefined,
                sabreManualLock: row.sabre_manual_lock === true,
                identityVersion: Number.isFinite(Number(row.identity_version)) ? Math.trunc(Number(row.identity_version)) : undefined,
              }))
          .filter((row: ConfirmedHotelProfile) => Boolean(row.hotelName));
      }
    } catch {
      // The pending hotel profile table is optional; identity matching still
      // validates city + name without it.
    }
  }
  return {
    rows: settings.rows,
    flybestToken: stored ? { accessToken: stored.accessToken, expiresAt: stored.expiresAt } : null,
    settingsReady: settings.schemaReady,
    ...(settings.error ? { settingsError: settings.error } : {}),
    confirmedHotelProfiles,
    currencyRates,
  };
}
