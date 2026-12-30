/**
 * Small OAuth 2.1 / PKCE helper for admin-owned MCP authorizations.
 *
 * The module is transport-pure: Edge Functions pass fetch and endpoint values,
 * and the browser never sees the verifier, authorisation code, access token or
 * refresh token. The only supported OAuth channel today is FlyBest.
 */

export const FLYBEST_RESOURCE = 'https://ai.flybest.org/mcp';
export const FLYBEST_AUTHORIZATION_ENDPOINT = 'https://ai.flybest.org/authorize';
export const FLYBEST_TOKEN_ENDPOINT = 'https://ai.flybest.org/token';
export const FLYBEST_REGISTRATION_ENDPOINT = 'https://ai.flybest.org/register';
export const FLYBEST_SCOPE = 'mcp';

export type OAuthTokenSet = {
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  scope?: string;
  expiresAt: string | null;
};

export type OAuthTokenResponse = {
  access_token?: unknown;
  refresh_token?: unknown;
  token_type?: unknown;
  scope?: unknown;
  expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
  [key: string]: unknown;
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  if (typeof btoa !== 'function') throw new Error('当前运行环境不支持 Base64 编码');
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function base64Url(bytes: Uint8Array): string {
  return bytesToBase64Url(bytes);
}

/** OAuth PKCE S256 verifier/challenge pair. */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = bytesToBase64Url(randomBytes(64));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: bytesToBase64Url(new Uint8Array(digest)) };
}

export function createOAuthState(): string {
  return bytesToBase64Url(randomBytes(32));
}

export function oauthTokenFromResponse(payload: unknown, now = new Date()): OAuthTokenSet {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('授权服务返回了无效令牌响应');
  }
  const record = payload as OAuthTokenResponse;
  if (record.error) {
    const description = typeof record.error_description === 'string' && record.error_description.trim()
      ? `：${record.error_description.trim().slice(0, 180)}`
      : '';
    throw new Error(`授权服务返回错误 ${String(record.error).slice(0, 80)}${description}`);
  }
  if (typeof record.access_token !== 'string' || !record.access_token.trim()) {
    throw new Error('授权服务没有返回访问令牌');
  }
  const expiresIn = Number(record.expires_in);
  return {
    accessToken: record.access_token.trim(),
    refreshToken: typeof record.refresh_token === 'string' && record.refresh_token.trim() ? record.refresh_token.trim() : undefined,
    tokenType: typeof record.token_type === 'string' ? record.token_type : undefined,
    scope: typeof record.scope === 'string' ? record.scope : undefined,
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0
      ? new Date(now.getTime() + Math.trunc(expiresIn) * 1000).toISOString()
      : null,
  };
}

async function readOAuthResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    let message = `授权服务返回 HTTP ${response.status}`;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const detail = record.error_description || record.error || record.message;
      if (typeof detail === 'string' && detail.trim()) message += `：${detail.trim().slice(0, 180)}`;
    } else if (text.trim()) {
      message += '（响应不是有效 JSON）';
    }
    throw new Error(message);
  }
  if (parsed === null) throw new Error('授权服务返回了无法解析的内容');
  return parsed;
}

/**
 * Register a public OAuth client through RFC 7591 dynamic registration. No
 * client secret is requested or stored: token endpoint auth is `none` + PKCE.
 */
export async function registerOAuthClient(
  redirectUri: string,
  options: { registrationEndpoint?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ clientId: string }> {
  const endpoint = options.registrationEndpoint || FLYBEST_REGISTRATION_ENDPOINT;
  const response = await (options.fetchImpl || fetch)(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Shayin Travel Operations',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: FLYBEST_SCOPE,
    }),
    redirect: 'error',
  });
  const payload = await readOAuthResponse(response);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('授权服务没有返回客户端编号');
  const clientId = (payload as Record<string, unknown>).client_id;
  if (typeof clientId !== 'string' || !clientId.trim()) throw new Error('授权服务没有返回客户端编号');
  return { clientId: clientId.trim() };
}

export function buildFlyBestAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
}): string {
  const url = new URL(FLYBEST_AUTHORIZATION_ENDPOINT);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('scope', FLYBEST_SCOPE);
  url.searchParams.set('state', input.state);
  url.searchParams.set('resource', FLYBEST_RESOURCE);
  return url.toString();
}

async function tokenRequest(
  form: URLSearchParams,
  options: { tokenEndpoint?: string; fetchImpl?: typeof fetch } = {},
): Promise<OAuthTokenSet> {
  const endpoint = options.tokenEndpoint || FLYBEST_TOKEN_ENDPOINT;
  const response = await (options.fetchImpl || fetch)(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
    redirect: 'error',
  });
  return oauthTokenFromResponse(await readOAuthResponse(response));
}

export async function exchangeOAuthCode(input: {
  code: string;
  codeVerifier: string;
  clientId: string;
  redirectUri: string;
  tokenEndpoint?: string;
  fetchImpl?: typeof fetch;
}): Promise<OAuthTokenSet> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    code_verifier: input.codeVerifier,
    resource: FLYBEST_RESOURCE,
  });
  return tokenRequest(form, { tokenEndpoint: input.tokenEndpoint, fetchImpl: input.fetchImpl });
}

export async function refreshOAuthToken(input: {
  refreshToken: string;
  clientId: string;
  tokenEndpoint?: string;
  fetchImpl?: typeof fetch;
}): Promise<OAuthTokenSet> {
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: input.clientId,
    resource: FLYBEST_RESOURCE,
  });
  return tokenRequest(form, { tokenEndpoint: input.tokenEndpoint, fetchImpl: input.fetchImpl });
}

export function isOAuthTokenExpired(expiresAt: string | null | undefined, now = new Date(), skewSeconds = 90): boolean {
  if (!expiresAt) return false;
  const timestamp = Date.parse(expiresAt);
  if (!Number.isFinite(timestamp)) return true;
  return timestamp <= now.getTime() + Math.max(0, skewSeconds) * 1000;
}

export function resolveOAuthCallbackUrl(env: (name: string) => string | undefined): string {
  const explicit = String(env('TRAVEL_FLYBEST_CALLBACK_URL') || '').trim();
  if (explicit) {
    const parsed = new URL(explicit);
    if (parsed.protocol !== 'https:') throw new Error('FlyBest 回调地址必须为 HTTPS');
    return explicit;
  }
  const supabaseUrl = String(env('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  if (!supabaseUrl) throw new Error('未配置 SUPABASE_URL，无法生成 FlyBest 授权回调地址');
  return `${supabaseUrl}/functions/v1/travel-channel-oauth`;
}
