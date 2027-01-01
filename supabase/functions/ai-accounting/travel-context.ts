/**
 * Normalise the compact travel context supplied by the current browser
 * conversation. It is a conversation hint, never an authority: prices and
 * availability still come from current server-side tools, and all customer
 * fields are reconstructed from an allow-list so a crafted client payload
 * cannot smuggle internal cost/commission/points fields into a customer turn.
 */
import { customerTravelChannelLabel, customerTravelText } from './travel-pricing.ts';

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const cleanText = (value: unknown, max = 300): string => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.slice(0, max);
};

const safeTimestamp = (value: unknown): string | null => {
  const text = cleanText(value, 80);
  if (!text || !Number.isFinite(Date.parse(text))) return null;
  return text;
};

const safeNumber = (value: unknown): number | undefined => {
  const number = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() ? Number(value) : NaN);
  return Number.isFinite(number) ? number : undefined;
};

const safeInteger = (value: unknown): number | undefined => {
  const number = safeNumber(value);
  return number !== undefined && Number.isInteger(number) ? number : undefined;
};

const safeBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

const safeStringArray = (value: unknown, maxItems = 12, maxLength = 120): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const output = value.map(item => cleanText(item, maxLength)).filter(Boolean).slice(0, maxItems);
  return output.length ? output : undefined;
};

// Labels that customer-facing hotel comparison history has used. Anything
// else is collapsed to a neutral label; customer views never expose internal
// channel ids or supplier names through this path.
const CUSTOMER_SAFE_LABELS = new Set([
  '奢隐', '海外公开价', '公开住宿价渠道二', '高端权益价', '携程问道',
  '公开住宿价渠道一', '权益价渠道二', '独立授权渠道一', '机票渠道', '活动渠道',
  '海外优惠价', '积分兑换',
]);

function customerLabel(value: unknown, channelId?: unknown): string {
  const raw = cleanText(value, 80);
  if (!raw && !cleanText(channelId, 80)) return '';
  const mappedId = channelId ? customerTravelChannelLabel(cleanText(channelId, 80), raw) : null;
  if (mappedId && CUSTOMER_SAFE_LABELS.has(mappedId)) return mappedId;
  const mapped = customerTravelChannelLabel(raw.toLowerCase(), raw);
  if (mapped && CUSTOMER_SAFE_LABELS.has(mapped)) return mapped;
  if (CUSTOMER_SAFE_LABELS.has(raw)) return raw;
  const generic = customerTravelText(raw, '');
  return generic && CUSTOMER_SAFE_LABELS.has(generic) ? generic : '渠道';
}

function customerExcludedLabel(value: unknown): string {
  const raw = cleanText(value, 80);
  if (!raw) return '';
  const mapped = customerTravelChannelLabel(raw.toLowerCase(), raw);
  if (mapped && CUSTOMER_SAFE_LABELS.has(mapped)) return mapped;
  return CUSTOMER_SAFE_LABELS.has(raw) ? raw : '';
}

const CUSTOMER_OFFER_FIELDS: Array<[string, 'text' | 'number' | 'boolean']> = [
  ['offer_id', 'text'], ['price_kind', 'text'], ['currency', 'text'],
  ['price_per_night', 'number'], ['total_price', 'number'],
  ['price_per_room_per_night', 'number'], ['price_all_rooms_per_night', 'number'],
  ['total_is_estimate', 'boolean'], ['tax_included', 'boolean'],
  ['room_name', 'text'], ['meal_plan', 'text'], ['breakfast_count', 'number'],
  ['cancel_policy', 'text'], ['refundable', 'boolean'], ['cancellation_class', 'text'],
  ['cancel_deadline', 'text'], ['inventory_status', 'text'], ['inventory_remaining', 'number'],
  ['is_on_request', 'boolean'], ['price_note', 'text'], ['reference_text', 'text'],
  ['points_per_night', 'number'], ['points_total', 'number'], ['cash_copay', 'number'],
  ['cash_fees', 'number'], ['points_program', 'text'],
  ['exchange_rate_to_cny', 'number'], ['price_per_night_cny', 'number'], ['total_price_cny', 'number'],
  ['price_per_room_per_night_cny', 'number'], ['price_all_rooms_per_night_cny', 'number'],
];

