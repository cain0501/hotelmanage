/**
 * Round 10 query diagnostics and offline replay.
 *
 * The recorder buffers everything in memory and writes one trace row plus
 * batched child rows at completion. Every method is best-effort: a diagnostic
 * failure is recorded as a missing-diagnostics warning and never blocks or
 * changes a price result.
 */
import type { AdapterResult, TravelOffer } from './travel-adapter-common.ts';
import type {
  ComparisonOffer,
  HotelComparisonRequest,
  HotelComparisonResult,
  TravelComparisonContext,
  TravelComparisonTraceSink,
} from './travel-comparison.ts';
import type { TravelChannelAdminView } from './travel-channel-settings.ts';

export const TRAVEL_TRACE_SCHEMA_VERSION = 1;
export const TRAVEL_TRACE_RETENTION = {
  metadataDays: 90,
  sampleDays: 7,
  anomalyDays: 30,
} as const;

export type TravelTraceEntry = 'chat' | 'direct' | 'refresh' | 'replay' | 'legacy';
export type TravelTraceRole = 'admin' | 'vip' | 'user' | 'internal' | 'unknown';

export type TravelTraceRecorderOptions = {
  adminClient?: any;
  userId: string;
  entry: TravelTraceEntry;
  role?: TravelTraceRole;
  customerView: boolean;
  customerPointsView?: boolean;
  permissions?: Record<string, boolean>;
  conversationId?: string | null;
  runId?: string | null;
  toolCallId?: string | null;
  toolName?: string | null;
  parentTraceId?: string | null;
  requestId?: string | null;
  /** Explicitly confirmed sample retention (not the same as metadata logging). */
  sampleAllowed: boolean;
  /** Confirmed permission to retain Sabre identity codes in diagnostics. */
  identityCodesAllowed?: boolean;
  retentionDays?: { metadata?: number; samples?: number; anomaly?: number };
  now?: () => Date;
  traceId?: string;
};

export type TravelTraceChannelRecord = {
  channel_id?: string;
  channel_label?: string;
  role?: string;
  status?: string;
  message?: string;
  retrieved_at?: string;
  latency_ms?: number;
  error_code?: string;
  cache_hit?: boolean;
  cache_source_trace_id?: string;
  requested?: boolean;
  selection?: string;
  enabled?: boolean;
  state?: string;
  retries?: number;
  upstream_declared_rows?: number;
  upstream_received_rows?: number;
  upstream_truncated?: boolean;
  identity_lookup?: string;
  metadata_safe?: Record<string, unknown>;
};

export type TravelTraceOfferRecord = {
  source_row_id?: string;
  raw_index?: number;
  channel_id?: string;
  offer_id?: string;
  customer_offer_id?: string;
  price_kind?: string;
  parse_status?: string;
  parse_reasons?: string[];
  field_basis?: Record<string, string>;
  classification?: string;
  visibility_internal?: boolean;
  visibility_customer?: boolean;
  filter_reasons?: string[];
  group_key?: string;
  group_representative?: boolean;
  page?: number;
  model_referenced?: boolean;
  display_status?: 'unknown' | 'rendered' | 'not_rendered';
  currency?: string;
  total_price?: number;
  price_per_night?: number;
  tax_included?: boolean | null;
  room_name?: string;
  rate_plan_name?: string;
  meal_plan?: string;
  cancellation_summary?: string;
  benefits_summary?: string;
};

export type TravelTraceRecord = {
  trace_id: string;
  user_id: string;
  conversation_id: string | null;
  run_id: string | null;
  tool_call_id: string | null;
  tool_name: string | null;
  parent_trace_id: string | null;
  entry: TravelTraceEntry;
  schema_version: number;
  status: string;
  started_at: string;
  completed_at: string;
  duration_ms: number;
  query: Record<string, unknown>;
  permission_snapshot: Record<string, unknown>;
  config_snapshot: Record<string, unknown>;
  decision: Record<string, unknown>;
  result_summary: Record<string, unknown>;
  events: Array<{ at: string; kind: string; payload: Record<string, unknown> }>;
  sample_allowed: boolean;
  sample_storage: string;
  samples: Record<string, unknown> | null;
  retention_until: string;
  sample_retention_until: string | null;
  anomaly: boolean;
  warning: Record<string, unknown> | null;
  model_referenced_offer_ids?: string[];
};

function isoNow(now: () => Date): string {
  try { return now().toISOString(); } catch { return new Date().toISOString(); }
}

export function newTravelTraceId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const random = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 10)
    : Math.random().toString(36).slice(2, 12);
  return `trq-${stamp}-${random}`;
}

