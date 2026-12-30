(function attachHotelOperationsRealtimeSync(global) {
  'use strict';

  const TABLES = Object.freeze({
    orders: 'orders',
    otherIncome: 'other_income',
    ledger: 'ledger_transactions',
  });
  const DIRTY_KEYS = Object.freeze({
    orders: 'orders',
    other_income: 'otherIncome',
    ledger_transactions: 'ledger',
  });

  // 每次登录会话创建一个独立实例。实例只管理同步元数据与待重放事件，
  // 订单/其它收入/流水的业务数组仍由主程序持有；实例不访问页面、网络或本地存储。
  function createRealtimeSync({ converters = {} } = {}) {
    const convert = {
      orders: typeof converters.orders === 'function' ? converters.orders : row => row,
      other_income: typeof converters.other_income === 'function' ? converters.other_income : row => row,
      ledger_transactions: typeof converters.ledger_transactions === 'function' ? converters.ledger_transactions : row => row,
    };
    const metaByTable = {
      orders: new Map(),
      other_income: new Map(),
      ledger_transactions: new Map(),
    };
    const versionOf = {
      orders: row => Number(row?.version || 0),
      other_income: row => String(row?.updatedAt ?? row?.updated_at ?? ''),
      ledger_transactions: row => String(row?.createdAt ?? row?.created_at ?? ''),
    };
    const dirty = { orders: false, otherIncome: false, ledger: false };
    const pendingEvents = [];
    const activeLoads = new Map();
    const latestLoadByUser = new Map();
    let eventSequence = 0;
    let cloudLoadSequence = 0;
    let destroyed = false;

    const compareRecordVersion = (left, right) => {
      if (typeof left === 'number' || typeof right === 'number') {
        const a = Number(left || 0), b = Number(right || 0);
        return a === b ? 0 : a < b ? -1 : 1;
      }
      const a = String(left || ''), b = String(right || '');
      return a === b ? 0 : a < b ? -1 : 1;
    };
    const tableMeta = table => {
      if (!Object.prototype.hasOwnProperty.call(metaByTable, table)) throw new Error(`未知实时同步表：${table}`);
      return metaByTable[table];
    };
    const markDirty = table => { dirty[DIRTY_KEYS[table]] = true; };
    const recordPendingEvent = (table, eventType, rawRow, seq) => {
      if (!activeLoads.size) return;
      pendingEvents.push({ seq, table, eventType, row: { ...rawRow } });
    };
    const prunePendingEvents = () => {
      if (!activeLoads.size) { pendingEvents.length = 0; return; }
      let oldestStart = Infinity;
      for (const load of activeLoads.values()) oldestStart = Math.min(oldestStart, load.startEventSeq);
      let removeCount = 0;
      while (removeCount < pendingEvents.length && pendingEvents[removeCount].seq <= oldestStart) removeCount += 1;
      if (removeCount) pendingEvents.splice(0, removeCount);
    };

    function mergeOrderRecord(list, eventType, rawRow, seq) {
      const meta = tableMeta(TABLES.orders);
      const id = String(rawRow.id), incomingVersion = versionOf.orders(rawRow);
      const index = list.findIndex(order => String(order.id) === id);
      const existing = index >= 0 ? list[index] : null;
      const currentMeta = meta.get(id);
      if (eventType === 'DELETE') {
        const versionMissing = rawRow.version === undefined || rawRow.version === null || rawRow.version === '';
        if (versionMissing) {
          if (currentMeta?.deleted) return { list, applied: false };
          const lastVersion = currentMeta?.version ?? (existing ? versionOf.orders(existing) : 0);
          meta.set(id, { version: lastVersion, deleted: true, versionUnknown: true, confirmedAbsent: false, seq });
          return { list: index >= 0 ? list.filter(order => String(order.id) !== id) : list, applied: true, needsDeleteConfirmation: true };
        }
        if (currentMeta?.deleted) {
          if (currentMeta.versionUnknown || currentMeta.confirmedAbsent) return { list, applied: false };
          if (compareRecordVersion(currentMeta.version, incomingVersion) >= 0) return { list, applied: false };
        }
        if (currentMeta && compareRecordVersion(currentMeta.version, incomingVersion) > 0) return { list, applied: false };
        if (existing && compareRecordVersion(versionOf.orders(existing), incomingVersion) > 0) return { list, applied: false };
        meta.set(id, { version: incomingVersion, deleted: true, versionUnknown: false, confirmedAbsent: false, seq });
        return { list: index >= 0 ? list.filter(order => String(order.id) !== id) : list, applied: true };
      }
      const next = convert.orders(rawRow);
      if (currentMeta?.deleted) {
        if (currentMeta.versionUnknown || currentMeta.confirmedAbsent) return { list, applied: false };
        if (compareRecordVersion(currentMeta.version, incomingVersion) >= 0) return { list, applied: false };
      }
      if (currentMeta && compareRecordVersion(currentMeta.version, incomingVersion) > 0) return { list, applied: false };
      if (existing && compareRecordVersion(versionOf.orders(existing), incomingVersion) > 0) return { list, applied: false };
      const nextList = list.slice();
      if (index >= 0) nextList[index] = next; else nextList.push(next);
      meta.set(id, { version: incomingVersion, deleted: false, versionUnknown: false, confirmedAbsent: false, seq });
      return { list: nextList, applied: true };
    }

    function mergeIncomeRecord(list, eventType, rawRow, seq) {
      const meta = tableMeta(TABLES.otherIncome);
      const id = String(rawRow.id), incomingVersion = versionOf.other_income(rawRow);
      const index = list.findIndex(item => String(item.id) === id);
      const existing = index >= 0 ? list[index] : null;
      const currentMeta = meta.get(id);
      const existingVersion = existing ? versionOf.other_income(existing) : '';
      if (eventType === 'DELETE') {
        const versionMissing = rawRow.updated_at === undefined || rawRow.updated_at === null || rawRow.updated_at === '';
        if (versionMissing) {
          if (currentMeta?.deleted) return { list, applied: false };
          const lastVersion = currentMeta?.version || existingVersion || '';
          meta.set(id, { version: lastVersion, deleted: true, versionUnknown: true, confirmedAbsent: false, seq });
          return { list: index >= 0 ? list.filter(item => String(item.id) !== id) : list, applied: true, needsDeleteConfirmation: true };
        }
        if (currentMeta?.deleted) {
          if (currentMeta.versionUnknown || currentMeta.confirmedAbsent) return { list, applied: false };
          if (compareRecordVersion(currentMeta.version, incomingVersion) >= 0) return { list, applied: false };
        }
        if (currentMeta && currentMeta.version && compareRecordVersion(currentMeta.version, incomingVersion) > 0) return { list, applied: false };
        if (existingVersion && compareRecordVersion(existingVersion, incomingVersion) > 0) return { list, applied: false };
        meta.set(id, { version: incomingVersion, deleted: true, versionUnknown: false, confirmedAbsent: false, seq });
        return { list: index >= 0 ? list.filter(item => String(item.id) !== id) : list, applied: true };
      }
      if (currentMeta?.deleted) {
        if (currentMeta.versionUnknown || currentMeta.confirmedAbsent) return { list, applied: false };
        if (incomingVersion && (!currentMeta.version || compareRecordVersion(currentMeta.version, incomingVersion) >= 0)) return { list, applied: false };
      }
      if (currentMeta && currentMeta.version && incomingVersion && compareRecordVersion(currentMeta.version, incomingVersion) > 0) return { list, applied: false };
      if (existingVersion && incomingVersion && compareRecordVersion(existingVersion, incomingVersion) > 0) return { list, applied: false };
      const next = convert.other_income(rawRow), version = incomingVersion || currentMeta?.version || existingVersion || '';
      const nextList = list.slice();
      if (index >= 0) nextList[index] = next; else nextList.push(next);
      meta.set(id, { version, deleted: false, versionUnknown: false, confirmedAbsent: false, seq });
      return { list: nextList, applied: true };
    }

    function mergeLedgerRecord(list, eventType, rawRow, seq) {
      const meta = tableMeta(TABLES.ledger);
      const id = String(rawRow.id), incomingVersion = versionOf.ledger_transactions(rawRow);
      const index = list.findIndex(item => String(item.id) === id);
      const existing = index >= 0 ? list[index] : null;
      const currentMeta = meta.get(id);
      const existingVersion = existing ? versionOf.ledger_transactions(existing) : '';
      if (eventType === 'DELETE') {
        const versionMissing = rawRow.created_at === undefined || rawRow.created_at === null || rawRow.created_at === '';
        if (versionMissing) {
          if (currentMeta?.deleted) return { list, applied: false };
          const lastVersion = currentMeta?.version || existingVersion || '';
          meta.set(id, { version: lastVersion, deleted: true, versionUnknown: true, confirmedAbsent: false, seq });
          return { list: index >= 0 ? list.filter(item => String(item.id) !== id) : list, applied: true, needsDeleteConfirmation: true };
        }
        if (currentMeta?.deleted) {
          if (currentMeta.versionUnknown || currentMeta.confirmedAbsent) return { list, applied: false };
          if (compareRecordVersion(currentMeta.version, incomingVersion) >= 0) return { list, applied: false };
        }
        if (currentMeta && currentMeta.version && compareRecordVersion(currentMeta.version, incomingVersion) > 0) return { list, applied: false };
        if (existingVersion && compareRecordVersion(existingVersion, incomingVersion) > 0) return { list, applied: false };
        meta.set(id, { version: incomingVersion, deleted: true, versionUnknown: false, confirmedAbsent: false, seq });
        return { list: index >= 0 ? list.filter(item => String(item.id) !== id) : list, applied: true };
      }
      if (currentMeta?.deleted) {
        if (currentMeta.versionUnknown || currentMeta.confirmedAbsent) return { list, applied: false };
        if (incomingVersion && (!currentMeta.version || compareRecordVersion(currentMeta.version, incomingVersion) >= 0)) return { list, applied: false };
      }
      if (currentMeta && currentMeta.version && incomingVersion && compareRecordVersion(currentMeta.version, incomingVersion) > 0) return { list, applied: false };
      if (existingVersion && incomingVersion && compareRecordVersion(existingVersion, incomingVersion) > 0) return { list, applied: false };
      const next = convert.ledger_transactions(rawRow), version = incomingVersion || currentMeta?.version || existingVersion || '';
      const nextList = list.slice();
      if (index >= 0) nextList[index] = next; else nextList.push(next);
      meta.set(id, { version, deleted: false, versionUnknown: false, confirmedAbsent: false, seq });
      return { list: nextList, applied: true };
    }

    function mergeSnapshot({ table, rawRows = [], currentRows = [], loadId } = {}) {
      tableMeta(table);
      if (!Array.isArray(rawRows)) throw new Error('实时快照缺少原始行数组');
      if (!Array.isArray(currentRows)) throw new Error('实时快照缺少当前行数组');
      if (destroyed) return currentRows;
      const meta = metaByTable[table];
      const load = activeLoads.get(loadId);
      const startEventSeq = load ? load.startEventSeq : eventSequence;
      const toRow = convert[table];
      const getVersion = versionOf[table];
      const mergeRecord = table === TABLES.orders ? mergeOrderRecord : table === TABLES.otherIncome ? mergeIncomeRecord : mergeLedgerRecord;
      const currentById = new Map(currentRows.map(row => [String(row.id), row]));
      let list = [];
      for (const rawRow of rawRows) {
        const row = toRow(rawRow), id = String(row.id), rowVersion = getVersion(row), currentMeta = meta.get(id);
        const unknownDelete = Boolean(currentMeta?.deleted && (currentMeta.versionUnknown || currentMeta.confirmedAbsent));
        if (currentMeta?.deleted && !unknownDelete && compareRecordVersion(currentMeta.version, rowVersion) >= 0) continue;
        const current = currentById.get(id), currentVersion = current ? getVersion(current) : undefined;
        if (!unknownDelete && currentMeta && compareRecordVersion(currentMeta.version, rowVersion) > 0) {
          if (current && compareRecordVersion(currentVersion, currentMeta.version) >= 0) list.push(current);
          continue;
        }
        if (current && compareRecordVersion(currentVersion, rowVersion) > 0) { list.push(current); continue; }
        list.push(row);
        if (!currentMeta || unknownDelete || compareRecordVersion(currentMeta.version, rowVersion) <= 0) {
          meta.set(id, { version: rowVersion, deleted: false, versionUnknown: false, confirmedAbsent: false, seq: currentMeta?.seq || 0 });
        }
      }
      for (const event of pendingEvents) {
        if (event.seq <= startEventSeq || event.table !== table) continue;
        const result = mergeRecord(list, event.eventType, event.row, event.seq);
        list = result.list;
      }
      const finalIds = new Set(list.map(row => String(row.id)));
      const knownIds = new Set([...currentRows.map(row => String(row.id)), ...meta.keys()]);
      for (const id of knownIds) {
        if (finalIds.has(id)) continue;
        const currentMeta = meta.get(id);
        if (currentMeta?.deleted) {
          // 删除发生在这次加载开始之后时，这份快照不能裁决后来的删除。
          if (currentMeta.seq > startEventSeq) continue;
          if (!currentMeta.confirmedAbsent || !currentMeta.versionUnknown) {
            meta.set(id, { ...currentMeta, deleted: true, versionUnknown: true, confirmedAbsent: true });
          }
          continue;
        }
        if ((currentMeta?.seq || 0) > startEventSeq) continue;
        const current = currentById.get(id);
        const version = currentMeta?.version ?? (current ? getVersion(current) : undefined);
        if (version === undefined) continue;
        meta.set(id, { version, deleted: true, versionUnknown: true, confirmedAbsent: true, seq: currentMeta?.seq || 0 });
      }
      return list;
    }

    function beginLoad({ userId, epoch } = {}) {
      if (destroyed) return { loadId: 0, startEventSeq: eventSequence, destroyed: true };
      const loadId = ++cloudLoadSequence;
      latestLoadByUser.set(userId, loadId);
      activeLoads.set(loadId, { userId, epoch, startEventSeq: eventSequence });
      return { loadId, startEventSeq: eventSequence };
    }
    function isLatestLoad(userId, loadId) {
      return !destroyed && latestLoadByUser.get(userId) === loadId && activeLoads.has(loadId);
    }
    function hasActiveLoads() {
      return !destroyed && activeLoads.size > 0;
    }
    function finishLoad(loadId) {
      if (destroyed) return false;
      const removed = activeLoads.delete(loadId);
      prunePendingEvents();
      return removed;
    }

    function receiveEvent({ table, eventType, rawRow, list } = {}) {
      const meta = tableMeta(table);
      if (destroyed) return { table, eventType, seq: eventSequence, applied: false, list: Array.isArray(list) ? list : [], needsDeleteConfirmation: false, dirty: false };
      if (!Array.isArray(list)) throw new Error('实时事件缺少当前行数组');
      if (!eventType || !rawRow || typeof rawRow !== 'object' || rawRow.id === undefined || rawRow.id === null) {
        return { table, eventType, seq: eventSequence, applied: false, list, needsDeleteConfirmation: false, dirty: false };
      }
      const seq = ++eventSequence;
      const mergeRecord = table === TABLES.orders ? mergeOrderRecord : table === TABLES.otherIncome ? mergeIncomeRecord : mergeLedgerRecord;
      const result = mergeRecord(list, eventType, rawRow, seq);
      if (!result.applied) return { table, eventType, seq, ...result, needsDeleteConfirmation: false, dirty: false };
      recordPendingEvent(table, eventType, rawRow, seq);
      markDirty(table);
      return { table, eventType, seq, ...result, needsDeleteConfirmation: Boolean(result.needsDeleteConfirmation), dirty: true };
    }

    function hasPendingDeleteConfirmation({ table, id, seq } = {}) {
      if (destroyed) return false;
      const meta = tableMeta(table).get(String(id));
      return Boolean(meta?.deleted && meta.versionUnknown && !meta.confirmedAbsent && meta.seq === seq);
    }
    function confirmDeleteAbsent({ table, id, seq } = {}) {
      if (!hasPendingDeleteConfirmation({ table, id, seq })) return false;
      const meta = tableMeta(table);
      const key = String(id);
      meta.set(key, { ...meta.get(key), confirmedAbsent: true });
      return true;
    }
    function acceptDeleteConfirmation({ table, id, seq, rawRow } = {}) {
      if (destroyed || !hasPendingDeleteConfirmation({ table, id, seq }) || !rawRow || typeof rawRow !== 'object') return { applied: false };
      const meta = tableMeta(table);
      const key = String(id);
      for (let index = pendingEvents.length - 1; index >= 0; index -= 1) {
        const event = pendingEvents[index];
        if (event.table === table && event.eventType === 'DELETE' && String(event.row?.id) === key) pendingEvents.splice(index, 1);
      }
      const confirmSeq = activeLoads.size ? ++eventSequence : seq;
      const row = convert[table](rawRow);
      meta.set(key, { version: versionOf[table](row), deleted: false, versionUnknown: false, confirmedAbsent: false, seq: confirmSeq });
      recordPendingEvent(table, 'UPDATE', rawRow, confirmSeq);
      markDirty(table);
      return { applied: true, row, seq: confirmSeq };
    }

    function consumeDirty() {
      const result = { orders: dirty.orders, otherIncome: dirty.otherIncome, ledger: dirty.ledger };
      clearDirty();
      return result;
    }
    function clearDirty() {
      dirty.orders = false; dirty.otherIncome = false; dirty.ledger = false;
    }
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      activeLoads.clear();
      latestLoadByUser.clear();
      pendingEvents.length = 0;
      eventSequence = 0;
      cloudLoadSequence = 0;
      for (const meta of Object.values(metaByTable)) meta.clear();
      clearDirty();
    }
    function state() {
      const serialiseMeta = map => Array.from(map.entries(), ([id, meta]) => ({ id, ...meta }));
      return {
        destroyed,
        eventSequence,
        cloudLoadSequence,
        dirty: { ...dirty },
        loads: Array.from(activeLoads.entries(), ([loadId, load]) => ({ loadId, ...load })),
        latestLoadByUser: Array.from(latestLoadByUser.entries(), ([userId, loadId]) => ({ userId, loadId })),
        pendingEvents: pendingEvents.map(event => ({ seq: event.seq, table: event.table, eventType: event.eventType, row: { ...event.row } })),
        tables: {
          orders: serialiseMeta(metaByTable.orders),
          other_income: serialiseMeta(metaByTable.other_income),
          ledger_transactions: serialiseMeta(metaByTable.ledger_transactions),
        },
      };
    }

    return Object.freeze({
      beginLoad,
      isLatestLoad,
      hasActiveLoads,
      finishLoad,
      receiveEvent,
      mergeSnapshot,
      hasPendingDeleteConfirmation,
      confirmDeleteAbsent,
      acceptDeleteConfirmation,
      consumeDirty,
      clearDirty,
      destroy,
      state,
    });
  }

  global.HotelOperationsRealtimeSync = Object.freeze({ TABLES, createRealtimeSync });
})(globalThis);
