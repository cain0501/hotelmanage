/**
 * Admin exchange-rate settings endpoint.
 *
 * POST actions:
 *   list    - read the current system rates
 *   save    - save all manually entered rates
 *   refresh - fetch one live snapshot and replace all rates atomically
 *
 * Only approved administrators can use the endpoint. The quote runtime reads
 * the same service-role table directly; it never calls this endpoint.
 */
import {
  CURRENCY_EXCHANGE_RATE_TABLE,
  ONLINE_EXCHANGE_RATE_PROVIDER,
  ONLINE_EXCHANGE_RATE_URL,
  SUPPORTED_FX_CURRENCIES,
  normalizeExchangeRateRows,
  onlineRateBookFromPayload,
  validateManualExchangeRates,
} from '../_shared/currency.ts';
import type { ExchangeRateRow, ExchangeRateSource } from '../_shared/currency.ts';

export type ExchangeRatesDeps = {
  env: (name: string) => string | undefined;
  createClient: (url: string, key: string, options?: Record<string, unknown>) => any;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

const MIGRATION_HINT = '请先执行 20270101133000_currency_exchange_rates.sql 迁移。';

function isMissingRelationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code || '');
  return code === '42P01' || code === 'PGRST205';
}

type LoadedRates = { rows: ExchangeRateRow[]; schemaReady: boolean; schemaMessage: string };

async function loadRates(adminClient: any): Promise<LoadedRates> {
  try {
    const { data, error } = await adminClient
      .from(CURRENCY_EXCHANGE_RATE_TABLE)
      .select('currency_code,currency_name,cny_per_unit,source,source_updated_at,updated_at');
    if (error) {
      if (isMissingRelationError(error)) {
        return { rows: [], schemaReady: false, schemaMessage: `汇率表尚未建立。${MIGRATION_HINT}` };
      }
      return { rows: [], schemaReady: false, schemaMessage: '汇率配置读取失败，请稍后重试。' };
    }
    return { rows: normalizeExchangeRateRows(data), schemaReady: true, schemaMessage: '' };
  } catch {
    return { rows: [], schemaReady: false, schemaMessage: '汇率配置读取失败，请稍后重试。' };
  }
}

function serializeState(
  loaded: LoadedRates,
  options: { generatedAt: string },
) {
  const rows = new Map(loaded.rows.map(row => [row.currency_code, row]));
  let lastUpdatedAt: string | null = null;
  let lastOnlineUpdatedAt: string | null = null;
  const rates = SUPPORTED_FX_CURRENCIES.map((definition) => {
    const row = rows.get(definition.code);
    if (!row) {
      return {
        currency_code: definition.code,
        currency_name: definition.name,
        cny_per_unit: null,
        source: 'unset',
        source_updated_at: null,
        updated_at: null,
      };
    }
    if (row.source_updated_at && (!lastUpdatedAt || row.source_updated_at > lastUpdatedAt)) lastUpdatedAt = row.source_updated_at;
    if (row.source === 'online' && row.source_updated_at && (!lastOnlineUpdatedAt || row.source_updated_at > lastOnlineUpdatedAt)) {
      lastOnlineUpdatedAt = row.source_updated_at;
    }
    return {
      currency_code: definition.code,
      currency_name: definition.name,
      cny_per_unit: row.cny_per_unit,
      source: row.source || 'manual',
      source_updated_at: row.source_updated_at || null,
      updated_at: row.updated_at || null,
    };
  });
  return {
    schemaReady: loaded.schemaReady,
    schemaMessage: loaded.schemaMessage,
    baseCurrency: 'CNY',
    provider: ONLINE_EXCHANGE_RATE_PROVIDER,
    rates,
    generatedAt: options.generatedAt,
    lastUpdatedAt,
    lastOnlineUpdatedAt,
  };
}

async function writeAudit(adminClient: any, actorUserId: string, action: string, details: Record<string, unknown>) {
  try {
    await adminClient.from('admin_audit_logs').insert({
      actor_user_id: actorUserId,
      target_user_id: null,
      action,
      details,
    });
  } catch {
    // Audit logging is best effort and never holds credentials.
  }
}

