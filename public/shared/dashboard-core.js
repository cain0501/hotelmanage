(function attachHotelOperationsDashboardCore(global) {
  'use strict';

  // 工作台只做纯计算：北京时间、日期口径、订单、其它收入以及业务规则都由调用方显式传入。
  // 本模块不读取页面、网络、本地缓存或全局订单列表，也不修改传入的数组和记录。
  const REQUIRED_RULE_NAMES = [
    'profit',
    'isFailedOrder',
    'isCommissionOrder',
    'commissionOutstanding',
    'directCost',
    'isReceivable',
    'isPayable',
    'supplierPaid',
    'otherIncomeNet',
  ];

  function createDashboardCore({ today, business = {}, dateField = 'orderDate' } = {}) {
    if (typeof today !== 'function' && !today) throw new Error('工作台计算缺少北京时间');
    const rules = {};
    for (const name of REQUIRED_RULE_NAMES) {
      if (typeof business[name] !== 'function') throw new Error(`工作台计算缺少业务规则：${name}`);
      rules[name] = business[name];
    }
    const todayKey = () => {
      const value = typeof today === 'function' ? today() : today;
      const key = String(value || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new Error('工作台计算的北京时间必须为 YYYY-MM-DD');
      return key;
    };
    const asNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0;

    function dashboardDateValue(order, field = dateField) {
      return String(order?.[field] || order?.orderDate || order?.serviceDate || '');
    }

    function periodWindow(period, month) {
      if (period === 'all') return null;
      const key = period === 'current' ? todayKey().slice(0, 7) : month || todayKey().slice(0, 7);
      const [year, monthNumber] = String(key).split('-').map(Number);
      if (!year || !monthNumber) return null;
      const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
      return { start: `${key}-01`, end: `${key}-${String(lastDay).padStart(2, '0')}`, month: key };
    }

    function previousWindow(window) {
      if (!window) return null;
      const [year, monthNumber] = String(window.month).split('-').map(Number);
      const previousDate = new Date(Date.UTC(year, monthNumber - 2, 1));
      const previousKey = `${previousDate.getUTCFullYear()}-${String(previousDate.getUTCMonth() + 1).padStart(2, '0')}`;
      return periodWindow('custom', previousKey);
    }

    function ordersForWindow({ orders = [], window = null, dateField: field = dateField } = {}) {
      if (!Array.isArray(orders)) throw new Error('工作台订单输入必须为数组');
      const active = orders.filter(order => !rules.isFailedOrder(order));
      return window
        ? active.filter(order => {
          const date = dashboardDateValue(order, field);
          return date >= window.start && date <= window.end;
        })
        : active;
    }

    function incomesForWindow({ incomes = [], window = null } = {}) {
      if (!Array.isArray(incomes)) throw new Error('工作台其它收入输入必须为数组');
      return window
        ? incomes.filter(item => {
          const date = String(item.date || '');
          return date >= window.start && date <= window.end;
        })
        : incomes.slice();
    }

    function receivableOrdersForWindow({ orders = [], window = null, dateField: field = dateField } = {}) {
      return ordersForWindow({ orders, window, dateField: field }).filter(order => rules.isReceivable(order));
    }

    function dashboardSnapshot({ orders = [], incomes = [], window = null, dateField: field = dateField } = {}) {
      const orderData = ordersForWindow({ orders, window, dateField: field });
      const incomeData = incomesForWindow({ incomes, window });
      const orderProfit = orderData.reduce((sum, order) => sum + rules.profit(order), 0);
      const otherNet = incomeData.reduce((sum, item) => sum + rules.otherIncomeNet(item), 0);
      const receivableOrders = orderData.filter(order => rules.isReceivable(order));
      const payableOrders = orderData.filter(order => rules.isPayable(order));
      const payable = payableOrders.reduce((sum, order) => sum + Math.max(0, Number(order.cost || 0) - rules.supplierPaid(order)), 0);
      const commissionOrders = orderData.filter(order => rules.isCommissionOrder(order));
      const commission = commissionOrders.reduce((sum, order) => sum + rules.commissionOutstanding(order), 0);
      const supplierCost = orderData.filter(order => !rules.isCommissionOrder(order)).reduce((sum, order) => sum + Number(order.cost || 0), 0);
      const directCostAmount = commissionOrders.reduce((sum, order) => sum + rules.directCost(order), 0);
      const orderRevenue = orderProfit + supplierCost + directCostAmount;
      return {
        orders: orderData,
        incomes: incomeData,
        orderProfit,
        otherNet,
        net: orderProfit + otherNet,
        receivable: receivableOrders.reduce((sum, order) => sum + Math.max(0, Number(order.gmv || 0) - Number(order.received || 0)), 0),
        receivableOrders,
        payable,
        payableOrders,
        commission,
        commissionOrders,
        orderRevenue,
        supplierCost,
        directCost: directCostAmount,
      };
    }

    function periodDelta({ current, previous, inverse = false, hasPeriod = true } = {}) {
      if (!hasPeriod || previous === null || previous === undefined) return { text: '—', className: '' };
      if (current === 0 && previous === 0) return { text: '—', className: '' };
      if (previous === 0) return { text: '↑ 新增', className: inverse ? 'is-bad' : 'is-good' };
      const change = (asNumber(current) - asNumber(previous)) / Math.abs(asNumber(previous));
      const direction = change >= 0 ? '↑' : '↓';
      const good = inverse ? change <= 0 : change >= 0;
      return { text: `${direction} ${Math.abs(change * 100).toFixed(1)}%`, className: good ? 'is-good' : 'is-bad' };
    }

    return Object.freeze({
      dashboardDateValue,
      periodWindow,
      previousWindow,
      ordersForWindow,
      incomesForWindow,
      receivableOrdersForWindow,
      dashboardSnapshot,
      periodDelta,
    });
  }

  global.HotelOperationsDashboardCore = Object.freeze({ createDashboardCore });
})(globalThis);
