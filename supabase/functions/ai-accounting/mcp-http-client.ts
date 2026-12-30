/**
 * Minimal MCP Streamable HTTP client for Supabase Edge Functions.
 *
 * It supports the JSON response and text/event-stream response forms of the
 * MCP "tools/call" request. The API key is supplied through the normal
 * Authorization header and is never logged or included in error messages.
 */

export type McpToolCallResult = {
  content?: Array<Record<string, unknown>>;
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
};

export type McpListedTool = {
  name?: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  [key: string]: unknown;
};

export type McpToolsListResult = {
  tools?: McpListedTool[];
  nextCursor?: string;
  [key: string]: unknown;
};

type JsonRpcError = {
  code?: number;
  message?: string;
  data?: unknown;
};

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
};

export type McpHttpClientOptions = {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  protocolVersion?: string;
  clientName?: string;
  clientVersion?: string;
  fetchImpl?: typeof fetch;
  /** Supplier endpoints must stay fixed; redirects are rejected unless explicitly allowed. */
  allowRedirects?: boolean;
};

export class McpHttpError extends Error {
  status: number;
  bodyPreview: string;

  constructor(message: string, status: number, bodyPreview = '') {
    super(message);
    this.name = 'McpHttpError';
    this.status = status;
    this.bodyPreview = bodyPreview;
  }
}

const safePreview = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 240);

/** Parse one or more JSON-RPC messages out of a text/event-stream body. */
export function parseSseMessages(text: string): unknown[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const chunks = normalized.split('\n\n');
  const messages: unknown[] = [];
  for (const chunk of chunks) {
    const dataLines: string[] = [];
    for (const line of chunk.split('\n')) {
      if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) continue;
    const payload = dataLines.join('\n').trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      messages.push(JSON.parse(payload));
    } catch {
      // Ignore non-JSON SSE events (comments, keepalives, etc.).
    }
  }
  return messages;
}

function pickRpcMessage(messages: unknown[], expectedId: number): JsonRpcMessage | null {
  const objects = messages.filter((message): message is JsonRpcMessage => Boolean(message) && typeof message === 'object');
  const withId = objects.find((message) => message.id === expectedId);
  if (withId) return withId;
  // Some services send an unnumbered single response. Be tolerant, but never
  // accept a batch of unrelated notifications as a tool result.
  const response = objects.find((message) => 'result' in message || 'error' in message);
  return response || null;
}

export class McpHttpClient {
  private readonly url: string;
  private readonly baseHeaders: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly defaultProtocolVersion: string;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly fetchImpl: typeof fetch;
  private readonly allowRedirects: boolean;

  private sessionId: string | null = null;
  private negotiatedProtocolVersion: string | null = null;
  private initialized = false;
  private nextId = 1;

  constructor(options: McpHttpClientOptions) {
    this.url = options.url;
    this.baseHeaders = { ...(options.headers || {}) };
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.defaultProtocolVersion = options.protocolVersion || '2025-06-18';
    this.clientName = options.clientName || 'shayin-travel';
    this.clientVersion = options.clientVersion || '0.1.0';
    this.fetchImpl = options.fetchImpl || fetch;
    this.allowRedirects = options.allowRedirects === true;
  }