// VIP-only customer-safe fields. The estimated FlyBest commission is shown to
// VIP customers by owner policy; ordinary customers must never receive it.
const VIP_CUSTOMER_OFFER_FIELDS: Array<[string, 'text' | 'number' | 'boolean']> = [
  ['commission_estimate_percent', 'number'],
  ['commission_pretax_total', 'number'],
  ['commission_estimate', 'number'],
  ['commission_estimate_currency', 'text'],
  ['commission_estimate_note', 'text'],
  ['commission_estimate_cny', 'number'],
  ['commission_pretax_total_cny', 'number'],
];

const INTERNAL_OFFER_EXTRA_FIELDS: Array<[string, 'text' | 'number' | 'boolean']> = [
  ['rate_plan_name', 'text'], ['bed_type', 'text'], ['bed_class', 'text'],
  ['price_basis', 'text'], ['is_sandbox', 'boolean'],
  ['commission_known', 'boolean'], ['commission_estimate_percent', 'number'],
  ['commission_pretax_total', 'number'], ['commission_estimate', 'number'],
  ['commission_estimate_currency', 'text'], ['commission_estimate_note', 'text'],
  ['commission_amount', 'number'], ['commission_currency', 'text'],
  ['commission_amount_cny', 'number'], ['commission_estimate_cny', 'number'],
  ['commission_pretax_total_cny', 'number'],
  ['commission_rate_percent', 'number'], ['commission_basis', 'text'],
  ['net_total', 'number'], ['net_known', 'boolean'],
  ['points_per_night', 'number'], ['points_total', 'number'], ['cash_copay', 'number'],
  ['award_type', 'text'], ['cents_per_point', 'number'], ['lowest_cash', 'number'],
  ['lowest_cash_currency', 'text'], ['points_value_per_10k', 'number'],
  ['points_value_currency', 'text'], ['points_benchmark_per_10k', 'number'],
  ['points_benchmark_currency', 'text'], ['points_advantage', 'boolean'],
  ['points_cash_total', 'number'], ['points_cash_currency', 'text'],
  ['points_copay', 'number'], ['points_fees', 'number'], ['points_program', 'text'],
  ['points_value_basis', 'text'],
];

function normaliseOffer(input: UnknownRecord, customerView: boolean, allowCustomerPoints = false): UnknownRecord | null {
  if (customerView && !allowCustomerPoints && cleanText(input.price_kind) === 'points') return null;
  const fields = customerView
    ? [...CUSTOMER_OFFER_FIELDS, ...(allowCustomerPoints ? VIP_CUSTOMER_OFFER_FIELDS : [])]
    : [...CUSTOMER_OFFER_FIELDS, ...INTERNAL_OFFER_EXTRA_FIELDS];
  const output: UnknownRecord = {};
  for (const [field, kind] of fields) {
    const value = input[field];
    if (kind === 'number') {
      const number = safeNumber(value);
      if (number !== undefined) output[field] = number;
    } else if (kind === 'boolean') {
      const bool = safeBoolean(value);
      if (bool !== undefined) output[field] = bool;
    } else {
      const text = customerView
        ? (allowCustomerPoints && field === 'commission_estimate_note'
          ? cleanText(value, 320)
          : customerTravelText(value, ''))
        : cleanText(value, field === 'reference_text' ? 800 : 240);
      if (text) output[field] = text;
    }
  }
  if (customerView && output.offer_id) {
    output.offer_id = cleanText(output.offer_id, 120);
  }
  if (customerView && Array.isArray(input.perks)) {
    const perks = input.perks.map(item => customerTravelText(item, '')).filter(Boolean).slice(0, 10);
    if (perks.length) output.perks = perks;
  } else if (!customerView && Array.isArray(input.perks)) {
    const perks = input.perks.map(item => cleanText(item, 160)).filter(Boolean).slice(0, 12);
    if (perks.length) output.perks = perks;
  }
  if (customerView && output.currency && !/^[A-Za-z]{3}$/.test(String(output.currency))) delete output.currency;
  if (customerView && !output.offer_id) return null;
  return Object.keys(output).length ? output : null;
}