const SENSITIVE_KEY = /token|secret|password|authorization|cookie|api[_-]?key|verifier|signed|signature/i;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const TOKEN_PATTERN = /\b(?:sk|pk|eyJ|api)[-_][A-Za-z0-9._-]{8,}\b/g;
const SIGNED_QUERY_PATTERN = /([?&](?:token|signature|sig|expires|key|access_token)=)[^&\s]+/gi;

/** Remove credential-shaped values, signed URLs, e-mail and phone numbers. */
export function sanitizeDiagnosticValue(value: unknown, depth = 0, keyHint = ''): unknown {
  if (depth > 8) return '[depth-limit]';
  if (SENSITIVE_KEY.test(keyHint)) return '[redacted]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    let text = value
      .replace(BEARER_PATTERN, 'Bearer [redacted]')
      .replace(TOKEN_PATTERN, '[redacted]')
      .replace(SIGNED_QUERY_PATTERN, '$1[redacted]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email-redacted]')
      .replace(/(?<![A-Za-z0-9])\+?\d[\d ()-]{7,}\d(?!\d)/g, match =>
        /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(match) ? match : '[number-redacted]');
    if (text.length > 4000) text = `${text.slice(0, 3997)}...`;
    return text;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 600).map(item => sanitizeDiagnosticValue(item, depth + 1, keyHint));
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) continue;
      output[key] = sanitizeDiagnosticValue(item, depth + 1, key);
    }
    return output;
  }
  return undefined;
}

/** Only the explicit hotel/date/occupancy query fields leave the request. */
export function redactTravelQuery(input: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!input || typeof input !== 'object') return {};
  const output: Record<string, unknown> = {};
  for (const key of [
    'hotel_name', 'hotel_name_en', 'city', 'country', 'check_in', 'check_out', 'nights',
    'rooms', 'adults_per_room', 'children', 'child_ages', 'currency', 'room_keyword',
    'channels_mode', 'requested_channels', 'excluded_channels', 'directrate_chain',
    'directrate_hotel_code',
  ]) {
    if (input[key] !== undefined) output[key] = sanitizeDiagnosticValue(input[key], 0, key);
  }
  return output;
}

function safeMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!metadata) return {};
  const output: Record<string, unknown> = {};
  const allowed = [
    'parse_mode', 'parser_unverified', 'rate_blocks', 'advisor_rates', 'public_rates',
    'unbookable_skipped', 'no_price_skipped', 'advertised_rates', 'declared_rows',
    'received_rows', 'missing_rows', 'pending_rows', 'unrecognized_rows', 'structured_rows',
    'text_rows', 'mapped_rows', 'text_only_rows', 'source_conflicts', 'upstream_truncated',
    'sandbox', 'identity_status', 'identity_ambiguous', 'sabre_identity_invalid',
    'sabre_identity_invalid_reason', 'sabre_identity_mismatch', 'sabre_identity_replaced_invalid',
    'mytour_candidates_count', 'identity_recovery', 'hotel_code', 'credits_charged',
  ];
  for (const key of allowed) {
    if (metadata[key] !== undefined) output[key] = sanitizeDiagnosticValue(metadata[key], 0, key);
  }
  if (metadata.sabre_identity && typeof metadata.sabre_identity === 'object') {
    const identity = metadata.sabre_identity as Record<string, unknown>;
    output.sabre_identity = sanitizeDiagnosticValue({
      chain_code: identity.chainCode,
      hotel_code: identity.hotelCode,
      sabre_code: identity.sabreCode,
      aid: identity.aid,
      source: identity.source,
      candidate_count: identity.candidateCount,
      candidate_name: identity.candidateName,
      candidate_city: identity.candidateCity,
      candidate_country: identity.candidateCountry,
      response_hotel_code: identity.responseHotelCode,
      verified_at: identity.verifiedAt,
      unique_candidate: identity.uniqueCandidate,
      verified: identity.verified,
      reason: identity.reason,
    }, 0, 'sabre_identity');
  }
  return output;
}

function safeOfferSample(offer: TravelOffer): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const key of [
    'priceKind', 'currency', 'pricePerNight', 'totalPrice', 'totalIsEstimate', 'priceBasis',
    'pretaxRoomTotal', 'pretaxCurrency', 'commissionKnown', 'flyBestEstimateRate', 'perks',
    'cancelDeadline', 'cancelPenalty', 'taxIncluded', 'roomName', 'ratePlanName', 'bedType',
    'mealPlan', 'mealAmount', 'cancellationPolicy', 'refundable', 'inventoryStatus',
    'inventoryRemaining', 'isOnRequest', 'isSandbox', 'priceNote', 'hotelName',
    'sourceRowId', 'rawIndex', 'parseStatus', 'parseReasons', 'fieldBasis',
  ]) {
    if ((offer as unknown as Record<string, unknown>)[key] !== undefined) {
      output[key] = sanitizeDiagnosticValue((offer as unknown as Record<string, unknown>)[key], 0, key);
    }
  }
  return output;
}