  private headersFor(withSession: boolean, withProtocol: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.baseHeaders,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (withSession && this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (withProtocol && this.negotiatedProtocolVersion) {
      headers['MCP-Protocol-Version'] = this.negotiatedProtocolVersion;
    }
    return headers;
  }

  private async post(payload: unknown, withSession: boolean, withProtocol: boolean): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(this.url, {
        method: 'POST',
        headers: this.headersFor(withSession, withProtocol),
        body: JSON.stringify(payload),
        signal: controller.signal,
        redirect: this.allowRedirects ? 'follow' : 'error',
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`奢隐酒店查询 请求超时（${this.timeoutMs}ms）`);
      }
      if (!this.allowRedirects && error instanceof TypeError) {
        throw new Error('奢隐查询服务返回了重定向，已阻止请求以防凭据被转发到其他地址');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async readRpcMessage(response: Response, expectedId: number): Promise<JsonRpcMessage> {
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      const text = await response.text();
      const messages = parseSseMessages(text);
      const message = pickRpcMessage(messages, expectedId);
      if (!message) throw new Error('奢隐酒店查询 没有返回可识别的响应');
      return message;
    }

    const raw = await response.text();
    if (!raw.trim()) throw new Error('奢隐酒店查询 返回空响应');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`奢隐酒店查询 返回了无法解析的内容：${safePreview(raw)}`);
    }
    if (Array.isArray(parsed)) {
      const message = pickRpcMessage(parsed, expectedId);
      if (!message) throw new Error('奢隐酒店查询 没有返回可识别的响应');
      return message;
    }
    if (!parsed || typeof parsed !== 'object') throw new Error('奢隐酒店查询 返回了无效的 JSON');
    return parsed as JsonRpcMessage;
  }

  private async rpc(
    method: string,
    params: unknown,
    options: { withSession: boolean; withProtocol: boolean; notification?: boolean },
  ): Promise<{ response: Response; message?: JsonRpcMessage }> {
    const isNotification = method.startsWith('notifications/');
    const requestId = this.nextId++;
    const payload: Record<string, unknown> = { jsonrpc: '2.0', method, params };
    if (!isNotification) payload.id = requestId;

    const response = await this.post(payload, options.withSession, options.withProtocol);
    if (!response.ok) {
      const raw = await response.text().catch(() => '');
      const preview = safePreview(raw);
      throw new McpHttpError(
        `奢隐酒店查询 ${method} 失败：HTTP ${response.status}${preview ? ` - ${preview}` : ''}`,
        response.status,
        preview,
      );
    }

    if (isNotification) {
      await response.text().catch(() => '');
      return { response };
    }

    const message = await this.readRpcMessage(response, requestId);
    if (message.error) {
      throw new Error(
        `奢隐酒店查询 ${method} 返回错误：${message.error.message || '未知错误'}${message.error.code !== undefined ? `（${message.error.code}）` : ''}`,
      );
    }
    return { response, message };
  }

  private resetSession(): void {
    this.sessionId = null;
    this.negotiatedProtocolVersion = null;
    this.initialized = false;
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;

    const { response, message } = await this.rpc('initialize', {
      protocolVersion: this.defaultProtocolVersion,
      capabilities: {},
      clientInfo: { name: this.clientName, version: this.clientVersion },
    }, { withSession: false, withProtocol: false });

    const result = message?.result;
    if (!result || typeof result !== 'object') {
      throw new Error('奢隐酒店查询 initialize 没有返回有效结果');
    }
    const protocolVersion = (result as { protocolVersion?: unknown }).protocolVersion;
    this.negotiatedProtocolVersion = typeof protocolVersion === 'string' ? protocolVersion : this.defaultProtocolVersion;
    this.sessionId = response.headers.get('mcp-session-id') || null;

    await this.rpc('notifications/initialized', undefined, { withSession: true, withProtocol: true, notification: true });
    this.initialized = true;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    const invoke = async (): Promise<McpToolCallResult> => {
      await this.ensureInitialized();
      const { message } = await this.rpc('tools/call', { name, arguments: args }, { withSession: true, withProtocol: true });
      if (!message?.result || typeof message.result !== 'object') {
        throw new Error(`奢隐酒店查询 工具 ${name} 没有返回有效结果`);
      }
      return message.result as McpToolCallResult;
    };

    try {
      return await invoke();
    } catch (error) {
      // Streamable HTTP sessions expire. Re-initialize once on a stale session.
      if (error instanceof McpHttpError && error.status === 404 && this.sessionId) {
        this.resetSession();
        return invoke();
      }
      throw error;
    }
  }

  /**
   * Read the tool catalogue. This performs a real MCP initialize handshake and
   * proves transport/credential reachability without calling a billable tool.
   */
  async listTools(cursor?: string): Promise<McpToolsListResult> {
    const invoke = async (): Promise<McpToolsListResult> => {
      await this.ensureInitialized();
      const params = cursor ? { cursor } : {};
      const { message } = await this.rpc('tools/list', params, { withSession: true, withProtocol: true });
      if (!message?.result || typeof message.result !== 'object') {
        throw new Error('奢隐查询服务 tools/list 没有返回有效结果');
      }
      return message.result as McpToolsListResult;
    };

    try {
      return await invoke();
    } catch (error) {
      if (error instanceof McpHttpError && error.status === 404 && this.sessionId) {
        this.resetSession();
        return invoke();
      }
      throw error;
    }
  }

  /** Read every tool page with a hard page bound so a broken cursor cannot loop forever. */
  async listAllTools(maxPages = 5): Promise<McpListedTool[]> {
    const safeMax = Math.min(10, Math.max(1, Math.trunc(maxPages)));
    const tools: McpListedTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < safeMax; page += 1) {
      const result = await this.listTools(cursor);
      if (Array.isArray(result.tools)) tools.push(...result.tools);
      cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) return tools;
    }
    return tools;
  }
}
