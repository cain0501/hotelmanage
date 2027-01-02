/**
 * Tiny Supabase-compatible query builder over PGlite for local regressions.
 * Only the operations used by the round 10 services are implemented; SQL is
 * still executed by PostgreSQL (constraints, triggers and RLS roles apply).
 */

const JSONB_COLUMNS = {
  travel_query_traces: new Set([
    'query', 'permission_snapshot', 'config_snapshot', 'decision', 'result_summary', 'events',
    'samples', 'warning', 'model_referenced_offer_ids',
  ]),
  travel_trace_channels: new Set(['metadata_safe']),
  travel_trace_offers: new Set(['parse_reasons', 'field_basis', 'filter_reasons']),
  travel_trace_displays: new Set(['rendered_offer_ids', 'filters', 'collapsed_groups']),
  travel_replay_samples: new Set(['sample']),
  travel_diagnostic_alerts: new Set(),
};

function serialize(table, column, value) {
  if (value === undefined) return null;
  if (JSONB_COLUMNS[table]?.has(column)) return JSON.stringify(value);
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return JSON.stringify(value);
  return value;
}

function makeBuilder(db, table) {
  const state = {
    type: 'select',
    columns: '*',
    filters: [],
    orders: [],
    limit: null,
    returning: false,
    payload: null,
    single: false,
    maybeSingle: false,
  };
  const builder = {
    select(columns = '*') {
      state.columns = columns;
      if (state.type !== 'select') state.returning = true;
      return builder;
    },
    insert(payload) {
      state.type = 'insert';
      state.payload = payload;
      return builder;
    },
    update(payload) {
      state.type = 'update';
      state.payload = payload;
      return builder;
    },
    delete() {
      state.type = 'delete';
      return builder;
    },
    eq(column, value) {
      state.filters.push({ column, value });
      return builder;
    },
    in(column, values) {
      state.filters.push({ column, value: values, in: true });
      return builder;
    },
    order(column, options = {}) {
      state.orders.push({ column, ascending: options.ascending !== false });
      return builder;
    },
    limit(value) {
      state.limit = Math.max(0, Math.trunc(Number(value)));
      return builder;
    },
    maybeSingle() {
      state.maybeSingle = true;
      return builder;
    },
    single() {
      state.single = true;
      return builder;
    },
    async execute() {
      try {
        if (state.type === 'insert') {
          const rows = Array.isArray(state.payload) ? state.payload : [state.payload];
          if (!rows.length) return { data: state.returning ? [] : null, error: null };
          const columns = Array.from(new Set(rows.flatMap(row => Object.keys(row))));
          const params = [];
          const tuples = rows.map(row => {
            const placeholders = columns.map(column => {
              params.push(serialize(table, column, row[column]));
              return `$${params.length}`;
            });
            return `(${placeholders.join(',')})`;
          });
          const sql = `insert into public.${table} (${columns.map(column => `"${column}"`).join(',')}) values ${tuples.join(',')}` +
            `${state.returning ? ' returning *' : ''}`;
          const result = await db.query(sql, params);
          return { data: state.returning ? result.rows : null, error: null };
        }
        if (state.type === 'update') {
          const entries = Object.entries(state.payload).filter(([, value]) => value !== undefined);
          const params = [];
          const assignments = entries.map(([column, value]) => {
            params.push(serialize(table, column, value));
            return `"${column}" = $${params.length}`;
          });
          const where = state.filters.map(filter => {
            if (filter.in) {
              if (!Array.isArray(filter.value) || !filter.value.length) return 'false';
              const marks = filter.value.map(value => {
                params.push(value);
                return `$${params.length}`;
              });
              return `"${filter.column}" in (${marks.join(',')})`;
            }
            params.push(filter.value);
            return `"${filter.column}" = $${params.length}`;
          });
          const sql = `update public.${table} set ${assignments.join(', ')}${where.length ? ` where ${where.join(' and ')}` : ''}` +
            `${state.returning ? ' returning *' : ''}`;
          const result = await db.query(sql, params);
          return { data: state.returning ? result.rows : null, error: null };
        }
        if (state.type === 'delete') {
          const params = [];
          const where = state.filters.map(filter => {
            params.push(filter.value);
            return `"${filter.column}" = $${params.length}`;
          });
          const sql = `delete from public.${table}${where.length ? ` where ${where.join(' and ')}` : ''}${state.returning ? ' returning *' : ''}`;
          const result = await db.query(sql, params);
          return { data: state.returning ? result.rows : null, error: null };
        }
        const params = [];
        const where = state.filters.map(filter => {
          if (filter.in) {
            if (!Array.isArray(filter.value) || !filter.value.length) return 'false';
            const marks = filter.value.map(value => {
              params.push(value);
              return `$${params.length}`;
            });
            return `"${filter.column}" in (${marks.join(',')})`;
          }
          params.push(filter.value);
          return `"${filter.column}" = $${params.length}`;
        });
        const order = state.orders.length
          ? ` order by ${state.orders.map(item => `"${item.column}" ${item.ascending ? 'asc' : 'desc'}`).join(', ')}`
          : '';
        const limit = state.limit === null ? '' : ` limit ${state.limit}`;
        const sql = `select ${state.columns} from public.${table}${where.length ? ` where ${where.join(' and ')}` : ''}${order}${limit}`;
        const result = await db.query(sql, params);
        let data = result.rows;
        if (state.maybeSingle || state.single) {
          if (data.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
          if (!data.length) {
            return state.single
              ? { data: null, error: { code: 'PGRST116', message: 'no rows' } }
              : { data: null, error: null };
          }
          data = data[0];
        }
        return { data, error: null };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = /duplicate key|unique constraint/i.test(message)
          ? '23505'
          : /row-level security|permission denied/i.test(message)
            ? '42501'
            : 'PGLITE_ERROR';
        return { data: null, error: { message, code } };
      }
    },
    then(resolve, reject) {
      return builder.execute().then(resolve, reject);
    },
  };
  return builder;
}

export function pgliteClient(db) {
  return {
    from(table) {
      return makeBuilder(db, table);
    },
    rpc: async (name, args = {}) => {
      try {
        const entries = Object.entries(args);
        const params = entries.map(entry => entry[1]);
        const placeholders = entries.map(([key], index) => `"${key}" => $${index + 1}`);
        const result = await db.query(`select public.${name}(${placeholders.join(',')}) as result`, params);
        return { data: result.rows[0]?.result ?? null, error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error), code: 'RPC_ERROR' } };
      }
    },
  };
}
