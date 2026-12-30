/**
 * Server-side verification for the ephemeral visible-page context sent by the
 * browser. The frontend context is only a hint: ownership, permission and
 * version are checked here before the model receives a sanitized
 * `verified_business_context` object. Stale, foreign or unreadable objects are
 * never passed to the model as facts.
 */
import type { RejectedSelectedOrderGuard } from './business-context-guard.ts';

export type BusinessContextInput = {
  client: any;
  userId: string;
  raw: unknown;
  hasFeature?: (feature: string) => Promise<boolean>;
};

export type VerifiedSelectedOrder = {
  id: string;
  order_code: string;
  version: number;
  type: string;
  status: string;
  order_date: string;
  service_date: string;
  updated_at: string;
};

export type VerifiedBusinessContext = {
  provided: boolean;
  accepted: boolean;
  reason: string;
  context: Record<string, unknown> | null;
  /** Server-only; stripped before the context is sent to the model. */
  guard?: RejectedSelectedOrderGuard;
};

const VIEW_FEATURES: Record<string, string | null> = {
  home: 'dashboard.view',
  dashboard: 'dashboard.view',
  orders: 'orders.view',
  calendar: 'orders.view',
  hotels: 'orders.view',
  ledger: 'ledger.view',
  otherIncome: 'other_income.manage',
  quality: 'quality.view',
  ai: null,
  knowledge: null,
  memory: null,
  settings: null,
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const limitString = (value: unknown, max = 200) => String(value ?? '').trim().slice(0, max);
const sanitizeFilters = (value: unknown) => {
  if (!isRecord(value)) return {};
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, item] of Object.entries(value).slice(0, 40)) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,39}$/.test(key)) continue;
    if (item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      out[key] = typeof item === 'string' ? item.slice(0, 200) : item;
    }
  }
  return out;
};

async function featureAllowed(hasFeature: ((feature: string) => Promise<boolean>) | undefined, feature: string | null): Promise<boolean> {
  if (!feature) return true;
  if (!hasFeature) return false;
  try { return await hasFeature(feature) === true; } catch { return false; }
}

export async function verifyBusinessContext({ client, userId, raw, hasFeature }: BusinessContextInput): Promise<VerifiedBusinessContext> {
  if (!isRecord(raw) || !Object.keys(raw).length) return { provided: false, accepted: false, reason: 'not_provided', context: null };
  const selected = isRecord(raw.selected_order) ? raw.selected_order : null;
  const selectedId = selected ? limitString(selected.id, 200) : '';
  const selectedCode = selected ? limitString(selected.order_code, 120) : '';
  let serialized = '';
  try { serialized = JSON.stringify(raw); } catch { return { provided: true, accepted: false, reason: 'invalid_context', context: null }; }
  if (serialized.length > 8000) return { provided: true, accepted: false, reason: 'context_too_large', context: null };

  const view = limitString(raw.view, 40) || 'unknown';
  const requiredFeature = view in VIEW_FEATURES ? VIEW_FEATURES[view] : null;
  const selectedOrderAccess = selected ? await featureAllowed(hasFeature, 'orders.view') : false;
  const rejected = (reason: string): VerifiedBusinessContext => {
    const guard: RejectedSelectedOrderGuard | undefined = (selectedId || selectedCode)
      ? {
        kind: 'selected_order',
        ...(selectedId ? { id: selectedId } : {}),
        ...(selectedCode ? { order_code: selectedCode } : {}),
        reason,
        order_access_allowed: selectedOrderAccess,
      }
      : undefined;
    return { provided: true, accepted: false, reason, context: null, ...(guard ? { guard } : {}) };
  };
  if (!(await featureAllowed(hasFeature, requiredFeature))) return rejected('permission_denied');

  const context: Record<string, unknown> = { view, view_label: limitString(raw.view_label, 80) || view };
  const filters = sanitizeFilters(raw.filters);
  if (Object.keys(filters).length) context.filters = filters;
  for (const key of ['date_field', 'selected_date', 'drill'] as const) {
    const value = limitString(raw[key], 120);
    if (value) context[key] = value;
  }
  if (isRecord(raw.period)) {
    context.period = {
      all: raw.period.all === true,
      start: limitString(raw.period.start, 20),
      end: limitString(raw.period.end, 20),
      month: limitString(raw.period.month, 20),
    };
  }
  if (typeof raw.visible_order_count === 'number' && Number.isFinite(raw.visible_order_count)) context.visible_order_count = Math.max(0, Math.min(100000, Math.trunc(raw.visible_order_count)));

  if (selected) {
    const rawVersion = selected.version;
    if (!selectedId || rawVersion === undefined || rawVersion === null || !Number.isFinite(Number(rawVersion))) {
      return rejected('selected_order_identity_incomplete');
    }
    if (!selectedOrderAccess) return rejected('permission_denied');
    // The user-scoped client and the explicit user_id equality both enforce
    // ownership; RLS remains the final boundary in production.
    const { data, error } = await client.from('orders')
      .select('id,order_code,version,type,status,order_date,service_date,updated_at')
      .eq('id', selectedId).eq('user_id', userId).maybeSingle();
    if (error) return rejected('selected_order_lookup_failed');
    if (!data) return rejected('selected_order_not_found_or_forbidden');
    if (Number(data.version) !== Number(rawVersion)) return rejected('selected_order_version_mismatch');
    if (selected.order_code && limitString(selected.order_code, 120) !== limitString(data.order_code, 120)) {
      return rejected('selected_order_mismatch');
    }
    const order: VerifiedSelectedOrder = {
      id: String(data.id), order_code: String(data.order_code || ''), version: Number(data.version) || 0,
      type: String(data.type || 'hotel'), status: String(data.status || ''),
      order_date: String(data.order_date || ''), service_date: String(data.service_date || ''), updated_at: String(data.updated_at || ''),
    };
    context.selected_order = order;
  }
  return { provided: true, accepted: true, reason: 'verified', context };
}
