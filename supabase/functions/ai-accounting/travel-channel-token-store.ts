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
      .select('channel_id,access_token,refresh_token,token_type,scope,expires_at,client_id,redirect_uri')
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
    };
  } catch {
    return null;
  }
}

export async function saveStoredOAuthToken(clientLike: any, token: StoredOAuthToken): Promise<{ ok: boolean; error?: string }> {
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
      obtained_at: new Date().toISOString(),
    }, { onConflict: 'channel_id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '令牌保存失败' };
  }
}

export async function deleteStoredOAuthToken(clientLike: any, channelId: string): Promise<{ ok: boolean; error?: string }> {
  if (!clientLike?.from) return { ok: false, error: '数据库客户端不可用' };
  try {
    const { error } = await clientLike.from(TRAVEL_CHANNEL_OAUTH_TOKENS_TABLE).delete().eq('channel_id', channelId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '令牌移除失败' };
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
    };
    const saved = await saveStoredOAuthToken(clientLike, next);
    if (!saved.ok) return { token: null, refreshed: true, error: 'OAuth 刷新成功但保存失败，请重试授权。' };
    return { token: next, refreshed: true };
  } catch (error) {
    return { token: null, refreshed: false, error: error instanceof Error ? error.message : 'OAuth 刷新失败' };
  }
}
