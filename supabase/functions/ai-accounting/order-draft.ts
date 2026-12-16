/**
 * Server-side order-draft helpers for the AI workbench.
 *
 * A draft is not an order. It is a pending, per-conversation working copy that
 * the user can refine in chat, fill into the order form and save manually.
 * AI tools may only change operational order fields, never sales/financial
 * fields such as customer, GMV, cost, payment status or invoice ownership.
 */

export type OrderDraftRow = {
  id: string;
  conversation_id?: string | null;
  status?: string;
  intent?: string;
  normalized_payload?: Record<string, unknown>;
  source_material_names?: unknown;
  updated_at?: string;
  expires_at?: string;
  [key: string]: unknown;
};

export type DraftClient = {
  from: (table: string) => any;
};

export type SaveOrderDraftParams = {
  userId: string;
  conversationId: string;
  draft: Record<string, unknown>;
  materialNames?: string[];
  /** A new draft replaces the previous source; an in-place edit preserves it. */
  replaceMaterialSource?: boolean;
};

export type SavedOrderDraft = {
  id: string;
  draft: Record<string, unknown>;
};

const DRAFT_TABLE = 'order_intake_drafts';
const ACTIVE_DRAFT_FIELDS = 'id,conversation_id,status,intent,normalized_payload,source_material_names,updated_at,expires_at';
const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

/** Operational fields the AI may change in a draft. Sales/financial fields are excluded. */
export const AI_EDITABLE_ORDER_FIELDS = new Set([
  'type',
  'order_date',
  'service_date',
  'check_out_date',
  'location',
  'supplier',
  'product',
  'confirmation',
  'platform_order_no',
  'guest_names',
  'guest_count',
  'meal_plan',
  'rooms',
  'nights',
  'tickets',
  'channel',
  'upstream_name',
  'payment_deadline',
  'cancel_policy',
  'free_cancel_until',
  'status',
]);

const ORDER_FIELD_LABELS: Record<string, string> = {
  type: '类型',
  order_date: '下单日期',
  service_date: '入住/出发日期',
  check_out_date: '离店日期',
  location: '城市/航线',
  supplier: '酒店/航司',
  product: '房型/航班',
  confirmation: '确认号/票号',
  platform_order_no: '平台订单号',
  guest_names: '入住人/乘机人',
  guest_count: '入住人数',
  meal_plan: '餐型',
  rooms: '房间数',
  nights: '晚数',
  tickets: '票数',
  channel: '订单渠道',
  upstream_name: '供应商/同行',
  payment_deadline: '付款截止',
  cancel_policy: '取消政策',
  free_cancel_until: '免费取消截止',
  status: '订单状态',
};

const SALES_FIELD_LABELS: Record<string, string> = {
  customer: '客户',
  booker: '预订人',
  gmv: '售价/GMV',
  cost: '成本',
  received: '已收金额',
  customer_received: '客户已收金额',
  payment_status: '支付状态',
  customer_payment_status: '客户收款状态',
  supplier_paid: '供应商/平台已付金额',
  supplier_payment_status: '供应商/平台付款状态',
  payment_platform: '付款平台',
  settlement_mode: '结算模式',
  guest_payment_to: '客人支付给',
  commission_platform: '返佣平台',
  commission_expected: '预计佣金',
  commission_received: '已收佣金',
  commission_status: '佣金状态',
  commission_received_date: '佣金到账日期',
  direct_cost: '直接费用',
  invoice_status: '开票状态',
  invoice_company: '开票公司',
  profit_override: '利润覆盖值',
};

export function orderDraftFieldLabel(field: string): string {
  return ORDER_FIELD_LABELS[field] || SALES_FIELD_LABELS[field] || field;
}

export function isMissingOrderDraftTable(error: unknown): boolean {
  const likelyError = error as { code?: unknown; status?: unknown } | null | undefined;
  return Boolean(likelyError && ((typeof likelyError.code === 'string' && MISSING_TABLE_CODES.has(likelyError.code)) || likelyError.status === 404));
}

export function extractOrderDraftChanges(value: unknown): { allowed: Record<string, unknown>; rejected: string[] } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { allowed: {}, rejected: [] };
  const raw = value as Record<string, unknown>;
  const source = raw.order && typeof raw.order === 'object' && !Array.isArray(raw.order)
    ? raw.order as Record<string, unknown>
    : raw;
  const allowed: Record<string, unknown> = {};
  const rejected: string[] = [];
  for (const [key, fieldValue] of Object.entries(source)) {
    if (!AI_EDITABLE_ORDER_FIELDS.has(key)) {
      rejected.push(key);
      continue;
    }
    allowed[key] = fieldValue;
  }
  return { allowed, rejected };
}

