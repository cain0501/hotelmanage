/**
 * Service-role-only persistence for OAuth grants. API keys stay in Supabase
 * Secrets; only OAuth access/refresh tokens are stored here because Supabase
 * Secrets cannot be updated at runtime by an Edge Function.
 */
import { isOAuthTokenExpired, refreshOAuthToken } from './travel-channel-oauth.ts';

export const TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE = 'travel_channel_oauth_tokens';
export const TRAVEL_CHANNEL_OAUTH_STATES_TABLE = 'travel_channel_oauth_states';

export type StoredOAuthToken = {
  channelId: string;
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  scope?: string;
  expiresAt: string | null;
  clientId?: string;
  redirectUri?: string;
  /** Authorization epoch used for atomic compare-and-set writes. */
  authVersion: number;
};

const str = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

export async function loadStoredOAuthToken(clientLike: any, channelId: string): Promise<StoredOAuthToken | null> {
  if (!clientLike?.from) return null;
  try {
    const { data, error } = await clientLike
      .from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE)
      .select('channel_id,access_token,refresh_token,token_type,scope,expires_at,client_id,redirect_uri,auth_version')
      .eq('channel_id', channelId)
      .maybeSingle();
    if (error || !data) return null;
    const accessToken = str(data.access_token);
    if (!accessToken) return null;
    return {
      channelId: str(data.channel_id) || channelId,
      accessToken,
      refreshToken: str(data.refresh_token),
      tokenType: str(data.token_type),
      scope: str(data.scope),
      expiresAt: str(data.expires_at) || null,
      clientId: str(data.client_id),
      redirectUri: str(data.redirect_uri),
      authVersion: Math.max(0, Math.trunc(Number(data.auth_version) || 0)),
    };
  } catch {
    return null;
  }
}

/**
 * Current authorization epoch, even after disconnect (the row is retained with
 * an empty access token and a bumped version). Missing row means epoch 0.
 */
export async function loadOAuthTokenVersion(clientLike: any, channelId: string): Promise<number> {
  if (!clientLike?.from) return 0;
  try {
    const { data, error } = await clientLike
      .from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE)
      .select('auth_version')
      .eq('channel_id', channelId)
      .maybeSingle();
    if (error || !data) return 0;
    return Math.max(0, Math.trunc(Number(data.auth_version) || 0));
  } catch {
    return 0;
  }
}

/**
 * Callback persistence is an atomic compare-and-set on the authorization
 * epoch. A callback started before a disconnect or a re-authorization can
 * never restore or overwrite the newer grant.
 */
export async function saveAuthorizedOAuthToken(
  clientLike: any,
  token: StoredOAuthToken,
  expectedAuthVersion: number,
): Promise<{ ok: boolean; stale?: boolean; error?: string }> {
  if (!clientLike?.from) return { ok: false, error: '数据库客户端不可用' };
  const expected = Math.trunc(Number(expectedAuthVersion));
  if (!Number.isFinite(expected) || expected < 1) return { ok: false, error: '授权版本无效' };
  const payload = {
    channel_id: token.channelId,
    access_token: token.accessToken,
    refresh_token: token.refreshToken || null,
    token_type: token.tokenType || 'Bearer',
    scope: token.scope || null,
    expires_at: token.expiresAt,
    client_id: token.clientId || null,
    redirect_uri: token.redirectUri || null,
    auth_version: expected,
    obtained_at: new Date().toISOString(),
  };
  try {
    const { data, error } = await clientLike
      .from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE)
      .update(payload)
      .eq('channel_id', token.channelId)
      .eq('auth_version', expected - 1)
      .select('channel_id');
    if (error) return { ok: false, error: '授权令牌保存失败，请重新授权。' };
    if (Array.isArray(data) && data.length > 0) return { ok: true };
    // First-ever grant: insert only when no row exists. A concurrent callback
    // that inserted first causes a unique conflict and is treated as stale.
    if (expected === 1) {
      const { error: insertError } = await clientLike
        .from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE)
        .insert(payload);
      if (!insertError) return { ok: true };
    }
    return { ok: false, stale: true, error: '授权版本已变化，旧授权回调已作废，请重新授权。' };
  } catch {
    return { ok: false, error: '授权令牌保存失败，请重新授权。' };
  }
}

/**
 * Disconnect: atomically bump the authorization epoch, clear token material,
 * and delete pending callbacks. Even if state deletion races, the bumped
 * version makes every old callback fail its compare-and-set.
 */
