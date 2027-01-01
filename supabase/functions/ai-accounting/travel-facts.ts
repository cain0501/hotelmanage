/**
 * Server-side travel quote facts.
 *
 * The model may choose which plans to discuss (through fact_ref citations),
 * but it must not author the numbers, conditions or conclusions. This module
 * annotates model-facing results with stable references, builds a fact book
 * from the authoritative result objects, supersedes stale rows after a
 * refresh/re-query, and renders the final answer itself.
 */

type Rec = Record<string, unknown>;

export type TravelFactAudience = 'internal' | 'customer';

export type TravelFactScope = {
  service: 'hotel' | 'flight' | 'activity';
  hotel_name?: string;
  hotel_name_en?: string;
  city?: string;
  country?: string;
  check_in?: string;
  check_out?: string;
  nights?: number;
  rooms?: number;
  adults?: number;
  children?: number;
  child_ages?: number[];
  room_keyword?: string;
  destination?: string;
  place_type?: string;
  origin?: string;
  departure_date?: string;
  return_date?: string;
  adults_short?: number;
  infants?: number;
  cabin_class?: string;
  search_term?: string;
  start_date?: string;
  end_date?: string;
};

export type TravelFactItemType =
  | 'hotel_offer'
  | 'hotel_rate'
  | 'hotel_candidate'
  | 'flight_itinerary'
  | 'activity_experience';

export type TravelFactItem = {
  fact_ref: string;
  batch_id: string;
  item_type: TravelFactItemType;
  item: Rec;
  channel_label: string;
  channel_id?: string;
  status: string;
  message?: string;
  retrieved_at?: string;
  scope_id: string;
  scope: TravelFactScope;
  context_only: boolean;
};

export type TravelFactRow = {
  channel_key: string;
  channel_label: string;
  channel_id?: string;
  status: string;
  message?: string;
  retrieved_at?: string;
  items: TravelFactItem[];
};

export type TravelFactBatch = {
  batch_id: string;
  kind: string;
  scope_id: string;
  scope: TravelFactScope;
  context_only: boolean;
  rows: TravelFactRow[];
};

export type TravelFactBook = {
  audience: TravelFactAudience;
  context_only: boolean;
  batches: TravelFactBatch[];
  rows: TravelFactRow[];
  items: TravelFactItem[];
  byRef: Map<string, TravelFactItem>;
};

export type TravelFactSource = {
  batchId: string;
  reference: Rec;
  contextOnly?: boolean;
};

const isRec = (value: unknown): value is Rec =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const asText = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';

const asNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const asBool = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const normalName = (value: unknown): string =>
  asText(value).normalize('NFKC').toLowerCase().replace(/[\s,，、.。·_\-()（）/]+/g, '');

const stayNights = (checkIn?: string, checkOut?: string): number | undefined => {
  if (!checkIn || !checkOut) return undefined;
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return undefined;
  return Math.round((end - start) / 86400000);
};

function annotateRowItems(reference: Rec, batchId: string, itemKey: string, prefix: string): void {
  const rows = Array.isArray(reference.rows) ? reference.rows : [];
  rows.forEach((row, rowIndex) => {
    if (!isRec(row)) return;
    const items = Array.isArray(row[itemKey]) ? row[itemKey] : [];
    items.forEach((item, index) => {
      if (isRec(item)) item.fact_ref = `${batchId}.R${rowIndex + 1}.${prefix}${index + 1}`;
    });
  });
}

/**
 * Clone a model-facing travel reference and add fact_ref citations. The
 * returned copy is safe to send to the model; the original result object used
 * by the UI is never mutated.
 */
export function annotateTravelReference(reference: Rec, batchId: string): Rec {
  const copy = clone(reference);
  copy.fact_batch_id = batchId;
  const kind = asText(copy.kind);
  if (kind === 'hotel_channel_comparison') annotateRowItems(copy, batchId, 'offers', 'O');
  else if (kind === 'flight_channel_comparison') annotateRowItems(copy, batchId, 'itineraries', 'F');
  else if (kind === 'activity_channel_comparison') annotateRowItems(copy, batchId, 'experiences', 'E');
  else if (kind === 'hotel_rate_plans') {
    const rates = Array.isArray(copy.rates) ? copy.rates : [];
    rates.forEach((rate, index) => {
      if (isRec(rate)) rate.fact_ref = `${batchId}.P${index + 1}`;
    });
  } else if (kind === 'hotel_reference_search') {
    const hotels = Array.isArray(copy.hotels) ? copy.hotels : [];
    hotels.forEach((hotel, index) => {
      if (isRec(hotel)) hotel.fact_ref = `${batchId}.H${index + 1}`;
    });
  }
  return copy;
}

/**
 * Annotate the model-facing copy of recent_travel_context. The browser's
 * actual context object is left alone so draft creation and protection checks
 * keep reading the normalized shape they already use.
 */
