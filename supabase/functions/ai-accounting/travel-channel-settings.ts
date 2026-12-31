/**
 * Admin channel preferences and the pure merge between configuration-derived
 * capability and persisted admin intent. A preference can disable or remove a
 * channel from default comparison; it can never make an unavailable or
 * unimplemented channel appear available.
 */
import type { TravelChannelStatus, TravelChannelStatus as BaseStatus } from './travel-channels.ts';

export type TravelChannelTestStatus = 'never' | 'success' | 'failed';

export type TravelChannelSettingRow = {
  channel_id: string;
  /** True only when an admin explicitly saved enabled/isDefault preferences. */
  preference_configured?: boolean | null;
  enabled?: boolean | null;
  is_default?: boolean | null;
  last_test_status?: string | null;
  last_test_message?: string | null;
  last_test_latency_ms?: number | null;
  last_test_at?: string | null;
  last_success_at?: string | null;
  last_query_status?: string | null;
  last_query_message?: string | null;
  last_query_latency_ms?: number | null;
  last_query_at?: string | null;
  last_query_success_at?: string | null;
  quota_remaining?: number | null;
  quota_total?: number | null;
  quota_unit?: string | null;
  quota_note?: string | null;
  auth_expires_at?: string | null;
  updated_by?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type TravelChannelQuotaView = {
  remaining: number | null;
  total: number | null;
  used: number | null;
  unit: string;
  note: string;
  resetAt?: string | null;
};

export type TravelChannelAdminView = BaseStatus & {
  /** Capability/credential state before admin enable/disable intent is applied. */
  available: boolean;
  /** Human-oriented effective connection label used by the admin UI. */
  connection: 'connected' | 'configured_untested' | 'missing_credentials' | 'missing_authorization' | 'paused' | 'not_implemented' | 'disabled' | 'test_failed';
  lastTest: {
    status: TravelChannelTestStatus;
    message: string;
    latencyMs: number | null;
    checkedAt: string | null;
    successAt: string | null;
  };
  lastQuery: {
    status: TravelChannelTestStatus;
    message: string;
    latencyMs: number | null;
    checkedAt: string | null;
    successAt: string | null;
  };
  quota: TravelChannelQuotaView | null;
  authExpiresAt: string | null;
  authExpiry: {
    status: 'unknown' | 'valid' | 'expiring_soon' | 'expired';
    daysRemaining: number | null;
    message: string;
  };
  updatedAt: string | null;
  /** Whether the admin may change enabled/isDefault through the UI. */
  manageable: boolean;
};

const nowIso = () => new Date().toISOString();
const MISSING_SCHEMA_CODES = new Set(['42P01', 'PGRST205']);
export const TRAVEL_CHANNEL_SETTINGS_TABLE = 'travel_channel_settings';

export function isMissingRelationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code || '');
  return MISSING_SCHEMA_CODES.has(code);
}

export function parseBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.trim().toLowerCase() === 'true') return true;
    if (value.trim().toLowerCase() === 'false') return false;
  }
  return null;
}

export function normalizeTravelChannelRows(input: unknown): TravelChannelSettingRow[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object' && !Array.isArray(row))
    .map((row) => ({
      channel_id: String(row.channel_id || '').trim(),
      preference_configured: parseBool(row.preference_configured),
      enabled: parseBool(row.enabled),
      is_default: parseBool(row.is_default),
      last_test_status: typeof row.last_test_status === 'string' ? row.last_test_status : null,
      last_test_message: typeof row.last_test_message === 'string' ? row.last_test_message.slice(0, 1000) : null,
      last_test_latency_ms: typeof row.last_test_latency_ms === 'number' && Number.isFinite(row.last_test_latency_ms)
        ? Math.max(0, Math.round(row.last_test_latency_ms))
        : null,
      last_test_at: typeof row.last_test_at === 'string' ? row.last_test_at : null,
      last_success_at: typeof row.last_success_at === 'string' ? row.last_success_at : null,
      last_query_status: typeof row.last_query_status === 'string' ? row.last_query_status : null,
      last_query_message: typeof row.last_query_message === 'string' ? row.last_query_message.slice(0, 600) : null,
      last_query_latency_ms: typeof row.last_query_latency_ms === 'number' && Number.isFinite(row.last_query_latency_ms)
        ? Math.max(0, Math.round(row.last_query_latency_ms))
        : null,
      last_query_at: typeof row.last_query_at === 'string' ? row.last_query_at : null,
      last_query_success_at: typeof row.last_query_success_at === 'string' ? row.last_query_success_at : null,
      quota_remaining: typeof row.quota_remaining === 'number' && Number.isFinite(row.quota_remaining) ? row.quota_remaining : null,
      quota_total: typeof row.quota_total === 'number' && Number.isFinite(row.quota_total) ? row.quota_total : null,
      quota_unit: typeof row.quota_unit === 'string' ? row.quota_unit : null,
      quota_note: typeof row.quota_note === 'string' ? row.quota_note.slice(0, 500) : null,
      auth_expires_at: typeof row.auth_expires_at === 'string' ? row.auth_expires_at : null,
      updated_by: typeof row.updated_by === 'string' ? row.updated_by : null,
      created_at: typeof row.created_at === 'string' ? row.created_at : null,
      updated_at: typeof row.updated_at === 'string' ? row.updated_at : null,
    }))
    .filter(row => row.channel_id);
}