async function upsertRates(
  adminClient: any,
  rates: Array<{ currency_code: string; cny_per_unit: number }>,
  source: ExchangeRateSource,
  sourceUpdatedAt: string,
  actorUserId: string,
) {
  const names = new Map(SUPPORTED_FX_CURRENCIES.map(item => [item.code, item.name]));
  const rows = rates.map(item => ({
    currency_code: item.currency_code,
    currency_name: names.get(item.currency_code) || item.currency_code,
    cny_per_unit: item.cny_per_unit,
    source,
    source_updated_at: sourceUpdatedAt,
    updated_by: actorUserId,
  }));
  return adminClient
    .from(CURRENCY_EXCHANGE_RATE_TABLE)
    .upsert(rows, { onConflict: 'currency_code' });
}

export async function handleExchangeRates(request: Request, deps: ExchangeRatesDeps): Promise<Response> {
  const env = deps.env;
  const fetchImpl = deps.fetchImpl || fetch;
  const now = deps.now || (() => new Date());
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: '只支持 POST' }, 405);

  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return json({ error: '请先登录' }, 401);
  const supabaseUrl = env('SUPABASE_URL') || '';
  const anonKey = env('SUPABASE_ANON_KEY') || '';
  const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: '汇率设置服务配置不完整' }, 503);

  const userClient = deps.createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const adminClient = deps.createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) return json({ error: '登录已过期，请重新登录' }, 401);
  const { data: profile, error: profileError } = await userClient
    .from('profiles')
    .select('role,account_status')
    .eq('user_id', user.id)
    .maybeSingle();
  if (profileError) return json({ error: '账户权限数据暂不可用' }, 503);
  if (!profile || profile.role !== 'admin' || profile.account_status !== 'approved') {
    return json({ error: '仅管理员可以查看和修改系统汇率' }, 403);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: '请求格式不正确' }, 400);
  }
  const action = String(body.action || 'list');
  const loaded = await loadRates(adminClient);

  if (action === 'list') {
    return json({ data: serializeState(loaded, { generatedAt: now().toISOString() }) });
  }

  if (action === 'save') {
    if (!loaded.schemaReady) return json({ error: loaded.schemaMessage || `汇率表不可用。${MIGRATION_HINT}` }, 503);
    const validated = validateManualExchangeRates(body.rates);
    if (!validated.ok) return json({ error: validated.error }, 400);
    const savedAt = now().toISOString();
    const { error: saveError } = await upsertRates(adminClient, validated.rates, 'manual', savedAt, user.id);
    if (saveError) return json({ error: `汇率保存失败：${saveError.message || '未知错误'}` }, 503);
    await writeAudit(adminClient, user.id, 'exchange_rates_saved', {
      count: validated.rates.length,
      source: 'manual',
    });
    const refreshed = await loadRates(adminClient);
    return json({ data: serializeState(refreshed, { generatedAt: now().toISOString() }) });
  }

  if (action === 'refresh') {
    if (!loaded.schemaReady) return json({ error: loaded.schemaMessage || `汇率表不可用。${MIGRATION_HINT}` }, 503);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let payload: unknown;
    try {
      const response = await fetchImpl(ONLINE_EXCHANGE_RATE_URL, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'shayin-hotel-workbench/1.0' },
        signal: controller.signal,
      });
      if (!response.ok) return json({ error: `在线汇率服务暂不可用（HTTP ${response.status}），本次未修改现有汇率。` }, 502);
      payload = await response.json();
    } catch (error) {
      const timeout = error instanceof Error && error.name === 'AbortError';
      return json({ error: timeout ? '在线汇率更新超时，本次未修改现有汇率。' : '无法连接在线汇率服务，本次未修改现有汇率。' }, 502);
    } finally {
      clearTimeout(timer);
    }
    const parsed = onlineRateBookFromPayload(payload);
    if (!parsed.ok) return json({ error: `${parsed.error}。本次未修改现有汇率。` }, 502);
    const sourceUpdatedAt = parsed.sourceUpdatedAt || now().toISOString();
    const manualRates = Object.entries(parsed.rates).map(([currency_code, cny_per_unit]) => ({ currency_code, cny_per_unit }));
    const { error: saveError } = await upsertRates(adminClient, manualRates, 'online', sourceUpdatedAt, user.id);
    if (saveError) return json({ error: `在线汇率写入失败：${saveError.message || '未知错误'}` }, 503);
    await writeAudit(adminClient, user.id, 'exchange_rates_refreshed', {
      count: manualRates.length,
      source: 'online',
      provider: ONLINE_EXCHANGE_RATE_PROVIDER,
      source_updated_at: sourceUpdatedAt,
    });
    const refreshed = await loadRates(adminClient);
    return json({ data: serializeState(refreshed, { generatedAt: now().toISOString() }) });
  }

  return json({ error: '未知操作' }, 400);
}