export function annotateRecentTravelContext(context: Rec | null): Rec | null {
  if (!isRec(context)) return null;
  const copy = clone(context);
  copy.fact_batch_id = 'C';
  const rows = Array.isArray(copy.rows) ? copy.rows : [];
  const byLabelAndId = new Map<string, string>();
  const byId = new Map<string, string[]>();
  rows.forEach((row, rowIndex) => {
    if (!isRec(row)) return;
    const label = asText(row.channel_label);
    const offers = Array.isArray(row.offers) ? row.offers : [];
    offers.forEach((offer, offerIndex) => {
      if (!isRec(offer)) return;
      const ref = `C.R${rowIndex + 1}.O${offerIndex + 1}`;
      offer.fact_ref = ref;
      const offerId = asText(offer.offer_id);
      if (!offerId) return;
      byLabelAndId.set(`${label}\u0000${offerId}`, ref);
      const list = byId.get(offerId) || [];
      list.push(ref);
      byId.set(offerId, list);
    });
  });
  const display = Array.isArray(copy.display_order) ? copy.display_order : [];
  display.forEach((entry) => {
    if (!isRec(entry)) return;
    const offerId = asText(entry.offer_id);
    if (!offerId) return;
    const label = asText(entry.channel_label);
    const direct = byLabelAndId.get(`${label}\u0000${offerId}`);
    if (direct) entry.fact_ref = direct;
    else {
      const candidates = byId.get(offerId) || [];
      if (candidates.length === 1) entry.fact_ref = candidates[0];
    }
  });
  return copy;
}

function hotelScope(query: Rec, fallbackNights?: number): TravelFactScope {
  const checkIn = asText(query.check_in) || undefined;
  const checkOut = asText(query.check_out) || undefined;
  return {
    service: 'hotel',
    hotel_name: asText(query.hotel_name) || undefined,
    hotel_name_en: asText(query.hotel_name_en) || undefined,
    city: asText(query.city) || undefined,
    country: asText(query.country).toUpperCase() || undefined,
    check_in: checkIn,
    check_out: checkOut,
    nights: asNumber(query.nights) ?? fallbackNights ?? stayNights(checkIn, checkOut),
    rooms: asNumber(query.rooms),
    adults: asNumber(query.adults_per_room) ?? asNumber(query.adults) ?? asNumber(query.guests),
    children: asNumber(query.children),
    child_ages: Array.isArray(query.child_ages)
      ? query.child_ages.map(value => Number(value)).filter(Number.isFinite)
      : undefined,
    room_keyword: asText(query.room_keyword) || undefined,
  };
}

function hotelRateScope(reference: Rec): TravelFactScope {
  return hotelScope({
    hotel_name: reference.hotel_name,
    hotel_name_en: reference.hotel_name_en,
    city: reference.city,
    country: reference.country,
    check_in: reference.check_in,
    check_out: reference.check_out,
    nights: reference.nights,
    rooms: reference.rooms,
    guests: reference.guests,
    children: reference.children,
    child_ages: reference.child_ages,
    room_keyword: reference.room_keyword_filter,
  });
}

function hotelSearchScope(query: Rec): TravelFactScope {
  return {
    service: 'hotel',
    destination: asText(query.destination) || undefined,
    place_type: asText(query.place_type) || undefined,
    check_in: asText(query.check_in) || undefined,
    check_out: asText(query.check_out) || undefined,
    nights: stayNights(asText(query.check_in) || undefined, asText(query.check_out) || undefined),
    rooms: asNumber(query.rooms),
    adults: asNumber(query.guests),
    children: asNumber(query.children),
    child_ages: Array.isArray(query.child_ages)
      ? query.child_ages.map(value => Number(value)).filter(Number.isFinite)
      : undefined,
  };
}

function flightScope(query: Rec): TravelFactScope {
  return {
    service: 'flight',
    origin: asText(query.origin).toUpperCase() || undefined,
    destination: asText(query.destination).toUpperCase() || undefined,
    departure_date: asText(query.departure_date) || undefined,
    return_date: asText(query.return_date) || undefined,
    adults_short: asNumber(query.adults),
    children: asNumber(query.children),
    infants: asNumber(query.infants),
    cabin_class: asText(query.cabin_class) || undefined,
  };
}

function activityScope(query: Rec): TravelFactScope {
  return {
    service: 'activity',
    search_term: asText(query.search_term) || undefined,
    start_date: asText(query.start_date) || undefined,
    end_date: asText(query.end_date) || undefined,
  };
}