/** Best-effort read used by both the admin page and the runtime planner. */
export async function loadTravelChannelSettings(
  clientLike: any,
): Promise<{ rows: TravelChannelSettingRow[]; schemaReady: boolean; error?: string }> {
  if (!clientLike?.from) return { rows: [], schemaReady: false, error: '数据库客户端不可用' };
  try {
    const { data, error } = await clientLike
      .from(TRAVEL_CHANNEL_SETTINGS_TABLE)
      .select('channel_id,preference_configured,enabled,is_default,last_test_status,last_test_message,last_test_latency_ms,last_test_at,last_success_at,last_query_status,last_query_message,last_query_latency_ms,last_query_at,last_query_success_at,quota_remaining,quota_total,quota_unit,quota_note,auth_expires_at,updated_by,created_at,updated_at');
    if (error) {
      if (isMissingRelationError(error)) {
        return { rows: [], schemaReady: false, error: '尚未应用旅行渠道迁移，已暂停自动旅行查询。' };
      }
      return { rows: [], schemaReady: false, error: '渠道配置读取失败，已暂停自动旅行查询。' };
    }
    return { rows: normalizeTravelChannelRows(data), schemaReady: true };
  } catch {
    return { rows: [], schemaReady: false, error: '渠道配置读取失败，已暂停自动旅行查询。' };
  }
}

function expiryView(expiresAt: string | null, now = new Date()): TravelChannelAdminView['authExpiry'] {
  if (!expiresAt) return { status: 'unknown', daysRemaining: null, message: '供应商未提供可读取的有效期' };
  const timestamp = Date.parse(expiresAt);
  if (!Number.isFinite(timestamp)) return { status: 'unknown', daysRemaining: null, message: '有效期格式无效' };
  const diff = timestamp - now.getTime();
  const days = Math.ceil(diff / 86400000);
  if (diff <= 0) return { status: 'expired', daysRemaining: days, message: '授权已过期，请重新授权' };
  if (days <= 30) return { status: 'expiring_soon', daysRemaining: days, message: `授权将在 ${days} 天内到期` };
  return { status: 'valid', daysRemaining: days, message: `授权有效期剩余 ${days} 天` };
}