export function mergeOrderDraftChanges(payload: unknown, changes: Record<string, unknown>): Record<string, unknown> {
  const base = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const existingOrder = base.order && typeof base.order === 'object' && !Array.isArray(base.order)
    ? base.order as Record<string, unknown>
    : {};
  return {
    ...base,
    intent: base.intent || 'order',
    order: { ...existingOrder, ...changes },
  };
}

export async function loadActiveOrderDraft(client: DraftClient, conversationId: string | null, now = new Date()): Promise<OrderDraftRow | null> {
  if (!conversationId) return null;
  const { data, error } = await client
    .from(DRAFT_TABLE)
    .select(ACTIVE_DRAFT_FIELDS)
    .eq('conversation_id', conversationId)
    .eq('status', 'pending')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    if (isMissingOrderDraftTable(error)) return null;
    throw error;
  }
  if (!data) return null;
  const expiresAt = Date.parse(String(data.expires_at || ''));
  if (Number.isFinite(expiresAt) && expiresAt <= now.getTime()) {
    await client
      .from(DRAFT_TABLE)
      .update({ status: 'expired' })
      .eq('id', data.id)
      .eq('status', 'pending');
    return null;
  }
  return data;
}

export async function saveActiveOrderDraft(client: DraftClient, params: SaveOrderDraftParams): Promise<SavedOrderDraft | null> {
  const { userId, conversationId, draft, materialNames = [], replaceMaterialSource = false } = params;
  if (!conversationId || !userId) return null;
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return null;
  if (draft.intent && draft.intent !== 'order') return null;
  const order = draft.order && typeof draft.order === 'object' && !Array.isArray(draft.order)
    ? draft.order as Record<string, unknown>
    : {};
  if (!Object.keys(order).length) return null;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + DRAFT_TTL_MS).toISOString();
  const channel = typeof order.channel === 'string' ? order.channel : null;
  const platformOrderNo = typeof order.platform_order_no === 'string' ? order.platform_order_no : null;
  const existing = await loadActiveOrderDraft(client, conversationId, now);
  const existingPayload = existing?.normalized_payload && typeof existing.normalized_payload === 'object' && !Array.isArray(existing.normalized_payload)
    ? existing.normalized_payload as Record<string, unknown>
    : {};
  const existingMaterial = existingPayload.material_order === true
    || (Array.isArray(existing?.source_material_names) && existing.source_material_names.length > 0);
  const isMaterialDraft = replaceMaterialSource ? materialNames.length > 0 : (materialNames.length > 0 || existingMaterial);
  const payload: Record<string, unknown> = { ...draft, intent: draft.intent || 'order', order };
  if (isMaterialDraft) payload.material_order = true;
  else if (replaceMaterialSource) delete payload.material_order;

  const updatePayload: Record<string, unknown> = {
    normalized_payload: payload,
    channel,
    platform_order_no: platformOrderNo,
    expires_at: expiresAt,
  };
  if (replaceMaterialSource || materialNames.length) updatePayload.source_material_names = materialNames;

  const updateExisting = async (id: string) => {
    const { data, error } = await client
      .from(DRAFT_TABLE)
      .update(updatePayload)
      .eq('id', id)
      .eq('user_id', userId)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();
    if (error) {
      if (isMissingOrderDraftTable(error)) return null;
      throw error;
    }
    return data?.id ? { id: String(data.id), draft: payload } : null;
  };

  if (existing?.id) return updateExisting(String(existing.id));

  const { data, error } = await client
    .from(DRAFT_TABLE)
    .insert({
      user_id: userId,
      conversation_id: conversationId,
      status: 'pending',
      intent: 'order',
      normalized_payload: payload,
      source_material_names: materialNames,
      channel,
      platform_order_no: platformOrderNo,
      expires_at: expiresAt,
    })
    .select('id')
    .single();
  if (error) {
    if (isMissingOrderDraftTable(error)) return null;
    if (String(error.code || '') === '23505') {
      const concurrent = await loadActiveOrderDraft(client, conversationId, now);
      if (concurrent?.id) return updateExisting(String(concurrent.id));
    }
    throw error;
  }
  return data?.id ? { id: String(data.id), draft: payload } : null;
}

export async function discardActiveOrderDraft(client: DraftClient, userId: string, conversationId: string | null, now = new Date()): Promise<OrderDraftRow | null> {
  if (!conversationId) return null;
  const active = await loadActiveOrderDraft(client, conversationId, now);
  if (!active?.id) return null;
  const { data, error } = await client
    .from(DRAFT_TABLE)
    .update({ status: 'discarded', discarded_at: now.toISOString() })
    .eq('id', active.id)
    .eq('user_id', userId)
    .eq('status', 'pending')
    .select(ACTIVE_DRAFT_FIELDS)
    .maybeSingle();
  if (error) {
    if (isMissingOrderDraftTable(error)) return null;
    throw error;
  }
  return data || { ...active, status: 'discarded' };
}
