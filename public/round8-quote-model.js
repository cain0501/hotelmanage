(function (global) {
  'use strict';

  const CURRENCY_SYMBOLS = {
    CNY: '¥', RMB: '¥', USD: 'US$', HKD: 'HK$', JPY: 'JP¥', EUR: '€',
    GBP: '£', SGD: 'S$', THB: '฿', KRW: '₩', AUD: 'A$',
  };
  const BED_LABELS = {
    two_bedroom: '双卧', king: '大床', twin: '双床', double: '双人床', single: '单床',
  };
  const CANCEL_LABELS = {
    free_cancel: '免费取消', non_refundable: '不可退', conditional: '条件退改', unknown: '退改未返回',
  };
  const STATUS_LABELS = {
    ok: '有报价', not_found: '未匹配', needs_input: '缺条件', unavailable: '不可用',
    disabled: '已停用', error: '查询失败', not_applicable: '不适用', timeout: '超时',
  };
  const PRICE_BASIS_LABELS = {
    channel_reference: '渠道参考价', public_price: '公开价', perks_rate: '权益价',
    points_award: '积分估值', net_estimate: '净价待核', channel_net: '渠道净价',
    natural_language_reference: '自然语言参考',
  };
  const PROGRAM_LABELS = { marriott: '万豪', ihg: 'IHG', hyatt: '凯悦', hilton: '希尔顿' };
  const ROLE_LABELS = { cash: '现金', benefits: '权益', points: '积分', helper: '辅助核实' };
  // The browser must not trust a customer result that contains points simply
  // because a server response or old history says customer_pricing=true.
  // app.js sets this from the current, server-loaded profile role.
  let customerPointsAccess = false;
  function setCustomerPointsAccess(value) {
    customerPointsAccess = value === true;
  }
  const INTERNAL_CHANNEL_DISPLAY = {
    rollinggo: '道旅 RollingGo', trivago: 'Trivago', flybest: 'FlyBest', directrate: 'Directrate',
    ctrip: '携程问道', mytour: 'SVAMI / MyTour', kiwi: 'Kiwi', viator: 'Viator',
    '主渠道': '道旅 RollingGo', '奢隐主渠道': '道旅 RollingGo',
    '公开住宿价渠道一': 'Trivago', '海外公开价': 'Trivago',
    '权益价渠道二': 'FlyBest', '高端权益价': 'FlyBest',
    '权益价渠道一': 'SVAMI / MyTour',
    '积分渠道': 'Directrate', '独立授权渠道一': '携程问道',
  };
  const FLAG_LABELS = {
    tax_included_unknown: '税费未标明', inventory_unknown: '库存未确认',
    on_request_unknown: '确认状态未知', on_request: '需人工确认', is_sandbox: '沙盒价格',
  };
  const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  const text = value => String(value ?? '').trim();
  function channelLabelText(value, customer = false) {
    const label = text(value);
    if (customer) return label;
    return INTERNAL_CHANNEL_DISPLAY[label] || INTERNAL_CHANNEL_DISPLAY[label.toLowerCase()] || label;
  }
  const number = value => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const statusLabel = status => STATUS_LABELS[String(status || '')] || text(status) || '未查询';
  const roleLabel = role => ROLE_LABELS[String(role || '')] || text(role) || '渠道';
  const programLabel = program => PROGRAM_LABELS[String(program || '').toLowerCase()] || text(program) || '积分计划未返回';
  const bedLabel = offer => BED_LABELS[String(offer?.bed_class || '')] || '床型未确认';
  const cancellationLabel = offer => {
    const cls = String(offer?.cancellation_class || '');
    if (CANCEL_LABELS[cls]) return CANCEL_LABELS[cls];
    if (offer?.refundable === false) return '不可退';
    if (offer?.refundable === true) return '可退（细则未返回）';
    return '退改未返回';
  };
  const mealPlanLabel = value => {
    const raw = text(value);
    if (!raw) return '';
    const notes = (raw.match(/[（(][^）)]*[）)]/g) || []).join('');
    const base = raw.replace(/[（(][^）)]*[）)]/g, '').trim();
    // Breakfast wording changes with occupancy and room capacity, so display
    // the generic "含早" instead of asserting a fixed 1/2/4 count. Preserve
    // supplier caveats such as "（广告商标注）".
    if (/^(?:含)?(?:双早|单早|早餐|含早|含早餐)$/.test(base)) return `含早${notes}`;
    return raw;
  };
  const breakfastLabel = offer => {
    const count = offer?.breakfast_count;
    const mealPlan = mealPlanLabel(offer?.meal_plan);
    // A supplier can confirm breakfast without stating how many guests it
    // covers. That is "含早", not "餐食未返回"; keep the count unknown.
    if (count === null || count === undefined) {
      // The primary meal label is the generic "含早"; supplier notes such as
      // "（广告商标注）" remain in view.mealPlan for the detail block.
      return /^含早/.test(mealPlan) ? '含早' : (mealPlan || '餐食未返回');
    }
    const n = Number(count);
    if (!Number.isFinite(n) || n < 0) return mealPlan || '餐食未返回';
    if (n === 0) return '无早';
    return '含早';
  };
  const taxLabel = offer => offer?.tax_included === true ? '含税' : offer?.tax_included === false ? '未含税' : '税费未标明';
  const inventoryLabel = offer => {
    if (offer?.inventory_status === 'known') {
      const remaining = number(offer?.inventory_remaining);
      return remaining !== null ? `剩 ${numberFormat.format(remaining)} 间` : '库存已确认';
    }
    return '库存未确认';
  };
  const onRequestLabel = offer => offer?.is_on_request === true ? '需人工确认' : offer?.is_on_request === false ? '即时确认' : '确认状态未知';
  const priceBasisLabel = offer => PRICE_BASIS_LABELS[String(offer?.price_basis || '')] || text(offer?.price_basis);
  const flagLabel = value => FLAG_LABELS[String(value || '')] || text(value);

  function formatMoney(amount, currency) {
    const value = number(amount);
    if (value === null) return '—';
    const code = text(currency).toUpperCase();
    const symbol = CURRENCY_SYMBOLS[code] || '';
    const formatted = numberFormat.format(value);
    return symbol ? `${symbol}${formatted}` : code ? `${formatted} ${code}` : formatted;
  }
  function formatNumber(value) {
    const parsed = number(value);
    return parsed === null ? '—' : numberFormat.format(parsed);
  }
  function parseUtcDate(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  function formatDate(value) {
    const date = parseUtcDate(value);
    if (!date) return text(value) || '日期待确认';
    return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 ${WEEKDAYS[date.getUTCDay()]}`;
  }
  function computeNights(checkIn, checkOut) {
    const start = parseUtcDate(checkIn), end = parseUtcDate(checkOut);
    if (!start || !end) return 0;
    const nights = Math.round((end.getTime() - start.getTime()) / 86400000);
    return nights > 0 ? nights : 0;
  }
  function formatDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return text(value);
    return date.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).replace(/\//g, '-');
  }
  function hashString(value) {
    let hash = 2166136261;
    const input = String(value ?? '');
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }
  function safeImageUrl(value) {
    try {
      const url = new URL(text(value));
      if (url.protocol !== 'https:') return '';
      // The page CSP only allows these two image hosts. Other authorised
      // cover links would fail at render time, so fall back to the monogram
      // placeholder instead of leaving a broken image in the layout.
      if (!/(^|\.)image-cdn\.rollinggo\.(cn|ai)$/i.test(url.hostname)) return '';
      return url.toString();
    } catch { return ''; }
  }
  function sameText(left, right) {
    const a = text(left).toLowerCase().replace(/\s+/g, ' ');
    const b = text(right).toLowerCase().replace(/\s+/g, ' ');
    return !a || !b || a === b;
  }

  function isRound8Result(result) {
    if (!result || result.kind !== 'hotel_channel_comparison') return false;
    const rows = Array.isArray(result.rows) ? result.rows : [];
    return rows.some(row => row && typeof row.row_id === 'string' && row.row_id)
      || rows.some(row => (Array.isArray(row?.offers) ? row.offers : []).some(offer => offer && typeof offer.offer_id === 'string' && offer.offer_id))
      || Array.isArray(result.reference_groups);
  }

  function normalizeQuery(result) {
    const query = result?.query && typeof result.query === 'object' ? result.query : {};
    const checkIn = text(query.check_in), checkOut = text(query.check_out);
    const computed = computeNights(checkIn, checkOut);
    const rooms = Math.max(1, Number(query.rooms) || 1);
    const children = Math.max(0, Number(query.children) || 0);
    const childAges = Array.isArray(query.child_ages)
      ? query.child_ages.map(Number).filter(Number.isFinite).map(value => Math.round(value))
      : [];
    return {
      hotel_name: text(result?.hotel_name) || text(query.hotel_name) || '酒店待确认',
      hotel_name_en: text(query.hotel_name_en),
      city: text(query.city), country: text(query.country),
      check_in: checkIn, check_out: checkOut,
      nights: Math.max(1, Number(query.nights) || computed || 1),
      rooms, adults_per_room: Math.max(1, Number(query.adults_per_room ?? query.adults) || 1),
      children, child_ages: childAges,
      currency: text(query.currency || result?.currency).toUpperCase(),
      room_keyword: text(query.room_keyword),
      channels_mode: text(query.channels_mode),
      requested_channels: Array.isArray(query.requested_channels) ? query.requested_channels.slice() : [],
      exclude_channels: Array.isArray(query.excluded_channels) ? query.excluded_channels.slice()
        : Array.isArray(query.exclude_channels) ? query.exclude_channels.slice() : [],
      directrate_chain: text(query.directrate_chain),
      directrate_hotel_code: text(query.directrate_hotel_code),
    };
  }
  function hotelName(result) {
    const query = normalizeQuery(result);
    const verified = result?.planning?.hotel?.name;
    return text(verified) || query.hotel_name;
  }
  function hotelIdentity(result) {
    const query = normalizeQuery(result);
    const hotel = result?.planning?.hotel || {};
    return text(hotel.provider_hotel_id) || text(hotel.hotel_code) || text(result?.hotel_id)
      || `${query.hotel_name.toLowerCase()}|${query.city.toLowerCase()}`;
  }
  function hotelImageUrl(result) {
    const candidates = [
      result?.hotel_image_url, result?.hotel_cover_url, result?.image_url,
      result?.hotel_image?.url, result?.hotel?.image_url, result?.hotel?.cover_url,
      result?.hotel_profile?.image_url, result?.hotel_profile?.cover_url, result?.hotel_profile?.manual_cover,
      result?.planning?.hotel?.image_url, result?.planning?.hotel?.cover_url, result?.planning?.hotel?.manual_cover,
    ];
    for (const candidate of candidates) {
      const url = safeImageUrl(candidate);
      if (url) return url;
    }
    return '';
  }
  function resultScope(result, context = {}, index = 0) {
    const metadata = context?.metadata && typeof context.metadata === 'object' ? context.metadata : {};
    const explicit = text(metadata.round8_query?.request_id)
      || text(context?.requestId)
      || text(result?.request_id)
      || text(context?.messageId);
    let base = explicit;
    if (!base) {
      const query = normalizeQuery(result);
      const rowIds = (Array.isArray(result?.rows) ? result.rows : []).map(row => text(row?.row_id)).join(',');
      base = hashString(`${hotelIdentity(result)}|${query.check_in}|${query.check_out}|${query.rooms}|${result?.retrieved_at || ''}|${rowIds}`);
    }
    // The scope must stay stable from the first "establishing query" paint to
    // the saved final card. The request/message id plus the result index is
    // enough to keep each hotel unique; putting hotelIdentity here would make
    // the initial (query-less) live card use a different scope from the final
    // server snapshot, breaking provisional selections.
    return `r8:${base}:${index}`;
  }
  function queryFromResult(result, override = {}) {
    const query = normalizeQuery(result);
    const payload = {
      hotel_name: query.hotel_name, check_in: query.check_in, check_out: query.check_out,
      adults: query.adults_per_room, rooms: query.rooms, children: query.children,
      child_ages: query.child_ages, currency: query.currency || 'CNY',
    };
    if (query.hotel_name_en) payload.hotel_name_en = query.hotel_name_en;
    if (query.city) payload.city = query.city;
    if (query.country) payload.country = query.country;
    if (query.room_keyword) payload.room_keyword = query.room_keyword;
    if (query.exclude_channels.length) payload.exclude_channels = query.exclude_channels.slice();
    if (result?.customer_pricing !== true) {
      if (query.directrate_chain) payload.directrate_chain = query.directrate_chain;
      if (query.directrate_hotel_code) payload.directrate_hotel_code = query.directrate_hotel_code;
    }
    return { ...payload, ...(override || {}) };
  }

  function sanitizeCustomerOffer(offer) {
    if (!offer || typeof offer !== 'object') return null;
    const safe = {};
    const vipCustomerFields = [
      'points_per_night', 'points_total', 'cash_copay', 'cash_fees', 'points_program',
      'commission_estimate_percent', 'commission_pretax_total', 'commission_estimate',
      'commission_estimate_currency', 'commission_estimate_note',
      'commission_estimate_cny', 'commission_pretax_total_cny',
    ];
    const fields = [
      'offer_id', 'price_kind', 'currency', 'price_per_night', 'total_price',
      'price_per_room_per_night', 'price_all_rooms_per_night', 'total_is_estimate',
      'tax_included', 'room_name', 'bed_type', 'bed_class', 'meal_plan', 'breakfast_count',
      'cancel_policy', 'refundable', 'cancellation_class', 'inventory_status',
      'inventory_remaining', 'is_on_request', 'perks', 'price_note', 'hotel_name',
      'is_customer_price', 'reference_text',
      'exchange_rate_to_cny', 'price_per_night_cny', 'total_price_cny',
      'price_per_room_per_night_cny', 'price_all_rooms_per_night_cny',
      'points_per_night', 'points_total', 'cash_copay', 'cash_fees', 'points_program',
      'commission_estimate_percent', 'commission_pretax_total', 'commission_estimate',
      'commission_estimate_currency', 'commission_estimate_note',
      'commission_estimate_cny', 'commission_pretax_total_cny',
    ];
    for (const field of fields) {
      if (offer[field] !== undefined) safe[field] = field === 'perks' && Array.isArray(offer[field])
        ? offer[field].map(item => text(item)).filter(Boolean)
        : offer[field];
    }
    if (!customerPointsAccess) {
      for (const field of vipCustomerFields) delete safe[field];
    }
    if (safe.price_kind === 'points' && !customerPointsAccess) return null;
    return safe;
  }
  function sanitizeCustomerMatchSummary(summary) {
    if (!summary || typeof summary !== 'object') return undefined;
    const safe = {};
    for (const field of [
      'total_offers', 'matched_offers', 'returned_offers', 'room_type_count',
      'matched_room_type_count', 'returned_room_count', 'truncated', 'keyword',
      'keyword_matched', 'fallback_used', 'upstream_truncated',
      'page_size', 'first_page_visible',
    ]) {
      if (summary[field] !== undefined) safe[field] = summary[field];
    }
    return Object.keys(safe).length ? safe : undefined;
  }
  function sanitizeCustomerGroup(group) {
    if (!group || typeof group !== 'object') return null;
    const publicFlags = new Set(['tax_included_unknown', 'inventory_unknown', 'on_request_unknown', 'on_request']);
    const offers = (Array.isArray(group.offers) ? group.offers : []).map(offer => {
      if (!offer || typeof offer !== 'object') return null;
      const safe = {
        offer_id: offer.offer_id, row_id: offer.row_id, channel_label: offer.channel_label,
        price_per_night: offer.price_per_night, total_price: offer.total_price,
        price_per_room_per_night: offer.price_per_room_per_night,
        price_all_rooms_per_night: offer.price_all_rooms_per_night,
        room_name: offer.room_name, bed_type: offer.bed_type, meal_plan: offer.meal_plan,
        cancel_policy: offer.cancel_policy, tax_included: offer.tax_included,
        inventory_status: offer.inventory_status,
        flags: Array.isArray(offer.flags) ? offer.flags.filter(flag => publicFlags.has(flag)) : [],
      };
      return safe;
    }).filter(Boolean);
    return {
      is_reference: true,
      not_strict_lowest: true,
      basis: text(group.basis),
      currency: group.currency,
      lowest_price_per_night: number(group.lowest_price_per_night),
      lowest_total_price: number(group.lowest_total_price),
      offers,
    };
  }
  function sanitizeResultForAudience(result) {
    if (!result || result.customer_pricing !== true) return result;
    const query = normalizeQuery(result);
    const copy = {
      kind: 'hotel_channel_comparison',
      query: {
        hotel_name: query.hotel_name, city: query.city, country: query.country,
        check_in: query.check_in, check_out: query.check_out, nights: query.nights,
        rooms: query.rooms, adults_per_room: query.adults_per_room, children: query.children,
        child_ages: query.child_ages, currency: query.currency, room_keyword: query.room_keyword || null,
      },
      retrieved_at: result.retrieved_at,
      ...(text(result.trace_id) ? { trace_id: text(result.trace_id) } : {}),
      rows: (Array.isArray(result.rows) ? result.rows : []).map(row => {
        const rawOffers = Array.isArray(row?.offers) ? row.offers : [];
        // Do not leave an empty points row behind for an ordinary account:
        // failedRows() would otherwise render its label as an unavailable
        // channel, leaking "积分兑换" from old VIP history after downgrade.
        if (!customerPointsAccess && rawOffers.length && rawOffers.every(offer => offer?.price_kind === 'points')) return null;
        return {
          row_id: row?.row_id, channel_label: text(row?.channel_label),
          status: row?.status || 'ok', message: text(row?.message), retrieved_at: row?.retrieved_at,
          offers: rawOffers.map(sanitizeCustomerOffer).filter(Boolean),
          ...(sanitizeCustomerMatchSummary(row?.match_summary) ? { match_summary: sanitizeCustomerMatchSummary(row?.match_summary) } : {}),
        };
      }).filter(Boolean),
      comparable_groups: (Array.isArray(result.comparable_groups) ? result.comparable_groups : []).map(sanitizeCustomerGroup).filter(Boolean),
      reference_groups: (Array.isArray(result.reference_groups) ? result.reference_groups : []).map(sanitizeCustomerGroup).filter(Boolean),
      customer_pricing: true, customer_sanitized: true, read_only: result.read_only !== false,
      notes: Array.isArray(result.notes) ? result.notes.map(item => text(item)).filter(Boolean) : [],
      ...(result.currency_conversion && typeof result.currency_conversion === 'object'
        ? { currency_conversion: JSON.parse(JSON.stringify(result.currency_conversion)) } : {}),
    };
    return copy;
  }

  function offerView(row, offer, result, rowIndex = 0, offerIndex = 0) {
    const query = normalizeQuery(result);
    const currency = text(offer?.currency || query.currency).toUpperCase();
    const perRoomNight = number(offer?.price_per_room_per_night ?? offer?.price_per_night);
    const total = number(offer?.total_price);
    const perRoomNightCny = number(offer?.price_per_room_per_night_cny ?? offer?.price_per_night_cny);
    const totalCny = number(offer?.total_price_cny);
    const points = number(offer?.points_total);
    const pointsPerNight = number(offer?.points_per_night);
    const pointsProgram = text(offer?.points_program);
    const pointsCopay = number(offer?.cash_copay ?? offer?.points_copay);
    const pointsFees = number(offer?.cash_fees ?? offer?.points_fees);
    const isPoints = offer?.price_kind === 'points';
    const internal = result?.customer_pricing !== true;
    const channelLabel = text(row?.channel_label || row?.channel_id);
    const hasCustomerCommission = !internal && (
      offer?.commission_estimate !== undefined
      || offer?.commission_estimate_percent !== undefined
      || Boolean(text(offer?.commission_estimate_note))
    );
    const customerCommission = hasCustomerCommission ? {
      commissionEstimate: number(offer?.commission_estimate),
      commissionEstimateCurrency: text(offer?.commission_estimate_currency || currency),
      commissionEstimatePercent: number(offer?.commission_estimate_percent),
      commissionPretaxTotal: number(offer?.commission_pretax_total),
      commissionPretaxTotalCny: number(offer?.commission_pretax_total_cny),
      commissionEstimateNote: text(offer?.commission_estimate_note),
      commissionKnown: false,
      commissionAmount: null,
      commissionEstimateCny: number(offer?.commission_estimate_cny),
      commissionAmountCny: null,
      commissionRatePercent: number(offer?.commission_estimate_percent),
    } : null;
    return {
      id: text(offer?.offer_id),
      rowId: text(row?.row_id),
      rowIndex, offerIndex,
      channelLabel: internal ? channelLabelText(channelLabel, false) : channelLabel,
      channelId: internal ? text(row?.channel_id) : '',
      rowStatus: text(row?.status || 'ok'),
      rowMessage: text(row?.message),
      rowRetrievedAt: text(row?.retrieved_at),
      rowStale: row?.stale === true,
      rowStaleNotice: text(row?.stale_notice),
      latencyMs: internal ? number(row?.latency_ms) : null,
      priceKind: text(offer?.price_kind || 'cash'),
      isPoints, isReferenceText: offer?.price_kind === 'reference_text',
      currency,
      perRoomNight, total, points, pointsPerNight,
      pointsProgram, pointsCopay, pointsFees,
      priceAllRoomsPerNight: number(offer?.price_all_rooms_per_night),
      perRoomNightCny, totalCny,
      priceAllRoomsPerNightCny: number(offer?.price_all_rooms_per_night_cny),
      exchangeRateToCny: number(offer?.exchange_rate_to_cny),
      totalIsEstimate: offer?.total_is_estimate === true,
      roomName: text(offer?.room_name) || '房型未返回',
      ratePlanName: internal ? text(offer?.rate_plan_name) : '',
      bedClass: text(offer?.bed_class) || 'unknown',
      bedType: text(offer?.bed_type),
      bedLabel: bedLabel(offer),
      breakfastCount: offer?.breakfast_count === null || offer?.breakfast_count === undefined ? null : number(offer?.breakfast_count),
      breakfastLabel: breakfastLabel(offer),
      mealPlan: mealPlanLabel(offer?.meal_plan),
      cancellationClass: text(offer?.cancellation_class) || 'unknown',
      cancellationLabel: cancellationLabel(offer),
      cancelPolicy: text(offer?.cancel_policy),
      taxIncluded: offer?.tax_included === true ? true : offer?.tax_included === false ? false : null,
      taxLabel: taxLabel(offer),
      inventoryStatus: text(offer?.inventory_status) || 'unknown',
      inventoryRemaining: number(offer?.inventory_remaining),
      inventoryLabel: inventoryLabel(offer),
      isOnRequest: typeof offer?.is_on_request === 'boolean' ? offer.is_on_request : null,
      onRequestLabel: onRequestLabel(offer),
      perks: Array.isArray(offer?.perks) ? offer.perks.map(item => text(item)).filter(Boolean) : [],
      priceNote: text(offer?.price_note),
      referenceText: text(offer?.reference_text),
      isSandbox: internal && offer?.is_sandbox === true,
      priceBasis: internal ? text(offer?.price_basis) : '',
      priceBasisLabel: internal ? priceBasisLabel(offer) : '',
      internal: internal ? {
        commissionEstimate: number(offer?.commission_estimate),
        commissionEstimateCurrency: text(offer?.commission_estimate_currency || currency),
        commissionEstimatePercent: number(offer?.commission_estimate_percent),
        commissionPretaxTotal: number(offer?.commission_pretax_total),
        commissionPretaxTotalCny: number(offer?.commission_pretax_total_cny),
        commissionEstimateNote: text(offer?.commission_estimate_note),
        commissionKnown: offer?.commission_known === true,
        commissionAmount: number(offer?.commission_amount),
        commissionEstimateCny: number(offer?.commission_estimate_cny),
        commissionAmountCny: number(offer?.commission_amount_cny),
        commissionRatePercent: number(offer?.commission_rate_percent),
        pointsCashTotal: number(offer?.points_cash_total ?? offer?.lowest_cash),
        pointsCashCurrency: text(offer?.points_cash_currency || offer?.lowest_cash_currency || currency),
        pointsCopay: number(offer?.points_copay ?? offer?.cash_copay),
        pointsFees: number(offer?.points_fees),
        pointsValuePer10k: number(offer?.points_value_per_10k),
        pointsValueCurrency: text(offer?.points_value_currency || currency),
        pointsBenchmarkPer10k: number(offer?.points_benchmark_per_10k),
        pointsBenchmarkCurrency: text(offer?.points_benchmark_currency || currency),
        pointsAdvantage: typeof offer?.points_advantage === 'boolean' ? offer.points_advantage : null,
        pointsProgram: text(offer?.points_program),
        pointsValueBasis: text(offer?.points_value_basis),
        awardType: text(offer?.award_type),
        centsPerPoint: number(offer?.cents_per_point),
        isCustomerPrice: offer?.is_customer_price === true,
      } : null,
      customerCommission,
    };
  }

  function rowOffers(result) {
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    const offers = [];
    rows.forEach((row, rowIndex) => {
      (Array.isArray(row?.offers) ? row.offers : []).forEach((offer, offerIndex) => {
        offers.push({
          row, offer, rowIndex, offerIndex,
          view: offerView(row, offer, result, rowIndex, offerIndex),
        });
      });
    });
    return offers;
  }

  function strictLowestIds(result) {
    const ids = new Set();
    for (const group of Array.isArray(result?.comparable_groups) ? result.comparable_groups : []) {
      const offers = Array.isArray(group?.offers) ? group.offers : [];
      const lowestTotal = number(group?.lowest_total_price);
      const lowestNight = number(group?.lowest_price_per_night);
      for (const offer of offers) {
        if (!offer?.offer_id) continue;
        const total = number(offer.total_price), night = number(offer.price_per_room_per_night ?? offer.price_per_night);
        if ((lowestTotal !== null && total !== null && Math.abs(total - lowestTotal) < 0.005)
          || (lowestTotal === null && lowestNight !== null && night !== null && Math.abs(night - lowestNight) < 0.005)) {
          ids.add(offer.offer_id);
        }
      }
    }
    return ids;
  }

  function roomGroupKey(view) {
    return `${view.roomName.toLowerCase()}|${view.bedClass}|${view.bedType.toLowerCase()}`;
  }
  function groupOffers(result) {
    const all = rowOffers(result);
    const cash = all.filter(item => !item.view.isPoints);
    const groups = new Map();
    for (const item of cash) {
      const key = roomGroupKey(item.view);
      if (!groups.has(key)) groups.set(key, {
        key, roomName: item.view.roomName, bedClass: item.view.bedClass,
        bedType: item.view.bedType, bedLabel: item.view.bedLabel,
        items: [], order: groups.size,
      });
      groups.get(key).items.push(item);
    }
    const output = [...groups.values()].map(group => {
      const representatives = [];
      const combinations = new Map();
      for (const item of group.items) {
        const combo = `${item.view.channelId || item.view.channelLabel}|${item.view.breakfastCount ?? 'unknown'}|${item.view.cancellationClass}|${item.view.priceKind}`;
        const existing = combinations.get(combo);
        const priceKey = number(item.view.total) ?? Number.POSITIVE_INFINITY;
        const existingPrice = existing ? (number(existing.view.total) ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
        if (!existing || priceKey < existingPrice) combinations.set(combo, item);
      }
      const representativeIds = new Set([...combinations.values()].map(item => item.view.id));
      const sortedRepresentatives = group.items.filter(item => representativeIds.has(item.view.id))
        .sort((a, b) => (a.rowIndex - b.rowIndex) || (a.offerIndex - b.offerIndex));
      const sortedExtras = group.items.filter(item => !representativeIds.has(item.view.id))
        .sort((a, b) => (a.rowIndex - b.rowIndex) || (a.offerIndex - b.offerIndex));
      return { ...group, representatives: sortedRepresentatives, extras: sortedExtras, allItems: group.items };
    });
    return output;
  }

  function pointsOffers(result) {
    if (!result) return [];
    return rowOffers(result).filter(item => item.view.isPoints);
  }
  function failedRows(result) {
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    return rows.filter(row => {
      const offers = Array.isArray(row?.offers) ? row.offers : [];
      if (offers.some(offer => offer?.price_kind === 'points')) return false;
      if (String(row?.channel_label || '') === '积分渠道') return false;
      return row?.status !== 'ok' || !offers.length;
    });
  }
  function activeChannels(result) {
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    const seen = new Set();
    return rows.filter(row => {
      const key = text(row?.row_id) || text(row?.channel_label);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  function referenceOffers(result) {
    const groups = Array.isArray(result?.reference_groups) ? result.reference_groups : [];
    return groups.flatMap(group => Array.isArray(group?.offers) ? group.offers : []);
  }
  function offerMatchesFilters(view, filters = {}) {
    // The legacy 'double' filter id now means "含早": any breakfast inclusion,
    // regardless of how many guests the room sleeps. 'none' covers explicit
    // no-breakfast labels as well as a zero count.
    const meal = filters.meal === 'none' ? 'none' : filters.meal === 'double' ? 'double' : 'all';
    if (meal === 'none' && !(view.breakfastCount === 0 || /^(?:无早|不含早)/.test(view.breakfastLabel || ''))) return false;
    if (meal === 'double' && !(view.breakfastCount > 0 || /含早|早餐|breakfast/i.test(view.breakfastLabel || ''))) return false;
    if (filters.freeCancel === true && view.cancellationClass !== 'free_cancel') return false;
    if (filters.bed && filters.bed !== 'all' && view.bedClass !== filters.bed) return false;
    return true;
  }
  function filterGroups(groups, filters = {}) {
    return groups.map(group => ({
      ...group,
      representatives: group.representatives.filter(item => offerMatchesFilters(item.view, filters)),
      extras: group.extras.filter(item => offerMatchesFilters(item.view, filters)),
      allItems: group.allItems.filter(item => offerMatchesFilters(item.view, filters)),
    })).filter(group => group.allItems.length > 0);
  }
  function availableBedClasses(result) {
    const classes = new Set();
    for (const item of rowOffers(result)) {
      if (!item.view.isPoints && BED_LABELS[item.view.bedClass]) classes.add(item.view.bedClass);
    }
    return [...classes];
  }

  function offerSignature(itemOrRow, maybeOffer) {
    let row, offer;
    if (itemOrRow && itemOrRow.view) { row = itemOrRow.row; offer = itemOrRow.offer; }
    else { row = itemOrRow; offer = maybeOffer; }
    const view = offerView(row, offer, { query: {}, customer_pricing: false });
    return [
      view.id, view.currency, view.total, view.perRoomNight, view.priceAllRoomsPerNight,
      view.breakfastCount, view.cancellationClass, view.bedClass,
      view.isSandbox ? 'sandbox' : 'live', view.rowRetrievedAt,
    ].join('|');
  }

  function quoteForOffer(result, offer) {
    if (!result || result.customer_pricing === true) return { ok: false, reason: '对客视图不提供内部报价操作' };
    if (!offer || offer.price_kind === 'points') return { ok: false, reason: '积分方案不能生成现金客户报价' };
    if (offer.is_sandbox === true) return { ok: false, reason: '沙盒价格不能生成客户报价' };
    const quote = (Array.isArray(result.customer_quotes) ? result.customer_quotes : [])
      .find(item => item && item.offer_id === offer.offer_id);
    if (!quote) return { ok: false, reason: '该方案缺少服务端客户报价引用，不能预览客户报价' };
    if (quote.price_locked !== true) return { ok: false, reason: '该方案尚未由服务端锁定对客价格，请重新查价' };
    const total = number(quote.customer_total_price);
    if (total === null || total <= 0) return { ok: false, reason: '该方案缺少有效的服务端对客总价' };
    const query = normalizeQuery(result);
    if (quote.currency && offer.currency && text(quote.currency).toUpperCase() !== text(offer.currency).toUpperCase()) {
      return { ok: false, reason: '客户报价币种与当前方案不一致，请重新查价' };
    }
    if (quote.check_in && query.check_in && quote.check_in !== query.check_in) return { ok: false, reason: '客户报价入住日期与当前查询不一致' };
    if (quote.check_out && query.check_out && quote.check_out !== query.check_out) return { ok: false, reason: '客户报价离店日期与当前查询不一致' };
    if (quote.rooms != null && Number(quote.rooms) !== query.rooms) return { ok: false, reason: '客户报价间数与当前查询不一致' };
    if (quote.nights != null && Number(quote.nights) !== query.nights) return { ok: false, reason: '客户报价晚数与当前查询不一致' };
    if (quote.room_name && offer.room_name && !sameText(quote.room_name, offer.room_name)) return { ok: false, reason: '客户报价房型与当前方案不一致' };
    if (quote.hotel_name && query.hotel_name && !sameText(quote.hotel_name, query.hotel_name)) return { ok: false, reason: '客户报价酒店与当前查询不一致' };
    return { ok: true, quote };
  }

  function referenceSummary(result) {
    const groups = Array.isArray(result?.reference_groups) ? result.reference_groups : [];
    const group = groups.find(item => Array.isArray(item?.offers) && item.offers.length);
    if (!group) return '';
    const offers = [...group.offers].sort((a, b) => (number(a.total_price) ?? Infinity) - (number(b.total_price) ?? Infinity));
    const lowest = offers[0];
    const lowestPrice = number(group.lowest_total_price) ?? number(lowest?.total_price);
    const label = text(lowest?.channel_label || lowest?.channel_id);
    if (lowestPrice === null) return '';
    const extras = [];
    if (Array.isArray(lowest?.flags)) {
      for (const flag of lowest.flags) {
        if (flag === 'tax_included_unknown') extras.push('税费未标明');
        else if (flag === 'inventory_unknown') extras.push('库存未确认');
        else if (flag === 'on_request_unknown') extras.push('确认状态未知');
        else if (flag === 'on_request') extras.push('需人工确认');
      }
    }
    return `同条件参考比较：${label || '该渠道'} 全程 ${formatMoney(lowestPrice, group.currency || lowest?.currency)}${extras.length ? `（${extras.join('、')}）` : ''}；仅作参考，不是严格最低价。`;
  }

  /**
   * Compact, audience-safe snapshot of the latest visible comparison for the
   * conversation model. The server rebuilds the same allow-list; this copy
   * keeps the chat request small and never includes booking links, images or
   * internal customer_quotes. `display_order` follows the price table's
   * channel -> room -> offer order.
   */
  function buildRecentTravelContext(input) {
    if (!isRound8Result(input)) return null;
    const customer = input.customer_pricing === true;
    const rawQuery = input.query && typeof input.query === 'object' ? input.query : {};
    const query = {};
    for (const field of ['hotel_name', 'hotel_name_en', 'city', 'country', 'check_in', 'check_out', 'currency', 'room_keyword']) {
      const value = text(rawQuery[field]);
      if (value) query[field] = value;
    }
    for (const field of ['nights', 'rooms', 'adults_per_room', 'children']) {
      const value = number(rawQuery[field]);
      if (value !== null) query[field] = value;
    }
    if (Array.isArray(rawQuery.child_ages)) query.child_ages = rawQuery.child_ages.map(Number).filter(Number.isFinite);
    if (Array.isArray(rawQuery.excluded_channels)) query.excluded_channels = rawQuery.excluded_channels.map(text).filter(Boolean);
    if (!customer) {
      for (const field of ['channels_mode', 'directrate_chain', 'directrate_hotel_code', 'hotel_code']) {
        const value = text(rawQuery[field]);
        if (value) query[field] = value;
      }
      if (Array.isArray(rawQuery.requested_channels)) query.requested_channels = rawQuery.requested_channels.map(text).filter(Boolean);
    }

    const offerFields = [
      'offer_id', 'price_kind', 'currency', 'price_per_night', 'total_price',
      'price_per_room_per_night', 'price_all_rooms_per_night', 'total_is_estimate', 'tax_included',
      'room_name', 'meal_plan', 'breakfast_count', 'cancel_policy', 'refundable', 'cancellation_class',
      'cancel_deadline', 'inventory_status', 'inventory_remaining', 'is_on_request', 'price_note', 'reference_text',
      'exchange_rate_to_cny', 'price_per_night_cny', 'total_price_cny',
      'price_per_room_per_night_cny', 'price_all_rooms_per_night_cny',
    ];
    const internalExtras = [
      'rate_plan_name', 'bed_type', 'bed_class', 'price_basis', 'is_sandbox', 'commission_known',
      'commission_estimate_percent', 'commission_pretax_total', 'commission_estimate', 'commission_estimate_currency',
      'commission_estimate_note', 'commission_amount', 'commission_currency', 'commission_rate_percent',
      'commission_basis', 'net_total', 'net_known', 'points_per_night', 'points_total', 'cash_copay', 'award_type',
      'cents_per_point', 'lowest_cash', 'lowest_cash_currency', 'points_value_per_10k', 'points_value_currency',
      'points_benchmark_per_10k', 'points_benchmark_currency', 'points_advantage', 'points_cash_total',
      'points_cash_currency', 'points_copay', 'points_fees', 'points_program', 'points_value_basis',
      'commission_amount_cny', 'commission_estimate_cny', 'commission_pretax_total_cny',
    ];
    const safeCustomerPointsFields = [
      'points_per_night', 'points_total', 'cash_copay', 'cash_fees', 'points_program',
      'commission_estimate_percent', 'commission_pretax_total', 'commission_estimate',
      'commission_estimate_currency', 'commission_estimate_note',
      'commission_estimate_cny', 'commission_pretax_total_cny',
    ];
    const fields = customer
      ? [...offerFields, ...(customerPointsAccess ? safeCustomerPointsFields : [])]
      : [...offerFields, ...internalExtras];
    const offers = rows => (Array.isArray(rows) ? rows : []).map(offer => {
      const output = {};
      for (const field of fields) {
        const value = offer?.[field];
        if (value === undefined || value === null) continue;
        if (field === 'reference_text' || field === 'price_note' || field === 'commission_estimate_note') {
          const short = text(value).slice(0, 500);
          if (short) output[field] = short;
        } else if (Array.isArray(value)) {
          output[field] = value.map(item => text(item)).filter(Boolean).slice(0, 10);
        } else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
          output[field] = typeof value === 'string' ? value.slice(0, 240) : value;
        }
      }
      if (Array.isArray(offer?.perks)) output.perks = offer.perks.map(item => text(item)).filter(Boolean).slice(0, 10);
      return output;
    });
    const rows = (Array.isArray(input.rows) ? input.rows : []).slice(0, 16).map(row => ({
      row_id: text(row?.row_id),
      ...(!customer && text(row?.channel_id) ? { channel_id: text(row.channel_id) } : {}),
      channel_label: text(row?.channel_label),
      status: text(row?.status || 'ok'),
      message: text(row?.message).slice(0, 400),
      retrieved_at: text(row?.retrieved_at),
      ...(!customer && row?.cache_hit === true ? { cache_hit: true } : {}),
      offers: offers(row?.offers),
    }));

    const displayOrder = [];
    let globalIndex = 0;
    for (const row of Array.isArray(input.rows) ? input.rows : []) {
      const items = rowOffers(input).filter(item => item.row === row);
      if (!items.length) continue;
      const rooms = [];
      const roomMap = new Map();
      for (const item of items) {
        const room = roomGroupKey(item.view);
        if (!roomMap.has(room)) {
          const entry = { key: room, items: [] };
          roomMap.set(room, entry);
          rooms.push(entry);
        }
        roomMap.get(room).items.push(item);
      }
      let channelVisibleIndex = 0;
      rooms.forEach((room, roomIndex) => {
        const visible = roomIndex < 3;
        for (const item of room.items) {
          globalIndex += 1;
          if (visible) channelVisibleIndex += 1;
          displayOrder.push({
            offer_id: item.view.id,
            channel_label: item.view.channelLabel,
            room_name: item.view.roomName,
            ...(!customer ? { bed_type: item.view.bedType } : {}),
            room_index: roomIndex,
            visible_without_expand: visible,
            display_index: globalIndex,
            ...(visible ? { channel_visible_index: channelVisibleIndex } : {}),
          });
        }
      });
    }

    const output = {
      version: 1,
      audience: customer ? 'customer' : 'internal',
      retrieved_at: text(input.retrieved_at),
      query,
      rows,
      display_order: displayOrder,
    };
    if (Array.isArray(input.rows) && input.rows.length > 16) output.truncated = true;
    return output;
  }

  /**
   * Merge one refreshed channel back into the previously visible result.
   * Other channels and their timestamps stay untouched. A failed refresh keeps
   * the old successful row and marks it stale instead of dropping it.
   */
  function mergeChannelRefreshResult(original, refreshed, channelId, label, failureMessage = '') {
    const copy = JSON.parse(JSON.stringify(original));
    const incoming = (Array.isArray(refreshed?.rows) ? refreshed.rows : []).find(row => String(row?.channel_id || '') === String(channelId));
    const oldIndex = (copy.rows || []).findIndex(row => String(row?.channel_id || '') === String(channelId));
    const oldRow = oldIndex >= 0 ? copy.rows[oldIndex] : null;
    const success = Boolean(incoming && incoming.status === 'ok' && Array.isArray(incoming.offers) && incoming.offers.length);
    let outcome = 'failed';
    const reason = String(failureMessage || incoming?.message || '该渠道本次未返回有效报价').slice(0, 240);
    if (success) {
      const row = JSON.parse(JSON.stringify(incoming));
      delete row.stale;
      delete row.stale_notice;
      if (oldIndex >= 0) copy.rows[oldIndex] = row;
      else copy.rows.push(row);
      outcome = 'updated';
    } else if (oldRow && Array.isArray(oldRow.offers) && oldRow.offers.length) {
      oldRow.stale = true;
      oldRow.stale_notice = `本次刷新失败：${reason}；保留上次成功结果。`;
      outcome = 'stale';
    } else if (incoming) {
      const row = JSON.parse(JSON.stringify(incoming));
      delete row.stale;
      delete row.stale_notice;
      if (oldIndex >= 0) copy.rows[oldIndex] = row;
      else copy.rows.push(row);
    } else if (oldRow) {
      oldRow.status = 'error';
      oldRow.message = reason;
      oldRow.offers = [];
    }
    copy.comparable_groups = [];
    copy.reference_groups = [];
    const offerIds = new Set((copy.rows || []).flatMap(row => (Array.isArray(row?.offers) ? row.offers : []).map(offer => String(offer?.offer_id || ''))).filter(Boolean));
    if (Array.isArray(copy.customer_quotes)) {
      copy.customer_quotes = copy.customer_quotes.filter(quote => !quote?.offer_id || offerIds.has(String(quote.offer_id)));
    }
    const times = (copy.rows || []).map(row => String(row?.retrieved_at || '')).filter(Boolean).sort();
    if (times.length) copy.retrieved_at = times[times.length - 1];
    copy.notes = Array.isArray(copy.notes) ? copy.notes.slice() : [];
    const note = success
      ? `单渠道刷新：仅重新查询「${label}」，其余渠道保留上次结果；跨渠道最低价分组已重置。`
      : outcome === 'stale'
        ? `单渠道刷新失败：保留「${label}」上次成功结果并标记为旧价；其它渠道未改动。`
        : `单渠道刷新失败：${label} 未返回有效报价；其它渠道结果保留。`;
    if (!copy.notes.includes(note)) copy.notes.push(note);
    if (copy.planning && success) copy.planning.cache = { hits: [], misses: [channelId] };
    return { result: copy, outcome, reason };
  }

  function parseQuoteHints(value) {
    const input = text(value);
    const hints = {};
    const isoDate = match => `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
    const dateCandidates = [
      ...[...input.matchAll(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/g)].map(match => ({
        index: match.index, end: match.index + match[0].length, value: isoDate(match),
      })),
      ...[...input.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)].map(match => ({
        index: match.index, end: match.index + match[0].length, value: isoDate(match),
      })),
    ].sort((left, right) => left.index - right.index);
    const monthDay = [...input.matchAll(/(\d{1,2})月(\d{1,2})日/g)].map(match => ({
      index: match.index, end: match.index + match[0].length,
      month: Number(match[1]), day: Number(match[2]),
    }));
    let checkInEnd = 0;
    if (dateCandidates.length >= 2) {
      hints.check_in = dateCandidates[0].value;
      hints.check_out = dateCandidates[1].value;
    } else if (dateCandidates.length === 1) {
      hints.check_in = dateCandidates[0].value;
      checkInEnd = dateCandidates[0].end;
    }
    if (!hints.check_in && monthDay.length) {
      const year = new Date().getFullYear();
      hints.check_in = `${year}-${String(monthDay[0].month).padStart(2, '0')}-${String(monthDay[0].day).padStart(2, '0')}`;
      if (monthDay.length >= 2) hints.check_out = `${year}-${String(monthDay[1].month).padStart(2, '0')}-${String(monthDay[1].day).padStart(2, '0')}`;
    }
    if (hints.check_in && !hints.check_out && monthDay.length) {
      const year = hints.check_in.slice(0, 4);
      const next = monthDay.find(item => item.index >= checkInEnd && item.index > 0);
      if (next) {
        const candidate = `${year}-${String(next.month).padStart(2, '0')}-${String(next.day).padStart(2, '0')}`;
        if (candidate > hints.check_in) hints.check_out = candidate;
      }
    }
    const rooms = input.match(/(\d+)\s*间/); if (rooms) hints.rooms = Number(rooms[1]);
    const adults = input.match(/(\d+)\s*(?:位|个|人)?\s*成人/); if (adults) hints.adults = Number(adults[1]);
    const children = input.match(/(\d+)\s*(?:位|个|名)?\s*儿童/); if (children) hints.children = Number(children[1]);
    const ages = input.match(/儿童[^0-9]{0,8}((?:\d{1,2}\s*[、,，和及]\s*)+\d{1,2})\s*岁/);
    if (ages) hints.child_ages = ages[1].split(/[、,，和及]/).map(Number).filter(Number.isFinite);
    for (const keyword of ['双卧', '双床', '大床', '双人床']) {
      if (input.includes(keyword)) { hints.room_keyword = keyword; break; }
    }
    const wordCount = input.match(/([^\s，,。；;]{2,30}?)\s*(?:酒店|饭店|宾馆)/);
    if (wordCount) {
      const cleaned = wordCount[1]
        .replace(/^(?:请|麻烦|帮我)+/, '')
        .replace(/^(?:查询|查一下|查|比较|找|看看|看)/, '');
      if (cleaned.length >= 2) hints.hotel = cleaned;
    }
    return hints;
  }

  global.Round8QuoteModel = {
    BED_LABELS, CANCEL_LABELS, STATUS_LABELS, PRICE_BASIS_LABELS, PROGRAM_LABELS, ROLE_LABELS, FLAG_LABELS,
    channelLabelText, setCustomerPointsAccess,
    text, number, formatMoney, formatNumber, formatDate, formatDateTime, computeNights, hashString,
    safeImageUrl, isRound8Result, normalizeQuery, hotelName, hotelIdentity, hotelImageUrl, resultScope,
    queryFromResult, sanitizeResultForAudience, offerView, rowOffers, strictLowestIds, groupOffers,
    pointsOffers, failedRows, activeChannels, referenceOffers, offerMatchesFilters, filterGroups,
    availableBedClasses, offerSignature, quoteForOffer, referenceSummary, parseQuoteHints,
    buildRecentTravelContext,
    mergeChannelRefreshResult,
    statusLabel, roleLabel, programLabel, bedLabel, breakfastLabel, taxLabel, cancellationLabel,
    inventoryLabel, onRequestLabel, priceBasisLabel, flagLabel,
  };
  // app.js loads first and keeps the current profile in a global lexical
  // binding. Prime the access flag for the initial render as well; later
  // profile refreshes call setCustomerPointsAccess explicitly.
  try {
    if (typeof currentProfile !== 'undefined') setCustomerPointsAccess(currentProfile?.role === 'vip');
  } catch {
    // Keep the fail-closed default (points hidden) in standalone test contexts.
  }
})(typeof window !== 'undefined' ? window : globalThis);