export function safeAdapterSample(result: AdapterResult<TravelOffer>): Record<string, unknown> {
  return sanitizeDiagnosticValue({
    channelId: result.channelId,
    status: result.status,
    offers: (result.offers || []).map(safeOfferSample),
    message: result.message,
    errorCode: result.errorCode,
    retrievedAt: result.retrievedAt,
    latencyMs: result.latencyMs,
    metadata: safeMetadata(result.metadata),
  }, 0, 'adapter_sample') as Record<string, unknown>;
}

export class TravelTraceRecorder implements TravelComparisonTraceSink {
  readonly traceId: string;
  readonly options: TravelTraceRecorderOptions;
  readonly startedAt: string;
  private readonly now: () => Date;
  private readonly events: Array<{ at: string; kind: string; payload: Record<string, unknown> }> = [];
  private readonly offers: TravelTraceOfferRecord[] = [];
  private readonly channels = new Map<string, TravelTraceChannelRecord>();
  private readonly samples: Record<string, unknown> = {};
  private query: Record<string, unknown> = {};
  private config: Record<string, unknown> = {};
  private decision: Record<string, unknown> = {};
  private status = 'running';
  private completed = false;
  private sampleAllowed: boolean;

  constructor(options: TravelTraceRecorderOptions) {
    this.options = options;
    this.now = options.now || (() => new Date());
    this.traceId = options.traceId || newTravelTraceId(this.now());
    this.startedAt = isoNow(this.now);
    this.sampleAllowed = options.sampleAllowed === true;
  }

  setQuery(query: Record<string, unknown>): void {
    this.query = redactTravelQuery(query);
  }

  setConfig(config: Record<string, unknown>): void {
    const safe = sanitizeDiagnosticValue(config, 0, 'config') as Record<string, unknown>;
    if (this.options.identityCodesAllowed !== true) {
      const identity = safe.profile_identity && typeof safe.profile_identity === 'object'
        ? safe.profile_identity as Record<string, unknown>
        : null;
      if (identity) {
        safe.profile_identity = {
          identity_status: identity.identity_status,
          source: identity.source,
          verified_at: identity.verified_at,
          manual_lock: identity.manual_lock,
          sabre_state: identity.sabre_state,
          chain_code: '[not_retained]',
          hotel_code: '[not_retained]',
        };
      }
    }
    this.config = safe;
  }

  setDecision(decision: Record<string, unknown>): void {
    this.decision = sanitizeDiagnosticValue(decision, 0, 'decision') as Record<string, unknown>;
  }

  record = (kind: string, payload: Record<string, unknown> = {}): void => {
    if (this.completed || this.events.length >= 1000) return;
    this.events.push({
      at: isoNow(this.now),
      kind: String(kind || 'event').slice(0, 80),
      payload: sanitizeDiagnosticValue(payload, 0, 'event') as Record<string, unknown>,
    });
  };

  channelSample = (channelId: string, result: AdapterResult<TravelOffer>): void => {
    if (!this.sampleAllowed || this.completed) return;
    this.samples[channelId] = safeAdapterSample(result);
  };

