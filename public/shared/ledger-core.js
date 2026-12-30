(function attachHotelOperationsLedger(global) {
  const domain = global.HotelOperationsDomain;
  if (!domain) throw new Error('运营规则模块未加载');

  const ledgerKindLabels = {
    customer_receipt: '收款',
    supplier_payment: '成本付款',
    commission_receipt: '平台返佣',
    refund: '退款',
    direct_cost: '直接费用',
  };
  const numberValue = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const cents = value => Math.round((numberValue(value) + Number.EPSILON) * 100);
  const amountFromCents = value => value / 100;
  const parseFinancialAmount = domain.parseFinancialAmount;
  const LEDGER_DATA_MODES = { READY: 'ready', LEGACY: 'legacy', ERROR: 'error' };
  const LEDGER_DATA_NOTICES = {
    ready: '',
    legacy: '历史兼容/本地模式：未加载真实资金流水，仅按订单快照估算，可能遗漏退款。',
    error: '资金流水加载失败：现金汇总、流水明细和待退款暂不可用；未使用订单快照替代，避免遗漏退款。请刷新重试。',
  };
  function resolveLedgerDataMode({ ledgerAvailable = false, dataMode = '' } = {}) {
    if (dataMode === LEDGER_DATA_MODES.READY || dataMode === LEDGER_DATA_MODES.LEGACY || dataMode === LEDGER_DATA_MODES.ERROR) {
      return dataMode;
    }
    // Older callers only pass the ledgerAvailable boolean. Keep that explicit
    // compatibility path, but new cloud code must pass the load state through.
    return ledgerAvailable ? LEDGER_DATA_MODES.READY : LEDGER_DATA_MODES.LEGACY;
  }
  function ledgerDataNotice({ dataMode = '', detail = '' } = {}) {
    const mode = resolveLedgerDataMode({ dataMode });
    if (mode === LEDGER_DATA_MODES.READY) return '';
    return String(detail || '').trim() || LEDGER_DATA_NOTICES[mode];
  }
  const supplierPaid = order => domain.isCommissionOrder(order) || domain.settlementMode(order) === 'no_funds'
    ? 0
    : numberValue(order?.supplierPaid ?? order?.supplier_paid);

  function orderLedgerSnapshot(order) {
    const rows = [];
    const reference = order?.confirmation || order?.orderCode || order?.id || '';
    if (domain.isCommissionOrder(order)) {
      if (domain.commissionReceived(order) > 0) rows.push({
        date: order.commissionReceivedDate || order.orderDate || order.serviceDate,
        kind: '平台返佣',
        amount: domain.commissionReceived(order),
        party: order.commissionPlatform || order.supplier,
        note: `当前已收返佣 · ${reference}`,
        order,
      });
      if (domain.directCost(order) > 0) rows.push({
        date: order.orderDate || order.serviceDate,
        kind: '直接费用',
        amount: -domain.directCost(order),
        party: order.supplier,
        note: '已登记直接费用',
        order,
      });
    } else {
      if (numberValue(order?.received) > 0) rows.push({
        date: order.orderDate || order.serviceDate,
        kind: '收款',
        amount: numberValue(order.received),
        party: order.customer,
        note: `当前客户实收 · ${reference}`,
        order,
      });
      if (supplierPaid(order) > 0) rows.push({
        date: order.orderDate || order.serviceDate,
        kind: '成本付款',
        amount: -supplierPaid(order),
        party: order.supplier,
        note: `当前已付供应商 · ${reference}`,
        order,
      });
    }
    return rows;
  }

  function ledgerRowToCashRow(item, order) {
    const kind = String(item?.kind || '');
    let party = '';
    if (kind === 'customer_receipt' || kind === 'refund') party = order.customer || '客户';
    else if (kind === 'supplier_payment' || kind === 'direct_cost') party = order.supplier || '供应商';
    else if (kind === 'commission_receipt') party = order.commissionPlatform || order.supplier || '平台';
    else party = order.supplier || order.customer || '';
    return {
      date: item?.date || '',
      kind: ledgerKindLabels[kind] || kind || '资金流水',
      amount: numberValue(item?.amount),
      party,
      note: item?.note || ledgerKindLabels[kind] || '资金流水',
      order,
      ledgerId: item?.id || '',
      ledgerKind: kind,
    };
  }

  function orderCashRows({ orders = [], ledgerTransactions = [], ledgerAvailable = false, dataMode = '' } = {}) {
    const mode = resolveLedgerDataMode({ ledgerAvailable, dataMode });
    if (mode === LEDGER_DATA_MODES.ERROR) return [];
    if (mode === LEDGER_DATA_MODES.LEGACY) return orders.flatMap(order => orderLedgerSnapshot(order));
    const orderById = new Map(orders.map(order => [String(order.id), order]));
    return ledgerTransactions.map(item => {
      const orderId = String(item?.orderId || '');
      const order = orderById.get(orderId) || { id: orderId || '未关联订单' };
      return ledgerRowToCashRow(item, order);
    });
  }

  function customerCashForOrder({ order, ledgerTransactions = [], ledgerAvailable = false, dataMode = '' } = {}) {
    const mode = resolveLedgerDataMode({ ledgerAvailable, dataMode });
    if (mode === LEDGER_DATA_MODES.ERROR) {
      return {
        available: false,
        complete: false,
        dataMode: mode,
        originalReceiptCents: null,
        refundCents: null,
        netCents: null,
        originalReceipt: null,
        refund: null,
        net: null,
        receiptRows: 0,
        refundRows: 0,
      };
    }
    let receiptCents = 0;
    let refundCents = 0;
    let receiptRows = 0;
    let refundRows = 0;
    if (mode === LEDGER_DATA_MODES.READY) {
      const orderId = String(order?.id || '');
      for (const item of ledgerTransactions) {
        if (String(item?.orderId || '') !== orderId) continue;
        if (item.kind === 'customer_receipt') {
          receiptCents += cents(item.amount);
          receiptRows += 1;
        } else if (item.kind === 'refund') {
          refundCents += cents(item.amount);
          refundRows += 1;
        }
      }
    } else {
      receiptCents = cents(order?.received);
      receiptRows = receiptCents === 0 ? 0 : 1;
    }
    return {
      available: true,
      complete: mode === LEDGER_DATA_MODES.READY,
      dataMode: mode,
      originalReceiptCents: receiptCents,
      refundCents,
      netCents: receiptCents + refundCents,
      originalReceipt: amountFromCents(receiptCents),
      refund: amountFromCents(refundCents),
      net: amountFromCents(receiptCents + refundCents),
      receiptRows,
      refundRows,
    };
  }

  function pendingRefundAmount({ orders = [], ledgerTransactions = [], ledgerAvailable = false, dataMode = '' } = {}) {
    if (resolveLedgerDataMode({ ledgerAvailable, dataMode }) === LEDGER_DATA_MODES.ERROR) return null;
    let totalCents = 0;
    for (const order of orders) {
      if (!domain.isFailedOrder(order) || domain.isCommissionOrder(order)) continue;
      const cash = customerCashForOrder({ order, ledgerTransactions, ledgerAvailable, dataMode });
      if (cash.netCents > 0) totalCents += cash.netCents;
    }
    return amountFromCents(totalCents);
  }

  function buildOrderLedgerChanges({ before, after, mutationKey, date } = {}) {
    if (!after?.id) throw new Error('订单缺少内部 ID');
    const mutation = String(mutationKey || '').trim();
    if (!mutation) throw new Error('缺少资金流水操作标识');
    const old = before || {};
    const effectiveDate = date || after.orderDate || after.serviceDate || '';
    const reference = after.confirmation || after.orderCode || after.id;
    const changes = [];
    const push = (kind, deltaCents, note) => {
      if (!deltaCents) return;
      changes.push({
        orderId: after.id,
        kind,
        amount: amountFromCents(deltaCents),
        date: effectiveDate,
        note,
        mutationKey: `${mutation}:${kind}`,
      });
    };
    push('customer_receipt', cents(after.received) - cents(old.received), `订单收款 · ${reference}`);
    push('supplier_payment', -(cents(after.supplierPaid) - cents(old.supplierPaid)), `供应商结算 · ${reference}`);
    push('commission_receipt', cents(after.commissionReceived) - cents(old.commissionReceived), `佣金到账 · ${reference}`);
    push('direct_cost', -(cents(after.directCost) - cents(old.directCost)), `返佣订单直接费用 · ${reference}`);
    return changes;
  }

  function assertRefundWithinNet({ order, ledgerTransactions = [], ledgerAvailable = false, dataMode = '', amount } = {}) {
    const parsedAmount = parseFinancialAmount(amount, { allowZero: false, field: '退款金额' });
    if (!parsedAmount.ok) throw new Error(parsedAmount.message);
    const requestedCents = parsedAmount.cents;
    const cash = customerCashForOrder({ order, ledgerTransactions, ledgerAvailable, dataMode });
    if (!cash.available) throw new Error('资金流水加载失败，无法校验客户已收净额');
    if (cash.netCents < requestedCents) throw new Error('退款金额不能超过客户已收净额');
    return cash;
  }

  function buildRefundLedgerRecord({ orderId, amount, date, operationKey, note } = {}) {
    const normalizedOrderId = String(orderId || '').trim();
    const normalizedDate = String(date || '').trim();
    const key = String(operationKey || '').trim();
    if (!normalizedOrderId) throw new Error('退款必须关联订单');
    const parsedAmount = parseFinancialAmount(amount, { allowZero: false, field: '退款金额' });
    if (!parsedAmount.ok) throw new Error(parsedAmount.message);
    const amountCents = parsedAmount.cents;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) throw new Error('退款日期格式必须为 YYYY-MM-DD');
    if (!key) throw new Error('退款缺少唯一操作标识');
    if (key.length > 200) throw new Error('退款操作标识过长');
    return {
      orderId: normalizedOrderId,
      kind: 'refund',
      amount: amountFromCents(-amountCents),
      date: normalizedDate,
      note: String(note || '').trim() || '客户退款',
      mutationKey: key,
    };
  }

  function ledgerRowMatchesRetry(existing, intended) {
    if (!existing || !intended) return false;
    return String(existing.order_id ?? '') === String(intended.order_id ?? '')
      && String(existing.kind ?? '') === String(intended.kind ?? '')
      && cents(existing.amount) === cents(intended.amount)
      && String(existing.occurred_at ?? '').slice(0, 10) === String(intended.occurred_at ?? '').slice(0, 10)
      && String(existing.note ?? '') === String(intended.note ?? '')
      && String(existing.source ?? 'manual') === String(intended.source ?? 'manual');
  }

  function orderHasCashFacts(order) {
    if (!order) return false;
    return [order.received, order.supplierPaid, order.commissionReceived, order.directCost]
      .some(value => cents(value) !== 0);
  }

  const CASH_FACT_FIELDS = [
    ['received', '客户已收金额'],
    ['supplierPaid', '供应商已付金额'],
    ['commissionReceived', '已收返佣'],
    ['directCost', '直接费用'],
  ];
  const cashFactValue = (order, key) => {
    if (!order) return 0;
    const snakeKey = { received: 'received', supplierPaid: 'supplier_paid', commissionReceived: 'commission_received', directCost: 'direct_cost' }[key];
    return order[key] ?? order[snakeKey] ?? 0;
  };
  function orderCashFactReductions({ before, after } = {}) {
    if (!before) return [];
    const reductions = [];
    for (const [key, label] of CASH_FACT_FIELDS) {
      const beforeCents = cents(cashFactValue(before, key));
      const afterCents = cents(cashFactValue(after, key));
      if (afterCents < beforeCents) {
        reductions.push({
          field: key,
          label,
          before: amountFromCents(beforeCents),
          after: amountFromCents(afterCents),
          decrease: amountFromCents(beforeCents - afterCents),
        });
      }
    }
    return reductions;
  }
  function assertNoCashFactReduction({ before, after } = {}) {
    const reductions = orderCashFactReductions({ before, after });
    if (reductions.length) {
      const detail = reductions.map(item => `${item.label} ${item.before} → ${item.after}`).join('；');
      throw new Error(`普通订单编辑不能减少已登记资金事实：${detail}。金额录入更正、实际退款或冲销须使用专门的财务调整流程，不得通过普通编辑直接减少。`);
    }
    return true;
  }

  function validateRegisterAmount({ value, outstanding } = {}) {
    const parsedAmount = parseFinancialAmount(value, { allowZero: false, field: '金额' });
    if (!parsedAmount.ok) return parsedAmount;
    const amountCents = parsedAmount.cents;
    const maxNumber = Number(outstanding);
    if (!Number.isFinite(maxNumber)) return { ok: false, reason: 'invalid_outstanding', message: '可登记金额无效，无法登记' };
    const maxCents = cents(maxNumber);
    if (maxCents <= 0) return { ok: false, reason: 'no_outstanding', message: '当前没有可登记的金额' };
    if (amountCents > maxCents) {
      return { ok: false, reason: 'exceeds', message: `金额不能超过可登记金额 ${amountFromCents(maxCents)} 元` };
    }
    return { ok: true, amount: amountFromCents(amountCents), amountCents, outstandingCents: maxCents };
  }

  function planRegisterEntry({ order, kind = 'customer_receipt', value } = {}) {
    if (!order?.id) return { ok: false, reason: 'missing_order', message: '订单不存在' };
    if (kind === 'commission_receipt') {
      const parsed = validateRegisterAmount({ value, outstanding: domain.commissionOutstanding(order) });
      if (!parsed.ok) return parsed;
      const nextCents = cents(domain.commissionReceived(order)) + parsed.amountCents;
      return {
        ...parsed,
        nextAmount: amountFromCents(nextCents),
        nextStatus: nextCents >= cents(domain.commissionExpected(order)) ? 'received' : 'partial',
      };
    }
    if (kind === 'customer_receipt') {
      const outstanding = amountFromCents(cents(order.gmv) - cents(order.received));
      const parsed = validateRegisterAmount({ value, outstanding });
      if (!parsed.ok) return parsed;
      const nextCents = cents(order.received) + parsed.amountCents;
      return {
        ...parsed,
        nextAmount: amountFromCents(nextCents),
        nextStatus: nextCents >= cents(order.gmv) ? 'paid' : 'partial',
      };
    }
    return { ok: false, reason: 'unsupported_kind', message: '不支持的登记类型' };
  }

  function orderDeletionGuard({ order, ledgerTransactions = [], ledgerAvailable = false, dataMode = '', serverConsistencyAvailable = false } = {}) {
    const mode = resolveLedgerDataMode({ ledgerAvailable, dataMode });
    if (!ledgerAvailable || mode !== LEDGER_DATA_MODES.READY) return { allowed: false, reason: 'ledger_unavailable' };
    if (orderHasCashFacts(order)) return { allowed: false, reason: 'cash_facts_present' };
    if (ledgerTransactions.some(item => String(item?.orderId || '') === String(order?.id || ''))) {
      return { allowed: false, reason: 'ledger_rows_present' };
    }
    if (!serverConsistencyAvailable) return { allowed: false, reason: 'server_consistency_required' };
    return { allowed: true, reason: '' };
  }

  global.HotelOperationsLedger = {
    cents,
    amountFromCents,
    LEDGER_DATA_MODES,
    LEDGER_DATA_NOTICES,
    resolveLedgerDataMode,
    ledgerDataNotice,
    ledgerKindLabels,
    orderLedgerSnapshot,
    orderCashRows,
    customerCashForOrder,
    pendingRefundAmount,
    buildOrderLedgerChanges,
    assertRefundWithinNet,
    buildRefundLedgerRecord,
    ledgerRowMatchesRetry,
    orderHasCashFacts,
    orderCashFactReductions,
    assertNoCashFactReduction,
    validateRegisterAmount,
    planRegisterEntry,
    orderDeletionGuard,
  };
})(globalThis);
