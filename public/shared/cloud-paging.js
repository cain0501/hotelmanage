(function (global) {
  'use strict';

  const DEFAULT_PAGE_SIZE = 1000;
  const DEFAULT_MAX_PAGES = 1000;
  const DEFAULT_MAX_ATTEMPTS = 3;

  class PagingConsistencyError extends Error {
    constructor(message) {
      super(message);
      this.name = 'PagingConsistencyError';
      this.code = 'PAGING_INCONSISTENT';
    }
  }

  const columnPattern = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
  const normalizeValue = value => value === null || value === undefined ? null : String(value);
  const compareIds = (a, b, idColumn) => {
    const left = String(a?.[idColumn] ?? '');
    const right = String(b?.[idColumn] ?? '');
    return left < right ? -1 : left > right ? 1 : 0;
  };

  const validatePageArgs = ({ client, table, orderBy, pageSize, maxPages, maxAttempts }) => {
    if (!client || typeof client.from !== 'function') throw new Error('分页读取缺少 Supabase 客户端');
    if (!table || typeof table !== 'string') throw new Error('分页读取缺少表名');
    if (!orderBy || typeof orderBy !== 'string' || !columnPattern.test(orderBy)) throw new Error('分页读取必须提供合法的稳定排序字段');
    if (!Number.isInteger(pageSize) || pageSize < 1) throw new Error('分页大小必须为正整数');
    if (!Number.isInteger(maxPages) || maxPages < 1) throw new Error('最大页数必须为正整数');
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error('最大一致性重试次数必须为正整数');
  };

  const buildQuery = ({ client, table, select, options, cursorColumn, cursor, pageSize }) => {
    let query = client.from(table).select(select, options);
    if (!query || typeof query.order !== 'function' || typeof query.limit !== 'function' || typeof query.gt !== 'function') {
      throw new Error(`表 ${table} 的查询对象不支持 order/limit/gt 游标分页`);
    }
    query = query.order(cursorColumn, { ascending: true }).limit(pageSize);
    if (cursor !== null) query = query.gt(cursorColumn, cursor);
    return query;
  };

  // 以不可变主键 id 做游标分页。即使业务日期在分页期间变化，id 游标也不会
  // 因 offset 漂移而漏行或重复行；排序字段是否变化由后续摘要二次校验发现。
  const readAllByCursor = async ({
    client,
    table,
    select,
    cursorColumn,
    pageSize,
    maxPages,
    withCount = false,
  }) => {
    const rows = [];
    const seenIds = new Set();
    let cursor = null;
    let totalCount = null;
    let page = 0;
    while (true) {
      page += 1;
      if (page > maxPages) throw new Error(`分页读取超过上限（${table}，${maxPages} 页），已停止读取，避免把截断结果当作完整数据`);
      const options = withCount && page === 1 ? { count: 'exact' } : undefined;
      const query = buildQuery({ client, table, select, options, cursorColumn, cursor, pageSize });
      const result = await query;
      if (result?.error) throw result.error;
      if (withCount && page === 1) {
        const rawCount = result?.count;
        const count = rawCount === null || rawCount === undefined || rawCount === '' ? Number.NaN : Number(rawCount);
        if (!Number.isFinite(count) || count < 0) throw new Error(`表 ${table} 无法返回精确总数，不能确认分页是否完整`);
        totalCount = count;
      }
      const data = Array.isArray(result?.data) ? result.data : [];
      for (const row of data) {
        if (!row || row.id === undefined || row.id === null || row.id === '') {
          throw new Error(`分页读取 ${table} 时遇到缺少 id 的记录，无法确认没有重复或遗漏`);
        }
        const id = String(row.id);
        if (seenIds.has(id)) throw new Error(`分页读取出现重复记录：${table}/${id}，游标分页可能失效`);
        seenIds.add(id);
        rows.push(row);
      }
      if (data.length === 0) break;
      cursor = String(data[data.length - 1][cursorColumn]);
      if (!cursor) throw new Error(`分页读取 ${table} 时游标字段 ${cursorColumn} 为空`);
      // 不按 data.length < pageSize 判定结束：服务端可能把单次返回上限压到
      // 低于客户端请求的 pageSize，只有读到空页、精确总数和摘要都一致才结束。
    }
    return { rows, totalCount };
  };

  const readTotalCount = async ({ client, table }) => {
    const result = await client.from(table).select('id', { count: 'exact' }).limit(1);
    if (result?.error) throw result.error;
    const rawCount = result?.count;
    const count = rawCount === null || rawCount === undefined || rawCount === '' ? Number.NaN : Number(rawCount);
    if (!Number.isFinite(count) || count < 0) throw new Error(`表 ${table} 无法返回精确总数，不能确认缓存完整性`);
    return count;
  };

  const sortRows = (rows, { orderBy, ascending, cursorColumn }) => rows.slice().sort((a, b) => {
    const left = a?.[orderBy];
    const right = b?.[orderBy];
    if (left === null || left === undefined) {
      if (right !== null && right !== undefined) return ascending ? 1 : -1;
      return compareIds(a, b, cursorColumn);
    }
    if (right === null || right === undefined) return ascending ? -1 : 1;
    let order = 0;
    if (typeof left === 'number' && typeof right === 'number') order = left - right;
    else order = String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0;
    if (order !== 0) return ascending ? order : -order;
    return compareIds(a, b, cursorColumn);
  });

  const fetchTablePages = async ({
    client,
    table,
    select = '*',
    orderBy,
    ascending = false,
    tieBreaker = 'id',
    pageSize = DEFAULT_PAGE_SIZE,
    maxPages = DEFAULT_MAX_PAGES,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    verifyColumns = [],
  } = {}) => {
    validatePageArgs({ client, table, orderBy, pageSize, maxPages, maxAttempts });
    if (!tieBreaker || !columnPattern.test(tieBreaker)) throw new Error('分页读取必须提供合法的游标字段');
    const verificationColumns = [...new Set((Array.isArray(verifyColumns) ? verifyColumns : []).filter(column => typeof column === 'string' && columnPattern.test(column)))];
    const verifySelect = [...new Set([tieBreaker, ...verificationColumns])].join(',');

    const readOnce = async () => {
      const primary = await readAllByCursor({
        client, table, select, cursorColumn: tieBreaker, pageSize, maxPages, withCount: true,
      });
      if (primary.totalCount === null || primary.rows.length !== primary.totalCount) {
        throw new PagingConsistencyError(`分页读取 ${table} 的首次数与游标结果不一致（${primary.rows.length}/${primary.totalCount}）`);
      }
      // 第二次只读游标+稳定排序/版本字段，摘要核对主读取期间是否发生新增、删除或排序字段变化。
      const verification = await readAllByCursor({
        client, table, select: verifySelect, cursorColumn: tieBreaker, pageSize, maxPages, withCount: false,
      });
      if (verification.rows.length !== primary.rows.length) {
        throw new PagingConsistencyError(`分页读取 ${table} 的第二次校验行数不一致（${verification.rows.length}/${primary.rows.length}）`);
      }
      const verificationById = new Map(verification.rows.map(row => [String(row.id), row]));
      for (const row of primary.rows) {
        const checked = verificationById.get(String(row.id));
        if (!checked) throw new PagingConsistencyError(`分页读取 ${table} 的第二次校验缺少订单 ${row.id}`);
        for (const column of verificationColumns) {
          if (normalizeValue(row[column]) !== normalizeValue(checked[column])) {
            throw new PagingConsistencyError(`分页读取 ${table} 期间字段 ${column} 发生变化（${row.id}）`);
          }
        }
      }
      const finalCount = await readTotalCount({ client, table });
      if (finalCount !== primary.totalCount) {
        throw new PagingConsistencyError(`分页读取 ${table} 期间总数发生变化（${primary.totalCount} → ${finalCount}）`);
      }
      return sortRows(primary.rows, { orderBy, ascending, cursorColumn: tieBreaker });
    };

    let lastConsistencyError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await readOnce();
      } catch (error) {
        if (error?.code !== 'PAGING_INCONSISTENT') throw error;
        lastConsistencyError = error;
        if (attempt === maxAttempts) {
          throw new Error(`分页读取 ${table} 在 ${maxAttempts} 次尝试后仍不一致：${lastConsistencyError.message}；未返回部分数据`);
        }
      }
    }
    throw lastConsistencyError || new Error(`分页读取 ${table} 失败`);
  };

  global.HotelOperationsCloudPaging = Object.freeze({
    DEFAULT_PAGE_SIZE,
    DEFAULT_MAX_PAGES,
    DEFAULT_MAX_ATTEMPTS,
    PagingConsistencyError,
    fetchTablePages,
    readTotalCount,
  });
})(globalThis);
