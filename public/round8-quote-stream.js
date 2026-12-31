(function (global) {
  'use strict';

  const VALID_EVENT_TYPES = new Set([
    'query_started', 'channel_started', 'channel_result', 'query_completed', 'query_error',
  ]);

  function createSseParser(onEvent, onParseError) {
    let buffer = '';
    let dataLines = [];
    let eventCount = 0;
    const dispatch = () => {
      if (!dataLines.length) return;
      const raw = dataLines.join('\n');
      dataLines = [];
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        if (typeof onParseError === 'function') onParseError(error, raw);
        return;
      }
      eventCount += 1;
      onEvent(parsed, raw);
    };
    const processLine = line => {
      if (line === '') {
        dispatch();
        return;
      }
      if (line.startsWith(':')) return; // heartbeat / comment
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') dataLines.push(value);
    };
    const feed = chunk => {
      buffer += String(chunk ?? '');
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        processLine(line);
      }
    };
    const flush = () => {
      if (buffer) {
        let line = buffer;
        buffer = '';
        if (line.endsWith('\r')) line = line.slice(0, -1);
        processLine(line);
      }
      dispatch();
      return eventCount;
    };
    return { feed, flush, get eventCount() { return eventCount; } };
  }

  async function decodeSseResponse(response, onEvent, options = {}) {
    if (!response || !response.body || typeof response.body.getReader !== 'function') {
      throw new Error('响应不是可读取的事件流');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const parser = createSseParser(onEvent, options.onParseError);
    try {
      while (true) {
        if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const { value, done } = await reader.read();
        if (done) break;
        parser.feed(decoder.decode(value, { stream: true }));
        if (typeof options.onChunk === 'function') options.onChunk(value);
      }
      const tail = decoder.decode();
      if (tail) parser.feed(tail);
      parser.flush();
      return { events: parser.eventCount };
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }

  function createTravelQuoteRun(options = {}) {
    const requestId = String(options.requestId || '');
    const conversationId = String(options.conversationId || '');
    const expectedCustomer = options.customerPricing === true;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const canReadInternal = typeof options.canReadInternal === 'function' ? options.canReadInternal : () => true;
    const state = {
      requestId, conversationId, expectedCustomer,
      seq: 0, started: false, ended: false, phase: 'idle',
      query: null, plan: null, progress: [], rowOrder: [], rowsById: new Map(), finalRows: null,
      result: null, error: '', incomplete: false,
      startedAt: null, firstResultAt: null, completedAt: null, elapsedMs: null,
      receivedAt: null, audience: expectedCustomer, lastType: '',
    };

    function initProgress(plan) {
      const selected = Array.isArray(plan?.selected) ? plan.selected : [];
      state.progress = selected.map((item, index) => ({
        key: `selected:${index}`,
        channelId: expectedCustomer ? '' : String(item?.channel_id || ''),
        label: String(item?.channel_label || item?.channel_id || '渠道'),
        role: String(item?.role || 'cash'),
        selection: expectedCustomer ? '' : String(item?.selection || ''),
        rowId: '', state: 'pending', status: '', message: '', offers: 0,
        startedAt: null, resultAt: null,
      }));
    }
    function progressForStart(event) {
      const rowId = String(event.row_id || '');
      let entry = state.progress.find(item => item.rowId === rowId);
      if (!entry) {
        if (!expectedCustomer && event.channel_id) {
          entry = state.progress.find(item => !item.rowId && item.channelId === String(event.channel_id));
        }
        if (!entry) {
          entry = state.progress.find(item => !item.rowId
            && item.label === String(event.channel_label || '') && item.role === String(event.role || 'cash'));
        }
      }
      if (!entry) {
        entry = {
          key: `started:${rowId || state.progress.length}`,
          channelId: expectedCustomer ? '' : String(event.channel_id || ''),
          label: String(event.channel_label || '渠道'), role: String(event.role || 'cash'),
          selection: '', rowId, state: 'pending', status: '', message: '', offers: 0,
          startedAt: null, resultAt: null,
        };
        state.progress.push(entry);
      }
      entry.rowId = rowId;
      entry.label = String(event.channel_label || entry.label);
      if (!expectedCustomer && event.channel_id) entry.channelId = String(event.channel_id);
      entry.state = 'started';
      entry.startedAt = now();
      return entry;
    }
    function progressForResult(row) {
      const rowId = String(row?.row_id || '');
      let entry = state.progress.find(item => item.rowId === rowId);
      if (!entry) {
        entry = {
          key: `started:${rowId || state.progress.length}`,
          channelId: expectedCustomer ? '' : String(row?.channel_id || ''),
          label: String(row?.channel_label || '渠道'), role: '',
          selection: '', rowId, state: 'started', status: '', message: '', offers: 0,
          startedAt: null, resultAt: null,
        };
        state.progress.push(entry);
      }
      entry.state = 'returned';
      entry.status = String(row?.status || 'ok');
      entry.message = String(row?.message || '');
      entry.offers = Array.isArray(row?.offers) ? row.offers.length : 0;
      entry.resultAt = now();
      if (row?.status !== 'ok' || entry.offers === 0) entry.state = 'failed';
      return entry;
    }
    function upsertPartialRow(row) {
      const rowId = String(row?.row_id || '');
      if (!rowId) return;
      if (!state.rowsById.has(rowId)) state.rowOrder.push(rowId);
      state.rowsById.set(rowId, row);
    }
    function orderedFinalRows(result) {
      const finalRows = Array.isArray(result?.rows) ? result.rows : [];
      const byId = new Map(finalRows.map(row => [String(row?.row_id || ''), row]));
      const ordered = [];
      for (const rowId of state.rowOrder) {
        if (byId.has(rowId)) { ordered.push(byId.get(rowId)); byId.delete(rowId); }
      }
      for (const row of finalRows) {
        const rowId = String(row?.row_id || '');
        if (byId.has(rowId)) { ordered.push(byId.get(rowId)); byId.delete(rowId); }
      }
      return ordered;
    }
    function reject(reason) {
      return { accepted: false, reason };
    }
    function acceptEvent(event) {
      if (!event || typeof event !== 'object' || Array.isArray(event)) return reject('invalid_event');
      if (!VALID_EVENT_TYPES.has(event.type)) return reject('unknown_type');
      if (String(event.request_id || '') !== requestId) return reject('wrong_request');
      const eventConversation = event.conversation_id === null || event.conversation_id === undefined ? null : String(event.conversation_id);
      if (eventConversation !== null && eventConversation !== conversationId) return reject('wrong_conversation');
      if (!Number.isInteger(event.seq) || event.seq <= state.seq) return reject('duplicate_or_stale');
      if (state.ended) return reject('ended');
      if (event.type !== 'query_started' && event.type !== 'query_error' && !state.started) return reject('not_started');
      if (event.type === 'query_started' && state.started) return reject('duplicate_start');
      if (typeof event.customer_pricing !== 'boolean' || event.customer_pricing !== expectedCustomer) return reject('audience_mismatch');
      if (!expectedCustomer && !canReadInternal(event)) return reject('permission_changed');
      if (event.type === 'query_started') {
        state.started = true;
        state.phase = 'querying';
        state.startedAt = now();
        state.receivedAt = now();
        state.query = event.query && typeof event.query === 'object' ? event.query : {};
        state.plan = event.plan && typeof event.plan === 'object' ? event.plan : {};
        initProgress(state.plan);
      } else if (event.type === 'channel_started') {
        progressForStart(event);
      } else if (event.type === 'channel_result') {
        const row = event.row && typeof event.row === 'object' ? event.row : null;
        if (!row) return reject('invalid_row');
        upsertPartialRow(row);
        progressForResult(row);
        if (state.firstResultAt === null && Array.isArray(row.offers) && row.offers.length) state.firstResultAt = now();
      } else if (event.type === 'query_completed') {
        const result = event.result && typeof event.result === 'object' ? event.result : null;
        if (!result || result.kind !== 'hotel_channel_comparison') return reject('invalid_result');
        const resultCustomer = result.customer_pricing === true;
        if (resultCustomer !== expectedCustomer) return reject('audience_mismatch');
        state.result = result;
        state.finalRows = orderedFinalRows(result);
        state.phase = 'complete';
        state.ended = true;
        state.completedAt = now();
        state.elapsedMs = Number.isFinite(Number(event.elapsed_ms))
          ? Number(event.elapsed_ms)
          : Math.max(0, state.completedAt - (state.startedAt || state.completedAt));
        for (const row of state.finalRows) progressForResult(row);
        for (const entry of state.progress) {
          if (!entry.resultAt || entry.state === 'pending' || entry.state === 'started') {
            if (!entry.resultAt) entry.state = 'incomplete';
          }
        }
      } else if (event.type === 'query_error') {
        state.phase = 'error';
        state.ended = true;
        state.incomplete = true;
        state.error = String(event.error || '旅行查询暂时不可用，请稍后再试。');
        state.completedAt = now();
        state.elapsedMs = Math.max(0, state.completedAt - (state.startedAt || state.completedAt));
        for (const entry of state.progress) if (entry.state === 'pending' || entry.state === 'started') entry.state = 'incomplete';
      }
      state.seq = event.seq;
      state.lastType = event.type;
      state.receivedAt = now();
      return { accepted: true, type: event.type, event };
    }
    function markIncomplete(message = '连接已中断，结果不完整。') {
      if (state.ended) return;
      state.ended = true;
      state.incomplete = true;
      state.phase = 'incomplete';
      state.error = String(message || '连接已中断，结果不完整。');
      state.completedAt = now();
      state.elapsedMs = Math.max(0, state.completedAt - (state.startedAt || state.completedAt));
      for (const entry of state.progress) if (entry.state === 'pending' || entry.state === 'started') entry.state = 'incomplete';
    }
    function getRows() {
      if (state.result) return state.finalRows || [];
      return state.rowOrder.map(rowId => state.rowsById.get(rowId)).filter(Boolean);
    }
    function getView() {
      return {
        requestId: state.requestId, conversationId: state.conversationId,
        customerPricing: expectedCustomer, phase: state.phase,
        started: state.started, ended: state.ended, query: state.query, plan: state.plan,
        progress: state.progress.map(entry => ({ ...entry })),
        rows: getRows(), rowOrder: state.rowOrder.slice(),
        result: state.result, error: state.error, incomplete: state.incomplete,
        startedAt: state.startedAt, firstResultAt: state.firstResultAt,
        completedAt: state.completedAt, elapsedMs: state.elapsedMs,
        receivedAt: state.receivedAt, lastType: state.lastType, seq: state.seq,
      };
    }
    return {
      acceptEvent, getView, markIncomplete,
      getState: () => state,
      hasFinal: () => Boolean(state.result),
      isEnded: () => state.ended,
    };
  }

  global.Round8QuoteStream = {
    createSseParser, decodeSseResponse, createTravelQuoteRun,
  };
})(typeof window !== 'undefined' ? window : globalThis);
