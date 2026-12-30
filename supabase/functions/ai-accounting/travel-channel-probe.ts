/**
 * Admin-only live connection checks for travel channels.
 *
 * A check uses a real MCP initialize + tools/list (and, for Directrate, its
 * free usage tool) or, for Ctrip Wendao, a minimal read-only query. It never
 * calls booking/payment tools. Credentials stay in Edge Function secrets or a
 * server-only token store and are never returned.
 */
import type { McpListedTool } from './mcp-http-client.ts';
import { McpHttpClient } from './mcp-http-client.ts';
import { runtimeEnv } from './travel-provider.ts';
import { travelChannelById } from './travel-channels.ts';
import type { TravelChannelStatus } from './travel-channels.ts';

export type TravelChannelQuota = {
  remaining?: number;
  total?: number;
  used?: number;
  unit?: string;
  resetAt?: string;
  note?: string;
};

export type TravelChannelProbeResult = {
  channelId: string;
  ok: boolean;
  latencyMs: number;
  checkedAt: string;
  message: string;
  toolsCount?: number;
  requiredTools?: string[];
  missingTools?: string[];
  quota?: TravelChannelQuota;
  authExpiresAt?: string | null;
  serviceLabel?: string;
};

export type TravelChannelProbeOptions = {
  channelId: string;
  env?: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  /** OAuth token loaded from the server-only token store. */
  accessToken?: string;
  /** Skip credential preflight when the caller already resolved an OAuth grant. */
  authorized?: boolean;
};

const DEFAULT_TIMEOUT_MS = 15000;
const DIRECTRATE_MCP_URL = 'https://api.directrate.dev/mcp';
const CTRIP_WENDAO_URL = 'https://wendao-skill-prod.ctrip.com/skill/query';

const REQUIRED_TOOLS: Record<string, string[]> = {
  rollinggo: ['getHotelSearchTags', 'searchHotels', 'getHotelStaticInfo', 'getHotelDetail'],
  trivago: ['trivago-accommodation-search'],
  skiplagged: ['sk_hotels_search', 'sk_hotel_details', 'sk_flights_search'],
  mytour: ['find_hotel'],
  flybest: ['sabre_hotel_search', 'sabre_hotel_rates_coded'],
  liteapi: ['post_hotels_rates', 'get_data_hotels'],
  directrate: ['shop', 'award', 'hotels', 'usage'],
  kiwi: ['search-flight'],
  viator: ['search_experiences', 'get_experience_details'],
  tripdeals: [],
};

const MCP_URLS: Record<string, string> = {
  rollinggo: 'https://mcp.rollinggo.cn/mcp',
  trivago: 'https://mcp.trivago.com/mcp',
  skiplagged: 'https://mcp.skiplagged.com/mcp',
  mytour: 'https://mytour.travel/mcp',
  flybest: 'https://ai.flybest.org/mcp',
  liteapi: 'https://mcp.connect.nuitee.com/api/mcp',
  directrate: DIRECTRATE_MCP_URL,
  kiwi: 'https://mcp.kiwi.com',
  viator: 'https://exp-app-mcp.prod.ep.viator.com/mcp',
  tripdeals: 'https://ext-agent-api.trip.com/mcp',
};

const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

