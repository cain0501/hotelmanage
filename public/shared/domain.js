(function attachHotelOperationsDomain(global) {
  const failedStatuses = new Set(['cancelled', 'refunded']);
  const numberValue = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const settlementMode = order => order?.settlementMode || order?.settlement_mode || 'agency_pay';
  const isCommissionOrder = order => settlementMode(order) === 'guest_pay_commission';
  const isFailedOrder = order => failedStatuses.has(String(order?.status || ''));
  const commissionReceived = order => numberValue(order?.commissionReceived ?? order?.commission_received);
  const commissionExpected = order => numberValue(order?.commissionExpected ?? order?.commission_expected);
  const directCost = order => numberValue(order?.directCost ?? order?.direct_cost);
  const commissionOutstanding = order => Math.max(0, commissionExpected(order) - commissionReceived(order));
  const customerPaymentStatus = order => {
    if (isCommissionOrder(order) || settlementMode(order) === 'no_funds') return 'not_applicable';
    return String(order?.customerPaymentStatus || order?.customer_payment_status || order?.paymentStatus || order?.payment_status || 'unknown');
  };
  const supplierPaymentStatus = order => {
    if (isCommissionOrder(order) || settlementMode(order) === 'no_funds') return 'not_required';
    return String(order?.supplierPaymentStatus || order?.supplier_payment_status || 'unknown');
  };
  const orderProfit = order => {
    if (isCommissionOrder(order)) return commissionReceived(order) - directCost(order);
    const override = order?.profitOverride ?? order?.profit_override;
    if (override !== null && override !== undefined && override !== '') return numberValue(override);
    return numberValue(order?.gmv) - numberValue(order?.cost);
  };
  const isReceivable = order => !isCommissionOrder(order) && !isFailedOrder(order) && ['unpaid', 'partial'].includes(customerPaymentStatus(order));
  const isPayable = order => !isCommissionOrder(order) && settlementMode(order) !== 'no_funds' && !isFailedOrder(order) && ['unpaid', 'partial'].includes(supplierPaymentStatus(order));
  const roomNights = order => order?.type === 'hotel' ? numberValue(order?.rooms || 1) * numberValue(order?.nights) : 0;
  function parseFinancialAmount(value, { allowZero = false, field = '金额' } = {}) {
    const raw = String(value ?? '').trim();
    if (!raw) return { ok: false, reason: 'empty', message: `请输入${field}` };
    if (raw.startsWith('-')) return { ok: false, reason: 'non_positive', message: `${field}必须大于 0，不能为负数` };
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
      return {
        ok: false,
        reason: 'invalid',
        message: `${field}必须是有效数字，且为普通十进制数，最多两位小数；不支持十六进制、科学计数法或超过两位小数`,
      };
    }
    const [whole, fraction = ''] = raw.split('.');
    const cents = Number(whole) * 100 + Number(`${fraction}00`.slice(0, 2));
    const numeric = cents / 100;
    if (!Number.isFinite(numeric) || !Number.isSafeInteger(cents)) {
      return { ok: false, reason: 'invalid', message: `${field}超出可处理范围` };
    }
    if (numeric === 0 && !allowZero) return { ok: false, reason: 'non_positive', message: `${field}必须大于 0，不能为 0` };
    return { ok: true, value: numeric, cents, text: raw };
  }
  const dateKeyInChina = (value = new Date()) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
    const get = type => parts.find(part => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  };
  const localDateKey = value => value instanceof Date
    ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
    : String(value || '').slice(0, 10);
  const textValue = value => String(value ?? '').trim();
  const moneyCents = value => Math.round(numberValue(value) * 100);
  const rawLegacyPaymentStatus = order => {
    const value = textValue(order?.paymentStatus ?? order?.payment_status ?? order?.customerPaymentStatus ?? order?.customer_payment_status);
    return value || 'unknown';
  };
  const rawCustomerPaymentStatus = order => {
    const value = textValue(order?.customerPaymentStatus ?? order?.customer_payment_status ?? order?.paymentStatus ?? order?.payment_status);
    return value || 'unknown';
  };
  const rawSupplierPaymentStatus = order => textValue(order?.supplierPaymentStatus ?? order?.supplier_payment_status) || 'unknown';
  const rawCommissionStatus = order => textValue(order?.commissionStatus ?? order?.commission_status) || 'none';
  const orderFinancialConsistencyError = order => {
    const mode = settlementMode(order);
    const customerStatus = rawCustomerPaymentStatus(order);
    const legacyStatus = rawLegacyPaymentStatus(order);
    const supplierStatus = rawSupplierPaymentStatus(order);
    const commissionStatusValue = rawCommissionStatus(order);
    const gmv = moneyCents(order?.gmv);
    const cost = moneyCents(order?.cost);
    const received = moneyCents(order?.received);
    const supplierPaid = moneyCents(order?.supplierPaid ?? order?.supplier_paid);
    const expected = moneyCents(order?.commissionExpected ?? order?.commission_expected);
    const commissionReceivedValue = moneyCents(order?.commissionReceived ?? order?.commission_received);
    const directCostValue = moneyCents(order?.directCost ?? order?.direct_cost);
    if (!['agency_pay', 'guest_pay_commission', 'no_funds'].includes(mode)) return `无效的结算模式：${mode}`;
    if (!['paid', 'partial', 'unpaid', 'refunded', 'not_applicable', 'unknown'].includes(customerStatus)) return `无效的客户收款状态：${customerStatus}`;
    if (!['paid', 'partial', 'unpaid', 'refunded', 'not_applicable', 'unknown'].includes(legacyStatus)) return `无效的旧付款状态字段：${legacyStatus}`;
    if (legacyStatus !== customerStatus) return '旧付款状态与客户收款状态必须一致';
    if (!['unknown', 'unpaid', 'partial', 'paid', 'not_required'].includes(supplierStatus)) return `无效的供应商付款状态：${supplierStatus}`;
    if (!['pending', 'partial', 'received', 'none'].includes(commissionStatusValue)) return `无效的佣金状态：${commissionStatusValue}`;
    if (gmv < 0 || cost < 0 || received < 0 || supplierPaid < 0 || expected < 0 || commissionReceivedValue < 0 || directCostValue < 0) return '财务金额不能为负数';
    if (supplierPaid > cost) return '供应商已付金额不能超过成本金额';
    if (mode === 'guest_pay_commission' || mode === 'no_funds') {
      if (customerStatus !== 'not_applicable') return '当前结算模式的客户收款状态必须为不适用';
      if (received !== 0) return '当前结算模式不能填写客户实收金额';
      if (cost !== 0) return '当前结算模式的成本金额必须为 0';
      if (supplierPaid !== 0 || supplierStatus !== 'not_required') return '当前结算模式不能登记供应商付款';
      if (mode === 'no_funds') {
        if (commissionStatusValue !== 'none' || expected !== 0 || commissionReceivedValue !== 0 || directCostValue !== 0) return '无需资金结算模式不能填写返佣或直接费用';
      } else {
        if (commissionReceivedValue > expected) return '返佣到账金额不能超过预计返佣，需先核对';
        if (commissionStatusValue === 'pending') {
          if (commissionReceivedValue !== 0) return '待返佣状态不能填写已收佣金';
        } else if (commissionStatusValue === 'partial') {
          if (!(expected > 0 && commissionReceivedValue > 0 && commissionReceivedValue < expected)) return '部分返佣状态要求预计返佣大于 0 且已收佣金大于 0、小于预计返佣';
        } else if (commissionStatusValue === 'received') {
          if (!(expected > 0 && commissionReceivedValue === expected)) return '已返佣状态要求预计返佣大于 0 且已收佣金等于预计返佣';
        } else if (commissionStatusValue === 'none') {
          if (expected !== 0 || commissionReceivedValue !== 0) return '无佣金状态不能填写预计返佣或已收佣金';
        }
      }
    } else {
      if (supplierStatus === 'not_required' && (cost !== 0 || supplierPaid !== 0)) return '有供应商成本时不能标记为无需付款';
      if (commissionStatusValue !== 'none' || expected !== 0 || commissionReceivedValue !== 0 || directCostValue !== 0) return '普通或无需资金结算模式不能填写返佣或直接费用';
    }
    if (customerStatus === 'unpaid' && received !== 0) return '未收款订单实收金额必须为 0';
    if (customerStatus === 'partial' && !(received > 0 && received < gmv)) return '部分收款订单实收金额必须大于 0 且小于应收金额';
    if (customerStatus === 'paid' && received !== gmv) return '已收款订单实收金额必须等于应收金额';
    if (customerStatus === 'refunded' && (received < 0 || received > gmv)) return '已退款订单实收金额不能超过应收金额';
    if (['not_applicable', 'unknown'].includes(customerStatus) && received !== 0) return '不适用或待核对的客户收款状态不能填写实收金额';
    if (supplierStatus === 'unpaid' && supplierPaid !== 0) return '未付款订单的供应商已付金额必须为 0';
    if (supplierStatus === 'partial' && !(supplierPaid > 0 && supplierPaid < cost)) return '部分付款的供应商已付金额必须大于 0 且小于成本金额';
    if (supplierStatus === 'paid' && supplierPaid !== cost) return '已付款的供应商已付金额必须等于成本金额';
    if (supplierStatus === 'not_required' && supplierPaid !== 0) return '无需付款时供应商已付金额必须为 0';
    if (supplierStatus === 'unknown' && supplierPaid !== 0) return '待核对的供应商付款状态不能填写已付金额';
    return '';
  };
  const orderFinancialFieldsChanged = (before, after) => {
    if (!before) return true;
    const snapshot = order => JSON.stringify([
      settlementMode(order),
      moneyCents(order?.gmv), moneyCents(order?.cost), moneyCents(order?.received),
      rawLegacyPaymentStatus(order), rawCustomerPaymentStatus(order),
      moneyCents(order?.supplierPaid ?? order?.supplier_paid), rawSupplierPaymentStatus(order),
      moneyCents(order?.commissionExpected ?? order?.commission_expected),
      moneyCents(order?.commissionReceived ?? order?.commission_received), rawCommissionStatus(order),
      textValue(order?.commissionReceivedDate ?? order?.commission_received_date),
      moneyCents(order?.directCost ?? order?.direct_cost),
      textValue(order?.profitOverride ?? order?.profit_override),
    ]);
    return snapshot(before) !== snapshot(after);
  };
  global.HotelOperationsDomain = { numberValue, settlementMode, isCommissionOrder, isFailedOrder, commissionReceived, commissionExpected, directCost, commissionOutstanding, customerPaymentStatus, supplierPaymentStatus, orderProfit, isReceivable, isPayable, roomNights, parseFinancialAmount, dateKeyInChina, localDateKey, orderFinancialConsistencyError, orderFinancialFieldsChanged };
})(globalThis);
