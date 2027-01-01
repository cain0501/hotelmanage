import assert from 'node:assert/strict';
import {
  annotateRecentTravelContext,
  annotateTravelReference,
  buildTravelFactBook,
  renderTravelFactResponse,
  sanitizeTravelNarrative,
  travelAnswerLooksFactual,
} from '../supabase/functions/ai-accounting/travel-facts.ts';

const hotelReference = ({ query = {}, rows = [] } = {}) => ({
  kind: 'hotel_channel_comparison',
  customer_pricing: false,
  retrieved_at: '2027-03-01T03:00:00.000Z',
  query: {
    hotel_name: 'Rosewood Guangzhou',
    hotel_name_en: 'Rosewood Guangzhou',
    city: 'Guangzhou',
    country: 'CN',
    check_in: '2027-03-15',
    check_out: '2027-03-17',
    nights: 2,
    rooms: 2,
    adults_per_room: 2,
    children: 0,
    child_ages: [],
    currency: 'CNY',
    ...query,
  },
  rows,
});

const twoRoomOffer = {
  offer_id: 'two-room-offer',
  price_kind: 'cash',
  currency: 'CNY',
  room_name: 'Two Bedroom Suite',
  bed_type: '2 Bedrooms',
  bed_class: 'two_bedroom',
  meal_plan: 'Breakfast for 4',
  breakfast_count: 4,
  cancellation_class: 'free_cancel',
  refundable: true,
  cancel_deadline: '2027-03-14T16:00:00+08:00',
  tax_included: true,
  price_per_night: 2100,
  price_per_room_per_night: 2100,
  price_all_rooms_per_night: 4200,
  total_price: 8400,
  inventory_status: 'known',
  inventory_remaining: 3,
};

// P0-1: multi-room occupancy and the three server money views stay distinct.
{
  const reference = annotateTravelReference(hotelReference({
    rows: [{ channel_id: 'trivago', channel_label: '公开住宿价渠道一', status: 'ok', retrieved_at: '2027-03-01T03:00:00.000Z', offers: [twoRoomOffer] }],
  }), 'B1');
  const book = buildTravelFactBook([{ batchId: 'B1', reference }], { audience: 'internal' });
  const result = renderTravelFactResponse(book, {
    travelRefs: [{ fact_ref: reference.rows[0].offers[0].fact_ref }],
    modelAnswer: '两间房适合一起出行的家人，可以重点看这个房型。',
  });
  assert.match(result.answer, /2 晚，2 间，每间 2 成人，共 4 成人/, JSON.stringify(result.answer));
  assert.match(result.answer, /每间每晚 CNY 2100/);
  assert.match(result.answer, /每晚合计 CNY 4200/);
  assert.match(result.answer, /全程 CNY 8400/);
  assert.doesNotMatch(result.answer, /共 2 成人|每晚合计 CNY 2100|全程 CNY 4200/);
  assert.match(result.answer, /库存 3 间/);
}