function scopeKey(scope: TravelFactScope): string {
  if (scope.service === 'flight') {
    return JSON.stringify([
      'flight',
      (scope.origin || '').toUpperCase(),
      (scope.destination || '').toUpperCase(),
      scope.departure_date || '',
      scope.return_date || '',
      scope.adults_short ?? '',
      scope.children ?? '',
      scope.infants ?? '',
      (scope.cabin_class || '').toLowerCase(),
    ]);
  }
  if (scope.service === 'activity') {
    return JSON.stringify([
      'activity',
      (scope.search_term || '').toLowerCase(),
      scope.start_date || '',
      scope.end_date || '',
    ]);
  }
  return JSON.stringify([
    'hotel',
    normalName(scope.hotel_name),
    normalName(scope.hotel_name_en),
    normalName(scope.city),
    (scope.country || '').toUpperCase(),
    scope.check_in || '',
    scope.check_out || '',
    scope.nights ?? '',
    scope.rooms ?? '',
    scope.adults ?? '',
    scope.children ?? '',
    Array.isArray(scope.child_ages) ? scope.child_ages.join(',') : '',
    (scope.room_keyword || '').toLowerCase(),
    (scope.destination || '').toLowerCase(),
    scope.place_type || '',
  ]);
}

function rowChannelKey(audience: TravelFactAudience, row: Rec): string {
  const id = asText(row.channel_id);
  if (audience === 'internal' && id) return `id:${id}`;
  const label = asText(row.channel_label) || id || 'unknown';
  return `label:${label}`;
}

function itemTypeForRow(kind: string): TravelFactItemType {
  if (kind === 'flight_channel_comparison') return 'flight_itinerary';
  if (kind === 'activity_channel_comparison') return 'activity_experience';
  return 'hotel_offer';
}

function rowItems(
  kind: string,
  row: Rec,
  batchId: string,
  scopeId: string,
  scope: TravelFactScope,
  contextOnly: boolean,
  audience: TravelFactAudience,
): TravelFactItem[] {
  const field = kind === 'flight_channel_comparison'
    ? 'itineraries'
    : kind === 'activity_channel_comparison' ? 'experiences' : 'offers';
  const rawItems = (Array.isArray(row[field]) ? row[field] : [])
    .filter(isRec)
    .filter(item => !(audience === 'customer' && asText(item.price_kind) === 'points'));
  const channelLabel = asText(row.channel_label);
  const channelId = audience === 'internal' ? asText(row.channel_id) || undefined : undefined;
  const status = asText(row.status) || 'ok';
  const message = asText(row.message) || undefined;
  const retrievedAt = asText(row.retrieved_at) || undefined;
  return rawItems.map((item) => ({
    fact_ref: asText(item.fact_ref),
    batch_id: batchId,
    item_type: itemTypeForRow(kind),
    item,
    channel_label: channelLabel,
    ...(channelId ? { channel_id: channelId } : {}),
    status,
    ...(message ? { message } : {}),
    ...(retrievedAt ? { retrieved_at: retrievedAt } : {}),
    scope_id: scopeId,
    scope,
    context_only: contextOnly,
  })).filter(item => Boolean(item.fact_ref));
}

function makeRow(audience: TravelFactAudience, kind: string, row: Rec, batchId: string, scopeId: string, scope: TravelFactScope, contextOnly: boolean): TravelFactRow {
  const items = rowItems(kind, row, batchId, scopeId, scope, contextOnly, audience);
  return {
    channel_key: rowChannelKey(audience, row),
    channel_label: asText(row.channel_label) || (audience === 'internal' ? asText(row.channel_id) : '渠道'),
    ...(audience === 'internal' && asText(row.channel_id) ? { channel_id: asText(row.channel_id) } : {}),
    status: asText(row.status) || 'ok',
    ...(asText(row.message) ? { message: asText(row.message) } : {}),
    ...(asText(row.retrieved_at) ? { retrieved_at: asText(row.retrieved_at) } : {}),
    items,
  };
}

function currentContextItems(reference: Rec): TravelFactItem[] {
  const audience: TravelFactAudience = reference.audience === 'customer' ? 'customer' : 'internal';
  const rows = Array.isArray(reference.rows) ? reference.rows.filter(isRec) : [];
  const uiState = isRec(reference.ui_state) ? reference.ui_state : {};
  const visible = Array.isArray(uiState.visible_offer_ids)
    ? new Set(uiState.visible_offer_ids.map(value => asText(value)).filter(Boolean))
    : null;
  const scope = hotelScope(isRec(reference.query) ? reference.query : {});
  const scopeId = scopeKey(scope);
  const batchId = 'C';
  const items: TravelFactItem[] = [];
  rows.forEach((row) => {
    const channelLabel = asText(row.channel_label) || '渠道';
    const channelId = audience === 'internal' ? asText(row.channel_id) || undefined : undefined;
    const offers = Array.isArray(row.offers) ? row.offers.filter(isRec) : [];
    for (const offer of offers) {
      if (audience === 'customer' && asText(offer.price_kind) === 'points') continue;
      if (visible && !visible.has(asText(offer.offer_id))) continue;
      const ref = asText(offer.fact_ref);
      if (!ref) continue;
      items.push({
        fact_ref: ref,
        batch_id: batchId,
        item_type: 'hotel_offer',
        item: offer,
        channel_label: channelLabel,
        ...(channelId ? { channel_id: channelId } : {}),
        status: asText(row.status) || 'ok',
        ...(asText(row.message) ? { message: asText(row.message) } : {}),
        ...(asText(row.retrieved_at) ? { retrieved_at: asText(row.retrieved_at) } : {}),
        scope_id: scopeId,
        scope,
        context_only: true,
      });
    }
  });
  return items;
}

