/**
 * Safe, credential-free error boundary for travel suppliers.
 *
 * Supplier error bodies, nested error fields and OAuth error descriptions are
 * untrusted input. They may echo API keys, bearer tokens, refresh tokens,
 * verification codes or PKCE verifiers, so no adapter or admin response ever
 * forwards that text. Only a stable internal error code and a short generic
 * hint leave this module.
 */

export type TravelErrorCode =
  | 'TIMEOUT'
  | 'REDIRECT_BLOCKED'
  | 'NETWORK'
  | 'INVALID_RESPONSE'
  | 'TOOL_ERROR'
  | 'BUSINESS_ERROR'
  | 'RPC_ERROR'
  | 'OAUTH_ERROR'
  | 'RATE_LIMITED'
  | 'AUTH_UNAVAILABLE'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UNKNOWN';

export class TravelProviderError extends Error {
  code: TravelErrorCode | string;
  status?: number;

  constructor(code: TravelErrorCode | string, message = '旅行服务查询未完成', status?: number) {
    super(message);
    this.name = 'TravelProviderError';
    this.code = String(code || 'UNKNOWN');
    this.status = status;
  }
}

export function travelErrorCode(error: unknown): string {
  if (error instanceof TravelProviderError) return String(error.code || 'UNKNOWN');
  const status = Number((error as { status?: unknown } | null)?.status);
  if (Number.isFinite(status)) {
    if (status === 401 || status === 403) return 'AUTH_UNAVAILABLE';
    if (status === 429) return 'RATE_LIMITED';
    if (status >= 500) return 'UPSTREAM_UNAVAILABLE';
  }
  if (error instanceof Error && error.name === 'AbortError') return 'TIMEOUT';
  return 'UNKNOWN';
}

/**
 * A generic user/diagnostic hint. Never includes supplier text, URLs or
 * credential-shaped fragments.
 */
export function safeTravelHint(label: string, error: unknown): string {
  const code = travelErrorCode(error);
  const subject = String(label || '旅行渠道').slice(0, 40);
  switch (code) {
    case 'TIMEOUT':
      return `${subject}查询超时，请稍后再试。`;
    case 'REDIRECT_BLOCKED':
      return `${subject}返回了不安全的跳转，已阻止请求。`;
    case 'RATE_LIMITED':
      return `${subject}当前请求较多，请稍后再试。`;
    case 'AUTH_UNAVAILABLE':
      return `${subject}授权暂不可用，请稍后再试或联系管理员。`;
    case 'UPSTREAM_UNAVAILABLE':
      return `${subject}服务暂时不可用，请稍后再试。`;
    case 'TOOL_ERROR':
    case 'BUSINESS_ERROR':
    case 'INVALID_RESPONSE':
      return `${subject}未返回可用的查询结果，请稍后再试。`;
    default:
      return `${subject}查询未能完成，请稍后再试。`;
  }
}

/** Diagnostic text for admin-only metadata; still just a safe code. */
export function safeTravelDiagnostic(error: unknown): string {
  const code = travelErrorCode(error);
  return /^[A-Z0-9_-]{3,40}$/.test(code) ? code : 'UNKNOWN';
}
