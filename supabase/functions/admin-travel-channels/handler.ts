/**
 * Request-level admin handler for travel channels. Kept free of Deno / remote
 * Supabase imports so the same handler can be exercised by Node request tests
 * with injected auth, fetch and database doubles.
 */
import { travelChannelStatuses } from '../ai-accounting/travel-channels.ts';
import { trialSample, runTrial } from './trial.ts';
import {
  loadTravelChannelSettings,
  mergeTravelChannelSettings,
  sanitizeAdminErrorMessage,
  testResultRow,
  upsertPreferenceRows,
  validatePreferenceChanges,
} from '../ai-accounting/travel-channel-settings.ts';
import type { TravelChannelAdminView } from '../ai-accounting/travel-channel-settings.ts';
import { probeTravelChannel } from '../ai-accounting/travel-channel-probe.ts';
import {
  buildFlyBestAuthorizationUrl,
  createOAuthState,
  createPkcePair,
  registerOAuthClient,
  resolveOAuthCallbackUrl,
} from '../ai-accounting/travel-channel-oauth.ts';
import {
  invalidateStoredOAuthToken,
  loadOAuthTokenVersion,
  loadStoredOAuthToken,
  resolveActiveOAuthToken,
} from '../ai-accounting/travel-channel-token-store.ts';

export type AdminTravelChannelsDeps = {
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

const MIGRATION_HINT = '请先执行 20261231100000_travel_channel_management.sql 迁移。';

function tokenExpiryFromEnvValue(raw: string | undefined): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  const parsedDate = Date.parse(value);
  if (Number.isFinite(parsedDate)) return new Date(parsedDate).toISOString();
  const token = value.replace(/^Bearer\s+/i, '');
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
    const payload = JSON.parse(atob(padded)) as Record<string, unknown>;
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) return new Date(payload.exp * 1000).toISOString();
  } catch {
    // Opaque token or non-JWT payload; expiry remains unknown.
  }
  return null;
}

async function loadAdminState(adminClient: any, env: (name: string) => string | undefined) {
  const settings = await loadTravelChannelSettings(adminClient);
  const flybestToken = await loadStoredOAuthToken(adminClient, 'flybest');
  const statuses = travelChannelStatuses(env, {
    authorized: flybestToken ? { flybest: true } : undefined,
  });
  const authOverrides: Partial<Record<string, string | null>> = {};
  if (flybestToken?.expiresAt) authOverrides.flybest = flybestToken.expiresAt;
  const ctripExpiry = tokenExpiryFromEnvValue(env('CTRIP_WENDAO_TOKEN_EXPIRES_AT') || env('CTRIP_WENDAO_TOKEN'));
  if (ctripExpiry) authOverrides.ctrip = ctripExpiry;
  const views = mergeTravelChannelSettings(
    statuses,
    settings.rows,
    new Date(),
    authOverrides,
  );
  return { settings, views, flybestToken };
}

function safeAuditDetails(value: Record<string, unknown>): Record<string, unknown> {
  const details: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (/token|secret|password|authorization|api[_-]?key|verifier|code/i.test(key)) continue;
    details[key] = item;
  }
  return details;
}

async function writeAudit(adminClient: any, actorUserId: string, action: string, details: Record<string, unknown>) {
  try {
    await adminClient.from('admin_audit_logs').insert({
      actor_user_id: actorUserId,
      target_user_id: null,
      action,
      details: safeAuditDetails(details),
    });
  } catch {
    // Auditing is best effort and never contains credentials.
  }
}