  offer = (entry: Record<string, unknown>): void => {
    if (this.completed || this.offers.length >= 4000) return;
    const row: TravelTraceOfferRecord = {
      source_row_id: String(entry.source_row_id || entry.sourceRowId || '') || undefined,
      raw_index: Number.isFinite(Number(entry.raw_index)) ? Number(entry.raw_index) : undefined,
      channel_id: entry.channel_id ? String(entry.channel_id) : undefined,
      offer_id: entry.offer_id ? String(entry.offer_id) : undefined,
      customer_offer_id: entry.customer_offer_id ? String(entry.customer_offer_id) : undefined,
      price_kind: entry.price_kind ? String(entry.price_kind) : undefined,
      parse_status: entry.parse_status ? String(entry.parse_status) : undefined,
      parse_reasons: Array.isArray(entry.parse_reasons) ? entry.parse_reasons.map(String) : undefined,
      field_basis: entry.field_basis && typeof entry.field_basis === 'object'
        ? entry.field_basis as Record<string, string>
        : undefined,
      classification: entry.classification ? String(entry.classification) : undefined,
      visibility_internal: entry.visibility_internal === true,
      visibility_customer: entry.visibility_customer === true,
      filter_reasons: Array.isArray(entry.filter_reasons) ? entry.filter_reasons.map(String) : undefined,
      group_key: entry.group_key ? String(entry.group_key) : undefined,
      group_representative: entry.group_representative === true,
      page: Number.isFinite(Number(entry.page)) ? Number(entry.page) : undefined,
      model_referenced: entry.model_referenced === true,
      display_status: entry.display_status === 'rendered' || entry.display_status === 'not_rendered'
        ? entry.display_status
        : 'unknown',
      currency: entry.currency ? String(entry.currency) : undefined,
      total_price: Number.isFinite(Number(entry.total_price)) ? Number(entry.total_price) : undefined,
      price_per_night: Number.isFinite(Number(entry.price_per_night)) ? Number(entry.price_per_night) : undefined,
      tax_included: entry.tax_included === true ? true : entry.tax_included === false ? false : null,
      room_name: entry.room_name ? String(entry.room_name) : undefined,
      rate_plan_name: entry.rate_plan_name ? String(entry.rate_plan_name) : undefined,
      meal_plan: entry.meal_plan ? String(entry.meal_plan) : undefined,
      cancellation_summary: entry.cancellation_summary ? String(entry.cancellation_summary) : undefined,
      benefits_summary: entry.benefits_summary ? String(entry.benefits_summary) : undefined,
    };
    if (this.options.sampleAllowed !== true) {
      // Before supplier storage/processing permission is confirmed, retain
      // only row identity, opaque ids, parse/visibility/reason states and page.
      // Room/plan text, prices, meals, perks and cancellation wording are
      // supplier quote content, not metadata-only diagnostics.
      row.group_key = undefined;
      row.group_representative = undefined;
      row.currency = undefined;
      row.total_price = undefined;
      row.price_per_night = undefined;
      row.tax_included = undefined;
      row.room_name = undefined;
      row.rate_plan_name = undefined;
      row.meal_plan = undefined;
      row.cancellation_summary = undefined;
      row.benefits_summary = undefined;
      row.field_basis = undefined;
    }
    this.offers.push(row);
  };

  channelResult = (entry: TravelTraceChannelRecord): void => {
    const id = String(entry.channel_id || entry.channel_label || 'unknown');
    const current = this.channels.get(id) || { channel_id: id };
    const metadataSafe = entry.metadata_safe
      ? sanitizeDiagnosticValue(entry.metadata_safe, 0, 'metadata') as Record<string, unknown>
      : undefined;
    if (metadataSafe?.sabre_identity && typeof metadataSafe.sabre_identity === 'object'
      && this.options.identityCodesAllowed !== true) {
      const identity = { ...(metadataSafe.sabre_identity as Record<string, unknown>) };
      identity.chain_code = '[not_retained]';
      identity.hotel_code = '[not_retained]';
      identity.sabre_code = '[not_retained]';
      identity.aid = '[not_retained]';
      metadataSafe.sabre_identity = identity;
    }
    this.channels.set(id, {
      ...current,
      ...entry,
      ...(metadataSafe ? { metadata_safe: metadataSafe } : {}),
    });
  };

  modelReference = (offerIds: string[]): void => {
    const ids = new Set((offerIds || []).map(String).filter(Boolean));
    if (!ids.size) return;
    for (const offer of this.offers) {
      if ((offer.offer_id && ids.has(offer.offer_id)) || (offer.customer_offer_id && ids.has(offer.customer_offer_id))) {
        offer.model_referenced = true;
      }
    }
    this.record('model_reference', { offer_ids: Array.from(ids).slice(0, 200) });
  };

  /** Persist model references after the answer has been produced. */
  async markModelReferences(offerIds: string[]): Promise<void> {
    const ids = Array.from(new Set((offerIds || []).map(String).filter(Boolean))).slice(0, 200);
    if (!ids.length) return;
    this.modelReference(ids);
    if (!this.options.adminClient?.from) return;
    try {
      await this.options.adminClient
        .from('travel_trace_offers')
        .update({ model_referenced: true, updated_at: isoNow(this.now) })
        .eq('trace_id', this.traceId)
        .in('offer_id', ids);
      await this.options.adminClient
        .from('travel_query_traces')
        .update({ model_referenced_offer_ids: ids, updated_at: isoNow(this.now) })
        .eq('trace_id', this.traceId)
        .eq('user_id', this.options.userId);
    } catch {
      // Best effort only.
    }
  }

  markStatus(status: string, warning?: Record<string, unknown>): void {
    this.status = status;
    if (warning) this.record('diagnostic_warning', warning);
  }