export async function invalidateStoredOAuthToken(
  clientLike: any,
  channelId: string,
): Promise<{ ok: boolean; pendingStatesCleared?: boolean; error?: string }> {
  if (!clientLike?.from) return { ok: false, error: '数据库客户端不可用' };
  try {
    let invalidated = false;
    for (let attempt = 0; attempt < 4 && !invalidated; attempt += 1) {
      const { data: current, error: readError } = await clientLike
        .from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE)
        .select('channel_id,access_token,auth_version')
        .eq('channel_id', channelId)
        .maybeSingle();
      if (readError) return { ok: false, error: '解除授权失败，请重试。' };
      const currentVersion = current ? Math.max(0, Math.trunc(Number(current.auth_version) || 0)) : 0;
      if (current) {
        const { data, error } = await clientLike
          .from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE)
          .update({
            access_token: '',
            refresh_token: null,
            token_type: null,
            scope: null,
            expires_at: null,
            client_id: null,
            redirect_uri: null,
            auth_version: currentVersion + 1,
            obtained_at: new Date().toISOString(),
          })
          .eq('channel_id', channelId)
          .eq('auth_version', currentVersion)
          .eq('access_token', current.access_token || '')
          .select('channel_id');
        if (error) return { ok: false, error: '解除授权失败，请重试。' };
        invalidated = Array.isArray(data) && data.length > 0;
      } else {
        const { error } = await clientLike
          .from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE)
          .insert({
            channel_id: channelId,
            access_token: '',
            refresh_token: null,
            token_type: null,
            scope: null,
            expires_at: null,
            client_id: null,
            redirect_uri: null,
            auth_version: 1,
            obtained_at: new Date().toISOString(),
          });
        invalidated = !error;
      }
    }
    if (!invalidated) return { ok: false, error: '解除授权时授权状态发生变化，请重试。' };
    let pendingStatesCleared = true;
    try {
      const { error } = await clientLike
        .from(TRAVEL_CHANNEL_OAUTH_STATES_TABLE)
        .delete()
        .eq('channel_id', channelId);
      if (error) pendingStatesCleared = false;
    } catch {
      pendingStatesCleared = false;
    }
    return { ok: true, pendingStatesCleared };
  } catch {
    return { ok: false, error: '解除授权失败，请重试。' };
  }
}

export async function saveStoredOAuthToken(clientLike: any, token: StoredOAuthToken): Promise<{ ok: boolean; error?: string }> {
  // Compatibility helper for trusted callers; prefer saveAuthorizedOAuthToken
  // for OAuth callbacks and compare-and-set refreshes.
  if (!clientLike?.from) return { ok: false, error: '数据库客户端不可用' };
  try {
    const { error } = await clientLike.from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE).upsert({
      channel_id: token.channelId,
      access_token: token.accessToken,
      refresh_token: token.refreshToken || null,
      token_type: token.tokenType || 'Bearer',
      scope: token.scope || null,
      expires_at: token.expiresAt,
      client_id: token.clientId || null,
      redirect_uri: token.redirectUri || null,
      auth_version: token.authVersion,
      obtained_at: new Date().toISOString(),
    }, { onConflict: 'channel_id' });
    if (error) return { ok: false, error: '令牌保存失败' };
    return { ok: true };
  } catch {
    return { ok: false, error: '令牌保存失败' };
  }
}

export async function deleteStoredOAuthToken(clientLike: any, channelId: string): Promise<{ ok: boolean; error?: string }> {
  if (!clientLike?.from) return { ok: false, error: '数据库客户端不可用' };
  try {
    const { error } = await clientLike.from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE).delete().eq('channel_id', channelId);
    if (error) return { ok: false, error: '令牌移除失败' };
    return { ok: true };
  } catch {
    return { ok: false, error: '令牌移除失败' };
  }
}

/**
 * Return a usable access token, refreshing an expired OAuth grant when a
 * refresh token is available. A rotated refresh token is persisted immediately.
 * Never returns token material to callers outside trusted server code.
 */
export async function resolveActiveOAuthToken(
  clientLike: any,
  channelId: string,
  options: { fetchImpl?: typeof fetch; now?: () => Date; forceRefresh?: boolean } = {},
): Promise<{ token: StoredOAuthToken | null; refreshed: boolean; error?: string }> {
  const stored = await loadStoredOAuthToken(clientLike, channelId);
  if (!stored) return { token: null, refreshed: false };
  if (!options.forceRefresh && !isOAuthTokenExpired(stored.expiresAt, options.now?.() || new Date())) {
    return { token: stored, refreshed: false };
  }
  if (!stored.refreshToken || !stored.clientId) {
    return { token: null, refreshed: false, error: '授权已过期且没有可用的刷新令牌，请重新授权。' };
  }
  try {
    const refreshed = await refreshOAuthToken({
      refreshToken: stored.refreshToken,
      clientId: stored.clientId,
      fetchImpl: options.fetchImpl,
    });
    const next: StoredOAuthToken = {
      channelId,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken || stored.refreshToken,
      tokenType: refreshed.tokenType || stored.tokenType,
      scope: refreshed.scope || stored.scope,
      expiresAt: refreshed.expiresAt,
      clientId: stored.clientId,
      redirectUri: stored.redirectUri,
      authVersion: stored.authVersion,
    };
    // Atomic compare-and-set: both the auth epoch and the old access token must
    // still be current. A disconnect or re-authorization during the refresh
    // makes this update touch zero rows, so the old refresh cannot resurrect
    // or overwrite the new grant.
    const { data, error } = await clientLike
      .from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE)
      .update({
        access_token: next.accessToken,
        refresh_token: next.refreshToken || null,
        token_type: next.tokenType || 'Bearer',
        scope: next.scope || null,
        expires_at: next.expiresAt,
        client_id: next.clientId || null,
        redirect_uri: next.redirectUri || null,
        auth_version: stored.authVersion,
        obtained_at: new Date().toISOString(),
      })
      .eq('channel_id', channelId)
      .eq('auth_version', stored.authVersion)
      .eq('access_token', stored.accessToken)
      .select('channel_id');
    if (error) return { token: null, refreshed: true, error: 'OAuth 刷新结果未能保存，请重新授权。' };
    if (!Array.isArray(data) || !data.length) {
      return { token: null, refreshed: true, error: '授权已解除或重新授权，旧刷新结果已丢弃，请按当前授权状态重试。' };
    }
    return { token: next, refreshed: true };
  } catch (error) {
    return { token: null, refreshed: false, error: 'OAuth 刷新失败，请重新授权。' };
  }
}