export async function handleAdminTravelChannels(request: Request, deps: AdminTravelChannelsDeps): Promise<Response> {
  const env = deps.env;
  const fetchImpl = deps.fetchImpl || fetch;
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: '只支持 POST' }, 405);

  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return json({ error: '请先登录' }, 401);
  const supabaseUrl = env('SUPABASE_URL') || '';
  const anonKey = env('SUPABASE_ANON_KEY') || '';
  const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: '渠道管理服务配置不完整' }, 503);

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
    return json({ error: '仅管理员可以查看和管理旅行渠道' }, 403);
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

  if (action === 'list') {
    const state = await loadAdminState(adminClient, env);
    return json({
      data: {
        channels: state.views,
        schemaReady: state.settings.schemaReady,
        schemaMessage: state.settings.schemaReady ? '' : `${state.settings.error || '渠道配置表不可用。'} ${MIGRATION_HINT}`,
        generatedAt: new Date().toISOString(),
      },
    });
  }

  if (action === 'save') {
    const state = await loadAdminState(adminClient, env);
    const validated = validatePreferenceChanges(body.changes, state.views);
    if (!validated.ok) return json({ error: validated.error }, 400);
    if (!state.settings.schemaReady) return json({ error: `${state.settings.error || '渠道配置表不可用。'} ${MIGRATION_HINT}` }, 503);
    const rows = upsertPreferenceRows(state.settings.rows, validated.changes, user.id);
    const { error: saveError } = await adminClient
      .from('travel_channel_settings')
      .upsert(rows, { onConflict: 'channel_id' });
    if (saveError) return json({ error: `渠道配置保存失败：${sanitizeAdminErrorMessage(saveError)}` }, 503);
    await writeAudit(adminClient, user.id, 'travel_channels_updated', { changes: validated.changes });
    const refreshed = await loadAdminState(adminClient, env);
    return json({
      data: {
        channels: refreshed.views,
        schemaReady: refreshed.settings.schemaReady,
        schemaMessage: '',
        generatedAt: new Date().toISOString(),
      },
    });
  }

  if (action === 'trial_preview' || action === 'trial') {
    const id = String(body.channelId || '');
    const sample = trialSample(id, deps.now?.() || new Date());
    if (!sample) return json({ error: '该渠道不支持试查' }, 400);
    const state = await loadAdminState(adminClient, env);
    if (!state.settings.schemaReady || !state.views.find(v => v.id === id)?.manageable) {
      return json({ error: '请先检查渠道配置和授权状态' }, 409);
    }
    if (action === 'trial_preview') return json({ data: { label: sample.label } });
    if (body.confirmed !== true || body.label !== sample.label) {
      return json({ error: '请重新核对试查样例并确认' }, 400);
    }
    try {
      const result = await runTrial(id, sample, {
        env, rows: state.settings.rows, fetchImpl, now: deps.now,
        flybestToken: state.flybestToken, oauthClient: adminClient,
      });
      await writeAudit(adminClient, user.id, 'travel_channel_trial', { channelId: id, status: result.status });
      return json({ data: result });
    } catch {
      return json({ error: '试查未完成，未自动重试。请核对渠道额度。' }, 502);
    }
  }

  if (action === 'test') {
    const channelId = String(body.channelId || '').trim();
    const state = await loadAdminState(adminClient, env);
    const channel = state.views.find((item: TravelChannelAdminView) => item.id === channelId);
    if (!channel) return json({ error: '未知渠道' }, 400);

    let probeResult;
    if (channelId === 'flybest') {
      const resolved = await resolveActiveOAuthToken(adminClient, channelId, {
        fetchImpl,
        now: deps.now,
      });
      if (resolved.error && !resolved.token) {
        probeResult = {
          channelId,
          ok: false,
          latencyMs: 0,
          checkedAt: (deps.now?.() || new Date()).toISOString(),
          message: resolved.error,
          serviceLabel: channel.serviceName,
        };
      } else {
        probeResult = await probeTravelChannel({
          channelId,
          env,
          fetchImpl,
          now: deps.now,
          accessToken: resolved.token?.accessToken,
          authorized: Boolean(resolved.token),
        });
      }
    } else {
      probeResult = await probeTravelChannel({ channelId, env, fetchImpl, now: deps.now });
    }

    let persistenceWarning = '';
    if (state.settings.schemaReady) {
      const row = testResultRow(probeResult) as Record<string, unknown>;
      row.updated_by = user.id;
      if (channelId === 'flybest') {
        const latestToken = await loadStoredOAuthToken(adminClient, 'flybest');
        if (latestToken?.expiresAt) row.auth_expires_at = latestToken.expiresAt;
      }
      // Only test metadata columns are written. The SQL defaults and existing
      // preference values keep enabled/is_default untouched.
      const { error: persistError } = await adminClient
        .from('travel_channel_settings')
        .upsert(row, { onConflict: 'channel_id' });
      if (persistError) persistenceWarning = `连接结果未能保存：${sanitizeAdminErrorMessage(persistError)}`;
    } else {
      persistenceWarning = `${state.settings.error || '渠道配置表不可用。'} ${MIGRATION_HINT}`;
    }
    await writeAudit(adminClient, user.id, 'travel_channel_tested', {
      channel_id: channelId,
      ok: probeResult.ok,
      latency_ms: probeResult.latencyMs,
    });
    const refreshed = await loadAdminState(adminClient, env);
    return json({
      data: {
        result: {
          channelId: probeResult.channelId,
          ok: probeResult.ok,
          latencyMs: probeResult.latencyMs,
          message: probeResult.message,
          checkedAt: probeResult.checkedAt,
          toolsCount: probeResult.toolsCount,
          requiredTools: probeResult.requiredTools,
          missingTools: probeResult.missingTools,
          quota: probeResult.quota,
          ...(probeResult.errorCode ? { errorCode: probeResult.errorCode } : {}),
          testMayCharge: channel.testMayCharge,
        },
        channel: refreshed.views.find((item: TravelChannelAdminView) => item.id === channelId),
        channels: refreshed.views,
        schemaReady: refreshed.settings.schemaReady,
        schemaMessage: refreshed.settings.schemaReady ? '' : `${refreshed.settings.error || ''} ${MIGRATION_HINT}`.trim(),
        persistenceWarning,
        generatedAt: new Date().toISOString(),
      },
    });
  }

  if (action === 'auth_start') {
    const channelId = String(body.channelId || 'flybest').trim();
    if (channelId !== 'flybest') return json({ error: '当前仅 FlyBest 使用 OAuth 授权' }, 400);
    try {
      const callbackUrl = resolveOAuthCallbackUrl(env);
      const { clientId } = await registerOAuthClient(callbackUrl, { fetchImpl });
      const pkce = await createPkcePair();
      const state = createOAuthState();
      const expiresAt = new Date((deps.now?.() || new Date()).getTime() + 15 * 60 * 1000).toISOString();
      const currentVersion = await loadOAuthTokenVersion(adminClient, channelId);
      const expectedAuthVersion = currentVersion + 1;
      const { error: insertError } = await adminClient.from('travel_channel_oauth_states').insert({
        state,
        channel_id: channelId,
        actor_user_id: user.id,
        code_verifier: pkce.verifier,
        client_id: clientId,
        redirect_uri: callbackUrl,
        auth_version: expectedAuthVersion,
        expires_at: expiresAt,
      });
      if (insertError) {
        const code = String((insertError as { code?: string }).code || '');
        if (['42P01', 'PGRST205'].includes(code)) return json({ error: `OAuth 授权表尚未创建。${MIGRATION_HINT}` }, 503);
        return json({ error: 'OAuth 授权启动失败，请稍后重试。' }, 503);
      }
      // Best-effort cleanup of expired attempts only; pending callbacks from
      // other admins are invalidated by the authorization epoch, not silently
      // rewritten.
      try { await adminClient.from('travel_channel_oauth_states').delete().lt('expires_at', (deps.now?.() || new Date()).toISOString()); } catch { /* ignore */ }
      const authorizationUrl = buildFlyBestAuthorizationUrl({
        clientId,
        redirectUri: callbackUrl,
        codeChallenge: pkce.challenge,
        state,
      });
      await writeAudit(adminClient, user.id, 'travel_channel_oauth_started', { channel_id: channelId });
      return json({
        data: {
          channelId,
          authorizationUrl,
          expiresAt,
          instructions: '请在新窗口完成 FlyBest 的邮箱验证授权；完成后回到本页面点击刷新状态。授权码不会返回浏览器。',
        },
      });
    } catch {
      return json({ error: '无法启动 FlyBest 授权，请稍后重试或联系管理员。' }, 502);
    }
  }

  if (action === 'auth_disconnect') {
    const channelId = String(body.channelId || 'flybest').trim();
    if (channelId !== 'flybest') return json({ error: '当前仅 FlyBest 使用 OAuth 授权' }, 400);
    // Bump the authorization epoch and clear token material first. Pending
    // callback states are deleted in the same operation; even a surviving
    // callback cannot pass the version compare-and-set.
    const invalidated = await invalidateStoredOAuthToken(adminClient, channelId);
    if (!invalidated.ok) return json({ error: invalidated.error || '解除授权失败，请重试。' }, 503);
    try {
      await adminClient.from('travel_channel_settings').upsert({
        channel_id: channelId,
        auth_expires_at: null,
        updated_by: user.id,
      }, { onConflict: 'channel_id' });
    } catch {
      // Token invalidation is authoritative.
    }
    await writeAudit(adminClient, user.id, 'travel_channel_oauth_disconnected', { channel_id: channelId });
    const refreshed = await loadAdminState(adminClient, env);
    return json({
      data: {
        channels: refreshed.views,
        schemaReady: refreshed.settings.schemaReady,
        schemaMessage: refreshed.settings.schemaReady ? '' : `${refreshed.settings.error || ''} ${MIGRATION_HINT}`.trim(),
        pendingStatesCleared: invalidated.pendingStatesCleared !== false,
        generatedAt: new Date().toISOString(),
      },
    });
  }

  return json({ error: '不支持的操作' }, 400);
}