  async complete(
    result?: HotelComparisonResult | null,
    extra: { status?: string; warning?: Record<string, unknown>; elapsedMs?: number } = {},
  ): Promise<void> {
    if (this.completed) return;
    if (this.status === 'running' && extra.status) this.status = extra.status;
    if (this.status === 'running') this.status = result ? 'completed' : 'unknown';
    const completedAt = isoNow(this.now);
    const duration = extra.elapsedMs ?? Math.max(0, Date.parse(completedAt) - Date.parse(this.startedAt));
    const planning = result?.planning as Record<string, unknown> | undefined;
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    const rowSummaries = rows.map((row, index) => ({
      order: index,
      row_id: row.row_id,
      channel_id: row.channel_id,
      channel_label: row.channel_label,
      status: row.status,
      message: row.message,
      retrieved_at: row.retrieved_at,
      offer_count: Array.isArray(row.offers) ? row.offers.length : 0,
      cache_hit: row.cache_hit,
      match_summary: row.match_summary,
    }));
    const offerCount = this.offers.length;
    const internalOfferCount = this.offers.filter(offer => offer.visibility_internal).length;
    const customerOfferCount = this.offers.filter(offer => offer.visibility_customer).length;
    const warning = extra.warning
      || (this.sampleAllowed ? null : { sample_storage: 'retention_permission_not_confirmed' });
    const anomaly = Boolean(
      rows.some(row => row.status === 'error')
      || this.events.some(event => ['error', 'identity_conflict', 'save_failed'].includes(event.kind))
      || (result?.notes || []).some(note => /失败|冲突/.test(note)),
    );
    const retentionDays = anomaly
      ? (this.options.retentionDays?.anomaly ?? TRAVEL_TRACE_RETENTION.anomalyDays)
      : (this.options.retentionDays?.metadata ?? TRAVEL_TRACE_RETENTION.metadataDays);
    const sampleDays = this.options.retentionDays?.samples ?? TRAVEL_TRACE_RETENTION.sampleDays;
    const retentionUntil = new Date(this.now().getTime() + retentionDays * 86400000).toISOString();
    const sampleUntil = this.sampleAllowed
      ? new Date(this.now().getTime() + Math.min(sampleDays, retentionDays) * 86400000).toISOString()
      : null;
    const permissions = {
      ...(this.options.permissions || {}),
      role: this.options.role || 'unknown',
      customer_view: this.options.customerView === true,
      customer_points_view: this.options.customerPointsView === true,
      admin_diagnostics: this.options.permissions?.admin_diagnostics === true,
    };
    // Choose one representative per presentation group after all rows are
    // known (the cheapest safe projection). Other group members stay visible
    // and expandable, never deleted.
    const representative = new Map<string, { index: number; price: number }>();
    this.offers.forEach((offer, index) => {
      const key = offer.group_key || '';
      if (!key) return;
      const price = Number(offer.total_price);
      const current = representative.get(key);
      if (!current || (Number.isFinite(price) && price < current.price)) {
        representative.set(key, { index, price: Number.isFinite(price) ? price : Infinity });
      }
    });
    this.offers.forEach((offer, index) => {
      const chosen = offer.group_key ? representative.get(offer.group_key) : undefined;
      offer.group_representative = chosen ? chosen.index === index : false;
    });
    const record: TravelTraceRecord = {
      trace_id: this.traceId,
      user_id: this.options.userId,
      conversation_id: this.options.conversationId || null,
      run_id: this.options.runId || null,
      tool_call_id: this.options.toolCallId || null,
      tool_name: this.options.toolName || null,
      parent_trace_id: this.options.parentTraceId || null,
      entry: this.options.entry,
      schema_version: TRAVEL_TRACE_SCHEMA_VERSION,
      status: extra.status || this.status,
      started_at: this.startedAt,
      completed_at: completedAt,
      duration_ms: Math.max(0, Math.round(duration || 0)),
      query: this.query,
      permission_snapshot: permissions,
      config_snapshot: this.config,
      decision: {
        ...this.decision,
        ...(planning ? {
          plan: {
            mode: planning.mode,
            selected: planning.selected,
            helpers: planning.helpers,
            skipped: planning.skipped,
            cache: planning.cache,
          },
        } : {}),
      },
      result_summary: {
        kind: result?.kind || null,
        retrieved_at: result?.retrieved_at || null,
        channel_count: rows.length,
        row_summaries: rowSummaries,
        offer_sources: offerCount,
        internal_visible_offers: internalOfferCount,
        customer_visible_offers: customerOfferCount,
        planning_mode: planning?.mode,
        customer_pricing: result?.customer_pricing,
        notes: result?.notes,
        trace_id: this.traceId,
      },
      events: this.events.slice(-1000),
      sample_allowed: this.sampleAllowed,
      sample_storage: this.sampleAllowed
        ? (Object.keys(this.samples).length ? 'retained_redacted' : 'no_adapter_sample')
        : 'not_permitted_metadata_only',
      samples: this.sampleAllowed && Object.keys(this.samples).length ? this.samples : null,
      retention_until: retentionUntil,
      sample_retention_until: sampleUntil,
      anomaly,
      warning,
    };
    this.completed = true;
    const adminClient = this.options.adminClient;
    if (!adminClient?.from) return;
    try {
      const { error } = await adminClient.from('travel_query_traces').insert(record);
      if (error) throw error;
      const channelRows = Array.from(this.channels.values()).map((channel, index) => ({
        trace_id: this.traceId,
        user_id: this.options.userId,
        order_index: index,
        channel_id: channel.channel_id || 'unknown',
        channel_label: channel.channel_label || '',
        role: channel.role || '',
        status: channel.status || '',
        message: String(channel.message || '').slice(0, 600),
        retrieved_at: channel.retrieved_at || null,
        latency_ms: Number.isFinite(Number(channel.latency_ms)) ? Math.round(Number(channel.latency_ms)) : null,
        error_code: channel.error_code || '',
        cache_hit: channel.cache_hit === true,
        cache_source_trace_id: channel.cache_source_trace_id || '',
        requested: channel.requested === true,
        selection: channel.selection || '',
        enabled: channel.enabled === true,
        state: channel.state || '',
        retries: Number.isFinite(Number(channel.retries)) ? Math.trunc(Number(channel.retries)) : 0,
        upstream_declared_rows: Number.isFinite(Number(channel.upstream_declared_rows)) ? Number(channel.upstream_declared_rows) : null,
        upstream_received_rows: Number.isFinite(Number(channel.upstream_received_rows)) ? Number(channel.upstream_received_rows) : null,
        upstream_truncated: channel.upstream_truncated === true,
        identity_lookup: channel.identity_lookup || '',
        metadata_safe: channel.metadata_safe || {},
      }));
      if (channelRows.length) {
        const channelInsert = await adminClient.from('travel_trace_channels').insert(channelRows);
        if (channelInsert?.error) throw channelInsert.error;
      }
      if (this.offers.length) {
        const offerRows = this.offers.map((offer, index) => ({
          trace_id: this.traceId,
          user_id: this.options.userId,
          order_index: index,
          source_row_id: offer.source_row_id || '',
          raw_index: offer.raw_index ?? null,
          channel_id: offer.channel_id || '',
          offer_id: offer.offer_id || '',
          customer_offer_id: offer.customer_offer_id || '',
          price_kind: offer.price_kind || '',
          parse_status: offer.parse_status || '',
          parse_reasons: offer.parse_reasons || [],
          field_basis: offer.field_basis || {},
          classification: offer.classification || '',
          visibility_internal: offer.visibility_internal === true,
          visibility_customer: offer.visibility_customer === true,
          filter_reasons: offer.filter_reasons || [],
          group_key: offer.group_key || '',
          group_representative: offer.group_representative === true,
          page: offer.page ?? null,
          model_referenced: offer.model_referenced === true,
          display_status: offer.display_status || 'unknown',
          currency: offer.currency || '',
          total_price: offer.total_price ?? null,
          price_per_night: offer.price_per_night ?? null,
          tax_included: offer.tax_included ?? null,
          room_name: offer.room_name || '',
          rate_plan_name: offer.rate_plan_name || '',
          meal_plan: offer.meal_plan || '',
          cancellation_summary: offer.cancellation_summary || '',
          benefits_summary: offer.benefits_summary || '',
        }));
        // One batch insert for every offer row. Supabase/PostgREST accepts a
        // large bounded batch; split only to keep request bodies predictable.
        for (let offset = 0; offset < offerRows.length; offset += 400) {
          const offerInsert = await adminClient.from('travel_trace_offers').insert(offerRows.slice(offset, offset + 400));
          if (offerInsert?.error) throw offerInsert.error;
        }
      }
    } catch {
      try {
        await adminClient.from('travel_diagnostic_alerts').insert({
          trace_id: this.traceId,
          user_id: this.options.userId,
          kind: 'diagnostics_write_failed',
          message: '查询诊断记录写入失败；价格结果未受影响。',
        });
      } catch {
        // The price result remains authoritative even when all diagnostics are
        // unavailable.
      }
      this.record('diagnostics_write_failed', { trace_id: this.traceId });
      return;
    }
    if (this.offers.length) {
      // Offer rows and the parent trace were committed in separate statements;
      // fail-safe only. Parent presence is enough for the admin page.
    }
  }
}