/**
 * Build the current fact book. Comparison rows are merged per (query scope,
 * channel), so a single-channel refresh replaces only that channel while a
 * changed hotel/date creates a separate scope. A rate-plan/search batch
 * replaces the prior batch for the same scope.
 */
export function buildTravelFactBook(
  sources: TravelFactSource[],
  options: { audience: TravelFactAudience },
): TravelFactBook {
  const audience = options.audience;
  const batches: TravelFactBatch[] = [];
  const current = new Map<string, TravelFactRow>();
  const order: string[] = [];
  const setCurrent = (key: string, row: TravelFactRow): void => {
    if (!current.has(key)) order.push(key);
    current.set(key, row);
  };
  const contextSources = sources.filter(source => source.contextOnly === true);
  const toolSources = sources.filter(source => source.contextOnly !== true);
  const contextOnly = contextSources.length > 0 && toolSources.length === 0;
  const activeSources = contextOnly ? [] : toolSources;

  for (const source of activeSources) {
    const reference = source.reference;
    const kind = asText(reference.kind);
    const batchId = asText(reference.fact_batch_id) || source.batchId;
    const isContext = source.contextOnly === true;

    if (kind === 'hotel_channel_comparison' || kind === 'flight_channel_comparison' || kind === 'activity_channel_comparison') {
      const query = isRec(reference.query) ? reference.query : {};
      const scope = kind === 'flight_channel_comparison'
        ? flightScope(query)
        : kind === 'activity_channel_comparison' ? activityScope(query) : hotelScope(query);
      const scopeId = scopeKey(scope);
      const rows = (Array.isArray(reference.rows) ? reference.rows : []).filter(isRec).map(row =>
        makeRow(audience, kind, row, batchId, scopeId, scope, isContext));
      batches.push({ batch_id: batchId, kind, scope_id: scopeId, scope, context_only: isContext, rows });
      for (const row of rows) {
        // A single result is used on its own; when the same scope is re-queried
        // only the new channel row replaces that channel's previous row.
        setCurrent(`${scopeId}\u0000${row.channel_key}`, row);
      }
      continue;
    }

    if (kind === 'hotel_rate_plans') {
      const scope = hotelRateScope(reference);
      const scopeId = scopeKey(scope);
      const items = (Array.isArray(reference.rates) ? reference.rates : []).filter(isRec).map((item) => ({
        fact_ref: asText(item.fact_ref),
        batch_id: batchId,
        item_type: 'hotel_rate' as const,
        item,
        channel_label: asText(reference.channel_label) || (audience === 'internal' ? asText(reference.channel_id) : '渠道'),
        ...(audience === 'internal' && asText(reference.channel_id) ? { channel_id: asText(reference.channel_id) } : {}),
        status: 'ok',
        ...(asText(reference.retrieved_at) ? { retrieved_at: asText(reference.retrieved_at) } : {}),
        scope_id: scopeId,
        scope,
        context_only: isContext,
      })).filter(item => Boolean(item.fact_ref));
      const row: TravelFactRow = {
        channel_key: `batch:${scopeId}`,
        channel_label: asText(reference.channel_label) || (audience === 'internal' ? asText(reference.channel_id) || '渠道' : '渠道'),
        ...(audience === 'internal' && asText(reference.channel_id) ? { channel_id: asText(reference.channel_id) } : {}),
        status: 'ok',
        ...(asText(reference.retrieved_at) ? { retrieved_at: asText(reference.retrieved_at) } : {}),
        items,
      };
      batches.push({ batch_id: batchId, kind, scope_id: scopeId, scope, context_only: isContext, rows: [row] });
      setCurrent(`${scopeId}\u0000${row.channel_key}`, row);
      continue;
    }

    if (kind === 'hotel_reference_search') {
      const query = isRec(reference.query) ? reference.query : {};
      const scope = hotelSearchScope(query);
      const scopeId = scopeKey(scope);
      const items = (Array.isArray(reference.hotels) ? reference.hotels : []).filter(isRec).map((item) => ({
        fact_ref: asText(item.fact_ref),
        batch_id: batchId,
        item_type: 'hotel_candidate' as const,
        item,
        channel_label: asText(reference.channel_label) || (audience === 'internal' ? asText(reference.channel_id) : '渠道'),
        ...(audience === 'internal' && asText(reference.channel_id) ? { channel_id: asText(reference.channel_id) } : {}),
        status: 'ok',
        ...(asText(reference.retrieved_at) ? { retrieved_at: asText(reference.retrieved_at) } : {}),
        scope_id: scopeId,
        scope,
        context_only: isContext,
      })).filter(item => Boolean(item.fact_ref));
      const row: TravelFactRow = {
        channel_key: `batch:${scopeId}`,
        channel_label: asText(reference.channel_label) || (audience === 'internal' ? asText(reference.channel_id) || '渠道' : '渠道'),
        ...(audience === 'internal' && asText(reference.channel_id) ? { channel_id: asText(reference.channel_id) } : {}),
        status: 'ok',
        ...(asText(reference.retrieved_at) ? { retrieved_at: asText(reference.retrieved_at) } : {}),
        items,
      };
      batches.push({ batch_id: batchId, kind, scope_id: scopeId, scope, context_only: isContext, rows: [row] });
      setCurrent(`${scopeId}\u0000${row.channel_key}`, row);
      continue;
    }
  }

  if (contextOnly) {
    const contextSource = contextSources[0];
    if (contextSource) {
      const items = currentContextItems(contextSource.reference);
      // Group by row so default selection can still take one item per row.
      for (const item of items) {
        const rowKey = `${item.scope_id}\u0000label:${item.channel_label}`;
        let row = current.get(rowKey);
        if (!row) {
          row = {
            channel_key: `label:${item.channel_label}`,
            channel_label: item.channel_label,
            status: item.status,
            ...(item.message ? { message: item.message } : {}),
            ...(item.retrieved_at ? { retrieved_at: item.retrieved_at } : {}),
            items: [],
          };
          setCurrent(rowKey, row);
        }
        row.items.push(item);
      }
    }
  }

  const rows = order.map(key => current.get(key)).filter((row): row is TravelFactRow => Boolean(row));
  const items = rows.flatMap(row => row.items);
  const byRef = new Map(items.map(item => [item.fact_ref, item]));
  return {
    audience,
    context_only: contextOnly,
    batches,
    rows,
    items,
    byRef,
  };
}

