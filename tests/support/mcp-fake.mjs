/** Small deterministic Streamable HTTP MCP test server. */

function rpcBody(id, result, error) {
  const body = { jsonrpc: '2.0', id };
  if (error) body.error = error;
  else body.result = result;
  return JSON.stringify(body);
}

/**
 * @param {{
 *   url?: string,
 *   tools?: Array<{name: string, inputSchema?: object}>,
 *   handlers?: Record<string, Function>,
 *   sessionId?: string|null,
 *   sse?: boolean,
 *   requiredHeaders?: Record<string,string>,
 *   delayMs?: number,
 * }} options
 */
export function makeMcpServer(options = {}) {
  const url = options.url || 'https://mcp.example.test/mcp';
  const tools = options.tools || [];
  const handlers = options.handlers || {};
  const sse = options.sse === true;
  const sessionId = options.sessionId ?? null;
  const requiredHeaders = options.requiredHeaders || {};
  const delayMs = Number(options.delayMs || 0);
  const calls = [];

  const respond = (id, result, error, extraHeaders = {}) => {
    const headers = { 'content-type': 'application/json', ...extraHeaders };
    if (sse) {
      const payload = rpcBody(id, result, error);
      return new Response(`event: message\ndata: ${payload}\n\n`, {
        status: 200,
        headers: { 'content-type': 'text/event-stream', ...extraHeaders },
      });
    }
    return new Response(rpcBody(id, result, error), { status: 200, headers });
  };

  const fetchImpl = async (input, init = {}) => {
    const target = String(typeof input === 'string' ? input : input.url || input);
    if (target !== url) return new Response(`unexpected MCP URL ${target}`, { status: 500 });
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    const headers = new Headers(init.headers);
    for (const [name, expected] of Object.entries(requiredHeaders)) {
      if (headers.get(name) !== expected) {
        return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } });
      }
    }
    const body = JSON.parse(String(init.body || '{}'));
    calls.push({
      method: body.method,
      name: body.params?.name,
      args: body.params?.arguments,
      params: body.params,
      headers,
      body,
    });
    if (body.method === 'initialize') {
      return respond(body.id, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mcp', version: '1.0.0' },
      }, null, sessionId ? { 'mcp-session-id': sessionId } : {});
    }
    if (body.method === 'notifications/initialized') {
      return new Response(null, { status: 202, headers: sessionId ? { 'mcp-session-id': sessionId } : {} });
    }
    if (body.method === 'tools/list') {
      return respond(body.id, { tools }, null, sessionId ? { 'mcp-session-id': sessionId } : {});
    }
    if (body.method === 'tools/call') {
      const name = body.params?.name;
      const handler = handlers[name];
      if (typeof handler !== 'function') {
        return respond(body.id, null, { code: -32601, message: `unknown tool ${name}` });
      }
      try {
        const value = await handler(body.params?.arguments || {}, calls);
        const result = value && typeof value === 'object' && value.__mcpResult
          ? value.__mcpResult
          : { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
        return respond(body.id, result, null, sessionId ? { 'mcp-session-id': sessionId } : {});
      } catch (error) {
        return respond(body.id, null, { code: -32000, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return respond(body.id, null, { code: -32601, message: `unknown method ${body.method}` });
  };

  return { url, fetchImpl, calls, tools };
}

export function routerFetch(servers) {
  const map = new Map(servers.map(server => [server.url, server]));
  return async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url || input);
    const server = map.get(url);
    if (!server) return new Response(`unexpected fetch URL ${url}`, { status: 500 });
    return server.fetchImpl(input, init);
  };
}

export function textPayload(value) {
  return { __mcpResult: { content: [{ type: 'text', text: String(value) }] } };
}