export function createTravelTraceRecorder(options: TravelTraceRecorderOptions): TravelTraceRecorder {
  return new TravelTraceRecorder(options);
}

/** Client receipts are stored separately so "sent" is never confused with "seen". */
export async function recordTravelDisplayReceipt(
  adminClient: any,
  input: {
    userId: string;
    traceId: string;
    renderedOfferIds: string[];
    filters?: Record<string, unknown>;
    page?: number;
    collapsedGroups?: string[];
    source?: string;
    now?: Date;
  },
): Promise<{ ok: boolean; error?: string }> {
  if (!adminClient?.from || !input.userId || !input.traceId) return { ok: false, error: 'invalid_receipt' };
  try {
    const { data: trace, error: traceError } = await adminClient
      .from('travel_query_traces')
      .select('trace_id')
      .eq('trace_id', input.traceId)
      .eq('user_id', input.userId)
      .maybeSingle();
    if (traceError || !trace) return { ok: false, error: 'trace_not_found' };
    const rendered = Array.from(new Set((input.renderedOfferIds || []).map(String).filter(Boolean))).slice(0, 500);
    const at = (input.now || new Date()).toISOString();
    const { error } = await adminClient.from('travel_trace_displays').insert({
      trace_id: input.traceId,
      user_id: input.userId,
      source: String(input.source || 'client_receipt').slice(0, 40),
      rendered_offer_ids: rendered,
      filters: sanitizeDiagnosticValue(input.filters || {}, 0, 'filters'),
      page: Number.isFinite(Number(input.page)) ? Math.trunc(Number(input.page)) : 1,
      collapsed_groups: Array.isArray(input.collapsedGroups) ? input.collapsedGroups.map(String).slice(0, 100) : [],
      received_at: at,
    });
    if (error) return { ok: false, error: 'receipt_insert_failed' };
    if (rendered.length) {
      await adminClient
        .from('travel_trace_offers')
        .update({ display_status: 'rendered', updated_at: at })
        .eq('trace_id', input.traceId)
        .in('offer_id', rendered);
      const allOffers = await adminClient
        .from('travel_trace_offers')
        .select('offer_id')
        .eq('trace_id', input.traceId);
      const untouched = (allOffers?.data || [])
        .map((offer: Record<string, unknown>) => String(offer.offer_id || ''))
        .filter((id: string) => id && !rendered.includes(id));
      if (untouched.length) {
        await adminClient
          .from('travel_trace_offers')
          .update({ display_status: 'not_rendered', updated_at: at })
          .eq('trace_id', input.traceId)
          .in('offer_id', untouched);
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'receipt_failed' };
  }
}

export function parseSavedSample(samples: unknown, channelId: string): AdapterResult<TravelOffer> | null {
  if (!samples || typeof samples !== 'object') return null;
  const entry = (samples as Record<string, unknown>)[channelId];
  if (!entry || typeof entry !== 'object') return null;
  const record = entry as Record<string, unknown>;
  const offers = Array.isArray(record.offers)
    ? record.offers.filter(item => item && typeof item === 'object').map(item => {
        const offer = { ...(item as Record<string, unknown>) };
        // Stored samples use the adapter's camelCase field names. Keep them
        // structurally identical to a live adapter result.
        return offer as unknown as TravelOffer;
      })
    : [];
  return {
    channelId: String(record.channelId || channelId),
    status: String(record.status || (offers.length ? 'ok' : 'not_found')) as AdapterResult['status'],
    offers,
    ...(typeof record.message === 'string' ? { message: record.message } : {}),
    ...(typeof record.errorCode === 'string' ? { errorCode: record.errorCode } : {}),
    retrievedAt: String(record.retrievedAt || new Date(0).toISOString()),
    latencyMs: Number(record.latencyMs) || 0,
    ...(record.metadata && typeof record.metadata === 'object' ? { metadata: record.metadata as Record<string, unknown> } : {}),
  };
}

function offerIdentity(offer: ComparisonOffer): string {
  return String(offer.source_row_id || offer.offer_id || '')
    || [offer.price_kind, offer.currency, offer.total_price, offer.room_name, offer.rate_plan_name, offer.cancel_policy]
      .map(value => String(value ?? '')).join('|');
}

function offerFingerprint(offer: ComparisonOffer): string {
  return [
    offer.source_row_id, offer.price_kind, offer.currency, offer.total_price, offer.price_per_night,
    offer.tax_included, offer.room_name, offer.rate_plan_name, offer.meal_plan,
    offer.cancellation_class, offer.refundable, (offer.perks || []).join('|'),
  ].map(value => String(value ?? '')).join('~');
}

/**
 * Compare the stored old result with a replay rebuilt from the same retained
 * sample. It intentionally reports only observable differences, never
 * guesses at a reason that is not present in the stored rows.
 */
export function diffTravelComparison(
  original: HotelComparisonResult | null | undefined,
  replayed: HotelComparisonResult,
): Record<string, unknown> {
  const oldRows = Array.isArray(original?.rows) ? original!.rows : [];
  const newRows = Array.isArray(replayed.rows) ? replayed.rows : [];
  const maxRows = Math.max(oldRows.length, newRows.length);
  const channels: Array<Record<string, unknown>> = [];
  let added = 0;
  let removed = 0;
  let changed = 0;
  for (let index = 0; index < maxRows; index += 1) {
    const before = oldRows[index];
    const after = newRows[index];
    const beforeOffers = Array.isArray(before?.offers) ? before!.offers : [];
    const afterOffers = Array.isArray(after?.offers) ? after!.offers : [];
    const beforeMap = new Map(beforeOffers.map(offer => [offerIdentity(offer), offer]));
    const afterMap = new Map(afterOffers.map(offer => [offerIdentity(offer), offer]));
    const addedOffers: Array<Record<string, unknown>> = [];
    const removedOffers: Array<Record<string, unknown>> = [];
    const changedOffers: Array<Record<string, unknown>> = [];
    for (const [key, offer] of afterMap) {
      const old = beforeMap.get(key);
      if (!old) {
        added += 1;
        addedOffers.push({ source_row_id: key, offer_id: offer.offer_id, room_name: offer.room_name, total_price: offer.total_price, currency: offer.currency });
      } else if (offerFingerprint(old) !== offerFingerprint(offer)) {
        changed += 1;
        changedOffers.push({
          source_row_id: key,
          before: { room_name: old.room_name, total_price: old.total_price, tax_included: old.tax_included, meal_plan: old.meal_plan, refundable: old.refundable },
          after: { room_name: offer.room_name, total_price: offer.total_price, tax_included: offer.tax_included, meal_plan: offer.meal_plan, refundable: offer.refundable },
        });
      }
    }
    for (const [key, offer] of beforeMap) {
      if (!afterMap.has(key)) {
        removed += 1;
        removedOffers.push({ source_row_id: key, offer_id: offer.offer_id, room_name: offer.room_name, total_price: offer.total_price, currency: offer.currency });
      }
    }
    channels.push({
      index,
      channel_id: before?.channel_id || after?.channel_id || null,
      channel_label: before?.channel_label || after?.channel_label || null,
      before_status: before?.status || null,
      after_status: after?.status || null,
      before_count: beforeOffers.length,
      after_count: afterOffers.length,
      added: addedOffers,
      removed: removedOffers,
      changed: changedOffers,
    });
  }
  return {
    channel_differences: channels,
    summary: {
      added,
      removed,
      changed,
      before_rows: oldRows.length,
      after_rows: newRows.length,
      before_offers: oldRows.reduce((sum, row) => sum + (Array.isArray(row.offers) ? row.offers.length : 0), 0),
      after_offers: newRows.reduce((sum, row) => sum + (Array.isArray(row.offers) ? row.offers.length : 0), 0),
    },
  };
}

export type ReplayInput = {
  query: HotelComparisonRequest;
  customerView: boolean;
  customerPointsView?: boolean;
  views: TravelChannelAdminView[];
  currencyRates?: TravelComparisonContext['currencyRates'];
  samples: Record<string, unknown>;
  fixedNow: Date;
  traceId?: string;
  original?: HotelComparisonResult | null;
  settingsReady?: boolean;
  /** Channels actually selected for the original price query. */
  selectedChannelIds?: string[];
};

/**
 * Run the real comparison/planning/grouping/permission/display logic against
 * retained adapter output. No network, cache, channel statistics, order or
 * hotel-identity writes are possible in this context.
 */
export async function replayTravelComparison(input: ReplayInput): Promise<{
  result: HotelComparisonResult;
  diff: Record<string, unknown>;
  limitations: string[];
}> {
  const { runTravelHotelComparison } = await import('./travel-comparison.ts');
  const replayAdapters: Record<string, AdapterResult<TravelOffer>> = {};
  for (const view of input.views) {
    const sample = parseSavedSample(input.samples, view.id);
    if (sample) replayAdapters[view.id] = sample;
  }
  const limitations: string[] = [];
  const expectedChannelIds = Array.isArray(input.selectedChannelIds)
    ? new Set(input.selectedChannelIds.map(String))
    : null;
  for (const view of input.views) {
    if (expectedChannelIds && !expectedChannelIds.has(view.id)) continue;
    if (!replayAdapters[view.id]) limitations.push(`${view.id}: 缺少解析输出，只能重放到该层之前`);
  }
  const result = await runTravelHotelComparison(input.query, {
    offlineReplay: true,
    replayAdapterResults: replayAdapters,
    channelViews: input.views,
    customerTravelView: input.customerView,
    customerPointsView: input.customerPointsView === true,
    currencyRates: input.currencyRates,
    now: () => input.fixedNow,
    settingsReady: input.settingsReady !== false,
    deterministicIdSalt: `replay:${input.traceId || 'sample'}:${input.fixedNow.toISOString()}`,
    requestId: input.traceId,
  });
  return {
    result,
    diff: diffTravelComparison(input.original || null, result),
    limitations,
  };
}