export function isCustomerSafeTravelReference(reference: unknown): boolean {
  return isRec(reference)
    && reference.customer_pricing === true
    && reference.customer_sanitized === true;
}

export function isQuoteBearingTravelReference(reference: unknown): boolean {
  if (!isRec(reference)) return false;
  return ['hotel_channel_comparison', 'hotel_rate_plans', 'hotel_reference_search', 'flight_channel_comparison', 'activity_channel_comparison']
    .includes(asText(reference.kind));
}

export function extractTravelFactRefs(value: unknown): string[] {
  const refs: string[] = [];
  const add = (raw: unknown): void => {
    const text = asText(raw);
    if (text && !refs.includes(text)) refs.push(text);
  };
  if (!Array.isArray(value)) return refs;
  for (const entry of value.slice(0, 32)) {
    if (typeof entry === 'string') add(entry);
    else if (isRec(entry)) add(entry.fact_ref ?? entry.ref);
  }
  return refs;
}

const BREAKFAST_LABELS: Record<number, string> = {
  0: '无早',
  1: '单早',
  2: '双早',
  4: '早餐 4 份',
};

const CANCEL_LABELS: Record<string, string> = {
  non_refundable: '不可退',
  free_cancel: '可免费取消',
  conditional: '有条件取消',
  unknown: '退改待核',
};

function formatNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function money(value: unknown, currency?: string): string {
  const amount = asNumber(value);
  if (amount === undefined) return '';
  const code = asText(currency).toUpperCase();
  return code ? `${code} ${formatNumber(amount)}` : `${formatNumber(amount)}（币种未标明）`;
}

