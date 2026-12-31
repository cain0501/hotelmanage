/**
 * Generate the first batch of sanitized Round 8 protocol samples.
 *
 * These are synthetic UI/protocol fixtures, not supplier data. They are kept
 * deliberately deterministic so Codex can develop the event stream and cards
 * without waiting for the complete backend implementation.
 *
 * Run: node scripts/round8-generate-fixtures.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'tests/fixtures/round8');

const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const at = (ms) => new Date(Date.UTC(2027, 0, 1, 0, 0, 0, ms)).toISOString();
const CUSTOMER_LABEL = {
  rollinggo: '奢隐',
  trivago: '海外公开价',
  skiplagged: '公开住宿价渠道二',
  flybest: '高端权益价',
  liteapi: '海外优惠价',
  ctrip: '携程问道',
};
const INTERNAL_LABEL = {
  rollinggo: '奢隐主渠道',
  trivago: '公开住宿价渠道一',
  skiplagged: '公开住宿价渠道二',
  flybest: '权益价渠道二',
  liteapi: '净价渠道',
  directrate: '积分渠道',
  ctrip: '独立授权渠道一',
  mytour: '权益价渠道一',
  kiwi: '机票渠道',
  viator: '活动渠道',
};
const ROLE = {
  rollinggo: 'cash', trivago: 'cash', skiplagged: 'cash', liteapi: 'cash',
  flybest: 'benefits', directrate: 'points', mytour: 'helper', ctrip: 'cash', kiwi: 'cash', viator: 'cash',
};
const INTERNAL_NOTES = [
  '只读参考价：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。',
  '内部净价、公开零售价、渠道参考价、含权益售价和积分价值分别标明，不混排为同口径最低价。',
  '只有“可直接比较的条件组”里酒店、日期、人数/间数、币种、价格口径、房型、床型、早餐份数、税费、权益及取消扣款条件完全一致时才比较最低价。',
  '沙盒、无房、库存未确认、需人工确认、关键条件未知和非现金估值不进入最低价；显式指定的渠道仍保留说明行，不会静默省略。',
];
const CUSTOMER_NOTES = [
  '只读参考价：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。',
  '不同渠道的房型、早餐份数、税费、权益和取消条件可能不同；只有同一条件组内的报价才可直接比较，其余不得宣称最低。',
  '对客报价最终以奢隐确认为准；库存未确认或需人工确认时会明确提示。',
];
const REFERENCE_BASIS = '同酒店、同日期与入住条件；房型/床型可对应、早餐份数相同、取消大类一致、同币种、同一价格口径。仅作参考比较，不是严格最低价。';

const baseQuery = (overrides = {}) => ({
  hotel_name: 'Rosewood Guangzhou',
  city: 'Guangzhou',
  country: 'CN',
  check_in: '2027-03-15',
  check_out: '2027-03-17',
  nights: 2,
  rooms: 1,
  adults_per_room: 2,
  children: 0,
  child_ages: [],
  currency: 'CNY',
  room_keyword: null,
  channels_mode: 'default',
  requested_channels: [],
  ...overrides,
});

const hotel = (overrides = {}) => ({
  name: 'Rosewood Guangzhou',
  city: 'Guangzhou',
  provider_hotel_id: 'rgz-001',
  chain_code: 'MC',
  hotel_code: '12345',
  sabre_code: 'MC 12345',
  loyalty_program: '',
  points_eligibility: 'not_applicable',
  perks_eligibility: 'confirmed',
  eligibility_verified_at: at(0),
  profile_verified_at: at(0),
  profile_source: 'hotel_profile',
  ...overrides,
});

const plan = ({ mode = 'default', requested = [], selected, helpers = [], skipped = [], hotelProfile }) => ({
  mode,
  requested_channels: requested,
  hotel: hotelProfile,
  selected,
  helpers,
  skipped,
});
const selection = (channelId, selectionName) => ({
  channel_id: channelId,
  channel_label: INTERNAL_LABEL[channelId],
  role: ROLE[channelId],
  selection: selectionName,
});
const customerPlan = (selected) => ({
  mode: 'default',
  selected: selected.map(item => ({ channel_label: CUSTOMER_LABEL[item.channel_id], role: item.role })),
});

const internalOffer = ({
  id, channelId, total, nights, rooms, room = 'Deluxe King Room', bed = '1 King Bed', bedClass = 'king',
  meal = 'Breakfast for 2', breakfastCount = 2, cancel = 'Free cancellation until 2027-03-13 18:00 (hotel local time)',
  cancelClass = 'free_cancel', refundable = true, tax = null, priceKind = 'cash', priceBasis = 'channel_reference',
  priceNote = '只读参考价，最终以确认单为准。', inventory = 'unknown', isOnRequest = null,
  isSandbox = false, totalIsEstimate = false, perks, commission, points, hotelName = 'Rosewood Guangzhou',
}) => {
  const hasPrice = typeof total === 'number' && Number.isFinite(total);
  const roomNight = hasPrice ? roundMoney(total / nights / rooms) : undefined;
  const allRoomsNight = hasPrice ? roundMoney(total / nights) : undefined;
  return {
    offer_id: id,
    price_kind: priceKind,
    currency: 'CNY',
    price_basis: priceBasis,
    ...(hasPrice ? {
      price_per_night: roomNight,
      total_price: total,
      price_per_room_per_night: roomNight,
      price_all_rooms_per_night: allRoomsNight,
    } : {}),
    total_is_estimate: totalIsEstimate,
    tax_included: tax,
    room_name: room,
    bed_type: bed,
    bed_class: bedClass,
    meal_plan: meal,
    breakfast_count: breakfastCount,
    cancel_policy: cancel,
    refundable,
    cancellation_class: cancelClass,
    perks,
    inventory_status: inventory,
    inventory_remaining: inventory === 'known' ? rooms : null,
    is_on_request: isOnRequest,
    is_sandbox: isSandbox,
    price_note: priceNote,
    hotel_name: hotelName,
    ...(commission || {}),
    ...(points || {}),
  };
};

const flyBestCommission = (pretax) => pretax === undefined ? {
  commission_estimate_percent: 8,
  commission_estimate_note: '按税前房费 × 8% 预估，待核税前房费',
} : {
  commission_estimate_percent: 8,
  commission_pretax_total: pretax,
  commission_estimate: roundMoney(pretax * 0.08),
  commission_estimate_currency: 'CNY',
  commission_estimate_note: `预计佣金按全程税前房费 CNY ${pretax.toLocaleString('en-US')} × 8% 预估，不是平台承诺或已到账。`,
};

const pointsFields = {
  points_per_night: 26750,
  points_total: 53500,
  cash_copay: 0,
  award_type: 'standard',
  cents_per_point: 0.0332,
  lowest_cash: 1776.2,
  lowest_cash_currency: 'CNY',
  points_value_per_10k: 332,
  points_value_currency: 'CNY',
  points_benchmark_per_10k: 400,
  points_benchmark_currency: 'CNY',
  points_advantage: false,
  points_cash_total: 1776.2,
  points_cash_currency: 'CNY',
  points_copay: 0,
  points_fees: 0,
  points_program: 'marriott',
  points_value_basis: 'same_condition_cash_minus_copay_and_fees',
};

const flybestBase = {
  channelId: 'flybest', priceKind: 'perks', priceBasis: 'perks_rate', totalIsEstimate: false,
  priceNote: 'FlyBest 权益价，只查价不在该渠道下单；权益与取消条款以供应商返回为准。',
  // The supplier returned no tax basis in this synthetic sample.
  tax: null,
  cancel: 'Free cancellation before 2027-03-14 18:00',
  cancelClass: 'free_cancel',
  refundable: true,
};

const internalRowsRosewood = [
  {
    channel_id: 'rollinggo', label: INTERNAL_LABEL.rollinggo, status: 'ok', message: '', latency_ms: 2500,
    offers: [
      internalOffer({
        id: 'offer_rollinggo_nobf', channelId: 'rollinggo', total: 4100, nights: 2, rooms: 1,
        priceBasis: 'channel_reference', totalIsEstimate: true, tax: null,
        meal: 'Room only', breakfastCount: 0, cancel: 'Non-refundable', cancelClass: 'non_refundable',
        refundable: false, priceNote: '只读券前参考价，不是锁定价；后台券后可能略低。未返回库存余量时库存未确认。',
      }),
      internalOffer({
        id: 'offer_rollinggo_bf', channelId: 'rollinggo', total: 4600, nights: 2, rooms: 1,
        priceBasis: 'channel_reference', totalIsEstimate: true, tax: null,
        priceNote: '只读券前参考价，不是锁定价；后台券后可能略低。未返回库存余量时库存未确认。',
      }),
    ],
  },
  {
    channel_id: 'trivago', label: INTERNAL_LABEL.trivago, status: 'ok', message: '', latency_ms: 1200,
    offers: [
      internalOffer({
        id: 'offer_trivago_demo', channelId: 'trivago', total: 4300, nights: 2, rooms: 1,
        priceBasis: 'public_price', priceKind: 'cash', tax: false,
        cancel: 'Free cancellation until 2027-03-13 18:00', cancelClass: 'free_cancel', refundable: true,
        priceNote: '公开住宿价只读参考；税费口径由广告商返回，最终以广告商页面为准。',
      }),
    ],
  },
  {
    channel_id: 'skiplagged', label: INTERNAL_LABEL.skiplagged, status: 'ok', message: '', latency_ms: 1800,
    offers: [
      internalOffer({
        id: 'offer_skiplagged_demo', channelId: 'skiplagged', total: 4250, nights: 2, rooms: 1,
        priceBasis: 'public_price', tax: null,
        cancel: 'Free cancellation until 2027-03-13 18:00', cancelClass: 'free_cancel', refundable: true,
        priceNote: 'Skiplagged 酒店公开价只读参考；税费与库存可能未返回。',
      }),
    ],
  },
  {
    channel_id: 'flybest', label: INTERNAL_LABEL.flybest, status: 'ok', message: '', latency_ms: 3200,
    offers: [
      internalOffer({
        id: 'offer_flybest_estimated_demo', channelId: 'flybest', total: 4600, nights: 2, rooms: 1,
        ...flybestBase, tax: null, room: 'Deluxe King Room', bed: '1 King Bed',
        bedClass: 'king', meal: 'Breakfast for 2', breakfastCount: 2,
        perks: ['每日双早', '酒店消费额度 CNY 100'],
        priceNote: 'FlyBest 权益价，只查价不在该渠道下单；权益与取消条款以供应商返回为准。',
        commission: flyBestCommission(3900),
      }),
      internalOffer({
        id: 'offer_flybest_pending_demo', channelId: 'flybest', total: 4800, nights: 2, rooms: 1,
        ...flybestBase, tax: null, room: 'Deluxe King Room', bed: '1 King Bed',
        bedClass: 'king', meal: 'Breakfast for 2', breakfastCount: 2,
        perks: ['每日双早'],
        priceNote: 'FlyBest 权益价，只查价不在该渠道下单；权益与取消条款以供应商返回为准。',
        commission: flyBestCommission(undefined),
      }),
    ],
  },
];

const internalRowsPoints = [
  {
    channel_id: 'rollinggo', label: INTERNAL_LABEL.rollinggo, status: 'ok', message: '', latency_ms: 1500,
    offers: [internalOffer({
      id: 'offer_points_rollinggo', channelId: 'rollinggo', total: 1900, nights: 2, rooms: 1,
      hotelName: 'The St. Regis Guangzhou',
      priceBasis: 'channel_reference', totalIsEstimate: true, tax: null,
      priceNote: '只读券前参考价，不是锁定价；后台券后可能略低。未返回库存余量时库存未确认。',
    })],
  },
  {
    channel_id: 'trivago', label: INTERNAL_LABEL.trivago, status: 'ok', message: '', latency_ms: 900,
    offers: [internalOffer({
      id: 'offer_points_trivago', channelId: 'trivago', total: 1880, nights: 2, rooms: 1,
      hotelName: 'The St. Regis Guangzhou',
      priceBasis: 'public_price', tax: false,
      priceNote: '公开住宿价只读参考；税费口径由广告商返回，最终以广告商页面为准。',
    })],
  },
  {
    channel_id: 'skiplagged', label: INTERNAL_LABEL.skiplagged, status: 'ok', message: '', latency_ms: 1100,
    offers: [internalOffer({
      id: 'offer_points_skiplagged', channelId: 'skiplagged', total: 1870, nights: 2, rooms: 1,
      hotelName: 'The St. Regis Guangzhou',
      priceBasis: 'public_price', tax: null,
      priceNote: 'Skiplagged 酒店公开价只读参考；税费与库存可能未返回。',
    })],
  },
  {
    channel_id: 'flybest', label: INTERNAL_LABEL.flybest, status: 'ok', message: '', latency_ms: 2200,
    offers: [internalOffer({
      id: 'offer_points_flybest', channelId: 'flybest', total: 1950, nights: 2, rooms: 1,
      hotelName: 'The St. Regis Guangzhou',
      ...flybestBase, tax: null, meal: 'Breakfast for 2', breakfastCount: 2,
      perks: ['每日双早', '延迟退房至 14:00（视房态）'],
      commission: flyBestCommission(1700),
    })],
  },
  {
    channel_id: 'directrate', label: INTERNAL_LABEL.directrate, status: 'ok', message: '', latency_ms: 2800,
    offers: [internalOffer({
      id: 'offer_points_directrate', channelId: 'directrate', total: undefined, nights: 2, rooms: 1,
      hotelName: 'The St. Regis Guangzhou',
      priceKind: 'points', priceBasis: 'points_award', room: 'Deluxe King Room', bed: '1 King Bed',
      meal: 'Breakfast for 2', breakfastCount: 2, cancel: '取消与入住条款以酒店集团为准',
      cancelClass: 'unknown', refundable: null, tax: null,
      perks: undefined, priceNote: '积分房：26,750 分/晚；取消与入住条款以酒店集团为准。',
      points: pointsFields,
    })],
  },
];

const internalRowsMulti = [
  {
    channel_id: 'rollinggo', label: INTERNAL_LABEL.rollinggo, status: 'ok', message: '', latency_ms: 1800,
    offers: [internalOffer({
      id: 'offer_multi_rollinggo', channelId: 'rollinggo', total: 9840, nights: 2, rooms: 2,
      priceBasis: 'channel_reference', totalIsEstimate: true, tax: null,
      priceNote: '只读券前参考价，不是锁定价；未返回库存余量时库存未确认。',
    })],
  },
  {
    channel_id: 'trivago', label: INTERNAL_LABEL.trivago, status: 'ok', message: '', latency_ms: 1100,
    offers: [internalOffer({
      id: 'offer_multi_trivago', channelId: 'trivago', total: 9200, nights: 2, rooms: 2,
      priceBasis: 'public_price', tax: false,
      priceNote: '公开住宿价只读参考；税费口径由广告商返回。',
    })],
  },
  {
    channel_id: 'skiplagged', label: INTERNAL_LABEL.skiplagged, status: 'ok', message: '', latency_ms: 1400,
    offers: [internalOffer({
      id: 'offer_multi_skiplagged', channelId: 'skiplagged', total: 8800, nights: 2, rooms: 2,
      priceBasis: 'public_price', tax: null,
      priceNote: 'Skiplagged 酒店公开价只读参考；税费与库存可能未返回。',
    })],
  },
];

const internalRowsTimeout = [
  {
    channel_id: 'rollinggo', label: INTERNAL_LABEL.rollinggo, status: 'ok', message: '', latency_ms: 5000,
    offers: [internalOffer({
      id: 'offer_timeout_rollinggo', channelId: 'rollinggo', total: 4600, nights: 2, rooms: 1,
      priceBasis: 'channel_reference', totalIsEstimate: true, tax: null,
    })],
  },
  {
    channel_id: 'trivago', label: INTERNAL_LABEL.trivago, status: 'ok', message: '', latency_ms: 1000,
    offers: [internalOffer({
      id: 'offer_timeout_trivago', channelId: 'trivago', total: 4300, nights: 2, rooms: 1,
      priceBasis: 'public_price', tax: false,
    })],
  },
  {
    channel_id: 'skiplagged', label: INTERNAL_LABEL.skiplagged, status: 'error', message: '该渠道查询超时或失败，未返回报价。',
    latency_ms: 1200, error_code: 'TIMEOUT', offers: [],
  },
];

const customerOffer = (offer, channelId, nights, rooms) => {
  const total = channelId === 'rollinggo' || channelId === 'liteapi'
    ? roundMoney((offer.total_price ?? 0) * 1.07)
    : offer.total_price;
  const roomNight = roundMoney(total / nights / rooms);
  const allRoomsNight = roundMoney(total / nights);
  return {
    offer_id: offer.offer_id,
    price_kind: offer.price_kind,
    currency: offer.currency,
    price_per_night: roomNight,
    total_price: total,
    price_per_room_per_night: roomNight,
    price_all_rooms_per_night: allRoomsNight,
    tax_included: offer.tax_included,
    room_name: offer.room_name,
    bed_type: offer.bed_type,
    bed_class: offer.bed_class,
    meal_plan: offer.meal_plan,
    breakfast_count: offer.breakfast_count,
    cancel_policy: offer.cancel_policy,
    refundable: offer.refundable,
    cancellation_class: offer.cancellation_class,
    ...(offer.perks ? { perks: offer.perks } : {}),
    inventory_status: offer.inventory_status,
    inventory_remaining: offer.inventory_remaining,
    is_on_request: offer.is_on_request,
    hotel_name: offer.hotel_name,
    price_note: '对客参考价，最终以奢隐确认为准；不含订单、GMV 或收款含义。',
    is_customer_price: true,
  };
};

const makeCustomerRows = (internalRows, query) => internalRows
  .filter(row => row.channel_id !== 'directrate')
  .map(row => ({
    row_id: row.channel_id ? `row_${row.channel_id}_demo` : `row_${row.label}`,
    channel_label: CUSTOMER_LABEL[row.channel_id] || row.label,
    status: row.status === 'error' ? 'unavailable' : row.status,
    message: row.status === 'ok' ? '' : '该渠道当前不可用或未返回对客报价。',
    retrieved_at: row._retrieved_at,
    offers: row.channel_id === 'directrate' ? [] : row.offers.map(offer => customerOffer(offer, row.channel_id, query.nights, query.rooms)),
  }));

const makeInternalRows = (internalRows) => internalRows.map(row => ({
  row_id: `row_${row.channel_id}_demo`,
  channel_id: row.channel_id,
  channel_label: row.label,
  status: row.status,
  message: row.message,
  retrieved_at: row._retrieved_at,
  latency_ms: row.latency_ms,
  ...(row.error_code ? { error_code: row.error_code } : {}),
  offers: row.offers.map(offer => ({ ...offer })),
}));

const flags = (offer) => [
  ...(offer.tax_included === null ? ['tax_included_unknown'] : []),
  ...(offer.inventory_status === 'unknown' ? ['inventory_unknown'] : []),
  ...(offer.is_on_request === null ? ['on_request_unknown'] : []),
  ...(offer.is_sandbox === true ? ['is_sandbox'] : []),
];

const referenceOffer = (offer, channelLabel, channelId, internal, priceBasis) => ({
  offer_id: offer.offer_id,
  ...(internal ? { channel_id: channelId } : {}),
  channel_label: channelLabel,
  price_per_night: offer.price_per_night,
  total_price: offer.total_price,
  price_per_room_per_night: offer.price_per_room_per_night,
  price_all_rooms_per_night: offer.price_all_rooms_per_night,
  room_name: offer.room_name,
  bed_type: offer.bed_type,
  meal_plan: offer.meal_plan,
  cancel_policy: offer.cancel_policy,
  tax_included: offer.tax_included,
  inventory_status: offer.inventory_status,
  ...(internal ? { price_basis: priceBasis } : {}),
  flags: flags(offer),
});

const referenceGroup = (offers, currency, priceBasis) => {
  const sorted = offers.slice().sort((a, b) => a.total_price - b.total_price || a.price_per_night - b.price_per_night);
  const winner = sorted[0];
  return {
    is_reference: true,
    not_strict_lowest: true,
    basis: REFERENCE_BASIS,
    currency,
    lowest_price_per_night: winner.price_per_night,
    lowest_total_price: winner.total_price,
    offers: sorted,
  };
};

const customerQuotes = (customerRows, query) => {
  const quotes = [];
  for (const row of customerRows) {
    for (const offer of row.offers) {
      if (!(offer.total_price > 0) || !(offer.price_per_night > 0)) continue;
      quotes.push({
        offer_id: offer.offer_id,
        hotel_name: query.hotel_name,
        room_name: offer.room_name,
        check_in: query.check_in,
        check_out: query.check_out,
        nights: query.nights,
        rooms: query.rooms,
        currency: offer.currency,
        average_price: offer.price_per_night,
        customer_total_price: offer.total_price,
        customer_average_price: offer.price_per_night,
        meal_plan: offer.meal_plan || '以确认单为准',
        cancel_policy: offer.cancel_policy || '以确认单为准',
        retrieved_at: row.retrieved_at,
        inventory_status: offer.inventory_status,
        inventory_remaining: offer.inventory_remaining,
        is_on_request: offer.is_on_request,
        price_nature: 'customer_reference',
        cost_basis_available: false,
        price_locked: true,
        channel_label: row.channel_label,
        ...(offer.perks?.length ? { perks: offer.perks } : {}),
      });
    }
  }
  return quotes;
};

const eventTimes = (channelIds, resultOffsets, completedOffset) => {
  const times = { started: at(0), results: {}, completed: at(completedOffset) };
  for (const id of channelIds) times.results[id] = at(resultOffsets[id] ?? 0);
  return times;
};

const buildScenario = ({
  fixtureBase, scenario, description, query, customerQuery, planInternal, planCustomer,
  internalRows, referenceGroupsInternal, referenceGroupsCustomer,
  mockCallsInternal, mockCallsCustomer, channelIdsForEventsInternal, channelIdsForEventsCustomer,
  resultOffsets, completedOffset, customerPricing,
}) => {
  const times = eventTimes(channelIdsForEventsInternal, resultOffsets, completedOffset);
  const internalRowsWithTimes = internalRows.map(row => ({
    ...row,
    _retrieved_at: times.results[row.channel_id] || times.completed,
  }));
  // Rebuild the internal rows with the per-channel retrieval times used by events.
  const internalFinalRows = makeInternalRows(internalRowsWithTimes);
  const customerFinalRows = makeCustomerRows(internalRowsWithTimes, query);
  const internalQuotes = customerQuotes(customerFinalRows, query);

  const finalInternal = {
    kind: 'hotel_channel_comparison',
    query,
    retrieved_at: times.completed,
    rows: internalFinalRows,
    comparable_groups: [],
    reference_groups: referenceGroupsInternal,
    customer_pricing: false,
    read_only: true,
    notes: INTERNAL_NOTES,
    customer_quotes: internalQuotes,
    planning: { ...planInternal, cache: { hits: [], misses: planInternal.selected.map(item => item.channel_id) } },
  };
  const finalCustomer = {
    kind: 'hotel_channel_comparison',
    query: customerQuery,
    retrieved_at: times.completed,
    rows: customerFinalRows,
    comparable_groups: [],
    reference_groups: referenceGroupsCustomer,
    customer_pricing: true,
    customer_sanitized: true,
    read_only: true,
    notes: CUSTOMER_NOTES,
  };

  const buildEvents = (audience, finalResult, descriptors, resultOrder, offsets) => {
    const events = [];
    let seq = 1;
    events.push({
      type: 'query_started', request_id: finalResult.request_id || fixtureBase, conversation_id: 'r8-chat', seq: seq++, at: offsets.started,
      customer_pricing: audience === 'customer',
      query: audience === 'customer' ? customerQuery : query,
      plan: audience === 'customer' ? planCustomer : planInternal,
    });
    for (const descriptor of descriptors) {
      events.push({
        type: 'channel_started', request_id: fixtureBase, conversation_id: 'r8-chat', seq: seq++, at: offsets.started,
        customer_pricing: audience === 'customer',
        row_id: descriptor.row_id,
        ...(audience === 'internal' ? { channel_id: descriptor.channel_id } : {}),
        channel_label: descriptor.channel_label,
        role: descriptor.role,
      });
    }
    for (const channelId of resultOrder) {
      const descriptor = descriptors.find(item => item.channel_id === channelId);
      if (!descriptor) continue;
      const row = finalResult.rows.find(item => item.row_id === descriptor.row_id);
      events.push({
        type: 'channel_result', request_id: fixtureBase, conversation_id: 'r8-chat', seq: seq++, at: offsets.results[channelId] || offsets.completed,
        customer_pricing: audience === 'customer', row_id: descriptor.row_id, row,
      });
    }
    events.push({
      type: 'query_completed', request_id: fixtureBase, conversation_id: 'r8-chat', seq: seq++, at: offsets.completed,
      customer_pricing: audience === 'customer', elapsed_ms: completedOffset, result: finalResult,
    });
    return events;
  };

  const internalDescriptors = planInternal.selected.map(item => ({
    channel_id: item.channel_id, channel_label: item.channel_label, role: item.role,
    row_id: `row_${item.channel_id}_demo`,
  }));
  const customerDescriptors = planCustomer.selected.map(item => {
    const internalId = planInternal.selected.find(candidate => CUSTOMER_LABEL[candidate.channel_id] === item.channel_label)?.channel_id;
    return {
      channel_id: internalId, channel_label: item.channel_label, role: item.role,
      row_id: internalId ? `row_${internalId}_demo` : `row_${item.channel_label}`,
    };
  });

  const internalEvents = buildEvents('internal', finalInternal, internalDescriptors, channelIdsForEventsInternal, times);
  const customerEvents = buildEvents('customer', finalCustomer, customerDescriptors, channelIdsForEventsCustomer, times);

  const internalFixture = {
    fixture: `${fixtureBase}-internal`,
    audience: 'internal',
    scenario,
    description,
    generated_at: at(0),
    note: 'Synthetic protocol sample; not real supplier data. Prices are illustrative.',
    mock_calls: mockCallsInternal,
    events: internalEvents.map(event => event.type === 'query_started'
      ? { ...event, request_id: fixtureBase, query, plan: planInternal }
      : event.type === 'query_completed'
        ? { ...event, request_id: fixtureBase }
        : event),
  };
  const customerFixture = {
    fixture: `${fixtureBase}-customer`,
    audience: 'customer',
    scenario,
    description,
    generated_at: at(0),
    note: 'Synthetic customer-safe protocol sample; not real supplier data. Prices are illustrative.',
    mock_calls: mockCallsCustomer,
    events: customerEvents.map(event => event.type === 'query_started'
      ? { ...event, request_id: fixtureBase, query: customerQuery, plan: planCustomer }
      : event.type === 'query_completed'
        ? { ...event, request_id: fixtureBase }
        : event),
  };
  return { internalFixture, customerFixture, finalInternal, finalCustomer };
};

const calls = (called = [], special = {}) => {
  const channels = ['rollinggo', 'trivago', 'skiplagged', 'mytour', 'flybest', 'liteapi', 'directrate', 'ctrip', 'kiwi', 'viator'];
  const result = {};
  for (const id of channels) {
    result[id] = {
      called: called.includes(id),
      adapter_calls: called.includes(id) ? 1 : 0,
      ...(special[id] || {}),
    };
  }
  return result;
};
const upstream = {
  rollinggo: { upstream_tools: ['searchHotels', 'getHotelDetail'] },
  trivago: { upstream_tools: ['hotel_search'] },
  skiplagged: { upstream_tools: ['hotel_search'] },
  flybest: { upstream_tools: ['sabre_hotel_rates_coded'] },
  directrate: { upstream_tools: ['award'] },
};

const rosewoodPlanInternal = plan({
  selected: [
    selection('rollinggo', 'default_cash'), selection('trivago', 'default_cash'),
    selection('skiplagged', 'default_cash'), selection('flybest', 'eligible_benefits'),
  ],
  skipped: [
    { channel_id: 'directrate', channel_label: INTERNAL_LABEL.directrate, role: 'points', reason_code: 'eligibility_not_applicable', reason: '酒店资料已确认不适用积分兑换。' },
    { channel_id: 'ctrip', channel_label: INTERNAL_LABEL.ctrip, role: 'cash', reason_code: 'not_requested', reason: '携程问道默认不自动补查。' },
    { channel_id: 'liteapi', channel_label: INTERNAL_LABEL.liteapi, role: 'cash', reason_code: 'disabled', reason: '渠道当前未启用。' },
    { channel_id: 'mytour', channel_label: INTERNAL_LABEL.mytour, role: 'helper', reason_code: 'helper_not_needed', reason: '已验证 Sabre 编码，无需再查身份。' },
  ],
  hotelProfile: hotel(),
});
const rosewoodPlanCustomer = customerPlan(rosewoodPlanInternal.selected);

const rosewood = buildScenario({
  fixtureBase: 'r8-guangzhou-rosewood', scenario: 'A01/A07',
  description: '广州瑰丽，2 晚 1 间 2 成人；默认查询包含现金与有资格的 FlyBest，积分/问道/机票/活动零调用。',
  query: baseQuery(), customerQuery: baseQuery({ channels_mode: undefined, requested_channels: undefined }),
  planInternal: rosewoodPlanInternal, planCustomer: rosewoodPlanCustomer,
  internalRows: internalRowsRosewood,
  referenceGroupsInternal: [
    referenceGroup([
      referenceOffer(internalRowsRosewood[1].offers[0], INTERNAL_LABEL.trivago, 'trivago', true, 'public_price'),
      referenceOffer(internalRowsRosewood[2].offers[0], INTERNAL_LABEL.skiplagged, 'skiplagged', true, 'public_price'),
    ], 'CNY', 'public_price'),
  ],
  referenceGroupsCustomer: [
    referenceGroup([
      referenceOffer(customerOffer(internalRowsRosewood[0].offers[1], 'rollinggo', 2, 1), CUSTOMER_LABEL.rollinggo, 'rollinggo', false, 'customer'),
      referenceOffer(customerOffer(internalRowsRosewood[1].offers[0], 'trivago', 2, 1), CUSTOMER_LABEL.trivago, 'trivago', false, 'customer'),
      referenceOffer(customerOffer(internalRowsRosewood[2].offers[0], 'skiplagged', 2, 1), CUSTOMER_LABEL.skiplagged, 'skiplagged', false, 'customer'),
      referenceOffer(customerOffer(internalRowsRosewood[3].offers[0], 'flybest', 2, 1), CUSTOMER_LABEL.flybest, 'flybest', false, 'customer'),
    ], 'CNY', 'customer'),
  ],
  mockCallsInternal: calls(['rollinggo', 'trivago', 'skiplagged', 'flybest'], upstream),
  mockCallsCustomer: calls(['rollinggo', 'trivago', 'skiplagged', 'flybest'], upstream),
  channelIdsForEventsInternal: ['trivago', 'skiplagged', 'rollinggo', 'flybest'],
  channelIdsForEventsCustomer: ['trivago', 'skiplagged', 'rollinggo', 'flybest'],
  resultOffsets: { trivago: 1200, skiplagged: 1800, rollinggo: 2500, flybest: 3200 },
  completedOffset: 3300, customerPricing: false,
});

const pointsPlanInternal = plan({
  selected: [
    selection('rollinggo', 'default_cash'), selection('trivago', 'default_cash'),
    selection('skiplagged', 'default_cash'), selection('flybest', 'eligible_benefits'),
    selection('directrate', 'eligible_points'),
  ],
  skipped: [
    { channel_id: 'ctrip', channel_label: INTERNAL_LABEL.ctrip, role: 'cash', reason_code: 'not_requested', reason: '携程问道默认不自动补查。' },
    { channel_id: 'liteapi', channel_label: INTERNAL_LABEL.liteapi, role: 'cash', reason_code: 'disabled', reason: '渠道当前未启用。' },
    { channel_id: 'mytour', channel_label: INTERNAL_LABEL.mytour, role: 'helper', reason_code: 'helper_not_needed', reason: '已验证 Sabre 编码，无需再查身份。' },
  ],
  hotelProfile: hotel({
    name: 'The St. Regis Guangzhou', provider_hotel_id: 'stregis-gz-001', chain_code: 'MC', hotel_code: '98765',
    sabre_code: 'MC 98765', loyalty_program: 'marriott', points_eligibility: 'confirmed', perks_eligibility: 'confirmed',
  }),
});
const pointsQuery = baseQuery({
  hotel_name: 'The St. Regis Guangzhou', check_in: '2027-04-10', check_out: '2027-04-12',
});
const points = buildScenario({
  fixtureBase: 'r8-points-hotel', scenario: 'A02/A08',
  description: '有积分资格的瑞吉酒店（内部）：现金、FlyBest 权益和 Directrate 积分；积分每万分价值低于万豪参考基准。',
  query: pointsQuery, customerQuery: { ...pointsQuery, channels_mode: undefined, requested_channels: undefined },
  planInternal: pointsPlanInternal, planCustomer: customerPlan(pointsPlanInternal.selected.filter(item => item.channel_id !== 'directrate')),
  internalRows: internalRowsPoints,
  referenceGroupsInternal: [
    referenceGroup([
      referenceOffer(internalRowsPoints[1].offers[0], INTERNAL_LABEL.trivago, 'trivago', true, 'public_price'),
      referenceOffer(internalRowsPoints[2].offers[0], INTERNAL_LABEL.skiplagged, 'skiplagged', true, 'public_price'),
    ], 'CNY', 'public_price'),
  ],
  referenceGroupsCustomer: [
    referenceGroup([
      referenceOffer(customerOffer(internalRowsPoints[0].offers[0], 'rollinggo', 2, 1), CUSTOMER_LABEL.rollinggo, 'rollinggo', false, 'customer'),
      referenceOffer(customerOffer(internalRowsPoints[1].offers[0], 'trivago', 2, 1), CUSTOMER_LABEL.trivago, 'trivago', false, 'customer'),
      referenceOffer(customerOffer(internalRowsPoints[2].offers[0], 'skiplagged', 2, 1), CUSTOMER_LABEL.skiplagged, 'skiplagged', false, 'customer'),
      referenceOffer(customerOffer(internalRowsPoints[3].offers[0], 'flybest', 2, 1), CUSTOMER_LABEL.flybest, 'flybest', false, 'customer'),
    ], 'CNY', 'customer'),
  ],
  mockCallsInternal: calls(['rollinggo', 'trivago', 'skiplagged', 'flybest', 'directrate'], upstream),
  mockCallsCustomer: calls(['rollinggo', 'trivago', 'skiplagged', 'flybest'], upstream),
  channelIdsForEventsInternal: ['trivago', 'skiplagged', 'rollinggo', 'flybest', 'directrate'],
  channelIdsForEventsCustomer: ['trivago', 'skiplagged', 'rollinggo', 'flybest'],
  resultOffsets: { trivago: 900, skiplagged: 1100, rollinggo: 1500, flybest: 2200, directrate: 2800 },
  completedOffset: 2900, customerPricing: false,
});

const multiQuery = baseQuery({
  hotel_name: 'Rosewood Guangzhou', check_in: '2027-05-01', check_out: '2027-05-03', rooms: 2, children: 2, child_ages: [8, 10],
});
const multiPlanInternal = plan({
  selected: [
    selection('rollinggo', 'default_cash'), selection('trivago', 'default_cash'), selection('skiplagged', 'default_cash'),
  ],
  skipped: [
    { channel_id: 'flybest', channel_label: INTERNAL_LABEL.flybest, role: 'benefits', reason_code: 'unsupported_conditions', reason: 'FlyBest 当前不支持携带儿童或多间房，未查询权益价。' },
    { channel_id: 'directrate', channel_label: INTERNAL_LABEL.directrate, role: 'points', reason_code: 'eligibility_not_applicable', reason: '酒店资料已确认不适用积分兑换。' },
    { channel_id: 'ctrip', channel_label: INTERNAL_LABEL.ctrip, role: 'cash', reason_code: 'not_requested', reason: '携程问道默认不自动补查。' },
    { channel_id: 'liteapi', channel_label: INTERNAL_LABEL.liteapi, role: 'cash', reason_code: 'disabled', reason: '渠道当前未启用。' },
    { channel_id: 'mytour', channel_label: INTERNAL_LABEL.mytour, role: 'helper', reason_code: 'helper_not_needed', reason: '未查询 FlyBest，无需身份辅助。' },
  ],
  hotelProfile: hotel({ name: 'Rosewood Guangzhou', city: 'Guangzhou' }),
});
const multi = buildScenario({
  fixtureBase: 'r8-multiroom-children', scenario: 'A05',
  description: 'Rosewood Guangzhou，2 间 2 晚，2 位儿童（8、10 岁）；FlyBest 因条件不支持跳过，不减少人数/间数，全程价与单间价分清。',
  query: multiQuery, customerQuery: { ...multiQuery, channels_mode: undefined, requested_channels: undefined },
  planInternal: multiPlanInternal, planCustomer: customerPlan(multiPlanInternal.selected),
  internalRows: internalRowsMulti,
  referenceGroupsInternal: [
    referenceGroup([
      referenceOffer(internalRowsMulti[1].offers[0], INTERNAL_LABEL.trivago, 'trivago', true, 'public_price'),
      referenceOffer(internalRowsMulti[2].offers[0], INTERNAL_LABEL.skiplagged, 'skiplagged', true, 'public_price'),
    ], 'CNY', 'public_price'),
  ],
  referenceGroupsCustomer: [
    referenceGroup([
      referenceOffer(customerOffer(internalRowsMulti[0].offers[0], 'rollinggo', 2, 2), CUSTOMER_LABEL.rollinggo, 'rollinggo', false, 'customer'),
      referenceOffer(customerOffer(internalRowsMulti[1].offers[0], 'trivago', 2, 2), CUSTOMER_LABEL.trivago, 'trivago', false, 'customer'),
      referenceOffer(customerOffer(internalRowsMulti[2].offers[0], 'skiplagged', 2, 2), CUSTOMER_LABEL.skiplagged, 'skiplagged', false, 'customer'),
    ], 'CNY', 'customer'),
  ],
  mockCallsInternal: calls(['rollinggo', 'trivago', 'skiplagged'], upstream),
  mockCallsCustomer: calls(['rollinggo', 'trivago', 'skiplagged'], upstream),
  channelIdsForEventsInternal: ['trivago', 'skiplagged', 'rollinggo'],
  channelIdsForEventsCustomer: ['trivago', 'skiplagged', 'rollinggo'],
  resultOffsets: { trivago: 1000, skiplagged: 1400, rollinggo: 5000 },
  completedOffset: 5050, customerPricing: false,
});

const timeoutQuery = baseQuery({ hotel_name: 'Rosewood Guangzhou', check_in: '2027-06-01', check_out: '2027-06-03' });
const timeoutPlanInternal = plan({
  selected: [
    selection('rollinggo', 'default_cash'), selection('trivago', 'default_cash'), selection('skiplagged', 'default_cash'),
  ],
  skipped: [
    { channel_id: 'flybest', channel_label: INTERNAL_LABEL.flybest, role: 'benefits', reason_code: 'eligibility_unknown', reason: '酒店资料未确认权益资格，未盲查 FlyBest。' },
    { channel_id: 'directrate', channel_label: INTERNAL_LABEL.directrate, role: 'points', reason_code: 'eligibility_unknown', reason: '酒店资料未确认积分资格，未盲查 Directrate。' },
    { channel_id: 'ctrip', channel_label: INTERNAL_LABEL.ctrip, role: 'cash', reason_code: 'not_requested', reason: '携程问道默认不自动补查。' },
    { channel_id: 'liteapi', channel_label: INTERNAL_LABEL.liteapi, role: 'cash', reason_code: 'disabled', reason: '渠道当前未启用。' },
  ],
  hotelProfile: hotel({ name: 'Rosewood Guangzhou', city: 'Guangzhou', points_eligibility: 'unknown', perks_eligibility: 'unknown', profile_source: 'none', provider_hotel_id: undefined, chain_code: undefined, hotel_code: undefined, sabre_code: undefined, loyalty_program: undefined, eligibility_verified_at: undefined, profile_verified_at: undefined }),
});
const timeout = buildScenario({
  fixtureBase: 'r8-timeout-mixed', scenario: 'A09',
  description: '三家现金渠道：Trivago 约 1 秒成功、Skiplagged 抛错、RollingGo 约 5 秒成功；先到先显示，失败只影响自身。',
  query: timeoutQuery, customerQuery: { ...timeoutQuery, channels_mode: undefined, requested_channels: undefined },
  planInternal: timeoutPlanInternal, planCustomer: customerPlan(timeoutPlanInternal.selected),
  internalRows: internalRowsTimeout,
  referenceGroupsInternal: [], referenceGroupsCustomer: [],
  mockCallsInternal: calls(['rollinggo', 'trivago', 'skiplagged'], upstream),
  mockCallsCustomer: calls(['rollinggo', 'trivago', 'skiplagged'], upstream),
  channelIdsForEventsInternal: ['trivago', 'skiplagged', 'rollinggo'],
  channelIdsForEventsCustomer: ['trivago', 'skiplagged', 'rollinggo'],
  resultOffsets: { trivago: 1000, skiplagged: 1200, rollinggo: 5000 },
  completedOffset: 5050, customerPricing: false,
});

for (const scenario of [rosewood, points, multi, timeout]) {
  // The internal/customer row objects used by the events must carry the
  // per-channel retrieval times. The builder above reconstructs them; use
  // these event objects as the single source of truth for the final snapshot.
  const internalEvents = scenario.internalFixture.events;
  const customerEvents = scenario.customerFixture.events;
  const internalCompleted = internalEvents.find(event => event.type === 'query_completed');
  const customerCompleted = customerEvents.find(event => event.type === 'query_completed');
  const internalRows = internalEvents.filter(event => event.type === 'channel_result').map(event => event.row);
  const customerRows = customerEvents.filter(event => event.type === 'channel_result').map(event => event.row);
  // Final rows follow the plan order, while events arrive in completion order.
  const internalOrder = scenario.internalFixture.events.find(event => event.type === 'query_started').plan.selected.map(item => `row_${item.channel_id}_demo`);
  const customerOrder = scenario.customerFixture.events.find(event => event.type === 'query_started').plan.selected.map(item => {
    const internalId = scenario.internalFixture.events.find(event => event.type === 'query_started').plan.selected.find(selected => CUSTOMER_LABEL[selected.channel_id] === item.channel_label)?.channel_id;
    return internalId ? `row_${internalId}_demo` : `row_${item.channel_label}`;
  });
  internalCompleted.result.rows = internalOrder.map(rowId => internalRows.find(row => row.row_id === rowId)).filter(Boolean);
  customerCompleted.result.rows = customerOrder.map(rowId => customerRows.find(row => row.row_id === rowId)).filter(Boolean);
  internalCompleted.result.reference_groups = scenario.internalFixture._referenceGroupsInternal || internalCompleted.result.reference_groups;
  customerCompleted.result.reference_groups = scenario.customerFixture._referenceGroupsCustomer || customerCompleted.result.reference_groups;
  // The completed snapshot uses the same retrieval time for the overall query.
  internalCompleted.result.customer_quotes = customerQuotes(customerCompleted.result.rows, internalCompleted.result.query);
  internalCompleted.result.planning = {
    ...internalCompleted.result.planning,
    cache: { hits: [], misses: internalCompleted.result.planning.selected.map(item => item.channel_id) },
  };
  scenario.internalFixture.events = internalEvents;
  scenario.customerFixture.events = customerEvents;
}

const fixtureScenarios = [rosewood, points, multi, timeout];

// Add the row-level match metadata used by the real service. The samples are
// already matched/filtered, so their totals are the synthetic returned set.
for (const scenario of fixtureScenarios) {
  for (const [fixture, internal] of [[scenario.internalFixture, true], [scenario.customerFixture, false]]) {
    const completed = fixture.events.find(event => event.type === 'query_completed');
    const rows = completed.result.rows.map((row) => {
      const offers = Array.isArray(row.offers) ? row.offers : [];
      const rooms = new Set(offers.map(offer => offer.room_name || '未知房型'));
      return {
        ...row,
        ...(internal ? { cache_hit: false } : {}),
        match_summary: {
          total_offers: offers.length,
          matched_offers: offers.length,
          returned_offers: offers.length,
          room_type_count: rooms.size,
          matched_room_type_count: rooms.size,
          returned_room_count: rooms.size,
          truncated: false,
          keyword: null,
          keyword_matched: null,
          fallback_used: false,
        },
      };
    });
    completed.result.rows = rows;
    fixture.events = fixture.events.map(event => event.type === 'channel_result'
      ? { ...event, row: rows.find(row => row.row_id === event.row_id) }
      : event);
  }
}

// Stable, opaque sample identifiers. They intentionally do not expose the
// internal channel id in customer-visible strings; the UI must treat them as
// opaque in any case.
const sampleToken = (value) => {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
};
const anonymizeIdentifiers = (value, rowMap, offerMap) => {
  if (typeof value === 'string') return rowMap.get(value) || offerMap.get(value) || value;
  if (Array.isArray(value)) return value.map(item => anonymizeIdentifiers(item, rowMap, offerMap));
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) result[key] = anonymizeIdentifiers(item, rowMap, offerMap);
    return result;
  }
  return value;
};
for (const scenario of fixtureScenarios) {
  const rowMap = new Map();
  const offerMap = new Map();
  for (const fixture of [scenario.internalFixture, scenario.customerFixture]) {
    for (const event of fixture.events) {
      if (event.row_id) rowMap.set(event.row_id, `row_${sampleToken(event.row_id)}`);
      if (event.row) {
        for (const offer of event.row.offers || []) {
          offerMap.set(offer.offer_id, `offer_${sampleToken(offer.offer_id)}`);
        }
      }
    }
  }
  for (const fixture of [scenario.internalFixture, scenario.customerFixture]) {
    fixture.events = anonymizeIdentifiers(fixture.events, rowMap, offerMap);
  }
}

await mkdir(outDir, { recursive: true });
for (const scenario of fixtureScenarios) {
  for (const [fixture, suffix] of [[scenario.internalFixture, 'internal'], [scenario.customerFixture, 'customer']]) {
    // The final result must use the same rows as the channel_result events.
    const file = resolve(outDir, `events-${fixture.fixture.replace(/^r8-/, '')}.json`);
    await writeFile(file, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
  }
}
console.log(`Wrote ${fixtureScenarios.length * 2} Round 8 fixtures to ${outDir}`);