export function mergeTravelChannelSettings(
  statuses: TravelChannelStatus[],
  rows: TravelChannelSettingRow[],
  now = new Date(),
  authOverrides: Partial<Record<string, string | null>> = {},
): TravelChannelAdminView[] {
  const byId = new Map(rows.map(row => [row.channel_id, row]));
  return statuses.map((status) => {
    const row = byId.get(status.id);
    const baseAvailable = status.state === 'available' && status.enabled;
    const hasPreference = row?.preference_configured === true;
    // Absent preference is NOT consent for paid or billing-unclear channels.
    // Only channels explicitly marked free/default-on in the catalogue inherit
    // enabled=true when no admin row exists.
    const enabled = baseAvailable
      ? (hasPreference ? (row?.enabled ?? status.defaultEnabled) : status.defaultEnabled)
      : false;
    const disabledByAdmin = baseAvailable && hasPreference && row?.enabled === false;
    const state = baseAvailable
      ? (enabled ? 'available' : 'disabled')
      : status.state;
    const reason = !baseAvailable
      ? status.reason
      : disabledByAdmin
        ? `管理员已在渠道管理中停用。${status.reason}`
        : !enabled
          ? `尚未启用（需管理员打开“启用”和“默认参与比价”并保存）。${status.reason}`
          : status.reason;
    const isDefault = baseAvailable && enabled && !status.isHelper
      && (hasPreference ? (row?.is_default ?? status.isDefault) : status.isDefault);
    const testStatus: TravelChannelTestStatus = row?.last_test_status === 'success'
      ? 'success'
      : row?.last_test_status === 'failed'
        ? 'failed'
        : 'never';
    const lastTest = {
      status: testStatus,
      message: row?.last_test_message || '',
      latencyMs: row?.last_test_latency_ms ?? null,
      checkedAt: row?.last_test_at || null,
      successAt: row?.last_success_at || null,
    } as const;
    const queryStatus: TravelChannelTestStatus = row?.last_query_status === 'success'
      ? 'success'
      : row?.last_query_status === 'failed'
        ? 'failed'
        : 'never';
    const lastQuery = {
      status: queryStatus,
      message: row?.last_query_message || '',
      latencyMs: row?.last_query_latency_ms ?? null,
      checkedAt: row?.last_query_at || null,
      successAt: row?.last_query_success_at || null,
    } as const;
    const quota = row && (row.quota_remaining !== null && row.quota_remaining !== undefined
      || row.quota_total !== null && row.quota_total !== undefined
      || row.quota_note)
      ? {
          remaining: row.quota_remaining ?? null,
          total: row.quota_total ?? null,
          used: row.quota_remaining !== null && row.quota_remaining !== undefined && row.quota_total !== null && row.quota_total !== undefined
            ? Math.max(0, row.quota_total - row.quota_remaining)
            : null,
          unit: row.quota_unit || '',
          note: row.quota_note || '',
        }
      : null;
    const expiresAt = authOverrides[status.id] || row?.auth_expires_at || null;
    const authExpiry = expiryView(expiresAt, now);
    let connection: TravelChannelAdminView['connection'];
    if (!baseAvailable) {
      connection = status.state === 'disabled'
        ? 'disabled'
        : status.state === 'missing_authorization'
          ? 'missing_authorization'
          : status.state === 'missing_credentials'
            ? 'missing_credentials'
            : status.state === 'unavailable'
              ? 'paused'
              : 'not_implemented';
    } else if (!enabled) {
      connection = 'disabled';
    } else if (testStatus === 'failed') {
      connection = 'test_failed';
    } else if (testStatus === 'success') {
      connection = 'connected';
    } else {
      connection = 'configured_untested';
    }
    return {
      ...status,
      state,
      enabled,
      reason,
      isDefault,
      available: baseAvailable,
      connection,
      lastTest,
      lastQuery,
      quota,
      authExpiresAt: expiresAt,
      authExpiry,
      updatedAt: row?.updated_at || null,
      manageable: baseAvailable,
    } satisfies TravelChannelAdminView;
  });
}

/** A compact admin status label for the browser. */
export function travelChannelConnectionLabel(connection: TravelChannelAdminView['connection']): string {
  switch (connection) {
    case 'connected': return '已连接';
    case 'configured_untested': return '已配置 · 待测试';
    case 'missing_credentials': return '缺服务端密钥';
    case 'missing_authorization': return '未授权';
    case 'paused': return '服务暂停';
    case 'not_implemented': return '未实现';
    case 'disabled': return '未启用';
    case 'test_failed': return '连接测试失败';
    default: return '未知';
  }
}

export function upsertPreferenceRows(
  currentRows: TravelChannelSettingRow[],
  changes: Array<{ id: string; enabled: boolean; isDefault: boolean }>,
  actorUserId: string,
  now = nowIso(),
): Array<Record<string, unknown>> {
  const byId = new Map(currentRows.map(row => [row.channel_id, row]));
  return changes.map(change => ({
    channel_id: change.id,
    preference_configured: true,
    enabled: change.enabled,
    is_default: change.enabled && change.isDefault,
    updated_by: actorUserId,
    updated_at: now,
    ...(byId.has(change.id) ? {} : { created_at: now }),
  }));
}

export function testResultRow(result: {
  channelId: string;
  ok: boolean;
  message: string;
  latencyMs: number;
  checkedAt: string;
  quota?: { remaining?: number; total?: number; unit?: string; note?: string; resetAt?: string };
}): Record<string, unknown> {
  const quota = result.quota || {};
  return {
    channel_id: result.channelId,
    last_test_status: result.ok ? 'success' : 'failed',
    last_test_message: result.message.slice(0, 1000),
    last_test_latency_ms: Math.max(0, Math.round(result.latencyMs)),
    last_test_at: result.checkedAt,
    ...(result.ok ? { last_success_at: result.checkedAt } : {}),
    quota_remaining: quota.remaining ?? null,
    quota_total: quota.total ?? null,
    quota_unit: quota.unit ?? null,
    quota_note: quota.note ? String(quota.note).slice(0, 500) : null,
  };
}