// P0-1: keep the model's judgement, replace only concrete travel claims, and
// validate recommendation reasons against each plan's own fields.
{
  const offers = [
    {
      ...twoRoomOffer,
      offer_id: 'flexible',
      room_name: 'Garden Twin',
      bed_class: 'twin',
      bed_type: '2 Single Beds',
      breakfast_count: 2,
      meal_plan: 'Breakfast for 2',
      price_per_night: 2000,
      price_per_room_per_night: 2000,
      price_all_rooms_per_night: 4000,
      total_price: 8000,
      perks: ['每日早餐', 'USD 100 酒店消费额度'],
      cancellation_class: 'free_cancel',
      refundable: true,
    },
    {
      ...twoRoomOffer,
      offer_id: 'nonrefundable',
      room_name: 'King City',
      bed_class: 'king',
      bed_type: '1 King Bed',
      breakfast_count: 0,
      meal_plan: 'Room only',
      price_per_night: 1900,
      price_per_room_per_night: 1900,
      price_all_rooms_per_night: 3800,
      total_price: 7600,
      perks: [],
      cancellation_class: 'non_refundable',
      refundable: false,
      cancel_deadline: undefined,
    },
  ];
  const reference = annotateTravelReference(hotelReference({
    rows: [{ channel_id: 'flybest', channel_label: '权益价渠道二', status: 'ok', retrieved_at: '2027-03-01T03:00:00.000Z', offers }],
  }), 'B1');
  const book = buildTravelFactBook([{ batchId: 'B1', reference }], { audience: 'internal' });
  const [flexible, nonrefundable] = reference.rows[0].offers;
  const result = renderTravelFactResponse(book, {
    modelAnswer: '综合来看，带孩子出行可以先看退改更灵活的方案。Garden Twin 每晚只要 1 元，含早可退。也可以让我继续比较其他日期。',
    recommendations: [
      { fact_ref: flexible.fact_ref, reason_code: 'more_flexible_cancellation' },
      { fact_ref: nonrefundable.fact_ref, reason_code: 'breakfast_included' },
      { fact_ref: flexible.fact_ref, reason_code: 'perks_included', perk: 'USD 100 酒店消费额度' },
    ],
    unresolved: ['儿童年龄未提供'],
    needs_clarification: false,
  });
  assert.match(result.answer, /^综合来看，带孩子出行可以先看退改更灵活的方案。/, JSON.stringify(result.answer));
  assert.match(result.answer, /也可以让我继续比较其他日期。/);
  assert.doesNotMatch(result.answer, /每晚只要 1 元|含早可退/, JSON.stringify(result.answer));
  assert.match(result.answer, /更推荐 Garden Twin（权益价渠道二）：退改条件相对更宽松（取消截止 2027-03-14T16:00:00\+08:00）；包含权益「USD 100 酒店消费额度」/);
  assert.match(result.answer, /更推荐 King City（权益价渠道二）。/, 'an invalid reason is omitted but the recommendation remains');
  assert.equal(result.recommendations[0].verified, true);
  assert.equal(result.recommendations[0].reason_code, 'more_flexible_cancellation');
  assert.equal(result.recommendations[1].verified, false, 'a plan with no breakfast cannot claim breakfast');
  assert.equal(result.recommendations[1].reason_code, '');
  assert.equal(result.recommendations[2].verified, true);
  assert.match(result.answer, /权益：每日早餐、USD 100 酒店消费额度/);
  assert.match(result.answer, /待确认：儿童年龄未提供/);
  assert.equal(result.needs_clarification, false);
}

// P0-1: a same-name hotel-city ambiguity keeps its clarification and candidates.
{
  const reference = annotateTravelReference({
    kind: 'hotel_reference_search',
    channel_id: 'rollinggo',
    channel_label: '奢隐主渠道',
    retrieved_at: '2027-03-01T03:00:00.000Z',
    query: { destination: '瑰丽酒店' },
    hotels: [
      { hotel_id: 'gz', name: '瑰丽酒店', city: '广州', address: '广州珠江新城', reference_price: { hasPrice: true, amount: 1800, currency: 'CNY' } },
      { hotel_id: 'sh', name: '瑰丽酒店', city: '上海', address: '上海外滩', reference_price: { hasPrice: true, amount: 2600, currency: 'CNY' } },
    ],
  }, 'B1');
  const book = buildTravelFactBook([{ batchId: 'B1', reference }], { audience: 'internal' });
  const [first, second] = reference.hotels;
  const result = renderTravelFactResponse(book, {
    modelAnswer: '请告诉我选哪个城市，我再继续查询。',
    needs_clarification: true,
    clarification: { field: 'city', candidate_refs: [first.fact_ref, second.fact_ref] },
    travelRefs: [],
    unresolved: ['酒店身份待确认'],
  });
  assert.match(result.answer, /需要确认城市后再继续/);
  assert.match(result.answer, /请告诉我选哪个城市，我再继续查询。/);
  assert.match(result.answer, /候选酒店（待确认，尚未当作已选酒店）/);
  assert.match(result.answer, /瑰丽酒店（广州）/);
  assert.match(result.answer, /瑰丽酒店（上海）/);
  assert.doesNotMatch(result.answer, /已选瑰丽酒店/, 'unconfirmed candidates are not rendered as a confirmed selection');
  assert.equal(result.needs_clarification, true);
  assert.deepEqual(result.clarification?.candidate_refs, [first.fact_ref, second.fact_ref]);
  assert.match(result.answer, /酒店身份待确认/);
}