function priceText(item: TravelFactItem, audience: TravelFactAudience): string {
  const record = item.item;
  const currency = asText(record.currency) || asText(record.points_value_currency);
  if (item.item_type === 'hotel_candidate') {
    const referencePrice = isRec(record.reference_price) ? record.reference_price : {};
    const amount = asNumber(referencePrice.amount) ?? asNumber(record.reference_price_amount);
    return amount !== undefined
      ? `参考起价 ${money(amount, asText(referencePrice.currency) || currency)}/晚（仅参考，不含锁价）`
      : '参考价未返回';
  }
  if (item.item_type === 'flight_itinerary') {
    const price = money(record.price, asText(record.currency) || currency);
    return price ? `单人参考价 ${price}` : '价格未返回';
  }
  if (item.item_type === 'activity_experience') {
    const price = money(record.from_price, asText(record.currency) || currency);
    return price ? `起价 ${price}` : '起价未返回';
  }
  if (asText(record.price_kind) === 'points') {
    const parts: string[] = [];
    const perNight = asNumber(record.points_per_night);
    const total = asNumber(record.points_total);
    if (perNight !== undefined) parts.push(`${formatNumber(perNight)} 分/晚`);
    if (total !== undefined) parts.push(`全程 ${formatNumber(total)} 分`);
    if (!perNight && !total) parts.push('积分数未返回');
    if (audience === 'internal') {
      const pointsCurrency = asText(record.points_value_currency) || asText(record.points_cash_currency) || asText(record.currency);
      const copay = asNumber(record.points_copay) ?? asNumber(record.cash_copay);
      const fees = asNumber(record.points_fees);
      const cash = asNumber(record.points_cash_total);
      const value = asNumber(record.points_value_per_10k);
      const benchmark = asNumber(record.points_benchmark_per_10k);
      if (copay !== undefined) parts.push(`现金补款 ${money(copay, pointsCurrency)}`);
      if (fees !== undefined) parts.push(`额外费用 ${money(fees, pointsCurrency)}`);
      if (cash !== undefined) parts.push(`同条件现金 ${money(cash, pointsCurrency)}`);
      if (value !== undefined) parts.push(`本次兑换价值 ${money(value, pointsCurrency)}/万分`);
      if (benchmark !== undefined) parts.push(`参考基准 ${money(benchmark, pointsCurrency)}/万分`);
      if (typeof record.points_advantage === 'boolean') {
        parts.push(record.points_advantage ? '服务端判断：本次兑换价值高于参考基准' : '服务端判断：本次兑换价值低于参考基准');
      }
    }
    return parts.join('；');
  }
  const parts: string[] = [];
  if (item.item_type === 'hotel_rate') {
    const perNight = asNumber(record.average_price) ?? asNumber(record.price_per_night);
    const total = audience === 'customer'
      ? asNumber(record.customer_total_price) ?? asNumber(record.total_price)
      : (() => {
          const fromServer = asNumber(record.total_price);
          if (fromServer !== undefined) return fromServer;
          const nights = asNumber(item.scope.nights);
          const rooms = asNumber(item.scope.rooms) ?? 1;
          return perNight !== undefined && nights !== undefined ? Math.round(perNight * nights * rooms * 100) / 100 : undefined;
        })();
    if (perNight !== undefined) parts.push(`每晚 ${money(perNight, currency)}`);
    if (total !== undefined) parts.push(`全程 ${money(total, currency)}`);
    return parts.join('；') || '价格未返回';
  }
  const perNight = asNumber(record.price_per_night) ?? asNumber(record.price_per_room_per_night);
  const total = asNumber(record.total_price) ?? asNumber(record.price_all_rooms_per_night);
  if (perNight !== undefined) parts.push(`每晚 ${money(perNight, currency)}`);
  if (total !== undefined) parts.push(`全程 ${money(total, currency)}`);
  if (!parts.length) parts.push('价格未返回');
  return parts.join('；');
}

function bedText(record: Rec): string {
  const bedType = asText(record.bed_type) || asText(record.bedTypeDescription);
  const bedClass = asText(record.bed_class) || asText(record.bedClass);
  if (!bedType) return '';
  return bedClass === 'unknown' ? `床型待核（原文：${bedType}）` : bedType;
}

function mealText(record: Rec): string {
  const count = asNumber(record.breakfast_count) ?? asNumber(record.breakfastCount);
  if (count !== undefined && count !== null) {
    const label = BREAKFAST_LABELS[count];
    if (label) return label;
    if (count > 0) return `早餐 ${count} 份`;
  }
  return asText(record.meal_plan) || asText(record.mealPlan) || '餐食未标明';
}

function cancelText(record: Rec): string {
  const cls = asText(record.cancellation_class) || asText(record.cancellationClass);
  if (cls && CANCEL_LABELS[cls]) return CANCEL_LABELS[cls];
  const refundable = asBool(record.refundable);
  if (refundable === true) return '可退（具体规则待核）';
  if (refundable === false) return '不可退';
  return '退改待核';
}

function taxText(record: Rec): string {
  const included = asBool(record.tax_included);
  if (included === true) return '含税';
  if (included === false) return '未含税';
  return '税费口径未标明';
}

function commissionText(record: Rec, audience: TravelFactAudience): string {
  if (audience !== 'internal') return '';
  const estimate = asNumber(record.commission_estimate);
  const percent = asNumber(record.commission_estimate_percent);
  const currency = asText(record.commission_estimate_currency) || asText(record.currency);
  if (estimate === undefined) return asText(record.commission_known) === 'false' || record.commission_known === false ? '预计佣金待核' : '';
  return `预计佣金 ${money(estimate, currency)}${percent !== undefined ? `（${formatNumber(percent)}%，内部估算）` : '（内部估算）'}`;
}