/** Remove credential-shaped text from any diagnostic message. */
export function sanitizeProbeMessage(value: unknown): string {
  let text = value instanceof Error ? value.message : String(value ?? '');
  text = text
    .replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer [已隐藏]')
    .replace(/([?&](?:api[_-]?key|token|access[_-]?token|secret)=)[^&\s]+/gi, '$1[已隐藏]')
    .replace(/\b(sk|pk|key|tok|sand)_[A-Za-z0-9_-]{8,}\b/gi, '[已隐藏]')
    .replace(/\b[A-Za-z0-9_-]{36,}\b/g, '[已隐藏]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, 320);
}

const asNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

function parseJsonText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  for (const candidate of [trimmed, fenced]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try a JSON slice.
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

function usageFromPayload(payload: unknown): TravelChannelQuota | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const record = payload as Record<string, unknown>;
  const nested = record.usage && typeof record.usage === 'object' && !Array.isArray(record.usage)
    ? record.usage as Record<string, unknown>
    : record;
  const pick = (...keys: string[]) => keys.map(key => asNumber(nested[key])).find(value => value !== undefined);
  const remaining = pick('remaining', 'credits_remaining', 'remaining_credits', 'credits_left');
  const total = pick('total', 'credits_total', 'monthly_credits', 'allowance', 'limit', 'credits_limit');
  const used = pick('used', 'credits_used_this_key', 'credits_used', 'used_credits', 'spent');
  const resetRaw = nested.reset_at ?? nested.resets_at ?? nested.resets_on ?? nested.period_end ?? nested.reset;
  const resetAt = typeof resetRaw === 'string' ? resetRaw : undefined;
  if (remaining === undefined && total === undefined && used === undefined) return undefined;
  return {
    ...(remaining !== undefined ? { remaining } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(used !== undefined ? { used } : {}),
    ...(resetAt ? { resetAt } : {}),
    unit: 'credits',
    note: '来自供应商免费 usage 工具；具体扣费以供应商账单为准。',
  };
}

async function readQuotaResult(client: McpHttpClient): Promise<TravelChannelQuota | undefined> {
  try {
    const result = await client.callTool('usage', {});
    if (result.isError) return undefined;
    if (result.structuredContent !== undefined && result.structuredContent !== null) {
      const parsed = usageFromPayload(result.structuredContent);
      if (parsed) return parsed;
    }
    const text = (result.content || [])
      .filter(item => item.type === 'text' && typeof item.text === 'string')
      .map(item => String(item.text))
      .join('\n');
    if (!text) return undefined;
    for (const line of text.split('\n')) {
      const parsed = usageFromPayload(parseJsonText(line));
      if (parsed) return parsed;
    }
    return usageFromPayload(parseJsonText(text));
  } catch {
    return undefined;
  }
}

function baseResult(channel: TravelChannelStatus, startedAt: number, checkedAt: string, ok: boolean, message: string): TravelChannelProbeResult {
  return {
    channelId: channel.id,
    ok,
    latencyMs: Math.max(0, Math.round(nowMs() - startedAt)),
    checkedAt,
    message,
    serviceLabel: channel.serviceName,
  };
}

function authHeaders(channel: TravelChannelStatus, apiKey: string): Record<string, string> {
  if (channel.id === 'rollinggo' || channel.id === 'flybest') return { Authorization: `Bearer ${apiKey}` };
  if (channel.id === 'liteapi') return { 'X-API-Key': apiKey };
  if (channel.id === 'directrate') return { 'x-api-key': apiKey };
  return {};
}

function credentialFor(channelId: string, env: (name: string) => string | undefined, overrideToken?: string): string {
  if (overrideToken) return overrideToken.trim();
  if (channelId === 'rollinggo') return String(env('ROLLINGGO_API_KEY') || '').trim();
  if (channelId === 'flybest') return String(env('FLYBEST_ACCESS_TOKEN') || '').trim();
  if (channelId === 'liteapi') return String(env('LITEAPI_API_KEY') || '').trim();
  if (channelId === 'directrate') return String(env('DIRECTRATE_API_KEY') || '').trim();
  if (channelId === 'ctrip') return String(env('CTRIP_WENDAO_TOKEN') || '').trim();
  return '';
}

async function probeCtripWendao(
  channel: TravelChannelStatus,
  token: string,
  startedAt: number,
  checkedAt: string,
  options: TravelChannelProbeOptions,
): Promise<TravelChannelProbeResult> {
  if (!token) return baseResult(channel, startedAt, checkedAt, false, '缺少 CTRIP_WENDAO_TOKEN，尚未执行真实查询。');
  const timeoutMs = Math.min(45000, Math.max(3000, options.timeoutMs || DEFAULT_TIMEOUT_MS));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await (options.fetchImpl || fetch)(CTRIP_WENDAO_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
      },
      body: JSON.stringify({ query: '广州瑰丽酒店明天入住 1 晚的价格' }),
      signal: controller.signal,
      redirect: 'error',
    });
    const text = (await response.text()).slice(0, 50000);
    if (!response.ok) {
      let message = `问道返回 HTTP ${response.status}`;
      const parsed = parseJsonText(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const errorMessage = (parsed as Record<string, unknown>).message || (parsed as Record<string, unknown>).error;
        if (typeof errorMessage === 'string' && errorMessage.trim()) message += `：${errorMessage.trim().slice(0, 180)}`;
      }
      return baseResult(channel, startedAt, checkedAt, false, sanitizeProbeMessage(message));
    }
    const trimmed = text.trim();
    if (!trimmed) return baseResult(channel, startedAt, checkedAt, false, '问道返回空响应，未确认连接成功。');
    if (/^\s*\{/.test(trimmed)) {
      const parsed = parseJsonText(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const errorMessage = record.message || record.error || record.msg;
        if (errorMessage && /invalid token|unauthor|forbidden|expired|invalid/i.test(String(errorMessage))) {
          return baseResult(channel, startedAt, checkedAt, false, `问道返回授权错误：${String(errorMessage).slice(0, 180)}`);
        }
      }
    }
    return baseResult(channel, startedAt, checkedAt, true, '问道真实只读查询成功；返回自然语言摘要，不代表已核对精确房型与取消条款。');
  } catch (error) {
    if (controller.signal.aborted) return baseResult(channel, startedAt, checkedAt, false, `问道查询超时（${timeoutMs}ms）。`);
    return baseResult(channel, startedAt, checkedAt, false, `问道连接失败：${sanitizeProbeMessage(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run one admin-requested connectivity check. The function never throws for
 * ordinary supplier/auth failures; it returns a structured failure that the
 * admin endpoint can persist and display.
 */
export async function probeTravelChannel(options: TravelChannelProbeOptions): Promise<TravelChannelProbeResult> {
  const startedAt = nowMs();
  const now = options.now || (() => new Date());
  const checkedAt = now().toISOString();
  const env = options.env || runtimeEnv;
  const channel = travelChannelById(options.channelId, env, {
    authorized: options.authorized ? { [options.channelId]: true } : undefined,
  });
  if (!channel) {
    const fallback: TravelChannelStatus = {
      id: options.channelId,
      label: options.channelId,
      kind: 'hotel',
      state: 'unavailable',
      enabled: false,
      requirement: '',
      reason: '未知渠道',
      adapterImplemented: false,
      interfaceConfirmed: false,
      credentialsConfigured: false,
      blockers: ['unknown'],
      commissionRule: '',
      serviceName: options.channelId,
      capabilities: [],
      pricingNature: 'unavailable',
      credentialKind: 'none',
      credentialEnvNames: [],
      docsUrl: '',
      setupUrl: '',
      isHelper: false,
      isDefault: false,
      sandbox: false,
    };
    return baseResult(fallback, startedAt, checkedAt, false, '未知渠道，无法测试。');
  }
  if (!channel.adapterImplemented && channel.id !== 'tripdeals') {
    return baseResult(
      channel,
      startedAt,
      checkedAt,
      false,
      channel.id === 'tripdeals'
        ? 'Trip Deals 当前工具列表为空（官方服务升级暂停），未发送查询。'
        : '该渠道尚未实现服务端适配器，未发送查询。',
    );
  }
  if (channel.id === 'ctrip') {
    return probeCtripWendao(channel, credentialFor(channel.id, env), startedAt, checkedAt, options);
  }

  const needsCredential = channel.credentialKind !== 'none';
  const token = credentialFor(channel.id, env, options.accessToken);
  if (needsCredential && !token && !(channel.id === 'flybest' && options.authorized)) {
    return baseResult(
      channel,
      startedAt,
      checkedAt,
      false,
      channel.credentialKind === 'oauth' ? '尚未完成 OAuth 授权，未发送查询。' : '缺少服务端凭据，未发送查询。',
    );
  }
  const url = channel.id === 'rollinggo' ? (String(env('ROLLINGGO_MCP_URL') || '').trim() || MCP_URLS[channel.id]) : MCP_URLS[channel.id];
  if (!url) return baseResult(channel, startedAt, checkedAt, false, `未配置 ${channel.id} 的服务端地址。`);
  const headers = needsCredential && token ? authHeaders(channel, token) : {};
  const timeoutMs = Math.min(60000, Math.max(3000, options.timeoutMs || DEFAULT_TIMEOUT_MS));
  const client = new McpHttpClient({
    url,
    headers,
    timeoutMs,
    clientName: 'shayin-channel-test',
    clientVersion: '1.0.0',
    fetchImpl: options.fetchImpl,
  });

  try {
    const tools: McpListedTool[] = await client.listAllTools(5);
    const names = tools.map(tool => String(tool?.name || '')).filter(Boolean);
    if (channel.id === 'tripdeals' && names.length === 0) {
      return {
        ...baseResult(channel, startedAt, checkedAt, false, 'Trip Deals 握手成功但工具列表为空（官方服务升级暂停），未发送查询。'),
        toolsCount: 0,
        requiredTools: [],
        missingTools: [],
      };
    }
    if (channel.id === 'tripdeals' && names.length > 0) {
      return {
        ...baseResult(channel, startedAt, checkedAt, false, `Trip Deals 工具列表已恢复（${names.length} 个），但服务端适配器尚未实现和审核，仍不会查询或启用。`),
        toolsCount: names.length,
        requiredTools: [],
        missingTools: [],
      };
    }
    const required = REQUIRED_TOOLS[channel.id] || [];
    const missing = required.filter(name => !names.includes(name));
    if (missing.length) {
      return {
        ...baseResult(
          channel,
          startedAt,
          checkedAt,
          false,
          `已连接服务端，但缺少必需工具：${missing.slice(0, 6).join('、')}。${channel.id === 'tripdeals' ? '官方服务可能仍处于暂停状态。' : ''}`,
        ),
        toolsCount: names.length,
        requiredTools: required,
        missingTools: missing,
      };
    }
    let quota: TravelChannelQuota | undefined;
    if (channel.id === 'directrate') quota = await readQuotaResult(client);
    const quotaMessage = quota && quota.remaining !== undefined
      ? ` 剩余额度：${quota.remaining}${quota.total !== undefined ? ` / ${quota.total}` : ''} credits。`
      : '';
    return {
      ...baseResult(
        channel,
        startedAt,
        checkedAt,
        true,
        `连接成功：${names.length} 个工具；${required.length ? `已确认必需工具 ${required.length} 项；` : ''}仅执行只读握手/工具列表。${quotaMessage}`,
      ),
      toolsCount: names.length,
      requiredTools: required,
      missingTools: [],
      ...(quota ? { quota } : {}),
    };
  } catch (error) {
    return baseResult(channel, startedAt, checkedAt, false, `连接失败：${sanitizeProbeMessage(error)}`);
  }
}