export type TravelChannelObservation = {
  channelId: string;
  status: 'success' | 'failed';
  latencyMs: number;
  checkedAt: string;
  message?: string;
};

function safeObservationMessage(value: unknown): string {
  const text = String(value || '').trim();
  return /^[A-Z0-9_:-]{2,40}$/.test(text) ? text : '';
}

/**
 * Best-effort per-query telemetry for the admin diagnostics view. It only
 * updates query metadata columns; admin preferences and test metadata remain
 * untouched. Service-role only (the admin table is not readable by normal AI
 * users, and runtime callers pass a service-role client).
 */
export async function recordTravelChannelObservations(
  clientLike: any,
  observations: TravelChannelObservation[],
): Promise<boolean> {
  if (!clientLike?.from || !Array.isArray(observations) || !observations.length) return false;
  const rows = observations
    .filter(item => item && item.channelId && item.checkedAt)
    .map(item => ({
      channel_id: item.channelId,
      last_query_status: item.status,
      last_query_message: safeObservationMessage(item.message),
      last_query_latency_ms: Math.max(0, Math.round(Number(item.latencyMs) || 0)),
      last_query_at: item.checkedAt,
      ...(item.status === 'success' ? { last_query_success_at: item.checkedAt } : {}),
    }));
  if (!rows.length) return false;
  // One row per channel, keep the newest observation if a caller passed duplicates.
  const latest = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const key = String(row.channel_id);
    const previous = latest.get(key);
    if (!previous || String(row.last_query_at) >= String(previous.last_query_at)) latest.set(key, row);
  }
  try {
    const { error } = await clientLike
      .from(TRAVEL_CHANNEL_SETTINGS_TABLE)
      .upsert(Array.from(latest.values()), { onConflict: 'channel_id' });
    return !error;
  } catch {
    return false;
  }
}

export function validatePreferenceChanges(
  changesInput: unknown,
  views: TravelChannelAdminView[],
): { ok: true; changes: Array<{ id: string; enabled: boolean; isDefault: boolean }> } | { ok: false; error: string } {
  if (!Array.isArray(changesInput)) return { ok: false, error: '渠道配置格式无效' };
  const seen = new Set<string>();
  const viewsById = new Map(views.map(view => [view.id, view]));
  const changes: Array<{ id: string; enabled: boolean; isDefault: boolean }> = [];
  for (const item of changesInput) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, error: '渠道配置项格式无效' };
    const record = item as Record<string, unknown>;
    const id = String(record.id || record.channelId || '').trim();
    if (!id || seen.has(id)) return { ok: false, error: '渠道编号缺失或重复' };
    seen.add(id);
    const view = viewsById.get(id);
    if (!view) return { ok: false, error: `未知渠道：${id}` };
    const enabled = parseBool(record.enabled);
    const isDefaultInput = parseBool(record.isDefault ?? record.is_default);
    if (enabled === null || isDefaultInput === null) return { ok: false, error: '渠道开关格式无效' };
    if ((enabled || isDefaultInput) && !view.available) {
      return { ok: false, error: `渠道「${view.serviceName}」尚未满足启用条件：${view.reason}` };
    }
    if (isDefaultInput && !enabled) return { ok: false, error: `渠道「${view.serviceName}」未启用，不能设为默认参与比价` };
    if (isDefaultInput && view.isHelper) return { ok: false, error: `渠道「${view.serviceName}」只做身份解析，不参与价格比较，不能设为默认比价渠道` };
    changes.push({ id, enabled, isDefault: isDefaultInput });
  }
  if (!changes.length) return { ok: false, error: '没有需要保存的渠道配置' };
  return { ok: true, changes };
}

export function sanitizeAdminErrorMessage(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error ?? '未知错误');
  message = message
    .replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer [已隐藏]')
    .replace(/([?&](?:api[_-]?key|token|access[_-]?token|secret)=)[^&\s]+/gi, '$1[已隐藏]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[已隐藏]')
    .replace(/\s+/g, ' ')
    .trim();
  return message.slice(0, 280);
}
