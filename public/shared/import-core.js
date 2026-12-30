(function attachHotelOperationsImport(global) {
  const domain = global.HotelOperationsDomain;
  if (!domain) throw new Error('运营规则模块未加载');
  const IMPORT_COLUMN_ALIASES = {
    order: ['下单日期'],
    service: ['入住日期/飞行日期', '入住日期', '出发日期'],
    location: ['城市', '出发地/目的地', '航线'],
    supplier: ['酒店/机票', '酒店', '航司'],
    product: ['房型', '航班'],
    count: ['晚数/张数', '晚数', '张数'],
    confirmation: ['确认号/票号', '确认号', '票号'],
    traveler: ['入住人/乘机人', '入住人', '乘机人'],
    cost: ['成本金额', '成本'],
    booker: ['预订人', '预定人'],
    invoice: ['发票', '开票公司', '开票信息'],
    payment: ['付款状态', '收款状态'],
    paymentPlatform: ['付款平台', '支付平台', '付款渠道', '支付渠道'],
    received: ['实收金额', '已收金额', '实际收款金额', '实际收款'],
    gmv: ['收款金额', 'GMV', '售价'],
    profit: ['利润'],
  };
  const normalizeHeader = value => String(value ?? '').replace(/[\s\u3000]/g, '').toLowerCase();

  function findImportHeader(matrix) {
    const rows = Array.isArray(matrix) ? matrix : [];
    for (let headerRow = 0; headerRow < Math.min(rows.length, 30); headerRow += 1) {
      const headers = Array.isArray(rows[headerRow]) ? rows[headerRow] : [];
      const columns = {};
      Object.entries(IMPORT_COLUMN_ALIASES).forEach(([key, names]) => {
        const wanted = names.map(normalizeHeader);
        columns[key] = headers.findIndex(header => wanted.includes(normalizeHeader(header)));
      });
      const recognized = Object.values(columns).filter(index => index >= 0).length;
      if (columns.order >= 0 && columns.supplier >= 0 && columns.gmv >= 0 && recognized >= 6) {
        return { headerRow, headers, columns };
      }
    }
    return null;
  }

  const excelNumber = value => {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  };

  function localDateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function excelDate(value) {
    if (value === null || value === undefined || value === '') return '';
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : localDateKey(value);
    if (typeof value === 'number' && Number.isFinite(value)) {
      const wholeDays = Math.floor(value);
      const date = new Date(Date.UTC(1899, 11, 30) + wholeDays * 86400000);
      if (Number.isNaN(date.getTime())) return '';
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? '' : localDateKey(parsed);
  }

  // Exact whitelist only. Substring matching incorrectly treated phrases such
  // as "未结清", "是否已收待核对" and "已收待确认" as fully paid.
  const IMPORT_PAYMENT_STATUS_ALIASES = {
    paid: ['已收', '已收款', '已付', '已付款', '已付清', '已支付', '已到账', '已结清', '结清', '全额已收', '全款已收', '已收全款', '收清', '已收清', 'paid'],
    partial: ['部分收款', '部分已收', '部分已付', '部分付款', '部分支付', '部分', 'partial'],
    unpaid: ['未收', '未收款', '未付', '未付款', '未支付', '待收', '待收款', '待付', '待付款', 'unpaid', 'notpaid'],
    refunded: ['已退款', '退款', '已退', 'refund', 'refunded'],
    not_applicable: ['不适用', '无需收款', '无需付款', '无需支付', '无需', 'notapplicable', 'notrequired'],
    unknown: ['待核对', '待确认', '待核实', '未结清', '未结算', '是否已收待核对', '已收待核对', '已收待确认', '是否已收待确认', '是否已收', '收款待核对', '收款待确认', '未知', 'unknown'],
  };
  const normalizePaymentStatus = value => String(value ?? '')
    .replace(/[\s\u3000_\-]/g, '')
    .replace(/[，,。.;；:：、\/\\()（）\[\]【】]/g, '')
    .toLowerCase();
  const IMPORT_PAYMENT_STATUS_MAP = new Map(
    Object.entries(IMPORT_PAYMENT_STATUS_ALIASES)
      .flatMap(([status, aliases]) => aliases.map(alias => [normalizePaymentStatus(alias), status])),
  );

  function parseImportPaymentStatus(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return { status: 'unknown', recognized: false, raw };
    const status = IMPORT_PAYMENT_STATUS_MAP.get(normalizePaymentStatus(raw));
    if (status) return { status, recognized: true, raw };
    return { status: 'unknown', recognized: false, raw };
  }

  function parseReceivedInput(rawReceived) {
    const hasReceived = rawReceived !== null && rawReceived !== undefined && String(rawReceived).trim() !== '';
    if (!hasReceived) return { hasReceived: false, value: null, text: '', issue: '' };
    const text = String(rawReceived).trim();
    const parsed = domain.parseFinancialAmount(rawReceived, { allowZero: true, field: '实收金额' });
    if (parsed.ok) return { hasReceived: true, value: parsed.value, text, issue: '' };
    const issue = text.startsWith('-')
      ? '实收金额不能为负数'
      : `实收金额无效：“${text}”；必须为普通十进制数，最多两位小数`;
    return { hasReceived: true, value: null, text, issue };
  }

  function resolveImportPayment(rawStatus, rawReceived, gmv) {
    const parsed = parseImportPaymentStatus(rawStatus);
    const issues = [];
    const receivedInput = parseReceivedInput(rawReceived);
    if (receivedInput.issue) issues.push(receivedInput.issue);
    const explicitReceived = receivedInput.value;
    const hasReceived = receivedInput.hasReceived;
    const rawReceivedText = receivedInput.text;
    const gmvNumber = Number(gmv);
    const preserveAmount = hasReceived && rawReceivedText ? `；原始实收金额“${rawReceivedText}”已保留待核对，不自动入账` : '';
    const finish = (paymentStatus, received, conflict = false) => ({
      paymentStatus,
      received,
      issues,
      rawStatus: parsed.raw,
      rawReceived: rawReceivedText,
      conflict,
    });
    if (!parsed.recognized) {
      issues.push(parsed.raw ? `付款状态无法识别：“${parsed.raw}”，未确认收款情况${preserveAmount}` : `付款状态为空，未确认收款情况${preserveAmount}`);
      return finish('unknown', 0);
    }
    if (parsed.status === 'unknown') {
      const unresolvedConflict = explicitReceived !== null && explicitReceived > 0 && gmvNumber > 0 && explicitReceived >= gmvNumber;
      issues.push(`付款状态为“${parsed.raw}”，需核对实际收款（状态待核对）${unresolvedConflict ? '；状态未确认与实收金额已达全额存在矛盾' : ''}${preserveAmount}`);
      return finish('unknown', 0, unresolvedConflict);
    }
    if (parsed.status === 'refunded') {
      issues.push(`付款状态为退款，需补录退款金额、日期和唯一操作标识，不能直接按导入结果入账${preserveAmount}`);
      return finish('refunded', 0);
    }
    if (parsed.status === 'not_applicable') {
      if (receivedInput.issue) return finish('unknown', 0);
      if (explicitReceived !== null && explicitReceived !== 0) {
        issues.push(`付款状态“${parsed.raw}”与实收金额 ${rawReceivedText} 元矛盾：标注无需收款但实收金额大于 0。已标记待核对，原始值已保留，不自动确认入账`);
        return finish('unknown', 0, true);
      }
      return finish('not_applicable', 0);
    }
    if (!(gmvNumber > 0)) {
      if (gmvNumber === 0) issues.push('收款金额为 0，需确认是否无需收款');
      return finish('unknown', 0);
    }
    if (receivedInput.issue) return finish('unknown', 0);
    if (parsed.status === 'paid') {
      if (!hasReceived) return finish('paid', gmvNumber);
      if (explicitReceived === gmvNumber) return finish('paid', gmvNumber);
      const reason = explicitReceived < gmvNumber ? '付款状态表示已收全款，但实收金额不足' : '实收金额大于收款金额';
      issues.push(`付款状态“${parsed.raw}”与实收金额 ${rawReceivedText} 元矛盾（收款金额 ${gmvNumber} 元）：${reason}。已标记待核对，原始值已保留，不自动确认入账`);
      return finish('unknown', 0, true);
    }
    if (parsed.status === 'partial') {
      if (!hasReceived) {
        issues.push('部分收款缺少实际收款金额，请补录');
        return finish('partial', 0);
      }
      if (explicitReceived > 0 && explicitReceived < gmvNumber) return finish('partial', explicitReceived);
      const reason = explicitReceived === 0 ? '付款状态表示部分收款，但实收金额为 0' : '付款状态表示部分收款，但实收金额已达到或超过收款金额';
      issues.push(`付款状态“${parsed.raw}”与实收金额 ${rawReceivedText} 元矛盾（收款金额 ${gmvNumber} 元）：${reason}。已标记待核对，原始值已保留，不自动确认入账`);
      return finish('unknown', 0, true);
    }
    if (parsed.status === 'unpaid') {
      if (!hasReceived || explicitReceived === 0) return finish('unpaid', 0);
      issues.push(`付款状态“${parsed.raw}”与实收金额 ${rawReceivedText} 元矛盾（收款金额 ${gmvNumber} 元）：付款状态表示未收款，但实收金额大于 0。已标记待核对，原始值已保留，不自动确认入账`);
      return finish('unknown', 0, true);
    }
    issues.push(`付款状态“${parsed.raw}”需核对实际收款${preserveAmount}`);
    return finish('unknown', 0);
  }

  function parseImportFinancialCell(raw, field) {
    const empty = raw === null || raw === undefined || String(raw).trim() === '';
    if (empty) return { empty: true, valid: true, value: 0, issue: '' };
    const text = String(raw).trim();
    const parsed = domain.parseFinancialAmount(raw, { allowZero: true, field });
    if (parsed.ok) return { empty: false, valid: true, value: parsed.value, issue: '' };
    if (parsed.reason === 'non_positive' && text.startsWith('-')) {
      return { empty: false, valid: false, value: 0, issue: `${field}为负数，需核对` };
    }
    return { empty: false, valid: false, value: 0, issue: `${field}无效：“${text}”；必须为普通十进制数，最多两位小数` };
  }

  function mapExcelRow(row, options = {}) {
    const values = Array.isArray(row) ? row : [];
    const sourceRow = Number.isInteger(options.sourceRow) ? options.sourceRow : null;
    const source = values.map(value => String(value ?? '')).join(' ');
    const type = /机票|航班|airways?|airlines?|flight/i.test(source) ? 'flight' : 'hotel';
    const rawGmv = values[14];
    const rawCost = values[8];
    const rawProfit = values[15];
    const rawInvoice = String(values[10] ?? '').trim();
    const rawPaymentPlatform = String(values[12] ?? '').trim();
    const gmvCell = parseImportFinancialCell(rawGmv, '收款金额');
    const costCell = parseImportFinancialCell(rawCost, '成本金额');
    const profitCell = parseImportFinancialCell(rawProfit, '利润');
    const gmv = gmvCell.value;
    const cost = costCell.value;
    const count = excelNumber(values[5]);
    const payment = resolveImportPayment(values[11], values[13], gmv);
    const issues = [];
    if (!values[0]) issues.push('缺少下单日期');
    if (!values[1]) issues.push('缺少业务日期');
    if (!values[3]) issues.push('缺少供应商');
    if (costCell.empty) issues.push('缺少成本金额');
    if (gmvCell.empty) issues.push('缺少收款金额');
    if (String(values[3] || '').trim() === '发票') issues.push('需要核对业务类型');
    if (gmvCell.issue) issues.push(gmvCell.issue);
    if (costCell.issue) issues.push(costCell.issue);
    if (profitCell.issue) issues.push(profitCell.issue);
    issues.push(...payment.issues);
    return {
      type,
      customer: String(values[7] ?? '').replace(/\s+/g, ' ').trim() || '待补客户',
      booker: String(values[9] ?? '').trim(),
      orderDate: excelDate(values[0]),
      serviceDate: excelDate(values[1]),
      location: String(values[2] ?? '').trim(),
      supplier: String(values[3] ?? '').trim() || '待确认',
      product: String(values[4] ?? '').trim(),
      confirmation: String(values[6] ?? '').trim(),
      rooms: type === 'hotel' ? 1 : 0,
      nights: type === 'hotel' ? count : 0,
      tickets: type === 'flight' ? count : 0,
      gmv,
      cost,
      received: payment.received,
      paymentStatus: payment.paymentStatus,
      rawPaymentStatus: payment.rawStatus,
      rawReceived: payment.rawReceived,
      paymentStatusConflict: payment.conflict,
      paymentPlatform: rawPaymentPlatform,
      invoiceStatus: rawInvoice ? 'issued' : 'unissued',
      invoiceCompany: rawInvoice,
      profitOverride: profitCell.empty ? null : (profitCell.valid ? profitCell.value : null),
      status: type === 'hotel' ? 'confirmed' : 'ticketed',
      issues,
      sourceRow,
    };
  }

  function extractImportOrders(matrix, header) {
    const rows = Array.isArray(matrix) ? matrix : [];
    const columns = header?.columns || {};
    const cell = (row, key) => columns[key] >= 0 ? row[columns[key]] : null;
    const imported = [];
    for (let rowIndex = (header?.headerRow ?? -1) + 1; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      if (!Array.isArray(row) || !row.some(value => value !== null && value !== '')) continue;
      const order = mapExcelRow([
        cell(row, 'order'), cell(row, 'service'), cell(row, 'location'), cell(row, 'supplier'),
        cell(row, 'product'), cell(row, 'count'), cell(row, 'confirmation'), cell(row, 'traveler'),
        cell(row, 'cost'), cell(row, 'booker'), cell(row, 'invoice'), cell(row, 'payment'),
        cell(row, 'paymentPlatform'), cell(row, 'received'), cell(row, 'gmv'), cell(row, 'profit'),
      ], { sourceRow: rowIndex + 1 });
      if (order.orderDate || order.serviceDate || order.supplier !== '待确认' || order.gmv !== 0) imported.push(order);
    }
    return imported;
  }

  function importOrderIdentity({ userId, batchId, sheetName, sourceRow } = {}) {
    return [userId || '', batchId || '', String(sheetName || '').trim(), sourceRow].join('|');
  }

  function importDisplayCode(batchId, sourceRow) {
    const batch = String(batchId || '');
    if (!batch) return '';
    return `IMP-${batch.slice(0, 8)}-${String(sourceRow).padStart(5, '0')}`;
  }

  function importRowBlockReason(order) {
    if (!order) return '无效订单行';
    if (order.paymentStatusConflict) return '付款状态与实收金额矛盾';
    if (order.paymentStatus === 'unknown') return '付款状态待核对';
    if (order.paymentStatus === 'refunded') return '退款需专门的财务流程';
    if (!['paid', 'partial', 'unpaid', 'not_applicable'].includes(order.paymentStatus)) return '付款状态不受支持';
    const received = Number(order.received || 0);
    const gmv = Number(order.gmv || 0);
    if (received > 0 && !['paid', 'partial'].includes(order.paymentStatus)) return '实收金额与付款状态不一致';
    if (order.paymentStatus === 'paid' && (received !== gmv || gmv <= 0)) return '已收款状态与实收金额不一致';
    if (order.paymentStatus === 'partial' && !(received > 0 && received < gmv)) return '部分收款缺少或超出实际金额';
    if (order.paymentStatus === 'unpaid' && received !== 0) return '未收款状态与实收金额不一致';
    if (order.paymentStatus === 'not_applicable' && received !== 0) return '无需收款状态与实收金额不一致';
    return '';
  }

  function newImportOrderId() {
    const id = global.crypto?.randomUUID?.();
    if (!id) throw new Error('当前浏览器无法生成订单 UUID');
    return id;
  }

  function planImportBatch({ candidates = [], batch, existingOrders = [], idGenerator } = {}) {
    if (!batch?.id) throw new Error('缺少导入批次 ID');
    const batchId = String(batch.id);
    const ownerId = String(batch.user_id ?? batch.userId ?? '');
    const sheetName = String(batch.sheet_name ?? batch.sheetName ?? '').trim();
    // Same user + batch + worksheet + source row means a retry of the same
    // import round. A deliberate re-import after revert must use a new batch id.
    const existingForBatch = new Map();
    for (const order of existingOrders) {
      if (String(order.importBatchId ?? order.import_batch_id ?? '') !== batchId) continue;
      if (ownerId && order.userId && String(order.userId) !== ownerId) continue;
      if (order.importSheetName && String(order.importSheetName).trim() !== sheetName) continue;
      if (order.sourceRow === null || order.sourceRow === undefined) continue;
      existingForBatch.set(importOrderIdentity({
        userId: ownerId || order.userId,
        batchId,
        sheetName,
        sourceRow: order.sourceRow,
      }), order);
    }
    const existingIds = new Set(existingOrders.map(order => String(order.id)));
    const seenRows = new Set();
    const newOrders = [];
    const retries = [];
    const conflicts = [];
    const nextId = typeof idGenerator === 'function' ? idGenerator : newImportOrderId;
    for (const candidate of candidates) {
      const sourceRow = candidate?.sourceRow;
      if (!Number.isInteger(sourceRow)) {
        conflicts.push({ reason: 'invalid_source_row', candidate });
        continue;
      }
      if (seenRows.has(sourceRow)) {
        conflicts.push({ reason: 'duplicate_source_row', sourceRow, candidate });
        continue;
      }
      seenRows.add(sourceRow);
      const existing = existingForBatch.get(importOrderIdentity({ userId: ownerId, batchId, sheetName, sourceRow }));
      if (existing) {
        retries.push({ sourceRow, existingOrderId: existing.id, candidate });
        continue;
      }
      const id = String(nextId());
      if (existingIds.has(id)) {
        conflicts.push({ reason: 'primary_key_conflict', sourceRow, id, candidate });
        continue;
      }
      existingIds.add(id);
      newOrders.push({
        ...candidate,
        id,
        orderCode: importDisplayCode(batchId, sourceRow),
        importBatchId: batchId,
        importSheetName: sheetName,
        sourceRow,
      });
    }
    return { newOrders, retries, conflicts };
  }

  global.HotelOperationsImport = {
    IMPORT_COLUMN_ALIASES,
    findImportHeader,
    extractImportOrders,
    mapExcelRow,
    resolveImportPayment,
    parseImportPaymentStatus,
    IMPORT_PAYMENT_STATUS_ALIASES,
    excelDate,
    excelNumber,
    importOrderIdentity,
    importDisplayCode,
    importRowBlockReason,
    planImportBatch,
  };
})(globalThis);
