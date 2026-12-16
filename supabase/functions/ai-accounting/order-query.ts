/**
 * Client wrappers for the read-only order/income RPCs.
 *
 * Access control stays in Postgres (RLS + security invoker). These helpers
 * only validate date parameters and shape RPC calls.
 */

export type OrderQueryMode =
  | 'detail'
  | 'unpaid_orders'
  | 'supplier_payables'
  | 'commission_outstanding'
  | 'invoice_issues'
  | 'duplicates';

export type OrderQueryResult = {
  matched_count?: number;
  truncated?: boolean;
  customer_outstanding_total?: number;
  supplier_outstanding_total?: number;
  commission_outstanding_total?: number;
  rows: Record<string, unknown>[];
  [key: string]: unknown;
};

export type BusinessSummaryResult = {
  summary: Record<string, unknown>;
  ranking: Record<string, unknown>[];
  topOrders: Record<string, unknown>[];
};

export type IncomeQueryResult = {
  matched_count?: number;
  truncated?: boolean;
  income_total?: number;
  expense_total?: number;
  net_total?: number;
  rows: Record<string, unknown>[];
  [key: string]: unknown;
};

type QueryClient = {
  rpc: (name: string, parameters: Record<string, unknown>) => Promise<{ data?: unknown; error?: unknown }>;
};

export function normalizeQueryDate(value: unknown, label: string): string {
  const text = String(value || '').trim();
  if (!text) return '';
  const match = text.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
  if (!match) throw new Error(`${label} 需要 YYYY-MM-DD 格式，或使用空字符串`);
  const dateText = match[1];
  const parsed = new Date(`${dateText}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dateText) throw new Error(`${label} 不是有效日期`);
  return dateText;
}

function normalizeLimit(value: unknown, fallback = 20): number {
  return Math.min(10000, Math.max(1, Math.floor(Number(value) || fallback)));
}

export async function callOrderQuery(client: QueryClient, mode: OrderQueryMode, args: Record<string, unknown>, limitOverride?: number): Promise<OrderQueryResult> {
  const pArgs = {
    date_field: args.date_field === 'service_date' ? 'service_date' : 'order_date',
    start: normalizeQueryDate(args.start, 'start'),
    end: normalizeQueryDate(args.end, 'end'),
    type: ['hotel', 'flight'].includes(String(args.type || '')) ? String(args.type) : 'all',
    location: String(args.location || ''),
    supplier: String(args.supplier || ''),
    booker: String(args.booker || ''),
    search_text: String(args.search_text || ''),
    include_failed: args.include_failed === true,
    include_no_invoice: args.include_no_invoice === true,
    limit: normalizeLimit(limitOverride ?? args.limit),
  };
  const { data, error } = await client.rpc('ai_order_query', { p_mode: mode, p_args: pArgs });
  if (error) throw error;
  const result = (data || {}) as Record<string, unknown>;
  return { ...result, rows: Array.isArray(result.rows) ? result.rows as Record<string, unknown>[] : [] };
}

export async function callBusinessSummary(client: QueryClient, args: Record<string, unknown>): Promise<BusinessSummaryResult> {
  const pArgs = {
    date_field: args.date_field === 'service_date' ? 'service_date' : 'order_date',
    start: normalizeQueryDate(args.start, 'start'),
    end: normalizeQueryDate(args.end, 'end'),
    type: ['hotel', 'flight'].includes(String(args.type || '')) ? String(args.type) : 'all',
    location: String(args.location || ''),
    supplier: String(args.supplier || ''),
    booker: String(args.booker || ''),
    group_by: ['none', 'location', 'supplier', 'booker', 'payment_platform'].includes(String(args.group_by || '')) ? String(args.group_by) : 'none',
    include_failed: args.include_failed === true,
  };
  const { data, error } = await client.rpc('ai_business_summary', { p_args: pArgs });
  if (error) throw error;
  const result = (data || {}) as Record<string, unknown>;
  return {
    summary: result.summary && typeof result.summary === 'object' ? result.summary as Record<string, unknown> : {},
    ranking: Array.isArray(result.ranking) ? result.ranking as Record<string, unknown>[] : [],
    topOrders: Array.isArray(result.topOrders) ? result.topOrders as Record<string, unknown>[] : [],
  };
}

export async function callIncomeQuery(client: QueryClient, args: Record<string, unknown>, limitOverride?: number): Promise<IncomeQueryResult> {
  const pArgs = {
    start: normalizeQueryDate(args.start, 'start'),
    end: normalizeQueryDate(args.end, 'end'),
    search_text: String(args.search_text || ''),
    kind: ['income', 'expense'].includes(String(args.kind || '')) ? String(args.kind) : 'all',
    related_ids: Array.isArray(args.related_ids) ? args.related_ids.map(String) : [],
    limit: normalizeLimit(limitOverride ?? args.limit),
  };
  const { data, error } = await client.rpc('ai_income_query', { p_args: pArgs });
  if (error) throw error;
  const result = (data || {}) as Record<string, unknown>;
  return { ...result, rows: Array.isArray(result.rows) ? result.rows as Record<string, unknown>[] : [] };
}