function offerLine(item: TravelFactItem, audience: TravelFactAudience): string {
  const record = item.item;
  const rawChannel = item.channel_label || '渠道';
  const priceKind = asText(record.price_kind);
  const channel = priceKind === 'cash' && /flybest|权益价|高端权益价/i.test(`${rawChannel} ${item.channel_id || ''}`)
    ? `${rawChannel}（公开价）`
    : rawChannel;
  if (item.item_type === 'flight_itinerary') {
    const flightNumbers = Array.isArray(record.flight_numbers) ? record.flight_numbers.map(asText).filter(Boolean) : [];
    const airline = asText(record.airline) || '航司未标明';
    const origin = asText(record.origin) || item.scope.origin || '';
    const destination = asText(record.destination) || item.scope.destination || '';
    const route = [origin, destination].filter(Boolean).join(' → ');
    const times = `${asText(record.departure_time) || '时间未返回'} → ${asText(record.arrival_time) || '时间未返回'}`;
    const stops = asNumber(record.stops);
    const baggage = isRec(record.baggage)
      ? Object.entries(record.baggage).map(([key, value]) => `${key} ${asNumber(value) ?? '未标明'}`).join('，')
      : '';
    return [
      `${channel}：${airline} ${flightNumbers.join(' / ')}`.trim(),
      route ? `航线 ${route}` : '',
      `时刻 ${times}`,
      stops !== undefined ? `经停 ${stops}` : '经停未标明',
      baggage ? `行李 ${baggage}` : '',
      priceText(item, audience),
    ].filter(Boolean).join('；');
  }
  if (item.item_type === 'activity_experience') {
    const title = asText(record.title) || '活动名称未返回';
    const duration = asNumber(record.duration_minutes);
    const rating = asNumber(record.rating);
    const freeCancel = asBool(record.free_cancellation);
    return [
      `${channel}：${title}`,
      duration !== undefined ? `${duration} 分钟` : '',
      rating !== undefined ? `评分 ${formatNumber(rating)}` : '',
      freeCancel === true ? '可免费取消' : freeCancel === false ? '不可免费取消' : '取消条件待核',
      priceText(item, audience),
    ].filter(Boolean).join('；');
  }
  if (item.item_type === 'hotel_candidate') {
    const name = asText(record.name) || asText(record.hotel_name) || '酒店名称未返回';
    const stars = asNumber(record.star_rating);
    const address = asText(record.address);
    return [
      `${channel}：${name}`,
      stars !== undefined ? `${formatNumber(stars)} 星` : '',
      address,
      priceText(item, audience),
    ].filter(Boolean).join('；');
  }
  const room = asText(record.room_name) || asText(record.name) || '房型未返回';
  const ratePlan = asText(record.rate_plan_name);
  const parts = [
    `${channel}：${room}`,
    ratePlan && ratePlan !== room ? `方案 ${ratePlan}` : '',
    bedText(record),
    mealText(record),
    cancelText(record),
    taxText(record),
    priceText(item, audience),
  ].filter(Boolean);
  const commission = commissionText(record, audience);
  if (commission) parts.push(commission);
  return parts.join('；');
}

function scopeHeading(scope: TravelFactScope): string {
  if (scope.service === 'flight') {
    const route = [scope.origin || '出发地未返回', scope.destination || '到达地未返回'].join(' → ');
    const parts = [
      scope.departure_date ? `${scope.departure_date}${scope.return_date ? ` 至 ${scope.return_date}` : ' 出发'}` : '',
      scope.adults_short !== undefined ? `${scope.adults_short} 成人` : '',
      scope.children ? `${scope.children} 儿童` : '',
      scope.infants ? `${scope.infants} 婴儿` : '',
      scope.cabin_class || '',
    ].filter(Boolean);
    return `${route}${parts.length ? `（${parts.join('，')}）` : ''}`;
  }
  if (scope.service === 'activity') {
    const parts = [
      scope.start_date ? `${scope.start_date}${scope.end_date ? ` 至 ${scope.end_date}` : ''}` : '',
    ].filter(Boolean);
    return `${scope.search_term || '活动'}${parts.length ? `（${parts.join('，')}）` : ''}`;
  }
  const hotel = scope.hotel_name || scope.hotel_name_en || scope.destination || '酒店未返回';
  const datePart = scope.check_in && scope.check_out
    ? `${scope.check_in} 至 ${scope.check_out}`
    : scope.check_in || '';
  const occupancy = [
    scope.nights !== undefined ? `${scope.nights} 晚` : '',
    scope.rooms !== undefined ? `${scope.rooms} 间` : '',
    scope.adults !== undefined ? `${scope.adults} 成人` : '',
    scope.children ? `${scope.children} 儿童` : '',
  ].filter(Boolean);
  const facts = [datePart, ...occupancy].filter(Boolean);
  return `${hotel}${facts.length ? `（${facts.join('，')}）` : ''}`;
}