function normaliseQuery(input: UnknownRecord, customerView: boolean): UnknownRecord {
  const output: UnknownRecord = {};
  const textFields: Array<[string, number]> = [
    ['hotel_name', 200], ['hotel_name_en', 200], ['city', 120], ['country', 8],
  ];
  for (const [field, max] of textFields) {
    const value = cleanText(input[field], max);
    if (value) output[field] = value;
  }
  if (output.country) output.country = String(output.country).toUpperCase().slice(0, 2);
  for (const field of ['check_in', 'check_out']) {
    const value = cleanText(input[field], 20);
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) output[field] = value;
  }
  for (const field of ['nights', 'rooms', 'adults_per_room', 'adults', 'children']) {
    const integer = safeInteger(input[field]);
    if (integer !== undefined && integer >= 0) output[field] = integer;
  }
  if (Array.isArray(input.child_ages)) {
    const ages = input.child_ages.map(safeInteger).filter((age): age is number => age !== undefined && age >= 0 && age <= 17).slice(0, 8);
    if (ages.length) output.child_ages = ages;
  }
  if (typeof input.currency === 'string' && /^[A-Za-z]{3}$/.test(input.currency.trim())) {
    output.currency = input.currency.trim().toUpperCase();
  }
  const roomKeyword = cleanText(input.room_keyword, 60);
  if (roomKeyword) output.room_keyword = roomKeyword;
  if (!customerView) {
    const mode = cleanText(input.channels_mode, 20);
    if (['default', 'requested', 'all'].includes(mode)) output.channels_mode = mode;
    const requested = safeStringArray(input.requested_channels, 10, 60);
    if (requested) output.requested_channels = requested;
    const excluded = safeStringArray(input.excluded_channels, 10, 60);
    if (excluded) output.excluded_channels = excluded;
    const chain = cleanText(input.directrate_chain, 40);
    if (chain) output.directrate_chain = chain;
    const hotelCode = cleanText(input.directrate_hotel_code, 60);
    if (hotelCode) output.directrate_hotel_code = hotelCode;
    const rawHotelCode = cleanText(input.hotel_code, 80);
    if (rawHotelCode) output.hotel_code = rawHotelCode;
  } else {
    const excluded = Array.isArray(input.excluded_channels)
      ? input.excluded_channels.map(customerExcludedLabel).filter(Boolean)
      : [];
    if (excluded.length) output.excluded_channels = Array.from(new Set(excluded));
  }
  return output;
}

