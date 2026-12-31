/**
 * Small in-memory Supabase-compatible client for request-level Edge Function
 * tests. It implements only the query shapes used by the travel handlers and
 * the OAuth token store: select/insert/update/upsert/delete + eq/lt/neq/in,
 * order/limit/maybeSingle/single.
 */

const clone = (value) => value === undefined ? undefined : structuredClone(value);

function applyDefaults(row, defaults) {
  const out = { ...row };
  for (const [key, value] of Object.entries(defaults || {})) {
    if (out[key] === undefined) out[key] = typeof value === 'function' ? value() : value;
  }
  return out;
}

function compareValues(left, right) {
  if (left === right) return 0;
  if (left === null || left === undefined) return -1;
  if (right === null || right === undefined) return 1;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left).localeCompare(String(right));
}

export function createFakeSupabase(options = {}) {
  const serviceKey = options.serviceRoleKey || 'service-role-key';
  const anonKey = options.anonKey || 'anon-key';
  const usersByToken = options.usersByToken || {};
  const defaultsByTable = options.defaultsByTable || {};
  const primaryKeys = options.primaryKeys || {
    profiles: ['user_id'],
    travel_channel_settings: ['channel_id'],
    travel_channel_oauth_states: ['state'],
    travel_channel_oauth_tokens: ['channel_id'],
    admin_audit_logs: ['id'],
    assistant_messages: ['id'],
    assistant_tool_calls: ['id'],
  };
  const tableErrors = options.tableErrors || {};
  const store = new Map();
  for (const [table, rows] of Object.entries(options.tables || {})) {
    store.set(table, Array.isArray(rows) ? rows.map(row => clone(row)) : []);
  }

  const rowsFor = (table) => {
    if (!store.has(table)) store.set(table, []);
    return store.get(table);
  };

  const matches = (row, filters) => filters.every(filter => {
    const value = row[filter.column];
    if (filter.op === 'eq') return value === filter.value;
    if (filter.op === 'neq') return value !== filter.value;
    if (filter.op === 'lt') return value !== null && value !== undefined && filter.value !== null && filter.value !== undefined
      ? compareValues(value, filter.value) < 0 : false;
    if (filter.op === 'lte') return value !== null && value !== undefined && filter.value !== null && filter.value !== undefined
      ? compareValues(value, filter.value) <= 0 : false;
    if (filter.op === 'gte') return value !== null && value !== undefined && filter.value !== null && filter.value !== undefined
      ? compareValues(value, filter.value) >= 0 : false;
    if (filter.op === 'in') return Array.isArray(filter.value) && filter.value.includes(value);
    return false;
  });

  class Builder {
    constructor(table) {
      this.table = table;
      this.op = 'select';
      this.filters = [];
      this.payload = null;
      this.conflict = null;
      this.singleMode = null;
      this.returning = false;
      this.orderSpec = null;
      this.limitCount = null;
    }

    select() { this.returning = true; if (this.op === 'select') this.op = 'select'; return this; }
    insert(payload) { this.op = 'insert'; this.payload = payload; return this; }
    update(payload) { this.op = 'update'; this.payload = payload; return this; }
    upsert(payload, opts = {}) { this.op = 'upsert'; this.payload = payload; this.conflict = opts.onConflict || null; return this; }
    delete() { this.op = 'delete'; return this; }
    eq(column, value) { this.filters.push({ column, op: 'eq', value }); return this; }
    neq(column, value) { this.filters.push({ column, op: 'neq', value }); return this; }
    lt(column, value) { this.filters.push({ column, op: 'lt', value }); return this; }
    lte(column, value) { this.filters.push({ column, op: 'lte', value }); return this; }
    gte(column, value) { this.filters.push({ column, op: 'gte', value }); return this; }
    in(column, value) { this.filters.push({ column, op: 'in', value }); return this; }
    order(column, opts = {}) { this.orderSpec = { column, ascending: opts.ascending !== false }; return this; }
    limit(count) { this.limitCount = count; return this; }
    maybeSingle() { this.singleMode = 'maybe'; return this; }
    single() { this.singleMode = 'single'; return this; }

    async execute() {
      const table = this.table;
      const forcedError = tableErrors[table];
      if (forcedError) return { data: null, error: forcedError };
      const rows = rowsFor(table);
      const defaults = defaultsByTable[table] || {};
      let result = null;
      if (this.op === 'select') {
        result = rows.filter(row => matches(row, this.filters)).map(clone);
        if (this.orderSpec) {
          const { column, ascending } = this.orderSpec;
          result.sort((a, b) => (ascending ? 1 : -1) * compareValues(a[column], b[column]));
        }
        if (Number.isInteger(this.limitCount)) result = result.slice(0, this.limitCount);
      } else if (this.op === 'insert') {
        const incoming = (Array.isArray(this.payload) ? this.payload : [this.payload]).map(row => applyDefaults(row, defaults));
        const keys = primaryKeys[table] || [];
        for (const row of incoming) {
          if (keys.length && rows.some(existing => keys.every(key => existing[key] === row[key]))) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
          }
        }
        rows.push(...incoming.map(clone));
        result = incoming.map(clone);
      } else if (this.op === 'update') {
        const updated = [];
        for (const row of rows) {
          if (!matches(row, this.filters)) continue;
          Object.assign(row, clone(this.payload));
          updated.push(clone(row));
        }
        result = updated;
      } else if (this.op === 'upsert') {
        const incoming = Array.isArray(this.payload) ? this.payload : [this.payload];
        const keys = (this.conflict ? String(this.conflict).split(',').map(item => item.trim()) : primaryKeys[table]) || [];
        const upserted = [];
        for (const rawRow of incoming) {
          const existing = keys.length ? rows.find(candidate => keys.every(key => candidate[key] === rawRow[key])) : null;
          if (existing) {
            // PostgreSQL ON CONFLICT DO UPDATE assigns only the columns present
            // in the upsert payload; defaults apply to INSERT only.
            Object.assign(existing, clone(rawRow));
            upserted.push(clone(existing));
          } else {
            const row = applyDefaults(rawRow, defaults);
            rows.push(clone(row));
            upserted.push(clone(row));
          }
        }
        result = upserted;
      } else if (this.op === 'delete') {
        const removed = [];
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          if (matches(rows[index], this.filters)) removed.unshift(rows.splice(index, 1)[0]);
        }
        result = removed.map(clone);
      }

      let data = result;
      if (this.singleMode) {
        if (!Array.isArray(result)) data = result;
        else data = result.length ? result[0] : null;
      } else if (!this.returning) {
        data = null;
      }
      if (this.op === 'select' && this.singleMode === 'single' && data === null) {
        return { data: null, error: { code: 'PGRST116', message: 'no rows returned' } };
      }
      return { data, error: null };
    }

    then(resolve, reject) {
      return this.execute().then(resolve, reject);
    }
  }

  const createClient = (_url, key, clientOptions = {}) => ({
    auth: {
      getUser: async () => {
        if (key === serviceKey) return { data: { user: null }, error: { message: 'service role has no end-user session' } };
        const authorization = clientOptions?.global?.headers?.Authorization || clientOptions?.global?.headers?.authorization || '';
        const token = String(authorization).replace(/^Bearer\s+/i, '');
        const user = usersByToken[token];
        if (!user) return { data: { user: null }, error: { message: 'invalid token' } };
        return { data: { user }, error: null };
      },
    },
    from: table => new Builder(table),
    rpc: async () => ({ data: null, error: { code: '42883', message: 'rpc not implemented in fake' } }),
  });

  const adminClient = createClient('https://fake.supabase.test', serviceKey, { auth: { persistSession: false } });

  return {
    createClient,
    adminClient,
    serviceKey,
    anonKey,
    rows: (table) => rowsFor(table),
    table: (table) => rowsFor(table),
    reset: () => store.clear(),
  };
}