// P0-1: one successful channel plus one timeout stays a useful, explicit answer.
{
  const reference = annotateTravelReference(hotelReference({
    query: { rooms: 1, adults_per_room: 2 },
    rows: [
      {
        channel_id: 'trivago', channel_label: '公开住宿价渠道一', status: 'ok', retrieved_at: '2027-03-01T03:01:00.000Z',
        offers: [{ ...twoRoomOffer, room_name: 'King Room', price_per_night: 1000, price_per_room_per_night: 1000, price_all_rooms_per_night: 1000, total_price: 2000 }],
      },
      {
        channel_id: 'rollinggo', channel_label: '主渠道', status: 'error', message: '主渠道查询超时，请稍后再试。',
        retrieved_at: '2027-03-01T03:00:30.000Z', offers: [],
      },
    ],
  }), 'B1');
  const book = buildTravelFactBook([{ batchId: 'B1', reference }], { audience: 'internal' });
  const result = renderTravelFactResponse(book, {
    travelRefs: [{ fact_ref: reference.rows[0].offers[0].fact_ref }],
    modelAnswer: '一家已经返回报价，另一家暂时没有成功。',
  });
  assert.match(result.answer, /King Room/);
  assert.match(result.answer, /每晚 CNY 1000/);
  assert.match(result.answer, /主渠道：查询未成功（主渠道查询超时，请稍后再试。）；可单独重试该渠道/);
  assert.doesNotMatch(result.answer, /\berror\b/, 'raw provider status codes are not shown to users');
  assert.ok(result.unresolved.includes('主渠道：查询未成功'));
}

// P0-1: a context-only follow-up carries the unverified snapshot warning once,
// and factual model sentences cannot bypass it.
{
  const context = {
    conversation_id: 'conv-r9-rework03',
    audience: 'internal',
    retrieved_at: '2027-03-01T03:00:00.000Z',
    query: { hotel_name: '玫瑰', hotel_name_en: 'Rosewood Guangzhou', city: 'Guangzhou', check_in: '2027-03-15', check_out: '2027-03-17', rooms: 1, adults_per_room: 2 },
    rows: [{
      channel_label: '公开住宿价渠道一', status: 'ok', retrieved_at: '2027-03-01T03:00:00.000Z',
      offers: [{
        offer_id: 'context-offer', price_kind: 'cash', currency: 'CNY', room_name: 'King Room',
        price_per_night: 1000, price_per_room_per_night: 1000, total_price: 2000,
        breakfast_count: 2, meal_plan: 'Breakfast for 2', cancellation_class: 'free_cancel', refundable: true, tax_included: true,
      }],
    }],
    display_order: [{ offer_id: 'context-offer', channel_label: '公开住宿价渠道一', current_visible: true }],
    ui_state: { visible_offer_ids: ['context-offer'] },
  };
  const annotated = annotateRecentTravelContext(context);
  const book = buildTravelFactBook([{ batchId: 'C', reference: annotated, contextOnly: true }], { audience: 'internal' });
  const result = renderTravelFactResponse(book, {
    modelAnswer: '建议先核对退改，再决定是否预订。它含早可退，每晚只要 1 元。',
    travelRefs: [],
  });
  assert.match(result.answer, /建议先核对退改，再决定是否预订/);
  assert.doesNotMatch(result.answer, /1 元|含早可退/);
  assert.equal((result.answer.match(/未经服务端重新核实/g) || []).length, 1);
  assert.equal((result.answer.match(/未重新查询/g) || []).length, 1);
  assert.match(result.answer, /每间每晚 CNY 1000/);
  assert.match(sanitizeTravelNarrative('建议先核对退改。含早可退，每晚 1 元。', book), /建议先核对退改。/);
  assert.doesNotMatch(sanitizeTravelNarrative('建议先核对退改。含早可退，每晚 1 元。', book), /1 元|含早可退/);
  assert.equal(travelAnswerLooksFactual('订单 S12345 利润 500 元，入住 2 人。'), false);
  assert.equal(travelAnswerLooksFactual('含 USD 100 酒店消费额度'), true);
}

console.log('Round 9 rework03 unit regression passed: fact answers preserve judgement/clarification/recommendations, price views and occupancy are trusted, failures remain explicit, and context-only warnings appear once.');