export function normaliseRecentTravelContext(
  raw: unknown,
  options: { conversationId?: string | null; customerTravelView?: boolean; allowCustomerPoints?: boolean } = {},
): UnknownRecord | null {
  if (!isRecord(raw)) return null;
  const conversationId = String(raw.conversation_id || '').trim();
  if (!conversationId || (options.conversationId && conversationId !== String(options.conversationId))) return null;
  const suppliedAudience = raw.audience === 'customer' ? 'customer' : raw.audience === 'internal' ? 'internal' : '';
  if (!suppliedAudience) return null;
  if (options.customerTravelView === true && suppliedAudience !== 'customer') return null;
  const customerView = options.customerTravelView === true || suppliedAudience === 'customer';
  const allowCustomerPoints = customerView && options.allowCustomerPoints === true;
  const output: UnknownRecord = {
    version: 1,
    source: 'conversation_client_cache',
    conversation_id: conversationId,
    audience: customerView ? 'customer' : 'internal',
    read_only: true,
  };
  const retrievedAt = safeTimestamp(raw.retrieved_at);
  if (retrievedAt) output.retrieved_at = retrievedAt;
  const query = isRecord(raw.query) ? normaliseQuery(raw.query, customerView) : {};
  if (Object.keys(query).length) output.query = query;

  const rows: UnknownRecord[] = [];
  let truncated = raw.truncated === true;
  if (Array.isArray(raw.rows)) {
    for (const rawRow of raw.rows.slice(0, 16)) {
      if (!isRecord(rawRow)) continue;
      const row: UnknownRecord = {};
      const rowId = cleanText(rawRow.row_id, 120);
      if (rowId) row.row_id = rowId;
      const label = customerView ? customerLabel(rawRow.channel_label, rawRow.channel_id) : cleanText(rawRow.channel_label, 100);
      if (customerView && !allowCustomerPoints) {
        const rawOffers = Array.isArray(rawRow.offers) ? rawRow.offers : [];
        if (label === '积分兑换' || (rawOffers.length && rawOffers.every(offer => isRecord(offer) && cleanText(offer.price_kind) === 'points'))) continue;
      }
      if (label) row.channel_label = label;
      if (!customerView) {
        const channelId = cleanText(rawRow.channel_id, 60);
        if (channelId) row.channel_id = channelId;
      }
      const status = cleanText(rawRow.status, 30);
      if (['ok', 'not_found', 'needs_input', 'unavailable', 'disabled', 'error', 'not_applicable'].includes(status)) row.status = status;
      const message = customerView ? customerTravelText(rawRow.message, '') : cleanText(rawRow.message, 400);
      if (message) row.message = message;
      const rowTime = safeTimestamp(rawRow.retrieved_at);
      if (rowTime) row.retrieved_at = rowTime;
      if (!customerView) {
        const latency = safeNumber(rawRow.latency_ms);
        if (latency !== undefined) row.latency_ms = latency;
        const errorCode = cleanText(rawRow.error_code, 80);
        if (errorCode) row.error_code = errorCode;
        const cacheHit = safeBoolean(rawRow.cache_hit);
        if (cacheHit !== undefined) row.cache_hit = cacheHit;
      }
      const offers: UnknownRecord[] = [];
      if (Array.isArray(rawRow.offers)) {
        for (const rawOffer of rawRow.offers) {
          if (!isRecord(rawOffer)) continue;
          const offer = normaliseOffer(rawOffer, customerView, allowCustomerPoints);
          if (offer) offers.push(offer);
          if (offers.length >= 120) {
            truncated = true;
            break;
          }
        }
      }
      row.offers = offers;
      rows.push(row);
      if (rows.length >= 16) {
        if (Array.isArray(raw.rows) && raw.rows.length > 16) truncated = true;
        break;
      }
    }
  }
  output.rows = rows;
  if (Array.isArray(raw.display_order)) {
    const order: UnknownRecord[] = [];
    for (const rawItem of raw.display_order.slice(0, 120)) {
      if (!isRecord(rawItem)) continue;
      const item: UnknownRecord = {};
      const offerId = cleanText(rawItem.offer_id, 120);
      if (offerId) item.offer_id = offerId;
      const label = customerView ? customerLabel(rawItem.channel_label, rawItem.channel_id) : cleanText(rawItem.channel_label, 100);
      if (customerView && !allowCustomerPoints && label === '积分兑换') continue;
      if (label) item.channel_label = label;
      const roomName = customerView ? customerTravelText(rawItem.room_name, '') : cleanText(rawItem.room_name, 200);
      if (roomName) item.room_name = roomName;
      if (!customerView) {
        const bedType = cleanText(rawItem.bed_type, 120);
        if (bedType) item.bed_type = bedType;
      }
      const roomIndex = safeInteger(rawItem.room_index);
      if (roomIndex !== undefined && roomIndex >= 0) item.room_index = roomIndex;
      const displayIndex = safeInteger(rawItem.display_index);
      if (displayIndex !== undefined && displayIndex >= 0) item.display_index = displayIndex;
      const channelIndex = safeInteger(rawItem.channel_visible_index);
      if (channelIndex !== undefined && channelIndex >= 0) item.channel_visible_index = channelIndex;
      const visible = safeBoolean(rawItem.visible_without_expand);
      if (visible !== undefined) item.visible_without_expand = visible;
      const currentVisible = safeBoolean(rawItem.current_visible);
      if (currentVisible !== undefined) item.current_visible = currentVisible;
      if (Object.keys(item).length) order.push(item);
    }
    if (order.length) output.display_order = order;
    if (Array.isArray(raw.display_order) && raw.display_order.length > 120) truncated = true;
  }
  if (isRecord(raw.ui_state)) {
    const uiState: UnknownRecord = {};
    if (isRecord(raw.ui_state.filters)) {
      const filters: UnknownRecord = {};
      const meal = cleanText(raw.ui_state.filters.meal, 20);
      if (['all', 'none', 'double'].includes(meal)) filters.meal = meal;
      const bed = cleanText(raw.ui_state.filters.bed, 40);
      if (bed) filters.bed = bed;
      const freeCancel = safeBoolean(raw.ui_state.filters.freeCancel);
      if (freeCancel !== undefined) filters.freeCancel = freeCancel;
      if (Object.keys(filters).length) uiState.filters = filters;
    }
    const unit = cleanText(raw.ui_state.unit, 20);
    if (['night', 'stay'].includes(unit)) uiState.unit = unit;
    const expanded = safeStringArray(raw.ui_state.expanded_groups, 40, 160);
    if (expanded) uiState.expanded_groups = expanded;
    const visibleIds = safeStringArray(raw.ui_state.visible_offer_ids, 120, 120);
    if (visibleIds) uiState.visible_offer_ids = visibleIds;
    if (Object.keys(uiState).length) output.ui_state = uiState;
  }
  if (truncated) output.truncated = true;
  if (!output.query && !rows.length) return null;
  return output;
}