function defaultSelection(book: TravelFactBook, limit = 8): TravelFactItem[] {
  const picks: TravelFactItem[] = [];
  const seen = new Set<string>();
  const add = (item: TravelFactItem): void => {
    if (picks.length >= limit || seen.has(item.fact_ref)) return;
    seen.add(item.fact_ref);
    picks.push(item);
  };
  // One representative (first) offer from every channel row first.
  for (const row of book.rows) {
    if (row.items[0]) add(row.items[0]);
    if (picks.length >= limit) return picks;
  }
  // Then additional plans from the same channel rows.
  for (const row of book.rows) {
    for (const item of row.items.slice(1)) {
      add(item);
      if (picks.length >= limit) return picks;
    }
  }
  return picks;
}

/**
 * Render a deterministic final answer from the fact book. Model prose is not
 * copied here; only the offered fact references are used to choose which
 * trusted entries to discuss.
 */
export function renderTravelFactAnswer(
  book: TravelFactBook,
  requestedRefs: unknown,
  options: { invalidRefs?: Array<{ ref: string; reason: string }> } = {},
): string {
  const refs = extractTravelFactRefs(requestedRefs);
  const selected: TravelFactItem[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const item = book.byRef.get(ref);
    if (!item) {
      options.invalidRefs?.push({ ref, reason: 'not_current' });
      continue;
    }
    if (seen.has(ref)) continue;
    seen.add(ref);
    selected.push(item);
    if (selected.length >= 12) break;
  }
  const entries = selected.length ? selected : defaultSelection(book);
  const audience = book.audience;
  if (!entries.length) {
    const statusLines = book.rows.slice(0, 4).map(row => {
      const message = row.message ? `（${row.message.slice(0, 180)}）` : '';
      return `${row.channel_label || '渠道'}：${row.status}${message}`;
    });
    if (statusLines.length) return `${book.context_only ? '上一轮可见报价没有可展示的有效方案（未重新查询）。' : '当前没有返回可展示的有效报价。'}\n${statusLines.join('\n')}`;
    return '当前没有可用的可信旅行报价，请以页面报价表为准或重新查询。';
  }
  const groups = new Map<string, TravelFactItem[]>();
  for (const item of entries) {
    const list = groups.get(item.scope_id) || [];
    list.push(item);
    groups.set(item.scope_id, list);
  }
  const lines: string[] = [];
  if (book.context_only) lines.push('以下沿用浏览器上一轮可见上下文（未经服务端重新核实、未重新查询）；如需最新价请重新查询。');
  for (const group of groups.values()) {
    lines.push(scopeHeading(group[0].scope));
    for (const item of group) lines.push(`- ${offerLine(item, audience)}`);
  }
  const hasMore = !selected.length && book.items.length > entries.length;
  if (hasMore) lines.push(`另有 ${book.items.length - entries.length} 个方案，请查看下方报价表。`);
  lines.push(audience === 'internal'
    ? '以上为内部只读参考价，未锁价；缺失的税费、餐食、退改、积分或佣金信息保持待核。'
    : '以上为对客只读参考价，未锁价，最终以确认为准。');
  if (book.context_only) lines.push('以上是上一轮上下文，不是重新查询结果，也不代表服务端已重新核实；请以报价表或重新查询结果为准。');
  return lines.join('\n');
}

/**
 * Conservative detector used only for context-only answers. It decides
 * whether a model reply makes travel-fact claims that must be replaced by the
 * server summary; it is not used for routing or tool selection.
 */
export function travelAnswerLooksFactual(answer: string, options: { hasPointsContext?: boolean } = {}): boolean {
  const text = String(answer || '').normalize('NFKC');
  if (!text.trim()) return false;
  // Do not treat a bare currency amount as a travel claim: an order number,
  // profit amount, date or headcount in normal chat must pass through. Only
  // travel-specific fact terms (or the explicit travel_refs path) turn a
  // context-only reply into a quote that needs server validation.
  if (/(?:元|CNY|RMB|USD|EUR|JPY|HKD|SGD|GBP)\s*\/?\s*晚|每晚|每晚价/.test(text)) return true;
  if (options.hasPointsContext === true && /\d+(?:\.\d+)?\s*分/.test(text)) return true;
  return /(?:积分|万分|佣金|返佣|含早|双早|无早|早餐|可退|不可退|免费取消|不可取消|含税|税前|税费|全程|总价|房价|房型|床型|大床|双床|库存|可订|售罄|无房|标准价|会员价|权益价|公开价|参考价|报价)/.test(text);
}
